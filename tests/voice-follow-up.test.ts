import { describe, expect, it } from 'vitest';
import type { VoiceBarView } from '../src/shared/types';
import { FrameDecoder, type VoiceFrame, type VoiceMessage } from '../src/main/voice-frames';
import { VOICE_ASK_MS, VOICE_ERROR_MS, VOICE_REPLY_MS, VOICE_SPEAK_MS, VoiceAsk, type VoiceLinkHandlers, type VoicePong } from '../src/main/voice-ask';
import { VoiceWake, WAKE_HANDED_MAX_MS, WAKE_RETRY_MS, type WakeMode, type WakeScreen } from '../src/main/voice-wake';
import type { VoiceTranscriptEntry } from '../src/main/voice-transcripts';
import {
  endsWithQuestion, FOLLOW_UP_GAP_MS, FOLLOW_UP_NO_SPEECH_MS, FOLLOW_UP_SETTLE_MS, FOLLOW_UP_WAIT_LONG_MS, FOLLOW_UP_MAX, FOLLOW_UP_WAIT_MS, followUpAllowed, followUpReason, invitesReply, type FollowUpTurn,
} from '../src/main/voice-follow-up';

describe('does her answer invite a reply?', () => {
  it('a reply whose last sentence ends with "?", closing quotes and spaces aside', () => {
    for (const reply of ['There are 412 films in Jellyfin. Want me to check now?', 'Which one?', '“Want it full screen instead?”  ', 'She asked "really?"\n', 'Which room?)', 'どれ？']) {
      expect(endsWithQuestion(reply), reply).toBe(true);
    }
    for (const reply of ['There are 412 films.', 'Is it raining? No, it is dry.', 'Why? Because.', '?!', 'Want me to check…', '', '   ', null, undefined, 42]) {
      expect(endsWithQuestion(reply), String(reply)).toBe(false);
    }
  });
  it('her own expectsReply decides when she sends it; the question mark only when she does not', () => {
    expect(invitesReply('Shall I?', undefined)).toBe('question');
    expect(invitesReply('Done.', undefined)).toBe(null);
    expect(invitesReply('Tell me which one.', true)).toBe('flag');
    expect(invitesReply('Shall I?', true)).toBe('flag');
    expect(invitesReply('Shall I?', false)).toBe(null);
    // Anything that is not a boolean is no flag at all.
    expect(invitesReply('Shall I?', 'yes')).toBe('question');
    expect(invitesReply('Done.', 1)).toBe(null);
  });
});

describe('may a follow-up listen?', () => {
  const turn: FollowUpTurn = { origin: 'wake', chain: 0, reply: 'Want me to check now?', expectsReply: undefined, spoken: true, quiet: false, prompt: false, screenChanged: false };
  const home = { wakeWord: 'home', inFront: 'home' } as const;
  it('after a spoken question, on Home', () => {
    expect(followUpReason(turn, home)).toBe('question');
    expect(followUpReason({ ...turn, reply: 'Pick one.', expectsReply: true }, home)).toBe('flag');
  });
  it('not after an answer that was not spoken, was quiet, changed the screen or was empty', () => {
    expect(followUpReason({ ...turn, spoken: false }, home)).toBe(null);
    expect(followUpReason({ ...turn, quiet: true, reply: 'Paused?' }, home)).toBe(null);
    expect(followUpReason({ ...turn, screenChanged: true }, home)).toBe(null);
    expect(followUpReason({ ...turn, reply: '' }, home)).toBe(null);
    expect(followUpReason({ ...turn, reply: undefined, expectsReply: true }, home)).toBe(null);
  });
  it('wake_word "off": only a conversation that began with Record', () => {
    expect(followUpAllowed('wake', { wakeWord: 'off', inFront: 'home' })).toBe(false);
    expect(followUpAllowed('push', { wakeWord: 'off', inFront: 'home' })).toBe(true);
    expect(followUpAllowed('push', { wakeWord: 'off', inFront: 'app' })).toBe(true);
  });
  it('wake_word "home": never over an app, whoever began it; "always": anywhere', () => {
    expect(followUpAllowed('push', { wakeWord: 'home', inFront: 'app' })).toBe(false);
    expect(followUpAllowed('wake', { wakeWord: 'home', inFront: 'app' })).toBe(false);
    expect(followUpAllowed('wake', { wakeWord: 'always', inFront: 'app' })).toBe(true);
  });
  it('her quiet "Yes?" after a bare "Hey Nodie" (prompt) always listens, but not after a changed screen, over an app in "home" mode, or past the limit', () => {
    const yes: FollowUpTurn = { ...turn, reply: 'Yes?', spoken: false, quiet: true, prompt: true };
    expect(followUpReason(yes, home)).toBe('prompt');
    expect(followUpReason({ ...yes, expectsReply: false }, home)).toBe('prompt');
    expect(followUpReason({ ...yes, screenChanged: true }, home)).toBe(null);
    expect(followUpReason(yes, { wakeWord: 'home', inFront: 'app' })).toBe(null);
    expect(followUpReason(yes, { wakeWord: 'off', inFront: 'home' })).toBe(null);
    expect(followUpReason({ ...yes, chain: FOLLOW_UP_MAX }, home)).toBe(null);
  });
  it(`at most ${FOLLOW_UP_MAX} in a row`, () => {
    expect(followUpReason({ ...turn, chain: FOLLOW_UP_MAX - 1 }, home)).toBe('question');
    expect(followUpReason({ ...turn, chain: FOLLOW_UP_MAX }, home)).toBe(null);
  });
});

/** Let the awaits inside the machines run. */
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

interface FakeLink { handlers: VoiceLinkHandlers; frames: VoiceFrame[]; closed: boolean }
interface FakeMic { open: boolean; audio: (pcm: Buffer) => void; stopped: () => void }

const CAPS = ['ask', 'transcribe', 'presence', 'endpoint', 'partials', 'wake', 'screen', 'media'];
const QUESTION = 'There are 412 films in Jellyfin. Want me to check now?';

/** The voice bar and the wake word together, as index.ts wires them, with a fake socket, microphones, clock and screen. */
function fixture(over: { mode?: WakeMode; screen?: WakeScreen; pong?: VoicePong } = {}) {
  let now = 0;
  const timers: { fn: () => void; at: number }[] = [];
  const links: FakeLink[] = [];
  const mics: FakeMic[] = [];
  const views: (VoiceBarView | null)[] = [];
  const events: string[] = [];
  const log: string[] = [];
  const transcripts: VoiceTranscriptEntry[] = [];
  /** The ask's own mic dot (barge-in), on and off in order. */
  const dots: boolean[] = [];
  /** The wake word's dot, on and off in order. */
  const wakeDots: boolean[] = [];
  /** The ask's dot glow (barge-in), as sent. */
  const glows: number[] = [];
  /** The one dot both drive, as index.ts wires them (one showMicDot): the last on or off wins. */
  const shown: boolean[] = [];
  const state = { mode: over.mode ?? 'home' as WakeMode, screen: over.screen ?? 'home' as WakeScreen, pong: over.pong ?? { busy: false, caps: CAPS }, idles: 0, micThrows: false };
  const setTimer = (fn: () => void, ms: number) => { const timer = { fn, at: now + ms }; timers.push(timer); return timer; };
  const clearTimer = (timer: unknown) => { const at = timers.indexOf(timer as typeof timers[number]); if (at >= 0) timers.splice(at, 1); };
  const locked = async () => false;
  const ping = async () => state.pong;
  const connect = async (handlers: VoiceLinkHandlers) => {
    const decoder = new FrameDecoder();
    const link: FakeLink = { handlers, frames: [], closed: false };
    links.push(link);
    return { send: (frame: Buffer) => { if (!link.closed) link.frames.push(...decoder.push(frame)); }, close: () => { link.closed = true; } };
  };
  const mic = (audio: (pcm: Buffer) => void, stopped: () => void) => {
    if (state.micThrows) throw new Error('no pw-record');
    const one: FakeMic = { open: true, audio, stopped };
    mics.push(one);
    return { stop: () => { one.open = false; } };
  };
  const voice: VoiceAsk = new VoiceAsk({
    enabled: () => true, locked, ping, connect, mic,
    hold: async () => { events.push('hold'); },
    release: async (resume) => { events.push(`release:${resume ? 'resume' : 'stay'}`); },
    fallback: () => { events.push('fallback'); },
    show: (view) => { views.push(view); },
    indicator: (on) => { dots.push(on); shown.push(on); },
    micLevel: (value) => { glows.push(value); },
    now: () => now,
    level: () => undefined,
    log: (line) => { log.push(line); },
    transcript: (entry) => { transcripts.push(entry); },
    clear: () => wake.release('Record'),
    idle: () => { state.idles++; wake.update(); },
    followUp: () => ({ wakeWord: state.mode, inFront: state.screen }),
    continued: () => wake.continued(),
    setTimer, clearTimer, delay: async () => undefined,
  });
  const wake: VoiceWake = new VoiceWake({
    mode: () => state.mode, screen: () => state.screen, enabled: () => true, busy: () => voice.active,
    locked, ping, connect, mic,
    adopt: (session) => voice.adopt(session),
    barge: { allowed: () => voice.bargeAllowed, refuse: () => voice.refuseBarge() },
    indicator: (on) => { wakeDots.push(on); shown.push(on); },
    log: (line) => { log.push(line); },
    now: () => now,
    setTimer, clearTimer,
  });
  const advance = async (ms: number) => {
    await settle();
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
  };
  const link = () => links.at(-1)!;
  const say = (message: VoiceMessage, to = link()) => { to.handlers.message(message); };
  const status = (name: string, more: Record<string, unknown> = {}) => say({ type: 'status', state: name, level: 0, caption: '', ...more });
  const header = (l = link()) => (l.frames[0]?.kind === 'json' ? l.frames[0].message : null);
  /** Record, with the wake word not listening (so letting go of it takes no time). */
  const press = async () => { await voice.record(); await settle(); };
  /** Her whole answer, from thinking to the result she sends once she has finished speaking. */
  const answer = (reply: string, more: Record<string, unknown> = {}) => {
    status('thinking', { caption: 'how many films are in jellyfin' });
    status('speaking', { caption: reply, level: 0.5 });
    status('idle');
    say({ type: 'result', transcript: 'how many films are in jellyfin', reply, spoken: true, ...more });
  };
  const recording = () => mics.filter((one) => one.open).length;
  /** Time passes while she listens: her listening status, about every half second (she sends it 30 times a second). */
  const hum = async (ms: number, more: Record<string, unknown> = {}) => {
    for (let left = ms; left > 0; left -= 500) {
      if (!link().closed) status('listening', { level: 0.01, ...more });
      await advance(Math.min(500, left));
    }
  };
  const lines = (text: string) => log.filter((line) => line.startsWith(text));
  /** Connections that were asks (Record's, her name's after it was heard, follow-ups), not the wake word's own. */
  const asks = () => links.filter((l) => l.frames[0]?.kind === 'json' && l.frames[0].message.type === 'ask').length;
  return { voice, wake, state, links, link, mics, views, events, log, transcripts, dots, wakeDots, glows, shown, advance, hum, say, status, header, press, answer, recording, lines, asks, view: () => views.at(-1) };
}

