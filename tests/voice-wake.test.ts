import { describe, expect, it } from 'vitest';
import type { VoiceBarView } from '../src/shared/types';
import { FrameDecoder, type VoiceFrame, type VoiceMessage } from '../src/main/voice-frames';
import { VoiceAsk, type VoiceLinkHandlers, type VoicePong } from '../src/main/voice-ask';
import { LEVEL_SEND_HZ } from '../src/main/mic-level';
import { tone } from './pcm-tone';
import {
  micDotBounds, VoiceWake, WAKE_BUSY_MS, WAKE_DISARM_MS, WAKE_ARM_TIMEOUT_MS, WAKE_NOT_NOW_MS, WAKE_RETRY_MAX_MS, WAKE_RETRY_MS,
  WAKE_UNAVAILABLE_MS, WAKE_WATCHDOG_MS, WAKE_START_MAX_MS, WAKE_HANDED_MAX_MS, WAKE_PROBE_MS, type WakeMode, type WakeScreen,
} from '../src/main/voice-wake';

/** A line of the log that starts with `text` (state changes are folded in after it: "· armed → idle"). */
const logged = (log: string[], text: string) => log.some((line) => line === text || line.startsWith(`${text} · `));

/** Let the awaits inside the machines run. */
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

interface FakeLink { handlers: VoiceLinkHandlers; frames: VoiceFrame[]; closed: boolean }
interface FakeMic { audio: (pcm: Buffer) => void; stopped: () => void; open: boolean }

const CAPS = ['ask', 'transcribe', 'presence', 'endpoint', 'partials', 'wake', 'screen', 'media'];

/**
 * The wake word and the voice bar together, as index.ts wires them, over a fake socket, fake
 * microphones (each stands for one pw-record), a fake clock, screen and lock.
 */
function fixture(over: { mode?: WakeMode; screen?: WakeScreen; locked?: boolean | 'fails'; pong?: VoicePong | null; connects?: boolean; micThrows?: boolean; stuckAsk?: boolean } = {}) {
  let now = 0;
  const timers: { fn: () => void; at: number }[] = [];
  const links: FakeLink[] = [];
  const mics: FakeMic[] = [];
  const dots: boolean[] = [];
  const levels: number[] = [];
  const views: (VoiceBarView | null)[] = [];
  const events: string[] = [];
  const log: string[] = [];
  const state = {
    mode: over.mode ?? 'home' as WakeMode, screen: over.screen ?? 'home' as WakeScreen, locked: over.locked ?? false as boolean | 'fails',
    enabled: true, pong: over.pong === undefined ? { busy: false, caps: CAPS } : over.pong, connects: over.connects ?? true, micThrows: over.micThrows ?? false,
    pings: 0, settled: 0, lockOnPing: false,
    /** settled() never resolves (a screen report that hangs). */
    hangSettled: false,
    /** The recorder's stop() throws. */
    stopThrows: false,
  };
  const setTimer = (fn: () => void, ms: number) => { const timer = { fn, at: now + ms }; timers.push(timer); return timer; };
  const clearTimer = (timer: unknown) => { const at = timers.indexOf(timer as typeof timers[number]); if (at >= 0) timers.splice(at, 1); };
  const locked = async () => { if (state.locked === 'fails') throw new Error('no logind'); return state.locked; };
  const ping = async () => { state.pings++; if (state.lockOnPing) state.locked = true; return state.pong; };
  const connect = async (handlers: VoiceLinkHandlers) => {
    if (!state.connects) return null;
    const decoder = new FrameDecoder();
    const link: FakeLink = { handlers, frames: [], closed: false };
    links.push(link);
    return { send: (frame: Buffer) => { if (!link.closed) link.frames.push(...decoder.push(frame)); }, close: () => { link.closed = true; } };
  };
  const mic = (audio: (pcm: Buffer) => void, stopped: () => void) => {
    if (state.micThrows) throw new Error('no pw-record');
    const one: FakeMic = { audio, stopped, open: true };
    mics.push(one);
    return { stop: () => { if (state.stopThrows) throw new Error('kill failed'); one.open = false; } };
  };
  /** An ask that took her name's connection and never ends (stands in for a voice bar that is stuck). */
  let stuck: { mic: { stop(): void } } | null = null;
  const voice: VoiceAsk = new VoiceAsk({
    enabled: () => state.enabled, locked, ping, connect, mic,
    hold: async () => { events.push('hold'); },
    release: async (resume) => { events.push(`release:${resume ? 'resume' : 'stay'}`); },
    fallback: () => { events.push('fallback'); },
    show: (view) => { views.push(view); },
    level: () => undefined,
    log: (line) => { log.push(line); },
    clear: () => wake.release('Record'),
    idle: () => wake.update(),
    setTimer, clearTimer, delay: async () => undefined,
  });
  const wake: VoiceWake = new VoiceWake({
    mode: () => state.mode, screen: () => state.screen, enabled: () => state.enabled, busy: () => (over.stuckAsk && stuck !== null) || voice.active,
    locked, ping, connect, mic,
    settled: () => { state.settled++; return state.hangSettled ? new Promise<void>(() => undefined) : Promise.resolve(); },
    adopt: (session) => {
      if (!over.stuckAsk) return voice.adopt(session);
      stuck = { mic: session.mic };
      return { message: () => undefined, closed: () => undefined, micStopped: () => undefined };
    },
    indicator: (on) => { dots.push(on); },
    level: (value) => { levels.push(value); },
    log: (line) => { log.push(line); },
    now: () => now,
    setTimer, clearTimer,
  });
  /** Time passes: every timer due by then fires, in order, and what it started runs. */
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
  };
  const link = () => links.at(-1)!;
  const say = (message: VoiceMessage, to = link()) => { to.handlers.message(message); };
  const status = (name: string, more: Record<string, unknown> = {}) => say({ type: 'status', state: name, ...more });
  const sent = (l = link()) => l.frames.map((frame) => frame.kind === 'json' ? frame.message.type : `audio:${frame.pcm.length}`);
  const update = async () => { wake.update(); await settle(); };
  const tick = async () => { await wake.tick(); await settle(); };
  /** Arm, and have her say so. */
  const arm = async () => { await update(); status('armed'); };
  /** pw-record processes still running. */
  const recording = () => mics.filter((one) => one.open).length;
  /** The stuck ask is over at last. */
  const unstick = () => { stuck = null; };
  return { wake, voice, state, links, link, mics, dots, levels, views, events, log, advance, say, status, sent, update, tick, arm, recording, unstick, view: () => views.at(-1) };
}

