/**
 * "Now playing": a small JSON report of what is on screen, for other programs of the same
 * login (the Nod.ie voice assistant answers "what's this?" from it).
 *
 * File: $XDG_RUNTIME_DIR/sofa-launcher/now-playing.json (directory 0700, file 0600, replaced
 * atomically). It holds the app in front, a screen-in-screen pair, and what the media players
 * (MPRIS, over D-Bus) say they are playing: titles, artists, albums and times only. Never an
 * address, a file path, artwork or a picture of the screen.
 *
 * Rewritten when something changes and at least every 20 s (readers treat a report older
 * than 90 s as stale); deleted on a clean quit and when `share_now_playing = false`.
 * Everything here is best effort: nothing throws into the launcher.
 */
import { chmodSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import type { PipState } from '@shared/types';
import type { ResolvedApp } from './config';
import {
  busNameMatchesFlatpak, defaultRunner, isSameOrDescendant, MPRIS_PREFIX, parseBusNames, parseFlatpakPs, parsePid, parseStringProperty, readPpid,
  type Runner,
} from './mpris';
import { youtubeVideoId } from './web-url';
import type { WindowManager } from './windows';

// ---- the report ------------------------------------------------------------

export interface AppRef { appId: string; name: string }
export type MediaState = 'playing' | 'paused' | 'stopped';

export interface MediaEntry {
  /** The Sofa app the player belongs to, when Sofa can tell. */
  appId: string | null;
  /** The MPRIS bus name after "org.mpris.MediaPlayer2." (e.g. "edge.instance3391"). */
  player: string;
  state: MediaState;
  title: string | null;
  artist: string | null;
  album: string | null;
  season: number | null;
  episode: number | null;
  positionSec: number | null;
  durationSec: number | null;
}

export interface NowPlaying {
  checkedAt: string;
  source: 'sofa-launcher';
  version: string;
  screen: 'home' | 'app';
  foreground: AppRef | null;
  pip: { base: AppRef; inset: AppRef; focused: 'base' | 'inset' } | null;
  media: MediaEntry[];
}

/** What a player said, before it is cleaned up for the report. */
export interface PlayerReading {
  appId: string | null;
  player: string;
  state: MediaState;
  title: string | null;
  artist: string | null;
  album: string | null;
  positionSec: number | null;
  durationSec: number | null;
  /** A YouTube video id, for the watch history only: never part of the report. */
  youtubeId?: string;
}

/** What is on screen, from the launcher's own state (no process is started to read it). */
export interface ScreenSnapshot {
  screen: 'home' | 'app';
  foreground: AppRef | null;
  pip: NowPlaying['pip'];
  /** Apps to try first when working out whose player is whose (not written to the file). */
  likely?: string[];
}

export interface NowPlayingInput extends ScreenSnapshot {
  version: string;
  now: Date;
  media: PlayerReading[];
}

export const MAX_STRING = 200;
export const MAX_MEDIA = 3;
export const MAX_BYTES = 4096;

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const URL_RE = /\b(?:[a-z][a-z0-9+.-]{1,15}:\/\/|www\.)\S*/gi;
/** A long unbroken run with a digit in it reads as a key or a token, not as a title. */
const TOKEN_RE = /(?<![A-Za-z0-9_+/=.~-])(?=[A-Za-z0-9_+/=.~-]*\d)[A-Za-z0-9_+/=.~-]{32,}(?![A-Za-z0-9_+/=.~-])/g;
const PATH_RE = /^(?:~?\/|[A-Za-z]:\\)\S/;

/** Control characters out, whitespace tidied, at most `max` characters; null when nothing is left. */
export function cleanText(value: unknown, max = MAX_STRING): string | null {
  if (typeof value !== 'string') return null;
  const tidy = value
    .replace(LONE_SURROGATE, '')
    .replace(/[\t\n\r\u2028\u2029]+/g, ' ')
    .replace(/\p{Cc}/gu, '')
    .replace(/ {2,}/g, ' ')
    .trim();
  const capped = [...tidy].slice(0, max).join('').trim();
  return capped || null;
}

/** The prefixes Sofa's browser extension puts on a window title for a moment (see home-request.ts, media-hold.ts). */
export const SOFA_MARKER_RE = /^\s*(?:\[sofa:[a-z0-9-]+\]\s*)+/i;

/**
 * A title, artist or album fit to share: as cleanText, and with nothing that could be an
 * address, a file path or a token. A value that is only that becomes null.
 */
export function shareableText(value: unknown, max = MAX_STRING): string | null {
  // A web app's title can briefly carry a note to Sofa ("[sofa:home] ", "[sofa:paused-…] "): never part of the title.
  const text = cleanText(typeof value === 'string' ? value.replace(SOFA_MARKER_RE, '') : value, 4000);
  if (!text || PATH_RE.test(text)) return null;
  return cleanText(text.replace(URL_RE, '').replace(TOKEN_RE, ''), max);
}

/**
 * Season and episode, only when the title says so in one unmistakable way:
 * "S2:E5", "S02E05", "Season 2 Episode 5", "Series 2: Episode 5".
 */
export function parseSeasonEpisode(title: string | null): { season: number; episode: number } | null {
  if (!title) return null;
  const found = new Set<string>();
  const patterns = [
    /(?<![A-Za-z0-9])S(\d{1,3}) ?[:.·-]? ?E(\d{1,4})(?![A-Za-z0-9])/gi,
    /(?<![A-Za-z0-9])(?:Season|Series) (\d{1,3})(?: ?[,:·|–—-] ?| )(?:Episode|Ep\.?) ?(\d{1,4})(?![A-Za-z0-9])/gi,
  ];
  for (const re of patterns) for (const m of title.matchAll(re)) found.add(`${Number(m[1])}:${Number(m[2])}`);
  if (found.size !== 1) return null;
  const [season, episode] = [...found][0]!.split(':').map(Number) as [number, number];
  return { season, episode };
}

const STATE_ORDER: Record<MediaState, number> = { playing: 0, paused: 1, stopped: 2 };

function seconds(value: number | null, allowZero: boolean): number | null {
  if (value === null || !Number.isFinite(value) || value < 0 || (!allowZero && value === 0)) return null;
  return Math.min(Math.round(value), 8_640_000);
}

function mediaEntry(r: PlayerReading, max: number): MediaEntry {
  const title = shareableText(r.title, max);
  const found = parseSeasonEpisode(title);
  return {
    appId: cleanText(r.appId, 64),
    player: cleanText(String(r.player).replace(/[^A-Za-z0-9._-]/g, ''), MAX_STRING) ?? 'unknown',
    state: STATE_ORDER[r.state] === undefined ? 'stopped' : r.state,
    title,
    artist: shareableText(r.artist, max),
    album: shareableText(r.album, max),
    season: found?.season ?? null,
    episode: found?.episode ?? null,
    positionSec: seconds(r.positionSec, true),
    durationSec: seconds(r.durationSec, false),
  };
}

const appRef = (a: AppRef | null): AppRef | null => {
  const appId = cleanText(a?.appId, 64);
  return appId ? { appId, name: cleanText(a?.name) ?? appId } : null;
};

/**
 * The report, from the launcher's state and the players' readings. Playing comes first,
 * then paused; among equals, the app in front. A stopped player with nothing to say is
 * left out, as is a second player repeating another (a desktop's browser integration).
 * Always at most MAX_BYTES of JSON: entries are dropped, then shortened, to fit.
 */
export function buildNowPlaying(input: NowPlayingInput): NowPlaying {
  const base = appRef(input.pip?.base ?? null);
  const inset = appRef(input.pip?.inset ?? null);
  const pip = input.pip && base && inset ? { base, inset, focused: input.pip.focused === 'inset' ? 'inset' as const : 'base' as const } : null;
  const screen = input.screen === 'home' ? 'home' : 'app';
  const foreground = screen === 'home' ? null : appRef(input.foreground);
  const front = [foreground?.appId, pip?.focused === 'inset' ? pip.inset.appId : pip?.base.appId, pip?.base.appId, pip?.inset.appId];
  const rank = (e: MediaEntry) => { const i = e.appId ? front.indexOf(e.appId) : -1; return i < 0 ? front.length : i; };
  const entries = (max: number): MediaEntry[] => {
    const seen = new Set<string>();
    return input.media
      .map((r) => mediaEntry(r, max))
      .filter((e) => e.state !== 'stopped' || e.title || e.artist || e.album)
      .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || rank(a) - rank(b) || Number(!a.appId) - Number(!b.appId))
      .filter((e) => {
        if (!e.title) return true;
        const key = JSON.stringify([e.state, e.title, e.artist, e.album]);
        return seen.has(key) ? false : (seen.add(key), true);
      })
      .slice(0, MAX_MEDIA);
  };
  const report = (media: MediaEntry[]): NowPlaying => ({
    checkedAt: input.now.toISOString(),
    source: 'sofa-launcher',
    version: cleanText(input.version, 40) ?? 'unknown',
    screen,
    foreground,
    pip,
    media,
  });
  const full = entries(MAX_STRING);
  for (let n = full.length; n > 0; n--) {
    const candidate = report(full.slice(0, n));
    if (byteSize(candidate) <= MAX_BYTES) return candidate;
  }
  for (const max of [100, 40]) {
    const candidate = report(entries(max).slice(0, 1));
    if (byteSize(candidate) <= MAX_BYTES) return candidate;
  }
  return report([]);
}

