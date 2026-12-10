import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import type { VoiceBarView } from '../src/shared/types';
import {
  AppDictation, DICTATION_MAX_MS, END_SILENCE_MS, HOLD_WAIT_MS, LISTEN_MAX_MS, NO_SPEECH_MS, NOTHING_HEARD, OkButton, SpeechEnd, TRANSCRIBE_MAX_MS, wavFile,
  type AppDictationDeps, type DictationResult,
} from '../src/main/app-dictation';
import { createControlDispatcher, type ControlActions, type ControlApp } from '../src/main/control-dispatch';
import { ControlServer, handleLine, parseRequest, RateLimiter, type ControlReply } from '../src/main/control-server';
import { DICTATION_UNTRUSTED } from '../src/main/text-input';
import { VoiceWake } from '../src/main/voice-wake';

const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const MARKET = { id: 'sofa-market', name: 'Sofa Market' };
const WORDS = 'coffee beans';

/** `ms` of sound at about `db` dBFS: a 400 Hz tone with a little wobble, as a voice has. */
function sound(ms: number, db: number): Buffer {
  const samples = ms * 16;
  const pcm = Buffer.alloc(samples * 2);
  const peak = 32768 * 10 ** (db / 20) * Math.SQRT2;
  for (let i = 0; i < samples; i++) pcm.writeInt16LE(Math.round(Math.max(-32767, Math.min(32767, peak * Math.sin(i / 6.4)))), i * 2);
  return pcm;
}
const ROOM = -62;
const VOICE = -28;
/** Speech is not one long tone: syllables with gaps between them. */
const speech = (ms: number, db = VOICE, room = ROOM) => Buffer.concat(Array.from({ length: Math.ceil(ms / 200) }, () => [sound(140, db), sound(60, room)]).flat());

describe('SpeechEnd', () => {
  const hear = (...parts: Buffer[]) => { const ears = new SpeechEnd(); for (const part of parts) ears.push(part); return ears; };
  it('hears speech start, and end about 1.2 s after the last of it', () => {
    expect(hear(sound(1000, ROOM)).speech).toBe(false);
    const ears = hear(sound(400, ROOM), speech(800));
    expect(ears.speech).toBe(true);
    ears.push(sound(1000, ROOM));
    expect(ears.ended).toBe(false);
    ears.push(sound(300, ROOM));
    expect(ears.ended).toBe(true);
  });
  it('does not end in a pause between words', () => {
    const ears = hear(sound(300, ROOM), speech(600), sound(900, ROOM), speech(400), sound(900, ROOM));
    expect(ears.ended).toBe(false);
  });
  it('does not take a click for speech, nor let one hold the end up', () => {
    expect(hear(sound(400, ROOM), sound(40, -15), sound(400, ROOM)).speech).toBe(false);
    const ears = hear(sound(300, ROOM), speech(600), sound(700, ROOM), sound(20, -15), sound(600, ROOM));
    expect(ears.ended).toBe(true);
  });
  it('measures against the room: a noisy one is not speech, and speech over it still ends', () => {
    const noise = -42;
    expect(hear(sound(4000, noise)).speech).toBe(false);
    const ears = hear(sound(500, noise), speech(800, -24, noise), sound(1400, noise));
    expect(ears.speech).toBe(true);
    expect(ears.ended).toBe(true);
  });
  it('is not misled by the silence of a microphone starting up, or by how the sound is cut', () => {
    expect(hear(Buffer.alloc(16_000), sound(3000, -42)).speech).toBe(false);
    const all = Buffer.concat([sound(300, ROOM), speech(600), sound(1300, ROOM)]);
    const ears = new SpeechEnd();
    for (let at = 0; at < all.length; at += 333) ears.push(all.subarray(at, at + 333));
    expect(ears.ended).toBe(true);
  });
});

describe('wavFile', () => {
  it('wraps the recording as 16 kHz mono 16-bit PCM', () => {
    const wav = wavFile([Buffer.of(1, 2, 3), Buffer.of(4, 5)]); // half a sample at the end is dropped
    expect(wav.toString('latin1', 0, 4)).toBe('RIFF');
    expect(wav.readUInt32LE(4)).toBe(36 + 4);
    expect(wav.toString('latin1', 8, 16)).toBe('WAVEfmt ');
    expect([wav.readUInt16LE(20), wav.readUInt16LE(22), wav.readUInt32LE(24), wav.readUInt16LE(34)]).toEqual([1, 1, 16_000, 16]);
    expect(wav.readUInt32LE(40)).toBe(4);
    expect([...wav.subarray(44)]).toEqual([1, 2, 3, 4]);
  });
});