describe('arming', () => {
  it('without the barge-in pair wired, never asks for barge-in, even from a Nod.ie that offers it', async () => {
    const f = fixture({ pong: { busy: false, caps: [...CAPS, 'barge'] } });
    await f.update();
    expect(f.link().frames).toEqual([{ kind: 'json', message: { v: 1, type: 'wake' } }]);
  });
  it('asks her, and opens the microphone when she says armed', async () => {
    const f = fixture();
    await f.update();
    expect(f.wake.phase).toBe('arming');
    expect(f.link().frames).toEqual([{ kind: 'json', message: { v: 1, type: 'wake' } }]);
    expect(f.recording()).toBe(0);
    expect(f.dots).toEqual([]);
    f.status('armed');
    expect(f.wake.phase).toBe('armed');
    expect(f.recording()).toBe(1);
    expect(f.dots).toEqual([true]);
    f.mics[0]!.audio(Buffer.alloc(640));
    f.mics[0]!.audio(Buffer.alloc(641));
    f.mics[0]!.audio(Buffer.alloc(1));
    expect(f.sent()).toEqual(['wake', 'audio:640', 'audio:640', 'audio:2']);
    expect(f.views).toEqual([]); // no bar, nothing paused: only the dot
    expect(f.events).toEqual([]);
  });
  it('tells her what is in front before it connects', async () => {
    const f = fixture();
    await f.update();
    expect(f.state.settled).toBe(1);
  });
  it('never opens the microphone (or the dot) before her armed', async () => {
    const f = fixture();
    await f.update();
    await f.advance(WAKE_ARM_TIMEOUT_MS - 1);
    expect(f.mics).toHaveLength(0);
    expect(f.dots.filter(Boolean)).toHaveLength(0);
    expect(f.sent()).toEqual(['wake']);
    f.status('armed');
    expect(f.recording()).toBe(1);
    expect(f.wake.phase).toBe('armed');
    await f.advance(WAKE_ARM_TIMEOUT_MS * 2);
    expect(f.wake.phase).toBe('armed'); // the arm timeout is gone once armed
  });
  it('no armed within the timeout (her own switch off): not now, the connection closed, nothing recorded', async () => {
    const f = fixture();
    await f.update();
    await f.advance(WAKE_ARM_TIMEOUT_MS);
    expect(f.mics).toHaveLength(0);
    expect(f.dots.filter(Boolean)).toHaveLength(0);
    expect(f.link().closed).toBe(true);
    expect(f.wake.phase).toBe('idle');
    await f.advance(WAKE_NOT_NOW_MS - WAKE_ARM_TIMEOUT_MS - 1);
    expect(f.links).toHaveLength(1);
  });
  it('stays armed on her heartbeat, and gives up after 12 s without one', async () => {
    const f = fixture();
    await f.arm();
    for (let i = 0; i < 6; i++) { await f.advance(5000); f.status('armed'); }
    expect(f.wake.phase).toBe('armed');
    expect(f.links).toHaveLength(1);
    await f.advance(WAKE_WATCHDOG_MS - 1);
    expect(f.wake.phase).toBe('armed');
    await f.advance(1);
    expect(f.wake.phase).toBe('idle');
    expect(f.link().closed).toBe(true);
    expect(f.recording()).toBe(0);
    expect(f.dots).toEqual([true, false]);
    // …and tries again after the first wait.
    await f.advance(WAKE_RETRY_MS);
    expect(f.links).toHaveLength(2);
  });
  it('does not arm when switched off, with an app in front in home mode, or with the voice bar unusable', async () => {
    for (const over of [{ mode: 'off' as const }, { mode: 'home' as const, screen: 'app' as const }]) {
      const f = fixture(over);
      await f.update();
      expect(f.links, JSON.stringify(over)).toEqual([]);
      expect(f.state.pings).toBe(0);
      expect(f.mics).toEqual([]);
    }
    const off = fixture();
    off.state.enabled = false;
    await off.update();
    expect(off.links).toEqual([]);
  });
  it('arms over an app in always mode', async () => {
    const f = fixture({ mode: 'always', screen: 'app' });
    await f.arm();
    expect(f.wake.phase).toBe('armed');
    expect(f.recording()).toBe(1);
  });
  it('never arms without wake in her ping, and asks again only a minute later', async () => {
    const f = fixture({ pong: { busy: false, caps: ['ask', 'partials'] } });
    await f.update();
    expect(f.links).toEqual([]);
    expect(f.mics).toEqual([]);
    await f.update();
    await f.advance(WAKE_UNAVAILABLE_MS - 1);
    expect(f.state.pings).toBe(1);
    f.state.pong = { busy: false, caps: CAPS };
    await f.advance(1);
    expect(f.state.pings).toBe(2);
    expect(f.wake.phase).toBe('arming');
  });
  it('a lock while it was asking her (ping, connect): asked again before wake is sent, so the microphone never opens', async () => {
    const f = fixture();
    f.state.lockOnPing = true;
    await f.update();
    expect(f.state.pings).toBe(1);
    expect(f.wake.phase).toBe('idle');
    expect(f.links).toHaveLength(1);
    expect(f.links[0]?.closed).toBe(true);
    expect(f.links[0]?.frames).toEqual([]);
    await f.advance(WAKE_ARM_TIMEOUT_MS * 3);
    expect(f.mics).toHaveLength(0);
    expect(f.dots.filter(Boolean)).toHaveLength(0);
  });
  it('never arms behind a lock, or a lock that cannot be read; the timer asks again', async () => {
    for (const locked of [true, 'fails'] as const) {
      const f = fixture({ locked });
      await f.update();
      expect(f.wake.phase).toBe('idle');
      expect(f.state.pings).toBe(0);
      expect(f.links).toEqual([]);
      expect(f.mics).toEqual([]);
      f.state.locked = false;
      await f.tick();
      expect(f.wake.phase).toBe('arming');
    }
  });
});

