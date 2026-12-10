/**
 * Dictation for an app of our own (Sofa Market's "search by voice"): asked for over the control
 * socket (`dictate`), Sofa listens once and answers with the words. This file is the rules only;
 * the microphone, the bar, the pause of what is playing, the speech service and the OK button are
 * handed in (index.ts), so every path here runs in tests with fakes.
 *
 * One `Run` owns everything from the request until the recorder has exited and the rest is let go.
 *
 * - One thing has the microphone at a time: refused (`busy`) while the voice bar, "Hey Nodie"'s
 *   ask, the keyboard's microphone or another dictation has it. The wake word lets go first
 *   (`clear`) and may arm again once it is all over (`idle`).
 * - It belongs to one X11 window: the one in front when it was asked for. That window is watched
 *   until the end. Any other in front ends it, and so does not knowing for AWAY_MS.
 * - Everything slow comes before the last look: the wake word lets go, what is playing is paused,
 *   the recorder is chosen, the bar goes up and its page confirms it. Then the lock, the window,
 *   the tile and the bar are checked once more, and the microphone opens with nothing waited for
 *   in between.
 * - Listening ends END_SILENCE_MS after the last speech, on OK (or Record), or at LISTEN_MAX_MS;
 *   with no speech within NO_SPEECH_MS it ends with "Didn't catch that".
 * - `cancel()`: Back, Home, a lock, another window, the bar no longer to be seen, quitting. The
 *   caller going away (or the control server giving up on the request) is the `signal`.
 * - However it ends, the recorder is killed and its sound dropped at once, but the bar stays up
 *   and the wake word off until it has exited: only then is the microphone really closed.
 *   settle() is the one way out, and lets go of everything exactly once.
 * - The microphone rests REST_MS after every recording (COOL_DOWN_MS after a button stopped it),
 *   and all of them together may listen LISTEN_BURST_MS at once and LISTEN_SHARE of the time in the
 *   long run: an app that asks again and again cannot keep it open.
 * - The recording lives in memory until the words are back. Neither it nor the words are written
 *   or logged: states and lengths only.
 */
import type { VoiceBarView } from '@shared/types';
import { DICTATION_UNTRUSTED } from './text-input';
import { LevelThrottle, MicLevel, MIC_SAMPLE_RATE, NOISE_GATE_DBFS, rmsDbfs } from './mic-level';
import type { OpenMic, Recorder } from './voice-io';

/** This long without a voice after speech: the speaker has finished. */
export const END_SILENCE_MS = 1200;
/** No speech at all for this long: nobody is talking. */
export const NO_SPEECH_MS = 6000;
export const LISTEN_MAX_MS = 15_000;
/** The speech service's share of the time. */
export const TRANSCRIBE_MAX_MS = 10_000;
/** Everything together: inside the control server's 30 s for one request. */
export const DICTATION_MAX_MS = 27_000;
/** Pausing what is playing is waited for (its sound is not speech), but not for longer than this. */
export const HOLD_WAIT_MS = 1000;
/** The bar's page has this long to say that it has drawn the bar. If it doesn't, nothing is listened to. */
export const BAR_WAIT_MS = 800;
/** No window in front, as for a moment between two, or no telling which: allowed for this long. */
export const AWAY_MS = 400;
/** Before the microphone opens, that is looked at again this often. */
const LOOK_AGAIN_MS = 100;

/** The microphone stays closed at least this long after every recording. */
export const REST_MS = 2000;
/** And this long when a button stopped it. */
export const COOL_DOWN_MS = 3000;
/** Listening allowed at one go: a few searches in a row. What is used comes back at LISTEN_SHARE. */
export const LISTEN_BURST_MS = 20_000;
/** The share of the time the microphone can be open for apps in the long run. */
export const LISTEN_SHARE = 1 / 6;

export const NOTHING_HEARD = 'Didn’t catch that';
/** The bar can't be shown, or its page has died. */
export const NO_BAR = 'Sofa can’t show that it is listening';
const CANCELLED = 'Cancelled';

// ---- when speech starts and stops --------------------------------------------