function fixture(over: Partial<AppDictationDeps> = {}) {
  let now = 0;
  const timers: { fn: () => void; at: number }[] = [];
  const events: string[] = [];
  const views: (VoiceBarView | null)[] = [];
  const log: string[] = [];
  const mics: { audio: (pcm: Buffer) => void; stopped: () => void; open: boolean }[] = [];
  const ok = { pressed: null as (() => void) | null };
  const dictation = new AppDictation({
    barReady: () => true,
    busy: () => false,
    locked: async () => false,
    clear: async () => { events.push('clear'); },
    idle: () => { events.push('idle'); },
    hold: async () => { events.push('hold'); },
    release: async (resume, behind) => { events.push(`release:${resume}:${behind}`); },
    mic: (audio, stopped) => {
      const mic = { audio, stopped, open: true };
      mics.push(mic);
      events.push('mic');
      return { stop: () => { mic.open = false; events.push('mic closed'); } };
    },
    show: (view) => { views.push(view); events.push(view ? `bar:${view.phase}` : 'bar:off'); },
    level: () => undefined,
    ok: { take: (pressed) => { ok.pressed = pressed; }, letGo: () => { ok.pressed = null; } },
    transcribe: vi.fn(async () => WORDS),
    log: (line) => { log.push(line); },
    now: () => now,
    setTimer: (fn, ms) => { const timer = { fn, at: now + ms }; timers.push(timer); return timer; },
    clearTimer: (timer) => { const at = timers.indexOf(timer as typeof timers[number]); if (at >= 0) timers.splice(at, 1); },
    ...over,
  });
  const advance = async (ms: number) => {
    const until = now + ms;
    for (;;) {
      const due = timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.splice(timers.indexOf(due), 1);
      now = due.at;
      due.fn();
      await settle();
    }
    now = until;
    await settle();
  };
  /** Sound reaches the microphone, in the 20 ms chunks pw-record sends, as time passes. */
  const hear = async (pcm: Buffer) => {
    for (let at = 0; at < pcm.length; at += 640) {
      mics.at(-1)?.audio(pcm.subarray(at, at + 640));
      now += 20;
    }
    await advance(0);
  };
  const listen = async (signal?: AbortSignal) => {
    const answer: { result: DictationResult | null } = { result: null };
    void dictation.listen(MARKET, signal).then((result) => { answer.result = result; });
    await settle();
    return answer;
  };
  /** Everything a dictation takes has been given back, exactly once. */
  const allLetGo = () => {
    expect(dictation.active).toBe(false);
    expect(mics.every((mic) => !mic.open)).toBe(true);
    expect(views.at(-1) ?? null).toBeNull();
    expect(ok.pressed).toBeNull();
    expect(timers).toEqual([]);
    expect(events.filter((e) => e === 'hold').length).toBe(events.filter((e) => e.startsWith('release')).length);
    expect(events.filter((e) => e === 'idle').length).toBe(1);
  };
  return { dictation, events, views, log, mics, ok, timers, advance, hear, listen, allLetGo };
}