describe('her name', () => {
  it('turns the connection into an ask: the bar, a hold, and the same microphone still streaming', async () => {
    const f = fixture();
    await f.arm();
    f.status('wake');
    expect(f.wake.phase).toBe('handed');
    expect(f.voice.phase).toBe('listening');
    expect(f.events).toEqual(['hold']);
    expect(f.view()).toEqual({ phase: 'listening', caption: '', live: true });
    expect(f.links).toHaveLength(1);
    expect(f.mics).toHaveLength(1);
    f.mics[0]!.audio(Buffer.alloc(320));
    expect(f.sent()).toEqual(['wake', 'audio:320']);
    f.status('listening', { level: 0.4, caption: 'what is the', partial: true });
    expect(f.view()).toEqual({ phase: 'listening', caption: 'what is the', live: true });
    // She hears the end: the microphone closes, and the dot with it.
    f.status('endpoint');
    expect(f.recording()).toBe(0);
    expect(f.dots).toEqual([true, false]);
    f.status('thinking', { caption: 'what is the weather' });
    f.status('speaking', { caption: 'Sunny.' });
    expect(f.links).toHaveLength(1);
  });
  it('after the one result arms again on a new connection, while her answer is still showing', async () => {
    const f = fixture();
    await f.arm();
    f.status('wake');
    f.status('endpoint');
    f.status('speaking', { caption: 'Sunny.' });
    f.say({ type: 'result', source: 'wake', transcript: 'x', reply: 'Sunny.', spoken: true });
    await settle();
    expect(f.events).toEqual(['hold', 'release:resume']);
    expect(f.view()).toEqual({ phase: 'reply', caption: 'Sunny.' });
    expect(f.links[0]!.closed).toBe(true);
    expect(f.links).toHaveLength(2);
    expect(f.sent()).toEqual(['wake']);
    f.status('armed');
    expect(f.wake.phase).toBe('armed');
    expect(f.recording()).toBe(1);
    expect(f.mics).toHaveLength(2);
  });
  it('heard again while her answer shows: a new ask replaces the answer', async () => {
    const f = fixture();
    await f.arm();
    f.status('wake');
    f.say({ type: 'result', transcript: 'x', reply: 'Sunny.', spoken: true });
    await settle();
    f.status('armed');
    f.status('wake');
    expect(f.voice.phase).toBe('listening');
    expect(f.view()).toEqual({ phase: 'listening', caption: '', live: true });
    // The old answer's clock (6 s) must not take the new ask's bar down.
    for (let i = 0; i < 8; i++) { await f.advance(1000); f.status('listening', { level: 0.1 }); }
    expect(f.view()).toEqual({ phase: 'listening', caption: '', live: true });
  });
  it('a quiet media result shows its word briefly, without a hint, and never plays again what was paused', async () => {
    const f = fixture({ mode: 'always', screen: 'app' });
    await f.arm();
    f.status('wake');
    f.status('endpoint');
    f.say({ type: 'result', source: 'wake', transcript: 'x', reply: 'Paused.', action: { kind: 'sofa', action: 'media', status: 'done' }, spoken: false, quiet: true });
    await settle();
    expect(f.view()).toEqual({ phase: 'reply', caption: 'Paused.' });
    expect(f.events).toEqual(['hold', 'release:stay']);
  });
  it('in home mode an ask that opens an app is not cut off, and nothing re-arms over the app', async () => {
    const f = fixture();
    await f.arm();
    f.status('wake');
    f.state.screen = 'app';
    f.wake.screenChanged();
    await settle();
    expect(f.voice.phase).toBe('listening');
    expect(f.link().closed).toBe(false);
    f.say({ type: 'result', transcript: 'x', reply: 'Opening Netflix.', action: { kind: 'sofa', action: 'open', status: 'done' }, spoken: true });
    await settle();
    expect(f.links).toHaveLength(1);
    expect(f.wake.phase).toBe('idle');
    expect(f.recording()).toBe(0);
  });
  it('an ask that fails or is cancelled still closes the microphone and arms again', async () => {
    const f = fixture();
    await f.arm();
    f.status('wake');
    f.say({ type: 'error', code: 'no-speech' });
    await settle();
    expect(f.mics[0]!.open).toBe(false);
    expect(f.links).toHaveLength(2);
    f.status('armed');
    f.status('wake');
    f.voice.cancel('Back');
    await settle();
    expect(f.mics[1]!.open).toBe(false);
    expect(f.links).toHaveLength(3);
    expect(f.recording()).toBe(0);
  });
  it('a microphone that dies during the ask fails it', async () => {
    const f = fixture();
    await f.arm();
    f.status('wake');
    f.mics[0]!.stopped();
    await settle();
    expect(f.view()).toEqual({ phase: 'error', caption: 'Microphone unavailable' });
    expect(f.dots.at(-1)).toBe(false);
  });
  it('her connection closing during the ask fails it', async () => {
    const f = fixture();
    await f.arm();
    f.status('wake');
    f.link().handlers.closed();
    await settle();
    expect(f.view()?.phase).toBe('error');
    expect(f.recording()).toBe(0);
  });
});