/** A push ask that has been answered with `reply`, and the follow-up (if any) now listening. */
async function asked(f: ReturnType<typeof fixture>, reply = QUESTION, more: Record<string, unknown> = {}) {
  await f.press();
  f.answer(reply, more);
  await f.advance(FOLLOW_UP_GAP_MS);
}

describe('a follow-up listens after her question', () => {
  it('only once she has finished speaking: her result, then a moment, then the microphone', async () => {
    const f = fixture();
    await f.press();
    expect(f.recording()).toBe(1);
    f.status('thinking');
    f.status('speaking', { caption: QUESTION });
    expect(f.recording()).toBe(0); // never while she speaks
    f.say({ type: 'result', transcript: 'how many films', reply: QUESTION, spoken: true });
    expect(f.lines('Voice: follow-up listening')).toEqual(['Voice: follow-up listening (reason: question)']);
    expect(f.recording()).toBe(0);
    expect(f.links).toHaveLength(1);
    expect(f.view()).toEqual({ phase: 'reply', caption: QUESTION }); // her words stay up a moment
    expect(f.voice.active).toBe(true); // the wake word stays off meanwhile
    await f.advance(FOLLOW_UP_GAP_MS - 1);
    expect(f.recording()).toBe(0);
    await f.advance(1);
    expect(f.links).toHaveLength(2);
    expect(f.header()).toEqual({ v: 1, type: 'ask', source: 'push', format: 's16le', rate: 16000, channels: 1 });
    expect(f.recording()).toBe(1);
    expect(f.voice.phase).toBe('listening');
    expect(f.view()).toEqual({ phase: 'listening', caption: '', live: true, followUp: 'answer' });
    expect(f.events).toEqual(['hold']); // what was paused stays paused between the turns
    expect(f.state.idles).toBe(0);
  });
  it('her expectsReply is the reason, when she sends it', async () => {
    const f = fixture();
    await asked(f, 'Tell me which one.', { expectsReply: true });
    expect(f.lines('Voice: follow-up listening')).toEqual(['Voice: follow-up listening (reason: flag)']);
    expect(f.voice.phase).toBe('listening');
    const no = fixture();
    await asked(no, QUESTION, { expectsReply: false });
    expect(no.asks()).toBe(1);
    expect(no.voice.active).toBe(false);
  });
  it('the answer is heard and answered, and kept in the transcript as a follow-up', async () => {
    const f = fixture();
    await asked(f);
    f.status('listening', { caption: 'yes please', partial: true, level: 0.4 });
    expect(f.view()).toEqual({ phase: 'listening', caption: 'yes please', live: true, followUp: 'answer' });
    await f.hum(FOLLOW_UP_WAIT_MS); // speaking: no more waiting for speech to start
    expect(f.voice.phase).toBe('listening');
    f.status('endpoint');
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (heard)']);
    expect(f.recording()).toBe(0);
    f.answer('Three new films were added this week.');
    expect(f.transcripts.map((entry) => entry.source)).toEqual(['push', 'follow-up']);
    expect(f.view()).toEqual({ phase: 'reply', caption: 'Three new films were added this week.' });
    expect(f.events).toEqual(['hold', 'release:resume']);
    expect(f.state.idles).toBe(1);
  });
  it('with live words too, a voice loud enough is speech starting (the words may lag it)', async () => {
    const f = fixture();
    await asked(f);
    await f.hum(FOLLOW_UP_WAIT_MS - 500, { level: 0.05 });
    f.status('listening', { level: 0.6 }); // no words yet
    f.status('listening', { level: 0.5 });
    await f.hum(FOLLOW_UP_WAIT_MS);
    expect(f.voice.phase).toBe('listening');
    expect(f.lines('Voice: follow-up ended')).toEqual([]);
  });
  it('without live words, a voice loud enough is speech starting', async () => {
    const f = fixture({ pong: { busy: false, caps: ['ask', 'wake'] } });
    await asked(f);
    await f.hum(FOLLOW_UP_WAIT_MS - 500, { level: 0.05 });
    f.status('listening', { level: 0.6 });
    f.status('listening', { level: 0.5 });
    await f.hum(FOLLOW_UP_WAIT_MS);
    expect(f.voice.phase).toBe('listening');
    expect(f.lines('Voice: follow-up ended')).toEqual([]);
  });
});

describe('what counts as speech starting', () => {
  it('one loud reading is not speech: it still ends quietly at the wait', async () => {
    const f = fixture();
    await asked(f);
    await f.hum(1000);
    f.status('listening', { level: 0.9 }); // a door, a click
    f.status('listening', { level: 0.05 });
    f.status('listening', { level: 0.9 });
    await f.hum(FOLLOW_UP_WAIT_MS);
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (no speech)']);
    expect(f.view()).toBeNull();
  });
  it(`loudness in the first ${FOLLOW_UP_SETTLE_MS} ms after the microphone opens does not count`, async () => {
    const f = fixture();
    await asked(f);
    f.status('listening', { level: 0.9 });
    f.status('listening', { level: 0.9 });
    f.status('listening', { level: 0.9 });
    await f.advance(FOLLOW_UP_SETTLE_MS - 1);
    f.status('listening', { level: 0.9 }); // the fourth, still settling
    await f.hum(FOLLOW_UP_WAIT_MS);
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (no speech)']);
    // After it: two in a row are speech.
    const g = fixture();
    await asked(g);
    await g.advance(FOLLOW_UP_SETTLE_MS);
    g.status('listening', { level: 0.9 });
    g.status('listening', { level: 0.9 });
    await g.hum(FOLLOW_UP_WAIT_MS);
    expect(g.voice.phase).toBe('listening');
  });
  it('a start on loudness alone still ends quietly when she hears no speech', async () => {
    const f = fixture();
    await asked(f);
    await f.advance(FOLLOW_UP_SETTLE_MS);
    f.status('listening', { level: 0.9 });
    f.status('listening', { level: 0.9 });
    await f.hum(FOLLOW_UP_WAIT_MS); // the wait is over: she decides
    f.say({ type: 'error', code: 'no-speech' });
    expect(f.view()).toBeNull(); // no "Didn't catch that"
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (no speech)']);
  });
  it('her no-speech after words were shown still ends quietly, logged so her bug can be spotted', async () => {
    const f = fixture();
    await asked(f);
    f.status('listening', { caption: 'um', partial: true });
    f.say({ type: 'error', code: 'no-speech' });
    expect(f.view()).toBeNull(); // no "Didn't catch that"
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (no speech after words)']);
    expect(f.lines('Voice: failed')).toEqual([]);
    expect(f.events).toEqual(['hold', 'release:resume']);
  });
  it('outside a follow-up, her no-speech is still "Didn\'t catch that"', async () => {
    const f = fixture();
    await f.press();
    f.status('listening', { caption: 'um', partial: true });
    f.say({ type: 'error', code: 'no-speech' });
    expect(f.view()).toEqual({ phase: 'error', caption: 'Didn’t catch that' });
  });
});

