import { describe, expect, it } from 'vitest';
import type { VoiceBarView } from '../src/shared/types';
import { FrameDecoder, type VoiceFrame, type VoiceMessage } from '../src/main/voice-frames';
import {
  cleanCaption, MAX_CAPTION_CHARS, VOICE_ASK_MS, VOICE_ERROR_MS, VOICE_QUIET_MS, VOICE_REPLY_MS, VOICE_SILENCE_MS, VOICE_SPEAK_MS, VOICE_UNSPOKEN_MAX_MS,
  VoiceAsk, voiceErrorText, type VoiceLinkHandlers, type VoicePong,
} from '../src/main/voice-ask';
import type { VoiceTranscriptEntry } from '../src/main/voice-transcripts';

/** Let the awaits inside record() run. */
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

interface FakeLink { handlers: VoiceLinkHandlers; frames: VoiceFrame[]; closed: boolean }

function fixture(over: { pong?: VoicePong | null; pongs?: (VoicePong | null)[]; locked?: boolean | 'fails'; enabled?: boolean; connects?: boolean; micThrows?: boolean } = {}) {
  let now = 0;
  const timers: { fn: () => void; at: number }[] = [];
  const links: FakeLink[] = [];
  const mics: { audio: (pcm: Buffer) => void; stopped: () => void; open: boolean }[] = [];
  const events: string[] = [];
  /** For each release: whether the music paused behind was to play again. */
  const behind: boolean[] = [];
  const views: (VoiceBarView | null)[] = [];
  const levels: number[] = [];
  const log: string[] = [];
  const transcripts: VoiceTranscriptEntry[] = [];
  const pongs = over.pongs ? [...over.pongs] : null;
  const state = { locked: over.locked ?? false as boolean | 'fails', enabled: over.enabled ?? true, pings: 0 };
  const voice = new VoiceAsk({
    enabled: () => state.enabled,
    locked: async () => { if (state.locked === 'fails') throw new Error('no logind'); return state.locked; },
    ping: async () => {
      state.pings++;
      if (pongs) return pongs.length > 1 ? pongs.shift()! : pongs[0]!;
      return over.pong === undefined ? { busy: false, caps: ['ask', 'transcribe', 'presence', 'endpoint'] } : over.pong;
    },
    connect: async (handlers) => {
      if (over.connects === false) return null;
      const decoder = new FrameDecoder();
      const link: FakeLink = { handlers, frames: [], closed: false };
      links.push(link);
      return { send: (frame) => { link.frames.push(...decoder.push(frame)); }, close: () => { link.closed = true; } };
    },
    mic: (audio, stopped) => {
      if (over.micThrows) throw new Error('no pw-record');
      const mic = { audio, stopped, open: true };
      mics.push(mic);
      return { stop: () => { mic.open = false; } };
    },
    hold: async () => { events.push('hold'); },
    release: async (resume, resumeBehind) => { events.push(`release:${resume ? 'resume' : 'stay'}`); behind.push(resumeBehind); },
    fallback: () => { events.push('fallback'); },
    show: (view) => { views.push(view); },
    level: (level) => { levels.push(level); },
    log: (line) => { log.push(line); },
    transcript: (entry) => { transcripts.push(entry); },
    setTimer: (fn, ms) => { const timer = { fn, at: now + ms }; timers.push(timer); return timer; },
    clearTimer: (timer) => { const at = timers.indexOf(timer as typeof timers[number]); if (at >= 0) timers.splice(at, 1); },
    delay: async () => undefined,
  });
  /** Time passes: every timer due by then fires, in order. */
  const advance = (ms: number) => {
    const until = now + ms;
    for (;;) {
      const due = timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.splice(timers.indexOf(due), 1);
      now = due.at;
      due.fn();
    }
    now = until;
  };
  const press = async () => { await voice.record(); await settle(); };
  const link = () => links.at(-1)!;
  const say = (message: VoiceMessage) => link().handlers.message(message);
  const status = (stateName: string, more: Record<string, unknown> = {}) => say({ type: 'status', state: stateName, level: 0, caption: '', ...more });
  const sent = (l = link()) => l.frames.map((frame) => frame.kind === 'json' ? frame.message.type : `audio:${frame.pcm.length}`);
  return { voice, press, advance, links, link, mics, events, behind, views, levels, log, transcripts, say, status, sent, state, view: () => views.at(-1) };
}

