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
 * - The microphone runs only while listening, unless barging (below). Nothing she hears or says
 *   is logged: states, codes and lengths only. Her answer, with what she heard, goes to
 *   `transcript` (voice-transcripts.ts), which keeps it on this PC only when `voice_transcripts` is on.
 * - What was paused plays again after her answer, unless she changed the screen (`action` of kind
 *   "sofa", done or to be confirmed) or a control command did meanwhile (`screenChanged()`).
 *   Asked to pause or play (`action` "media"), nothing is ever played again by the bar: what she
 *   did stands. Music paused behind (`pauseWhenLeft = false`, media-hold.ts) has its own rule:
 *   it plays again unless she paused or played something, or an app was opened or switched to
 *   (so it doesn't play under the new app); going Home or other actions don't keep it paused. Such an answer is `quiet` (never spoken): its word shows briefly, without the
 *   "not spoken" hint.
 * - Her spoken answer invites a reply ("…Want me to check now?"), or she said a quiet "Yes?" to
 *   a bare "Hey Nodie" (`prompt`; voice-follow-up.ts): once her
 *   result has come (she sends it after she has finished speaking) and a moment more, a new ask
 *   listens for the answer, as Record would, with "Listening for your answer…" on the bar. What
 *   was paused stays paused across the turns. No speech within FOLLOW_UP_WAIT_MS (or her
 *   `no-speech`) ends it quietly; at most FOLLOW_UP_MAX in a row. Back, Home and a lock cancel it.
 *   `idle()` (the wake word arming again) is told only when the whole conversation is over.
 * - Barge-in, with a Nod.ie whose `ping` offers `barge`: the ask's header (or, for "Hey Nodie", the
 *   wake request: voice-wake.ts) says `barge: true`, and the microphone keeps streaming to her
 *   while she thinks and speaks, so "stop" or "Hey Nodie" can interrupt her (the dot shows for as
 *   long as it streams, glowing with it; the ask's own clocks bound it, VOICE_ASK_MS and then
 *   VOICE_SPEAK_MS). She ends such a turn with one result that has `interrupted`: "wake" listens
 *   again at once (a follow-up with no "Yes?" and no settling, reason "barge"; over an app and
 *   whatever `wake_word` says, since the user called her on purpose), with what was paused still
 *   paused; anything else ("stop") ends it, takes the bar down and plays again what was paused.
 *   On an ask that did not ask for barge-in, `interrupted` is ignored. Refused (`invalid`, before
 *   she has heard the end) although offered, on either path: not sent again on either until
 *   Sofa restarts. Without `barge` in her ping, nothing of this changes anything.
 */