describe('a dictation', () => {
  it('lets the wake word go, pauses, shows the bar, and only then opens the microphone; then gives it all back', async () => {
    const f = fixture();
    const answer = await f.listen();
    expect(f.events).toEqual(['clear', 'hold', 'bar:listening', 'mic']);
    expect(f.views).toEqual([{ phase: 'listening', caption: '', app: 'Sofa Market' }]);
    await f.hear(Buffer.concat([sound(300, ROOM), speech(800), sound(END_SILENCE_MS + 200, ROOM)]));
    expect(answer.result).toEqual({ ok: true, text: WORDS });
    expect(f.events).toEqual(['clear', 'hold', 'bar:listening', 'mic', 'mic closed', 'bar:thinking', 'bar:off', 'release:true:true', 'idle']);
    f.allLetGo();
  });
  it('sends a WAV of what was heard, after the microphone has closed', async () => {
    let open: boolean | undefined;
    const transcribe = vi.fn(async (_wav: Uint8Array) => { open = f.mics[0]!.open; return ' coffee\n beans '; });
    const f: ReturnType<typeof fixture> = fixture({ transcribe });
    const answer = await f.listen();
    await f.hear(Buffer.concat([sound(300, ROOM), speech(800), sound(2000, ROOM)]));
    const wav = Buffer.from(transcribe.mock.calls[0]![0]);
    expect(wav.toString('latin1', 0, 4)).toBe('RIFF');
    // Up to the end of speech and its silence, and nothing after it.
    expect(wav.length).toBeGreaterThan((300 + 800 + 1000) * 32);
    expect(wav.length).toBeLessThan((300 + 800 + 1500) * 32);
    expect(open).toBe(false);
    expect(answer.result).toEqual({ ok: true, text: 'coffee beans' });
  });
  it.each(['OK', 'Record'])('ends on %s', async (button) => {
    const f = fixture();
    const answer = await f.listen();
    await f.hear(Buffer.concat([sound(300, ROOM), speech(800)]));
    expect(answer.result).toBeNull();
    if (button === 'OK') f.ok.pressed!(); else f.dictation.finish();
    expect(f.mics[0]!.open).toBe(false);
    await settle();
    expect(answer.result).toEqual({ ok: true, text: WORDS });
    f.allLetGo();
  });
  it('ends at 15 seconds, however much is still being said', async () => {
    const f = fixture();
    const answer = await f.listen();
    await f.hear(speech(LISTEN_MAX_MS - 400));
    expect(f.mics[0]!.open).toBe(true);
    await f.advance(500);
    expect(f.mics[0]!.open).toBe(false);
    expect(answer.result).toEqual({ ok: true, text: WORDS });
    f.allLetGo();
  });
  it('gives up after 6 seconds of nothing, without asking the speech service', async () => {
    const transcribe = vi.fn(async () => 'Thank you');
    const f = fixture({ transcribe });
    const answer = await f.listen();
    await f.hear(sound(NO_SPEECH_MS - 200, ROOM));
    expect(answer.result).toBeNull();
    await f.advance(300);
    expect(answer.result).toEqual({ ok: false, error: 'failed', message: NOTHING_HEARD });
    expect(transcribe).not.toHaveBeenCalled();
    f.allLetGo();
  });
  it('says so too when OK is pressed before a word, and when the words come back empty', async () => {
    const early = fixture();
    const first = await early.listen();
    await early.hear(sound(500, ROOM));
    early.ok.pressed!();
    await settle();
    expect(first.result).toMatchObject({ error: 'failed', message: NOTHING_HEARD });
    early.allLetGo();
    const empty = fixture({ transcribe: async () => '' });
    const second = await empty.listen();
    await empty.hear(Buffer.concat([speech(800), sound(1400, ROOM)]));
    expect(second.result).toMatchObject({ error: 'failed', message: NOTHING_HEARD });
    empty.allLetGo();
  });
  it('waits for what is playing to pause, but not for long', async () => {
    const f = fixture({ hold: () => { f.events.push('hold'); return new Promise(() => undefined); } });
    await f.listen();
    expect(f.mics).toEqual([]);
    await f.advance(HOLD_WAIT_MS);
    expect(f.mics).toHaveLength(1);
    f.dictation.cancel('Back');
    f.allLetGo();
  });
});

describe('a dictation that is stopped', () => {
  it('Back: cancelled, what was playing plays again, and the press is used up', async () => {
    const f = fixture();
    const answer = await f.listen();
    expect(f.dictation.cancel('Back')).toBe(true);
    await settle();
    expect(answer.result).toEqual({ ok: false, error: 'failed', message: 'Cancelled' });
    expect(f.events).toContain('release:true:true');
    f.allLetGo();
    expect(f.dictation.cancel('Back')).toBe(false); // the next Back is the app's
  });
  it('Home: what it leaves stays paused, the music behind plays on', async () => {
    const f = fixture();
    await f.listen();
    f.dictation.cancel('Home', { resume: false, resumeBehind: true });
    expect(f.events).toContain('release:false:true');
    f.allLetGo();
  });
  it('a lock: answered as locked, and nothing plays behind it', async () => {
    const f = fixture();
    const answer = await f.listen();
    f.dictation.cancel('screen locked', { resume: false, locked: true });
    await settle();
    expect(answer.result).toMatchObject({ ok: false, error: 'locked' });
    expect(f.events).toContain('release:false:false');
    f.allLetGo();
  });
  it('the caller going away, at every stage', async () => {
    // Before anything is taken.
    const before = fixture();
    const gone = AbortSignal.abort();
    expect((await before.listen(gone)).result).toMatchObject({ ok: false, error: 'failed' });
    expect(before.events).toEqual([]);
    // While the wake word lets go: the microphone never opens.
    const early = fixture({ clear: () => new Promise((resolve) => { release = resolve; }) });
    let release: () => void = () => undefined;
    const a = new AbortController();
    await early.listen(a.signal);
    a.abort();
    release();
    await settle();
    expect(early.mics).toEqual([]);
    early.allLetGo();
    // While listening.
    const f = fixture();
    const b = new AbortController();
    const answer = await f.listen(b.signal);
    await f.hear(speech(400));
    b.abort();
    await settle();
    expect(answer.result).toMatchObject({ ok: false, error: 'failed', message: 'Cancelled' });
    f.allLetGo();
    // While the words are worked out: that stops too, and its late answer goes nowhere.
    let signal: AbortSignal | undefined;
    let words: (text: string) => void = () => undefined;
    const late = fixture({ transcribe: (_wav, s) => { signal = s; return new Promise((resolve) => { words = resolve; }); } });
    const c = new AbortController();
    await late.listen(c.signal);
    await late.hear(Buffer.concat([speech(800), sound(1400, ROOM)]));
    c.abort();
    expect(signal!.aborted).toBe(true);
    words(WORDS);
    await settle();
    late.allLetGo();
  });
  it('ignores sound still arriving afterwards, and an old caller going away during the next one', async () => {
    const f = fixture();
    const a = new AbortController();
    await f.listen(a.signal);
    f.dictation.cancel('Back');
    f.mics[0]!.audio(speech(800));
    f.mics[0]!.stopped();
    f.events.length = 0;
    await f.listen();
    a.abort();
    expect(f.dictation.active).toBe(true);
    expect(f.mics[1]!.open).toBe(true);
    f.dictation.cancel('Back');
    f.allLetGo();
  });
});

