import { execFile } from 'node:child_process';
import { DICTATION_PORT, dictationServiceTrust, type ServiceTrust } from './dictation-trust';

/** Send literal text over stdin, keeping passwords out of process arguments. */
export function typeText(text: unknown): Promise<void> {
  if (typeof text !== 'string' || text.length > 2000 || /[\x00-\x08\x0b-\x1f\x7f]/.test(text)) {
    return Promise.reject(new Error('Invalid text (maximum 2000 characters)'));
  }
  return new Promise((resolve, reject) => {
    const child = execFile('xdotool', ['type', '--clearmodifiers', '--delay', '5', '--file', '-'], { timeout: 15000 },
      (error) => error ? reject(new Error('Could not type into the app')) : resolve());
    child.stdin?.on('error', () => {});
    child.stdin?.end(text);
  });
}

/** Press Enter in the app in front (after typeText), so a search starts without another step. */
export function pressEnter(): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('xdotool', ['key', '--clearmodifiers', 'Return'], { timeout: 2000 },
      (error) => error ? reject(new Error('Could not press Enter in the app')) : resolve());
  });
}

/**
 * Speech recognition writes sentences ("Snowden, NSA, encryption, pull."); a search box wants
 * words. Drops commas and full stops that end a word and any sentence punctuation at the end,
 * and keeps what belongs to a word: apostrophes, hyphens, "AC/DC", "3.5", "1,000", "&".
 */
export function tidyDictation(text: string): string {
  return text.replace(/[.,…]+(?=\s|$)/g, '').replace(/[\s.,!?;:…]+$/, '').replace(/\s+/g, ' ').trim();
}

export const DICTATION_UNTRUSTED = 'Dictation service isn’t trusted';

export interface TranscribeOptions {
  /** `dictation_service_uid`: the account the speech service runs as, when it is not a system one. */
  serviceUid?: number;
  /** Who is listening on the speech port now (dictation-trust.ts). */
  trust?: () => Promise<ServiceTrust>;
  log?: (line: string) => void;
  toast?: (text: string) => void;
  /** Give up on the service when this aborts (as well as after its 30 s). */
  signal?: AbortSignal;
  /** The recording's name, for its format: the keyboard's is WebM. */
  filename?: 'speech.webm' | 'speech.wav';
}

/**
 * Uses the local Whisper speech recognition service, and only while the socket it listens on
 * belongs to a trusted account: checked before the recording is sent, and again before the words
 * are used (the listener may have changed hands in between). Words from a listener that fails
 * either look are thrown away here, so they can never be typed or searched for.
 */
export async function transcribe(audio: unknown, options: TranscribeOptions = {}): Promise<string> {
  if (!(audio instanceof Uint8Array) || audio.byteLength < 100 || audio.byteLength > 5 * 1024 * 1024) {
    throw new Error('Invalid recording (maximum 5 MB)');
  }
  const look = options.trust ?? (() => dictationServiceTrust(options.serviceUid));
  const check = async (when: string): Promise<void> => {
    const trust = await look().catch((): ServiceTrust => ({ ok: false, reason: 'unreadable' }));
    if (trust.ok) return;
    if (trust.reason === 'absent') {
      options.log?.(`Dictation: nothing is listening on 127.0.0.1:${DICTATION_PORT} (${when})`);
      throw new Error('Local speech recognition is unavailable');
    }
    options.log?.(`Dictation: refused (${when}): ${trust.reason === 'untrusted'
      ? `127.0.0.1:${DICTATION_PORT} belongs to uid ${trust.uid}, not a trusted account (dictation_service_uid names the service’s account)`
      : 'the listening sockets could not be read'}`);
    options.toast?.(DICTATION_UNTRUSTED);
    throw new Error(DICTATION_UNTRUSTED);
  };
  await check('before sending');
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(audio)]), options.filename ?? 'speech.webm');
  form.append('model', 'Systran/faster-whisper-tiny.en');
  form.append('language', 'en');
  const result = await fetch(`http://127.0.0.1:${DICTATION_PORT}/v1/audio/transcriptions`, {
    method: 'POST', body: form, signal: AbortSignal.any([AbortSignal.timeout(30000), ...(options.signal ? [options.signal] : [])]), redirect: 'error',
  });
  await check('before using the answer');
  if (!result.ok) throw new Error('Local speech recognition is unavailable');
  const data = await result.json() as { text?: unknown };
  if (typeof data.text !== 'string' || data.text.length > 2000) throw new Error('Invalid transcription');
  return tidyDictation(data.text);
}
