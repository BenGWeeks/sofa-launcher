/**
 * Pause the app being left, over MPRIS (D-Bus). Uses `gdbus` with argument
 * arrays; no native dependency. A player is matched to a window by PID:
 * the bus name's connection PID must be the window's _NET_WM_PID or a
 * descendant of it (a browser's MPRIS owner can be a child process).
 *
 * Flatpak apps live in their own PID namespace behind xdg-dbus-proxy, so PIDs
 * don't line up. For them the player is matched by bus-name suffix, by its
 * DesktopEntry property, or via `flatpak ps` (the instance's host PIDs).
 * Jellyfin Desktop 2.x, for one, registers org.mpris.MediaPlayer2.JellyfinDesktop.profile_<id>
 * (upstream src/mpris/MprisComponent.cpp), which the bus-name match finds.
 * Everything is best effort: nothing throws. Pausing says why it didn't, so the caller can log it.
 * The one exception is playersOf (Close apps' "is it playing?"), where not being able to tell
 * must not read as "nothing plays": it rejects. It finds every player of a Flatpak app's
 * instances by the owner's /.flatpak-info (Flatpak gives its D-Bus proxy the app's, so a proxied
 * player says its app and instance too).
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import type { WindowManager } from './windows';

const execFileP = promisify(execFile);

export interface PauseHints {
  /** Rechecked after asynchronous discovery, immediately before sending Pause. */
  shouldPause?: () => boolean;
  /** The flatpak application id (e.g. org.jellyfin.JellyfinDesktop) when the app runs in flatpak. */
  flatpakId?: string;
}

export type TransportCommand = 'PlayPause' | 'Stop' | 'Next' | 'Previous';

/**
 * What pausing a window's player came to. `confirmed`: the player said Playing before and Paused
 * after; false when it doesn't report its status (Pause was sent and is trusted). `reason` is
 * one short phrase for the log ("cancelled" when shouldPause said no).
 */
export type PauseOutcome =
  | { paused: true; player: string; confirmed: boolean }
  | {
    paused: false;
    reason: string;
    /** Set when there was nothing to pause. */
    already?: 'Paused' | 'Stopped';
    /** Set when the app is meant to keep playing when left (`pauseWhenLeft = false`): nothing was tried, on purpose. */
    kept?: true;
  };

export interface MediaController {
  controlWindow(windowId: string, command: TransportCommand, hints?: PauseHints): Promise<boolean>;
  /**
   * Pause whatever MPRIS player belongs to this X11 window. Sends Pause (never PlayPause), so a
   * paused film is never resumed; a player that says it is Paused or Stopped is left alone.
   */
  pauseWindow(windowId: string, hints?: PauseHints): Promise<PauseOutcome>;
}

export type PlaybackStatus = 'Playing' | 'Paused' | 'Stopped';
/** 'playing': it was Paused and is Playing now. 'locked': the screen is locked, or no telling, so Play was not sent. */
export type PlayOutcome = 'playing' | 'locked' | 'failed';

/**
 * Pause and resume one known player, with the outcome checked (for MediaHold). `player` is an
 * MPRIS bus name from playerForWindow. Unlike pauseWindow, which reports only that Pause was
 * sent, these report what the player's PlaybackStatus did.
 */
export interface PlaybackController {
  /** The MPRIS player that belongs to this window, or null. */
  playerForWindow(windowId: string, hints?: Pick<PauseHints, 'flatpakId'>): Promise<string | null>;
  /** Null when the player is gone or doesn't say. */
  playbackStatus(player: string): Promise<PlaybackStatus | null>;
  /** True only if the player was Playing and is Paused afterwards. */
  pausePlayer(player: string): Promise<boolean>;
  /** Play a Paused player. Never starts a stopped one, and nothing behind a lock: `locked` is asked last of all, right before Play. */
  playPlayer(player: string, locked: () => Promise<boolean>): Promise<PlayOutcome>;
}

/** A media player found for a close: its bus name, and the Flatpak instance it belongs to when it is one's. */
export interface OwnedPlayer {
  player: string;
  instance?: string;
}