describe('disarming: every path stops the recorder', () => {
  const armed = async (over: Parameters<typeof fixture>[0] = {}) => {
    const f = fixture(over);
    await f.arm();
    expect(f.recording()).toBe(1);
    return f;
  };
  const gone = (f: Awaited<ReturnType<typeof armed>>) => {
    expect(f.recording()).toBe(0);
    expect(f.mics.every((one) => !one.open)).toBe(true);
    expect(f.dots.at(-1)).toBe(false);
    expect(f.wake.micOpen).toBe(false);
  };
  it('an app in front (home mode): at once, with end, then the connection closes on her answer', async () => {
    const f = await armed();
    const first = f.link();
    f.state.screen = 'app';
    f.wake.screenChanged();
    gone(f); // synchronously: before anything else happens
    expect(f.wake.phase).toBe('idle');
    expect(f.sent(first)).toEqual(['wake', 'end']);
    expect(first.closed).toBe(false);
    f.say({ type: 'result', woke: false }, first);
    expect(first.closed).toBe(true);
    await f.advance(120_000);
    expect(f.links).toHaveLength(1); // and stays disarmed
  });
  it('closes the connection after half a second if she never answers', async () => {
    const f = await armed();
    f.state.screen = 'app';
    await f.update();
    expect(f.link().closed).toBe(false);
    await f.advance(WAKE_DISARM_MS);
    expect(f.link().closed).toBe(true);
  });
  it('audio that arrives after disarming goes nowhere', async () => {
    const f = await armed();
    f.state.screen = 'app';
    await f.update();
    f.mics[0]!.audio(Buffer.alloc(640));
    expect(f.sent()).toEqual(['wake', 'end']);
  });
  it('the setting switched off', async () => {
    const f = await armed({ mode: 'always', screen: 'app' });
    f.state.mode = 'off';
    await f.update();
    gone(f);
    expect(f.sent()).toEqual(['wake', 'end']);
  });
  it('the setting changed from always to home with an app in front', async () => {
    const f = await armed({ mode: 'always', screen: 'app' });
    f.state.mode = 'home';
    await f.update();
    gone(f);
    f.state.screen = 'home';
    f.wake.screenChanged();
    await f.advance(WAKE_DISARM_MS);
    expect(f.links).toHaveLength(2); // back on Home: armed again
  });
  it('a lock, found by the timer; and never armed again while locked', async () => {
    for (const locked of [true, 'fails'] as const) {
      const f = await armed();
      f.state.locked = locked;
      await f.tick();
      gone(f);
      expect(f.sent()).toEqual(['wake', 'end']);
      await f.advance(WAKE_DISARM_MS);
      for (let i = 0; i < 5; i++) await f.tick();
      expect(f.links).toHaveLength(1);
      expect(f.mics).toHaveLength(1);
    }
  });
  it('a lock the desktop announces (lock()): the microphone closes at once, without asking; unlocked, the timer arms again', async () => {
    const f = await armed();
    f.state.locked = true;
    f.wake.lock();
    expect(f.recording()).toBe(0); // synchronously: no await, no timer
    gone(f);
    expect(logged(f.log, 'Wake: disarmed (screen locked)')).toBe(true);
    await f.advance(WAKE_DISARM_MS);
    await f.tick();
    expect(f.links).toHaveLength(1);
    f.state.locked = false;
    await f.tick();
    expect(f.links).toHaveLength(2);
  });
  it('lock() while still arming never opens the microphone; lock() while idle does nothing', async () => {
    const f = fixture();
    await f.update();
    expect(f.wake.phase).toBe('arming');
    f.state.locked = true;
    f.wake.lock();
    f.status('armed');
    await f.advance(WAKE_ARM_TIMEOUT_MS);
    expect(f.mics).toHaveLength(0);
    const idle = fixture({ mode: 'off' });
    const lines = idle.log.length;
    idle.wake.lock();
    expect(idle.log).toHaveLength(lines);
    expect(idle.links).toHaveLength(0);
  });
  it('logging off or switching account (the voice bar no longer usable)', async () => {
    const f = await armed();
    f.state.enabled = false;
    f.wake.update();
    gone(f);
  });
  it('quitting: the connection closes at once and nothing is tried again', async () => {
    const f = await armed();
    f.wake.dispose();
    gone(f);
    expect(f.link().closed).toBe(true);
    await f.update();
    await f.advance(600_000);
    expect(f.links).toHaveLength(1);
  });
  it('quitting while still arming, with the grace clock running, never opens the microphone', async () => {
    const f = fixture();
    await f.update();
    f.wake.dispose();
    await f.advance(WAKE_ARM_TIMEOUT_MS * 3);
    expect(f.mics).toEqual([]);
    expect(f.link().closed).toBe(true);
  });
  it('disarmed while still looking for her: the connection that then opens is closed unused', async () => {
    const f = fixture();
    f.wake.update();
    f.state.screen = 'app';
    f.wake.update();
    await settle();
    expect(f.mics).toEqual([]);
    expect(f.links.every((l) => l.closed)).toBe(true);
    expect(f.wake.phase).toBe('idle');
  });
  it('Record while armed: disarm first, then the usual ask on its own connection and microphone', async () => {
    const f = await armed();
    const first = f.link();
    const pressed = f.voice.record();
    expect(f.mics[0]!.open).toBe(false); // the wake recorder stops with the press
    expect(f.sent(first)).toEqual(['wake', 'end']);
    f.say({ type: 'result', woke: false }, first);
    await pressed;
    await settle();
    expect(first.closed).toBe(true);
    expect(f.links).toHaveLength(2);
    expect(f.link().frames[0]).toMatchObject({ kind: 'json', message: { type: 'ask', source: 'push' } });
    expect(f.voice.phase).toBe('listening');
    expect(f.mics).toHaveLength(2);
    expect(f.recording()).toBe(1); // only Record's
    expect(f.wake.phase).toBe('idle');
    // Her name arriving late on the old connection is nothing.
    f.say({ type: 'status', state: 'wake' }, first);
    expect(f.links).toHaveLength(2);
    // When that ask is over, armed again.
    f.say({ type: 'result', transcript: 'x', reply: '', spoken: false });
    await settle();
    expect(f.recording()).toBe(0);
    expect(f.links).toHaveLength(3);
    expect(f.sent()).toEqual(['wake']);
  });
  it('Record waits no longer than half a second for her goodbye', async () => {
    const f = await armed();
    const pressed = f.voice.record();
    await f.advance(WAKE_DISARM_MS);
    await pressed;
    await settle();
    expect(f.links[0]!.closed).toBe(true);
    expect(f.voice.phase).toBe('listening');
  });
  it('Record during a wake ask is that ask’s: end while listening', async () => {
    const f = await armed();
    f.status('wake');
    await f.voice.record();
    expect(f.sent()).toEqual(['wake', 'end']);
    expect(f.voice.phase).toBe('thinking');
    gone(f);
    expect(f.links).toHaveLength(1);
  });
  it('no ask runs beside an armed connection, and none arms beside an ask', async () => {
    const f = fixture();
    await f.voice.record();
    await settle();
    expect(f.voice.phase).toBe('listening');
    await f.update();
    await f.tick();
    expect(f.links).toHaveLength(1);
    expect(f.mics).toHaveLength(1);
  });
});

