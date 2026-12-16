import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { getEventListeners } from 'node:events';
import type { VoiceBarView } from '../src/shared/types';
import {
  AppDictation, AWAY_MS, BAR_WAIT_MS, COOL_DOWN_MS, DICTATION_MAX_MS, END_SILENCE_MS, HOLD_WAIT_MS, LEFT_FOR_HOME, LISTEN_BURST_MS, LISTEN_MAX_MS, LISTEN_MIN_MS, LISTEN_SHARE, LOCK_GRACE_MS, NO_BAR, NO_SPEECH_MS, NOTHING_HEARD,
  OkButton, PLAY_AGAIN, REST_MS, SETTLE_MAX_MS, SpeechEnd, STAY_PAUSED, TRANSCRIBE_MAX_MS, WATCH_WAIT_MS, wavFile,
  type AppDictationDeps, type DictationResult,
} from '../src/main/app-dictation';
import { createControlDispatcher, type ControlActions, type ControlApp } from '../src/main/control-dispatch';
import { BACKGROUNDS } from '../src/shared/backgrounds';
import { ControlServer, DictateLimiter, handleLine, parseRequest, RateLimiter, type ControlReply } from '../src/main/control-server';
import { mediaCommand } from '../src/main/media-command';
import { MediaHold, type HoldApp } from '../src/main/media-hold';
import { FakePlaybackController } from '../src/main/mpris';
import { DICTATION_UNTRUSTED } from '../src/main/text-input';
import { VoiceWake } from '../src/main/voice-wake';
import { PanelQueue } from '../src/main/panel-queue';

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
  it('does not take somebody talking without a gap for the room, however long', () => {
    const ears = hear(sound(400, ROOM), sound(12_000, VOICE));
    expect(ears.speech).toBe(true);
    expect(ears.ended).toBe(false);
    ears.push(sound(1300, ROOM));
    expect(ears.ended).toBe(true);
  });
  it('still ends when the room has become somewhat louder meanwhile', () => {
    expect(hear(sound(400, ROOM), speech(5400, VOICE, -55), sound(1300, -48)).ended).toBe(true);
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

interface FakeMic { audio: (pcm: Buffer) => void; stopped: () => void; open: boolean; stops: boolean[]; exit: () => void; openedAt: number; closedAt: number }

const WINDOW = '41943047';
/** Everything outside a dictation, which a test may change while it runs. `slowExit`: the recorder stays until the test calls its `exit`. */
interface World { window: string | null; owner: string | null; offered: boolean; locked: boolean; showing: boolean; slowExit: boolean; watchSpeaks: boolean }

function fixture(over: Partial<AppDictationDeps> = {}) {
  let now = 0;
  const timers: { fn: () => void; at: number }[] = [];
  const events: string[] = [];
  const views: (VoiceBarView | null)[] = [];
  const log: string[] = [];
  const mics: FakeMic[] = [];
  const ok = { pressed: null as (() => void) | null };
  const world: World = { window: WINDOW, owner: MARKET.id, offered: true, locked: false, showing: true, slowExit: false, watchSpeaks: true };
  const watches: { tell: (window: string | null) => void; on: boolean }[] = [];
  const deps: AppDictationDeps = {
    barReady: () => true,
    busy: () => false,
    locked: async () => world.locked,
    activeWindow: async () => world.window,
    owner: async (window) => (window === WINDOW ? world.owner : null),
    offered: () => world.offered,
    watch: (tell) => {
      const watch = { tell: (window: string | null) => { if (watch.on) tell(window); }, on: true };
      watches.push(watch);
      if (world.watchSpeaks) void Promise.resolve().then(() => watch.tell(world.window)); // as the real one: what is in front now, a moment later
      return () => { watch.on = false; };
    },
    clear: async () => { events.push('clear'); },
    idle: () => { events.push('idle'); },
    hold: async () => { events.push('hold'); },
    release: async (_owner, { resume, resumeBehind }) => { events.push(`release:${resume}:${resumeBehind}`); },
    // As the real one: the questions take a while, the opening does not, and a stopped recorder exits later.
    prepareMic: async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
      return (audio, stopped) => {
        let exited: () => void = () => undefined;
        const closed = new Promise<void>((resolve) => { exited = resolve; });
        const mic: FakeMic = { audio, stopped, open: true, stops: [], openedAt: now, closedAt: NaN, exit: () => { mic.open = false; mic.closedAt = now; events.push('mic closed'); exited(); } };
        mics.push(mic);
        events.push('mic');
        return {
          closed,
          stop: (at = false) => { mic.stops.push(at); if (!world.slowExit) void (async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); if (mic.open) mic.exit(); })(); },
        };
      };
    },
    draw: async (view) => { views.push(view); events.push(`bar:${view.phase}`); return () => world.showing; },
    show: (view) => { views.push(view); events.push(view ? `bar:${view.phase}` : 'bar:off'); },
    level: () => undefined,
    ok: { take: (pressed) => { ok.pressed = pressed; }, letGo: () => { ok.pressed = null; } },
    transcribe: vi.fn(async () => WORDS),
    log: (line) => { log.push(line); },
    now: () => now,
    setTimer: (fn, ms) => { const timer = { fn, at: now + ms }; timers.push(timer); return timer; },
    clearTimer: (timer) => { const at = timers.indexOf(timer as typeof timers[number]); if (at >= 0) timers.splice(at, 1); },
    ...over,
  };
  const dictation = new AppDictation(deps);
  const advance = async (ms: number) => {
    const until = now + ms;
    for (;;) {
      const due = timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.splice(timers.indexOf(due), 1);
      now = Math.max(now, due.at);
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
  const listen = async (signal?: AbortSignal, app = MARKET) => {
    const answer: { result: DictationResult | null } = { result: null };
    void dictation.listen(app, signal).then((result) => { answer.result = result; });
    await settle();
    return answer;
  };
  /** Another window, or none, comes to the front. */
  const front = async (window: string | null) => { world.window = window; for (const watch of watches) watch.tell(window); await settle(); };
  const cancel = async (...args: Parameters<AppDictation['cancel']>) => { const was = dictation.cancel(...args); await settle(); return was; };
  /** Everything a dictation takes has been given back, exactly once. */
  const allLetGo = () => {
    expect(dictation.active).toBe(false);
    expect(mics.every((mic) => !mic.open)).toBe(true);
    expect(watches.every((watch) => !watch.on)).toBe(true);
    expect(views.at(-1) ?? null).toBeNull();
    expect(ok.pressed).toBeNull();
    expect(timers).toEqual([]);
    expect(events.filter((e) => e === 'hold').length).toBe(events.filter((e) => e.startsWith('release')).length);
    expect(events.filter((e) => e === 'idle').length).toBe(1);
  };
  return { dictation, deps, world, watches, events, views, log, mics, ok, timers, advance, hear, listen, front, cancel, allLetGo, now: () => now };
}
type Fixture = ReturnType<typeof fixture>;
/** One sentence, and the silence after it. */
const SENTENCE = Buffer.concat([sound(300, ROOM), speech(800), sound(END_SILENCE_MS + 200, ROOM)]);

describe('a dictation', () => {
  it('lets the wake word go, pauses, shows the bar, and only then opens the microphone; then gives it all back', async () => {
    const f = fixture();
    const answer = await f.listen();
    expect(f.events).toEqual(['clear', 'hold', 'bar:listening', 'mic']);
    expect(f.views).toEqual([{ phase: 'listening', caption: '', app: 'Sofa Market' }]);
    await f.hear(SENTENCE);
    expect(answer.result).toEqual({ ok: true, text: WORDS });
    expect(f.events).toEqual(['clear', 'hold', 'bar:listening', 'mic', 'mic closed', 'bar:thinking', 'bar:off', 'idle', 'release:true:true']);
    f.allLetGo();
  });
  it('sends a WAV of what was heard, after the microphone has closed', async () => {
    let open: boolean | undefined;
    const transcribe = vi.fn(async (_wav: Uint8Array) => { open = f.mics[0]!.open; return ' coffee\n beans '; });
    const f: Fixture = fixture({ transcribe });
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
    expect(f.mics[0]!.stops).toEqual([true]);
    await settle();
    expect(answer.result).toEqual({ ok: true, text: WORDS });
    f.allLetGo();
  });
  it('`finish` is for the listening only, so Record is Record again while the words are worked out', async () => {
    const f = fixture({ transcribe: () => new Promise(() => undefined) });
    expect(f.dictation.finish()).toBe(false);
    f.world.slowExit = true;
    await f.listen();
    await f.hear(speech(800));
    expect(f.dictation.finish()).toBe(true);
    expect(f.dictation.finish()).toBe(false);
    f.mics[0]!.exit();
    await settle();
    expect(f.views.at(-1)).toMatchObject({ phase: 'thinking' });
    expect(f.dictation.finish()).toBe(false);
  });
  it('gives OK back to the app when the listening ends, not when the words are there', async () => {
    const f = fixture({ transcribe: () => new Promise(() => undefined) });
    await f.listen();
    expect(f.ok.pressed).not.toBeNull();
    await f.hear(SENTENCE);
    expect(f.views.at(-1)).toMatchObject({ phase: 'thinking' });
    expect(f.ok.pressed).toBeNull();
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
    await f.cancel('Back');
    f.allLetGo();
  });
});

describe('until the recorder has really exited', () => {
  it.each(['heard the end', 'stopped', 'locked'])('%s: the bar stays up, the wake word off and the answer waits; nothing more is recorded', async (how) => {
    const f = fixture();
    f.world.slowExit = true;
    const answer = await f.listen();
    await f.hear(speech(800));
    if (how === 'heard the end') f.ok.pressed!();
    else f.dictation.cancel(how, { locked: how === 'locked' });
    f.mics[0]!.audio(speech(5000));
    await settle();
    expect(f.mics[0]!.stops).toContain(true); // at once, not asked politely
    expect(f.views.at(-1)).toMatchObject({ phase: 'listening' });
    expect(f.dictation.active).toBe(true);
    expect(f.events).not.toContain('idle');
    expect(f.deps.transcribe).not.toHaveBeenCalled();
    expect(answer.result).toBeNull();
    expect((await f.listen()).result).toMatchObject({ error: 'busy' });
    f.mics[0]!.exit();
    await settle();
    expect(answer.result).not.toBeNull();
    if (how === 'heard the end') expect(vi.mocked(f.deps.transcribe).mock.calls[0]![0].length).toBeLessThan(1000 * 32);
    f.allLetGo();
  });
  it('a cancel while it is on its way out after the speech counts, and lets go once', async () => {
    const f = fixture();
    f.world.slowExit = true;
    const answer = await f.listen();
    await f.hear(speech(800));
    f.ok.pressed!();
    f.dictation.cancel('Back', { byHand: true });
    f.mics[0]!.exit();
    await settle();
    expect(answer.result).toMatchObject({ message: 'Cancelled' });
    expect(f.deps.transcribe).not.toHaveBeenCalled();
    f.allLetGo();
  });
});

describe('a dictation that is stopped', () => {
  it('Back: cancelled, what was playing plays again, and the press is used up', async () => {
    const f = fixture();
    const answer = await f.listen();
    expect(await f.cancel('Back')).toBe(true);
    expect(answer.result).toEqual({ ok: false, error: 'failed', message: 'Cancelled' });
    expect(f.events).toContain('release:true:true');
    f.allLetGo();
    expect(await f.cancel('Back')).toBe(false); // the next Back is the app's
  });
  it('a lock: answered as locked, and nothing plays behind it', async () => {
    const f = fixture();
    const answer = await f.listen();
    await f.cancel('screen locked', { locked: true });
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
  it('ignores whatever still arrives from it during the next one', async () => {
    const f = fixture();
    const a = new AbortController();
    await f.listen(a.signal);
    await f.cancel('Back');
    f.mics[0]!.audio(speech(800));
    f.mics[0]!.stopped();
    await f.advance(REST_MS);
    f.events.length = 0;
    await f.listen();
    a.abort();
    f.mics[0]!.stopped();
    await settle();
    expect(f.dictation.active).toBe(true);
    expect(f.mics[1]!.open).toBe(true);
    await f.cancel('Back');
    f.allLetGo();
  });
});

describe('what it paused, when something takes the screen from its app', () => {
  const HOME = LEFT_FOR_HOME;
  async function leaving(go: (f: Fixture) => Promise<unknown>) {
    const f = fixture();
    await f.listen();
    const left = f.dictation.leave('Home', HOME, () => { expect(f.mics[0]!.stops).toEqual([true]); return go(f); }).catch((error: Error) => error.message);
    await settle();
    return { f, left };
  }
  it('stays held until that is done, then goes as asked', async () => {
    let done: () => void = () => undefined;
    const { f, left } = await leaving((g) => new Promise<void>((resolve) => { done = () => { g.world.window = '99'; resolve(); }; }));
    expect(f.mics[0]!.open).toBe(false);
    expect(f.dictation.active).toBe(false);
    expect(f.events.join()).not.toContain('release');
    done();
    await left;
    await settle();
    expect(f.events).toContain('release:false:true');
    f.allLetGo();
  });
  it('plays again when it fails, by throwing or by leaving the same window in front', async () => {
    const throws = await leaving(async () => { throw new Error('no such app'); });
    expect(await throws.left).toBe('no such app');
    const refuses = await leaving(async () => ({ ok: false }));
    expect(await refuses.left).toEqual({ ok: false });
    for (const { f } of [throws, refuses]) {
      await settle();
      expect(f.events).toContain('release:true:true');
      f.allLetGo();
    }
  });
  it('without a dictation it is simply done, and one inside another is dealt with once', async () => {
    const f = fixture();
    expect(await f.dictation.leave('Home', HOME, async () => 'there')).toBe('there');
    expect(f.events).toEqual([]);
    await f.listen();
    await f.dictation.leave('Home', HOME, () => f.dictation.leave('Home again', STAY_PAUSED, async () => { f.world.window = '99'; }));
    await settle();
    expect(f.events.filter((e) => e.startsWith('release'))).toEqual(['release:false:true']);
  });
  /** Every way to end it and then do something. */
  const WAYS: [string, (f: Fixture, go: () => Promise<unknown>) => Promise<unknown>][] = [
    ['the Home button', (f, go) => f.dictation.leave('Home', HOME, go, { byHand: true })], ['an app opening', (f, go) => f.dictation.leave('an app is opening', STAY_PAUSED, go)],
    ['Record', (f, go) => f.dictation.leave('Record', PLAY_AGAIN, go)],
    ...['home', 'open', 'background', 'media'].map((cmd): [string, (f: Fixture, go: () => Promise<unknown>) => Promise<unknown>] => [`Nod.ie: ${cmd}`, (f, go) => f.dictation.giveWay(cmd, go)]),
  ];
  it.each(WAYS)('%s waits until the microphone has really closed and the bar is down', async (_what, way) => {
    for (const already of [false, true]) { // ended a moment ago by something else, and still closing
      const f = fixture();
      f.world.slowExit = true;
      await f.listen();
      if (already) await f.cancel('Back');
      const go = vi.fn(async () => { expect(f.mics[0]!.open).toBe(false); expect(f.views.at(-1)).toBeNull(); return 'done'; });
      const left = way(f, go);
      await f.advance(SETTLE_MAX_MS / 2);
      expect(f.mics[0]!.stops).toEqual([true]);
      expect(go).not.toHaveBeenCalled();
      f.mics[0]!.exit();
      expect(await left).toBe('done');
      await settle();
      expect(f.dictation.active).toBe(false);
      expect(f.timers).toEqual([]);
    }
  });
  it.each(WAYS)('%s does not wait for ever for a recorder that never exits, nor twice', async (_what, way) => {
    const f = fixture();
    f.world.slowExit = true;
    await f.listen();
    const go = vi.fn(async () => undefined);
    const left = way(f, () => f.dictation.leave('Home again', HOME, go));
    await f.advance(SETTLE_MAX_MS - 1);
    expect(go).not.toHaveBeenCalled();
    await f.advance(1);
    expect(go).toHaveBeenCalledOnce();
    await left;
  });
  it('without one, or once the microphone has closed, nothing is waited for', async () => {
    const idle = fixture();
    const go = vi.fn(async () => undefined);
    void idle.dictation.leave('Home', HOME, go);
    expect(go).toHaveBeenCalledOnce(); // not even a turn later
    const f = fixture({ transcribe: () => new Promise(() => undefined) });
    await f.listen();
    await f.hear(SENTENCE);
    const opened = vi.fn(async () => undefined);
    void f.dictation.leave('an app is opening', STAY_PAUSED, opened);
    await settle(); // no time has passed
    expect(opened).toHaveBeenCalledOnce();
  });
  it('`settled` waits for it to play again, but not for long', async () => {
    let released: () => void = () => undefined;
    const f = fixture({ release: () => new Promise<void>((resolve) => { released = resolve; }) });
    await f.dictation.settled(); // nothing yet
    const done = vi.fn();
    for (const end of [async () => { released(); await settle(); }, () => f.advance(SETTLE_MAX_MS)]) {
      await f.listen();
      await f.cancel('the panel is opening');
      done.mockClear();
      void f.dictation.settled().then(done);
      await settle();
      expect(done).not.toHaveBeenCalled();
      await end();
      expect(done).toHaveBeenCalledOnce();
      await f.advance(REST_MS);
    }
    expect(f.timers).toEqual([]);
  });
});

describe('the window it was asked for in', () => {
  const NOT_IN_FRONT = { ok: false, error: 'invalid', message: 'Sofa Market isn’t in front' };
  it('belongs to the app that asks, or nothing happens', async () => {
    for (const world of [{ owner: 'jellyfin' }, { owner: null }, { window: '99' }]) {
      const f = fixture();
      Object.assign(f.world, world);
      expect((await f.listen()).result).toEqual(NOT_IN_FRONT);
      expect(f.events).toEqual(['bar:off', 'idle']);
      f.allLetGo();
    }
  });
  it('another one in front ends it at once, even another of the same app', async () => {
    const f = fixture();
    const answer = await f.listen();
    await f.advance(AWAY_MS * 2);
    expect(f.mics[0]!.open).toBe(true);
    f.watches[0]!.tell('41943099');
    expect(f.mics[0]!.stops).toEqual([true]);
    f.watches[0]!.tell(WINDOW); // and back: too late
    await settle();
    expect(answer.result).toEqual({ ok: false, error: 'failed', message: 'Cancelled' });
    expect(f.log.join('\n')).toContain('another window is in front');
    await f.advance(LOCK_GRACE_MS);
    f.allLetGo();
  });
  it('none at all, or no telling, is allowed for a moment and no longer', async () => {
    const f = fixture();
    const answer = await f.listen();
    await f.front(null);
    await f.advance(AWAY_MS - 1);
    await f.front(WINDOW);
    await f.advance(AWAY_MS * 2);
    expect(f.mics[0]!.open).toBe(true);
    await f.front(null);
    await f.advance(AWAY_MS);
    expect(answer.result).toMatchObject({ ok: false, error: 'failed' });
    expect(f.log.join('\n')).toContain('no telling which window is in front');
    await f.advance(LOCK_GRACE_MS);
    f.allLetGo();
  });
  it('cancelled while its words wait for the window: that wait is over as well, and nothing is given', async () => {
    let words: (text: string) => void = () => undefined;
    let waited: Promise<unknown> | undefined; // what the dictation does with the words, to its end
    const f = fixture({ transcribe: () => {
      const made = new Promise<string>((resolve) => { words = resolve; });
      const then = made.then.bind(made);
      return Object.assign(made, { then: (...args: Parameters<typeof then>) => (waited = then(...args)) }) as Promise<string>;
    } });
    const answer = await f.listen();
    await f.hear(SENTENCE);
    await f.front(null);
    words(WORDS);
    await settle();
    const over = vi.fn();
    void waited!.then(over);
    await settle();
    expect(over).not.toHaveBeenCalled();
    await f.cancel('Back');
    expect(over).toHaveBeenCalledOnce();
    expect(answer.result).toEqual({ ok: false, error: 'failed', message: 'Cancelled' });
    expect(f.log.join()).not.toContain('done');
    f.allLetGo();
  });
  it('looks again for its window as often as it takes without leaving anything behind', async () => {
    let words: (text: string) => void = () => undefined;
    let signal: AbortSignal | undefined;
    const f = fixture({ transcribe: (_wav, stop) => { signal = stop; return new Promise((resolve) => { words = resolve; }); } });
    const answer = await f.listen();
    await f.hear(SENTENCE);
    await f.front(null);
    words(WORDS);
    await settle();
    for (let waited = 0; waited < AWAY_MS - 100; waited += 100) {
      expect(getEventListeners(signal!, 'abort')).toHaveLength(1);
      await f.advance(100);
    }
    await f.front(WINDOW);
    await f.advance(100);
    expect(answer.result).toEqual({ ok: true, text: WORDS });
    expect(getEventListeners(signal!, 'abort')).toHaveLength(0);
  });
  describe('while no window is known to be in front', () => {
    /** Its words are being worked out, and come when the test says so. */
    async function working() {
      let words: (text: string) => void = () => undefined;
      const f = fixture({ transcribe: () => new Promise((resolve) => { words = resolve; }) });
      const answer = await f.listen();
      await f.hear(SENTENCE);
      expect(f.views.at(-1)).toMatchObject({ phase: 'thinking' });
      return { f, answer, arrive: async () => { words(WORDS); await settle(); } };
    }
    it('its words wait, and are given once its window is back', async () => {
      const { f, answer, arrive } = await working();
      await f.front(null);
      await arrive();
      await f.advance(AWAY_MS - 100);
      expect(answer.result).toBeNull();
      await f.front(WINDOW);
      await f.advance(100);
      expect(answer.result).toEqual({ ok: true, text: WORDS });
      f.allLetGo();
    });
    it('its words are never given when it stays away, or another window comes', async () => {
      for (const next of [null, '99']) {
        const { f, answer, arrive } = await working();
        await f.front(null);
        await arrive();
        await f.front(next);
        await f.advance(AWAY_MS);
        expect(answer.result).toEqual({ ok: false, error: 'failed', message: 'Cancelled' });
        expect(f.log.join()).not.toContain('done');
        await f.advance(LOCK_GRACE_MS);
        f.allLetGo();
      }
    });
    it('what is heard is dropped, and the listening goes on as it was', async () => {
      const transcribe = vi.fn(async (_wav: Uint8Array) => WORDS);
      const f = fixture({ transcribe });
      const answer = await f.listen();
      await f.hear(speech(800));
      await f.front(null);
      await f.hear(Buffer.alloc(200 * 32, 0x55));
      expect(f.mics[0]!.open).toBe(true);
      await f.front(WINDOW);
      await f.hear(Buffer.concat([speech(600), sound(END_SILENCE_MS + 200, ROOM)]));
      expect(answer.result).toEqual({ ok: true, text: WORDS });
      const wav = Buffer.from(transcribe.mock.calls[0]![0]);
      expect(wav.includes(Buffer.alloc(8, 0x55))).toBe(false);
      expect(wav.length).toBeGreaterThan((800 + 600 + 1000) * 32); // all the rest of it is there
      f.allLetGo();
    });
  });
  it('is the first one the watch names; with none named in time, or no watch, nothing happens', async () => {
    const late = fixture();
    late.world.window = null;
    const answer = await late.listen();
    await late.advance(WATCH_WAIT_MS - 100);
    expect(late.events).toEqual([]);
    await late.front(WINDOW);
    expect(answer.result).toBeNull();
    expect(late.mics).toHaveLength(1);
    const never = fixture();
    never.world.watchSpeaks = false;
    const refused = await never.listen();
    await never.advance(WATCH_WAIT_MS);
    expect(refused.result).toEqual(NOT_IN_FRONT);
    const throws = fixture({ watch: () => { throw new Error('no xprop'); } });
    expect((await throws.listen()).result).toMatchObject({ ok: false, error: 'failed' });
    for (const f of [never, throws]) { expect(f.mics).toEqual([]); f.allLetGo(); }
  });
});

describe('the last look before the microphone opens', () => {
  /** A dictation held up in one step, so the world can change meanwhile. */
  function heldUp(step: 'owner' | 'clear' | 'hold' | 'prepareMic' | 'draw') {
    let go: () => void = () => undefined;
    const f = fixture();
    const usual = f.deps[step] as (...args: unknown[]) => Promise<unknown>;
    const held = (...args: unknown[]) => { const made = usual(...args); return new Promise((resolve) => { go = () => resolve(made); }); };
    Object.assign(f.deps, { [step]: held });
    return { f, go: async () => { go(); await settle(); } };
  }
  const STEPS = ['owner', 'clear', 'hold', 'prepareMic', 'draw'] as const;
  it.each(STEPS)('another window in front during "%s"', async (step) => {
    const { f, go } = heldUp(step);
    const answer = await f.listen();
    await f.front('99');
    await go();
    expect(answer.result).toEqual({ ok: false, error: 'invalid', message: 'Sofa Market isn’t in front' });
    expect(f.mics).toEqual([]);
    await f.advance(LOCK_GRACE_MS);
    f.allLetGo();
  });
  it.each(STEPS)('a tile hidden, or the panel over it, during "%s"', async (step) => {
    const { f, go } = heldUp(step);
    const answer = await f.listen();
    f.world.offered = false; // and nobody has said so
    await go();
    expect(answer.result).toMatchObject({ ok: false, error: 'invalid' });
    expect(f.mics).toEqual([]);
  });
  it.each(STEPS)('a lock during "%s"', async (step) => {
    const { f, go } = heldUp(step);
    const answer = await f.listen();
    f.world.locked = true;
    await go();
    expect(answer.result).toMatchObject({ ok: false, error: 'locked' });
    expect(f.mics).toEqual([]);
    expect(f.events).not.toContain('release:true:true'); // nothing plays behind the lock
  });
  it.each(STEPS)('cancelled during "%s"', async (step) => {
    const { f, go } = heldUp(step);
    await f.listen();
    await f.cancel('Home');
    await go();
    expect(f.mics).toEqual([]);
    expect(f.dictation.active).toBe(false);
  });
  it('a bar that can no longer be seen', async () => {
    const f = fixture({ locked: async () => { f.world.showing = f.views.length === 0; return false; } });
    expect((await f.listen()).result).toEqual({ ok: false, error: 'failed', message: NO_BAR });
    expect(f.mics).toEqual([]);
    f.allLetGo();
  });
  /** A dictation whose last question about the lock has been asked and not answered. */
  async function askingTheLock() {
    const answers: ((locked: boolean) => void)[] = [];
    const f: Fixture = fixture({ locked: () => (f.views.length === 0 ? Promise.resolve(false) : new Promise((resolve) => { answers.push(resolve); })) });
    const answer = await f.listen();
    expect(answers).toHaveLength(1);
    return { f, answer, answers };
  }
  it('no window in front while the lock is asked: the microphone stays closed until it is back, and the lock is asked again', async () => {
    const { f, answers } = await askingTheLock();
    await f.front(null);
    answers[0]!(false);
    await settle();
    await f.advance(100);
    expect(f.mics).toEqual([]);
    expect(answers).toHaveLength(2);
    answers[1]!(false); // nothing new was said, and there is still no window in front
    await settle();
    expect(f.mics).toEqual([]);
    await f.advance(100);
    expect(answers).toHaveLength(3);
    await f.front(WINDOW);
    answers[2]!(false);
    await settle();
    await f.advance(100);
    expect(f.mics).toEqual([]); // that answer was from before the window was back
    expect(answers).toHaveLength(4);
    answers[3]!(false);
    await settle();
    expect(f.mics).toHaveLength(1);
  });
  it('gone and back within one question: that answer is old too, and a lock since then counts', async () => {
    const { f, answer, answers } = await askingTheLock();
    await f.front(null);
    await f.front(WINDOW);
    answers[0]!(false);
    await settle();
    await f.advance(100);
    expect(f.mics).toEqual([]);
    answers[1]!(true);
    await settle();
    expect(answer.result).toMatchObject({ error: 'locked' });
    expect(f.mics).toEqual([]);
  });
  it('gone for good while the lock is asked', async () => {
    const { f, answer, answers } = await askingTheLock();
    await f.front(null);
    await f.advance(AWAY_MS);
    answers.forEach((done) => done(false));
    await settle();
    expect(answer.result).toMatchObject({ error: 'invalid' });
    expect(f.mics).toEqual([]);
    await f.advance(LOCK_GRACE_MS);
    f.allLetGo();
  });
  it('fails closed when it cannot tell', async () => {
    const whose = fixture({ owner: async () => { throw new Error('no xprop'); } });
    expect((await whose.listen()).result).toMatchObject({ ok: false, error: 'invalid' });
    let asked = 0;
    const lock = fixture({ locked: async () => { if (++asked > 1) throw new Error('no logind'); return false; } });
    expect((await lock.listen()).result).toMatchObject({ ok: false, error: 'locked' });
    expect([...whose.mics, ...lock.mics]).toEqual([]);
  });
  it('waits for the page to say that the bar is drawn', async () => {
    const { f, go } = heldUp('draw');
    await f.listen();
    await f.advance(BAR_WAIT_MS - 1);
    expect(f.mics).toEqual([]);
    await go();
    expect(f.mics).toHaveLength(1);
  });
  it('never opens the microphone when the page does not say so', async () => {
    const f = fixture({ draw: () => new Promise(() => undefined) });
    const answer = await f.listen();
    await f.advance(BAR_WAIT_MS);
    expect(answer.result).toEqual({ ok: false, error: 'failed', message: NO_BAR });
    expect(f.mics).toEqual([]);
    f.allLetGo();
  });
  it('says why when the bar is lost while it listens', async () => {
    const f = fixture();
    const answer = await f.listen();
    await f.cancel('the bar can’t be seen', { message: NO_BAR });
    expect(answer.result).toEqual({ ok: false, error: 'failed', message: NO_BAR });
    f.allLetGo();
  });
});

describe('how often it may listen', () => {
  it('the microphone rests after every recording, longer after a button, for whoever asks', async () => {
    const ends: [string, (f: Fixture) => Promise<unknown>, number][] = [
      ['answered', (f) => f.hear(SENTENCE), REST_MS],
      ['not heard', (f) => f.advance(NO_SPEECH_MS), REST_MS],
      ['another window', (f) => f.cancel('another window is in front'), REST_MS],
      ['a button', (f) => f.cancel('Back', { byHand: true }), COOL_DOWN_MS],
    ];
    for (const [how, end, rest] of ends) {
      const f = fixture();
      await f.listen();
      await end(f);
      const refused = { ok: false, error: 'rate_limited', message: 'Just listened; try again in a few seconds' };
      expect((await f.listen()).result, how).toEqual(refused);
      await f.advance(rest - 1);
      expect((await f.listen()).result, how).toEqual(refused); // asking does not make the wait longer
      f.world.owner = 'other';
      expect((await f.listen(undefined, { id: 'other', name: 'Other' })).result, how).toEqual(refused);
      f.world.owner = MARKET.id;
      expect(f.mics).toHaveLength(1);
      await f.advance(1);
      expect((await f.listen()).result, how).toBeNull();
      expect(f.mics).toHaveLength(2);
    }
  });
  it('a button also counts when the microphone never opened, or is already on its way out', async () => {
    const f = fixture({ draw: () => new Promise(() => undefined) });
    await f.listen();
    await f.cancel('Back', { byHand: true });
    expect((await f.listen()).result).toMatchObject({ error: 'rate_limited' });
    const g = fixture();
    g.world.slowExit = true;
    await g.listen();
    g.dictation.cancel('another window is in front');
    g.dictation.cancel('Back', { byHand: true });
    g.mics[0]!.exit();
    await g.advance(REST_MS);
    expect((await g.listen()).result).toMatchObject({ error: 'rate_limited' });
  });
  it('a person may search several times in a row', async () => {
    const f = fixture();
    for (let i = 0; i < 5; i++) {
      const answer = await f.listen();
      expect(answer.result).toBeNull();
      await f.hear(Buffer.concat([sound(400, ROOM), speech(2000), sound(1400, ROOM)]));
      expect(answer.result).toEqual({ ok: true, text: WORDS });
      await f.advance(REST_MS);
    }
  });
  it('one recording never goes past what is left, and is not started with next to nothing left', async () => {
    const f = fixture();
    const open = () => f.mics.reduce((sum, mic) => sum + mic.closedAt - mic.openedAt, 0);
    await f.listen();
    await f.hear(speech(LISTEN_MAX_MS));
    await f.advance(REST_MS + 1000);
    const second = await f.listen();
    expect(second.result).toBeNull();
    await f.hear(speech(LISTEN_MIN_MS));
    await f.advance(1000);
    expect(second.result).toEqual({ ok: true, text: WORDS }); // what was said until then
    expect(f.mics[1]!.closedAt - f.mics[1]!.openedAt).toBeLessThan(LISTEN_MAX_MS / 2);
    expect(open()).toBeLessThanOrEqual(LISTEN_BURST_MS + (f.now() - f.mics[0]!.closedAt) * LISTEN_SHARE);
    await f.advance(REST_MS);
    expect((await f.listen()).result).toMatchObject({ error: 'rate_limited' });
  });
  const loops: [string, (f: Fixture) => Promise<unknown>][] = [
    ['hears nothing', (f) => f.advance(NO_SPEECH_MS)],
    ['is answered', (f) => f.hear(SENTENCE)],
    ['talks for 15 seconds', async (f) => { await f.hear(speech(LISTEN_MAX_MS)); await f.advance(20); }],
    ['is stopped with Back each time', async (f) => { await f.advance(1000); await f.cancel('Back', { byHand: true }); }],
  ];
  it.each(loops)('an app that asks again and again for ten minutes and %s has it open for a small share of them', async (_what, go) => {
    const f = fixture();
    const minutes = 10;
    while (f.now() < minutes * 60_000) {
      const answer = await f.listen();
      if (answer.result) { expect(answer.result).toMatchObject({ error: 'rate_limited' }); await f.advance(250); } else await go(f);
    }
    expect(f.mics.length).toBeGreaterThan(5);
    const open = f.mics.reduce((sum, mic) => sum + mic.closedAt - mic.openedAt, 0);
    // A sixth of the time, and what may be used at one go.
    expect(open).toBeLessThanOrEqual(minutes * 60_000 * LISTEN_SHARE + LISTEN_BURST_MS);
    const later = f.mics.filter((mic) => mic.openedAt > 120_000).reduce((sum, mic) => sum + mic.closedAt - mic.openedAt, 0);
    expect(later / ((minutes - 2) * 60_000)).toBeLessThan(0.2);
    f.mics.slice(1).forEach((mic, i) => expect(mic.openedAt - f.mics[i]!.closedAt).toBeGreaterThanOrEqual(REST_MS));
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
  it('a tile that is hidden or under the panel: nothing happens, and one under way ends', async () => {
    const before = fixture({ offered: () => false });
    expect((await before.listen()).result).toMatchObject({ ok: false, error: 'invalid' });
    expect(before.events).toEqual([]);
    const f = fixture();
    const answer = await f.listen();
    f.dictation.recheck();
    expect(f.mics[0]!.stops).toEqual([]);
    f.world.offered = false;
    f.dictation.recheck();
    await settle();
    expect(answer.result).toMatchObject({ ok: false, error: 'failed' });
    f.allLetGo();
    f.dictation.recheck();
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
    const throws = fixture({ draw: async () => { throw new Error('no window'); } });
    expect((await throws.listen()).result).toMatchObject({ ok: false, error: 'failed' });
    expect(throws.mics).toEqual([]);
    expect(throws.dictation.active).toBe(false);
  });
  it('a microphone that cannot be chosen, will not open, stops by itself, or sends nothing', async () => {
    const opens = [fixture({ prepareMic: async () => { throw new Error('no pactl'); } }), fixture({ prepareMic: async () => () => { throw new Error('no pw-record'); } })];
    for (const f of opens) {
      expect((await f.listen()).result).toMatchObject({ error: 'failed', message: 'Microphone unavailable' });
      f.allLetGo();
    }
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
    const at = fixture({ prepareMic: async () => (_audio, stopped) => { stopped(); return { stop, closed: Promise.resolve() }; } });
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
    expect(HOLD_WAIT_MS + BAR_WAIT_MS + LISTEN_MAX_MS + TRANSCRIBE_MAX_MS).toBeLessThan(DICTATION_MAX_MS);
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
    await f.cancel('Back');
    expect(answer.result).toMatchObject({ ok: false });
    expect(f.mics[0]!.open).toBe(false);
    expect(f.events.slice(-3)).toEqual(['bar:off', 'idle', 'release:true:true']);
  });
  const boom = () => { throw new Error('no window'); };
  const faults: [string, Partial<AppDictationDeps>, (f: Fixture) => Promise<unknown>][] = [
    ['the sound (the ring)', { level: boom }, (f) => f.hear(speech(400))],
    ['the bar after the speech', { show: (view) => { if (view) boom(); } }, (f) => f.hear(SENTENCE)],
    ['handing over the words', { transcribe: boom }, (f) => f.hear(SENTENCE)],
    ['taking OK', { ok: { take: boom, letGo: () => undefined } }, async () => undefined],
    ['the log', { log: boom }, (f) => f.advance(NO_SPEECH_MS)],
  ];
  it.each(faults)('an error in %s ends it, with everything let go', async (_what, over, go) => {
    const f = fixture(over);
    const answer = await f.listen();
    await go(f);
    await settle();
    expect(answer.result).toMatchObject({ ok: false, error: 'failed' });
    expect(f.dictation.active).toBe(false);
    expect(f.mics.every((mic) => !mic.open)).toBe(true);
    expect(f.watches.every((watch) => !watch.on)).toBe(true);
    expect(f.timers).toEqual([]);
    expect(f.events.filter((e) => e === 'idle')).toHaveLength(1);
  });
});

describe('what was playing, with the real pause and play', () => {
  const MUSIC = 'org.mpris.MediaPlayer2.music';
  const FILM = 'org.mpris.MediaPlayer2.film';
  const app = (id: string, more = {}): HoldApp => ({ id, name: id, type: 'web', hotkeys: {}, ...more });
  /** The market's own window has a player too (a film in it), and music plays behind. */
  function playing(over: Partial<AppDictationDeps> = {}) {
    const players = new FakePlaybackController();
    players.windows.set(WINDOW, FILM).set('11', MUSIC);
    players.status.set(FILM, 'Playing').set(MUSIC, 'Playing');
    const routes = {
      locked: async () => f.world.locked,
      front: async () => (f.world.window === WINDOW ? { app: app(MARKET.id), windowId: WINDOW } : null), players, sendKeys: async () => false, keyReport: async () => ({ sent: false, report: null }),
      background: async () => [{ app: app('tidal', { pauseWhenLeft: false }), windowId: '11' }], log: () => undefined,
    };
    const hold = new MediaHold(routes);
    const f: Fixture = fixture({ hold: (owner) => hold.hold('foreground', `dictation ${owner}`), release: (owner, media) => hold.release({ ...media, owner: `dictation ${owner}` }), ...over });
    const status = () => [players.status.get(FILM), players.status.get(MUSIC)];
    return { f, hold, players, status, media: (action: 'play' | 'pause') => mediaCommand(action, { ...routes, hold }) };
  }
  const PAUSED = ['Paused', 'Paused'];
  const later = async () => { for (let i = 0; i < 10; i++) await settle(); };
  async function listening(over: Partial<AppDictationDeps> = {}) {
    const p = playing(over);
    const answer = await p.f.listen();
    await later();
    expect(p.status()).toEqual(PAUSED);
    expect(p.f.mics).toHaveLength(1);
    return { ...p, answer };
  }

  it('plays again afterwards', async () => {
    const { f, status } = await listening();
    await f.hear(SENTENCE);
    await later();
    expect(status()).toEqual(['Playing', 'Playing']);
  });
  it.each(['listening', 'working'])('"pause" from Nod.ie while %s: it ends, the pause is done, and stands afterwards', async (phase) => {
    let words: (text: string) => void = () => undefined;
    const { f, status, media, answer } = await listening({ transcribe: () => new Promise((resolve) => { words = resolve; }) });
    if (phase === 'working') await f.hear(SENTENCE);
    expect(f.views.at(-1)).toMatchObject({ phase: phase === 'working' ? 'thinking' : 'listening' });
    expect(await f.dictation.giveWay('media', () => media('pause'))).toBe('ok');
    words(WORDS);
    await f.advance(60_000);
    await later();
    expect(answer.result).toMatchObject({ ok: false, message: 'Cancelled' });
    expect(status()).toEqual(PAUSED);
    f.allLetGo();
  });
  it('"play" from Nod.ie plays what it had paused, and that stands', async () => {
    const { f, status, media } = await listening();
    expect(await f.dictation.giveWay('media', () => media('play'))).toBe('ok');
    await later();
    expect(status()).toEqual(['Playing', 'Playing']);
  });
  it('over an app with no player of its own, the same goes for the music behind', async () => {
    for (const action of ['pause', 'play'] as const) {
      const { f, players, status, media } = playing();
      players.windows.delete(WINDOW);
      players.status.delete(FILM);
      await f.listen();
      await later();
      expect(status()).toEqual([undefined, 'Paused']);
      expect(await f.dictation.giveWay('media', () => media(action)), action).toBe('ok');
      await f.advance(60_000);
      await later();
      expect(status()).toEqual([undefined, action === 'pause' ? 'Paused' : 'Playing']);
    }
  });
  it('"play" while it is still pausing: the command waits for that, so it stands too', async () => {
    const { f, players, status, media } = playing();
    let pause: () => void = () => undefined;
    const usual = players.pausePlayer.bind(players);
    players.pausePlayer = async (player) => { if (player === FILM) await new Promise<void>((resolve) => { pause = resolve; }); return usual(player); };
    void f.listen();
    await later();
    expect(status()[0]).toBe('Playing');
    const played = vi.fn(() => media('play'));
    const command = f.dictation.giveWay('media', played);
    await later();
    expect(played).not.toHaveBeenCalled();
    pause();
    expect(await command).toBe('ok');
    await later();
    expect(status()).toEqual(['Playing', 'Playing']);
    expect(f.mics).toEqual([]);
  });
  it('"home" from Nod.ie: the music behind plays on, the app that was left does not; after "open" neither does', async () => {
    for (const [cmd, music] of [['home', 'Playing'], ['open', 'Paused']] as const) {
      const { f, status } = await listening();
      await f.dictation.giveWay(cmd, async () => { await f.front(null); });
      await later();
      expect(status(), cmd).toEqual(['Paused', music]);
    }
  });
  it('"pause" wins over a dictation that has ended and not yet played again', async () => {
    const { f, status, media } = await listening();
    await f.front('99'); // waits LOCK_GRACE_MS
    expect(f.dictation.active).toBe(false);
    f.world.window = WINDOW;
    await f.dictation.giveWay('media', () => media('pause'));
    await f.advance(LOCK_GRACE_MS * 2);
    await later();
    expect(status()).toEqual(PAUSED);
  });
  it('the lock screen takes the keyboard before the desktop says that it is locked: nothing plays behind it', async () => {
    const { f, status } = await listening();
    await f.front('99');
    await f.advance(LOCK_GRACE_MS / 2);
    expect(f.dictation.active).toBe(false);
    f.world.locked = true;
    await f.cancel('screen locked', { locked: true }); // too late to matter: it is over already
    await f.advance(LOCK_GRACE_MS);
    await later();
    expect(status()).toEqual(PAUSED);
    // Without a lock the music behind does play again.
    const other = await listening();
    await other.f.front('99');
    await other.f.advance(LOCK_GRACE_MS);
    await later();
    expect(other.status()).toEqual(['Paused', 'Playing']);
  });
  it('a lock while the app that is opening decides: nothing plays when it fails', async () => {
    const { f, status } = await listening();
    let fail: () => void = () => undefined;
    const left = f.dictation.leave('an app is opening', STAY_PAUSED, () => new Promise<void>((resolve) => { fail = resolve; }));
    await later();
    f.world.locked = true;
    fail();
    await left;
    await later();
    expect(status()).toEqual(PAUSED);
  });
  it('Record takes over what it had paused, without playing it in between', async () => {
    const { f, hold, players, status } = await listening({ transcribe: () => new Promise(() => undefined) });
    await f.hear(SENTENCE);
    const before = players.calls.length;
    await f.dictation.leave('Record', PLAY_AGAIN, async () => { void hold.hold('foreground', 'voice'); });
    await later();
    expect(status()).toEqual(PAUSED);
    expect(players.calls).toHaveLength(before);
    await hold.release({ owner: 'voice' }); // her answer is over
    expect(status()).toEqual(['Playing', 'Playing']);
  });
  it('is played by its own dictation only: not by the one before it, still waiting to', async () => {
    const { f, status } = await listening();
    let opened: () => void = () => undefined;
    const left = f.dictation.leave('an app is opening', STAY_PAUSED, () => new Promise<void>((resolve) => { opened = resolve; }));
    await later();
    await f.advance(REST_MS);
    const second = await f.listen();
    await later();
    expect(second.result).toBeNull();
    expect(f.mics[1]!.open).toBe(true);
    opened(); // it failed: the same window is in front
    await left;
    await later();
    expect(status()).toEqual(PAUSED);
    await f.cancel('Back');
    await later();
    expect(status()).toEqual(['Playing', 'Playing']);
  });
});

describe('with "Hey Nodie" armed', () => {
  it('the wake word lets go of the microphone first, stays off until the recorder has exited, and arms again afterwards', async () => {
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
    const f: Fixture = fixture({ clear: () => wake.release('an app is listening'), idle: () => wake.update() });
    f.world.slowExit = true;
    wake.update();
    await settle();
    handlers[0]!.message({ type: 'status', state: 'armed' });
    expect(wakeMic).toBe(true);
    await f.listen();
    expect(wakeMic).toBe(false);
    expect(f.mics).toEqual([]);
    handlers[0]!.message({ type: 'result', woke: false }); // she has closed her side
    await settle();
    expect(f.mics[0]!.open).toBe(true);
    handlers[0]!.message({ type: 'status', state: 'wake' }); // late: nobody is listening to it
    await wake.tick();
    expect(wake.phase).toBe('idle');
    await f.cancel('Back');
    await wake.tick();
    expect(wake.phase).toBe('idle');
    f.mics[0]!.exit();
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
  it('is taken at once, so the press that asked for the dictation goes nowhere while it is held; the next one counts', async () => {
    const { ok, key, released } = button();
    const pressed = vi.fn();
    ok.take(pressed);
    for (let i = 0; i < 20; i++) key.callback!(); // repeats
    expect(ok.press()).toBe(true);
    expect(pressed).not.toHaveBeenCalled();
    await released();
    key.callback!();
    expect(pressed).toHaveBeenCalledOnce();
  });
  it('gives the key back once it is up when OK ended it, so a held OK does not reach the app', async () => {
    const { ok, key, released } = button();
    const pressed = vi.fn(() => ok.letGo());
    ok.take(pressed);
    await released();
    key.callback!();
    key.callback!(); // still held: repeats
    expect(pressed).toHaveBeenCalledOnce();
    await released();
    expect(key.callback).toBeNull();
  });
  it('gives the key back at once when anything else ended it, for pointer mode to take', async () => {
    const { ok, key, released } = button();
    ok.take(vi.fn());
    await released();
    ok.letGo();
    expect(key.callback).toBeNull();
    // An OK used for an earlier dictation does not count for this one.
    ok.take(() => ok.letGo());
    await released();
    key.callback!();
    await released();
    ok.take(vi.fn());
    await released();
    ok.letGo();
    expect(key.callback).toBeNull();
  });
  it('is taken again when every key was dropped during a dictation, and only then', async () => {
    const { ok, key, released } = button();
    const pressed = vi.fn();
    ok.take(pressed);
    await released();
    key.callback = null; // globalShortcut.unregisterAll
    ok.dropped();
    key.callback!();
    expect(pressed).toHaveBeenCalledOnce();
    ok.letGo();
    await released();
    key.callback = null;
    ok.dropped();
    expect(key.callback).toBeNull();
    ok.take(pressed); // and the next dictation can still have it
    expect(key.callback).not.toBeNull();
  });
  it('is kept for the next dictation when the last one ended with the key still down', async () => {
    const { ok, key, released } = button();
    ok.take(vi.fn());
    ok.letGo();
    expect(key.callback).not.toBeNull(); // its repeats are still for nobody
    const second = vi.fn();
    ok.take(second);
    key.callback!();
    expect(second).not.toHaveBeenCalled();
    await released();
    key.callback!();
    expect(second).toHaveBeenCalledOnce();
    ok.letGo();
    await released();
    expect(key.callback).toBeNull();
  });
  it('works through whatever else of Sofa’s has the key (pointer mode), and leaves that its key', async () => {
    const { ok, released } = button(false);
    const pressed = vi.fn();
    ok.take(pressed);
    await released();
    expect(ok.press()).toBe(true);
    expect(pressed).toHaveBeenCalledOnce();
    ok.letGo();
    expect(ok.press()).toBe(true); // still held: its repeats are not clicks
    expect(pressed).toHaveBeenCalledOnce();
    await released();
    expect(ok.press()).toBe(false); // the next one is
    // Ended by anything else: the very next OK is a click.
    ok.take(pressed);
    await released();
    ok.letGo();
    expect(ok.press()).toBe(false);
  });
});

// ---- the control socket ----------------------------------------------------------

const request = JSON.stringify({ v: 1, cmd: 'dictate', appId: 'sofa-market' });
const APPS: ControlApp[] = [
  { ...MARKET, type: 'web' }, { id: 'jellyfin', name: 'Jellyfin', type: 'desktop' }, { id: 'door', name: 'Door', type: 'camera' }, { id: 'hidden', name: 'Hidden', type: 'web' },
];
/** The control socket's way to a real dictation. */
const through = (f: Fixture): ControlActions['dictation'] => ({ listen: (app, gone) => f.dictation.listen(app, gone), giveWay: (cmd, go) => f.dictation.giveWay(cmd, go) });
function control(over: Partial<ControlActions['dictation']> = {}, more: Partial<ControlActions> = {}) {
  const listen = vi.fn(async (): Promise<DictationResult> => ({ ok: true, text: WORDS }));
  const toast = vi.fn();
  const actions = {
    visible: (id: string) => APPS.find((a) => a.id === id && a.id !== 'hidden'),
    locked: async () => false, busy: () => false, toast, home: async () => undefined,
    dictation: { listen, giveWay: (_cmd: string, go: () => Promise<unknown>) => go(), ...over },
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
  it.each([['an unknown id', 'nope'], ['a hidden tile', 'hidden'], ['a desktop app', 'jellyfin'], ['a camera', 'door']])('refuses %s as invalid', async (_what, appId) => {
    const { dispatch, listen } = control();
    expect(await dispatch({ cmd: 'dictate', appId })).toMatchObject({ ok: false, error: 'invalid' });
    expect(listen).not.toHaveBeenCalled();
  });
  it('refuses as locked and as busy, before anything listens', async () => {
    for (const locked of [async () => true, async () => { throw new Error('no logind'); }]) {
      const { dispatch, listen } = control({}, { locked });
      expect(await dispatch({ cmd: 'dictate', appId: 'sofa-market' })).toMatchObject({ ok: false, error: 'locked' });
      expect(listen).not.toHaveBeenCalled();
    }
    const menu = control({}, { busy: () => true });
    expect(await menu.dispatch({ cmd: 'dictate', appId: 'sofa-market' })).toMatchObject({ ok: false, error: 'busy' });
    expect(menu.listen).not.toHaveBeenCalled();
  });
  it.each(['busy', 'locked', 'invalid', 'rate_limited', 'failed'] as const)('passes on %s from the listening', async (error) => {
    const { dispatch } = control({ listen: async () => ({ ok: false, error, message: 'why' }) });
    expect(await dispatch({ cmd: 'dictate', appId: 'sofa-market' })).toEqual({ ok: false, error, message: 'why' });
  });
  it('never uses the limit it would share with the others, nor is held up by it', async () => {
    const take = vi.fn(() => false);
    const shared = { take } as unknown as RateLimiter;
    const { dispatch } = control();
    expect(await handleLine(request, dispatch, shared)).toMatchObject({ ok: true });
    expect(await handleLine('{"v":1,"cmd":"dictate","appId":""}', dispatch, shared)).toMatchObject({ error: 'invalid' });
    expect(take).not.toHaveBeenCalled();
    expect(await handleLine('nonsense', dispatch, shared)).toMatchObject({ error: 'rate_limited' });
    expect(take).toHaveBeenCalledOnce();
  });
  it('a button held down in the app is bounded, in work and in the log, and is over seconds after it comes up', async () => {
    let now = 0;
    const limiter = new RateLimiter(10, 60_000, () => now);
    const own = new DictateLimiter(() => now);
    const logs: string[] = [];
    const f = fixture();
    const { dispatch } = control(through(f));
    const ask = (line: string) => handleLine(line, dispatch, limiter, (l) => logs.push(l), undefined, undefined, undefined, own);
    const errors: Record<string, number> = {};
    const first = ask(request);
    await settle();
    for (now = 33; now < 4000; now += 33) { const reply = await ask(request); if (!reply.ok) errors[reply.error] = (errors[reply.error] ?? 0) + 1; }
    expect(errors).toEqual({ busy: 9, rate_limited: 112 });
    expect(f.mics).toHaveLength(1);
    expect(logs).toHaveLength(10); // nine answers, and one line for all that followed
    expect(logs.at(-1)).toContain('rate_limited');
    // Nod.ie's whole budget is still there.
    for (let i = 0; i < 10; i++) expect(await ask('{"v":1,"cmd":"home"}')).toEqual({ ok: true });
    expect(await ask('{"v":1,"cmd":"home"}')).toMatchObject({ error: 'rate_limited' });
    expect(logs.at(-1)).toContain('home refused: rate_limited');
    expect(await first).toMatchObject({ ok: false, message: 'Cancelled' }); // Home stopped it
    now = 5400;
    await f.advance(REST_MS);
    void ask(request);
    await settle();
    expect(f.mics).toHaveLength(2);
    await f.cancel('done');
  });
  it('every other command that changes something ends it first, and then is done; reading ones leave it alone', async () => {
    const f = fixture();
    const limiter = new RateLimiter(100, 60_000, () => 0);
    const own = new DictateLimiter(f.now);
    const done: string[] = [];
    const act = (name: string) => async () => { expect(f.mics.at(-1)!.open).toBe(false); done.push(name); return { ok: true }; };
    const { dispatch } = control(through(f), {
      home: act('home') as unknown as ControlActions['home'], open: act('open'), media: (async () => { await act('media')(); return 'ok'; }) as ControlActions['media'],
      setBackground: act('background'), canSearch: () => true, search: act('search'), pair: () => ({ baseId: 'jellyfin', insetId: 'door' }), closePip: act('pip-close') as unknown as ControlActions['closePip'],
      tiles: async () => [], screen: (() => ({})) as unknown as ControlActions['screen'], background: () => BACKGROUNDS[0]!.id,
    });
    const ask = (body: Record<string, unknown>) => handleLine(JSON.stringify({ v: 1, ...body }), dispatch, limiter, undefined, undefined, undefined, undefined, own);
    const commands = [
      { cmd: 'home' }, { cmd: 'open', appId: 'jellyfin' }, { cmd: 'media', action: 'pause' }, { cmd: 'search', appId: 'jellyfin', query: 'cats' }, { cmd: 'background', value: BACKGROUNDS[0]!.id },
    ];
    for (const command of commands) {
      const answer: { reply?: ControlReply } = {};
      void ask({ cmd: 'dictate', appId: 'sofa-market' }).then((reply) => { answer.reply = reply; });
      await settle();
      expect(f.mics.at(-1)!.open, command.cmd).toBe(true);
      expect(await ask({ cmd: 'dictate', appId: 'sofa-market' })).toMatchObject({ error: 'busy' });
      expect(await ask({ cmd: 'list' })).toMatchObject({ ok: true });
      expect(f.mics.at(-1)!.open, command.cmd).toBe(true);
      expect(await ask(command), command.cmd).toMatchObject({ ok: true });
      await settle();
      expect(done.at(-1)).toBe(command.cmd);
      expect(answer.reply).toMatchObject({ ok: false, error: 'failed', message: 'Cancelled' });
      await f.advance(60_000);
    }
    expect(done).toHaveLength(commands.length);
  });
  it('waits for an action under way', async () => {
    let done: () => void = () => undefined;
    const { dispatch, listen } = control({}, { home: () => new Promise<void>((resolve) => { done = resolve; }) });
    const limiter = new RateLimiter();
    const home = handleLine('{"v":1,"cmd":"home"}', dispatch, limiter);
    await settle();
    expect(await handleLine(request, dispatch, limiter)).toMatchObject({ ok: false, error: 'busy' });
    expect(await handleLine('{"v":1,"cmd":"home"}', dispatch, limiter)).toMatchObject({ ok: false, error: 'busy' });
    expect(listen).not.toHaveBeenCalled();
    done();
    expect(await home).toEqual({ ok: true });
  });
  it('is stopped when the server gives up on the request', async () => {
    const f = fixture();
    const { dispatch } = control({ listen: (app, gone) => f.dictation.listen(app, gone) });
    expect(await handleLine(request, dispatch, new RateLimiter(), undefined, 20)).toMatchObject({ ok: false, error: 'failed' });
    await settle();
    f.allLetGo();
  });
});

describe('a caller on the socket', () => {
  async function served(use: (path: string, f: ReturnType<typeof fixture>) => Promise<void>) {
    const runtime = mkdtempSync(join(tmpdir(), 'sofa-dictate-'));
    const f = fixture();
    const { dispatch } = control(through(f));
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
    await vi.waitFor(() => f.allLetGo());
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
  /** Run a piece of index.ts, with everything it names handed in. `also` reads its variables afterwards. */
  function run(node: ts.Node, ports: Record<string, unknown>, also = 'undefined') {
    const js = ts.transpileModule(`const it = ${node.getText(source)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    return new Function(...Object.keys(ports), `${js}; return { it, also: () => ${also} };`)(...Object.values(ports)) as { it: (...args: never[]) => unknown; also: () => unknown };
  }
  /** openPanel: its transition (openPanelStep, with `ports`) run in a queue of its own. */
  function openPanelWith(ports: Record<string, unknown>) {
    const playOnUnderPanel = mainFunction('playOnUnderPanel', ports);
    return mainFunction('openPanel', { panelQueue: new PanelQueue(), playOnUnderPanel, makingShowing: (work: () => Promise<unknown>) => work(), openPanelStep: mainFunction('openPanelStep', { openPanelNow: mainFunction('openPanelNow', { pipStartGeneration: 0, ...ports }) }) });
  }
  function mainFunction(name: string, ports: Record<string, unknown>, also?: string) {
    const declaration = source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name)!;
    const made = run(declaration, ports, also);
    return Object.assign(made.it as (...args: unknown[]) => unknown, { also: made.also });
  }
  /** The first node anywhere in the file that `match` accepts. */
  function find<T extends ts.Node>(match: (node: ts.Node) => T | undefined, from: ts.Node = source): T {
    const look = (node: ts.Node): T | undefined => match(node) ?? ts.forEachChild(node, look);
    const found = look(from);
    if (!found) throw new Error('not in index.ts');
    return found;
  }
  /** `const name = new Something({ key: <this> })`. */
  const option = (name: string, key: string) => {
    const made = find((node) => (ts.isVariableDeclaration(node) && node.name.getText(source) === name ? node : undefined));
    return find((node) => (ts.isPropertyAssignment(node) && node.name.getText(source) === key ? node.initializer : undefined), made);
  };
  /** `app.on('event', <this>)`. */
  const appEvent = (event: string) => find((node) => (ts.isCallExpression(node) && node.expression.getText(source) === 'app.on'
    && (node.arguments[0] as ts.StringLiteral).text === event ? node.arguments[1] : undefined));
  function remote(active = true, listening = true, more: Record<string, unknown> = {}) {
    const dictation = { active, cancel: vi.fn(() => true), finish: vi.fn(() => listening), leave: vi.fn((_why: string, _media: unknown, go: () => unknown, _how?: unknown) => go()) };
    const voice = { cancel: vi.fn(() => false), record: vi.fn() };
    const goHome = vi.fn();
    const openKeyboard = vi.fn();
    const sendKeysToApp = vi.fn();
    const press = mainFunction('onAction', {
      quitting: false, buttonTesting: false, debouncer: { allow: () => true }, userActed: () => 0, dictation, voice, pointer: { active: false, stop: vi.fn() },
      launcherInFront: () => false, panelOpen: () => false, showingsPending: 0, apps: { foreground: 'sofa-market', appForWindow: async () => null }, containersViewOpen: false, guideReturnTo: null,
      wm: { activeWindow: async () => '7' }, backKeyFor: () => 'alt+Left', sendKeysToApp, goHome, LEFT_FOR_HOME, PLAY_AGAIN, keyboardTarget: null, openKeyboard, sendAction: vi.fn(), ...more,
    }) as (action: string) => Promise<void>;
    return { press, dictation, voice, goHome, openKeyboard, sendKeysToApp };
  }
  it('Back stops it and does nothing else', async () => {
    const r = remote();
    await r.press('back');
    expect(r.dictation.cancel).toHaveBeenCalledExactlyOnceWith('Back', { byHand: true });
    expect(r.sendKeysToApp).not.toHaveBeenCalled();
    expect(r.goHome).not.toHaveBeenCalled();
    const idle = remote(false);
    await idle.press('back');
    expect(idle.sendKeysToApp).toHaveBeenCalledWith('alt+Left');
  });
  it.each([['home', 'Home'], ['power', 'Power']])('%s stops it and goes Home, leaving what is in front paused', async (action, button) => {
    const r = remote();
    await r.press(action);
    expect(r.dictation.leave).toHaveBeenCalledExactlyOnceWith(button, LEFT_FOR_HOME, expect.any(Function), { byHand: true });
    expect(r.goHome).toHaveBeenCalledExactlyOnceWith(`${button} button`, action);
  });
  it('Record ends the listening and does not ask Nod.ie', async () => {
    const r = remote();
    await r.press('nodieTalk');
    expect(r.dictation.finish).toHaveBeenCalledOnce();
    expect(r.dictation.cancel).not.toHaveBeenCalled();
    expect(r.voice.record).not.toHaveBeenCalled();
  });
  it('Record is Record while the words are worked out: that ends, its bar goes, and then Nod.ie is asked', async () => {
    const r = remote(true, false);
    let gone: () => void = () => undefined;
    r.dictation.leave.mockImplementation((_why, _media, go) => new Promise<void>((resolve) => { gone = resolve; }).then(() => { r.dictation.active = false; return go(); }));
    const pressed = r.press('nodieTalk');
    await settle();
    expect(r.dictation.leave).toHaveBeenCalledExactlyOnceWith('Record', PLAY_AGAIN, expect.any(Function));
    expect(r.dictation.cancel).not.toHaveBeenCalled(); // `leave` does that
    expect(r.voice.record).not.toHaveBeenCalled();
    gone();
    await pressed;
    expect(r.voice.record).toHaveBeenCalledOnce();
    const idle = remote(false);
    await idle.press('nodieTalk');
    expect(idle.dictation.finish).not.toHaveBeenCalled();
    expect(idle.voice.record).toHaveBeenCalledOnce();
  });
  describe('a recorder that exits only after the limit', () => {
    /** The bar in index.ts, with a real dictation behind it whose recorder has not exited in time. */
    async function stuck() {
      const sent: (VoiceBarView | null)[] = [];
      const toastWin = { isDestroyed: () => false, showInactive: vi.fn(), webContents: { send: (_channel: string, view: VoiceBarView | null) => { sent.push(view); } } };
      const holdToastWindow = vi.fn();
      const showVoiceBar = mainFunction('showVoiceBar', { toastWin, barWindow: { put: vi.fn() }, voiceBarUp: false, voiceBarOf: null, banners: { pause: vi.fn(), resume: vi.fn() }, holdToastWindow });
      const by = (name: string) => run(option(name, 'show'), { showVoiceBar }).it as (view: VoiceBarView | null) => void;
      const show = by('dictation');
      const f = fixture({ show, draw: async (view) => { show(view); return () => true; } });
      f.world.slowExit = true;
      await f.listen();
      const home = vi.fn(async () => undefined);
      const left = f.dictation.leave('Home', LEFT_FOR_HOME, home);
      await f.advance(SETTLE_MAX_MS);
      await left;
      expect(home).toHaveBeenCalledOnce(); // that one goes ahead
      expect(sent.at(-1)).toMatchObject({ phase: 'listening', app: 'Sofa Market' }); // the microphone is still open
      return { f, sent, holdToastWindow, voice: by('voice') };
    }
    it('takes down its own bar, and never one put up since', async () => {
      const own = await stuck();
      own.f.mics[0]!.exit();
      await settle();
      expect(own.sent.at(-1)).toBeNull();
      expect(own.holdToastWindow).toHaveBeenCalledExactlyOnceWith(0);

      const { f, sent, holdToastWindow, voice } = await stuck();
      const ask: VoiceBarView = { phase: 'listening', caption: '' };
      voice(ask);
      f.mics[0]!.exit();
      await settle();
      expect(f.dictation.active).toBe(false);
      expect(sent.at(-1)).toBe(ask);
      expect(holdToastWindow).not.toHaveBeenCalled();
      voice(null); // it goes when the ask itself is done
      expect(sent.at(-1)).toBeNull();
      expect(holdToastWindow).toHaveBeenCalledOnce();
    });
    it('Record and another dictation are busy until it has exited, and then work again', async () => {
      const { f } = await stuck();
      const toast = vi.fn();
      const r = remote(true, true, { dictation: f.dictation, toast });
      await r.press('nodieTalk');
      expect(r.voice.record).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalledExactlyOnceWith('The microphone is still in use: try again');
      expect((await f.listen()).result).toMatchObject({ ok: false, error: 'busy' });
      expect(await f.dictation.giveWay('open', async () => 'opened')).toBe('opened');
      f.mics[0]!.exit();
      await settle();
      await r.press('nodieTalk');
      expect(r.voice.record).toHaveBeenCalledOnce();
      await f.advance(60_000);
      expect((await f.listen()).result).toBeNull();
      expect(f.mics).toHaveLength(2);
    });
    it('a Record that was waiting for it when the limit passed is busy too', async () => {
      const f = fixture();
      f.world.slowExit = true;
      await f.listen();
      await f.cancel('the caller has gone');
      const toast = vi.fn();
      const r = remote(true, true, { dictation: f.dictation, toast });
      const pressed = r.press('nodieTalk');
      await f.advance(SETTLE_MAX_MS);
      await pressed;
      expect(toast).toHaveBeenCalledOnce();
      expect(r.voice.record).not.toHaveBeenCalled();
    });
  });
  it('Input stops it before the keyboard, with its own microphone, opens', async () => {
    const r = remote();
    await r.press('input');
    expect(r.dictation.cancel).toHaveBeenCalledOnce();
    expect(r.openKeyboard).toHaveBeenCalledOnce();
  });

  it('is for the window in front, if that is one of its own app’s and a web tile on the home screen', async () => {
    const tiles: Record<string, { id: string; type: string }> = { 7: { id: 'sofa-market', type: 'web' } };
    const owner = run(option('dictation', 'owner'), { apps: { appForWindow: async (id: string) => tiles[id] ?? null } }).it as (id: string) => Promise<string | null>;
    expect(await owner('7')).toBe('sofa-market');
    expect(await owner('9')).toBeNull(); // Home, the panel, a window that is not Sofa's
    let panel = false;
    const visibleIds = new Set(['sofa-market', 'jellyfin']);
    const all: Record<string, { type: string }> = { 'sofa-market': { type: 'web' }, jellyfin: { type: 'desktop' }, hidden: { type: 'web' } };
    const offered = run(option('dictation', 'offered'), { visibleIds, apps: { get: (id: string) => all[id] }, panelOpen: () => panel }).it as (id: string) => boolean;
    expect(['sofa-market', 'jellyfin', 'hidden', 'nope'].map(offered)).toEqual([true, false, false, false]);
    panel = true;
    expect(offered('sofa-market')).toBe(false);
    const watchActiveWindow = vi.fn();
    const changed = () => undefined;
    (run(option('dictation', 'watch'), { watchActiveWindow }).it as (changed: () => void) => void)(changed);
    expect(watchActiveWindow).toHaveBeenCalledExactlyOnceWith(changed);
  });
  it('is looked at again when the panel comes up and when the home screen changes', () => {
    const recheck = vi.fn();
    const onShow: (() => void)[] = [];
    const call = find((node) => (ts.isCallExpression(node) && node.getText(source).startsWith("panelWin.on('show', () => dictation.") ? node : undefined));
    run(call, { panelWin: { on: (_event: string, then: () => void) => onShow.push(then) }, dictation: { recheck } });
    onShow[0]!();
    expect(recheck).toHaveBeenCalledOnce();
    const ports = { homeList: null, visibleIds: new Set(['old']), homeCandidates: () => [], config: {}, detectedGames: [], resolveHome: () => ({ visible: [{ id: 'new' }], launchable: [] }), homeChoices: {}, apps: { setApps: vi.fn() } };
    let seen: unknown;
    const apply = mainFunction('applyHome', { ...ports, dictation: { recheck: () => { seen = apply.also(); } } }, '[...visibleIds]');
    apply();
    expect(seen).toEqual(['new']); // after the change, not before
  });
  it('gives way to Nod.ie’s commands: the dispatcher has the real one, and playback is never in doubt about whose it is', () => {
    const controls = find((node) => (ts.isCallExpression(node) && node.expression.getText(source) === 'createControlDispatcher' ? node : undefined));
    expect(controls.getText(source)).toMatch(/\n {2}dictation,/);
    const mediaHold = { hold: vi.fn(), release: vi.fn() };
    (run(option('dictation', 'hold'), { mediaHold }).it as (owner: number) => void)(3);
    (run(option('dictation', 'release'), { mediaHold }).it as (owner: number, media: unknown) => void)(3, STAY_PAUSED);
    (run(option('voice', 'hold'), { mediaHold }).it as () => void)();
    (run(option('voice', 'release'), { mediaHold }).it as (resume: boolean, behind: boolean) => void)(true, false);
    expect(mediaHold.hold.mock.calls).toEqual([['foreground', 'dictation 3'], ['foreground', 'voice']]);
    expect(mediaHold.release.mock.calls).toEqual([[{ ...STAY_PAUSED, owner: 'dictation 3' }], [{ resume: true, resumeBehind: false, owner: 'voice' }]]);
    const made = find((node) => (ts.isVariableDeclaration(node) && node.name.getText(source) === 'mediaHold' ? node : undefined));
    expect(made.getText(source)).toContain('new MediaHold(mediaRoutes)');
    const routes = find((node) => (ts.isVariableDeclaration(node) && node.name.getText(source) === 'mediaRoutes' ? node : undefined));
    expect(routes.getText(source)).toContain('locked: presenceLocked'); // for the holds, and for "play" from Nod.ie
    expect(controls.getText(source)).toContain('mediaCommand(action, { ...mediaRoutes, hold: mediaHold })');
  });
  it('the wake word stays off while one is under way', () => {
    const busy = (active: boolean) => (run(option('wake', 'busy'), { voice: { active: false }, dictation: { active } }).it as () => boolean)();
    expect([busy(true), busy(false)]).toEqual([true, false]);
  });

  /** A stand-in that stops the run where it is called: everything before it has happened. */
  class Reached extends Error {}
  const stop = () => { throw new Reached(); };
  it('opening an app, going Home and opening the panel each stop it before anything else', async () => {
    for (const [name, args, next, media] of [
      ['openApp', ['jellyfin'], 'openAppNow', STAY_PAUSED], ['showHome', ['watchdog'], 'showHomeNow', LEFT_FOR_HOME],
    ] as const) {
      const go = vi.fn();
      const leave = vi.fn((_why: string, _media: unknown, then: () => unknown) => { expect(go).not.toHaveBeenCalled(); return then(); });
      await mainFunction(name, { dictation: { leave }, [next]: go, LEFT_FOR_HOME, STAY_PAUSED })(...args);
      expect(leave).toHaveBeenCalledExactlyOnceWith(expect.any(String), media, expect.any(Function));
      expect(go).toHaveBeenCalledOnce();
    }
    const panel = { cancel: vi.fn(() => false), settled: vi.fn(async () => undefined) };
    await expect(openPanelWith({ dictation: panel, windowHandoff: { cancel: stop } })()).rejects.toThrow(Reached);
    expect(panel.settled).toHaveBeenCalledOnce(); // what it paused plays again while its app is still in front
    expect(panel.cancel).toHaveBeenCalledExactlyOnceWith('the panel is opening');
  });
  it.each(['menu', 'input'])('%s while the words are worked out: the panel waits until what was paused plays again, but not for ever', async (button) => {
    const openPanelOf = (dictation: AppDictation, windowHandoff: object) => openPanelWith({ dictation, windowHandoff, apps: { navigate: vi.fn() }, panelWin: null, goHome: vi.fn() });
    for (const plays of [true, false]) {
      let played: () => void = () => undefined;
      const release = vi.fn(() => new Promise<void>((resolve) => { played = resolve; }));
      const f = fixture({ transcribe: () => new Promise(() => undefined), release });
      await f.listen();
      await f.hear(SENTENCE);
      expect(f.views.at(-1)).toMatchObject({ phase: 'thinking' });
      const windowHandoff = { cancel: vi.fn() }; // the first thing the panel does of its own
      const openPanel = openPanelOf(f.dictation, windowHandoff);
      const openKeyboard = mainFunction('openKeyboard', { pointer: { stop: vi.fn() }, panelOpen: () => false, openPanel, panelReturnTo: null, panelWin: null, toast: vi.fn(), panelQueue: { current: 0 }, panelView: 'menu' });
      const pressed = remote(true, false, { dictation: f.dictation, openPanel, openKeyboard, decideMenu: () => 'open-panel' }).press(button);
      await f.advance(SETTLE_MAX_MS - 1);
      expect(release).toHaveBeenCalledOnce();
      expect(windowHandoff.cancel).not.toHaveBeenCalled();
      if (plays) { played(); await settle(); } else await f.advance(1);
      expect(windowHandoff.cancel).toHaveBeenCalledOnce();
      await pressed;
    }
    const atOnce = { cancel: vi.fn() };
    void openPanelOf(fixture().dictation, atOnce)();
    await settle(); // nothing to wait for
    expect(atOnce.cancel).toHaveBeenCalledOnce();
  });
  it('the desktop’s lock signal stops it at once, and an unlock does not', () => {
    const dictation = { cancel: vi.fn() };
    const onEvent = run(option('lockWatch', 'onEvent'), {
      dictation, lockLook: null, wakeLocked: false, wake: { lock: vi.fn() }, voice: { visible: false, active: false, cancel: vi.fn() }, wakeOn: () => false, nodieScreenSender: {}, wakeTick: vi.fn(),
    }).it as (event: string) => void;
    onEvent('changed');
    expect(dictation.cancel).not.toHaveBeenCalled();
    onEvent('locked');
    expect(dictation.cancel).toHaveBeenCalledExactlyOnceWith('screen locked', { locked: true });
  });
  it('the desktop’s lock signal is listened for whatever `voice_bar` says', () => {
    const lockWatch = { start: vi.fn() };
    const tick = (barReady: boolean) => mainFunction('wakeTick', {
      wake: { tick: async () => undefined }, voice: { frontChanged: vi.fn() }, barReady: () => barReady, lockWatch, graphicalSessionId: async () => null, sessionObjectPath: vi.fn(), lockSessionPath: undefined, wakeOn: () => false,
    })();
    tick(false);
    expect(lockWatch.start).not.toHaveBeenCalled();
    tick(true);
    expect(lockWatch.start).toHaveBeenCalledOnce();
  });
  it('the 3 s timer stops it behind a lock, or when the lock cannot be read', async () => {
    const tick = async (active: boolean, locked: () => Promise<boolean>) => {
      const dictation = { active, cancel: vi.fn() };
      const presenceLocked = vi.fn(locked);
      mainFunction('dropDictationIfLocked', { dictation, presenceLocked })();
      await settle();
      return { cancel: dictation.cancel, presenceLocked };
    };
    for (const locked of [async () => true, async () => { throw new Error('no logind'); }]) {
      expect((await tick(true, locked)).cancel).toHaveBeenCalledExactlyOnceWith('screen locked', { locked: true });
    }
    expect((await tick(true, async () => false)).cancel).not.toHaveBeenCalled();
    expect((await tick(false, async () => true)).presenceLocked).not.toHaveBeenCalled();
    // And the timer does call it.
    const look = find((node) => (ts.isCallExpression(node) && node.expression.getText(source) === 'look' && (node.arguments[0] as ts.StringLiteral).text === 'dictation' ? node : undefined));
    expect(look.arguments[1]!.getText(source)).toBe('dropDictationIfLocked');
    const every = find((node) => (ts.isCallExpression(node) && node.expression.getText(source) === 'setInterval' && node.getText(source).includes("look('dictation'") ? node : undefined));
    expect(every.arguments[1]!.getText(source)).toBe('3000');
  });
  it('a restart that keeps the apps waits for it to play again what it paused, also when the rest fails', async () => {
    for (const stopPip of [async () => undefined, async () => { throw new Error('no KWin'); }]) {
      let settled: () => void = () => undefined;
      const dictation = { cancel: vi.fn(), settled: vi.fn(() => new Promise<void>((resolve) => { settled = resolve; })) };
      const lastCleanup = vi.fn();
      const stopper = { stop: vi.fn(), dispose: vi.fn() };
      const done = vi.fn();
      const cleanup = mainFunction('recoveryCleanup', {
        quitting: false, wake: stopper, lockWatch: stopper, systemMute: stopper, idlePointer: stopper, edgeReveal: stopper, killMicsNow: vi.fn(), pipStartGeneration: 0, pip: { stop: stopPip }, dictation, lastCleanup,
      })() as Promise<void>;
      void cleanup.catch(() => undefined).then(done);
      await settle();
      expect(dictation.cancel).toHaveBeenCalledExactlyOnceWith('restarting');
      expect(lastCleanup).toHaveBeenCalledOnce(); // that never waits: the time for all this is short
      expect(done).not.toHaveBeenCalled();
      settled();
      await settle();
      expect(done).toHaveBeenCalledOnce();
    }
  });
  it('quitting stops it, at the first chance and again at the last', () => {
    const ports = (dictation: unknown) => ({
      dictation, quitting: false, piggyPairing: { close: vi.fn() }, wake: { dispose: vi.fn() }, voice: { cancel: vi.fn() }, coverLaunch: { cancel: stop }, lastCleanup: vi.fn(), lockWatch: { stop: vi.fn() }, banners: { cancel: stop },
      crashRecovery: { restartForUpdate: () => true },
    });
    for (const part of ['before-quit', 'will-quit']) {
      const dictation = { cancel: vi.fn() };
      const leave = run(appEvent(part), ports(dictation)).it as () => void;
      expect(leave).toThrow(Reached);
      expect(dictation.cancel).toHaveBeenCalledExactlyOnceWith('quitting', { media: { resume: false, resumeBehind: false } });
    }
  });
  it('in pointer mode OK is a click, unless a dictation listens', () => {
    const keys = new Map<string, () => void>();
    const okButton = { press: vi.fn(() => false) };
    const register = run(option('pointer', 'register'), { globalShortcut: { register: (key: string, callback: () => void) => { keys.set(key, callback); return true; } }, okButton }).it as (key: string, callback: () => void) => boolean;
    const click = vi.fn();
    const left = vi.fn();
    expect(register('Return', click)).toBe(true);
    register('Left', left);
    keys.get('Return')!();
    expect(click).toHaveBeenCalledOnce();
    okButton.press.mockReturnValue(true);
    keys.get('Return')!();
    expect(click).toHaveBeenCalledOnce();
    okButton.press.mockClear();
    keys.get('Left')!();
    expect(left).toHaveBeenCalledOnce();
    expect(okButton.press).not.toHaveBeenCalled();
  });
  it('registering the buttons again gives a dictation its OK back', () => {
    const calls: string[] = [];
    mainFunction('registerButtons', { panelKeys: { active: false }, pointer: { stop: vi.fn() }, globalShortcut: { unregisterAll: () => calls.push('all dropped') }, okButton: { dropped: () => calls.push('OK again') }, DEMO: true, buttonTesting: false })();
    expect(calls).toEqual(['all dropped', 'OK again']);
  });
});