describe('a dictation that cannot be', () => {
  it('busy: another microphone, or another dictation', async () => {
    const f = fixture({ busy: () => true });
    expect((await f.listen()).result).toMatchObject({ ok: false, error: 'busy' });
    expect(f.events).toEqual([]);
    const g = fixture();
    const first = await g.listen();
    expect((await g.listen()).result).toMatchObject({ ok: false, error: 'busy' });
    expect(first.result).toBeNull(); // the first goes on
    expect(g.mics).toHaveLength(1);
    expect(g.mics[0]!.open).toBe(true);
  });
  it('locked, or a lock that cannot be read: the microphone never opens', async () => {
    for (const locked of [async () => true, async () => { throw new Error('no logind'); }]) {
      const f = fixture({ locked });
      expect((await f.listen()).result).toMatchObject({ ok: false, error: 'locked' });
      expect(f.mics).toEqual([]);
      expect(f.events).toEqual(['clear', 'bar:off', 'idle']);
    }
  });
  it('never opens the microphone when the bar cannot be shown', async () => {
    const f = fixture({ barReady: () => false });
    expect((await f.listen()).result).toMatchObject({ ok: false, error: 'failed' });
    expect(f.events).toEqual([]);
    const throws = fixture({ show: (view) => { if (view) throw new Error('no window'); } });
    expect((await throws.listen()).result).toMatchObject({ ok: false, error: 'failed' });
    expect(throws.mics).toEqual([]);
    expect(throws.dictation.active).toBe(false);
  });
  it('a microphone that will not open, stops by itself, or sends nothing', async () => {
    const throws = fixture({ mic: () => { throw new Error('no pw-record'); } });
    expect((await throws.listen()).result).toMatchObject({ error: 'failed', message: 'Microphone unavailable' });
    throws.allLetGo();
    const dies = fixture();
    const answer = await dies.listen();
    dies.mics[0]!.stopped();
    await settle();
    expect(answer.result).toMatchObject({ error: 'failed', message: 'Microphone unavailable' });
    dies.allLetGo();
    const mute = fixture();
    const nothing = await mute.listen();
    await mute.advance(NO_SPEECH_MS);
    expect(nothing.result).toMatchObject({ error: 'failed', message: 'Microphone unavailable' });
    mute.allLetGo();
    // One that has ended before it is even handed over is still closed.
    const stop = vi.fn();
    const at = fixture({ mic: (_audio, stopped) => { stopped(); return { stop }; } });
    await at.listen();
    expect(stop).toHaveBeenCalledOnce();
    at.allLetGo();
  });
  it.each([
    ['absent', 'Local speech recognition is unavailable', 'Local speech recognition is unavailable'],
    ['untrusted', DICTATION_UNTRUSTED, DICTATION_UNTRUSTED],
    // JSON.parse quotes what it could not read: that may be the words, so it is never passed on.
    ['talking nonsense', `Unexpected token 'c', "${WORDS}" is not valid JSON`, 'Speech recognition didn’t answer'],
  ])('the speech service %s', async (_what, thrown, message) => {
    const f = fixture({ transcribe: async () => { throw new Error(thrown); } });
    const answer = await f.listen();
    await f.hear(Buffer.concat([speech(800), sound(1400, ROOM)]));
    expect(answer.result).toEqual({ ok: false, error: 'failed', message });
    expect(f.log.join('\n')).not.toContain('coffee');
    f.allLetGo();
  });
  it('a speech service that never answers is given up, inside the control server’s 30 s', async () => {
    let signal: AbortSignal | undefined;
    const f = fixture({ transcribe: (_wav, s) => { signal = s; return new Promise(() => undefined); } });
    const answer = await f.listen();
    await f.hear(Buffer.concat([speech(800), sound(1400, ROOM)]));
    await f.advance(TRANSCRIBE_MAX_MS);
    expect(answer.result).toMatchObject({ error: 'failed', message: 'Speech recognition took too long' });
    expect(signal!.aborted).toBe(true);
    f.allLetGo();
    expect(HOLD_WAIT_MS + LISTEN_MAX_MS + TRANSCRIBE_MAX_MS).toBeLessThan(DICTATION_MAX_MS);
    expect(DICTATION_MAX_MS).toBeLessThan(30_000);
  });
  it('always ends, even when the steps before listening hang', async () => {
    const f = fixture({ clear: () => new Promise(() => undefined) });
    const answer = await f.listen();
    await f.advance(DICTATION_MAX_MS);
    expect(answer.result).toMatchObject({ error: 'failed', message: 'That took too long' });
    f.allLetGo();
  });
  it('one step of letting go that throws does not keep the others', async () => {
    const f = fixture({ level: () => { throw new Error('no window'); }, show: (view) => { f.events.push(view ? 'bar' : 'bar:off'); if (!view) throw new Error('gone'); } });
    const answer = await f.listen();
    f.dictation.cancel('Back');
    await settle();
    expect(answer.result).toMatchObject({ ok: false });
    expect(f.mics[0]!.open).toBe(false);
    expect(f.events.slice(-3)).toEqual(['bar:off', 'release:true:true', 'idle']);
  });
});