describe('failures wait before the next try', () => {
  it('wake-unavailable: a minute at least, and no microphone', async () => {
    const f = fixture();
    await f.update();
    f.say({ type: 'error', code: 'wake-unavailable' });
    expect(f.link().closed).toBe(true);
    await f.advance(WAKE_UNAVAILABLE_MS - 1);
    await f.update();
    await f.tick();
    expect(f.links).toHaveLength(1);
    expect(f.mics).toEqual([]);
    await f.advance(1);
    expect(f.links).toHaveLength(2);
  });
  it('busy (as an error, or in her ping): 5 s', async () => {
    const f = fixture();
    await f.update();
    f.say({ type: 'error', code: 'busy' });
    await f.advance(WAKE_BUSY_MS - 1);
    expect(f.links).toHaveLength(1);
    await f.advance(1);
    expect(f.links).toHaveLength(2);
    const pinged = fixture({ pong: { busy: true, caps: CAPS } });
    await pinged.update();
    expect(pinged.links).toEqual([]);
    pinged.state.pong = { busy: false, caps: CAPS };
    await pinged.advance(WAKE_BUSY_MS);
    expect(pinged.links).toHaveLength(1);
  });
  it('no socket: 2 s, doubling, up to a minute; back to 2 s once it has worked', async () => {
    const f = fixture({ pong: null });
    await f.update();
    const waits: number[] = [];
    for (let i = 0; i < 8; i++) {
      const before = f.state.pings;
      let waited = 0;
      while (f.state.pings === before) { await f.advance(1000); waited += 1000; }
      waits.push(waited);
    }
    expect(waits).toEqual([2000, 4000, 8000, 16_000, 32_000, WAKE_RETRY_MAX_MS, WAKE_RETRY_MAX_MS, WAKE_RETRY_MAX_MS]);
    expect(f.mics).toEqual([]);
    f.state.pong = { busy: false, caps: CAPS };
    await f.advance(WAKE_RETRY_MAX_MS);
    f.status('armed');
    await f.advance(5000);
    f.status('armed'); // a heartbeat with the microphone open: it works
    f.link().handlers.closed();
    await f.advance(WAKE_RETRY_MS);
    expect(f.links).toHaveLength(2);
  });
  it('a connection that cannot be made, or that closes while armed', async () => {
    const f = fixture({ connects: false });
    await f.update();
    expect(f.wake.phase).toBe('idle');
    f.state.connects = true;
    await f.advance(WAKE_RETRY_MS);
    f.status('armed');
    f.link().handlers.closed();
    expect(f.recording()).toBe(0);
    expect(f.dots).toEqual([true, false]);
    expect(f.wake.phase).toBe('idle');
    await f.advance(WAKE_RETRY_MS * 2);
    expect(f.links).toHaveLength(2);
  });
  it('a microphone that will not open, or dies: closed, logged, tried again later', async () => {
    const f = fixture({ micThrows: true });
    await f.update();
    f.status('armed');
    expect(f.wake.phase).toBe('idle');
    expect(f.link().closed).toBe(true);
    expect(f.dots).toEqual([]);
    expect(f.log.join('\n')).toContain('microphone unavailable');
    f.state.micThrows = false;
    await f.advance(WAKE_RETRY_MS);
    f.status('armed');
    f.mics[0]!.stopped();
    expect(f.wake.phase).toBe('idle');
    expect(f.link().closed).toBe(true);
    expect(f.dots).toEqual([true, false]);
    await f.advance(WAKE_RETRY_MS - 1);
    expect(f.links).toHaveLength(2);
    await f.advance(WAKE_RETRY_MS + 1);
    expect(f.links).toHaveLength(3);
  });
  it('her "not now" (woke false unasked): after the next change of what is in front, or a minute; never at once', async () => {
    const declined = fixture();
    await declined.update();
    declined.say({ type: 'result', woke: false }); // instead of armed
    expect(declined.wake.phase).toBe('idle');
    expect(declined.link().closed).toBe(true);
    expect(declined.mics).toEqual([]);
    await declined.update();
    await declined.tick();
    await declined.advance(WAKE_NOT_NOW_MS - 1);
    expect(declined.links).toHaveLength(1);
    await declined.advance(1);
    expect(declined.links).toHaveLength(2);

    const stopped = fixture();
    await stopped.arm();
    stopped.say({ type: 'result', woke: false }); // she disarmed by herself
    expect(stopped.recording()).toBe(0);
    await stopped.advance(10_000);
    expect(stopped.links).toHaveLength(1);
    stopped.wake.screenChanged();
    await settle();
    expect(stopped.links).toHaveLength(2);
  });
  it('a change of what is in front does not shorten the other waits', async () => {
    const f = fixture();
    await f.update();
    f.say({ type: 'error', code: 'wake-unavailable' });
    f.wake.screenChanged();
    await settle();
    await f.advance(WAKE_UNAVAILABLE_MS - 1);
    expect(f.links).toHaveLength(1);
  });
});

