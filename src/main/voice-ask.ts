/**
 * Push-to-talk: the Record button asks Nod.ie over her voice socket (an `ask`), and a bar at the
 * top of the screen shows her listening, thinking and answering. This file is the rules only;
 * the socket, the microphone, the pause of what is playing and the bar are handed in (voice-io.ts
 * and index.ts), so every path here runs in tests with fakes.
 *
 * - Record with nothing going on: refuse on a locked screen; ask her socket (`ping`); without an
 *   answer that offers `ask` (or with her busy) do what Record did before (`fallback`). Otherwise
 *   pause what is playing, open the microphone and stream it to her.
 *   If she answers that her own window is listening (`in-conversation`), Record is her talk key.
 * - Record while listening: "I have finished" (`end`). She also hears the end herself.
 * - Record while she thinks or speaks: stop her (close the connection) and listen anew. What is
 *   playing stays paused across the two.
 * - "Hey Nodie" (voice-wake.ts): a connection on which she heard her name becomes an ask of the
 *   same kind, handed over with its microphone already open (`adopt`). From there everything
 *   below is the same as for Record.
 * - Back, Home, a lock: `cancel()`.
 * - While listening the bar shows the words so far, live, when her `ping` offers `partials`;
 *   otherwise "Listening…", and what she heard once she has it (thinking).
 * - The microphone runs only while listening. Nothing she hears or says is logged: states, codes
 *   and lengths only. Her answer, with what she heard, goes to `transcript` (voice-transcripts.ts),
 *   which keeps it on this PC only when `voice_transcripts` is on.
 * - What was paused plays again after her answer, unless she changed the screen (`action` of kind
 *   "sofa", done or to be confirmed) or a control command did meanwhile (`screenChanged()`).
 *   Asked to pause or play (`action` "media"), nothing is ever played again by the bar: what she
 *   did stands. Such an answer is `quiet` (never spoken): its word shows briefly, without the
 *   "not spoken" hint.
 */
import type { VoiceBarView } from '@shared/types';
import { AudioChunker, jsonFrame, type VoiceMessage } from './voice-frames';
import type { VoiceTranscriptEntry, VoiceTranscriptSource } from './voice-transcripts';

/** Nothing from her for this long while listening or thinking: give up. */
export const VOICE_SILENCE_MS = 2000;
/** Listening and thinking together. */
export const VOICE_ASK_MS = 60_000;
/** Her own bound on speaking is 120 s; this is only the backstop behind it. */
export const VOICE_SPEAK_MS = 125_000;
/** How long her answer stays up once she has finished saying it. */
export const VOICE_REPLY_MS = 6000;
/** An answer she could not say aloud has to be read: this much longer per character, up to the cap. */
export const VOICE_UNSPOKEN_MS_PER_CHAR = 50;
export const VOICE_UNSPOKEN_MAX_MS = 15_000;
export const VOICE_ERROR_MS = 2500;
/** A quiet answer ("Paused.") is one word, and never said aloud. */
export const VOICE_QUIET_MS = 2500;
export const MAX_CAPTION_CHARS = 280;
/** After stopping her, she may still be winding the old request up: ask again this often, this many times. */
const BUSY_RETRIES = 10;
const BUSY_RETRY_MS = 150;

export interface VoicePong { busy: boolean; caps: string[] }
export interface VoiceLink { send(frame: Buffer): void; close(): void }
export interface VoiceLinkHandlers {
  message(message: VoiceMessage): void;
  /** She closed the connection, it failed, or she sent something that is not a frame. Not called after close(). */
  closed(): void;
}
export interface VoiceMic { stop(): void }
/** A connection on which she heard "Hey Nodie", with the microphone that is streaming to it: voice-wake.ts. */
export interface VoiceHandover { link: VoiceLink; mic: VoiceMic; partials: boolean }
/** What the ask needs to be told about a connection it took over. */
export interface VoiceAdopted extends VoiceLinkHandlers {
  /** The microphone ended by itself. */
  micStopped(): void;
}