const WINDOW_MS = 20;
const WINDOW_BYTES = (MIC_SAMPLE_RATE * 2 * WINDOW_MS) / 1000;
/** The microphone has just opened: its first sounds are recorded, but say nothing about the room yet. */
const SETTLE_WINDOWS = 200 / WINDOW_MS;
/** The room's own noise is the quietest moment of this long. */
const NOISE_WINDOWS = 1500 / WINDOW_MS;
/** A voice is this much above the room. */
const OVER_NOISE_DB = 9;
/** In a loud room a raised voice still counts. */
const MAX_THRESHOLD_DBFS = -22;

/**
 * Hears speech start and stop in 16 kHz mono s16le, by loudness against the room's own noise.
 * Timed by the audio itself, so it reads the same however the chunks arrive.
 */
export class SpeechEnd {
  private rest: Buffer = Buffer.alloc(0);
  private settle = SETTLE_WINDOWS;
  private noise: number[] = [];
  /** Whether each of the last ten windows was loud. */
  private loud: boolean[] = [];
  private quiet = 0;
  private started = false;

  /** Speech has been heard. */
  get speech(): boolean { return this.started; }
  /** Speech was heard, and then nothing for END_SILENCE_MS. */
  get ended(): boolean { return this.started && this.quiet * WINDOW_MS >= END_SILENCE_MS; }

  push(pcm: Buffer): void {
    const bytes = this.rest.length ? Buffer.concat([this.rest, pcm]) : pcm;
    let at = 0;
    for (; at + WINDOW_BYTES <= bytes.length && !this.ended; at += WINDOW_BYTES) this.window(rmsDbfs(bytes.subarray(at, at + WINDOW_BYTES)));
    this.rest = Buffer.from(bytes.subarray(at));
  }

  private window(db: number): void {
    // Digital silence is a microphone still starting up, not a quiet room.
    if (this.settle > 0) { if (Number.isFinite(db)) this.settle--; return; }
    const note = () => { if (Number.isFinite(db)) this.noise = [...this.noise.slice(1 - NOISE_WINDOWS), db]; };
    if (!this.started) note();
    const loud = db >= Math.min(MAX_THRESHOLD_DBFS, Math.max(NOISE_GATE_DBFS, Math.min(...this.noise) + OVER_NOISE_DB));
    // Once somebody speaks only the quiet between words is the room: a voice, however long, is not.
    if (this.started && !loud) note();
    this.loud = [...this.loud.slice(-9), loud];
    // A tenth of a second of voice within a fifth, so a click (the remote) is not speech.
    if (!this.started) { this.started = this.loud.filter(Boolean).length >= 5; return; }
    if (this.loud.slice(-5).filter(Boolean).length >= 3) this.quiet = 0; else this.quiet++;
  }
}

/** A recording (16 kHz mono s16le) as a WAV file in memory. */
export function wavFile(chunks: readonly Buffer[]): Buffer {
  const pcm = Buffer.concat(chunks);
  const size = pcm.length - (pcm.length % 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + size, 4); head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); // plain PCM, one channel
  head.writeUInt32LE(MIC_SAMPLE_RATE, 24); head.writeUInt32LE(MIC_SAMPLE_RATE * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36); head.writeUInt32LE(size, 40);
  return Buffer.concat([head, pcm.subarray(0, size)]);
}

// ---- the OK button -----------------------------------------------------------

/**
 * OK ends the listening instead of reaching the app in front, or being pointer mode's click.
 * A press that is still down is for nobody: neither the one that asked for the dictation, whose
 * repeats would otherwise go on pressing the app's microphone button, nor the one that ended it.
 */
export class OkButton {
  /** off: not ours. held: ours, but a press that does not count may still be down. on: the next press counts. */
  private mode: 'off' | 'held' | 'on' = 'off';
  private gen = 0;
  private claimed = false;
  private pressed: (() => void) | null = null;

  constructor(private readonly deps: {
    /** Take the OK key from the app in front; false when something of Sofa's has it already. */
    register(callback: () => void): boolean;
    unregister(): void;
    /** Resolves once the keys held now are up. */
    released(): Promise<void>;
  }) {}

  /** OK was pressed, or repeats. True when it goes no further. Also called by whatever else of Sofa's has the key. */
  press(): boolean {
    if (this.mode === 'off') return false;
    if (this.mode === 'on') {
      this.waitForRelease();
      this.pressed?.();
    }
    return true;
  }

  take(pressed: () => void): void {
    this.pressed = pressed;
    this.waitForRelease();
    this.claim();
  }