describe('Record starts an ask', () => {
  it('pings, pauses what is playing, sends the header and streams the microphone', async () => {
    const f = fixture();
    await f.press();
    expect(f.voice.phase).toBe('listening');
    expect(f.events).toEqual(['hold']);
    expect(f.link().frames[0]).toEqual({ kind: 'json', message: { v: 1, type: 'ask', source: 'push', format: 's16le', rate: 16000, channels: 1 } });
    expect(f.view()).toEqual({ phase: 'listening', caption: '' });
    f.mics[0]!.audio(Buffer.alloc(640));
    f.mics[0]!.audio(Buffer.alloc(641));
    f.mics[0]!.audio(Buffer.alloc(1));
    expect(f.sent()).toEqual(['ask', 'audio:640', 'audio:640', 'audio:2']);
  });
  it('without her voice service, or with one that cannot ask, does what Record did before', async () => {
    for (const pong of [null, { busy: false, caps: ['transcribe'] }, { busy: false, caps: [] }]) {
      const f = fixture({ pong });
      await f.press();
      expect(f.events, JSON.stringify(pong)).toEqual(['fallback']);
      expect(f.mics).toEqual([]);
      expect(f.views).toEqual([]);
      expect(f.voice.active).toBe(false);
    }
  });
  it('with her busy, or no connection, does what Record did before', async () => {
    const busy = fixture({ pong: { busy: true, caps: ['ask'] } });
    await busy.press();
    expect(busy.events).toEqual(['fallback']);
    expect(busy.links).toEqual([]);
    const refused = fixture({ connects: false });
    await refused.press();
    expect(refused.events).toEqual(['fallback']);
    expect(refused.mics).toEqual([]);
  });
  it('switched off (voice_bar = false): Record is the talk key, and she is never pinged', async () => {
    const f = fixture({ enabled: false });
    await f.press();
    expect(f.events).toEqual(['fallback']);
    expect(f.state.pings).toBe(0);
  });
  it('refuses on a locked screen, and when the lock cannot be read: no ping, no microphone, nothing shown', async () => {
    for (const locked of [true, 'fails'] as const) {
      const f = fixture({ locked });
      await f.press();
      expect(f.state.pings).toBe(0);
      expect(f.mics).toEqual([]);
      expect(f.views).toEqual([]);
      expect(f.events).toEqual([]);
      expect(f.voice.active).toBe(false);
    }
  });
  it('a second press while still finding her does nothing', async () => {
    const f = fixture();
    const first = f.voice.record();
    await f.voice.record();
    await first;
    await settle();
    expect(f.links).toHaveLength(1);
    expect(f.events).toEqual(['hold']);
  });
  it('says so when the microphone cannot be opened or goes away, and closes the connection', async () => {
    const none = fixture({ micThrows: true });
    await none.press();
    expect(none.view()).toEqual({ phase: 'error', caption: 'Microphone unavailable' });
    expect(none.link().closed).toBe(true);
    expect(none.events).toEqual(['hold', 'release:resume']);
    const gone = fixture();
    await gone.press();
    gone.mics[0]!.stopped();
    expect(gone.view()).toEqual({ phase: 'error', caption: 'Microphone unavailable' });
    expect(gone.link().closed).toBe(true);
  });
});

