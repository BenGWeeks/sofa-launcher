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

export type SendAction = 'Pause' | 'Play';
/**
 * What a guarded send came to. done: confirmed (Playing → Paused, or Paused → Playing).
 * not-playing / not-paused: nothing to do. unknown: the status can't be read (never taken as
 * Paused). locked: Play not sent behind a lock. cancelled: the guard said no. failed: sent, not seen to take.
 */
export type SendOutcome = 'done' | 'not-playing' | 'not-paused' | 'unknown' | 'locked' | 'cancelled' | 'failed';

/**
 * Pause and resume one known player, with the outcome checked (for MediaHold). `player` is an
 * MPRIS bus name from playerForWindow. Unlike pauseWindow, which reports only that Pause was
 * sent, these report what the player's PlaybackStatus did.
 */
export interface PlaybackController {
  /**
   * Pause (only while Playing) or Play (only while Paused) one player, confirmed. The status is
   * read first, then `guard()` is asked (false: 'cancelled', whatever the status: stale changes
   * nothing); for Play, `locked` is asked next and `guard()` again. The last guard() call and the
   * D-Bus call are in the same turn, with no await between. Every Pause or Play of the background
   * rule and the voice hold goes through here (background-player.ts, media-hold.ts).
   */
  send(player: string, action: SendAction, guard: () => boolean, locked?: () => Promise<boolean>): Promise<SendOutcome>;
  /** The MPRIS player that belongs to this window, or null when it has none. Rejects when the session bus can't be asked (no telling). */
  playerForWindow(windowId: string, hints?: Pick<PauseHints, 'flatpakId'>): Promise<string | null>;
  /** Null when the player is gone or doesn't say. */
  playbackStatus(player: string): Promise<PlaybackStatus | null>;
  /** True only if the player was Playing and is Paused afterwards. */
  pausePlayer(player: string): Promise<boolean>;
  /** Play a Paused player. Never starts a stopped one, and nothing behind a lock: `locked` is asked last of all, right before Play. */
  playPlayer(player: string, locked: () => Promise<boolean>): Promise<PlayOutcome>;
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

/**
 * PlaybackController.send after its status read: the guard first (stale: nothing, whatever the
 * status), then the status, then for Play the lock and the guard again, then the command, in the
 * same turn as the last guard() call.
 */
async function sendSteps(
  status: PlaybackStatus | null, action: SendAction, guard: () => boolean,
  locked: (() => Promise<boolean>) | undefined, command: () => Promise<boolean>,
): Promise<SendOutcome> {
  if (status === null) return 'unknown';
  if (!guard()) return 'cancelled';
  if (action === 'Pause' && status !== 'Playing') return 'not-playing';
  if (action === 'Play' && status !== 'Paused') return 'not-paused';
  if (action === 'Play' && locked) {
    if (await locked().catch(() => true)) return 'locked';
    if (!guard()) return 'cancelled';
  }
  return await command() ? 'done' : 'failed';
}

export class GdbusMediaController implements MediaController, PlaybackController {
  constructor(
    private readonly wm: Pick<WindowManager, 'pidOf'>,
    private readonly run: Runner = defaultRunner,
    private readonly ppidOf: (pid: number) => number | null = readPpid,
    /** Waits between the status re-reads that confirm a Pause or Play took effect. */
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  private dbus(method: string, ...args: string[]): Promise<string> {
    return this.run('gdbus', [
      'call', '--session', '--dest', 'org.freedesktop.DBus', '--object-path', '/org/freedesktop/DBus',
      '--method', `org.freedesktop.DBus.${method}`, ...args,
    ]);
  }

  private player(name: string, method: string, ...args: string[]): Promise<string> {
    return this.run('gdbus', ['call', '--session', '--dest', name, '--object-path', '/org/mpris/MediaPlayer2', '--method', method, ...args]);
  }

  /** `strict`: a name whose owner can't be read is no telling (rejects), not "not this one". */
  private async connectionPid(name: string, strict = false): Promise<number | null> {
    const out = await this.dbus('GetConnectionUnixProcessID', name).catch((error: unknown) => { if (strict) throw error; return ''; });
    const pid = parsePid(out);
    if (pid === null && strict) throw new Error(`owner of ${name} can't be read`);
    return pid;
  }

  private async matchByPid(names: string[], ancestors: number[], strict = false): Promise<string | null> {
    for (const name of names) {
      const pid = await this.connectionPid(name, strict);
      if (pid !== null && ancestors.some((a) => isSameOrDescendant(pid, a, this.ppidOf))) return name;
    }
    return null;
  }

  private async matchFlatpak(names: string[], flatpakId: string, strict = false): Promise<string | null> {
    if (!FLATPAK_ID_RE.test(flatpakId)) return null;
    const byName = names.find((n) => busNameMatchesFlatpak(n, flatpakId));
    if (byName) return byName;
    for (const name of names) {
      const entry = parseStringProperty(
        await this.player(name, 'org.freedesktop.DBus.Properties.Get', 'org.mpris.MediaPlayer2', 'DesktopEntry').catch(() => ''),
      );
      if (entry && entry.toLowerCase() === flatpakId.toLowerCase()) return name;
    }
    const ps = await this.run('flatpak', ['ps', '--columns=application,pid,child-pid']).catch((error: unknown) => { if (strict) throw error; return ''; });
    const hostPids = parseFlatpakPs(ps, flatpakId);
    return hostPids.length ? this.matchByPid(names, hostPids, strict) : null;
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

  private async findPlayer(windowId: string, flatpakId?: string, strict = false): Promise<string | null> {
    const names = parseBusNames(await this.dbus('ListNames')).filter((n) => n.startsWith(MPRIS_PREFIX));
    return names.length === 0 ? null : this.matchPlayer(windowId, names, flatpakId, strict);
  }

  private async matchPlayer(windowId: string, names: string[], flatpakId?: string, strict = false): Promise<string | null> {
    if (flatpakId) return this.matchFlatpak(names, flatpakId, strict);
    const windowPid = await this.wm.pidOf(windowId);
    if (!windowPid && strict) throw new Error(`window ${windowId} has no readable process`);
    return windowPid ? this.matchByPid(names, [windowPid], strict) : null;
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
    // A failed ListNames, an owner or window process that can't be read: rejects. "No player"
    // must mean there is none, not that the bus didn't answer.
    return this.findPlayer(windowId, hints.flatpakId, true);
  }

  async send(player: string, action: SendAction, guard: () => boolean, locked?: () => Promise<boolean>): Promise<SendOutcome> {
    const status = await this.playbackStatus(player);
    return sendSteps(status, action, guard, locked, () => this.command(player, action, action === 'Pause' ? 'Paused' : 'Playing'));
  }

  async playbackStatus(player: string): Promise<PlaybackStatus | null> {
    if (!player.startsWith(MPRIS_PREFIX) || !BUS_NAME_RE.test(player)) return null;
    return parsePlaybackStatus(
      await this.player(player, 'org.freedesktop.DBus.Properties.Get', 'org.mpris.MediaPlayer2.Player', 'PlaybackStatus').catch(() => ''),
    );
  }

  async pausePlayer(player: string): Promise<boolean> {
    return await this.playbackStatus(player) === 'Playing' && this.command(player, 'Pause', 'Paused');
  }

  async playPlayer(player: string, locked: () => Promise<boolean>): Promise<PlayOutcome> {
    if (await this.playbackStatus(player) !== 'Paused') return 'failed';
    if (await locked().catch(() => true)) return 'locked';
    return await this.command(player, 'Play', 'Playing') ? 'playing' : 'failed';
  }

  /** Send `command`, then re-read the status until it is `to` (about a second at most). */
  private async command(player: string, command: 'Pause' | 'Play', to: PlaybackStatus): Promise<boolean> {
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
export class FakePlaybackController implements PlaybackController {
  windows = new Map<string, string>();
  status = new Map<string, PlaybackStatus>();
  /** Players that accept Pause/Play but don't change state (a site that ignores MPRIS). */
  ignores = new Set<string>();
  calls: string[] = [];
  /** Windows whose player lookup fails (the bus doesn't answer). */
  failing = new Set<string>();
  /** Called after each status read: tests change the world there, as a real await would let it. */
  onRead?: (player: string) => void;
  async playerForWindow(windowId: string): Promise<string | null> {
    if (this.failing.has(windowId)) throw new Error('ListNames failed');
    return this.windows.get(windowId) ?? null;
  }
  async send(player: string, action: SendAction, guard: () => boolean, locked?: () => Promise<boolean>): Promise<SendOutcome> {
    const status = await this.playbackStatus(player); // through playbackStatus, so a test may wrap it
    this.onRead?.(player);
    return sendSteps(status, action, guard, locked, async () => this.change(player, status!, action, action === 'Pause' ? 'Paused' : 'Playing'));
  }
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