describe('a longer wait for the first words (noSpeechMs)', () => {
  const LONG = [...CAPS, 'noSpeechMs'];
  const ASK = { v: 1, type: 'ask', source: 'push', format: 's16le', rate: 16000, channels: 1 };
  it(`asks a follow-up to wait ${FOLLOW_UP_NO_SPEECH_MS} ms when her ping offers it, and waits ${FOLLOW_UP_WAIT_LONG_MS} ms itself`, async () => {
    const f = fixture({ pong: { busy: false, caps: LONG } });
    await asked(f);
    expect(f.header(f.links[0])).toEqual(ASK); // never on the Record ask itself
    expect(f.header(f.links[1])).toEqual({ ...ASK, noSpeechMs: FOLLOW_UP_NO_SPEECH_MS });
    await f.hum(FOLLOW_UP_WAIT_MS + 1000);
    expect(f.voice.phase).toBe('listening'); // past the usual 6 s
    await f.hum(FOLLOW_UP_WAIT_LONG_MS - FOLLOW_UP_WAIT_MS - 1000);
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (no speech)']);
  });
  it('without it in her ping, the header and the wait stay as they were', async () => {
    const f = fixture();
    await asked(f);
    expect(f.header(f.links[1])).toEqual(ASK);
    await f.hum(FOLLOW_UP_WAIT_MS);
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (no speech)']);
  });
  it('goes by the ping just before the follow-up, not an older one', async () => {
    const gone = fixture({ pong: { busy: false, caps: LONG } });
    await gone.press();
    gone.answer(QUESTION);
    gone.state.pong = { busy: false, caps: CAPS }; // she restarted as an older Nod.ie
    await gone.advance(FOLLOW_UP_GAP_MS);
    expect(gone.header(gone.links[1])).toEqual(ASK);
    await gone.hum(FOLLOW_UP_WAIT_MS);
    expect(gone.voice.active).toBe(false);
    const came = fixture();
    await came.press();
    came.answer(QUESTION);
    came.state.pong = { busy: false, caps: LONG };
    await came.advance(FOLLOW_UP_GAP_MS);
    expect(came.header(came.links[1])).toEqual({ ...ASK, noSpeechMs: FOLLOW_UP_NO_SPEECH_MS });
  });
  it('refused (invalid) although offered: that follow-up ends quietly, and it is not sent again this session', async () => {
    const f = fixture({ pong: { busy: false, caps: LONG } });
    await asked(f);
    expect(f.header(f.links[1])).toEqual({ ...ASK, noSpeechMs: FOLLOW_UP_NO_SPEECH_MS });
    f.say({ type: 'error', code: 'invalid' }, f.links[1]);
    expect(f.view()).toBeNull(); // no "Didn't catch that"
    expect(f.voice.active).toBe(false);
    expect(f.lines('Voice: follow-up:')).toEqual(['Voice: follow-up: Nod.ie refused noSpeechMs; not sending it again']);
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (error: invalid)']);
    expect(f.lines('Voice: failed')).toEqual([]);
    f.wake.release('Record');
    await f.advance(1000);
    await asked(f); // her ping still offers it
    const asks = f.links.filter((l) => f.header(l)?.type === 'ask');
    expect(asks).toHaveLength(4);
    expect(f.header(asks[3])).toEqual(ASK);
    await f.hum(FOLLOW_UP_WAIT_MS); // and the usual wait
    expect(f.lines('Voice: follow-up ended').at(-1)).toBe('Voice: follow-up ended (no speech)');
  });
  it('an invalid on a follow-up that did not send it is an ordinary failure', async () => {
    const f = fixture();
    await asked(f);
    f.say({ type: 'error', code: 'invalid' });
    expect(f.view()).toEqual({ phase: 'error', caption: 'Didn’t catch that' });
    expect(f.lines('Voice: follow-up:')).toEqual([]);
  });
  it('never on a "Hey Nodie" ask: its connection is the wake request, and nothing more is sent', async () => {
    const f = fixture({ pong: { busy: false, caps: LONG } });
    f.wake.update();
    await f.advance(0);
    f.status('armed');
    f.status('wake');
    expect(f.link().frames.flatMap((frame) => (frame.kind === 'json' ? [frame.message] : []))).toEqual([{ v: 1, type: 'wake' }]);
    f.status('listening', { caption: 'how many films', partial: true });
    f.status('endpoint');
    f.answer(QUESTION, { source: 'wake' });
    await f.advance(FOLLOW_UP_GAP_MS);
    expect(f.header()).toEqual({ ...ASK, noSpeechMs: FOLLOW_UP_NO_SPEECH_MS }); // its follow-up does
  });
});