describe('listening, thinking, speaking', () => {
  it('follows her: the level, the end she hears, what she heard, her answer; then lets go', async () => {
    const f = fixture();
    await f.press();
    f.status('listening', { level: 0.4 });
    f.status('listening', { level: 7 });
    f.status('listening', { level: 'loud' });
    expect(f.levels).toEqual([0.4, 1, 0]);
    f.status('endpoint');
    expect(f.voice.phase).toBe('thinking');
    expect(f.mics[0]!.open).toBe(false); // the microphone closes as soon as listening ends
    expect(f.view()).toEqual({ phase: 'thinking', caption: '' });
    f.mics[0]!.audio(Buffer.alloc(640)); // a last chunk from the recorder is not sent
    expect(f.sent()).toEqual(['ask']);
    f.status('thinking', { caption: 'open netflix' });
    expect(f.view()).toEqual({ phase: 'thinking', caption: 'open netflix' });
    f.status('speaking', { caption: 'Opening Netflix.', level: 0.6 });
    expect(f.view()).toEqual({ phase: 'speaking', caption: 'Opening Netflix.' });
    expect(f.levels.at(-1)).toBe(0.6);
    f.status('idle');
    f.say({ type: 'result', transcript: 'open netflix', reply: 'Opening Netflix.', action: { kind: 'sofa', action: 'open', status: 'done' }, spoken: true });
    expect(f.view()).toEqual({ phase: 'reply', caption: 'Opening Netflix.' });
    expect(f.voice.active).toBe(false);
    expect(f.voice.visible).toBe(true);
    expect(f.link().closed).toBe(true);
    expect(f.events).toEqual(['hold', 'release:stay']); // she changed the screen
    f.advance(VOICE_REPLY_MS - 1);
    expect(f.voice.visible).toBe(true);
    f.advance(1);
    expect(f.view()).toBeNull();
    expect(f.voice.visible).toBe(false);
  });
  it('plays again after an answer that changed nothing', async () => {
    for (const action of [undefined, { kind: 'sofa', action: 'recent', status: 'ok' }, { kind: 'sofa', action: 'resume', status: 'not-found' }, { kind: 'home-assistant', action: 'light', status: 'done' }]) {
      const f = fixture();
      await f.press();
      f.say({ type: 'result', transcript: 'what is the weather', reply: 'Sunny.', ...(action ? { action } : {}), spoken: true });
      expect(f.events, JSON.stringify(action)).toEqual(['hold', 'release:resume']);
    }
  });
  it('stays paused when she ran a screen command, or asked before running one', async () => {
    for (const status of ['done', 'confirm']) {
      const f = fixture();
      await f.press();
      f.say({ type: 'result', transcript: 'x', reply: 'y', action: { kind: 'sofa', action: 'search', status }, spoken: true });
      expect(f.events, status).toEqual(['hold', 'release:stay']);
    }
  });
  it('stays paused when a control command changed the screen during the ask, whatever she reports', async () => {
    const f = fixture();
    f.voice.screenChanged(); // before the ask: not counted
    await f.press();
    f.voice.screenChanged();
    f.say({ type: 'result', transcript: 'x', reply: 'y', spoken: true });
    expect(f.events).toEqual(['hold', 'release:stay']);
    // …and the next ask starts clean.
    await f.press();
    f.say({ type: 'result', transcript: 'x', reply: 'y', spoken: true });
    expect(f.events).toEqual(['hold', 'release:stay', 'hold', 'release:resume']);
  });
  it('a quiet answer ("Paused.") shows briefly with no "not spoken" hint', async () => {
    const f = fixture();
    await f.press();
    f.say({ type: 'result', transcript: 'x', reply: 'Paused.', action: { kind: 'sofa', action: 'media', status: 'done' }, spoken: false, quiet: true });
    expect(f.view()).toEqual({ phase: 'reply', caption: 'Paused.' });
    f.advance(VOICE_QUIET_MS - 1);
    expect(f.voice.visible).toBe(true);
    f.advance(1);
    expect(f.voice.visible).toBe(false);
    expect(f.log.join('\n')).toContain('quiet, sofa media done');
  });
  it('never plays again what it paused when she was asked to pause or play, whatever came of it', async () => {
    for (const status of ['done', 'error']) {
      const f = fixture();
      await f.press();
      f.say({ type: 'result', transcript: 'x', reply: 'Playing.', action: { kind: 'sofa', action: 'media', status }, spoken: false, quiet: true });
      expect(f.events, status).toEqual(['hold', 'release:stay']);
    }
  });
  it('an answer she could not say aloud stays up longer, marked', async () => {
    const f = fixture();
    await f.press();
    f.say({ type: 'result', transcript: 'x', reply: 'Sunny, 12 degrees.', spoken: false });
    expect(f.view()).toEqual({ phase: 'reply', caption: 'Sunny, 12 degrees.', silent: true });
    f.advance(VOICE_REPLY_MS);
    expect(f.voice.visible).toBe(true);
    f.advance(VOICE_UNSPOKEN_MAX_MS);
    expect(f.voice.visible).toBe(false);
  });
  it('an empty answer just takes the bar down', async () => {
    const f = fixture();
    await f.press();
    f.say({ type: 'result', transcript: '', reply: '', spoken: false });
    expect(f.view()).toBeNull();
  });
  it('shows only clean text: no control or invisible characters, at most 280 characters', async () => {
    expect(cleanCaption('  one\n two\u0000‮  three​ ')).toBe('one two three');
    expect(cleanCaption(7)).toBe('');
    const long = cleanCaption('word '.repeat(100));
    expect([...long]).toHaveLength(MAX_CAPTION_CHARS);
    expect(long.endsWith('…')).toBe(true);
    const tail = cleanCaption(`${'x'.repeat(400)} the end`, 'end');
    expect([...tail]).toHaveLength(MAX_CAPTION_CHARS);
    expect(tail.startsWith('…')).toBe(true);
    expect(tail.endsWith('the end')).toBe(true);
  });
});