describe('with "Hey Nodie" armed', () => {
  it('the wake word lets go of the microphone first, stays off meanwhile, and arms again afterwards', async () => {
    let wakeMic = false;
    const handlers: { message(m: { type: string } & Record<string, unknown>): void }[] = [];
    const wake = new VoiceWake({
      mode: () => 'always', screen: () => 'app', enabled: () => true, busy: () => f.dictation.active, locked: async () => false,
      ping: async () => ({ busy: false, caps: ['ask', 'wake'] }),
      connect: async (h) => { handlers.push(h); return { send: () => undefined, close: () => undefined }; },
      mic: () => { wakeMic = true; return { stop: () => { wakeMic = false; } }; },
      adopt: () => { throw new Error('her name must not start an ask during a dictation'); },
      indicator: () => undefined, log: () => undefined,
    });
    const f: ReturnType<typeof fixture> = fixture({
      clear: () => wake.release('an app is listening'),
      idle: () => wake.update(),
      mic: (audio, stopped) => { expect(wakeMic).toBe(false); f.mics.push({ audio, stopped, open: true }); return { stop: () => { f.mics[0]!.open = false; } }; },
    });
    wake.update();
    await settle();
    handlers[0]!.message({ type: 'status', state: 'armed' });
    expect(wakeMic).toBe(true);
    await f.listen();
    expect(wakeMic).toBe(false);
    handlers[0]!.message({ type: 'result', woke: false }); // she has closed her side
    await settle();
    expect(f.mics[0]!.open).toBe(true);
    handlers[0]!.message({ type: 'status', state: 'wake' }); // late: nobody is listening to it
    await wake.tick();
    expect(wake.phase).toBe('idle');
    f.dictation.cancel('Back');
    await settle();
    expect(wake.phase).toBe('arming');
    wake.dispose();
  });
});

describe('OkButton', () => {
  function button(registers = true) {
    const waiting: (() => void)[] = [];
    const key = { callback: null as (() => void) | null };
    const ok = new OkButton({
      register: (callback) => { if (registers) key.callback = callback; return registers; },
      unregister: () => { key.callback = null; },
      released: () => new Promise((resolve) => { waiting.push(resolve); }),
    });
    const released = async () => { for (const done of waiting.splice(0)) done(); await settle(); };
    return { ok, key, released };
  }
  it('counts only once the press that asked for the dictation is released', async () => {
    const { ok, key, released } = button();
    const pressed = vi.fn();
    ok.take(pressed);
    expect(key.callback).toBeNull();
    expect(ok.press()).toBe(false);
    await released();
    key.callback!();
    expect(pressed).toHaveBeenCalledOnce();
  });
  it('gives the key back once it is up, so a held OK does not reach the app', async () => {
    const { ok, key, released } = button();
    const pressed = vi.fn();
    ok.take(pressed);
    await released();
    ok.letGo();
    key.callback!(); // still held: repeats
    expect(pressed).not.toHaveBeenCalled();
    await released();
    expect(key.callback).toBeNull();
  });
  it('never takes the key for a dictation that is already over, and keeps it for the next one', async () => {
    const { ok, key, released } = button();
    ok.take(vi.fn());
    ok.letGo();
    await released();
    expect(key.callback).toBeNull();
    ok.take(vi.fn());
    await released();
    ok.letGo();
    const second = vi.fn();
    ok.take(second);
    await released();
    key.callback!();
    expect(second).toHaveBeenCalledOnce();
  });
  it('works through whatever else of Sofa’s has the key (pointer mode), and leaves that its key', async () => {
    const { ok, released } = button(false);
    const pressed = vi.fn();
    ok.take(pressed);
    await released();
    expect(ok.press()).toBe(true);
    expect(pressed).toHaveBeenCalledOnce();
    ok.letGo();
    expect(ok.press()).toBe(false);
  });
});