import type { VoiceBarView } from '@shared/types';
import { AudioChunker, jsonFrame, type VoiceMessage } from './voice-frames';
import { LevelThrottle, MicLevel } from './mic-level';
import type { VoiceTranscriptEntry, VoiceTranscriptSource } from './voice-transcripts';
import { FOLLOW_UP_GAP_MS, FOLLOW_UP_LOUD_READINGS, FOLLOW_UP_NO_SPEECH_MS, FOLLOW_UP_WAIT_LONG_MS, FOLLOW_UP_SETTLE_MS, FOLLOW_UP_SPEECH_LEVEL, FOLLOW_UP_WAIT_MS, followUpAllowed, followUpReason, type FollowUpContext, type FollowUpReason } from './voice-follow-up';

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
export interface VoiceHandover {
  link: VoiceLink; mic: VoiceMic; partials: boolean;
  /** Her wake request asked for barge-in: the microphone streams until the ask ends, not only while listening. */
  barge?: boolean;
}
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
  /** MediaHold.release: play again only what hold() paused, when `resume` (the music behind: `resumeBehind`). */
  release(resume: boolean, resumeBehind: boolean): Promise<unknown>;
  /** What Record did before the bar: Nod.ie's own talk key, or opening her. */
  fallback(): Promise<void> | void;
  /** Put the bar up, change it, or (null) take it down. */
  show(view: VoiceBarView | null): void;
  /** The small mic dot: on while a barge-in ask's microphone streams (the bar no longer says it is listening). */
  indicator?(on: boolean): void;
  /** How loud that microphone is, 0–1, for the dot's glow (as the wake word's): throttled, only while the dot is on. */
  micLevel?(value: number): void;
  /** Milliseconds, for throttling the dot's glow. */
  now?: () => number;
  /** Loudness 0–1 for the ring, about 30 times a second. */
  level(level: number): void;
  log(line: string): void;
  /** Her answer and what she heard, for the opt-in transcript: never the log. */
  transcript?(entry: VoiceTranscriptEntry): void;
  /** Before Record looks for her: whatever else has her socket and the microphone (the wake word) lets go. */
  clear?(): Promise<void>;
  /** An ask has ended (the bar may still show her answer): the wake word may listen again. */
  idle?(): void;
  /** `wake_word` and what is in front, for whether a follow-up may listen. Without it there are no follow-ups. */
  followUp?(): FollowUpContext;
  /** A follow-up begins: the conversation goes on (the wake word's bound on the ask it handed starts again). */
  continued?(): void;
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
/** Her `sofa` actions that open or switch to an app: the music behind stays paused after them. */
const APP_ACTIONS = new Set(['open', 'search', 'resume', 'watch', 'pip']);
const word = (value: unknown): string => (typeof value === 'string' && /^[a-z][a-z_-]{0,23}$/.test(value) ? value : '?');
const chars = (value: unknown): number => (typeof value === 'string' ? [...value].length : 0);
const level01 = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);
/** Her codes that mean a follow-up heard nothing: it ends quietly rather than with "Didn't catch that". */
const NOTHING_SAID = new Set(['no-speech', 'timeout']);

/**
 * A follow-up under way: why it listens; whether speech may have started (the wait is over) and
 * whether words were heard; loud readings in a row, and whether the microphone is still settling;
 * whether its end is logged.
 */
interface FollowUp { reason: FollowUpReason; speech: boolean; words: boolean; loud: number; settling: boolean; ended: boolean }

export class VoiceAsk {
  private state: State = 'idle';
  /** Goes up whenever what was going on stops: anything still arriving for the old number is dropped. */
  private gen = 0;
  private link: VoiceLink | null = null;
  private mic: VoiceMic | null = null;
  /** hold() was called and release() has not been. */
  private held = false;
  private changed = false;
  /** During the hold, a media action or an app opened or switched to: the music behind stays paused. */
  private musicStays = false;
  /** This Nod.ie sends the words so far while listening (`partials` in what she can do). */
  private partials = false;
  /** How this ask began: Record, her name, or a follow-up to her last answer. */
  private source: VoiceTranscriptSource = 'push';
  /** How the conversation began (Record or her name), whatever follow-ups came since. */
  private origin: 'push' | 'wake' = 'push';
  /** Follow-ups in a row in this conversation. */
  private followUps = 0;
  /** This ask is a follow-up (from her answer until it ends). */
  private following: FollowUp | null = null;
  /** Whether to play again what was paused when a follow-up ends without an answer: as her last result said. */
  private resumeAfter = true;
  /** The same, for the music behind. */
  private musicAfter = true;
  /** The moment between her result and the follow-up's microphone. */
  private gap: unknown = null;
  /** The follow-up's wait for speech to start, and how long it is (longer when she waits longer too). */
  private wait: unknown = null;
  private waitMs = FOLLOW_UP_WAIT_MS;
  /** This ask's header carried `noSpeechMs`. */
  private sentNoSpeech = false;
  /** She refused `noSpeechMs` (`invalid`) although her ping offered it: not sent again until Sofa restarts. */
  private noSpeechRefused = false;
  /** This ask asked for barge-in (its header, or the wake request it came from): its microphone streams until the ask ends, not only while listening. */
  private barging = false;
  /** This ask's own header carried `barge` (not a wake request's, which she had already accepted). */
  private askedBarge = false;
  /** She refused `barge` (`invalid`) although her ping offered it, on an ask or a wake request: not sent again until Sofa restarts. */
  private bargeRefused = false;
  /** The mic dot is on for this ask's microphone. */
  private dot = false;
  /** The follow-up's microphone has just opened: its loudness does not count yet. */
  private settle: unknown = null;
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
  /** Barge-in may be asked for (her ping must still offer it): she has not refused it. Shared with the wake word. */
  get bargeAllowed(): boolean { return !this.bargeRefused; }