describe('the words so far (partials)', () => {
  const live = { busy: false, caps: ['ask', 'endpoint', 'partials'] };
  it('shows them live while listening when she offers them, each replacing the last', async () => {
    const f = fixture({ pong: live });
    await f.press();
    expect(f.view()).toEqual({ phase: 'listening', caption: '', live: true });
    f.status('listening', { level: 0.3 });
    expect(f.views).toHaveLength(1); // a status without words changes nothing
    f.status('listening', { level: 0.3, caption: 'open the', partial: true });
    expect(f.view()).toEqual({ phase: 'listening', caption: 'open the', live: true });
    f.status('listening', { level: 0.2, caption: 'open the', partial: true });
    expect(f.views).toHaveLength(2); // the same words are not sent to the bar again
    f.status('listening', { level: 0.2, caption: 'open the last YouTube video', partial: true });
    expect(f.view()).toEqual({ phase: 'listening', caption: 'open the last YouTube video', live: true });
    f.status('listening', { level: 0.1, caption: '', partial: true });
    expect(f.view()!.caption).toBe('open the last YouTube video'); // never blanked by an empty partial
  });
  it('keeps the words up when listening ends, until what she heard replaces them', async () => {
    const f = fixture({ pong: live });
    await f.press();
    f.status('listening', { caption: 'open net', partial: true });
    f.status('endpoint');
    expect(f.view()).toEqual({ phase: 'thinking', caption: 'open net' });
    f.status('thinking', { caption: 'open Netflix' });
    expect(f.view()).toEqual({ phase: 'thinking', caption: 'open Netflix' });
    const pressed = fixture({ pong: live });
    await pressed.press();
    pressed.status('listening', { caption: 'what is', partial: true });
    await pressed.press(); // Record: finished speaking
    expect(pressed.view()).toEqual({ phase: 'thinking', caption: 'what is' });
  });
  it('keeps the newest words of a long partial', async () => {
    const f = fixture({ pong: live });
    await f.press();
    f.status('listening', { caption: `${'blah '.repeat(80)}and finally this`, partial: true });
    expect(f.view()!.caption.endsWith('and finally this')).toBe(true);
    expect([...f.view()!.caption]).toHaveLength(MAX_CAPTION_CHARS);
  });
  it('without partials in what she can do, shows no words while listening, then what she heard', async () => {
    const f = fixture();
    await f.press();
    f.status('listening', { caption: 'stray words', partial: true });
    f.status('listening', { caption: 'stray words' });
    expect(f.views).toEqual([{ phase: 'listening', caption: '' }]);
    f.status('thinking', { caption: 'open Netflix' });
    expect(f.view()).toEqual({ phase: 'thinking', caption: 'open Netflix' });
  });
  it('ignores a caption that is not marked partial', async () => {
    const f = fixture({ pong: live });
    await f.press();
    f.status('listening', { caption: 'not marked' });
    expect(f.views).toHaveLength(1);
  });
});

