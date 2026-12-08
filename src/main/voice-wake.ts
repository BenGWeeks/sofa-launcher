/**
 * "Hey Nodie": while armed, Sofa's microphone streams to Nod.ie's voice socket and she listens
 * for her name. This file is the rules only; the socket, the microphone, the lock and the ask
 * are handed in (voice-io.ts, voice-ask.ts, index.ts), so every path here runs in tests with fakes.
 *
 * - Armed only when all of these hold: the setting allows it for what is in front (`wake_word`:
 *   "home" on Sofa's home screen only, "always" anywhere, "off" never), the screen is unlocked
 *   (a lock that can't be read counts as locked), no ask is running, Sofa is not leaving, and
 *   her `ping` offers `wake`.
 * - Arming: one connection, `{"v":1,"type":"wake"}`, and nothing more until she answers `armed`:
 *   only then does the microphone open (and the dot show), streaming for as long as armed. With
 *   no `armed` within 5 s (her own "Hey Nodie" switched off, say) it is "not now", and nothing
 *   was recorded. She repeats `armed` every 5 s; 12 s with nothing from her and the connection
 *   is given up.
 * - She hears her name (`wake`): the same connection is now an ask, handed with its open
 *   microphone to the voice bar (VoiceAsk.adopt), which treats it as it treats Record. When that
 *   ask is over, arm again with a new connection.
 * - Barge-in: when her ping offers `barge` (and neither path has had it refused: VoiceAsk keeps
 *   that), the request is `{"v":1,"type":"wake","barge":true}`, and the ask her name leads to
 *   keeps this microphone (and the dot) open while she thinks and speaks, so "stop" or "Hey
 *   Nodie" can interrupt her. Her `invalid` to it (before `armed`): refused for good, and arming
 *   again at once without it. Once armed, an `invalid` is an ordinary failure, on the usual backoff.
 * - Disarming (an app in front in "home" mode, the setting, Record, a lock, quitting): the
 *   microphone stops first, then `{"type":"end"}`, and the connection closes once she has
 *   answered or after half a second.
 * - Failures wait before the next try: `wake-unavailable` (or no `wake` in her ping) a minute,
 *   `busy` 5 s, anything else (no socket, a dropped connection, the microphone) 2 s doubling up
 *   to a minute.
 * - She may decline or stop by herself (`{"type":"result","woke":false}`: her own setting is
 *   off, she is on screen, or she has not been told Home is in front): "not now". The next try
 *   is after what is in front next changes, or a minute, whichever comes first.
 * - She is told what is in front (nodie-screen.ts) before a connection is opened (`settled`),
 *   so she never declines for want of a report that was on its way.
 * - The microphone is open only while armed or while that ask is listening (or, with barge-in,
 *   until that ask ends), and `indicator`
 *   (the small dot on screen) is on for exactly as long as it is. Nothing heard is kept or
 *   logged: states and codes only.
 * - While the dot shows, it glows with how loud the microphone is (mic-level.ts): one number,
 *   0–1, at most 15 times a second and only when it moved; never while the dot is hidden.
 * - Nothing is stuck for good. Starting and handed have a bound (WAKE_START_MAX_MS,
 *   WAKE_HANDED_MAX_MS) and then give up and arm again; arming has the arm timeout. While armed,
 *   her heartbeat is not taken as proof she still listens: her `ping` on its own connection is
 *   asked every WAKE_PROBE_MS. An ask from elsewhere (busy, then free again) or a ping without
 *   `wake` ends this connection; busy at two probes in a row disarms, and arming is tried again
 *   on the backoff. The timer's lock check covers every state the microphone is open in.
 * - Every change of state is logged once, folded into the line that says why
 *   ("Wake: armed · arming → armed"); a retry loop logs its first failure and its recovery only.
 */
import { AudioChunker, jsonFrame, type VoiceMessage } from './voice-frames';
import { LevelThrottle, MicLevel } from './mic-level';
import { VOICE_ASK_MS, VOICE_SPEAK_MS, type VoiceAdopted, type VoiceHandover, type VoiceLink, type VoiceLinkHandlers, type VoiceMic, type VoicePong } from './voice-ask';
/** Where the dot's window goes (shared with the docs screenshot of it). */
export { micDotBounds } from '@shared/mic-dot';