/** Where a close looks for its app's players (PlayerFinder.playersOf). */
export interface PlayerScope {
  /** Its processes (its windows', the one Sofa started): a player owned by one of them, or by a process below one, is the app's. */
  pids: number[];
  /** A Flatpak app: its id, and its instances as `flatpak ps` listed them. */
  flatpak?: { id: string; instances: { instance: string; pid: number; childPid?: number }[] };
}

/** Every media player of an app, for Close apps' "is it playing?" (index.ts closeBound). */
export interface PlayerFinder {
  /**
   * All of the app's MPRIS players, not just the first: those owned by its processes (or one
   * below them), and for a Flatpak app each player of each of its instances, bound to that
   * instance (by the owner's .flatpak-info instance id, else by its instance's process tree, else
   * by bus name with no instance). Rejects when it can't be told: the bus can't be listed, or a
   * player's owner process can't be read.
   */
  playersOf(scope: PlayerScope): Promise<OwnedPlayer[]>;
}

/** `.flatpak-info` (/proc/<pid>/root/.flatpak-info): the app id and the instance id, when it says. */
export function parseFlatpakInfo(text: string): { app: string | null; instance: string | null } {
  let section = '';
  let app: string | null = null;
  let instance: string | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const header = /^\[(.+)\]$/.exec(line);
    if (header) { section = header[1]!; continue; }
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (section === 'Application' && key === 'name') app = value || null;
    if (section === 'Instance' && key === 'instance-id') instance = value || null;
  }
  return { app, instance };
}

/** The .flatpak-info a process sees: null for a process outside any sandbox, or one that has gone. */
export function readFlatpakInfo(pid: number): string | null {
  try {
    return readFileSync(`/proc/${pid}/root/.flatpak-info`, 'utf8');
  } catch {
    return null;
  }
}

export type Runner = (file: string, args: string[]) => Promise<string>;

export const defaultRunner: Runner = async (file, args) => (await execFileP(file, args, { timeout: 3000 })).stdout;

export const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
/** Waits between the status re-reads after a Pause or Play: about a second in all. */
const CONFIRM_WAITS_MS = [40, 80, 120, 200, 250, 300];
const BUS_NAME_RE = /^[A-Za-z0-9._-]+$/;
const FLATPAK_ID_RE = /^[A-Za-z0-9._-]+$/;

/** Parse gdbus' GVariant text output of ListNames: (['a', 'b', ...],) */
export function parseBusNames(stdout: string): string[] {
  return [...stdout.matchAll(/'([^']+)'/g)].map((m) => m[1]!).filter((n) => BUS_NAME_RE.test(n));
}

/** Parse "(uint32 1234,)" → 1234. */
export function parsePid(stdout: string): number | null {
  const m = stdout.match(/uint32\s+(\d+)/);
  return m ? Number(m[1]) : null;
}

/** Parse a Properties.Get string result: (<'org.jellyfin.JellyfinDesktop'>,) */
export function parseStringProperty(stdout: string): string | null {
  const m = stdout.match(/'([^']*)'/);
  return m ? m[1]! : null;
}

/** Parse a PlaybackStatus reply: (<'Playing'>,) */
export function parsePlaybackStatus(stdout: string): PlaybackStatus | null {
  const value = parseStringProperty(stdout);
  return value === 'Playing' || value === 'Paused' || value === 'Stopped' ? value : null;
}

/** `flatpak ps --columns=application,pid,child-pid`: host PIDs of the instances running `appId`. */
export function parseFlatpakPs(stdout: string, appId: string): number[] {
  const pids: number[] = [];
  for (const line of stdout.split('\n')) {
    const [application, ...rest] = line.trim().split(/\s+/);
    if (application !== appId) continue;
    for (const p of rest) if (/^\d+$/.test(p)) pids.push(Number(p));
  }
  return pids;
}

/** Parent PID from /proc/<pid>/stat (field 4, after the parenthesised command name). */
export function parentPidFromStat(stat: string): number | null {
  const close = stat.lastIndexOf(')');
  if (close < 0) return null;
  const ppid = stat.slice(close + 2).split(' ')[1];
  return ppid && /^\d+$/.test(ppid) ? Number(ppid) : null;
}