// ---- the control socket ----------------------------------------------------------

const request = JSON.stringify({ v: 1, cmd: 'dictate', appId: 'sofa-market' });
const APPS: ControlApp[] = [
  { ...MARKET, type: 'web' }, { id: 'jellyfin', name: 'Jellyfin', type: 'desktop' }, { id: 'door', name: 'Door', type: 'camera' }, { id: 'hidden', name: 'Hidden', type: 'web' },
];
function control(over: Partial<ControlActions['dictation']> = {}, more: Partial<ControlActions> = {}) {
  const listen = vi.fn(async (): Promise<DictationResult> => ({ ok: true, text: WORDS }));
  const toast = vi.fn();
  const actions = {
    visible: (id: string) => APPS.find((a) => a.id === id && a.id !== 'hidden'),
    locked: async () => false, busy: () => false, toast, home: async () => undefined,
    dictation: { busy: () => false, inFront: async () => 'sofa-market', listen, ...over },
    ...more,
  } as unknown as ControlActions;
  return { listen, toast, dispatch: createControlDispatcher(actions) };
}

describe('the dictate command', () => {
  it('takes a tile id and nothing else', () => {
    expect(parseRequest(request)).toEqual({ cmd: 'dictate', appId: 'sofa-market' });
    for (const body of [{}, { appId: '' }, { appId: '/bin/sh' }, { appId: 7 }, { appId: 'sofa-market', seconds: 60 }]) {
      expect(parseRequest(JSON.stringify({ v: 1, cmd: 'dictate', ...body }))).toMatchObject({ ok: false, error: 'invalid' });
    }
  });
  it('answers with the words, which are never logged or shown', async () => {
    const { dispatch, listen, toast } = control();
    const logs: string[] = [];
    expect(await handleLine(request, dispatch, new RateLimiter(), (l) => logs.push(l))).toEqual({ ok: true, text: WORDS });
    expect(listen).toHaveBeenCalledWith(expect.objectContaining(MARKET), expect.any(AbortSignal));
    expect(logs).toEqual(['Control: dictate sofa-market ok']);
    expect(toast).not.toHaveBeenCalled();
  });
  it('never logs the words on its own account either', async () => {
    const f = fixture();
    await f.listen();
    await f.hear(Buffer.concat([speech(800), sound(1400, ROOM)]));
    expect(f.log).toEqual(['Dictation: listening for sofa-market', 'Dictation: heard the end (silence)', 'Dictation: done (12 chars)']);
  });
  it('has no way to write a recording or the words to a file', () => {
    expect(readFileSync(join(__dirname, '..', 'src', 'main', 'app-dictation.ts'), 'utf8')).not.toMatch(/node:fs|writeFile|createWriteStream/);
  });
  it.each([
    ['an unknown id', 'nope', {}], ['a hidden tile', 'hidden', {}], ['a desktop app', 'jellyfin', {}], ['a camera', 'door', {}],
    ['an app behind another', 'sofa-market', { inFront: async () => 'jellyfin' }], ['an app behind Home or the panel', 'sofa-market', { inFront: async () => null }],
  ])('refuses %s as invalid', async (_what, appId, over) => {
    const { dispatch, listen } = control(over);
    expect(await dispatch({ cmd: 'dictate', appId })).toMatchObject({ ok: false, error: 'invalid' });
    expect(listen).not.toHaveBeenCalled();
  });
  it('refuses as locked and as busy, before anything listens', async () => {
    for (const locked of [async () => true, async () => { throw new Error('no logind'); }]) {
      const { dispatch, listen } = control({}, { locked });
      expect(await dispatch({ cmd: 'dictate', appId: 'sofa-market' })).toMatchObject({ ok: false, error: 'locked' });
      expect(listen).not.toHaveBeenCalled();
    }
    // The keyboard's microphone means the panel is in front: that is still "busy", not "invalid".
    const mic = control({ busy: () => true, inFront: async () => null });
    expect(await mic.dispatch({ cmd: 'dictate', appId: 'sofa-market' })).toMatchObject({ ok: false, error: 'busy' });
    const menu = control({}, { busy: () => true });
    expect(await menu.dispatch({ cmd: 'dictate', appId: 'sofa-market' })).toMatchObject({ ok: false, error: 'busy' });
    expect(mic.listen).not.toHaveBeenCalled();
    expect(menu.listen).not.toHaveBeenCalled();
  });
  it.each(['busy', 'locked', 'failed'] as const)('passes on %s from the listening', async (error) => {
    const { dispatch } = control({ listen: async () => ({ ok: false, error, message: 'why' }) });
    expect(await dispatch({ cmd: 'dictate', appId: 'sofa-market' })).toEqual({ ok: false, error, message: 'why' });
  });
  it('counts as one of the ten requests a minute', async () => {
    const limiter = new RateLimiter(1, 60_000, () => 0);
    const { dispatch, listen } = control();
    expect(await handleLine(request, dispatch, limiter)).toMatchObject({ ok: true });
    expect(await handleLine(request, dispatch, limiter)).toMatchObject({ ok: false, error: 'rate_limited' });
    expect(listen).toHaveBeenCalledOnce();
  });
  it('holds other commands up only while it listens', async () => {
    const f = fixture();
    const { dispatch } = control({ busy: () => f.dictation.active, listen: (app, gone) => f.dictation.listen(app, gone) });
    const caller = new AbortController();
    const first = dispatch({ cmd: 'dictate', appId: 'sofa-market' }, caller.signal);
    await settle();
    expect(await dispatch({ cmd: 'home' })).toMatchObject({ ok: false, error: 'busy' });
    expect(await dispatch({ cmd: 'dictate', appId: 'sofa-market' })).toMatchObject({ ok: false, error: 'busy' });
    caller.abort();
    expect(await first).toMatchObject({ ok: false, error: 'failed' });
    expect(await dispatch({ cmd: 'home' })).toEqual({ ok: true });
    f.allLetGo();
  });
  it('is stopped when the server gives up on the request', async () => {
    const f = fixture();
    const { dispatch } = control({ listen: (app, gone) => f.dictation.listen(app, gone) });
    expect(await handleLine(request, dispatch, new RateLimiter(), undefined, 20)).toMatchObject({ ok: false, error: 'failed' });
    f.allLetGo();
  });
});