export const serialize = (report: NowPlaying): string => `${JSON.stringify(report)}\n`;
const byteSize = (report: NowPlaying): number => Buffer.byteLength(serialize(report), 'utf8');

/** The launcher's state as the report's screen, foreground and pair. */
export function screenSnapshot(state: {
  launcherInFront: boolean;
  /** AppManager.foreground: null on Home, while switching, and under the panel. */
  foregroundId: string | null;
  lastAppId: string | null;
  pip: PipState;
  app: (id: string) => { id: string; name: string } | undefined;
}): ScreenSnapshot {
  const ref = (id: string | null | undefined): AppRef | null => {
    const a = id ? state.app(id) : undefined;
    return a ? { appId: a.id, name: a.name } : null;
  };
  const base = ref(state.pip.baseId);
  const inset = ref(state.pip.insetId);
  // A pinned camera never takes the remote: the app underneath stays the one in front.
  const focused = state.pip.focused === 'inset' && !state.pip.pinned ? 'inset' : 'base';
  const pip = state.pip.active && base && inset ? { base, inset, focused } as const : null;
  const frontId = pip ? pip[pip.focused].appId : state.pip.active ? state.pip.baseId ?? state.lastAppId : state.foregroundId ?? state.lastAppId;
  const likely = [...new Set([frontId, state.pip.baseId, state.pip.insetId, state.lastAppId].filter((id): id is string => !!id))];
  return state.launcherInFront
    ? { screen: 'home', foreground: null, pip, likely }
    : { screen: 'app', foreground: ref(frontId), pip, likely };
}