describe('Record again', () => {
  it('while listening: says the speaker has finished, closes the microphone, keeps the connection', async () => {
    const f = fixture();
    await f.press();
    await f.press();
    expect(f.sent()).toEqual(['ask', 'end']);
    expect(f.mics[0]!.open).toBe(false);
    expect(f.link().closed).toBe(false);
    expect(f.voice.phase).toBe('thinking');
    expect(f.view()).toEqual({ phase: 'thinking', caption: '' });
    expect(f.links).toHaveLength(1);
  });
  it('while she thinks or speaks: stops her and listens anew, still paused', async () => {
    for (const during of ['thinking', 'speaking']) {
      const f = fixture();
      await f.press();
      f.status(during, { caption: 'Once upon a time' });
      await f.press();
      expect(f.links, during).toHaveLength(2);
      expect(f.links[0]!.closed).toBe(true); // closing the connection is what stops her
      expect(f.links[0]!.frames.some((frame) => frame.kind === 'json' && frame.message.type === 'end')).toBe(false);
      expect(f.voice.phase).toBe('listening');
      expect(f.mics).toHaveLength(2);
      expect(f.mics[1]!.open).toBe(true);
      expect(f.view()).toEqual({ phase: 'listening', caption: '' });
      expect(f.events).toEqual(['hold']); // one pause across both, not played in between
      // Nothing from the stopped ask reaches the new one.
      f.links[0]!.handlers.message({ type: 'result', reply: 'old', spoken: true });
      f.links[0]!.handlers.closed();
      expect(f.voice.phase).toBe('listening');
      f.say({ type: 'result', transcript: 'x', reply: 'new', spoken: true });
      expect(f.view()).toEqual({ phase: 'reply', caption: 'new' });
      expect(f.events).toEqual(['hold', 'release:resume']);
    }
  });
  it('a screen change in the stopped ask still counts when the new one ends', async () => {
    const f = fixture();
    await f.press();
    f.status('speaking', { caption: 'Opening Netflix.' });
    f.voice.screenChanged();
    await f.press();
    f.say({ type: 'error', code: 'no-speech', message: 'whatever' });
    expect(f.events).toEqual(['hold', 'release:resume']); // an error always plays again; nothing is in front to play if the screen did change
  });
  it('listening anew waits for her to finish winding up; still busy or gone is said on screen, not by opening her', async () => {
    const waits = fixture({ pongs: [{ busy: false, caps: ['ask'] }, { busy: true, caps: ['ask'] }, { busy: true, caps: ['ask'] }, { busy: false, caps: ['ask'] }] });
    await waits.press();
    waits.status('speaking', { caption: 'x' });
    await waits.press();
    expect(waits.voice.phase).toBe('listening');
    expect(waits.links).toHaveLength(2);
    const stuck = fixture({ pongs: [{ busy: false, caps: ['ask'] }, { busy: true, caps: ['ask'] }] });
    await stuck.press();
    stuck.status('speaking', { caption: 'x' });
    await stuck.press();
    expect(stuck.view()).toEqual({ phase: 'error', caption: 'Nod.ie is busy' });
    expect(stuck.events).toEqual(['hold', 'release:resume']);
    const gone = fixture({ pongs: [{ busy: false, caps: ['ask'] }, null] });
    await gone.press();
    gone.status('thinking');
    await gone.press();
    expect(gone.view()).toEqual({ phase: 'error', caption: 'Nod.ie can’t listen right now' });
    expect(gone.events).toEqual(['hold', 'release:resume']);
  });
  it('while her answer is still showing: a new ask', async () => {
    const f = fixture();
    await f.press();
    f.say({ type: 'result', transcript: 'x', reply: 'y', spoken: true });
    await f.press();
    expect(f.voice.phase).toBe('listening');
    // The old answer's clock no longer takes the bar down.
    for (let t = 0; t < VOICE_REPLY_MS; t += 1000) { f.status('listening'); f.advance(1000); }
    expect(f.view()).toEqual({ phase: 'listening', caption: '' });
    expect(f.events).toEqual(['hold', 'release:resume', 'hold']);
  });
});