export const WAKE_MODES = ['off', 'home', 'always'] as const;
export type WakeMode = typeof WAKE_MODES[number];
export type WakeScreen = 'home' | 'app';

/** She repeats `armed` every 5 s: this long with nothing and the connection is dead. */
export const WAKE_WATCHDOG_MS = 12_000;
/** She has no wake word to offer (not set up, or switched off on her side). */
export const WAKE_UNAVAILABLE_MS = 60_000;
/** She declined, or stopped listening by herself: until what is in front changes, or this long. */
export const WAKE_NOT_NOW_MS = 60_000;
export const WAKE_BUSY_MS = 5_000;
/** No socket, a dropped connection, a microphone that won't open: this long, doubling each time in a row, up to the cap. */
export const WAKE_RETRY_MS = 2_000;
export const WAKE_RETRY_MAX_MS = 60_000;
/** The microphone opens only when she says `armed`: without it this long after `wake`, not now. */
export const WAKE_ARM_TIMEOUT_MS = 5_000;
/** After `end`, how long she has to answer before the connection is closed anyway. */
export const WAKE_DISARM_MS = 500;
/** Looking for her (lock, screen report, ping, connect) takes seconds at most: this long, and it is given up. */
export const WAKE_START_MAX_MS = 15_000;
/** The ask her name led to is bounded by the voice bar's own clocks; this is the backstop behind them. */
export const WAKE_HANDED_MAX_MS = VOICE_ASK_MS + VOICE_SPEAK_MS + 15_000;
/** While armed, how often her ping is asked on its own connection (her heartbeat alone can't say she still listens). */
export const WAKE_PROBE_MS = 10_000;

export interface VoiceWakeDeps {
  /** `wake_word`. */
  mode(): WakeMode;
  /** "home" only while Sofa's home screen is in front. */
  screen(): WakeScreen;
  /** The voice bar is usable and Sofa is not quitting or logging off. */
  enabled(): boolean;
  /** An ask is under way (Record's, or one that began with her name). */
  busy(): boolean;
  /** Locked, or at the login screen. A probe that fails must count as locked. */
  locked(): Promise<boolean>;
  /** Resolves once she has been told what is in front (the screen report on its way has gone). */
  settled?(): Promise<void>;
  ping(): Promise<VoicePong | null>;
  connect(handlers: VoiceLinkHandlers): Promise<VoiceLink | null>;
  /** Open the microphone: 16 kHz mono s16le in chunks of any size. `stopped` when it ends by itself. */
  mic(audio: (pcm: Buffer) => void, stopped: () => void): VoiceMic;
  /** She heard her name: give the connection and its microphone to the voice bar. Null when it can't take them. */
  adopt(session: VoiceHandover): VoiceAdopted | null;
  /**
   * Barge-in, as one pair so neither half can be wired alone (VoiceAsk keeps the one flag for both
   * paths). Without it, the wake request never asks for barge-in.
   */
  barge?: {
    /** Barge-in may be asked for: she has not refused it (VoiceAsk.bargeAllowed). */
    allowed(): boolean;
    /** She refused `barge` on the wake request (VoiceAsk.refuseBarge): not asked for again, on either path. */
    refuse(): void;
  };
  /** The dot that says the microphone is open: on with it, off with it. */
  indicator(on: boolean): void;
  /** How loud the microphone is, 0–1, for the dot: only while the dot is on, throttled. */
  level?(value: number): void;
  log(line: string): void;
  /** Milliseconds, for throttling the level. */
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

/** idle: nothing open. starting: looking for her. arming: asked, no `armed` yet. handed: the voice bar has the connection. */
type State = 'idle' | 'starting' | 'arming' | 'armed' | 'handed';

/** A word of hers that may go in the log: a code, never free text. */
const word = (value: unknown): string => (typeof value === 'string' && /^[a-z][a-z_-]{0,23}$/.test(value) ? value : '?');

export class VoiceWake {
  private state: State = 'idle';
  /** Goes up whenever what was going on stops: anything still arriving for the old number is dropped. */
  private gen = 0;
  private link: VoiceLink | null = null;
  /** Told when the connection being disarmed has answered or closed. */
  private conn: { bye: (() => void) | null } | null = null;
  private mic: VoiceMic | null = null;
  private partials = false;
  /** This connection's wake request asked for barge-in. */
  private barge = false;
  private adopted: VoiceAdopted | null = null;
  /** The last connection is still being closed: the next one waits for it. */
  private closing: Promise<void> | null = null;
  private watchdog: unknown = null;
  private grace: unknown = null;
  /** The bound on the state we are in (starting, handed). */
  private bound: unknown = null;
  /** When her ping was last asked while armed. */
  private probedAt = 0;
  /** While armed, her ping has said busy (an ask on another connection): how many times in a row, and whether ever. */
  private busyRun = 0;
  private busySeen = false;
  /** Where the state was when it was last logged, while changes since are still unlogged (retries that repeat a reason). */
  private unloggedFrom: State | null = null;
  /** The timer's look threw, and has not worked since: logged once. */
  private tickFailing = false;
  private retry: unknown = null;
  /** The wait under way is a "not now" of hers: a change of what is in front ends it. */
  private notNow = false;
  /** Failures in a row, for the doubling wait. */
  private fails = 0;
  private lastNote = '';
  private disposed = false;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;
  private readonly now: () => number;