// ---- gdbus output ----------------------------------------------------------

export type GVariant = null | boolean | number | string | GVariant[] | Map<string, GVariant>;

const TYPE_WORDS = new Set([
  'boolean', 'byte', 'int16', 'uint16', 'int32', 'uint32', 'handle', 'int64', 'uint64', 'double', 'string', 'objectpath', 'signature',
]);
const SIMPLE_ESCAPES: Record<string, string> = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };

/**
 * Read GVariant text as `gdbus call` prints it: ({'PlaybackStatus': <'Playing'>, 'Position': <int64 5>},)
 * Tuples and arrays become arrays, dictionaries Maps, variants their contents. Null if it can't be read.
 */
export function parseGVariant(text: string): GVariant {
  if (text.length > 512_000) return null;
  let i = 0;
  const fail = (): never => { throw new Error('not GVariant text'); };
  const space = () => { while (i < text.length && /\s/.test(text[i]!)) i++; };
  const string = (): string => {
    const quote = text[i++]!;
    let out = '';
    for (;;) {
      if (i >= text.length) fail();
      const c = text[i++]!;
      if (c === quote) return out;
      if (c !== '\\') { out += c; continue; }
      const e = text[i++] ?? fail();
      if (e === 'u' || e === 'U') {
        const hex = text.slice(i, i + (e === 'u' ? 4 : 8));
        if (!new RegExp(`^[0-9a-fA-F]{${e === 'u' ? 4 : 8}}$`).test(hex)) fail();
        const code = parseInt(hex, 16);
        out += code <= 0x10ffff ? String.fromCodePoint(code) : '';
        i += hex.length;
      } else if (e === '\n') {
        /* a line continuation */
      } else {
        out += SIMPLE_ESCAPES[e] ?? e;
      }
    }
  };
  const list = (close: string, depth: number): GVariant[] => {
    const items: GVariant[] = [];
    for (;;) {
      space();
      if (text[i] === close) { i++; return items; }
      items.push(value(depth));
      space();
      if (text[i] === ',') i++;
      else if (text[i] !== close) fail();
    }
  };
  const value = (depth: number): GVariant => {
    if (depth > 32) fail();
    space();
    const c = text[i] ?? fail();
    if (c === '@') { while (i < text.length && !/\s/.test(text[i]!)) i++; return value(depth); }
    if (c === '(') { i++; return list(')', depth + 1); }
    if (c === '[') { i++; return list(']', depth + 1); }
    if (c === '<') {
      i++;
      const inner = value(depth + 1);
      space();
      if (text[i++] !== '>') fail();
      return inner;
    }
    if (c === '{') {
      i++;
      const map = new Map<string, GVariant>();
      for (;;) {
        space();
        if (text[i] === '}') { i++; return map; }
        const key = value(depth + 1);
        space();
        if (text[i++] !== ':') fail();
        map.set(String(key), value(depth + 1));
        space();
        if (text[i] === ',') i++;
        else if (text[i] !== '}') fail();
      }
    }
    if (c === "'" || c === '"') return string();
    if (c === 'b' && (text[i + 1] === "'" || text[i + 1] === '"')) { i++; return string(); }
    const word = /^[A-Za-z0-9_.+-]+/.exec(text.slice(i, i + 64))?.[0] ?? fail();
    i += word.length;
    if (TYPE_WORDS.has(word) || word === 'just') return value(depth);
    if (word === 'true') return true;
    if (word === 'false') return false;
    if (word === 'nothing') return null;
    const n = Number(word);
    if (Number.isNaN(n) && word !== 'nan') fail();
    return n;
  };
  try {
    const result = value(0);
    space();
    return i === text.length ? result : null;
  } catch {
    return null;
  }
}