describe('a caller on the socket', () => {
  async function served(use: (path: string, f: ReturnType<typeof fixture>) => Promise<void>) {
    const runtime = mkdtempSync(join(tmpdir(), 'sofa-dictate-'));
    const f = fixture();
    const { dispatch } = control({ busy: () => f.dictation.active, listen: (app, gone) => f.dictation.listen(app, gone) });
    const server = new ControlServer({ demo: false, env: { XDG_RUNTIME_DIR: runtime }, dispatch, probeMs: 20 });
    try { await use((await server.start())!, f); } finally { server.dispose(); rmSync(runtime, { recursive: true, force: true }); }
  }
  const listening = (f: ReturnType<typeof fixture>) => vi.waitFor(() => expect(f.mics[0]?.open).toBe(true));

  it('gets the words', () => served(async (path, f) => {
    const socket = connect(path);
    let text = '';
    socket.on('data', (d) => { text += d; });
    socket.write(`${request}\n`);
    await listening(f);
    await f.hear(Buffer.concat([speech(800), sound(1400, ROOM)]));
    await new Promise((resolve) => socket.once('close', resolve));
    expect(text).toBe(`{"ok":true,"text":"${WORDS}"}\n`);
  }));
  it.each([['closes the connection', 'end'], ['is killed', 'destroy']] as const)('that %s closes the microphone, and the next command is not held up', (_what, how) => served(async (path, f) => {
    const socket = connect(path);
    socket.on('error', () => undefined);
    socket.write(`${request}\n`);
    await listening(f);
    if (how === 'end') socket.end(() => socket.destroy()); else socket.destroy();
    await vi.waitFor(() => expect(f.mics[0]!.open).toBe(false));
    f.allLetGo();
    const next = connect(path);
    let text = '';
    next.on('data', (d) => { text += d; });
    next.write('{"v":1,"cmd":"home"}\n');
    await new Promise((resolve) => next.once('close', resolve));
    expect(text).toBe('{"ok":true}\n');
  }));
  it('that only stops sending is still listened for, and reads one line of JSON', () => served(async (path, f) => {
    const socket = connect({ path, allowHalfOpen: true });
    let text = '';
    socket.on('data', (d) => { text += d; });
    socket.end(`${request}\n`);
    await listening(f);
    await new Promise((resolve) => setTimeout(resolve, 80)); // a few looks at whether it is still there
    expect(f.mics[0]!.open).toBe(true);
    await f.hear(Buffer.concat([speech(800), sound(1400, ROOM)]));
    await new Promise((resolve) => socket.once('end', resolve));
    expect(text).toMatch(/^ +\{"ok":true,"text":"coffee beans"\}\n$/);
    expect(JSON.parse(text) as ControlReply).toEqual({ ok: true, text: WORDS });
  }));
});

