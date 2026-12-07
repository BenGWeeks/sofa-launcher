/**
 * Watch history: the last things played in Sofa's apps, so the Nod.ie assistant can answer
 * "what was I watching?" and open one again (the `recent` and `resume` control commands).
 *
 * File: $XDG_STATE_HOME/sofa-launcher/watch-history.json (~/.local/state when that is unset or
 * not absolute); directory 0700, file 0600, replaced atomically. It holds, for each of the last
 * 50 items, the app, the title, when it started and was last seen playing, and for the YouTube
 * tile the video's id. Never an address, and a title is never written to the log.
 *
 * Fed by the now-playing reporter's readings of the media players (no second poller): an item
 * is kept once it has been playing for 30 seconds in all. `watch_history = false` stops the
 * recording and deletes the file. Everything here is best effort: nothing throws into the launcher.
 */
import { randomBytes } from 'node:crypto';
import { lstatSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { NOW_PLAYING_DIR, shareableText, writeReportFile, type PlayerReading } from './now-playing';
import { isYoutubeId } from './web-url';

export interface WatchItem {
  /** Opaque, and the same for as long as the item is in the list. */
  id: string;
  appId: string;
  appName: string;
  title: string;
  /** ISO times: when it was first seen playing, and last. */
  startedAt: string;
  lastSeenAt: string;
  /** The YouTube tile only: the video's id (never its address). */
  youtubeId?: string;
}

export const WATCH_HISTORY_FILE = 'watch-history.json';
export const MAX_ITEMS = 50;
/** How long something must have been playing, in all, before it is kept. */
export const PLAYED_MS = 30_000;
/** The longest stretch one reading counts for: a suspended PC has not been playing all night. */
const MAX_STEP_MS = 15_000;
/** Something not seen for this long starts again from nothing. */
const FORGET_MS = 10 * 60_000;
const MAX_WATCHING = 16;
const MAX_FILE_BYTES = 256 * 1024;
const ITEM_ID = /^[0-9a-f]{12}$/;
const APP_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const isWatchItemId = (value: unknown): value is string => typeof value === 'string' && ITEM_ID.test(value);

/** Where the history is kept. */
export function watchHistoryPath(env: Record<string, string | undefined> = process.env, home: string = homedir()): string {
  const state = env.XDG_STATE_HOME;
  const base = state && isAbsolute(state) && !state.includes('\0') ? state : join(home, '.local', 'state');
  return join(base, NOW_PLAYING_DIR, WATCH_HISTORY_FILE);
}

const isoTime = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));

/** One stored item, or null if it is not one (a file someone edited is not trusted). */
function storedItem(value: unknown): WatchItem | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const title = shareableText(v.title);
  const appName = shareableText(v.appName);
  if (!isWatchItemId(v.id) || typeof v.appId !== 'string' || !APP_ID.test(v.appId) || !title || !appName || !isoTime(v.startedAt) || !isoTime(v.lastSeenAt)) return null;
  if (v.youtubeId !== undefined && !isYoutubeId(v.youtubeId)) return null;
  return { id: v.id, appId: v.appId, appName, title, startedAt: v.startedAt, lastSeenAt: v.lastSeenAt, ...(v.youtubeId ? { youtubeId: v.youtubeId } : {}) };
}

/** The file's items; throws if the text is not a watch history. */
export function parseWatchHistory(text: string): WatchItem[] {
  const data = JSON.parse(text) as { items?: unknown } | null;
  if (!data || typeof data !== 'object' || !Array.isArray(data.items)) throw new Error('not a watch history');
  const seen = new Set<string>();
  const items: WatchItem[] = [];
  for (const raw of data.items) {
    const item = storedItem(raw);
    if (item && !seen.has(item.id)) { seen.add(item.id); items.push(item); }
  }
  return newestFirst(items).slice(0, MAX_ITEMS);
}

const newestFirst = (items: WatchItem[]): WatchItem[] => [...items].sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt));

export interface WatchApp { id: string; name: string; type: string }