export interface PlayerProperties {
  state: MediaState;
  title: string | null;
  artist: string | null;
  album: string | null;
  positionSec: number | null;
  durationSec: number | null;
  /** The video id in xesam:url when that is a YouTube address (see web-url.ts); the address is dropped. */
  youtubeId?: string;
}

/**
 * A player's Properties.GetAll (org.mpris.MediaPlayer2.Player) reply. Only the status, the
 * title, artist and album, and the times are taken. xesam:url is looked at for one thing, a
 * YouTube video id for the watch history, and is never kept; mpris:artUrl and the rest are
 * never read. Null if the reply isn't a player's.
 */
export function parsePlayerProperties(stdout: string): PlayerProperties | null {
  const reply = parseGVariant(stdout.trim());
  const props = Array.isArray(reply) ? reply[0] : null;
  if (!(props instanceof Map)) return null;
  const status = props.get('PlaybackStatus');
  if (typeof status !== 'string') return null;
  const meta = props.get('Metadata');
  const get = (key: string): GVariant => (meta instanceof Map ? meta.get(key) ?? null : null);
  const text = (v: GVariant): string | null => {
    if (typeof v === 'string') return v.trim() || null;
    if (!Array.isArray(v)) return null;
    return v.filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, 8).join(', ') || null;
  };
  const micros = (v: GVariant): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v / 1e6 : null);
  const youtubeId = youtubeVideoId(get('xesam:url'));
  return {
    state: status === 'Playing' ? 'playing' : status === 'Paused' ? 'paused' : 'stopped',
    title: text(get('xesam:title')),
    artist: text(get('xesam:artist')),
    album: text(get('xesam:album')),
    positionSec: micros(props.get('Position') ?? null),
    durationSec: micros(get('mpris:length')) || null,
    ...(youtubeId ? { youtubeId } : {}),
  };
}