  /** The listening is over: the key is given back now, or as soon as it is up. */
  letGo(): void {
    this.pressed = null;
    if (this.mode === 'on') this.giveBack();
  }

  /** Every key Sofa had taken has been dropped (the buttons are registered again): take OK back if it is still wanted. */
  dropped(): void {
    this.claimed = false;
    if (this.mode !== 'off') this.claim();
  }

  private waitForRelease(): void {
    const gen = ++this.gen;
    this.mode = 'held';
    void this.deps.released().catch(() => undefined).then(() => {
      if (gen !== this.gen || this.mode !== 'held') return;
      if (this.pressed) this.mode = 'on'; else this.giveBack();
    });
  }

  private claim(): void {
    if (this.claimed) return;
    try { this.claimed = this.deps.register(() => void this.press()); } catch { /* OK goes to the app, as ever */ }
  }

  private giveBack(): void {
    this.mode = 'off';
    if (!this.claimed) return;
    this.claimed = false;
    this.deps.unregister();
  }
}

// ---- one dictation -------------------------------------------------------------

export type DictationResult = { ok: true; text: string } | { ok: false; error: 'busy' | 'locked' | 'invalid' | 'rate_limited' | 'failed'; message: string };
/** What was paused in front, and behind: played again or not. */
export interface Resume { resume: boolean; resumeBehind: boolean }
const PLAY_AGAIN: Resume = { resume: true, resumeBehind: true };
const STAY_PAUSED: Resume = { resume: false, resumeBehind: false };

export interface AppDictationDeps {
  /** The bar can be shown, with nothing over it: without it the microphone never opens. */
  barReady(): boolean;
  /** Something else has the microphone: an ask (Record or "Hey Nodie") or the keyboard's dictation. */
  busy(): boolean;
  /** Locked, at the login screen or leaving. A probe that fails must count as locked. */
  locked(): Promise<boolean>;
  /** The window in front now; null when there is none, or no telling. */
  activeWindow(): Promise<string | null>;
  /** The id of the app a window belongs to; null when it is none of ours. */
  owner(window: string): Promise<string | null>;
  /** The app is a web tile on the home screen now. */
  offered(appId: string): boolean;
  /** Tell the window in front now and at every change; null for none, or when it can't be known. Returns how to stop. */
  watch(changed: (window: string | null) => void): () => void;
  /** Take down an answer still on the bar, and have the wake word let go of the microphone. */
  clear(): Promise<void>;
  /** It is over: the wake word may listen again. */
  idle(): void;
  /** Pause what is playing (MediaHold.hold). */
  hold(): Promise<unknown>;
  /** MediaHold.release: play again only what hold() paused, and in front only if the same window is still there. */
  release(resume: boolean, resumeBehind: boolean): Promise<unknown>;
  /** Choose the microphone (voice-io.ts prepareMic). What it gives opens it at once. */
  prepareMic(): Promise<OpenMic>;
  /** Put the bar up (BarWindow.draw): resolves once it is drawn, with whether it is still to be seen. May never resolve. */
  draw(view: VoiceBarView): Promise<() => boolean>;
  /** Change the bar, or take it down. */
  show(view: VoiceBarView | null): void;
  /** Loudness 0–1 for the bar's ring. */
  level(level: number): void;
  ok: Pick<OkButton, 'take' | 'letGo'>;
  /** The words in a WAV recording (text-input.ts `transcribe`, with its trust checks). */
  transcribe(wav: Uint8Array, signal: AbortSignal): Promise<string>;
  log(line: string): void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

interface Run {
  app: { id: string; name: string };
  /** closing: what was said has been heard, and the recorder is on its way out. */
  phase: 'starting' | 'listening' | 'closing' | 'working';
  /** It has its result, and only waits for the recorder to exit. */
  ended: boolean;
  resolve: (result: DictationResult) => void;
  window: string | null;
  mic: Recorder | null;
  openedAt: number;
  audio: Buffer[];
  ears: SpeechEnd;
  /** hold() was called and release() has not been. */
  held: boolean;
  timers: unknown[];
  /** No window, or no telling which, since a moment: AWAY_MS of that end it. */
  away: unknown;
  /** Ends the speech service's work with the dictation. */
  stop: AbortController;
  /** What to undo at the end: the caller's signal, the watch on the window. */
  undo: (() => void)[];
}

export interface CancelOptions {
  /** Whether to play again what was paused (the default). A promise: not known until it resolves. */
  media?: Resume | Promise<Resume>;
  locked?: boolean;
  /** A button stopped it: the next one waits a little longer. */
  byHand?: boolean;
  /** What the caller is told, if not "Cancelled". */
  message?: string;
}

/** What may be said about a failed transcription: never the error itself, which could quote the words. */
const transcribeFailure = (error: unknown): string => {
  const message = (error as Error)?.message;
  return message === DICTATION_UNTRUSTED || message === 'Local speech recognition is unavailable' ? message : 'Speech recognition didn’t answer';
};
const refuse = (error: 'busy' | 'rate_limited' | 'failed', message: string): Promise<DictationResult> => Promise.resolve({ ok: false, error, message });

export class AppDictation {
  private run: Run | null = null;
  /** No listening before this. */
  private notBefore = -Infinity;
  /** Listening time used up and not yet come back, and when that was worked out. */
  private used = { ms: 0, at: 0 };
  /** Resolves once the last dictation to end has let go of what it paused. */
  private released: Promise<void> = Promise.resolve();
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;
  private readonly now: () => number;