  constructor(private readonly deps: VoiceWakeDeps) {
    this.now = deps.now ?? (() => performance.now());
    this.setTimer = deps.setTimer ?? ((fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer; });
    this.clearTimer = deps.clearTimer ?? ((timer) => clearTimeout(timer as NodeJS.Timeout));
  }

  get phase(): State { return this.state; }
  /** A connection is open and waiting for her name (or about to be). */
  get listening(): boolean { return this.state === 'arming' || this.state === 'armed'; }
  /** The microphone is open on the wake word's account (armed, or the ask it led to is still listening). */
  get micOpen(): boolean { return this.mic !== null; }

  /**
   * Something that decides whether to listen may have changed (what is in front, the setting,
   * an ask starting or ending): disarm at once if it no longer may, arm if it now may.
   */
  update(): void {
    if (this.state === 'handed') {
      if (this.deps.busy()) return;
      // That ask is over, and closed the connection itself.
      this.gen++;
      this.closeMic();
      this.link = null;
      this.conn = null;
      this.adopted = null;
      this.setState('idle', 'the ask it led to is over');
    }
    const why = this.refusal();
    if (why) {
      if (this.state !== 'idle') this.disarm(why);
      return;
    }
    if (this.state === 'idle' && this.retry === null) void this.begin();
  }

  /** What is in front changed: as update(), and a "not now" of hers no longer stands. */
  screenChanged(): void {
    if (this.notNow) {
      this.notNow = false;
      this.clearTimer(this.retry);
      this.retry = null;
    }
    this.update();
  }

  /**
   * The timer (every few seconds): a lock disarms, or closes the microphone in whatever state it
   * is open; otherwise whatever update() would do; and while armed, her ping now and then. Never
   * skipped by a state, and never throws.
   */
  async tick(): Promise<void> {
    try {
      if (this.listening || this.state === 'starting' || this.mic) {
        const gen = this.gen;
        const locked = await this.deps.locked().catch(() => true);
        if (locked) {
          if (gen !== this.gen) return;
          if (this.listening || this.state === 'starting') this.disarm('screen locked');
          else if (this.mic) {
            // Her name's ask still listening: the voice bar drops it behind a lock itself, but the microphone goes now.
            this.closeMic();
            this.deps.log(`Wake: microphone closed while ${this.state} (screen locked)`);
          }
          return this.tickWorked();
        }
      }
      this.update();
      if (this.state === 'armed' && this.now() - this.probedAt >= WAKE_PROBE_MS) await this.probe();
      this.tickWorked();
    } catch {
      // Once, until it works again: a look that fails every 3 s must not fill the journal.
      if (!this.tickFailing) this.deps.log(`Wake: the timer's look failed while ${this.state}`);
      this.tickFailing = true;
    }
  }

  /**
   * The desktop says the screen has just locked (lock-watch.ts): the microphone closes now,
   * without asking. Arming again asks the lock first, as always.
   */
  lock(): void {
    if (this.listening || this.state === 'starting') this.disarm('screen locked');
  }

  /**
   * Record was pressed (or anything else needs her socket and the microphone now): disarm, and
   * resolve once the connection has gone.
   */
  release(reason: string): Promise<void> {
    if (this.state !== 'idle' && this.state !== 'handed') this.disarm(reason);
    return this.closing ?? Promise.resolve();
  }