export interface WatchHistoryOptions {
  /** `watch_history` (asked every second, so a config reload takes effect by itself). */
  enabled: () => boolean;
  /** The Sofa app a player belongs to. */
  app: (id: string) => WatchApp | undefined;
  /** The YouTube tile: the only app a video id is kept for. */
  isYoutube: (id: string) => boolean;
  /** Demo, screenshot and self-check runs: nothing is read, kept or written. */
  demo?: boolean;
  env?: Record<string, string | undefined>;
  home?: string;
  log?: (line: string) => void;
  now?: () => number;
  /** How long a new item waits before the file is written (ms). */
  saveMs?: number;
  /** How long a "still playing" update waits (ms): the file is not rewritten every few seconds. */
  refreshMs?: number;
  newId?: () => string;
}

interface Watching {
  appId: string;
  title: string;
  youtubeId?: string;
  startedAt: number;
  seenAt: number;
  playedMs: number;
  wasPlaying: boolean;
  /** The history item this became, once played for long enough. */
  itemId?: string;
}

/** Apps whose players are never history: the assistant herself, and cameras. */
const excluded = (app: WatchApp): boolean => app.id === 'nodie' || app.type === 'camera';

export class WatchHistory {
  private readonly file: string;
  private readonly now: () => number;
  private items: WatchItem[] = [];
  private watching = new Map<string, Watching>();
  private observedAt: number | null = null;
  private loaded = false;
  private on = true;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private dueAt = Number.POSITIVE_INFINITY;
  private failing = new Set<string>();

  constructor(private readonly opts: WatchHistoryOptions) {
    this.file = watchHistoryPath(opts.env, opts.home);
    this.now = opts.now ?? Date.now;
  }

  /** The file being kept, or null in demo mode. */
  get path(): string | null { return this.opts.demo ? null : this.file; }

  private log(line: string): void {
    try { (this.opts.log ?? console.log)(line); } catch { /* logging must not break the launcher */ }
  }

  /** Say what went wrong once, not every time. Only ever a path and an error code: never a title. */
  private report(kind: string, problem: string | null): void {
    if (!problem) { this.failing.delete(kind); return; }
    if (this.failing.has(kind)) return;
    this.failing.add(kind);
    this.log(`WatchHistory: ${problem}`);
  }

  /**
   * Whether history is being kept. Asking is also how the setting is noticed: switched off,
   * what is remembered is dropped and the file deleted; switched on again, it starts empty.
   */
  active(): boolean {
    if (this.opts.demo) return false;
    let enabled = true;
    try { enabled = this.opts.enabled() !== false; } catch { /* keep going as before */ }
    if (!enabled) {
      if (this.on || !this.loaded) {
        this.on = false;
        this.loaded = true; // nothing is read while it is off, or after
        this.forget();
      }
      return false;
    }
    this.on = true;
    if (!this.loaded) this.load();
    return true;
  }

  private load(): void {
    this.loaded = true;
    try {
      const stat = lstatSync(this.file);
      const dir = lstatSync(dirname(this.file));
      const ours = (uid: number) => typeof process.getuid !== 'function' || uid === process.getuid();
      if (!dir.isDirectory() || !ours(dir.uid) || !stat.isFile() || !ours(stat.uid) || stat.size > MAX_FILE_BYTES) throw new Error('not ours');
      this.items = parseWatchHistory(readFileSync(this.file, 'utf8'));
    } catch (e) {
      this.items = [];
      // Not the error's own words: a JSON error quotes the file, and the file holds titles.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.report('read', `${this.file} could not be read as a watch history; starting empty`);
    }
  }