export function readPpid(pid: number): number | null {
  try {
    return parentPidFromStat(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return null;
  }
}

/** Is `pid` equal to `ancestor`, or somewhere below it in the process tree? */
export function isSameOrDescendant(pid: number, ancestor: number, ppidOf: (pid: number) => number | null, maxDepth = 16): boolean {
  let p: number | null = pid;
  for (let i = 0; i <= maxDepth && p !== null && p > 1; i++) {
    if (p === ancestor) return true;
    p = ppidOf(p);
  }
  return false;
}

/** One line, at most 120 characters: for an error in a log line. */
export function shortError(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim();
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

/** Does an MPRIS bus name look like it belongs to this flatpak app (e.g. ...MediaPlayer2.org.jellyfin.JellyfinDesktop)? */
export function busNameMatchesFlatpak(name: string, flatpakId: string): boolean {
  const suffix = name.slice(MPRIS_PREFIX.length).toLowerCase();
  const id = flatpakId.toLowerCase();
  const last = id.split('.').at(-1) ?? id;
  return suffix === id || suffix.startsWith(`${id}.`) || suffix === last || suffix.startsWith(`${last}.`);
}

export class GdbusMediaController implements MediaController, PlaybackController, PlayerFinder {
  constructor(
    private readonly wm: Pick<WindowManager, 'pidOf'>,
    private readonly run: Runner = defaultRunner,
    private readonly ppidOf: (pid: number) => number | null = readPpid,
    /** Waits between the status re-reads that confirm a Pause or Play took effect. */
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    /** A process's .flatpak-info, or null (readFlatpakInfo). */
    private readonly flatpakInfoOf: (pid: number) => string | null = readFlatpakInfo,
  ) {}

  async playersOf(scope: PlayerScope): Promise<OwnedPlayer[]> {
    const names = parseBusNames(await this.dbus('ListNames')).filter((n) => n.startsWith(MPRIS_PREFIX));
    const flatpak = scope.flatpak && FLATPAK_ID_RE.test(scope.flatpak.id) ? scope.flatpak : undefined;
    const below = (pid: number, roots: (number | undefined)[]): boolean => roots.some((root) => !!root && isSameOrDescendant(pid, root, this.ppidOf));
    const found = await Promise.all(names.map(async (name): Promise<OwnedPlayer | null> => {
      const owner = parsePid(await this.dbus('GetConnectionUnixProcessID', name));
      if (owner === null) throw new Error(`owner of ${name} can't be read`); // no telling whose it is
      if (flatpak) {
        const info = this.flatpakInfoOf(owner);
        const { app, instance } = info ? parseFlatpakInfo(info) : { app: null, instance: null };
        if (app && app.toLowerCase() === flatpak.id.toLowerCase()) return instance ? { player: name, instance } : { player: name };
        const tree = flatpak.instances.find((i) => below(owner, [i.pid, i.childPid]));
        if (tree) return { player: name, instance: tree.instance };
        if (busNameMatchesFlatpak(name, flatpak.id)) return { player: name };
      }
      return below(owner, scope.pids) ? { player: name } : null;
    }));
    return found.filter((p): p is OwnedPlayer => p !== null);
  }

  private dbus(method: string, ...args: string[]): Promise<string> {
    return this.run('gdbus', [
      'call', '--session', '--dest', 'org.freedesktop.DBus', '--object-path', '/org/freedesktop/DBus',
      '--method', `org.freedesktop.DBus.${method}`, ...args,
    ]);
  }

  private player(name: string, method: string, ...args: string[]): Promise<string> {
    return this.run('gdbus', ['call', '--session', '--dest', name, '--object-path', '/org/mpris/MediaPlayer2', '--method', method, ...args]);
  }

  private async connectionPid(name: string): Promise<number | null> {
    return parsePid(await this.dbus('GetConnectionUnixProcessID', name).catch(() => ''));
  }

  private async matchByPid(names: string[], ancestors: number[]): Promise<string | null> {
    for (const name of names) {
      const pid = await this.connectionPid(name);
      if (pid !== null && ancestors.some((a) => isSameOrDescendant(pid, a, this.ppidOf))) return name;
    }
    return null;
  }

  private async matchFlatpak(names: string[], flatpakId: string): Promise<string | null> {
    if (!FLATPAK_ID_RE.test(flatpakId)) return null;
    const byName = names.find((n) => busNameMatchesFlatpak(n, flatpakId));
    if (byName) return byName;
    for (const name of names) {
      const entry = parseStringProperty(
        await this.player(name, 'org.freedesktop.DBus.Properties.Get', 'org.mpris.MediaPlayer2', 'DesktopEntry').catch(() => ''),
      );
      if (entry && entry.toLowerCase() === flatpakId.toLowerCase()) return name;
    }
    const hostPids = parseFlatpakPs(await this.run('flatpak', ['ps', '--columns=application,pid,child-pid']).catch(() => ''), flatpakId);
    return hostPids.length ? this.matchByPid(names, hostPids) : null;
  }

  async pauseWindow(windowId: string, hints: PauseHints = {}): Promise<PauseOutcome> {
    const fail = (reason: string): PauseOutcome => ({ paused: false, reason });
    let names: string[];
    try {
      names = parseBusNames(await this.dbus('ListNames')).filter((n) => n.startsWith(MPRIS_PREFIX));
    } catch (error) {
      return fail(`couldn't list the session bus: ${shortError(error)}`);
    }
    if (names.length === 0) return fail('no media player (MPRIS) is on the session bus');
    const player = await this.matchPlayer(windowId, names, hints.flatpakId).catch(() => null);
    const short = (name: string) => name.slice(MPRIS_PREFIX.length);
    if (!player) {
      const listed = names.slice(0, 6).map(short).join(', ') + (names.length > 6 ? ', ...' : '');
      return fail(`no media player matched ${hints.flatpakId ?? `window ${windowId}`}; players: ${listed}`);
    }
    if (hints.shouldPause?.() === false) return fail('cancelled');
    const before = await this.playbackStatus(player);
    if (before === 'Paused' || before === 'Stopped') return { paused: false, reason: `${short(player)} was not playing (${before})`, already: before };
    if (hints.shouldPause?.() === false) return fail('cancelled');
    try {
      await this.player(player, 'org.mpris.MediaPlayer2.Player.Pause');
    } catch (error) {
      return fail(`${short(player)} refused Pause: ${shortError(error)}`);
    }
    // A player that doesn't say what it is doing gets the benefit of the doubt.
    if (before === null) return { paused: true, player, confirmed: false };
    let after: PlaybackStatus | null = null;
    for (const wait of CONFIRM_WAITS_MS) {
      await this.sleep(wait);
      after = await this.playbackStatus(player);
      if (after === 'Paused' || after === 'Stopped') return { paused: true, player, confirmed: true };
    }
    return fail(`sent Pause to ${short(player)}, but it still says ${after ?? 'nothing'}`);
  }

  async controlWindow(windowId: string, command: TransportCommand, hints: PauseHints = {}): Promise<boolean> {
    if (!['PlayPause', 'Stop', 'Next', 'Previous'].includes(command)) return false;
    return this.commandWindow(windowId, command, hints);
  }

  private async findPlayer(windowId: string, flatpakId?: string): Promise<string | null> {
    const names = parseBusNames(await this.dbus('ListNames')).filter((n) => n.startsWith(MPRIS_PREFIX));
    return names.length === 0 ? null : this.matchPlayer(windowId, names, flatpakId);
  }

  private async matchPlayer(windowId: string, names: string[], flatpakId?: string): Promise<string | null> {
    if (flatpakId) return this.matchFlatpak(names, flatpakId);
    const windowPid = await this.wm.pidOf(windowId);
    return windowPid ? this.matchByPid(names, [windowPid]) : null;
  }

  private async commandWindow(windowId: string, command: string, hints: PauseHints): Promise<boolean> {
    try {
      const target = await this.findPlayer(windowId, hints.flatpakId);
      if (!target || hints.shouldPause?.() === false) return false;
      await this.player(target, `org.mpris.MediaPlayer2.Player.${command}`);
      return true;
    } catch {
      return false; // best effort
    }
  }

  async playerForWindow(windowId: string, hints: Pick<PauseHints, 'flatpakId'> = {}): Promise<string | null> {
    return this.findPlayer(windowId, hints.flatpakId).catch(() => null);
  }

  async playbackStatus(player: string): Promise<PlaybackStatus | null> {
    if (!player.startsWith(MPRIS_PREFIX) || !BUS_NAME_RE.test(player)) return null;
    return parsePlaybackStatus(
      await this.player(player, 'org.freedesktop.DBus.Properties.Get', 'org.mpris.MediaPlayer2.Player', 'PlaybackStatus').catch(() => ''),
    );
  }

  async pausePlayer(player: string): Promise<boolean> {
    return await this.playbackStatus(player) === 'Playing' && this.send(player, 'Pause', 'Paused');
  }

  async playPlayer(player: string, locked: () => Promise<boolean>): Promise<PlayOutcome> {
    if (await this.playbackStatus(player) !== 'Paused') return 'failed';
    if (await locked().catch(() => true)) return 'locked';
    return await this.send(player, 'Play', 'Playing') ? 'playing' : 'failed';
  }

  /** Send `command`, then re-read the status until it is `to` (about a second at most). */
  private async send(player: string, command: 'Pause' | 'Play', to: PlaybackStatus): Promise<boolean> {
    try {
      await this.player(player, `org.mpris.MediaPlayer2.Player.${command}`);
    } catch {
      return false;
    }
    for (const wait of CONFIRM_WAITS_MS) {
      await this.sleep(wait);
      if (await this.playbackStatus(player) === to) return true;
    }
    return false;
  }
}

export class FakeMediaController implements MediaController {
  async controlWindow(_windowId: string, _command: TransportCommand): Promise<boolean> { return true; }
  paused: { windowId: string; hints: PauseHints }[] = [];
  async pauseWindow(windowId: string, hints: PauseHints = {}): Promise<PauseOutcome> {
    if (hints.shouldPause?.() === false) return { paused: false, reason: 'cancelled' };
    const { shouldPause: _guard, ...recordedHints } = hints;
    this.paused.push({ windowId, hints: recordedHints });
    return { paused: true, player: `${MPRIS_PREFIX}fake`, confirmed: true };
  }
}

/** In-memory players for tests and demo mode: window id → player name, player name → status. */
export class FakePlaybackController implements PlaybackController, PlayerFinder {
  windows = new Map<string, string>();
  status = new Map<string, PlaybackStatus>();
  /** Players that accept Pause/Play but don't change state (a site that ignores MPRIS). */
  ignores = new Set<string>();
  calls: string[] = [];
  /** playersOf: the players owned by each process, and those of each Flatpak instance. */
  ownedBy = new Map<number, string[]>();
  instancePlayers = new Map<string, string[]>();
  /** playersOf can't tell (the bus doesn't answer). */
  scopeFails = false;
  async playersOf(scope: PlayerScope): Promise<OwnedPlayer[]> {
    if (this.scopeFails) throw new Error('ListNames failed');
    const out: OwnedPlayer[] = [];
    for (const pid of scope.pids) for (const player of this.ownedBy.get(pid) ?? []) out.push({ player });
    for (const { instance } of scope.flatpak?.instances ?? []) for (const player of this.instancePlayers.get(instance) ?? []) out.push({ player, instance });
    return out;
  }
  async playerForWindow(windowId: string): Promise<string | null> { return this.windows.get(windowId) ?? null; }
  async playbackStatus(player: string): Promise<PlaybackStatus | null> { return this.status.get(player) ?? null; }
  async pausePlayer(player: string): Promise<boolean> { return this.change(player, 'Playing', 'Pause', 'Paused'); }
  async playPlayer(player: string, locked: () => Promise<boolean>): Promise<PlayOutcome> {
    if (this.status.get(player) !== 'Paused') return 'failed';
    if (await locked().catch(() => true)) return 'locked';
    return this.change(player, 'Paused', 'Play', 'Playing') ? 'playing' : 'failed';
  }
  private change(player: string, from: PlaybackStatus, command: string, to: PlaybackStatus): boolean {
    if (this.status.get(player) !== from) return false;
    this.calls.push(`${command} ${player}`);
    if (this.ignores.has(player)) return false;
    this.status.set(player, to);
    return true;
  }
}