  private tickWorked(): void {
    if (!this.tickFailing) return;
    this.tickFailing = false;
    this.deps.log('Wake: the timer\'s look works again');
  }

  /**
   * The ask her name led to goes on into a follow-up (VoiceAsk): its bound starts again, so a
   * long conversation is never taken for an ask that never ended.
   */
  continued(): void {
    if (this.state !== 'handed') return;
    this.clearTimer(this.bound);
    this.bound = this.setTimer(() => this.overdue('the ask it led to never ended'), WAKE_HANDED_MAX_MS);
  }

  /** Quitting: the microphone and the connection go now, and nothing is tried again. */
  dispose(): void {
    this.disposed = true;
    if (this.state !== 'idle' && this.state !== 'handed') this.disarm('quitting');
    this.clearTimer(this.bound);
    this.bound = null;
    this.conn?.bye?.();
    this.clearTimer(this.retry);
    this.retry = null;
  }

  /** Why not to listen now; null when listening is allowed (the lock aside: that is asked separately). */
  private refusal(): string | null {
    if (this.disposed || !this.deps.enabled()) return 'not available';
    const mode = this.deps.mode();
    if (mode === 'off') return 'switched off';
    if (this.deps.busy()) return 'an ask is running';
    if (mode === 'home' && this.deps.screen() !== 'home') return 'an app is in front';
    return null;
  }

  private async begin(): Promise<void> {
    const gen = ++this.gen;
    const stale = () => gen !== this.gen;
    this.setState('starting', this.lastNote ? null : 'looking for Nod.ie');
    if (this.closing) await this.closing;
    if (stale()) return;
    // Fail closed: a lock that can't be read counts as locked. The timer asks again.
    if (await this.deps.locked().catch(() => true)) {
      if (stale()) return;
      return this.note('screen locked');
    }
    if (stale()) return;
    await this.deps.settled?.().catch(() => undefined);
    if (stale()) return;
    const pong = await this.deps.ping().catch(() => null);
    if (stale()) return;
    if (!pong) return this.backoff('no voice service');
    if (!pong.caps.includes('wake')) return this.later('this Nod.ie has no wake word', WAKE_UNAVAILABLE_MS);
    if (pong.busy) return this.later('busy', WAKE_BUSY_MS);
    const conn: { bye: (() => void) | null } = { bye: null };
    const link = await this.deps.connect({
      message: (message) => {
        if (!stale()) return this.onMessage(message);
        if (message.type === 'result' || message.type === 'error') conn.bye?.();
      },
      closed: () => { if (stale()) conn.bye?.(); else this.onClosed(); },
    }).catch(() => null);
    if (stale()) return link?.close();
    if (!link) return this.backoff('couldn’t connect');
    // The steps above can take seconds: ask the lock once more right before the microphone can open.
    if (await this.deps.locked().catch(() => true)) {
      link.close();
      if (stale()) return;
      return this.note('screen locked');
    }
    if (stale()) return link.close();
    this.link = link;
    this.conn = conn;
    this.partials = pong.caps.includes('partials');
    // Only for a Nod.ie that offers it in this ping, since she refuses a field she doesn't know.
    this.barge = (this.deps.barge?.allowed() ?? false) && pong.caps.includes('barge');
    this.setState('arming', this.lastNote ? null : 'asked her to arm');
    link.send(jsonFrame({ v: 1, type: 'wake', ...(this.barge ? { barge: true } : {}) }));
    this.heard();
    // The microphone waits for her `armed`: if her own switch is off, nothing is ever recorded.
    this.grace = this.setTimer(() => {
      this.grace = null;
      this.drop();
      this.later('Nod.ie didn’t arm', WAKE_NOT_NOW_MS);
      this.notNow = true;
    }, WAKE_ARM_TIMEOUT_MS);
  }

  /** Something arrived from her: she has this long again to send the next thing. */
  private heard(): void {
    this.clearTimer(this.watchdog);
    this.watchdog = this.setTimer(() => {
      this.watchdog = null;
      this.drop();
      this.backoff('nothing from her');
    }, WAKE_WATCHDOG_MS);
  }