describe('cancel (Back, Home, a lock)', () => {
  it('closes the connection and the microphone, plays again, takes the bar down', async () => {
    const f = fixture();
    await f.press();
    expect(f.voice.cancel('Back')).toBe(true);
    expect(f.link().closed).toBe(true);
    expect(f.mics[0]!.open).toBe(false);
    expect(f.view()).toBeNull();
    expect(f.events).toEqual(['hold', 'release:resume']);
    expect(f.voice.cancel('Back')).toBe(false); // nothing to cancel: Back is Back again
    f.advance(VOICE_ASK_MS);
    expect(f.views.filter((view) => view?.phase === 'error')).toEqual([]);
  });
  it('Home and a lock don’t play again', async () => {
    const f = fixture();
    await f.press();
    f.status('speaking', { caption: 'x' });
    expect(f.voice.cancel('Home', { resume: false })).toBe(true);
    expect(f.events).toEqual(['hold', 'release:stay']);
  });
  it('while still finding her: the ask never starts', async () => {
    const f = fixture();
    const pressed = f.voice.record();
    expect(f.voice.cancel('Back')).toBe(true);
    await pressed;
    await settle();
    expect(f.mics).toEqual([]);
    expect(f.events).toEqual([]);
    expect(f.links.every((link) => link.closed)).toBe(true);
    expect(f.voice.active).toBe(false);
  });
  it('an answer still showing is taken down, and Back is not used up', async () => {
    const f = fixture();
    await f.press();
    f.say({ type: 'result', transcript: 'x', reply: 'y', spoken: true });
    expect(f.voice.cancel('Back')).toBe(false);
    expect(f.view()).toBeNull();
    expect(f.events).toEqual(['hold', 'release:resume']);
  });
});