export interface VoiceAskDeps {
  /** `voice_bar` is on (and this is not a demo): otherwise Record does what it did before. */
  enabled(): boolean;
  /** Locked, at the login screen or leaving. A probe that fails must count as locked. */
  locked(): Promise<boolean>;
  /** Her answer to `ping`, or null when there is no socket or no answer in time. */
  ping(): Promise<VoicePong | null>;
  connect(handlers: VoiceLinkHandlers): Promise<VoiceLink | null>;
  /** Open the microphone: 16 kHz mono s16le in chunks of any size. `stopped` when it ends by itself. */
  mic(audio: (pcm: Buffer) => void, stopped: () => void): VoiceMic;
  /** Pause what is playing (MediaHold.hold). */
  hold(): Promise<unknown>;
  /** MediaHold.release: play again only what hold() paused, when `resume`. */
  release(resume: boolean): Promise<unknown>;
  /** What Record did before the bar: Nod.ie's own talk key, or opening her. */
  fallback(): Promise<void> | void;
  /** Put the bar up, change it, or (null) take it down. */
  show(view: VoiceBarView | null): void;
  /** Loudness 0–1 for the ring, about 30 times a second. */
  level(level: number): void;
  log(line: string): void;
  /** Her answer and what she heard, for the opt-in transcript: never the log. */
  transcript?(entry: VoiceTranscriptEntry): void;
  /** Before Record looks for her: whatever else has her socket and the microphone (the wake word) lets go. */
  clear?(): Promise<void>;
  /** An ask has ended (the bar may still show her answer): the wake word may listen again. */
  idle?(): void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  delay?: (ms: number) => Promise<void>;
}

type State = 'idle' | 'starting' | 'listening' | 'thinking' | 'speaking' | 'showing';

/** Plain text for the bar: one line of spaces, no control or invisible characters, cut at 280 characters. */
export function cleanCaption(text: unknown, keep: 'start' | 'end' = 'start'): string {
  if (typeof text !== 'string') return '';
  const clean = [...text.replace(/\s+/gu, ' ').replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, '').replace(/ {2,}/g, ' ').trim()];
  if (clean.length <= MAX_CAPTION_CHARS) return clean.join('');
  // Words still being heard: the newest are at the end.
  return keep === 'end' ? `…${clean.slice(1 - MAX_CAPTION_CHARS).join('').trimStart()}` : `${clean.slice(0, MAX_CAPTION_CHARS - 1).join('').trimEnd()}…`;
}

/** Sofa's own words for a failure: never hers, so nothing she sends is shown without being a caption. */
export function voiceErrorText(code: string): string {
  switch (code) {
    case 'busy': return 'Nod.ie is busy';
    case 'unavailable': return 'Nod.ie can’t listen right now';
    case 'mic': return 'Microphone unavailable';
    default: return 'Didn’t catch that';
  }
}

/** A word of hers that may go in the log: an action or status name, never free text. */
const word = (value: unknown): string => (typeof value === 'string' && /^[a-z][a-z_-]{0,23}$/.test(value) ? value : '?');
const chars = (value: unknown): number => (typeof value === 'string' ? [...value].length : 0);
const level01 = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);

export class VoiceAsk {
  private state: State = 'idle';
  /** Goes up whenever what was going on stops: anything still arriving for the old number is dropped. */
  private gen = 0;
  private link: VoiceLink | null = null;
  private mic: VoiceMic | null = null;
  /** hold() was called and release() has not been. */
  private held = false;
  private changed = false;
  /** This Nod.ie sends the words so far while listening (`partials` in what she can do). */
  private partials = false;
  /** How this ask began: Record, or her name. */
  private source: VoiceTranscriptSource = 'push';
  private view: VoiceBarView | null = null;
  private silence: unknown = null;
  private cap: unknown = null;
  private hide: unknown = null;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;
  private readonly delay: (ms: number) => Promise<void>;