  constructor(private readonly deps: AppDictationDeps) {
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((timer) => clearTimeout(timer as NodeJS.Timeout));
    this.now = deps.now ?? (() => performance.now());
  }

  /** A dictation is under way, from the request until its microphone has closed and its answer is given. */
  get active(): boolean { return this.run !== null; }

  /** Listen once for `app`. Never rejects. */
  listen(app: { id: string; name: string }, signal?: AbortSignal): Promise<DictationResult> {
    if (this.run || this.deps.busy()) return refuse('busy', 'The microphone is in use');
    if (this.now() < this.notBefore) return refuse('rate_limited', 'Just listened; try again in a few seconds');
    if (this.usedNow() >= LISTEN_BURST_MS) return refuse('rate_limited', 'Listened a lot just now; try again in a minute');
    if (!this.deps.barReady()) return refuse('failed', NO_BAR);
    if (signal?.aborted) return refuse('failed', CANCELLED);
    return new Promise((resolve) => {
      const run: Run = {
        app, phase: 'starting', ended: false, resolve, window: null, mic: null, openedAt: 0, audio: [], ears: new SpeechEnd(), held: false, timers: [], away: null,
        stop: new AbortController(), undo: [],
      };
      this.run = run;
      const gone = () => { this.cancel('the caller has gone'); };
      signal?.addEventListener('abort', gone, { once: true });
      run.undo.push(() => signal?.removeEventListener('abort', gone));
      this.after(run, DICTATION_MAX_MS, () => this.fail(run, 'That took too long'));
      void this.start(run).catch(() => this.fail(run, 'Couldn’t listen'));
    });
  }

  /** OK or Record: the speaker has finished. Nothing to do before or after the listening. */
  finish(): void {
    const run = this.run;
    if (run) this.guard(run, () => this.heardEnd(run, 'OK'));
  }

  /** Stop at once. True when a dictation was under way (Back is then used up). */
  cancel(reason: string, options: CancelOptions = {}): boolean {
    const run = this.run;
    if (!run) return false;
    if (options.byHand) this.notBefore = Math.max(this.notBefore, this.now() + COOL_DOWN_MS);
    if (run.ended) return true;
    this.log(`Dictation: cancelled (${reason}) while ${run.phase}`);
    // Nothing plays behind a lock, and nothing is kept to play after it either.
    this.settle(run, options.locked ? { ok: false, error: 'locked', message: 'The screen is locked' } : { ok: false, error: 'failed', message: options.message ?? CANCELLED },
      options.media ?? (options.locked ? STAY_PAUSED : PLAY_AGAIN));
    return true;
  }

  /**
   * Do something that takes the screen from the app (`go`). A dictation ends now; what it paused
   * is dealt with as `media` says once that is done, or plays again if the same window is still
   * in front then: it failed, or changed nothing.
   */
  async leave<T>(reason: string, media: Resume, go: () => Promise<T>, options: Pick<CancelOptions, 'byHand'> = {}): Promise<T> {
    const run = this.run;
    if (!run || run.ended) return go();
    const { window } = run;
    let left: (media: Resume) => void = () => undefined;
    this.cancel(reason, { ...options, media: new Promise((resolve) => { left = resolve; }) });
    try { return await go(); }
    finally {
      const front = await this.deps.activeWindow().catch(() => null);
      left(front !== null && front === window ? PLAY_AGAIN : media);
    }
  }