describe('what is logged, and where the dot goes', () => {
  it('logs states and codes only, once per reason', async () => {
    const f = fixture({ pong: null });
    await f.update();
    await f.advance(200_000);
    expect(f.log.filter((line) => line.includes('no voice service'))).toHaveLength(1);
    const g = fixture();
    await g.arm();
    g.say({ type: 'error', code: 'Somebody said "open the door"' });
    expect(g.log.join('\n')).not.toContain('door');
    expect(g.log.join('\n')).toContain('Wake: not armed (?)');
  });
  it('the dot is small, in the top-left corner of Home’s screen, with room round it for its glow', () => {
    // A 38 px dot 15 px in (its centre at 34, 34), in a window with 15 px of room on each side.
    expect(micDotBounds({ x: 0, y: 0, width: 1920, height: 1080 })).toEqual({ x: 0, y: 0, width: 68, height: 68 });
    // A 77 px dot 31 px in (centre 1989.5, 169.5).
    expect(micDotBounds({ x: 1920, y: 100, width: 3840, height: 2160 })).toEqual({ x: 1920, y: 100, width: 139, height: 139 });
    // Never off the screen.
    expect(micDotBounds({ x: 0, y: 0, width: 640, height: 480 })).toMatchObject({ x: 0, y: 0 });
  });
});

