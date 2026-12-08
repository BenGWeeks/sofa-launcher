/**
 * A conversation, not a string of commands: when Nod.ie's spoken answer invites a reply ("There
 * are 412 films. Want me to check what's new?"), Sofa listens for the answer without her name,
 * as if Record had been pressed again. This file is the rules only: whether an answer invites a
 * reply, and whether a follow-up may listen now. voice-ask.ts runs it.
 *
 * - "Hey Nodie" and then a pause: she answers a quiet "Yes?" (`prompt` in her result), and the
 *   user is about to speak. That always listens (reason "prompt"), quiet and unspoken as it is.
 * - She says so (`expectsReply` in her result): that decides, either way.
 * - Otherwise her reply's last sentence ends with "?" (closing quotes, brackets and spaces aside).
 * - Otherwise never after an answer that was not spoken (muted, no voice) or was quiet ("Paused."),
 *   nor when the screen changed during the turn; never with `wake_word = "off"` unless the
 *   conversation began with Record, nor over an app in "home" mode; and at most
 *   FOLLOW_UP_MAX follow-ups in a row, then back to the wake word.
 */
import type { WakeWord } from '@shared/types';

/** Follow-ups in a row, after which it is back to "Hey Nodie" (or Record). */
export const FOLLOW_UP_MAX = 3;
/** No speech within this long of the microphone opening: the follow-up ends quietly. */
export const FOLLOW_UP_WAIT_MS = 6000;
/**
 * A Nod.ie that offers `noSpeechMs` (in her `ping` caps) is asked, on follow-ups only, to wait this
 * long for the first speech instead of her usual 4 s: people take a moment to answer a question.
 */
export const FOLLOW_UP_NO_SPEECH_MS = 8000;
/** Sofa's own wait for speech when she waits FOLLOW_UP_NO_SPEECH_MS: a little beyond hers, so hers decides. */
export const FOLLOW_UP_WAIT_LONG_MS = 9000;
/** Her result comes once she has finished speaking; this much more lets the room (and the echo canceller) settle. */
export const FOLLOW_UP_GAP_MS = 300;
/**
 * The microphone's loudness (0–1, as she reports it while listening) at or above which, in
 * FOLLOW_UP_LOUD_READINGS readings in a row and not within FOLLOW_UP_SETTLE_MS of the microphone
 * opening, speech may have started. With or without live words, that only stops the
 * FOLLOW_UP_WAIT_MS wait: her own `no-speech` still ends the follow-up quietly unless words came.
 */
export const FOLLOW_UP_SPEECH_LEVEL = 0.2;
/** Readings in a row at FOLLOW_UP_SPEECH_LEVEL or more, so one bump or click is not speech. */
export const FOLLOW_UP_LOUD_READINGS = 2;
/** Loudness in this long after the microphone opens is ignored (the room and the recorder settling). */
export const FOLLOW_UP_SETTLE_MS = 300;

/**
 * Why a follow-up listens: her "Yes?" after a bare "Hey Nodie", her `expectsReply`, or a reply that
 * ends with a question; or "barge": she stopped speaking because she heard "Hey Nodie" (her result's
 * `interrupted: "wake"`, voice-ask.ts), so it listens at once, with no "Yes?" and no chain limit.
 */
export type FollowUpReason = 'prompt' | 'flag' | 'question' | 'barge';

/** What is around the turn when it ends: the setting and what is in front. */
export interface FollowUpContext {
  wakeWord: WakeWord;
  inFront: 'home' | 'app';
}

/** The turn that has just ended with a result. */
export interface FollowUpTurn {
  /** How the conversation began: Record, or her name. */
  origin: 'push' | 'wake';
  /** Follow-ups already heard in a row. */
  chain: number;
  reply: unknown;
  /** Her `expectsReply`, as sent (only a boolean counts). */
  expectsReply: unknown;
  spoken: boolean;
  quiet: boolean;
  /** Her quiet "Yes?" after "Hey Nodie" with nothing after it (`prompt` in her result). */
  prompt: boolean;
  screenChanged: boolean;
}

/** Quotes, brackets and spaces that may close a sentence after its "?". */
const CLOSERS = /[\s"'“”‘’«»„‟‹›)\]]+$/u;

/** The reply's last sentence is a question: it ends with "?" once closing quotes and spaces are trimmed. */
export function endsWithQuestion(reply: unknown): boolean {
  if (typeof reply !== 'string') return false;
  const text = reply.replace(CLOSERS, '');
  return text.endsWith('?') || text.endsWith('？');
}

/** Whether her answer invites a reply, and why: her own flag first, then the question mark. */
export function invitesReply(reply: unknown, expectsReply: unknown): FollowUpReason | null {
  if (expectsReply === true) return 'flag';
  if (expectsReply === false) return null;
  return endsWithQuestion(reply) ? 'question' : null;
}

/** Whether the setting and what is in front allow a follow-up for a conversation that began with `origin`. */
export function followUpAllowed(origin: 'push' | 'wake', context: FollowUpContext): boolean {
  if (context.wakeWord === 'off' && origin !== 'push') return false;
  if (context.wakeWord === 'home' && context.inFront !== 'home') return false;
  return true;
}

/** Why to listen for an answer after this turn, or null not to. */
export function followUpReason(turn: FollowUpTurn, context: FollowUpContext): FollowUpReason | null {
  if (turn.chain >= FOLLOW_UP_MAX || turn.screenChanged) return null;
  if (!followUpAllowed(turn.origin, context)) return null;
  // "Hey Nodie" … "Yes?": the most natural follow-up of all, though she said it quietly.
  if (turn.prompt) return 'prompt';
  if (!turn.spoken || turn.quiet) return null;
  if (typeof turn.reply !== 'string' || !turn.reply.trim()) return null;
  return invitesReply(turn.reply, turn.expectsReply);
}