describe('when it goes wrong', () => {
  it('nothing from her for 2 s while listening or thinking: a short error, then the bar goes', async () => {
    for (const during of ['listening', 'thinking']) {
      const f = fixture();
      await f.press();
      if (during === 'thinking') f.status('thinking');
      f.advance(VOICE_SILENCE_MS - 1);
      f.status(during); // still there
      f.advance(VOICE_SILENCE_MS - 1);
      expect(f.voice.active, during).toBe(true);
      f.advance(1);
      expect(f.view()).toEqual({ phase: 'error', caption: 'Didn’t catch that' });
      expect(f.link().closed).toBe(true);
      expect(f.mics[0]!.open).toBe(false);
      expect(f.events).toEqual(['hold', 'release:resume']);
      f.advance(VOICE_ERROR_MS);
      expect(f.view()).toBeNull();
    }
  });
  it('60 s of listening and thinking is the limit, however chatty she is', async () => {
    const f = fixture();
    await f.press();
    for (let t = 0; t < VOICE_ASK_MS - 1000; t += 1000) { f.status('thinking'); f.advance(1000); }
    expect(f.voice.active).toBe(true);
    f.status('thinking');
    f.advance(1000);
    expect(f.view()).toEqual({ phase: 'error', caption: 'Didn’t catch that' });
    expect(f.log.some((line) => line.includes('timeout'))).toBe(true);
  });
  it('speaking is outside both clocks, with only a long backstop', async () => {
    const f = fixture();
    await f.press();
    f.status('speaking', { caption: 'A long story.' });
    f.advance(VOICE_ASK_MS + VOICE_SILENCE_MS);
    expect(f.voice.phase).toBe('speaking');
    f.advance(VOICE_SPEAK_MS);
    expect(f.voice.active).toBe(false);
    expect(f.events).toEqual(['hold', 'release:resume']);
  });
  it('her errors: no speech, and the rest, in Sofa’s words and never hers', async () => {
    for (const [code, text] of [['no-speech', 'Didn’t catch that'], ['timeout', 'Didn’t catch that'], ['busy', 'Nod.ie is busy'], ['unavailable', 'Nod.ie can’t listen right now'], ['something-new', 'Didn’t catch that']] as const) {
      const f = fixture();
      await f.press();
      f.say({ type: 'error', code, message: '<b>her words</b>' });
      expect(f.view(), code).toEqual({ phase: 'error', caption: text });
      expect(f.events).toEqual(['hold', 'release:resume']);
      expect(f.mics[0]!.open).toBe(false);
    }
    expect(voiceErrorText('mic')).toBe('Microphone unavailable');
  });
  it('her own window is already listening: Record is her talk key, as before', async () => {
    const f = fixture();
    await f.press();
    f.say({ type: 'error', code: 'in-conversation', message: 'I’m already listening in my own window.' });
    await settle();
    expect(f.events).toEqual(['hold', 'release:resume', 'fallback']);
    expect(f.view()).toBeNull();
    expect(f.mics[0]!.open).toBe(false);
  });
  it('she closes the connection without a result', async () => {
    const f = fixture();
    await f.press();
    f.link().handlers.closed();
    expect(f.view()).toEqual({ phase: 'error', caption: 'Didn’t catch that' });
    expect(f.events).toEqual(['hold', 'release:resume']);
  });
  it('messages it does not know are ignored', async () => {
    const f = fixture();
    await f.press();
    f.say({ type: 'pong' });
    f.status('dreaming');
    f.say({ type: 'status' });
    expect(f.voice.phase).toBe('listening');
  });
});

describe('what is logged', () => {
  it('states, codes and lengths; never what was heard or said', async () => {
    const f = fixture({ pong: { busy: false, caps: ['ask', 'partials'] } });
    await f.press();
    f.status('listening', { caption: 'SECRET-PARTIAL', partial: true });
    f.status('thinking', { caption: 'SECRET-HEARD' });
    f.status('speaking', { caption: 'SECRET-SAID' });
    f.say({ type: 'result', transcript: 'SECRET-HEARD', reply: 'SECRET-SAID', action: { kind: 'sofa', action: 'SECRET ACTION', status: 'done' }, spoken: true });
    await f.press();
    f.say({ type: 'error', code: 'SECRET CODE', message: 'SECRET-MESSAGE' });
    const all = f.log.join('\n');
    expect(all).not.toMatch(/SECRET/);
    expect(all).toContain('heard 12 chars, reply 11 chars, spoken, sofa ? done');
    expect(all).toContain('Voice: listening (live words)');
    expect(all).toContain('failed (?)');
  });
});

