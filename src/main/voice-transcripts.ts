/**
 * Voice transcripts: an opt-in, short-lived record of what Nod.ie heard and what she replied,
 * so the owner can check it afterwards (`voice_transcripts` in config.toml, or Settings → Hey
 * Nodie). Off by default.
 *
 * File: $XDG_STATE_HOME/sofa-launcher/voice-transcripts.jsonl (~/.local/state when that is unset
 * or not absolute); directory 0700, file 0600. One JSON line per answer:
 * `{"at": ISO time, "source": "wake"|"push"|"follow-up", "heard": ..., "reply": ..., "flags": {...}}`.
 * Lines older than the retention are dropped on startup, on each write and every hour, by
 * replacing the file in one step (temp file + rename, 0600). Switched off, the file is deleted.
 *
 * Local only: nothing here goes over the network, to a renderer, or into the log. The log gets
 * paths, error codes and counts, never a word of what was said.
 */
import { appendFileSync, chmodSync, lstatSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { ensurePrivateDir, NOW_PLAYING_DIR, writeReportFile } from './now-playing';

export { MAX_TRANSCRIPT_HOURS, MIN_TRANSCRIPT_HOURS, parseVoiceTranscripts } from './config';

export const VOICE_TRANSCRIPTS_FILE = 'voice-transcripts.jsonl';
/** Each of heard and reply is cut to this many characters. */
export const MAX_TRANSCRIPT_TEXT = 2000;
/** More lines than this (a week of constant talking): the oldest go. */
export const MAX_TRANSCRIPT_LINES = 5000;
const PRUNE_EVERY_MS = 60 * 60_000;
const HOUR_MS = 60 * 60_000;

/** How the ask began: her name, Record, or answering her question (voice-follow-up.ts). */
export type VoiceTranscriptSource = 'wake' | 'push' | 'follow-up';

export interface VoiceTranscriptFlags {
  spoken: boolean;
  quiet: boolean;
  resume: boolean;
  screenChanged: boolean;
  /** Her action, as the log already names it ("sofa media done"); words only, never free text. */
  action?: string;
  /** She stopped speaking because she was interrupted (barge-in): for "stop", or for "Hey Nodie". */
  interrupted?: 'stop' | 'wake';
}

export interface VoiceTranscriptEntry {
  source: VoiceTranscriptSource;
  heard: string;
  reply: string;
  flags: VoiceTranscriptFlags;
}

export interface VoiceTranscriptLine extends VoiceTranscriptEntry { at: string }

/** Where transcripts are kept. */
export function voiceTranscriptsPath(env: Record<string, string | undefined> = process.env, home: string = homedir()): string {
  const state = env.XDG_STATE_HOME;
  const base = state && isAbsolute(state) && !state.includes('\0') ? state : join(home, '.local', 'state');
  return join(base, NOW_PLAYING_DIR, VOICE_TRANSCRIPTS_FILE);
}

/** One line of text: whitespace collapsed, control and invisible characters gone, cut to length. */
function plain(text: unknown): string {
  if (typeof text !== 'string') return '';
  const clean = [...text.replace(/\s+/gu, ' ').replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, '').trim()];
  return clean.length <= MAX_TRANSCRIPT_TEXT ? clean.join('') : `${clean.slice(0, MAX_TRANSCRIPT_TEXT - 1).join('')}…`;
}

const actionWords = (value: unknown): string | undefined => (typeof value === 'string' && /^[a-z?][a-z_ ?-]{0,80}$/.test(value) ? value : undefined);

/** When a stored line was written, or NaN when it is not a line of ours. */
function lineTime(line: string): number {
  try {
    const data = JSON.parse(line) as { at?: unknown } | null;
    return data && typeof data === 'object' && typeof data.at === 'string' ? Date.parse(data.at) : Number.NaN;
  } catch { return Number.NaN; }
}

export interface VoiceTranscriptsOptions {
  /** The retention in hours, or null when off (`voice_transcripts`; asked each time, so a reload takes effect by itself). */
  hours: () => number | null;
  /** Demo, screenshot and self-check runs: nothing is read, kept or deleted. */
  demo?: boolean;
  env?: Record<string, string | undefined>;
  home?: string;
  now?: () => number;
  log?: (line: string) => void;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (timer: unknown) => void;
}

export class VoiceTranscripts {
  private readonly file: string;
  private readonly now: () => number;
  private timer: unknown = null;
  private failing = new Set<string>();