describe('barge-in: "stop" or "Hey Nodie" while she speaks', () => {
  const BARGE = [...CAPS, 'barge'];
  const ASK = { v: 1, type: 'ask', source: 'push', format: 's16le', rate: 16000, channels: 1 };
  const PCM = Buffer.alloc(640);
  const audio = (l: FakeLink) => l.frames.filter((frame) => frame.kind === 'audio').length;
  /** She is cut off mid-answer: her one terminal result, as agreed. */
  const cut = (f: ReturnType<typeof fixture>, interrupted: unknown, l = f.links[0]!) => f.say({
    type: 'result', transcript: '', reply: 'There are 412 films', spoken: true, quiet: false, interrupted, expectsReply: false, at: 1800,
  }, l);
  /** Record, then she thinks and starts saying her question. */
  const speaking = async (f: ReturnType<typeof fixture>) => {
    await f.press();
    f.status('endpoint', { caption: 'how many films' });
    f.status('thinking', { caption: 'how many films' });
    f.status('speaking', { caption: QUESTION, level: 0.5 });
  };
  it('asks for it only when her ping offers it, on Record asks and follow-ups alike', async () => {
    const f = fixture({ pong: { busy: false, caps: BARGE } });
    await asked(f);
    expect(f.header(f.links[0])).toEqual({ ...ASK, barge: true });
    expect(f.header(f.links[1])).toEqual({ ...ASK, barge: true });
    const old = fixture();
    await asked(old);
    expect(old.header(old.links[0])).toEqual(ASK);
    expect(old.header(old.links[1])).toEqual(ASK);
    const both = fixture({ pong: { busy: false, caps: [...BARGE, 'noSpeechMs'] } });
    await asked(both);
    expect(both.header(both.links[1])).toEqual({ ...ASK, noSpeechMs: FOLLOW_UP_NO_SPEECH_MS, barge: true });
  });
  it('with it, the microphone keeps streaming while she thinks and speaks, with the dot on, until her result', async () => {
    const f = fixture({ pong: { busy: false, caps: BARGE } });
    await speaking(f);
    const ask = f.links[0]!;
    expect(f.recording()).toBe(1);
    expect(f.dots).toEqual([true]);
    expect(f.view()).toEqual({ phase: 'speaking', caption: QUESTION });
    const before = audio(ask);
    f.mics[0]!.audio(PCM);
    expect(audio(ask)).toBe(before + 1); // she hears "stop" over her own voice
    f.say({ type: 'result', transcript: 'how many films', reply: 'There are 412 films.', spoken: true }, ask);
    expect(f.recording()).toBe(0);
    expect(f.dots).toEqual([true, false]);
    f.mics[0]!.audio(PCM);
    expect(audio(ask)).toBe(before + 1);
  });
  it('without it, the microphone stops as before (when she has heard the end), and no dot', async () => {
    const f = fixture();
    await f.press();
    f.status('endpoint');
    expect(f.recording()).toBe(0);
    f.status('speaking', { caption: QUESTION });
    expect(f.recording()).toBe(0);
    expect(f.dots).toEqual([]);
    // Straight from listening to speaking: stopped there too.
    const g = fixture();
    await g.press();
    g.status('speaking', { caption: QUESTION });
    expect(g.recording()).toBe(0);
  });
  it('"stop": the turn ends, the bar goes, what was paused plays again, and nothing listens for an answer', async () => {
    const f = fixture({ pong: { busy: false, caps: BARGE } });
    await speaking(f);
    cut(f, 'stop');
    expect(f.lines('Voice: she stopped')).toEqual(['Voice: she stopped (you said stop)']);
    expect(f.lines('Voice: result')).toEqual(['Voice: result (heard 0 chars, reply 19 chars, spoken, interrupted: stop) · resume']);
    expect(f.recording()).toBe(0);
    expect(f.dots).toEqual([true, false]);
    expect(f.view()).toBeNull();
    expect(f.events).toEqual(['hold', 'release:resume']);
    await f.advance(FOLLOW_UP_GAP_MS + 1000);
    expect(f.asks()).toBe(1);
    expect(f.lines('Voice: follow-up')).toEqual([]);
    expect(f.voice.active).toBe(false);
    expect(f.state.idles).toBe(1);
    expect(f.transcripts).toEqual([{ source: 'push', heard: '', reply: 'There are 412 films', flags: { spoken: true, quiet: false, resume: true, screenChanged: false, interrupted: 'stop' } }]);
    expect(f.log.join('\n')).not.toContain('412');
  });
  it('"Hey Nodie": a new ask listens at once, with no "Yes?" and nothing played again', async () => {
    const f = fixture({ pong: { busy: false, caps: BARGE } });
    await speaking(f);
    cut(f, 'wake');
    expect(f.lines('Voice: she stopped')).toEqual(['Voice: she stopped to listen (Hey Nodie)']);
    expect(f.lines('Voice: result')).toEqual(['Voice: result (heard 0 chars, reply 19 chars, spoken, interrupted: wake) · listen again']);
    expect(f.links[0]!.closed).toBe(true);
    await f.advance(0); // no gap: the user is already talking
    expect(f.asks()).toBe(2);
    expect(f.header(f.links[1])).toEqual({ ...ASK, barge: true });
    expect(f.voice.phase).toBe('listening');
    expect(f.view()).toEqual({ phase: 'listening', caption: '', live: true }); // a plain ask, not "Listening for your answer…"
    expect(f.views.some((view) => view?.followUp)).toBe(false);
    expect(f.events).toEqual(['hold']); // still paused
    expect(f.lines('Voice: follow-up listening')).toEqual(['Voice: follow-up listening (reason: barge)']);
    expect(f.transcripts[0]!.flags.interrupted).toBe('wake');
    // What it hears is answered and kept as begun by her name.
    f.status('listening', { caption: 'what about films from this year', partial: true, level: 0.4 }, );
    f.answer('Twelve.');
    expect(f.transcripts[1]!.source).toBe('wake');
    expect(f.events).toEqual(['hold', 'release:resume']);
  });
  it('"Hey Nodie" and then nothing said: it ends quietly and plays again what was paused', async () => {
    const f = fixture({ pong: { busy: false, caps: BARGE } });
    await speaking(f);
    cut(f, 'wake');
    await f.advance(0);
    await f.hum(FOLLOW_UP_WAIT_MS);
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (no speech)']);
    expect(f.view()).toBeNull();
    expect(f.events).toEqual(['hold', 'release:resume']);
  });
  it('"Hey Nodie" starts the count of follow-ups afresh', async () => {
    const f = fixture({ pong: { busy: false, caps: BARGE } });
    await asked(f);
    for (let i = 1; i < FOLLOW_UP_MAX; i++) {
      f.status('listening', { caption: 'yes', partial: true, level: 0.4 });
      f.answer(QUESTION);
      await f.advance(FOLLOW_UP_GAP_MS);
    }
    expect(f.asks()).toBe(FOLLOW_UP_MAX + 1);
    f.status('listening', { caption: 'yes', partial: true, level: 0.4 });
    f.status('thinking');
    f.status('speaking', { caption: QUESTION });
    cut(f, 'wake', f.link());
    await f.advance(0);
    expect(f.asks()).toBe(FOLLOW_UP_MAX + 2);
    f.status('listening', { caption: 'and', partial: true, level: 0.4 });
    f.answer(QUESTION); // a question after it may still be answered
    await f.advance(FOLLOW_UP_GAP_MS);
    expect(f.asks()).toBe(FOLLOW_UP_MAX + 3);
  });
  it('"Hey Nodie" listens wherever she was stopped: over an app in "home" mode, and with wake_word "off"', async () => {
    for (const over of [{ screen: 'app' as const }, { mode: 'off' as const }, { mode: 'off' as const, screen: 'app' as const }]) {
      const f = fixture({ pong: { busy: false, caps: BARGE }, ...over });
      await speaking(f);
      cut(f, 'wake');
      await f.advance(0);
      expect(f.asks(), JSON.stringify(over)).toBe(2);
      expect(f.voice.phase).toBe('listening');
      expect(f.events).toEqual(['hold']); // the video stays paused
      // An app opening (or the timer's look) while it listens does not stop it either.
      f.voice.frontChanged();
      expect(f.voice.phase).toBe('listening');
      expect(f.lines('Voice: cancelled')).toEqual([]);
      f.status('listening', { caption: 'pause it', partial: true, level: 0.4 });
      f.answer('Done.');
      expect(f.transcripts.at(-1)!.source).toBe('wake');
    }
  });
  it('an app opening over an ordinary follow-up in "home" mode still stops it, as before', async () => {
    const f = fixture({ pong: { busy: false, caps: BARGE } });
    await asked(f);
    expect(f.voice.phase).toBe('listening');
    f.state.screen = 'app';
    f.voice.frontChanged();
    expect(f.voice.active).toBe(false);
    expect(f.lines('Voice: cancelled')).toEqual(['Voice: cancelled (an app is in front) while listening']);
  });
  it('after "Hey Nodie" its loudness counts at once: no settling, since she is already quiet', async () => {
    const f = fixture({ pong: { busy: false, caps: BARGE } });
    await speaking(f);
    cut(f, 'wake');
    await f.advance(0);
    f.status('listening', { level: 0.5 });
    f.status('listening', { level: 0.5 }); // speech, straight away: no more waiting for it
    await f.hum(FOLLOW_UP_WAIT_MS + 1000);
    expect(f.voice.phase).toBe('listening');
    expect(f.lines('Voice: follow-up ended')).toEqual([]);
    // A follow-up to her question still ignores the first moment's loudness (her voice's echo).
    const g = fixture({ pong: { busy: false, caps: BARGE } });
    await asked(g);
    g.status('listening', { level: 0.5 });
    g.status('listening', { level: 0.5 });
    await g.hum(FOLLOW_UP_WAIT_MS);
    expect(g.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (no speech)']);
  });
  it('any other interrupted value is a stop; false or absent is an ordinary result', async () => {
    for (const value of ['banana', true, 1, { why: 'stop' }]) {
      const f = fixture({ pong: { busy: false, caps: BARGE } });
      await speaking(f);
      cut(f, value);
      await f.advance(FOLLOW_UP_GAP_MS);
      expect(f.lines('Voice: she stopped'), String(value)).toEqual(['Voice: she stopped (you said stop)']);
      expect(f.asks()).toBe(1);
      expect(f.transcripts[0]!.flags.interrupted).toBe('stop');
    }
    for (const value of [false, undefined, 0, '']) {
      const f = fixture({ pong: { busy: false, caps: BARGE } });
      await speaking(f);
      f.say({ type: 'result', transcript: 'how many films', reply: QUESTION, spoken: true, interrupted: value }, f.links[0]);
      await f.advance(FOLLOW_UP_GAP_MS);
      expect(f.lines('Voice: she stopped'), String(value)).toEqual([]);
      expect(f.asks()).toBe(2); // her question is answered as always
      expect('interrupted' in f.transcripts[0]!.flags).toBe(false);
    }
  });
  it('on an ask that did not ask for barge-in, interrupted is ignored: an ordinary result', async () => {
    for (const value of ['stop', 'wake']) {
      const f = fixture();
      await f.press();
      f.status('thinking');
      f.status('speaking', { caption: QUESTION });
      cut(f, value);
      await f.advance(FOLLOW_UP_GAP_MS);
      expect(f.lines('Voice: she stopped'), value).toEqual([]);
      expect(f.lines('Voice: result')).toEqual(['Voice: result (heard 0 chars, reply 19 chars, spoken) · resume']);
      expect(f.view()).toEqual({ phase: 'reply', caption: 'There are 412 films' }); // her words stay up, as ever
      expect(f.asks()).toBe(1);
      expect('interrupted' in f.transcripts[0]!.flags).toBe(false);
    }
  });
  it('a late invalid (once she has heard the end) is an ordinary failure, not a refusal', async () => {
    const f = fixture({ pong: { busy: false, caps: BARGE } });
    await speaking(f);
    f.say({ type: 'error', code: 'invalid' }, f.links[0]);
    expect(f.view()).toEqual({ phase: 'error', caption: 'Didn’t catch that' });
    expect(f.lines('Voice: Nod.ie refused')).toEqual([]);
    expect(f.voice.bargeAllowed).toBe(true);
    f.wake.release('Record');
    await f.advance(VOICE_ERROR_MS);
    await f.press();
    expect(f.header(f.link())).toEqual({ ...ASK, barge: true });
    // And for noSpeechMs on a follow-up likewise.
    const g = fixture({ pong: { busy: false, caps: [...CAPS, 'noSpeechMs'] } });
    await asked(g);
    g.status('listening', { caption: 'yes', partial: true, level: 0.4 });
    g.status('thinking');
    g.say({ type: 'error', code: 'invalid' }, g.links[1]);
    expect(g.lines('Voice: follow-up: Nod.ie refused')).toEqual([]);
    expect(g.lines('Voice: failed')).toEqual(['Voice: failed (invalid) while thinking']);
    g.wake.release('Record');
    await g.advance(VOICE_ERROR_MS);
    await asked(g);
    expect(g.header(g.link())).toEqual({ ...ASK, noSpeechMs: FOLLOW_UP_NO_SPEECH_MS });
  });
  it('the dot glows with the microphone while a barge-in ask has it, and not otherwise', async () => {
    const loud = Buffer.alloc(3200);
    for (let i = 0; i < loud.length; i += 2) loud.writeInt16LE(i % 4 ? 12_000 : -12_000, i);
    const f = fixture({ pong: { busy: false, caps: BARGE } });
    await speaking(f);
    f.mics[0]!.audio(loud);
    expect(f.glows.length).toBeGreaterThan(0);
    expect(f.glows.at(-1)!).toBeGreaterThan(0);
    const g = fixture();
    await g.press();
    g.mics[0]!.audio(loud);
    expect(g.glows).toEqual([]);
  });
  it('"stop" after a control command changed the screen: nothing is played again', async () => {
    const f = fixture({ pong: { busy: false, caps: BARGE } });
    await speaking(f);
    f.voice.screenChanged();
    cut(f, 'stop');
    expect(f.events).toEqual(['hold', 'release:stay']);
  });
  it('Back while she speaks is a cancel, not a barge: the microphone and the dot go', async () => {
    const f = fixture({ pong: { busy: false, caps: BARGE } });
    await speaking(f);
    expect(f.voice.cancel('Back')).toBe(true);
    expect(f.recording()).toBe(0);
    expect(f.dots).toEqual([true, false]);
    expect(f.lines('Voice: she stopped')).toEqual([]);
  });
  it('refused (invalid) although offered: not sent again this session; a Record ask listens anew without it', async () => {
    const f = fixture({ pong: { busy: false, caps: BARGE } });
    await f.press();
    expect(f.header(f.links[0])).toEqual({ ...ASK, barge: true });
    f.say({ type: 'error', code: 'invalid' }, f.links[0]);
    await f.advance(0);
    expect(f.lines('Voice: Nod.ie refused')).toEqual(['Voice: Nod.ie refused barge; not sending it again']);
    expect(f.lines('Voice: failed')).toEqual([]);
    expect(f.links[0]!.closed).toBe(true);
    expect(f.asks()).toBe(2);
    expect(f.header(f.links[1])).toEqual(ASK);
    expect(f.voice.phase).toBe('listening');
    expect(f.events).toEqual(['hold']);
    expect(f.dots).toEqual([true, false]);
    f.status('thinking');
    f.status('speaking', { caption: QUESTION });
    expect(f.recording()).toBe(0); // back to stopping when she speaks
    f.say({ type: 'result', transcript: 'x', reply: 'Done.', spoken: true }, f.links[1]);
    f.wake.release('Record');
    await f.advance(1000);
    await asked(f); // her ping still offers it
    const asks = f.links.filter((l) => f.header(l)?.type === 'ask');
    expect(asks.slice(2).map((l) => f.header(l))).toEqual([ASK, ASK]);
    expect(f.lines('Voice: Nod.ie refused')).toHaveLength(1);
  });
  it('refused on a follow-up that also asked for noSpeechMs: neither is sent again, and that follow-up ends quietly', async () => {
    const f = fixture({ pong: { busy: false, caps: [...BARGE, 'noSpeechMs'] } });
    await asked(f);
    f.say({ type: 'error', code: 'invalid' }, f.links[1]);
    expect(f.view()).toBeNull();
    expect(f.lines('Voice: follow-up: Nod.ie refused')).toEqual(['Voice: follow-up: Nod.ie refused noSpeechMs; not sending it again']);
    expect(f.lines('Voice: Nod.ie refused')).toEqual(['Voice: Nod.ie refused barge; not sending it again']);
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (error: invalid)']);
    expect(f.events).toEqual(['hold', 'release:resume']);
    f.wake.release('Record');
    await f.advance(1000);
    await asked(f);
    const asks = f.links.filter((l) => f.header(l)?.type === 'ask');
    expect(asks.slice(2).map((l) => f.header(l))).toEqual([ASK, ASK]);
  });
  it('an invalid on an ask that sent neither is an ordinary failure', async () => {
    const f = fixture();
    await f.press();
    f.say({ type: 'error', code: 'invalid' });
    expect(f.view()).toEqual({ phase: 'error', caption: 'Didn’t catch that' });
    expect(f.lines('Voice: Nod.ie refused')).toEqual([]);
  });
  describe('on "Hey Nodie": the wake request asks for it, and the ask her name leads to keeps the microphone', () => {
    const WAKE = { v: 1, type: 'wake' };
    const json = (l: FakeLink) => l.frames.flatMap((frame) => (frame.kind === 'json' ? [frame.message] : []));
    /** Armed, then she hears her name: the wake connection is now an ask. */
    const woken = async (f: ReturnType<typeof fixture>) => {
      f.wake.update();
      await f.advance(0);
      f.status('armed');
      f.status('wake');
      return f.link();
    };
    /** Her name was heard, then what was said, and she is now speaking her answer. */
    const wokenSpeaking = async (f: ReturnType<typeof fixture>) => {
      const l = await woken(f);
      f.status('listening', { caption: 'tell me about jellyfin', partial: true, level: 0.4 });
      f.status('endpoint');
      f.status('thinking');
      f.status('speaking', { caption: QUESTION, level: 0.5 });
      return l;
    };
    it('the wake request says barge only when her ping offers it', async () => {
      const f = fixture({ pong: { busy: false, caps: BARGE } });
      expect(json(await woken(f))[0]).toEqual({ ...WAKE, barge: true });
      const old = fixture();
      expect(json(await woken(old))).toEqual([WAKE]);
    });
    it('with it, the microphone and the wake word\'s dot stay on while she thinks and speaks, and go with her result', async () => {
      const f = fixture({ pong: { busy: false, caps: BARGE } });
      const l = await wokenSpeaking(f);
      expect(f.recording()).toBe(1);
      expect(f.wakeDots).toEqual([true]);
      expect(f.dots).toEqual([]); // the dot is the wake word's: its microphone
      const before = audio(l);
      f.mics[0]!.audio(PCM);
      expect(audio(l)).toBe(before + 1);
      f.say({ type: 'result', transcript: 'tell me about jellyfin', reply: 'It is a media server.', spoken: true }, l);
      expect(f.recording()).toBe(0);
      expect(f.wakeDots).toEqual([true, false]);
    });
    it('without it, the microphone stops when she has heard the end, as before', async () => {
      const f = fixture();
      await woken(f);
      f.status('endpoint');
      expect(f.recording()).toBe(0);
      expect(f.wakeDots).toEqual([true, false]);
    });
    it('"stop": the bar goes, what was paused plays again, nothing listens for an answer, and the wake word arms again', async () => {
      const f = fixture({ pong: { busy: false, caps: BARGE } });
      const l = await wokenSpeaking(f);
      cut(f, 'stop', l);
      expect(f.lines('Voice: she stopped')).toEqual(['Voice: she stopped (you said stop)']);
      expect(f.recording()).toBe(0);
      expect(f.view()).toBeNull();
      expect(f.events).toEqual(['hold', 'release:resume']);
      expect(f.transcripts[0]).toMatchObject({ source: 'wake', flags: { interrupted: 'stop' } });
      await f.advance(FOLLOW_UP_GAP_MS + 1000);
      expect(f.asks()).toBe(0); // her name's ask began as a wake request: no ask after it
      expect(f.voice.active).toBe(false);
      expect(f.wake.phase).toBe('arming'); // listening for her name again
      expect(json(f.link())).toEqual([{ ...WAKE, barge: true }]);
    });
    it('"Hey Nodie": a new ask listens at once, with no "Yes?", still paused', async () => {
      const f = fixture({ pong: { busy: false, caps: BARGE } });
      const l = await wokenSpeaking(f);
      cut(f, 'wake', l);
      expect(f.lines('Voice: she stopped')).toEqual(['Voice: she stopped to listen (Hey Nodie)']);
      await f.advance(0);
      expect(f.recording()).toBe(1);
      expect(f.header(f.link())).toEqual({ ...ASK, barge: true });
      expect(f.voice.phase).toBe('listening');
      expect(f.view()).toEqual({ phase: 'listening', caption: '', live: true });
      expect(f.events).toEqual(['hold']);
      expect(f.dots).toEqual([true]); // the new ask's own microphone
      f.status('listening', { caption: 'and from this year', partial: true, level: 0.4 });
      f.answer('Twelve.');
      expect(f.transcripts.map((t) => t.source)).toEqual(['wake', 'wake']);
      expect(f.events).toEqual(['hold', 'release:resume']);
    });
    it('one dot for both: neither one\'s "off" hides the other\'s "on"', async () => {
      /** The dot as seen (the shared one) is on exactly when the ask's or the wake word's own is. */
      const same = (f: ReturnType<typeof fixture>, step: string) => {
        const wanted = (f.dots.at(-1) ?? false) || (f.wakeDots.at(-1) ?? false);
        expect(f.shown.at(-1) ?? false, step).toBe(wanted);
      };
      // "Hey Nodie" while she speaks: the wake word's microphone hands over to a new ask's.
      const f = fixture({ pong: { busy: false, caps: BARGE } });
      const l = await wokenSpeaking(f);
      same(f, 'speaking after her name');
      expect(f.shown.at(-1)).toBe(true);
      cut(f, 'wake', l);
      same(f, 'cut');
      await f.advance(0);
      same(f, 'the new ask listens');
      expect(f.recording()).toBe(1);
      expect(f.shown.at(-1)).toBe(true);
      f.status('thinking');
      f.status('speaking', { caption: QUESTION, level: 0.5 });
      same(f, 'the new ask speaks');
      cut(f, 'stop', f.link());
      same(f, 'stop');
      await f.advance(FOLLOW_UP_GAP_MS + 1000);
      same(f, 'armed again');
      // Record while the wake word is armed: its dot goes, the ask's comes.
      const g = fixture({ pong: { busy: false, caps: BARGE } });
      g.wake.update();
      await g.advance(0);
      g.status('armed');
      same(g, 'armed');
      const first = g.link();
      const pressed = g.voice.record();
      same(g, 'Record pressed');
      g.say({ type: 'result', woke: false }, first); // her goodbye to the wake request
      await pressed;
      await g.advance(0);
      same(g, 'Record listens');
      g.status('thinking');
      g.status('speaking', { caption: QUESTION, level: 0.5 });
      same(g, 'Record speaks');
      expect(g.shown.at(-1)).toBe(true); // the ask's own microphone, barging
      g.say({ type: 'result', transcript: 'how many films', reply: 'There are 412 films.', spoken: true }, g.link());
      same(g, 'result');
    });
    it('is bounded: a speaking that never ends closes the microphone and the dot', async () => {
      const f = fixture({ pong: { busy: false, caps: BARGE } });
      await wokenSpeaking(f);
      for (let t = 0; t < VOICE_SPEAK_MS && f.voice.active; t += 1000) {
        f.status('speaking', { caption: QUESTION, level: 0.5 });
        await f.advance(1000);
      }
      expect(f.lines('Voice: failed')).toEqual(['Voice: failed (timeout) while speaking']);
      expect(f.recording()).toBe(0);
      expect(f.wakeDots).toEqual([true, false]);
    });
    it('a microphone that dies while she speaks: the dot goes, and her answer still comes', async () => {
      const f = fixture({ pong: { busy: false, caps: BARGE } });
      const l = await wokenSpeaking(f);
      f.mics[0]!.stopped();
      expect(f.lines('Voice: microphone stopped')).toEqual(['Voice: microphone stopped while speaking']);
      expect(f.wakeDots).toEqual([true, false]);
      f.say({ type: 'result', transcript: 'x', reply: 'It is a media server.', spoken: true }, l);
      expect(f.view()).toEqual({ phase: 'reply', caption: 'It is a media server.' });
    });
    it('refused (invalid) on the wake request: logged once, arming again at once without it, and Record asks no longer send it either', async () => {
      const f = fixture({ pong: { busy: false, caps: BARGE } });
      f.wake.update();
      await f.advance(0);
      const first = f.link();
      expect(json(first)).toEqual([{ ...WAKE, barge: true }]);
      f.say({ type: 'error', code: 'invalid' }, first);
      expect(f.recording()).toBe(0); // the microphone never opened: no armed
      expect(f.lines('Voice: Nod.ie refused')).toEqual(['Voice: Nod.ie refused barge; not sending it again']);
      expect(f.lines('Wake: not armed')).toEqual(['Wake: not armed (Nod.ie refused barge) · arming → idle']);
      await f.advance(0);
      expect(f.link()).not.toBe(first);
      expect(json(f.link())).toEqual([WAKE]);
      f.status('armed');
      f.status('wake');
      f.status('endpoint');
      expect(f.recording()).toBe(0); // an ordinary ask again
      f.answer('Done.');
      f.wake.release('Record');
      await f.advance(1000);
      await f.press();
      expect(f.header(f.link())).toEqual(ASK);
      expect(f.lines('Voice: Nod.ie refused')).toHaveLength(1);
    });
    it('an invalid once armed is an ordinary failure: no refusal, the usual backoff, and barge-in still asked for', async () => {
      const f = fixture({ pong: { busy: false, caps: BARGE } });
      f.wake.update();
      await f.advance(0);
      const first = f.link();
      f.status('armed');
      expect(f.wake.phase).toBe('armed');
      f.say({ type: 'error', code: 'invalid' }, first);
      expect(f.recording()).toBe(0);
      expect(f.lines('Voice: Nod.ie refused')).toEqual([]);
      expect(f.voice.bargeAllowed).toBe(true);
      expect(f.lines('Wake: not armed')).toEqual([`Wake: not armed (invalid), trying again in ${WAKE_RETRY_MS / 1000} s · armed → idle`]);
      await f.advance(WAKE_RETRY_MS - 1);
      expect(f.link()).toBe(first); // not at once: the usual wait
      await f.advance(1);
      expect(f.link()).not.toBe(first);
      expect(json(f.link())).toEqual([{ ...WAKE, barge: true }]);
    });
    it('the barge-in pair is one: a caller cannot wire half of it', () => {
      type Pair = NonNullable<ConstructorParameters<typeof VoiceWake>[0]['barge']>;
      // @ts-expect-error allowed() without refuse()
      const half: Pair = { allowed: () => true };
      const whole: Pair = { allowed: () => true, refuse: () => undefined };
      expect([half, whole]).toHaveLength(2);
    });
    it('refused on a Record ask: the wake request no longer asks for it', async () => {
      const f = fixture({ pong: { busy: false, caps: BARGE } });
      await f.press();
      f.say({ type: 'error', code: 'invalid' }, f.links[0]);
      await f.advance(0);
      f.say({ type: 'result', transcript: 'x', reply: 'Done.', spoken: true }, f.links[1]);
      await f.advance(VOICE_REPLY_MS + 1000);
      f.wake.update();
      await f.advance(0);
      expect(json(f.link())).toEqual([WAKE]);
    });
    it('an invalid on her name\'s ask is an ordinary failure, not a refusal: the wake request was already accepted', async () => {
      const f = fixture({ pong: { busy: false, caps: BARGE } });
      await woken(f);
      f.say({ type: 'error', code: 'invalid' });
      expect(f.view()).toEqual({ phase: 'error', caption: 'Didn’t catch that' });
      expect(f.lines('Voice: Nod.ie refused')).toEqual([]);
      expect(f.voice.bargeAllowed).toBe(true);
    });
  });
  it(`the microphone is bounded: ${VOICE_ASK_MS / 1000} s of listening and thinking, then ${VOICE_SPEAK_MS / 1000} s of speaking at most`, async () => {
    const think = fixture({ pong: { busy: false, caps: BARGE } });
    await think.press();
    think.status('thinking');
    for (let t = 0; t < VOICE_ASK_MS && think.voice.active; t += 1000) {
      think.status('thinking'); // chatty, but never answering
      await think.advance(1000);
    }
    expect(think.lines('Voice: failed')).toEqual(['Voice: failed (timeout) while thinking']);
    expect(think.recording()).toBe(0);
    expect(think.dots).toEqual([true, false]);
    const speak = fixture({ pong: { busy: false, caps: BARGE } });
    await speaking(speak);
    for (let t = 0; t < VOICE_SPEAK_MS && speak.voice.active; t += 1000) {
      speak.status('speaking', { caption: QUESTION, level: 0.5 });
      await speak.advance(1000);
    }
    expect(speak.lines('Voice: failed')).toEqual(['Voice: failed (timeout) while speaking']);
    expect(speak.recording()).toBe(0);
    expect(speak.dots).toEqual([true, false]);
  });
  it('a microphone that dies while she speaks: the dot goes, and her answer still comes', async () => {
    const f = fixture({ pong: { busy: false, caps: BARGE } });
    await speaking(f);
    f.mics[0]!.stopped();
    expect(f.lines('Voice: microphone stopped')).toEqual(['Voice: microphone stopped while speaking']);
    expect(f.dots).toEqual([true, false]);
    expect(f.voice.phase).toBe('speaking');
    f.say({ type: 'result', transcript: 'how many films', reply: 'There are 412 films.', spoken: true }, f.links[0]);
    expect(f.view()).toEqual({ phase: 'reply', caption: 'There are 412 films.' });
    expect(f.lines('Voice: failed')).toEqual([]);
  });
});

describe('a follow-up nobody answers', () => {
  it(`ends quietly after ${FOLLOW_UP_WAIT_MS / 1000} s with no speech, lets go of what was paused, and the wake word arms again`, async () => {
    const f = fixture();
    await asked(f);
    await f.hum(FOLLOW_UP_WAIT_MS - 500);
    expect(f.voice.phase).toBe('listening');
    await f.hum(500);
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (no speech)']);
    expect(f.links[1]!.closed).toBe(true);
    expect(f.views.at(-2)).toEqual({ phase: 'listening', caption: '', live: true, followUp: 'answer' });
    expect(f.view()).toBeNull(); // no "Didn't catch that"
    expect(f.events).toEqual(['hold', 'release:resume']);
    expect(f.state.idles).toBe(1);
    expect(f.wake.phase).toBe('arming');
    expect(f.header()).toEqual({ v: 1, type: 'wake' });
    expect(f.recording()).toBe(0); // only once she says armed
  });
  it('her own no-speech ends it just as quietly', async () => {
    const f = fixture();
    await asked(f);
    f.say({ type: 'error', code: 'no-speech', message: 'Nothing heard' });
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (no speech)']);
    expect(f.view()).toBeNull();
    await f.advance(0);
    expect(f.wake.phase).toBe('arming');
  });
  it('a real failure while listening still says so', async () => {
    const f = fixture();
    await asked(f);
    f.say({ type: 'error', code: 'unavailable' });
    expect(f.view()).toEqual({ phase: 'error', caption: 'Nod.ie can’t listen right now' });
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (error: unavailable)']);
    expect(f.lines('Voice: follow-up ended')).toHaveLength(1);
    await f.advance(VOICE_ERROR_MS);
    expect(f.view()).toBeNull();
  });
  it('when she is gone or still busy, there is no follow-up and nothing is said', async () => {
    const f = fixture();
    await f.press();
    f.answer(QUESTION);
    f.state.pong = { busy: true, caps: CAPS };
    for (let i = 0; i < 5; i++) await f.advance(FOLLOW_UP_GAP_MS); // she is asked again a few times first
    expect(f.links).toHaveLength(1); // no second ask (and the wake word, finding her busy, waits)
    expect(f.voice.active).toBe(false);
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (error: busy)']);
    expect(f.lines('Voice: failed')).toEqual([]);
    expect(f.events).toEqual(['hold', 'release:resume']);
  });
});

describe('a follow-up that goes wrong', () => {
  it('her own window in a conversation (in-conversation): it stops quietly, and her talk key is not pressed', async () => {
    const f = fixture();
    await asked(f);
    f.say({ type: 'error', code: 'in-conversation' });
    expect(f.events).toEqual(['hold', 'release:resume']); // no fallback
    expect(f.view()).toBeNull();
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (error: in-conversation)']);
    await f.advance(0);
    expect(f.wake.phase).toBe('arming');
  });
  it('a microphone that will not open says so, and logs it as such', async () => {
    const f = fixture();
    await f.press();
    f.answer(QUESTION);
    f.state.micThrows = true;
    await f.advance(FOLLOW_UP_GAP_MS);
    expect(f.view()).toEqual({ phase: 'error', caption: 'Microphone unavailable' });
    expect(f.links[1]!.closed).toBe(true);
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (mic failed)']);
    expect(f.events).toEqual(['hold', 'release:resume']);
  });
});

describe('follow-ups in a row', () => {
  it(`chain up to ${FOLLOW_UP_MAX}, then her next question is only shown, and the wake word arms again`, async () => {
    const f = fixture();
    await asked(f);
    for (let turn = 1; turn <= FOLLOW_UP_MAX; turn++) {
      expect(f.voice.phase, `follow-up ${turn}`).toBe('listening');
      f.status('listening', { caption: 'yes', partial: true });
      f.status('endpoint');
      f.answer(`Question number ${turn}?`);
      await f.advance(FOLLOW_UP_GAP_MS);
    }
    expect(f.lines('Voice: follow-up listening')).toHaveLength(FOLLOW_UP_MAX);
    expect(f.lines('Voice: follow-up ended (heard)')).toHaveLength(FOLLOW_UP_MAX);
    expect(f.asks()).toBe(1 + FOLLOW_UP_MAX);
    expect(f.voice.active).toBe(false);
    expect(f.view()).toEqual({ phase: 'reply', caption: `Question number ${FOLLOW_UP_MAX}?` });
    expect(f.events).toEqual(['hold', 'release:resume']);
    expect(f.state.idles).toBe(1);
    await f.advance(0);
    expect(f.wake.phase).toBe('arming'); // her answer is still up, but the conversation is over
    await f.advance(VOICE_REPLY_MS);
    expect(f.view()).toBeNull();
  });
  it('a new Record press starts a new conversation, with follow-ups again', async () => {
    const f = fixture();
    await asked(f);
    for (let turn = 1; turn <= FOLLOW_UP_MAX; turn++) {
      f.status('endpoint');
      f.answer('Again?');
      await f.advance(FOLLOW_UP_GAP_MS);
    }
    expect(f.voice.active).toBe(false);
    f.wake.release('Record');
    await f.advance(1000);
    await asked(f);
    expect(f.voice.phase).toBe('listening');
    expect(f.view()).toMatchObject({ followUp: 'answer' });
  });
});

describe('Back, Home and a lock cancel a follow-up at once', () => {
  it('while it is listening: the microphone and the connection close, and the wake word arms again', async () => {
    const f = fixture();
    await asked(f);
    expect(f.voice.cancel('Back')).toBe(true); // Back is used up
    expect(f.recording()).toBe(0);
    expect(f.links[1]!.closed).toBe(true);
    expect(f.view()).toBeNull();
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (cancelled)']);
    expect(f.events).toEqual(['hold', 'release:resume']);
    await f.advance(0);
    expect(f.wake.phase).toBe('arming');
    await f.advance(FOLLOW_UP_WAIT_MS);
    expect(f.lines('Voice: follow-up ended')).toHaveLength(1);
    expect(f.asks()).toBe(2);
  });
  it('in the moment before it listens: it never opens the microphone', async () => {
    const f = fixture();
    await f.press();
    f.answer(QUESTION);
    expect(f.voice.cancel('Home', { resume: false })).toBe(true);
    await f.advance(FOLLOW_UP_GAP_MS + FOLLOW_UP_WAIT_MS);
    expect(f.mics).toHaveLength(1); // Record's only
    expect(f.links.map((l) => f.header(l)?.type)).toEqual(['ask', 'wake']);
    expect(f.events).toEqual(['hold', 'release:stay']);
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (cancelled)']);
  });
  it('an app opened while it listens ("home" mode, from the remote or the control socket) stops it at once', async () => {
    const f = fixture();
    await asked(f);
    f.state.screen = 'app';
    f.voice.frontChanged();
    expect(f.recording()).toBe(0);
    expect(f.links[1]!.closed).toBe(true);
    expect(f.voice.active).toBe(false);
    expect(f.lines('Voice: cancelled')).toEqual(['Voice: cancelled (an app is in front) while listening']);
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (cancelled)']);
  });
  it('an app opened while it waits to listen stops it before the microphone opens; "always" mode carries on', async () => {
    const f = fixture();
    await f.press();
    f.answer(QUESTION);
    f.state.screen = 'app';
    f.voice.frontChanged();
    await f.advance(FOLLOW_UP_GAP_MS);
    expect(f.mics).toHaveLength(1);
    expect(f.asks()).toBe(1);
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (cancelled)']);
    const always = fixture({ mode: 'always' });
    await asked(always);
    always.state.screen = 'app';
    always.voice.frontChanged();
    expect(always.voice.phase).toBe('listening');
  });
  it('once her answer has been heard, an app she opens for it does not stop her', async () => {
    const f = fixture();
    await asked(f);
    f.status('listening', { caption: 'yes', partial: true });
    f.status('endpoint');
    f.state.screen = 'app';
    f.voice.frontChanged();
    expect(f.voice.phase).toBe('thinking');
  });
  it('an app coming to the front in that moment ("home" mode) ends it too', async () => {
    const f = fixture();
    await f.press();
    f.answer(QUESTION);
    f.state.screen = 'app';
    await f.advance(FOLLOW_UP_GAP_MS);
    expect(f.links).toHaveLength(1);
    expect(f.voice.active).toBe(false);
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (cancelled)']);
  });
  it('after she asked before acting ("Search YouTube for bluey?"), what was paused stays paused when nobody answers', async () => {
    const f = fixture();
    await asked(f, 'Search YouTube for bluey?', { action: { kind: 'sofa', action: 'search', status: 'confirm' } });
    expect(f.voice.phase).toBe('listening');
    await f.hum(FOLLOW_UP_WAIT_MS);
    expect(f.events).toEqual(['hold', 'release:stay']);
  });
});

describe('no follow-up', () => {
  const none = (f: ReturnType<typeof fixture>) => {
    expect(f.lines('Voice: follow-up')).toEqual([]);
    expect(f.asks()).toBe(1);
  };
  it('after an answer that is not a question', async () => {
    const f = fixture();
    await asked(f, 'There are 412 films in Jellyfin.');
    none(f);
    expect(f.view()).toEqual({ phase: 'reply', caption: 'There are 412 films in Jellyfin.' });
  });
  it('after an error, a quiet answer ("Paused.") or one she could not say aloud', async () => {
    const error = fixture();
    await error.press();
    error.say({ type: 'error', code: 'failed' });
    await error.advance(FOLLOW_UP_GAP_MS);
    none(error);
    const quiet = fixture();
    await asked(quiet, 'Paused?', { spoken: false, quiet: true, action: { kind: 'sofa', action: 'media', status: 'done' } });
    none(quiet);
    const muted = fixture();
    await asked(muted, QUESTION, { spoken: false });
    none(muted);
  });
  it('when the screen changed during the turn', async () => {
    const f = fixture();
    await f.press();
    f.voice.screenChanged();
    f.answer(QUESTION);
    await f.advance(FOLLOW_UP_GAP_MS);
    none(f);
  });
  it('with wake_word "off", unless it began with Record', async () => {
    const push = fixture({ mode: 'off' });
    await asked(push);
    expect(push.voice.phase).toBe('listening');
    // Her name heard while "always", then switched off before her answer.
    const wake = fixture({ mode: 'always' });
    wake.wake.update();
    await wake.advance(0);
    wake.status('armed');
    wake.status('wake');
    wake.state.mode = 'off';
    wake.answer(QUESTION);
    await wake.advance(FOLLOW_UP_GAP_MS);
    expect(wake.lines('Voice: follow-up')).toEqual([]);
  });
  it('with wake_word "home" and an app in front, even after Record', async () => {
    const f = fixture({ mode: 'home', screen: 'app' });
    await asked(f);
    none(f);
    const always = fixture({ mode: 'always', screen: 'app' });
    await asked(always);
    expect(always.voice.phase).toBe('listening');
  });
});

describe('after "Hey Nodie"', () => {
  it('her question is answered without her name, and the wake word arms again only when it is all over', async () => {
    const f = fixture();
    f.wake.update();
    await f.advance(0);
    f.status('armed');
    expect(f.recording()).toBe(1);
    f.status('wake');
    expect(f.wake.phase).toBe('handed');
    f.status('listening', { caption: 'Hey Nodie, how many films are in Jellyfin', partial: true });
    f.status('endpoint');
    expect(f.recording()).toBe(0);
    f.answer(QUESTION, { source: 'wake' });
    await f.advance(FOLLOW_UP_GAP_MS);
    expect(f.wake.phase).toBe('handed'); // not arming while the follow-up has the microphone
    expect(f.header()).toEqual({ v: 1, type: 'ask', source: 'push', format: 's16le', rate: 16000, channels: 1 });
    expect(f.recording()).toBe(1);
    f.wake.update(); // the timer's look meanwhile changes nothing
    await f.advance(0);
    expect(f.wake.phase).toBe('handed');
    f.status('listening', { caption: 'yes', partial: true });
    f.status('endpoint');
    f.answer('Three new films this week.');
    expect(f.transcripts.map((entry) => entry.source)).toEqual(['wake', 'follow-up']);
    expect(f.state.idles).toBe(1);
    await f.advance(0);
    expect(f.wake.phase).toBe('arming');
    expect(f.header()).toEqual({ v: 1, type: 'wake' });
  });
});

describe('"Hey Nodie" and then a pause', () => {
  it('her quiet "Yes?" listens for what comes next (reason prompt), and the wake word arms again after', async () => {
    const f = fixture();
    f.wake.update();
    await f.advance(0);
    f.status('armed');
    f.status('wake');
    f.status('idle');
    f.say({ type: 'result', transcript: '', reply: 'Yes?', spoken: false, quiet: true, prompt: true, source: 'wake' });
    expect(f.lines('Voice: follow-up listening')).toEqual(['Voice: follow-up listening (reason: prompt)']);
    expect(f.view()).toEqual({ phase: 'reply', caption: 'Yes?' }); // no "not spoken" hint
    await f.advance(FOLLOW_UP_GAP_MS);
    expect(f.header()).toEqual({ v: 1, type: 'ask', source: 'push', format: 's16le', rate: 16000, channels: 1 });
    expect(f.view()).toEqual({ phase: 'listening', caption: '', live: true, followUp: 'prompt' }); // "Listening…", not "for your answer"
    expect(f.wake.phase).toBe('handed');
    f.status('listening', { caption: 'how many films are in jellyfin', partial: true });
    f.status('endpoint');
    f.answer('There are 412 films.');
    expect(f.lines('Voice: follow-up ended')).toEqual(['Voice: follow-up ended (heard)']);
    expect(f.transcripts.map((entry) => entry.source)).toEqual(['wake', 'follow-up']);
    await f.advance(0);
    expect(f.wake.phase).toBe('arming');
  });
  it('not when the screen changed meanwhile', async () => {
    const f = fixture();
    f.wake.update();
    await f.advance(0);
    f.status('armed');
    f.status('wake');
    f.voice.screenChanged();
    f.say({ type: 'result', transcript: '', reply: 'Yes?', spoken: false, quiet: true, prompt: true, source: 'wake' });
    await f.advance(FOLLOW_UP_GAP_MS);
    expect(f.lines('Voice: follow-up')).toEqual([]);
    expect(f.asks()).toBe(0); // her name's connection was a wake request, not an ask
  });
});

describe('a long conversation after "Hey Nodie"', () => {
  it('each follow-up starts the wake word\'s bound on the ask again, so it is never taken for one that never ended', async () => {
    const f = fixture();
    f.wake.update();
    await f.advance(0);
    f.status('armed');
    f.status('wake');
    // Each turn: her words heard, then a long answer (speaking has only its own long backstop).
    const turn = async (reply: string) => {
      f.status('listening', { caption: 'tell me more', partial: true });
      f.status('endpoint');
      f.status('speaking', { caption: reply, level: 0.5 });
      for (let t = 0; t < 110_000; t += 10_000) { f.status('speaking', { caption: reply, level: 0.5 }); await f.advance(10_000); }
      f.say({ type: 'result', transcript: 'tell me more', reply, spoken: true });
      await f.advance(FOLLOW_UP_GAP_MS);
    };
    await turn('A long story. Want more?');
    await turn('Another long one. More?');
    expect(110_000 * 2).toBeGreaterThan(WAKE_HANDED_MAX_MS); // longer than the bound, taken from the start
    expect(f.log.some((line) => line.includes('never ended'))).toBe(false);
    expect(f.wake.phase).toBe('handed');
    expect(f.voice.phase).toBe('listening');
  });
});

describe('what is logged', () => {
  it('one line when it listens and one when it ends; never the words', async () => {
    const f = fixture();
    await f.press();
    f.answer('SECRET question?');
    await f.advance(FOLLOW_UP_GAP_MS);
    f.status('listening', { caption: 'SECRET answer', partial: true });
    f.status('thinking', { caption: 'SECRET answer' });
    f.answer('SECRET reply.');
    const all = f.log.join('\n');
    expect(all).not.toMatch(/SECRET/);
    expect(f.lines('Voice: follow-up')).toEqual(['Voice: follow-up listening (reason: question)', 'Voice: follow-up ended (heard)']);
  });
});