// ---- reading the players ---------------------------------------------------

type MappableApp = Pick<ResolvedApp, 'id' | 'type' | 'wmClass' | 'flatpak' | 'group'>;

/** Proxies that repeat another player rather than play anything themselves. */
const PROXY_PLAYERS = new Set(['playerctld']);
const MAX_PLAYERS = 4;
const MAX_APPS_TRIED = 16;
const MAPPED_FOR_MS = 10 * 60_000;
const UNMAPPED_FOR_MS = 5 * 60_000;

/**
 * Reads the session's MPRIS players with `gdbus`, and works out which Sofa app each belongs
 * to the way pausing does (see mpris.ts): a flatpak app by the bus name, its DesktopEntry or
 * `flatpak ps`; any other by the process id, which must be the app window's or below it.
 * The answer is remembered per player, so a steady state costs one ListNames and one GetAll
 * per player, and no window lookups.
 */
export class MprisPlayers {
  private owners = new Map<string, { appId: string | null; until: number }>();
  private likelyKey = '';

  constructor(
    private readonly wm: Pick<WindowManager, 'findByClass' | 'pidOf'>,
    private readonly apps: () => MappableApp[],
    private readonly run: Runner = defaultRunner,
    private readonly ppidOf: (pid: number) => number | null = readPpid,
    private readonly now: () => number = Date.now,
  ) {}

  private dbus(method: string, ...args: string[]): Promise<string> {
    return this.run('gdbus', [
      'call', '--session', '--dest', 'org.freedesktop.DBus', '--object-path', '/org/freedesktop/DBus',
      '--method', `org.freedesktop.DBus.${method}`, ...args,
    ]);
  }

  private player(name: string, ...args: string[]): Promise<string> {
    return this.run('gdbus', ['call', '--session', '--dest', name, '--object-path', '/org/mpris/MediaPlayer2', '--method', ...args]);
  }

  /** Every player's reading (at most MAX_PLAYERS). Rejects only if the bus can't be asked at all. */
  async read(likely: string[] = []): Promise<PlayerReading[]> {
    const names = parseBusNames(await this.dbus('ListNames'))
      .filter((n) => n.startsWith(MPRIS_PREFIX) && n.length > MPRIS_PREFIX.length && !PROXY_PLAYERS.has(n.slice(MPRIS_PREFIX.length)))
      .slice(0, MAX_PLAYERS);
    for (const known of [...this.owners.keys()]) if (!names.includes(known)) this.owners.delete(known);
    // A different app in front: a player nobody owned may be the new app's.
    const likelyKey = likely.join(' ');
    if (likelyKey !== this.likelyKey) {
      this.likelyKey = likelyKey;
      for (const [name, owner] of this.owners) if (owner.appId === null) this.owners.delete(name);
    }
    const readings: PlayerReading[] = [];
    for (const name of names) {
      const props = parsePlayerProperties(
        await this.player(name, 'org.freedesktop.DBus.Properties.GetAll', 'org.mpris.MediaPlayer2.Player').catch(() => ''),
      );
      if (!props) continue;
      readings.push({ ...props, player: name.slice(MPRIS_PREFIX.length), appId: await this.ownerOf(name, likely) });
    }
    return readings;
  }

  private async ownerOf(name: string, likely: string[]): Promise<string | null> {
    const known = this.owners.get(name);
    if (known && known.until > this.now()) return known.appId;
    const appId = await this.findOwner(name, likely).catch(() => null);
    this.owners.set(name, { appId, until: this.now() + (appId ? MAPPED_FOR_MS : UNMAPPED_FOR_MS) });
    return appId;
  }