describe('the dot follows the microphone’s loudness', () => {
  /** 20 ms chunks of a raised voice. */
  const speak = (f: ReturnType<typeof fixture>, chunks: number) => { for (let i = 0; i < chunks; i++) f.mics.at(-1)!.audio(tone(-22, 20)); };
  it('from the audio already streaming: a number 0–1, and the same audio still goes to her', async () => {
    const f = fixture();
    await f.arm();
    f.mics[0]!.audio(tone(-22, 20));
    expect(f.levels).toHaveLength(1);
    expect(f.levels[0]).toBeGreaterThan(0);
    expect(f.levels[0]).toBeLessThanOrEqual(1);
    expect(f.sent()).toEqual(['wake', 'audio:640']);
  });
  it('at most 15 times a second, however fast the chunks come', async () => {
    const f = fixture();
    await f.arm();
    speak(f, 20); // all at the same moment
    expect(f.levels).toHaveLength(1);
    // One second of 20 ms chunks of a voice that rises and falls every 100 ms.
    for (let i = 0; i < 50; i++) { await f.advance(20); f.mics[0]!.audio(tone(Math.floor(i / 5) % 2 ? -45 : -22, 20)); }
    expect(f.levels.length).toBeLessThanOrEqual(LEVEL_SEND_HZ + 1);
    expect(f.levels.length).toBeGreaterThan(10);
  });
  it('nothing while she is only hummed at, or the room is quiet', async () => {
    const f = fixture();
    await f.arm();
    for (let i = 0; i < 50; i++) { await f.advance(20); f.mics[0]!.audio(tone(-60, 20)); f.mics[0]!.audio(Buffer.alloc(640)); }
    expect(f.levels).toEqual([]);
  });
  it('none while the dot is hidden: before armed, and after the microphone closes', async () => {
    const f = fixture();
    await f.update();
    expect(f.mics).toHaveLength(0);
    f.status('armed');
    const mic = f.mics[0]!;
    speak(f, 1);
    expect(f.levels).toHaveLength(1);
    f.state.mode = 'off';
    await f.update();
    expect(f.dots).toEqual([true, false]);
    // Audio the recorder still had on its way when it was stopped.
    await f.advance(1000);
    mic.audio(tone(-22, 20));
    expect(f.levels).toHaveLength(1);
  });
  it('while her name’s ask still listens on the same microphone, and not after it closes', async () => {
    const f = fixture();
    await f.arm();
    f.status('wake');
    expect(f.wake.phase).toBe('handed');
    await f.advance(100);
    speak(f, 1);
    expect(f.levels).toHaveLength(1);
    f.status('endpoint');
    expect(f.dots).toEqual([true, false]);
    await f.advance(1000);
    speak(f, 1);
    expect(f.levels).toHaveLength(1);
  });
  it('never logs what it heard', async () => {
    const f = fixture();
    await f.arm();
    const before = f.log.length;
    for (let i = 0; i < 20; i++) { await f.advance(50); speak(f, 1); }
    expect(f.log.length).toBe(before);
  });
});