  /** Waits for the last dictation to have let go of what it paused, but not for long: for what has to come after that. */
  async settled(): Promise<void> {
    let timer: unknown;
    await Promise.race([this.released, new Promise<void>((resolve) => { timer = this.setTimer(resolve, 1000); })]);
    this.clearTimer(timer);
  }

  private async start(run: Run): Promise<void> {
    const over = () => run.ended;
    // Whose dictation this is: the window in front, if it is the app's.
    const window = await this.front(run);
    if (over()) return;
    const owner = window && await this.deps.owner(window).catch(() => null);
    if (over()) return;
    if (owner !== run.app.id) return this.notInFront(run);
    run.window = window;
    run.undo.push(this.deps.watch((now) => this.guard(run, () => this.focus(run, now))));
    if (over()) return run.undo.at(-1)!(); // it ended while the watch was being set up
    this.deps.ok.take(() => this.finish());
    await this.deps.clear().catch(() => undefined);
    if (over()) return;
    const locked = await this.deps.locked().catch(() => true);
    if (over()) return;
    if (locked) { this.cancel('screen locked', { locked: true }); return; }
    run.held = true;
    const [open] = await Promise.all([this.deps.prepareMic().catch(() => null), this.within(run, HOLD_WAIT_MS, this.deps.hold())]);
    if (over()) return;
    const showing = await this.within(run, BAR_WAIT_MS, this.deps.draw({ phase: 'listening', caption: '', app: run.app.name }));
    if (over()) return;
    if (!showing) return this.fail(run, NO_BAR);
    if (!open) return this.fail(run, 'Microphone unavailable');
    // The last look: nothing is waited for between its answers and the microphone opening.
    const [lockedNow, front] = await Promise.all([this.deps.locked().catch(() => true), this.front(run)]);
    if (over()) return;
    if (lockedNow) { this.cancel('screen locked', { locked: true }); return; }
    if (front !== run.window || !this.deps.offered(run.app.id)) return this.notInFront(run);
    if (!showing()) return this.fail(run, NO_BAR);
    try { this.openMic(run, open); } catch { this.fail(run, 'Microphone unavailable'); }
  }

  /** The window in front. With none there for a moment (a pause key, the bar going up), look again for AWAY_MS. */
  private async front(run: Run): Promise<string | null> {
    for (let waited = 0; ; waited += LOOK_AGAIN_MS) {
      const window = await this.deps.activeWindow().catch(() => null);
      if (window !== null || waited >= AWAY_MS || run.ended) return window;
      await new Promise<void>((resolve) => this.after(run, LOOK_AGAIN_MS, resolve));
    }
  }

  private openMic(run: Run, open: OpenMic): void {
    const meter = new MicLevel();
    const throttle = new LevelThrottle();
    run.phase = 'listening';
    run.openedAt = this.now();
    const mic = open((pcm) => this.guard(run, () => {
      if (run.phase !== 'listening') return;
      run.audio.push(pcm);
      const level = throttle.offer(meter.push(pcm), this.now());
      if (level !== null) this.deps.level(level);
      run.ears.push(pcm);
      if (run.ears.ended) this.heardEnd(run, 'silence');
    }), () => this.guard(run, () => { if (run.phase === 'listening') this.fail(run, 'Microphone unavailable'); }));
    if (run.ended) return mic.stop(true);
    run.mic = mic;
    this.log(`Dictation: listening for ${run.app.id}`);
    this.after(run, NO_SPEECH_MS, () => { if (run.phase === 'listening' && !run.ears.speech) this.fail(run, run.audio.length ? NOTHING_HEARD : 'Microphone unavailable'); });
    this.after(run, LISTEN_MAX_MS, () => this.heardEnd(run, 'time is up'));
  }

  /** Another window has the keyboard, or none for a moment, or no telling. */
  private focus(run: Run, window: string | null): void {
    this.clearTimer(run.away);
    run.away = null;
    if (window === run.window) return;
    if (window !== null) this.cancel('another window is in front');
    else run.away = this.setTimer(() => this.guard(run, () => { this.cancel('no telling which window is in front'); }), AWAY_MS);
  }