  private async findOwner(name: string, likely: string[]): Promise<string | null> {
    const order = (a: MappableApp) => { const i = likely.indexOf(a.id); return i < 0 ? likely.length : i; };
    const apps = this.apps().filter((a) => a.type === 'web' || a.type === 'desktop').sort((a, b) => order(a) - order(b));
    const flatpaks = apps.filter((a) => a.flatpak);
    const byName = flatpaks.find((a) => busNameMatchesFlatpak(name, a.flatpak!));
    if (byName) return byName.id;
    const pid = parsePid(await this.dbus('GetConnectionUnixProcessID', name).catch(() => ''));
    if (pid !== null) {
      // Games are only tried when one is in front: there can be a great many of them.
      const candidates = apps.filter((a) => !a.flatpak && (a.group !== 'games' || likely.includes(a.id))).slice(0, MAX_APPS_TRIED);
      for (const a of candidates) {
        const [first] = await this.wm.findByClass(a.wmClass).catch((): string[] => []);
        const windowPid = first ? await this.wm.pidOf(first).catch(() => null) : null;
        if (windowPid && isSameOrDescendant(pid, windowPid, this.ppidOf)) return a.id;
      }
    }
    if (!flatpaks.length) return null;
    const entry = parseStringProperty(
      await this.player(name, 'org.freedesktop.DBus.Properties.Get', 'org.mpris.MediaPlayer2', 'DesktopEntry').catch(() => ''),
    )?.toLowerCase();
    const byEntry = entry ? flatpaks.find((a) => a.flatpak!.toLowerCase() === entry) : undefined;
    if (byEntry) return byEntry.id;
    if (pid === null) return null;
    const ps = await this.run('flatpak', ['ps', '--columns=application,pid,child-pid']).catch(() => '');
    return flatpaks.find((a) => parseFlatpakPs(ps, a.flatpak!).some((host) => isSameOrDescendant(pid, host, this.ppidOf)))?.id ?? null;
  }
}

/**
 * One player's title and artist, fit to show (shareableText): for Home's "Playing in the
 * background" strip (background-player.ts). `player` is a full MPRIS bus name. Null when it
 * can't be asked or isn't a player.
 */
export async function playerDetails(player: string, run: Runner = defaultRunner): Promise<{ title: string | null; artist: string | null } | null> {
  if (!player.startsWith(MPRIS_PREFIX) || !/^[A-Za-z0-9._-]+$/.test(player)) return null;
  const props = parsePlayerProperties(
    await run('gdbus', ['call', '--session', '--dest', player, '--object-path', '/org/mpris/MediaPlayer2', '--method', 'org.freedesktop.DBus.Properties.GetAll', 'org.mpris.MediaPlayer2.Player']).catch(() => ''),
  );
  return props ? { title: shareableText(props.title), artist: shareableText(props.artist) } : null;
}

// ---- writing the file ------------------------------------------------------

export const NOW_PLAYING_DIR = 'sofa-launcher';
export const NOW_PLAYING_FILE = 'now-playing.json';

/** Where the report goes, or null when there is no usable XDG_RUNTIME_DIR (then nothing is written). */
export function nowPlayingPath(env: Record<string, string | undefined> = process.env): string | null {
  const dir = runtimeDir(env);
  return dir ? join(dir, NOW_PLAYING_FILE) : null;
}

/** Sofa's own folder under XDG_RUNTIME_DIR (shared with the control socket), or null when that is unset or not absolute. */
export function runtimeDir(env: Record<string, string | undefined> = process.env): string | null {
  const runtime = env.XDG_RUNTIME_DIR;
  if (!runtime || !isAbsolute(runtime) || runtime.includes('\0')) return null;
  return join(runtime, NOW_PLAYING_DIR);
}