  /** She refused `barge` (on an ask, or on the wake word's request): never asked for again until Sofa restarts. Logged once. */
  refuseBarge(): void {
    if (this.bargeRefused) return;
    this.bargeRefused = true;
    this.deps.log('Voice: Nod.ie refused barge; not sending it again');
  }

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
  cancel(reason: string, options: { resume?: boolean; resumeBehind?: boolean } = {}): boolean {
    if (this.state === 'idle') return false;
    const was = this.active;
    if (was) this.deps.log(`Voice: cancelled (${reason}) while ${this.state}`);
    this.endFollowUp('cancelled');
    const after = this.following ? this.afterFollowUp() : { resume: true, resumeBehind: true };
    this.end({ resume: options.resume ?? after.resume, resumeBehind: options.resumeBehind ?? options.resume ?? after.resumeBehind, view: null });
    return was;
  }

  /**
   * What is in front changed (an app opened from the remote or the control socket, Home): a
   * follow-up still waiting or listening stops at once if it may no longer listen there
   * ("home" mode with an app in front). One already heard carries on.
   */
  frontChanged(): void {
    if (!this.following || this.following.ended || (this.state !== 'starting' && this.state !== 'listening')) return;
    // After "Hey Nodie" while she spoke: the user called her on purpose, on a microphone open for this ask.
    if (this.following.reason === 'barge') return;
    const context = this.context();
    if (!context || followUpAllowed(this.origin, context)) return;
    this.cancel('an app is in front');
  }

  /**
   * A control command changed what is in front or screen-in-screen, or paused or played it: don't
   * play again what was paused in front. The music behind stays paused too for `app` (an app
   * opened or switched to) and `media` (pause or play); for `screen` (Home, closing a pair) it plays again.
   */
  screenChanged(how: 'screen' | 'app' | 'media' = 'screen'): void {
    if (!this.held) return;
    this.changed = true;
    if (how !== 'screen') this.musicStays = true;
  }

  /** An app was opened, from anywhere: the music behind stays paused rather than play under it. */
  appOpened(): void {
    if (this.held) this.musicStays = true;
  }

  /** How a follow-up that ends without an answer lets go: as her last result said, unless something changed since. */
  private afterFollowUp(): { resume: boolean; resumeBehind: boolean } {
    return { resume: this.resumeAfter && !this.changed, resumeBehind: this.musicAfter && !this.musicStays };
  }

