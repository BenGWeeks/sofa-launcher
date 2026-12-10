/**
 * Dictation for an app of our own (Sofa Market's "search by voice"): asked for over the control
 * socket (`dictate`), Sofa listens once and answers with the words. This file is the rules only;
 * the microphone, the bar, the pause of what is playing, the speech service and the OK button are
 * handed in (index.ts), so every path here runs in tests with fakes.
 *
 * - One thing has the microphone at a time: refused (`busy`) while the voice bar, "Hey Nodie"'s
 *   ask, the keyboard's microphone or another dictation has it. The wake word lets go first
 *   (`clear`) and may arm again once it is all over (`idle`).
 * - Order: the wake word lets go, the lock is asked, what is playing is paused, the bar goes up and
 *   its page says it has drawn it, the lock and the app in front are asked once more, and only then
 *   does the microphone open. The bar is up for as long as it is open.
 * - Listening ends END_SILENCE_MS after the last speech, on OK (or Record), or at LISTEN_MAX_MS;
 *   with no speech within NO_SPEECH_MS it ends with "Didn't catch that". The microphone closes at
 *   that moment, before the words are worked out.
 * - `cancel()`: Back, Home, a lock, another app in front, the bar's page dying, quitting. The caller
 *   going away (or the control server giving up on the request) is the `signal`.
 * - Stopped with a button, the same app is refused for COOL_DOWN_MS, so one that asks again and
 *   again cannot keep the microphone from the person who stopped it.
 * - However it ends, settle() is the one way out: microphone, clocks, OK button, bar, the pause
 *   and the wake word are all let go of there, exactly once.
 * - The recording lives in memory until the words are back. Neither it nor the words are written
 *   or logged: states and lengths only.
 */