/** Make (or fix) a folder only this login can use: 0700, ours, and a real directory (never a link). */
export function ensurePrivateDir(dir: string, parents = false): void {
  // Only our own directory is made: a runtime directory that isn't there is left alone. The
  // state folder (watch history) asks for its parents: a new login may have no ~/.local/state yet.
  if (parents) mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
  try { mkdirSync(dir, { mode: 0o700 }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
  const stat = lstatSync(dir);
  if (!stat.isDirectory()) throw new Error(`${dir} is not a directory`);
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw new Error(`${dir} belongs to another user`);
  if ((stat.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
}

/** Replace the file in one step (a reader never sees half of it): directory 0700, file 0600. */
export function writeReportFile(file: string, contents: string, parents = false): void {
  const dir = dirname(file);
  ensurePrivateDir(dir, parents);
  const temp = join(dir, `.${basename(file)}.${process.pid}.tmp`);
  rmSync(temp, { force: true });
  try {
    writeFileSync(temp, contents, { mode: 0o600, flag: 'wx' });
    renameSync(temp, file);
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
}

export interface NowPlayingOptions {
  version: string;
  /** `share_now_playing` (read every second, so a config reload takes effect by itself). */
  enabled: () => boolean;
  /** The launcher's state; must be cheap (it is read every second). */
  snapshot: () => ScreenSnapshot;
  /** The players' readings (MprisPlayers.read). Left out, the report has no media. */
  readPlayers?: (likely: string[]) => Promise<PlayerReading[]>;
  /**
   * The watch history (watch-history.ts), fed from the same readings so the players are only
   * asked once. While it is `active()` the players are read even when nothing is shared.
   */
  history?: { active(): boolean; observe(readings: PlayerReading[]): void };
  /** Demo mode: nothing is read and nothing is written. */
  demo?: boolean;
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
  /** How often the launcher's state is looked at (ms). */
  tickMs?: number;
  /** How often the players are asked (ms). */
  pollMs?: number;
  /** The longest the file goes without being rewritten (ms). */
  heartbeatMs?: number;
  /** How long a change waits for others before the file is written (ms). */
  debounceMs?: number;
}

/**
 * Keeps now-playing.json up to date while the launcher runs: start() once the config is
 * loaded, dispose() on quit (which deletes the file).
 */
export class NowPlayingReporter {
  private readonly file: string | null;
  private readonly tickMs: number;
  private readonly pollMs: number;
  private readonly heartbeatMs: number;
  private readonly debounceMs: number;
  private timer: ReturnType<typeof setInterval> | undefined;
  private pending: ReturnType<typeof setTimeout> | undefined;
  private started = false;
  private sharing = false;
  private recording = false;
  private polling = false;
  private pollAgain = false;
  private media: PlayerReading[] = [];
  private mediaKey = '[]';
  private screenKey = '';
  private polledAt = Number.NEGATIVE_INFINITY;
  private writtenAt = Number.NEGATIVE_INFINITY;
  private failing = new Set<string>();

  constructor(private readonly opts: NowPlayingOptions) {
    this.file = nowPlayingPath(opts.env);
    this.tickMs = opts.tickMs ?? 1000;
    this.pollMs = opts.pollMs ?? 5000;
    this.heartbeatMs = opts.heartbeatMs ?? 20_000;
    this.debounceMs = opts.debounceMs ?? 250;
  }

  /** The file being kept, or null when nothing is written (demo mode, no XDG_RUNTIME_DIR). */
  get path(): string | null {
    return this.opts.demo ? null : this.file;
  }

  start(): void {
    if (this.started || this.opts.demo) return;
    if (!this.file) {
      this.log('NowPlaying: not shared: XDG_RUNTIME_DIR is not set to an absolute path');
      if (!this.opts.history) return;
    }
    this.started = true;
    this.timer = setInterval(() => this.tick(), this.tickMs);
    this.timer.unref?.();
    this.tick();
  }

  /** Stop, and delete the file (a clean quit leaves nothing behind). */
  dispose(): void {
    if (!this.started) return; // never ours: demo mode, or a second instance that only passed a command on
    this.started = false;
    clearInterval(this.timer);
    clearTimeout(this.pending);
    this.pending = undefined;
    this.remove();
  }

  private log(line: string): void {
    try { (this.opts.log ?? console.log)(line); } catch { /* logging must not break the launcher */ }
  }

  /** Say what went wrong once, not on every tick; `ok` clears it so a later failure is said again. */
  private report(kind: string, problem: string | null): void {
    if (!problem) { this.failing.delete(kind); return; }
    if (this.failing.has(kind)) return;
    this.failing.add(kind);
    this.log(`NowPlaying: ${problem}`);
  }

  private tick(): void {
    try {
      const sharing = !!this.file && this.opts.enabled() !== false;
      this.recording = this.historyActive();
      if (!sharing && (this.sharing || this.writtenAt === Number.NEGATIVE_INFINITY)) this.stopSharing();
      if (!sharing && !this.recording) return;
      this.sharing = sharing;
      const now = Date.now();
      const snapshot = this.opts.snapshot();
      const { likely: _likely, ...shown } = snapshot;
      const screenKey = JSON.stringify(shown);
      const changed = screenKey !== this.screenKey;
      this.screenKey = screenKey;
      if (sharing && changed) this.writeSoon();
      if (changed || now - this.polledAt >= this.pollMs) void this.poll();
      if (sharing && !this.pending && now - this.writtenAt >= this.heartbeatMs) this.write();
    } catch (e) {
      this.report('tick', `could not be updated: ${(e as Error).message}`);
    }
  }

  /** The watch history wants the players read (asking also lets it notice it was switched off). */
  private historyActive(): boolean {
    try { return this.opts.history?.active() === true; } catch { return false; }
  }

  private stopSharing(): void {
    this.sharing = false;
    clearTimeout(this.pending);
    this.pending = undefined;
    this.media = [];
    this.mediaKey = '[]';
    this.screenKey = '';
    this.polledAt = Number.NEGATIVE_INFINITY;
    this.writtenAt = 0; // so the leftover file of an earlier run is removed once, not every second
    this.remove();
  }

  private async poll(): Promise<void> {
    if (!this.opts.readPlayers) return;
    if (this.polling) { this.pollAgain = true; return; }
    this.polling = true;
    this.polledAt = Date.now();
    try {
      let media: PlayerReading[] = [];
      try {
        media = await this.opts.readPlayers(this.opts.snapshot().likely ?? []);
        this.report('players', null);
        if (this.started && this.recording) try { this.opts.history?.observe(media); } catch { /* the history is best effort too */ }
      } catch (e) {
        this.report('players', `the media players could not be read (${(e as Error).message?.split('\n')[0] ?? 'unknown error'}); sharing the app only`);
      }
      if (!this.started || !this.sharing) return;
      const key = JSON.stringify(media.map(({ youtubeId: _id, ...shared }) => shared));
      this.media = media;
      if (key !== this.mediaKey) {
        this.mediaKey = key;
        this.writeSoon();
      }
    } catch (e) {
      this.report('tick', `could not be updated: ${(e as Error).message}`);
    } finally {
      this.polling = false;
      if (this.pollAgain) {
        this.pollAgain = false;
        if (this.started && (this.sharing || this.recording)) void this.poll();
      }
    }
  }

  private writeSoon(): void {
    if (this.pending) return;
    this.pending = setTimeout(() => {
      this.pending = undefined;
      this.write();
    }, this.debounceMs);
    this.pending.unref?.();
  }

  private write(): void {
    if (!this.started || !this.sharing || !this.file) return;
    this.writtenAt = Date.now();
    try {
      const report = buildNowPlaying({ ...this.opts.snapshot(), version: this.opts.version, now: new Date(), media: this.media });
      writeReportFile(this.file, serialize(report));
      this.report('write', null);
    } catch (e) {
      this.report('write', `${this.file} could not be written: ${(e as Error).message}`);
    }
  }

  private remove(): void {
    if (!this.file) return;
    try {
      rmSync(this.file, { force: true });
      this.report('remove', null);
    } catch (e) {
      this.report('remove', `${this.file} could not be deleted: ${(e as Error).message}`);
    }
  }
}