  /** `follow`: a follow-up to her answer, not a Record press (which starts a conversation afresh). */
  private async start(again: boolean, follow = false): Promise<void> {
    const gen = ++this.gen;
    const stale = () => gen !== this.gen;
    this.clearTimer(this.hide);
    this.hide = null;
    if (!follow) this.conversation('push');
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
    if (!link && follow) {
      // She is gone, or still busy with the answer: no follow-up this time, and nothing to say about it.
      this.endFollowUp(`error: ${pong?.busy ? 'busy' : 'unavailable'}`);
      return this.end({ ...this.afterFollowUp(), view: null });
    }
    if (!link) {
      // Stopped to listen anew and she is gone or still busy: say so, rather than open her window.
      if (again) return this.fail(pong?.busy ? 'busy' : 'unavailable');
      this.deps.log(`Voice: ${!pong ? 'no voice service' : pong.busy ? 'Nod.ie is busy' : !pong.caps.includes('ask') ? 'no ask in this Nod.ie' : 'couldn’t connect'}, using the talk key`);
      this.end({ resume: true, view: null });
      return this.deps.fallback();
    }
    // After "Hey Nodie" while she spoke, the new ask began with her name, not with an answer to her.
    this.source = this.following?.reason === 'barge' ? 'wake' : follow ? 'follow-up' : 'push';
    // A follow-up is a push ask to her: the user is answering her question, so it needs no name.
    // Its first words may take a while: a longer wait for them, only from a Nod.ie that says (in
    // this ping) she takes one, since she refuses a header field she doesn't know.
    const longer = follow && !this.noSpeechRefused && pong!.caps.includes('noSpeechMs');
    this.sentNoSpeech = longer;
    this.waitMs = longer ? FOLLOW_UP_WAIT_LONG_MS : FOLLOW_UP_WAIT_MS;
    // Barge-in likewise only for a Nod.ie that offers it in this ping, and has not refused it.
    const barge = !this.bargeRefused && pong!.caps.includes('barge');
    this.barging = barge;
    this.askedBarge = barge;
    link.send(jsonFrame({ v: 1, type: 'ask', source: 'push', format: 's16le', rate: 16_000, channels: 1, ...(longer ? { noSpeechMs: FOLLOW_UP_NO_SPEECH_MS } : {}), ...(barge ? { barge: true } : {}) }));
    const chunker = new AudioChunker();
    const handle: { mic: VoiceMic | null } = { mic: null };
    const meter = new MicLevel();
    const throttle = new LevelThrottle();
    const now = this.deps.now ?? (() => performance.now());
    // The dot glows with the microphone, as the wake word's does: only while it is this ask's and on.
    const glow = (pcm: Buffer) => {
      if (!this.dot || !this.deps.micLevel || this.mic === null || this.mic !== handle.mic) return;
      const value = throttle.offer(meter.push(pcm), now());
      if (value !== null) try { this.deps.micLevel(value); } catch { /* the dot's business */ }
    };
    // With barge-in the microphone streams until the ask ends (stopMic): she listens for "stop" while she thinks and speaks.
    const streaming = () => this.state === 'listening' || (barge && this.mic !== null && this.mic === handle.mic);
    this.listen(link, pong!.caps.includes('partials'), () => (handle.mic = this.deps.mic(
      (pcm) => {
        if (stale() || !streaming()) return;
        for (const frame of chunker.push(pcm)) link.send(frame);
        glow(pcm);
      },
      () => {
        if (stale()) return;
        if (this.state === 'listening') return this.fail('mic');
        if (barge && this.mic !== null && this.mic === handle.mic) this.micGone();
      },
    )));
    // Barge-in: this microphone outlives the listening bar, so the dot says it is open.
    if (barge && !stale() && this.mic !== null && this.mic === handle.mic) this.indicate(true);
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
    this.conversation('wake');
    this.source = 'wake';
    // Her wake request is its header: barge-in as it asked (the wake word's microphone, and its dot), nothing else.
    this.barging = session.barge === true;
    this.askedBarge = false;
    this.sentNoSpeech = false;
    this.listen(session.link, session.partials, () => session.mic);
    return {
      message: (message) => { if (!stale()) this.onMessage(message); },
      closed: () => { if (!stale() && this.active) this.fail('closed'); },
      micStopped: () => {
        if (stale()) return;
        if (this.state === 'listening') return this.fail('mic');
        if (this.barging && this.mic !== null) this.micGone();
      },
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
      this.musicStays = false;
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
    if (this.following) {
      this.wait = this.setTimer(() => this.noAnswer(), this.waitMs);
      const following = this.following;
      if (following.settling) this.settle = this.setTimer(() => { this.settle = null; following.settling = false; }, FOLLOW_UP_SETTLE_MS);
    }
    this.heard();
  }

  /** A new conversation begins (Record, or her name): no follow-ups yet. */
  private conversation(origin: 'push' | 'wake'): void {
    this.origin = origin;
    this.followUps = 0;
    this.following = null;
  }

  /**
   * Her spoken answer invites a reply: keep what is paused paused, leave her answer up a moment
   * more, then listen again as Record would. The wake word stays off meanwhile (this is still active).
   * "barge": she stopped speaking for "Hey Nodie", and the user is already talking: listen at once,
   * with no settling (she is quiet already), wherever and whatever `wake_word` says (the user
   * called her on purpose, on a microphone open for this ask). Her name begins the conversation
   * afresh, so it does not count towards FOLLOW_UP_MAX.
   */
  private followUp(reason: FollowUpReason, after: { resume: boolean; resumeBehind: boolean }, view: VoiceBarView): void {
    const { resume, resumeBehind } = after;
    this.stop();
    if (reason === 'barge') this.followUps = 0;
    else this.followUps++;
    this.following = { reason, speech: false, words: false, loud: 0, settling: reason !== 'barge', ended: false };
    this.resumeAfter = resume;
    this.musicAfter = resumeBehind;
    this.state = 'starting';
    this.deps.level(0);
    this.deps.log(`Voice: follow-up listening (reason: ${reason})`);
    try { this.deps.continued?.(); } catch { /* the wake word's business, not the ask's */ }
    this.show(view);
    const gen = this.gen;
    this.gap = this.setTimer(() => {
      if (gen !== this.gen) return;
      this.gap = null;
      // What is in front or the setting may have changed in the moment since. Not for "Hey Nodie"
      // while she spoke: the user called her on purpose, over whatever is in front, whatever `wake_word` says.
      const context = this.context();
      if (!this.deps.enabled() || (reason !== 'barge' && (!context || !followUpAllowed(this.origin, context)))) {
        this.endFollowUp('cancelled');
        return this.end({ resume: resume && !this.changed, resumeBehind: resumeBehind && !this.musicStays, view: null });
      }
      void this.start(true, true);
    }, reason === 'barge' ? 0 : FOLLOW_UP_GAP_MS);
  }

  private context(): FollowUpContext | null {
    try { return this.deps.followUp?.() ?? null; } catch { return null; }
  }

  /** The follow-up has heard the start of an answer: no more waiting for one. */
  private speechStarted(): void {
    if (!this.following || this.following.speech) return;
    this.following.speech = true;
    this.clearTimer(this.wait);
    this.wait = null;
  }

  /** Nothing said in answer: end quietly, as if she had not asked. */
  private noAnswer(): void {
    this.wait = null;
    if (!this.following || this.state !== 'listening') return;
    this.endFollowUp('no speech');
    this.end({ ...this.afterFollowUp(), view: null });
  }

  /** The one line that says how a follow-up's listening ended. Once per follow-up. */
  private endFollowUp(how: 'no speech' | 'no speech after words' | 'heard' | 'cancelled' | 'mic failed' | `error: ${string}`): void {
    if (!this.following || this.following.ended) return;
    this.following.ended = true;
    this.deps.log(`Voice: follow-up ended (${how})`);
  }

  /** Record while listening: the speaker has finished. */
  private finishSpeaking(): void {
    this.link?.send(jsonFrame({ type: 'end' }));
    this.deps.log('Voice: end sent');
    this.toThinking('');
  }

  private listeningView(caption: string): VoiceBarView {
    // After "Hey Nodie" while she spoke it is a plain ask: no "Listening for your answer…".
    const label = !this.following || this.following.reason === 'barge' ? null : this.following.reason === 'prompt' ? 'prompt' as const : 'answer' as const;
    return { phase: 'listening', caption, ...(this.partials ? { live: true } : {}), ...(label ? { followUp: label } : {}) };
  }

  /** `caption`: what she heard, when she has said; until then the words so far stay up. */
  private toThinking(caption: string): void {
    this.endFollowUp('heard');
    this.clearTimer(this.wait);
    this.wait = null;
    if (!this.barging) this.stopMic();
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
        // Nobody pressed anything for a follow-up: she has her own conversation, so just stop.
        if (this.following) {
          this.endFollowUp('error: in-conversation');
          return this.end({ ...this.afterFollowUp(), view: null });
        }
        this.deps.log('Voice: Nod.ie is listening in her own window, using the talk key');
        this.end({ resume: true, view: null });
        void Promise.resolve().then(() => this.deps.fallback()).catch(() => undefined);
        return;
      }
      // A follow-up nobody answered: she heard nothing, so nothing is wrong.
      // Only words count against that: a loudness may have been the room.
      if (this.following && !this.following.words && this.state === 'listening' && NOTHING_SAID.has(word(message.code))) return this.noAnswer();
      // She refused a header field she offered: never again this session. With both sent, which
      // one is not said, so neither is sent again. A follow-up just ends; a Record ask listens
      // anew without it (her `invalid` comes for the header, before anything was said). Once she
      // has heard the end (thinking, speaking) an `invalid` is about something else: an ordinary failure.
      const early = this.state === 'starting' || this.state === 'listening';
      if (early && ((this.following && this.sentNoSpeech) || this.askedBarge) && word(message.code) === 'invalid') {
        if (this.following && this.sentNoSpeech) {
          this.noSpeechRefused = true;
          this.deps.log('Voice: follow-up: Nod.ie refused noSpeechMs; not sending it again');
        }
        if (this.askedBarge) this.refuseBarge();
        if (this.following) {
          this.endFollowUp('error: invalid');
          return this.end({ ...this.afterFollowUp(), view: null });
        }
        if (this.state === 'listening') {
          this.stop();
          void this.start(true);
          return;
        }
      }
      // Words were shown, yet she says no speech: hers to fix, so it is logged as such, but for
      // a follow-up nobody asked for it is still no reason to show "Didn't catch that".
      if (this.following && this.following.words && this.state === 'listening' && word(message.code) === 'no-speech') {
        this.endFollowUp('no speech after words');
        return this.end({ ...this.afterFollowUp(), view: null });
      }
      return this.fail(word(message.code));
    }
    if (message.type !== 'status') return;
    const caption = cleanCaption(message.caption);
    switch (message.state) {
      case 'listening': {
        if (this.state !== 'listening') return; // late: she has already moved on
        this.deps.level(level01(message.level));
        // A follow-up's answer may have begun: words, or a voice loud enough for long enough (live words can lag the voice).
        if (this.following) {
          const loud = !this.following.settling && level01(message.level) >= FOLLOW_UP_SPEECH_LEVEL;
          this.following.loud = loud ? this.following.loud + 1 : 0;
          if (this.partials && message.partial === true && caption !== '') this.following.words = true;
          if (this.following.words || this.following.loud >= FOLLOW_UP_LOUD_READINGS) this.speechStarted();
        }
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
          if (!this.barging) this.stopMic();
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
    // The music behind: plays again unless she paused or played, or opened or switched to an app.
    const opened = action?.kind === 'sofa' && APP_ACTIONS.has(word(action.action)) && (action.status === 'done' || action.status === 'confirm');
    const after = { resume, resumeBehind: !media && !opened && !this.musicStays };
    // She stopped speaking because she was interrupted (barge-in): "wake" for her name, anything else is "stop".
    // Only on an ask that asked for barge-in: otherwise the field means nothing, and the result is as ever.
    const interrupted = this.barging && message.interrupted ? (message.interrupted === 'wake' ? 'wake' as const : 'stop' as const) : null;
    this.deps.log(`Voice: result (heard ${chars(message.transcript)} chars, reply ${chars(message.reply)} chars, ${quiet ? 'quiet' : spoken ? 'spoken' : 'not spoken'}${
      action ? `, ${word(action.kind)} ${word(action.action)} ${word(action.status)}` : ''}${interrupted ? `, interrupted: ${interrupted}` : ''}${this.changed ? ', screen changed' : ''}) · ${
      interrupted === 'wake' ? 'listen again' : resume ? 'resume' : 'stay paused'}`);
    try {
      this.deps.transcript?.({
        source: this.source,
        heard: typeof message.transcript === 'string' ? message.transcript : '',
        reply: typeof message.reply === 'string' ? message.reply : '',
        flags: { spoken, quiet, resume, screenChanged: this.changed, ...(action ? { action: `${word(action.kind)} ${word(action.action)} ${word(action.status)}` } : {}), ...(interrupted ? { interrupted } : {}) },
      });
    } catch { /* the transcript's business, not the ask's */ }
    if (interrupted === 'stop') {
      this.deps.log('Voice: she stopped (you said stop)');
      return this.end({ ...after, view: null });
    }
    if (interrupted === 'wake') {
      this.deps.log('Voice: she stopped to listen (Hey Nodie)');
      return this.followUp('barge', after, { phase: 'listening', caption: '' });
    }
    if (!reply) return this.end({ ...after, view: null });
    const context = this.context();
    const why = context && followUpReason({
      origin: this.origin, chain: this.followUps, reply: message.reply, expectsReply: message.expectsReply,
      spoken, quiet, prompt: message.prompt === true, screenChanged: this.changed,
    }, context);
    if (why) return this.followUp(why, after, { phase: 'reply', caption: reply, ...(quiet || spoken ? {} : { silent: true }) });
    // Quiet on purpose ("Paused."): a moment, and no hint that she could not say it.
    if (quiet) return this.end({ ...after, view: { phase: 'reply', caption: reply }, ms: VOICE_QUIET_MS });
    // Said aloud: the words stay a moment. Not said (muted, no voice): they have to be read.
    const ms = spoken ? VOICE_REPLY_MS : Math.min(VOICE_UNSPOKEN_MAX_MS, VOICE_REPLY_MS + chars(reply) * VOICE_UNSPOKEN_MS_PER_CHAR);
    this.end({ ...after, view: { phase: 'reply', caption: reply, ...(spoken ? {} : { silent: true }) }, ms });
  }

  private fail(code: string): void {
    this.deps.log(`Voice: failed (${code}) while ${this.state}`);
    this.endFollowUp(code === 'mic' ? 'mic failed' : `error: ${code}`);
    this.end({ ...(this.following ? this.afterFollowUp() : { resume: true }), view: { phase: 'error', caption: voiceErrorText(code) }, ms: VOICE_ERROR_MS });
  }

  /** Stop the connection, the microphone and the clocks. What is playing stays paused. */
  private stop(): void {
    this.gen++;
    this.link?.close();
    this.link = null;
    this.stopMic();
    for (const timer of [this.silence, this.cap, this.hide, this.gap, this.wait, this.settle]) this.clearTimer(timer);
    this.silence = this.cap = this.hide = this.gap = this.wait = this.settle = null;
  }

  /** A barge-in ask's microphone ended by itself while she thinks or speaks: she can no longer be interrupted, but her answer still comes. */
  private micGone(): void {
    this.deps.log(`Voice: microphone stopped while ${this.state}`);
    this.stopMic();
  }

  private stopMic(): void {
    this.mic?.stop();
    this.mic = null;
    this.indicate(false);
  }

  private indicate(on: boolean): void {
    if (this.dot === on) return;
    this.dot = on;
    try { this.deps.indicator?.(on); } catch { /* the dot's business, not the ask's */ }
  }

  /** The ask is over: let go of what was paused, and leave `view` up for `ms` (or nothing). */
  /** `resumeBehind`: for the music paused behind; the same as `resume` when not given. */
  private end(how: { resume: boolean; resumeBehind?: boolean; view: VoiceBarView | null; ms?: number }): void {
    this.stop();
    this.endFollowUp('cancelled'); // a path that has not said how itself
    this.following = null;
    if (this.held) {
      this.held = false;
      this.changed = false;
      this.musicStays = false;
      void this.deps.release(how.resume, how.resumeBehind ?? how.resume).catch(() => undefined);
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