describe('no state outlives its bound, and every change is logged (the TV, 0.9.25)', () => {
  it('an ask from elsewhere while armed (her heartbeat never stops): once she is free again, armed afresh', async () => {
    const f = fixture();
    await f.arm();
    const first = f.link();
    // A push ask on another connection: her ping says busy, the wake link still says armed.
    f.state.pong = { busy: true, caps: CAPS };
    for (let i = 0; i < 2; i++) { await f.advance(5000); f.status('armed'); await f.tick(); }
    expect(f.state.pings).toBe(2); // the arming one, and one probe
    expect(f.wake.phase).toBe('armed');
    expect(f.links).toHaveLength(1);
    // She has finished with it: whatever became of her wake session, Sofa starts a new one.
    f.state.pong = { busy: false, caps: CAPS };
    await f.advance(WAKE_PROBE_MS);
    f.status('armed');
    await f.tick();
    expect(f.sent(first).slice(-1)).toEqual(['end']);
    await f.advance(WAKE_DISARM_MS);
    expect(first.closed).toBe(true);
    expect(f.links).toHaveLength(2);
    expect(f.sent()).toEqual(['wake']);
    expect(logged(f.log, 'Wake: disarmed (Nod.ie was busy with another ask)')).toBe(true);
    f.status('armed');
    expect(f.recording()).toBe(1);
  });
  it('busy at two probes in a row: the microphone closes (nothing streams to a detector that ignores us), and it arms again on the backoff', async () => {
    const f = fixture();
    await f.arm();
    f.state.pong = { busy: true, caps: CAPS };
    for (let i = 0; i < 2; i++) { await f.advance(WAKE_PROBE_MS); f.status('armed'); await f.tick(); }
    expect(f.recording()).toBe(0);
    expect(f.dots.at(-1)).toBe(false);
    expect(f.wake.phase).toBe('idle');
    expect(f.sent(f.links[0]).slice(-1)).toEqual(['end']);
    expect(logged(f.log, 'Wake: disarmed (Nod.ie is busy with another ask)')).toBe(true);
    // Still busy at the first retry (her ping, as always before arming): waits; free, armed again.
    await f.advance(WAKE_RETRY_MS);
    expect(f.links).toHaveLength(1);
    f.state.pong = { busy: false, caps: CAPS };
    await f.advance(WAKE_BUSY_MS);
    expect(f.links).toHaveLength(2);
    f.status('armed');
    expect(f.recording()).toBe(1);
  });
  it('a retry loop logs its first failure and its recovery, not every cycle', async () => {
    const f = fixture({ pong: { busy: true, caps: CAPS } });
    await f.update();
    await f.advance(WAKE_BUSY_MS * 20);
    const lines = f.log.length;
    expect(lines).toBeLessThanOrEqual(2);
    f.state.pong = { busy: false, caps: CAPS };
    await f.advance(WAKE_BUSY_MS);
    f.status('armed');
    expect(f.log.slice(lines)).toEqual(['Wake: armed · idle → armed']);
  });
  it('a timer look that keeps failing is logged once, and once more when it works again', async () => {
    const f = fixture();
    await f.arm();
    const mode = f.state.mode;
    Object.defineProperty(f.state, 'mode', { configurable: true, get: () => { throw new Error('config gone'); } });
    for (let i = 0; i < 5; i++) await f.tick();
    expect(f.log.filter((line) => line.startsWith('Wake: the timer\'s look failed'))).toHaveLength(1);
    Object.defineProperty(f.state, 'mode', { configurable: true, writable: true, value: mode });
    await f.tick();
    await f.tick();
    expect(f.log.filter((line) => line === 'Wake: the timer\'s look works again')).toHaveLength(1);
  });
  it('a ping that no longer offers wake while armed: disarmed', async () => {
    const f = fixture();
    await f.arm();
    f.state.pong = { busy: false, caps: ['ask'] };
    await f.advance(WAKE_PROBE_MS);
    f.status('armed');
    await f.tick();
    expect(f.recording()).toBe(0);
    expect(f.wake.phase).toBe('idle');
  });
  it('starting that never finishes (a screen report that hangs) gives up and tries again', async () => {
    const f = fixture();
    f.state.hangSettled = true;
    await f.update();
    expect(f.wake.phase).toBe('starting');
    await f.advance(WAKE_START_MAX_MS);
    expect(f.wake.phase).toBe('idle');
    expect(f.log.join('\n')).toContain('Wake: not armed (took too long to start)');
    f.state.hangSettled = false;
    await f.advance(WAKE_RETRY_MS);
    expect(f.wake.phase).toBe('arming');
  });
  it('handed to an ask that never ends: the microphone is taken back and it arms again', async () => {
    const f = fixture({ stuckAsk: true });
    await f.arm();
    f.status('wake');
    expect(f.wake.phase).toBe('handed');
    expect(f.recording()).toBe(1);
    await f.advance(WAKE_HANDED_MAX_MS - 1);
    await f.tick();
    expect(f.wake.phase).toBe('handed');
    await f.advance(1);
    expect(f.recording()).toBe(0);
    expect(f.dots.at(-1)).toBe(false);
    expect(f.links[0]!.closed).toBe(true);
    expect(f.wake.phase).toBe('idle');
    f.unstick();
    await f.advance(WAKE_RETRY_MS);
    expect(f.links).toHaveLength(2);
    expect(f.wake.phase).toBe('arming');
  });
  it('a lock found by the timer closes the microphone while handed, too', async () => {
    const f = fixture({ stuckAsk: true });
    await f.arm();
    f.status('wake');
    f.state.locked = true;
    await f.tick();
    expect(f.recording()).toBe(0);
    expect(f.dots.at(-1)).toBe(false);
  });
  it('a recorder whose stop throws still disarms, logs it, and leaves nothing armed', async () => {
    const f = fixture();
    await f.arm();
    f.state.stopThrows = true;
    f.state.screen = 'app';
    expect(() => f.wake.screenChanged()).not.toThrow();
    expect(f.wake.phase).toBe('idle');
    expect(f.wake.micOpen).toBe(false);
    expect(f.dots.at(-1)).toBe(false);
    expect(logged(f.log, 'Wake: disarmed (an app is in front)')).toBe(true);
  });
  it('logs every change of state', async () => {
    const f = fixture();
    await f.arm();
    f.status('wake');
    // One line per change: the words, with the change folded in.
    expect(f.log.filter((line) => line.startsWith('Wake:'))).toEqual([
      'Wake: looking for Nod.ie · idle → starting', 'Wake: asked her to arm · starting → arming', 'Wake: armed · arming → armed', 'Wake: heard · armed → handed',
    ]);
  });
});