  /** Drop everything and delete the file. */
  private forget(): void {
    this.items = [];
    this.watching.clear();
    this.observedAt = null;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.dueAt = Number.POSITIVE_INFINITY;
    try {
      rmSync(this.file, { force: true });
      this.report('remove', null);
    } catch (e) {
      this.report('remove', `${this.file} could not be deleted (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
    }
  }

  /** "Clear watch history": forget everything now. What is playing must play another 30 s to return. */
  clear(): void {
    if (this.opts.demo) return;
    this.forget();
  }

  /**
   * What the media players say now (the now-playing reporter's reading, every 5 s). An item
   * that has been playing for PLAYED_MS in all is added, or its "last seen" moved on.
   */
  observe(readings: PlayerReading[]): void {
    if (!this.active()) return;
    const at = this.now();
    const step = this.observedAt === null ? 0 : Math.max(0, Math.min(at - this.observedAt, MAX_STEP_MS));
    this.observedAt = at;
    const seen = new Set<string>();
    for (const r of readings) {
      const app = r.appId ? this.opts.app(r.appId) : undefined;
      const title = shareableText(r.title);
      if (!app || excluded(app) || !title) continue;
      const youtubeId = isYoutubeId(r.youtubeId) && this.opts.isYoutube(app.id) ? r.youtubeId : undefined;
      const key = JSON.stringify([app.id, title, youtubeId ?? null]);
      if (seen.has(key)) continue; // a second player repeating the first
      const playing = r.state === 'playing';
      let w = this.watching.get(key);
      if (!w) {
        if (!playing) continue;
        w = { appId: app.id, title, youtubeId, startedAt: at, seenAt: at, playedMs: 0, wasPlaying: false };
        this.watching.set(key, w);
      }
      seen.add(key);
      w.seenAt = at;
      if (playing && w.wasPlaying) w.playedMs += step;
      w.wasPlaying = playing;
      if (playing && w.playedMs >= PLAYED_MS) this.record(w, app, at);
    }
    for (const [key, w] of this.watching) {
      if (seen.has(key)) continue;
      w.wasPlaying = false;
      if (at - w.seenAt > FORGET_MS) this.watching.delete(key);
    }
    while (this.watching.size > MAX_WATCHING) {
      const [oldest] = [...this.watching].sort((a, b) => a[1].seenAt - b[1].seenAt);
      this.watching.delete(oldest![0]);
    }
  }

  private record(w: Watching, app: WatchApp, at: number): void {
    const appName = shareableText(app.name) ?? app.id;
    const seenAt = new Date(at).toISOString();
    let item = w.itemId ? this.items.find((i) => i.id === w.itemId) : undefined;
    if (!item) {
      // The same thing again straight after itself is one item, not two.
      const [newest] = newestFirst(this.items);
      const same = newest && newest.appId === w.appId && newest.title === w.title && (!newest.youtubeId || !w.youtubeId || newest.youtubeId === w.youtubeId);
      if (same) item = newest;
    }
    if (item) {
      item.lastSeenAt = seenAt;
      item.appName = appName;
      if (w.youtubeId && !item.youtubeId) item.youtubeId = w.youtubeId;
      this.saveWithin(this.opts.refreshMs ?? 60_000);
    } else {
      item = {
        id: this.newId(), appId: w.appId, appName, title: w.title,
        startedAt: new Date(w.startedAt).toISOString(), lastSeenAt: seenAt, ...(w.youtubeId ? { youtubeId: w.youtubeId } : {}),
      };
      this.items = newestFirst([...this.items, item]).slice(0, MAX_ITEMS);
      this.saveWithin(this.opts.saveMs ?? 2000);
    }
    w.itemId = item.id;
  }

  private newId(): string {
    for (let i = 0; i < 8; i++) {
      const id = (this.opts.newId ?? (() => randomBytes(6).toString('hex')))();
      if (isWatchItemId(id) && !this.items.some((item) => item.id === id)) return id;
    }
    return randomBytes(6).toString('hex');
  }

  /** Write the file within `ms` (sooner, if a write is already due sooner). */
  private saveWithin(ms: number): void {
    const due = this.now() + ms;
    if (this.timer && this.dueAt <= due) return;
    clearTimeout(this.timer);
    this.dueAt = due;
    this.timer = setTimeout(() => this.save(), ms);
    this.timer.unref?.();
  }

  private save(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.dueAt = Number.POSITIVE_INFINITY;
    if (this.opts.demo || !this.on) return;
    try {
      writeReportFile(this.file, `${JSON.stringify({ version: 1, items: newestFirst(this.items) })}\n`, true);
      this.report('write', null);
    } catch (e) {
      this.report('write', `${this.file} could not be written (${(e as NodeJS.ErrnoException).code ?? 'the folder is not a private folder of ours'})`);
    }
  }

  /** On quit: write what is waiting to be written. */
  dispose(): void {
    if (this.timer) this.save();
  }

  /** Newest first; `appId` keeps one app's items. Empty when history is off. */
  recent(limit = 10, appId?: string): WatchItem[] {
    if (!this.active()) return [];
    return newestFirst(this.items).filter((i) => !appId || i.appId === appId).slice(0, Math.max(0, limit)).map((i) => ({ ...i }));
  }

  get(id: string): WatchItem | undefined {
    if (!this.active()) return undefined;
    const item = this.items.find((i) => i.id === id);
    return item ? { ...item } : undefined;
  }
}