  private onMessage(message: VoiceMessage): void {
    if (this.state === 'handed') return this.adopted?.message(message);
    if (!this.listening) return;
    this.heard();
    if (message.type === 'status') {
      if (message.state === 'wake') return this.woke();
      if (message.state !== 'armed') return;
      if (this.state === 'arming') {
        this.clearTimer(this.grace);
        this.grace = null;
        this.lastNote = '';
        this.setState('armed', 'armed');
        this.openMic();
      } else if (this.mic) this.fails = 0; // a heartbeat with the microphone still open: it works
      return;
    }
    if (message.type === 'error') {
      const code = word(message.code);
      // Her answer to the request itself comes before `armed`: an `invalid` once armed is about something else.
      const toRequest = this.state === 'arming';
      this.drop();
      if (code === 'invalid' && this.barge && toRequest) {
        // She refused the barge-in she offered: never asked for again, and arming again at once without it.
        this.barge = false;
        try { this.deps.barge?.refuse(); } catch { /* the voice bar's business */ }
        return this.later('Nod.ie refused barge', 0);
      }
      if (code === 'wake-unavailable') return this.later(code, WAKE_UNAVAILABLE_MS);
      if (code === 'busy') return this.later(code, WAKE_BUSY_MS);
      return this.backoff(code);
    }
    if (message.type === 'result') {
      // `woke: false` that was not asked for: she declined, or stopped listening. Not now.
      this.drop();
      this.later('Nod.ie says not now', WAKE_NOT_NOW_MS);
      this.notNow = true;
    }
  }

  private onClosed(): void {
    if (this.state === 'handed') return this.adopted?.closed();
    if (!this.listening) return;
    this.drop();
    this.backoff('connection closed');
  }

  /** She heard her name: from here the connection is an ask, and the voice bar's. */
  private woke(): void {
    for (const timer of [this.watchdog, this.grace]) this.clearTimer(timer);
    this.watchdog = this.grace = null;
    if (!this.mic) this.openMic();
    if (!this.listening) return; // the microphone would not open
    const adopted = this.deps.adopt({ link: this.link!, mic: { stop: () => this.closeMic() }, partials: this.partials, barge: this.barge });
    if (!adopted) {
      this.drop();
      return this.later('heard, but the voice bar can’t take it', WAKE_BUSY_MS);
    }
    this.adopted = adopted;
    this.setState('handed', 'heard');
  }

  private openMic(): void {
    this.clearTimer(this.grace);
    this.grace = null;
    if (this.mic || !this.link || !this.listening) return;
    const link = this.link;
    const chunker = new AudioChunker();
    const meter = new MicLevel();
    const throttle = new LevelThrottle();
    const handle: { mic: VoiceMic | null } = { mic: null };
    const mine = () => handle.mic !== null && this.mic === handle.mic;
    const loudness = (pcm: Buffer) => {
      if (!this.deps.level) return;
      const value = throttle.offer(meter.push(pcm), this.now());
      if (value !== null) this.deps.level(value);
    };
    try {
      handle.mic = this.deps.mic(
        (pcm) => {
          if (!mine()) return;
          for (const frame of chunker.push(pcm)) link.send(frame);
          loudness(pcm);
        },
        () => { if (mine()) this.micDied(); },
      );
    } catch {
      this.drop();
      return this.backoff('microphone unavailable');
    }
    this.mic = handle.mic;
    this.deps.indicator(true);
  }

  private closeMic(): void {
    if (!this.mic) return;
    const mic = this.mic;
    this.mic = null;
    // A recorder that won't stop must not leave the state half changed (a disarm that never logs, a link left open).
    try { mic.stop(); } catch { this.deps.log('Wake: the microphone would not stop'); } finally { this.deps.indicator(false); }
  }

  /** The recorder ended by itself: it could not start, or the device went. */
  private micDied(): void {
    this.closeMic();
    if (this.state === 'handed') return this.adopted?.micStopped();
    this.drop();
    this.backoff('microphone unavailable');
  }

  /** Close everything at once, without a word to her: after a failure. */
  private drop(): void {
    this.gen++;
    this.closeMic();
    for (const timer of [this.watchdog, this.grace]) this.clearTimer(timer);
    this.watchdog = this.grace = null;
    this.link?.close();
    this.link = null;
    this.conn = null;
    this.adopted = null;
    this.setState('idle', null); // the later() or backoff() that follows says why
  }