// ---- the launcher's side (index.ts), run with stand-ins and without Electron --------

describe('the remote and the screen during a dictation', () => {
  const source = ts.createSourceFile('index.ts', readFileSync(join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8'), ts.ScriptTarget.Latest, true);
  function mainFunction(name: string, ports: Record<string, unknown>) {
    const declaration = source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name)!;
    const js = ts.transpileModule(declaration.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    return new Function(...Object.keys(ports), `${js}; return ${name};`)(...Object.values(ports));
  }
  function remote(active = true) {
    const dictation = { active, cancel: vi.fn(() => true), finish: vi.fn() };
    const voice = { cancel: vi.fn(() => false), record: vi.fn() };
    const goHome = vi.fn();
    const openKeyboard = vi.fn();
    const sendKeysToApp = vi.fn();
    const press = mainFunction('onAction', {
      quitting: false, buttonTesting: false, debouncer: { allow: () => true }, dictation, voice, pointer: { active: false, stop: vi.fn() },
      launcherInFront: () => false, panelOpen: () => false, apps: { foreground: 'sofa-market', appForWindow: async () => null }, containersViewOpen: false, guideReturnTo: null,
      wm: { activeWindow: async () => '7' }, backKeyFor: () => 'alt+Left', sendKeysToApp, goHome, keyboardTarget: null, openKeyboard, sendAction: vi.fn(),
    }) as (action: string) => Promise<void>;
    return { press, dictation, voice, goHome, openKeyboard, sendKeysToApp };
  }
  it('Back stops it and does nothing else', async () => {
    const r = remote();
    await r.press('back');
    expect(r.dictation.cancel).toHaveBeenCalledExactlyOnceWith('Back');
    expect(r.sendKeysToApp).not.toHaveBeenCalled();
    expect(r.goHome).not.toHaveBeenCalled();
    const idle = remote(false);
    await idle.press('back');
    expect(idle.sendKeysToApp).toHaveBeenCalledWith('alt+Left');
  });
  it('Home stops it and goes Home, leaving what is in front paused', async () => {
    const r = remote();
    await r.press('home');
    expect(r.dictation.cancel).toHaveBeenCalledWith('Home', { resume: false, resumeBehind: true });
    expect(r.goHome).toHaveBeenCalledOnce();
  });
  it('Record ends the listening and does not ask Nod.ie', async () => {
    const r = remote();
    await r.press('nodieTalk');
    expect(r.dictation.finish).toHaveBeenCalledOnce();
    expect(r.dictation.cancel).not.toHaveBeenCalled();
    expect(r.voice.record).not.toHaveBeenCalled();
  });
  it('Input stops it before the keyboard, with its own microphone, opens', async () => {
    const r = remote();
    await r.press('input');
    expect(r.dictation.cancel).toHaveBeenCalledOnce();
    expect(r.openKeyboard).toHaveBeenCalledOnce();
  });

  function screen(over: { home?: boolean; panel?: boolean; front?: string | null; leaving?: boolean }) {
    const dictation = { appId: 'sofa-market', cancel: vi.fn() };
    const ports = { launcherInFront: () => over.home ?? false, panelOpen: () => over.panel ?? false };
    mainFunction('checkDictation', { ...ports, dictation, leavingSession: over.leaving ?? false, appInFront: async () => over.front ?? null })();
    return dictation;
  }
  it('stops when Home, the panel or another app has the screen, and not for a moment between windows', async () => {
    const stopped = [screen({ home: true }), screen({ panel: true }), screen({ leaving: true }), screen({ front: 'jellyfin' })];
    const goesOn = [screen({ front: 'sofa-market' }), screen({ front: null })];
    await settle();
    for (const dictation of stopped) expect(dictation.cancel).toHaveBeenCalledOnce();
    for (const dictation of goesOn) expect(dictation.cancel).not.toHaveBeenCalled();
  });
  it('finds no app in front on Home, behind the panel or when the window is nobody’s', async () => {
    const find = (over: Record<string, unknown>) => mainFunction('appInFront', {
      launcherInFront: () => false, panelOpen: () => false, wm: { activeWindow: async () => '7' }, apps: { appForWindow: async () => ({ id: 'sofa-market' }) }, ...over,
    })() as Promise<string | null>;
    expect(await find({})).toBe('sofa-market');
    expect(await find({ launcherInFront: () => true })).toBeNull();
    expect(await find({ panelOpen: () => true })).toBeNull();
    expect(await find({ apps: { appForWindow: async () => null } })).toBeNull();
  });
});