  constructor(private readonly opts: VoiceTranscriptsOptions) {
    this.file = voiceTranscriptsPath(opts.env, opts.home);
    this.now = opts.now ?? Date.now;
  }

  /** The file being kept, or null in demo mode. */
  get path(): string | null { return this.opts.demo ? null : this.file; }

  private hours(): number | null {
    try { return this.opts.hours(); } catch { return null; }
  }

  private log(line: string): void {
    try { (this.opts.log ?? console.log)(line); } catch { /* logging must not break the launcher */ }
  }

  /** Say what went wrong once, not every time. Only ever a path and an error code: never what was said. */
  private report(kind: string, problem: string | null): void {
    if (!problem) { this.failing.delete(kind); return; }
    if (this.failing.has(kind)) return;
    this.failing.add(kind);
    this.log(`VoiceTranscripts: ${problem}`);
  }

  private code(e: unknown): string { return (e as NodeJS.ErrnoException)?.code ?? 'error'; }

  /** Startup: tidy now (prune, or delete when off) and every hour after. */
  start(): void {
    if (this.opts.demo || this.timer) return;
    this.apply();
    const every = this.opts.setInterval ?? ((fn, ms) => { const t = setInterval(fn, ms); t.unref?.(); return t; });
    this.timer = every(() => this.apply(), PRUNE_EVERY_MS);
  }

  dispose(): void {
    if (!this.timer) return;
    (this.opts.clearInterval ?? ((t) => clearInterval(t as NodeJS.Timeout)))(this.timer);
    this.timer = null;
  }

  /** The setting as it is now: off deletes the file, on drops what is older than the retention. */
  apply(): void {
    if (this.opts.demo) return;
    const hours = this.hours();
    if (hours === null) return this.remove();
    this.prune(hours);
  }

  /** Keep one answer, when switched on. */
  record(entry: VoiceTranscriptEntry): void {
    if (this.opts.demo) return;
    const hours = this.hours();
    if (hours === null) return this.remove();
    const action = actionWords(entry.flags.action);
    const interrupted = entry.flags.interrupted === 'stop' || entry.flags.interrupted === 'wake' ? entry.flags.interrupted : undefined;
    const line: VoiceTranscriptLine = {
      at: new Date(this.now()).toISOString(),
      source: entry.source === 'wake' || entry.source === 'follow-up' ? entry.source : 'push',
      heard: plain(entry.heard),
      reply: plain(entry.reply),
      flags: { spoken: !!entry.flags.spoken, quiet: !!entry.flags.quiet, resume: !!entry.flags.resume, screenChanged: !!entry.flags.screenChanged, ...(action ? { action } : {}), ...(interrupted ? { interrupted } : {}) },
    };
    try {
      ensurePrivateDir(dirname(this.file), true);
      appendFileSync(this.file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
      // A file made by someone else, or before, is made private too.
      if ((lstatSync(this.file).mode & 0o777) !== 0o600) chmodSync(this.file, 0o600);
      this.report('write', null);
    } catch (e) {
      this.report('write', `${this.file} could not be written (${this.code(e)})`);
      return;
    }
    this.prune(hours);
  }

  /** Drop lines older than `hours` (and any line that is not ours), replacing the file in one step. */
  private prune(hours: number): void {
    let text: string;
    try {
      const stat = lstatSync(this.file);
      if (!stat.isFile() || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) throw Object.assign(new Error('not ours'), { code: 'ENOTOURS' });
      text = readFileSync(this.file, 'utf8');
    } catch (e) {
      if (this.code(e) !== 'ENOENT') this.report('read', `${this.file} could not be read (${this.code(e)})`);
      return;
    }
    this.report('read', null);
    const cutoff = this.now() - hours * HOUR_MS;
    const lines = text.split('\n').filter((line) => line !== '');
    let kept = lines.filter((line) => { const at = lineTime(line); return Number.isFinite(at) && at >= cutoff; });
    if (kept.length > MAX_TRANSCRIPT_LINES) kept = kept.slice(-MAX_TRANSCRIPT_LINES);
    if (kept.length === lines.length) return;
    try {
      writeReportFile(this.file, kept.length ? `${kept.join('\n')}\n` : '', true);
      this.report('prune', null);
    } catch (e) {
      this.report('prune', `${this.file} could not be pruned (${this.code(e)})`);
    }
  }

  /** Off: the file goes. */
  private remove(): void {
    try {
      rmSync(this.file, { force: true });
      this.report('remove', null);
    } catch (e) {
      this.report('remove', `${this.file} could not be deleted (${this.code(e)})`);
    }
  }
}