describe('the transcript hook', () => {
  const HEARD = 'remind me about the dentist on tuesday';
  const REPLY = 'I have noted the dentist for Tuesday.';
  it('hands over what she heard and replied, with the source and flags, and the log keeps lengths only', async () => {
    const f = fixture();
    await f.press();
    f.say({ type: 'result', transcript: HEARD, reply: REPLY, action: { kind: 'sofa', action: 'open', status: 'done' }, spoken: true });
    expect(f.transcripts).toEqual([{ source: 'push', heard: HEARD, reply: REPLY, flags: { spoken: true, quiet: false, resume: false, screenChanged: false, action: 'sofa open done' } }]);
    const logged = f.log.join('\n');
    expect(logged).toContain(`Voice: result (heard ${HEARD.length} chars, reply ${REPLY.length} chars, spoken`);
    expect(logged).not.toContain('dentist');
    expect(logged).not.toContain('Tuesday');
  });
  it('marks a "Hey Nodie" ask as wake, and a later Record press as push again', async () => {
    const f = fixture();
    const frames: unknown[] = [];
    const handlers = f.voice.adopt({ link: { send: (frame) => { frames.push(frame); }, close: () => undefined }, mic: { stop: () => undefined }, partials: false })!;
    handlers.message({ type: 'result', transcript: HEARD, reply: REPLY, spoken: false });
    expect(f.transcripts.at(-1)).toMatchObject({ source: 'wake', heard: HEARD, reply: REPLY, flags: { spoken: false, resume: true } });
    f.advance(VOICE_UNSPOKEN_MAX_MS);
    await f.press();
    f.say({ type: 'result', transcript: 'x', reply: 'y', spoken: true });
    expect(f.transcripts.at(-1)).toMatchObject({ source: 'push' });
    expect(f.log.join('\n')).not.toContain('dentist');
  });
  it('a transcript that throws does not break the answer', async () => {
    const f = fixture();
    (f.voice as unknown as { deps: { transcript: () => void } }).deps.transcript = () => { throw new Error('disk full'); };
    await f.press();
    f.say({ type: 'result', transcript: HEARD, reply: REPLY, spoken: true });
    expect(f.view()).toEqual({ phase: 'reply', caption: REPLY });
  });
});

describe('music paused behind (pauseWhenLeft = false) has its own resume rule', () => {
  const result = (action?: { kind: string; action: string; status: string }) =>
    ({ type: 'result' as const, transcript: 'x', reply: 'y', spoken: true, ...(action ? { action } : {}) });

  it('plays again after an ordinary answer, and after Home or a closed pair from a control command', async () => {
    for (const how of [undefined, 'screen'] as const) {
      const f = fixture();
      await f.press();
      if (how) f.voice.screenChanged(how);
      f.say(result());
      expect(f.events).toEqual(['hold', how ? 'release:stay' : 'release:resume']); // the app in front: as before
      expect(f.behind).toEqual([true]);
    }
  });

  it('stays paused after an app was opened or switched to, or after pause or play', async () => {
    for (const how of ['app', 'media'] as const) {
      const f = fixture();
      await f.press();
      f.voice.screenChanged(how);
      f.say(result());
      expect(f.events, how).toEqual(['hold', 'release:stay']);
      expect(f.behind, how).toEqual([false]);
    }
    const opened = fixture();
    await opened.press();
    opened.voice.appOpened(); // from anywhere: the app in front's rule is untouched by it
    opened.say(result());
    expect(opened.events).toEqual(['hold', 'release:resume']);
    expect(opened.behind).toEqual([false]);
  });

  it('follows what she did: open, search, resume and media keep it paused; home and others play it again', async () => {
    for (const [action, stays] of [['open', true], ['search', true], ['resume', true], ['media', true], ['home', false], ['recent', false]] as const) {
      const f = fixture();
      await f.press();
      f.say(result({ kind: 'sofa', action, status: 'done' }));
      expect(f.behind, action).toEqual([!stays]);
    }
  });

  it('Home pressed during an ask: the app in front stays paused, the music plays again; a lock keeps both paused', async () => {
    const home = fixture();
    await home.press();
    home.voice.cancel('Home', { resume: false, resumeBehind: true });
    expect(home.events).toEqual(['hold', 'release:stay']);
    expect(home.behind).toEqual([true]);
    const locked = fixture();
    await locked.press();
    locked.voice.cancel('screen locked', { resume: false });
    expect(locked.behind).toEqual([false]);
  });

  it('starts clean on the next ask', async () => {
    const f = fixture();
    await f.press();
    f.voice.screenChanged('app');
    f.say(result());
    await f.press();
    f.say(result());
    expect(f.behind).toEqual([false, true]);
  });
});