  /** Stop listening on purpose: the microphone first, then tell her, then close. */
  private disarm(reason: string): void {
    const { link, conn } = this;
    const was = this.state;
    this.gen++;
    this.closeMic();
    for (const timer of [this.watchdog, this.grace]) this.clearTimer(timer);
    this.watchdog = this.grace = null;
    this.link = null;
    this.conn = null;
    this.setState('idle', was === 'idle' ? null : `disarmed (${reason})`);
    if (link) {
      try { link.send(jsonFrame({ type: 'end' })); } catch { /* closed below either way */ }
      const closing: Promise<void> = new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          this.clearTimer(timer);
          link.close();
          if (this.closing === closing) this.closing = null;
          resolve();
        };
        const timer = this.setTimer(finish, WAKE_DISARM_MS);
        if (conn) conn.bye = finish;
      });
      this.closing = closing;
      this.conn = conn; // dispose() may still hurry it
    }
    this.lastNote = '';
  }

  /** Try again after `ms`. */
  private later(why: string, ms: number): void {
    this.note(why, ms);
    this.clearTimer(this.retry);
    this.notNow = false;
    this.retry = this.setTimer(() => { this.retry = null; this.notNow = false; this.update(); }, ms);
  }

  /** Try again after a wait that doubles with every failure in a row. */
  private backoff(why: string): void {
    this.later(why, Math.min(WAKE_RETRY_MAX_MS, WAKE_RETRY_MS * 2 ** Math.min(this.fails++, 10)));
  }

  /**
   * Change state, with its bound: starting and handed give up after theirs and arm again. `text`
   * is the one line that says so, with the change folded in ("Wake: armed · arming → armed"); null
   * leaves it for the next line (retries that only repeat a reason already logged stay quiet, and
   * the change shows up once they recover).
   */
  private setState(next: State, text: string | null): void {
    const from = this.state;
    if (next !== from) {
      this.state = next;
      this.unloggedFrom ??= from;
      this.clearTimer(this.bound);
      this.bound = null;
      if (next === 'starting') this.bound = this.setTimer(() => this.overdue('took too long to start'), WAKE_START_MAX_MS);
      if (next === 'handed') this.bound = this.setTimer(() => this.overdue('the ask it led to never ended'), WAKE_HANDED_MAX_MS);
      if (next === 'armed') { this.busyRun = 0; this.busySeen = false; this.probedAt = this.now(); }
    }
    if (text !== null) this.say(text);
  }

  /** One line, with the change of state since the last line, if any. */
  private say(text: string): void {
    const from = this.unloggedFrom;
    this.unloggedFrom = null;
    this.deps.log(`Wake: ${text}${from !== null && from !== this.state ? ` · ${from} → ${this.state}` : ''}`);
  }

  /** A state outlived its bound: close everything (the microphone first) and try again. */
  private overdue(why: string): void {
    this.bound = null;
    this.drop();
    this.backoff(why);
  }

  /**
   * Armed: ask her ping on its own connection. Her heartbeat says the connection lives, not that
   * she still listens on it: an ask from elsewhere (busy, then free) may have left her wake
   * session ignoring her name, so it is started afresh; without `wake` it ends. Busy twice in a
   * row: nothing is streamed to a detector that ignores us; disarmed, and armed again on the backoff.
   */
  private async probe(): Promise<void> {
    this.probedAt = this.now();
    const gen = this.gen;
    const pong = await this.deps.ping().catch(() => null);
    if (gen !== this.gen || this.state !== 'armed') return;
    if (!pong) return; // gone altogether: the heartbeat watchdog sees to that
    if (!pong.caps.includes('wake')) {
      this.disarm('this Nod.ie has no wake word');
      return this.later('this Nod.ie has no wake word', WAKE_UNAVAILABLE_MS);
    }
    if (pong.busy) {
      this.busySeen = true;
      if (++this.busyRun < 2) return;
      this.disarm('Nod.ie is busy with another ask');
      return this.backoff('Nod.ie is busy with another ask');
    }
    this.busyRun = 0;
    if (!this.busySeen) return;
    this.disarm('Nod.ie was busy with another ask');
    this.update();
  }

  /** Not armed, now idle: one line per reason, however often it repeats. */
  private note(why: string, ms?: number): void {
    const repeat = why === this.lastNote;
    this.lastNote = why;
    this.setState('idle', repeat ? null : `not armed (${why})${ms ? `, trying again in ${Math.round(ms / 1000)} s` : ''}`);
  }
}