  constructor(private readonly deps: VoiceAskDeps) {
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((timer) => clearTimeout(timer as NodeJS.Timeout));
    this.delay = deps.delay ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** An ask is under way (from the Record press until her result, an error or a cancel). */
  get active(): boolean { return this.state !== 'idle' && this.state !== 'showing'; }
  /** The bar is on screen: an ask, or her answer (or an error) still showing after one. */
  get visible(): boolean { return this.view !== null; }
  get phase(): State { return this.state; }

  /** The Record button. */
  async record(): Promise<void> {
    if (!this.deps.enabled()) {
      this.cancel('switched off');
      return this.deps.fallback();
    }
    switch (this.state) {
      case 'starting': return; // a second press while the first is still finding her
      case 'listening': return this.finishSpeaking();
      case 'thinking':
      case 'speaking':
        this.deps.log(`Voice: stopped while ${this.state}, listening anew`);
        this.stop();
        return this.start(true);
      default: return this.start(false);
    }
  }

  /**
   * Back, Home, a lock, quitting: stop at once. True when an ask was under way (Back is then
   * used up). An answer still showing is taken down too.
   */
  cancel(reason: string, options: { resume?: boolean } = {}): boolean {
    if (this.state === 'idle') return false;
    const was = this.active;
    if (was) this.deps.log(`Voice: cancelled (${reason}) while ${this.state}`);
    this.end({ resume: options.resume ?? true, view: null });
    return was;
  }

  /** A control command changed what is in front or screen-in-screen, or paused or played it: don't play again what was paused. */
  screenChanged(): void {
    if (this.held) this.changed = true;
  }

  private async start(again: boolean): Promise<void> {
    const gen = ++this.gen;
    const stale = () => gen !== this.gen;
    this.clearTimer(this.hide);
    this.hide = null;
    this.state = 'starting';
    await this.deps.clear?.().catch(() => undefined);
    if (stale()) return;
    // Fail closed: a lock that can't be read counts as locked.
    if (await this.deps.locked().catch(() => true)) {
      if (stale()) return;
      this.deps.log('Voice: refused (screen locked)');
      return this.end({ resume: false, view: null });
    }
    if (stale()) return;
    let pong = await this.deps.ping().catch(() => null);
    for (let tries = 0; again && pong?.busy && tries < BUSY_RETRIES && !stale(); tries++) {
      await this.delay(BUSY_RETRY_MS);
      if (stale()) return;
      pong = await this.deps.ping().catch(() => null);
    }
    if (stale()) return;
    const ready = !!pong && pong.caps.includes('ask') && !pong.busy;
    const link = ready ? await this.deps.connect({
      message: (message) => { if (!stale()) this.onMessage(message); },
      closed: () => { if (!stale() && this.active) this.fail('closed'); },
    }).catch(() => null) : null;
    if (stale()) return link?.close();
    if (!link) {
      // Stopped to listen anew and she is gone or still busy: say so, rather than open her window.
      if (again) return this.fail(pong?.busy ? 'busy' : 'unavailable');
      this.deps.log(`Voice: ${!pong ? 'no voice service' : pong.busy ? 'Nod.ie is busy' : !pong.caps.includes('ask') ? 'no ask in this Nod.ie' : 'couldn’t connect'}, using the talk key`);
      this.end({ resume: true, view: null });
      return this.deps.fallback();
    }
    this.source = 'push';
    link.send(jsonFrame({ v: 1, type: 'ask', source: 'push', format: 's16le', rate: 16_000, channels: 1 }));
    const chunker = new AudioChunker();
    this.listen(link, pong!.caps.includes('partials'), () => this.deps.mic(
      (pcm) => { if (!stale() && this.state === 'listening') for (const frame of chunker.push(pcm)) link.send(frame); },
      () => { if (!stale() && this.state === 'listening') this.fail('mic'); },
    ));
  }

  /**
   * "Hey Nodie": she heard her name on a connection that was waiting for it, and that connection
   * is now an ask. Its microphone is already streaming; from here it is this ask's to stop.
   * Returns where to send what arrives on the connection, or null when it can't be taken (an
   * ask is already under way, or the bar is off): the caller then closes it.
   */
  adopt(session: VoiceHandover): VoiceAdopted | null {
    if (this.active || !this.deps.enabled()) return null;
    const gen = ++this.gen;
    const stale = () => gen !== this.gen;
    this.clearTimer(this.hide);
    this.hide = null;
    this.source = 'wake';
    this.listen(session.link, session.partials, () => session.mic);
    return {
      message: (message) => { if (!stale()) this.onMessage(message); },
      closed: () => { if (!stale() && this.active) this.fail('closed'); },
      micStopped: () => { if (!stale() && this.state === 'listening') this.fail('mic'); },
    };
  }

  /** She is listening on `link`: pause what is playing, take the microphone, put the bar up and start the clocks. */
  private listen(link: VoiceLink, partials: boolean, mic: () => VoiceMic): void {
    this.link = link;
    this.partials = partials;
    this.state = 'listening';
    if (!this.held) {
      this.held = true;
      this.changed = false;
      void this.deps.hold().catch(() => undefined);
    }
    try {
      this.mic = mic();
    } catch {
      return this.fail('mic');
    }
    this.deps.log(`Voice: listening${this.partials ? ' (live words)' : ''}`);
    this.show(this.listeningView(''));
    this.cap = this.setTimer(() => this.fail('timeout'), VOICE_ASK_MS);
    this.heard();
  }

  /** Record while listening: the speaker has finished. */
  private finishSpeaking(): void {
    this.link?.send(jsonFrame({ type: 'end' }));
    this.deps.log('Voice: end sent');
    this.toThinking('');
  }

  private listeningView(caption: string): VoiceBarView {
    return { phase: 'listening', caption, ...(this.partials ? { live: true } : {}) };
  }

  /** `caption`: what she heard, when she has said; until then the words so far stay up. */
  private toThinking(caption: string): void {
    this.stopMic();
    this.state = 'thinking';
    this.deps.level(0);
    this.show({ phase: 'thinking', caption: caption || this.view?.caption || '' });
  }

  /** Something arrived from her: she has this long again to send the next thing. */
  private heard(): void {
    this.clearTimer(this.silence);
    this.silence = this.state === 'listening' || this.state === 'thinking' ? this.setTimer(() => this.fail('silent'), VOICE_SILENCE_MS) : null;
  }

  private onMessage(message: VoiceMessage): void {
    if (!this.active) return;
    this.heard();
    if (message.type === 'result') return this.done(message);
    if (message.type === 'error') {
      // Her own window is up with its microphone live: Record is then her talk key, as it always was.
      if (message.code === 'in-conversation') {
        this.deps.log('Voice: Nod.ie is listening in her own window, using the talk key');
        this.end({ resume: true, view: null });
        void Promise.resolve().then(() => this.deps.fallback()).catch(() => undefined);
        return;
      }
      return this.fail(word(message.code));
    }
    if (message.type !== 'status') return;
    const caption = cleanCaption(message.caption);
    switch (message.state) {
      case 'listening': {
        if (this.state !== 'listening') return; // late: she has already moved on
        this.deps.level(level01(message.level));
        // The words so far, about every 1.2 s, from a Nod.ie that offers them. Each replaces the last.
        if (!this.partials || message.partial !== true) return;
        const words = cleanCaption(message.caption, 'end');
        if (words && words !== this.view?.caption) this.show(this.listeningView(words));
        return;
      }
      case 'endpoint':
      case 'thinking':
        if (this.state === 'listening') {
          this.deps.log(`Voice: ${message.state === 'endpoint' ? 'she heard the end' : 'thinking'}`);
          this.toThinking(caption);
          this.heard();
        } else if (this.state === 'thinking' && caption && caption !== this.view?.caption) this.show({ phase: 'thinking', caption });
        return;
      case 'speaking':
        if (this.state !== 'speaking') {
          this.stopMic();
          this.state = 'speaking';
          this.deps.log(`Voice: speaking (${chars(caption)} chars)`);
          // Speaking has her own bound, outside the 60 s: only a long backstop from here.
          this.clearTimer(this.silence);
          this.silence = null;
          this.clearTimer(this.cap);
          this.cap = this.setTimer(() => this.fail('timeout'), VOICE_SPEAK_MS);
          this.show({ phase: 'speaking', caption });
        } else if (caption && caption !== this.view?.caption) this.show({ phase: 'speaking', caption });
        this.deps.level(level01(message.level));
        return;
      default: // idle, or a state from a newer Nod.ie
    }
  }

  private done(message: VoiceMessage): void {
    const reply = cleanCaption(message.reply);
    const spoken = message.spoken === true;
    const action = message.action && typeof message.action === 'object' ? message.action as { kind?: unknown; action?: unknown; status?: unknown } : null;
    // Pause or play was what she was asked for: whatever came of it, the bar plays nothing again.
    const media = action?.kind === 'sofa' && action.action === 'media';
    const acted = media || (action?.kind === 'sofa' && (action.status === 'done' || action.status === 'confirm'));
    const quiet = message.quiet === true;
    const resume = !acted && !this.changed;
    this.deps.log(`Voice: result (heard ${chars(message.transcript)} chars, reply ${chars(message.reply)} chars, ${quiet ? 'quiet' : spoken ? 'spoken' : 'not spoken'}${
      action ? `, ${word(action.kind)} ${word(action.action)} ${word(action.status)}` : ''}${this.changed ? ', screen changed' : ''}) · ${resume ? 'resume' : 'stay paused'}`);
    try {
      this.deps.transcript?.({
        source: this.source,
        heard: typeof message.transcript === 'string' ? message.transcript : '',
        reply: typeof message.reply === 'string' ? message.reply : '',
        flags: { spoken, quiet, resume, screenChanged: this.changed, ...(action ? { action: `${word(action.kind)} ${word(action.action)} ${word(action.status)}` } : {}) },
      });
    } catch { /* the transcript's business, not the ask's */ }
    if (!reply) return this.end({ resume, view: null });
    // Quiet on purpose ("Paused."): a moment, and no hint that she could not say it.
    if (quiet) return this.end({ resume, view: { phase: 'reply', caption: reply }, ms: VOICE_QUIET_MS });
    // Said aloud: the words stay a moment. Not said (muted, no voice): they have to be read.
    const ms = spoken ? VOICE_REPLY_MS : Math.min(VOICE_UNSPOKEN_MAX_MS, VOICE_REPLY_MS + chars(reply) * VOICE_UNSPOKEN_MS_PER_CHAR);
    this.end({ resume, view: { phase: 'reply', caption: reply, ...(spoken ? {} : { silent: true }) }, ms });
  }

  private fail(code: string): void {
    this.deps.log(`Voice: failed (${code}) while ${this.state}`);
    this.end({ resume: true, view: { phase: 'error', caption: voiceErrorText(code) }, ms: VOICE_ERROR_MS });
  }

  /** Stop the connection, the microphone and the clocks. What is playing stays paused. */
  private stop(): void {
    this.gen++;
    this.link?.close();
    this.link = null;
    this.stopMic();
    for (const timer of [this.silence, this.cap, this.hide]) this.clearTimer(timer);
    this.silence = this.cap = this.hide = null;
  }

  private stopMic(): void {
    this.mic?.stop();
    this.mic = null;
  }

  /** The ask is over: let go of what was paused, and leave `view` up for `ms` (or nothing). */
  private end(how: { resume: boolean; view: VoiceBarView | null; ms?: number }): void {
    this.stop();
    if (this.held) {
      this.held = false;
      this.changed = false;
      void this.deps.release(how.resume).catch(() => undefined);
    }
    this.deps.level(0);
    if (!how.view) {
      this.state = 'idle';
      this.show(null);
    } else {
      this.state = 'showing';
      this.show(how.view);
      const gen = this.gen;
      this.hide = this.setTimer(() => {
        if (gen !== this.gen) return;
        this.hide = null;
        this.state = 'idle';
        this.show(null);
      }, how.ms ?? VOICE_ERROR_MS);
    }
    try { this.deps.idle?.(); } catch { /* the wake word's business, not the ask's */ }
  }

  private show(view: VoiceBarView | null): void {
    if (!view && !this.view) return;
    this.view = view;
    this.deps.show(view);
  }
}