import type { VoiceBarView } from '@shared/types';
import { DICTATION_UNTRUSTED } from './text-input';
import { LevelThrottle, MicLevel, MIC_SAMPLE_RATE, NOISE_GATE_DBFS, rmsDbfs } from './mic-level';
import type { VoiceMic } from './voice-ask';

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
/** After a dictation is stopped with a button, its app waits this long for the next one. */
export const COOL_DOWN_MS = 3000;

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
/** Once speech has started, of this long: nobody talks so long without a gap, so the voice is never taken for the room. */
const NOISE_WINDOWS_SPEECH = 5000 / WINDOW_MS;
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
    if (Number.isFinite(db)) this.noise = [...this.noise.slice(1 - (this.started ? NOISE_WINDOWS_SPEECH : NOISE_WINDOWS)), db];
    const threshold = Math.min(MAX_THRESHOLD_DBFS, Math.max(NOISE_GATE_DBFS, Math.min(...this.noise) + OVER_NOISE_DB));
    this.loud = [...this.loud.slice(-9), db >= threshold];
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
 * OK ends the listening instead of reaching the app in front. The press that asked for the
 * dictation may still be held (and repeating): OK counts only once it has been released. If OK
 * ended the listening, it is kept from the app (and from pointer mode's click) until that press has
 * been released too; otherwise it is given back at once, because pointer mode may be about to take it.
 */
export class OkButton {
  private gen = 0;
  private claimed = false;
  /** OK has been pressed for this dictation: it may still be down. */
  private used = false;
  /** The dictation is over and the press that ended it may still be down: its repeats are for nobody. */
  private ending = false;
  private pressed: (() => void) | null = null;

  constructor(private readonly deps: {
    /** Take the OK key from the app in front; false when something of Sofa's has it already. */
    register(callback: () => void): boolean;
    unregister(): void;
    /** Resolves once the keys held now are up. */
    released(): Promise<void>;
  }) {}

  /** OK was pressed. True when it was for the dictation, or is the press that ended one. Also called by whatever else of Sofa's has the key. */
  press(): boolean {
    if (!this.pressed) return this.ending;
    this.used = true;
    this.pressed();
    return true;
  }

  take(pressed: () => void): void {
    const gen = ++this.gen;
    void this.deps.released().catch(() => undefined).then(() => {
      if (gen !== this.gen) return;
      this.pressed = pressed;
      this.used = this.ending = false;
      if (!this.claimed) this.claim();
    });
  }

  /** Every key Sofa had taken has been dropped (the buttons are registered again): take OK back if a dictation still listens. */
  dropped(): void {
    this.claimed = false;
    if (this.pressed) this.claim();
  }

  letGo(): void {
    const gen = ++this.gen;
    this.pressed = null;
    const giveBack = () => {
      if (gen !== this.gen) return;
      this.used = this.ending = false;
      if (!this.claimed) return;
      this.claimed = false;
      this.deps.unregister();
    };
    if (!this.used) return giveBack();
    this.ending = true;
    void this.deps.released().catch(() => undefined).then(giveBack);
  }

  private claim(): void {
    try { this.claimed = this.deps.register(() => void this.press()); } catch { /* OK goes to the app, as ever */ }
  }
}

// ---- one dictation -------------------------------------------------------------

export type DictationResult = { ok: true; text: string } | { ok: false; error: 'busy' | 'locked' | 'invalid' | 'rate_limited' | 'failed'; message: string };

export interface AppDictationDeps {
  /** The bar can be shown: without it the microphone never opens. */
  barReady(): boolean;
  /** Something else has the microphone: an ask (Record or "Hey Nodie") or the keyboard's dictation. */
  busy(): boolean;
  /** Locked, at the login screen or leaving. A probe that fails must count as locked. */
  locked(): Promise<boolean>;
  /** The id of the app in front, asked again just before the microphone opens; null when it is none of ours. */
  inFront(): Promise<string | null>;
  /** Take down an answer still on the bar, and have the wake word let go of the microphone. */
  clear(): Promise<void>;
  /** It is over: the wake word may listen again. */
  idle(): void;
  /** Pause what is playing (MediaHold.hold). */
  hold(): Promise<unknown>;
  /** MediaHold.release: play again only what hold() paused. */
  release(resume: boolean, resumeBehind: boolean): Promise<unknown>;
  /** Open the microphone: 16 kHz mono s16le in chunks of any size. `stopped` when it ends by itself. */
  mic(audio: (pcm: Buffer) => void, stopped: () => void): VoiceMic;
  /** Put the bar up; resolves once its page has drawn it. May never resolve: it is waited for BAR_WAIT_MS. */
  draw(view: VoiceBarView): Promise<void>;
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
  phase: 'starting' | 'listening' | 'working';
  resolve: (result: DictationResult) => void;
  mic: VoiceMic | null;
  audio: Buffer[];
  ears: SpeechEnd;
  /** hold() was called and release() has not been. */
  held: boolean;
  timers: unknown[];
  /** Ends the speech service's work with the dictation. */
  stop: AbortController;
  unsubscribe: () => void;
}

/** What may be said about a failed transcription: never the error itself, which could quote the words. */
const transcribeFailure = (error: unknown): string => {
  const message = (error as Error)?.message;
  return message === DICTATION_UNTRUSTED || message === 'Local speech recognition is unavailable' ? message : 'Speech recognition didn’t answer';
};

export class AppDictation {
  private run: Run | null = null;
  /** The app whose dictation was last stopped with a button, and until when it must wait. */
  private coolDown: { appId: string; until: number } | null = null;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;
  private readonly now: () => number;

  constructor(private readonly deps: AppDictationDeps) {
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((timer) => clearTimeout(timer as NodeJS.Timeout));
    this.now = deps.now ?? (() => performance.now());
  }

  /** A dictation is under way, from the request until its answer. */
  get active(): boolean { return this.run !== null; }
  /** The app it is for. */
  get appId(): string | null { return this.run?.app.id ?? null; }

  /** Listen once for `app`. Always settles, within DICTATION_MAX_MS, and never rejects. */
  listen(app: { id: string; name: string }, signal?: AbortSignal): Promise<DictationResult> {
    if (this.run || this.deps.busy()) return Promise.resolve({ ok: false, error: 'busy', message: 'The microphone is in use' });
    if (this.coolDown?.appId === app.id && this.now() < this.coolDown.until) return Promise.resolve({ ok: false, error: 'rate_limited', message: 'Just stopped; try again in a few seconds' });
    if (!this.deps.barReady()) return Promise.resolve({ ok: false, error: 'failed', message: NO_BAR });
    if (signal?.aborted) return Promise.resolve({ ok: false, error: 'failed', message: CANCELLED });
    return new Promise((resolve) => {
      const gone = () => { this.cancel('the caller has gone'); };
      signal?.addEventListener('abort', gone, { once: true });
      const run: Run = {
        app, phase: 'starting', resolve, mic: null, audio: [], ears: new SpeechEnd(), held: false, timers: [],
        stop: new AbortController(), unsubscribe: () => signal?.removeEventListener('abort', gone),
      };
      this.run = run;
      this.after(run, DICTATION_MAX_MS, () => this.fail(run, 'That took too long'));
      void this.start(run).catch(() => this.fail(run, 'Couldn’t listen'));
    });
  }

  /** OK or Record: the speaker has finished. Nothing to do before or after the listening. */
  finish(): void {
    if (this.run?.phase === 'listening') this.heardEnd(this.run, 'OK');
  }

  /**
   * Stop at once. True when a dictation was under way (Back is then used up). `resume`: play again
   * what was paused. `byHand`: a button stopped it, so the app waits before it can ask again.
   * `message`: what the caller is told, if not "Cancelled".
   */
  cancel(reason: string, options: { resume?: boolean; resumeBehind?: boolean; locked?: boolean; byHand?: boolean; message?: string } = {}): boolean {
    const run = this.run;
    if (!run) return false;
    if (options.byHand) this.coolDown = { appId: run.app.id, until: this.now() + COOL_DOWN_MS };
    this.deps.log(`Dictation: cancelled (${reason}) while ${run.phase}`);
    const resume = options.resume ?? true;
    this.settle(run, options.locked ? { ok: false, error: 'locked', message: 'The screen is locked' } : { ok: false, error: 'failed', message: options.message ?? CANCELLED },
      { resume, resumeBehind: options.resumeBehind ?? resume });
    return true;
  }

  private async start(run: Run): Promise<void> {
    const over = () => this.run !== run;
    await this.deps.clear().catch(() => undefined);
    if (over()) return;
    const locked = await this.deps.locked().catch(() => true);
    if (over()) return;
    if (locked) { this.cancel('screen locked', { locked: true }); return; }
    run.held = true;
    await Promise.race([
      this.deps.hold().catch(() => undefined),
      new Promise<void>((resolve) => this.after(run, HOLD_WAIT_MS, resolve)),
    ]);
    if (over()) return;
    const drawn = await Promise.race([
      this.deps.draw({ phase: 'listening', caption: '', app: run.app.name }).then(() => true, () => false),
      new Promise<boolean>((resolve) => this.after(run, BAR_WAIT_MS, () => resolve(false))),
    ]);
    if (over()) return;
    if (!drawn) return this.fail(run, NO_BAR);
    // All that took up to a few seconds: ask again, with nothing left to wait for after it.
    const [lockedNow, front] = await Promise.all([this.deps.locked().catch(() => true), this.deps.inFront().catch(() => null)]);
    if (over()) return;
    if (lockedNow) { this.cancel('screen locked', { resume: false, locked: true }); return; }
    if (front !== run.app.id) return this.fail(run, `${run.app.name} isn’t in front`, 'invalid');
    run.phase = 'listening';
    this.deps.ok.take(() => this.finish());
    const meter = new MicLevel();
    const throttle = new LevelThrottle();
    const listening = () => !over() && run.phase === 'listening';
    try {
      const mic = this.deps.mic((pcm) => {
        if (!listening()) return;
        run.audio.push(pcm);
        const level = throttle.offer(meter.push(pcm), this.now());
        if (level !== null) this.deps.level(level);
        run.ears.push(pcm);
        if (run.ears.ended) this.heardEnd(run, 'silence');
      }, () => { if (listening()) this.fail(run, 'Microphone unavailable'); });
      // It may have ended while opening: then nobody else would close this one.
      if (!listening()) return mic.stop();
      run.mic = mic;
    } catch { return this.fail(run, 'Microphone unavailable'); }
    this.deps.log(`Dictation: listening for ${run.app.id}`);
    this.after(run, NO_SPEECH_MS, () => { if (listening() && !run.ears.speech) this.fail(run, run.audio.length ? NOTHING_HEARD : 'Microphone unavailable'); });
    this.after(run, LISTEN_MAX_MS, () => { if (listening()) this.heardEnd(run, 'time is up'); });
  }

  /** The listening is over: close the microphone, then work the words out. */
  private heardEnd(run: Run, why: string): void {
    this.closeMic(run);
    if (!run.ears.speech) return this.fail(run, NOTHING_HEARD);
    run.phase = 'working';
    this.deps.log(`Dictation: heard the end (${why})`);
    this.deps.level(0);
    this.deps.show({ phase: 'thinking', caption: '', app: run.app.name });
    this.after(run, TRANSCRIBE_MAX_MS, () => this.fail(run, 'Speech recognition took too long'));
    const wav = wavFile(run.audio);
    run.audio = [];
    void this.deps.transcribe(wav, run.stop.signal).then((words) => {
      if (this.run !== run) return;
      const text = words.replace(/\s+/g, ' ').trim();
      if (!text) return this.fail(run, NOTHING_HEARD);
      this.deps.log(`Dictation: done (${[...text].length} chars)`);
      this.settle(run, { ok: true, text });
    }).catch((error: unknown) => this.fail(run, transcribeFailure(error)));
  }

  private fail(run: Run, message: string, error: 'failed' | 'invalid' = 'failed'): void {
    if (this.run !== run) return;
    this.deps.log(`Dictation: failed (${message}) while ${run.phase}`);
    this.settle(run, { ok: false, error, message });
  }

  private closeMic(run: Run): void {
    const mic = run.mic;
    run.mic = null;
    try { mic?.stop(); } catch { this.deps.log('Dictation: the microphone would not stop'); }
  }

  /** The one way out. Each step stands alone, so one that throws never keeps the next from letting go. */
  private settle(run: Run, result: DictationResult, how: { resume: boolean; resumeBehind: boolean } = { resume: true, resumeBehind: true }): void {
    if (this.run !== run) return;
    this.closeMic(run);
    this.run = null;
    run.audio = [];
    for (const timer of run.timers) this.clearTimer(timer);
    run.unsubscribe();
    const steps: (() => void)[] = [
      () => run.stop.abort(),
      () => this.deps.ok.letGo(),
      () => this.deps.level(0),
      () => this.deps.show(null),
      () => { if (run.held) void this.deps.release(how.resume, how.resumeBehind).catch(() => undefined); },
      () => this.deps.idle(),
    ];
    for (const step of steps) { try { step(); } catch { /* the next one still runs */ } }
    run.resolve(result);
  }

  private after(run: Run, ms: number, fn: () => void): void {
    run.timers.push(this.setTimer(() => { if (this.run === run) fn(); }, ms));
  }
}