  /** The listening is over: close the microphone, and once it has closed work the words out. */
  private heardEnd(run: Run, why: string): void {
    if (run.phase !== 'listening') return;
    if (!run.ears.speech) return this.fail(run, NOTHING_HEARD);
    run.phase = 'closing';
    this.log(`Dictation: heard the end (${why})`);
    this.deps.ok.letGo(); // from here OK is the app's again
    const mic = run.mic!;
    mic.stop(true);
    void mic.closed.then(() => this.guard(run, () => this.workOut(run)));
  }

  private workOut(run: Run): void {
    this.micClosed(run);
    run.phase = 'working';
    this.deps.level(0);
    this.deps.show({ phase: 'thinking', caption: '', app: run.app.name });
    this.after(run, TRANSCRIBE_MAX_MS, () => this.fail(run, 'Speech recognition took too long'));
    const wav = wavFile(run.audio);
    run.audio = [];
    void this.deps.transcribe(wav, run.stop.signal).then((words) => {
      if (run.ended) return;
      const text = words.replace(/\s+/g, ' ').trim();
      if (!text) return this.fail(run, NOTHING_HEARD);
      this.log(`Dictation: done (${[...text].length} chars)`);
      this.settle(run, { ok: true, text });
    }).catch((error: unknown) => this.fail(run, transcribeFailure(error)));
  }

  private notInFront(run: Run): void { this.fail(run, `${run.app.name} isn’t in front`, 'invalid'); }

  private fail(run: Run, message: string, error: 'failed' | 'invalid' = 'failed'): void {
    if (run.ended) return;
    this.log(`Dictation: failed (${message}) while ${run.phase}`);
    this.settle(run, { ok: false, error, message });
  }

  /**
   * The one way out. The sound stops counting now; the bar, the wake word and the answer wait for
   * the recorder to exit. Each step stands alone, so one that throws never keeps the next from
   * letting go.
   */
  private settle(run: Run, result: DictationResult, media: Resume | Promise<Resume> = PLAY_AGAIN): void {
    if (run.ended) return;
    run.ended = true;
    run.audio = [];
    for (const timer of [...run.timers, run.away]) this.clearTimer(timer);
    const each = (steps: (() => void)[]) => { for (const step of steps) { try { step(); } catch { this.log('Dictation: something would not let go'); } } };
    const { mic } = run;
    let letGo: () => void = () => undefined;
    this.released = new Promise((resolve) => { letGo = resolve; });
    each([() => mic?.stop(true), () => run.stop.abort(), () => this.deps.ok.letGo(), ...run.undo]);
    const closed = () => {
      if (mic) this.micClosed(run);
      this.run = null;
      each([
        () => this.deps.level(0),
        () => this.deps.show(null),
        () => {
          if (!run.held) return letGo();
          void Promise.resolve(media).then(({ resume, resumeBehind }) => this.deps.release(resume, resumeBehind)).catch(() => undefined).then(letGo);
        },
        () => this.deps.idle(),
      ]);
      run.resolve(result);
    };
    if (mic) void mic.closed.then(closed); else closed();
  }

  /** The recorder has exited: what it used counts, and the microphone rests. */
  private micClosed(run: Run): void {
    run.mic = null;
    const now = this.now();
    this.used = { ms: this.usedNow() + (now - run.openedAt), at: now };
    this.notBefore = Math.max(this.notBefore, now + REST_MS);
  }

  private usedNow(): number { return Math.max(0, this.used.ms - (this.now() - this.used.at) * LISTEN_SHARE); }

  /** Run something that arrives from outside (sound, a clock, the window in front): not after the end, and an error in it ends the dictation. */
  private guard(run: Run, step: () => void): void {
    if (run.ended) return;
    try { step(); } catch { this.fail(run, 'Couldn’t listen'); }
  }

  private after(run: Run, ms: number, fn: () => void): void {
    run.timers.push(this.setTimer(() => this.guard(run, fn), ms));
  }

  /** What `promise` gives, or null when it fails or takes longer than `ms`. */
  private within<T>(run: Run, ms: number, promise: Promise<T>): Promise<T | null> {
    return Promise.race([promise.catch(() => null), new Promise<null>((resolve) => this.after(run, ms, () => resolve(null)))]);
  }

  private log(line: string): void {
    try { this.deps.log(line); } catch { /* never in the way of letting go */ }
  }
}
