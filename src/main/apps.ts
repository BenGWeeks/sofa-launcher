import { execFile, spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { accessSync, constants, readFileSync } from 'node:fs';
import { basename, delimiter, join } from 'node:path';
import { promisify } from 'node:util';

import type { TileState } from '@shared/types';
import { isAllowedWebUrl } from './web-url';
import { NO_BROWSER, browserTile } from './browsers';
import type { InstalledBrowser } from '../shared/browsers';
import { launchArgv, withoutExtensions } from './argv';
import type { ResolvedApp } from './config';
import { shortError, type MediaController, type PauseOutcome } from './mpris';
import { WINDOW_GONE, isAppWindow, type WindowManager } from './windows';
import { keepsPlaying, type AppWindow } from './kept-music';

const run = promisify(execFile);

/** How long to keep looking for the window of an app whose Flatpak is already running. */
export const RUNNING_WINDOW_WAIT_MS = 3000;

/** Running Flatpak app ids, from `flatpak ps`. */
export async function flatpakRunning(id: string): Promise<boolean> {
  const { stdout } = await run('flatpak', ['ps', '--columns=application'], { timeout: 2000 });
  return flatpakListed(String(stdout), id);
}

/**
 * A launch command for the log, without what could be private: web addresses keep only their
 * origin and path (no query or fragment, which can carry tokens or search terms).
 */
export function redactCommand(file: string, args: string[]): string {
  const url = /(https?:\/\/[^\s?#]*)[?#]\S*/g;
  return [file, ...args].map((a) => a.replace(url, '$1?…')).join(' ');
}

/** `pgrep -f` pattern for a browser profile's processes, from its launch arguments. */
export function profilePattern(args: string[]): string | null {
  const dir = args.find((a) => a.startsWith('--user-data-dir='));
  if (!dir) return null;
  return `${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`;
}

/** Is the browser profile in these launch arguments (`--user-data-dir=…`) in use by a running process? */
export async function browserProfileRunning(args: string[]): Promise<boolean> {
  const pattern = profilePattern(args);
  if (!pattern) return false;
  try {
    const uid = process.getuid?.();
    await run('pgrep', [...(uid === undefined ? [] : ['-u', String(uid)]), '-f', '--', pattern], { timeout: 2000 });
    return true;
  } catch (e) {
    if ((e as { code?: unknown }).code === 1) return false; // no match
    throw e;
  }
}

/** Is `id` one of the lines of `flatpak ps --columns=application` output (any header ignored)? */
export function flatpakListed(stdout: string, id: string): boolean {
  return stdout.split('\n').some((line) => line.trim() === id);
}

/** A Flatpak application id: reverse DNS, at least three parts (never an option's value such as x86_64). */
const FLATPAK_ID_RE = /^[A-Za-z][\w-]*(\.[\w-]+){2,}$/;

/** The app id of a `flatpak run` operand (`id`, `id//branch`, `id/arch/branch`), or null if it is none. */
function flatpakRefId(operand: string | undefined): string | null {
  const parts = operand?.split('/') ?? [];
  if (parts.length !== 1 && parts.length !== 3) return null;
  return FLATPAK_ID_RE.test(parts[0]!) ? parts[0]! : null;
}

/**
 * The Flatpak an app runs as, for closing it: undefined if it isn't one; null if it is (its
 * `flatpak` field, or a command run by `flatpak`) but which one can't be told for certain. From
 * the command: `flatpak [--global options] run [--options, --opt=value] <app ref>`, the first
 * operand after `run` being the app (an option's separate value, such as `--arch x86_64`, can't be
 * told from it: refused). A leading `env` (its options and NAME=value settings) is
 * skipped; `flatpak` anywhere else in the command makes it a Flatpak that can't be told (refused). The field alone counts only for a desktop app with no command; with a
 * command, the two must agree. Such an app is never closed: its windows' process ids are the
 * sandbox's, never this system's.
 */
export function flatpakIdOf(app: Pick<ResolvedApp, 'flatpak' | 'command' | 'type'>): string | null | undefined {
  let command = app.command ?? [];
  // `env [options] [NAME=value…] flatpak run …`: the program is the one env runs.
  if (command[0] && basename(command[0]) === 'env') {
    let at = 1;
    while (at < command.length && (command[at]!.startsWith('-') || /^[A-Za-z_]\w*=/.test(command[at]!))) at++;
    command = command.slice(at);
  }
  const [program, ...args] = command;
  // Run by `flatpak` somewhere in the command, but not as one that can be read: which app can't be told.
  let fromCommand: string | null | undefined = (app.command ?? []).some((arg) => basename(arg) === 'flatpak') ? null : undefined;
  if (program && basename(program) === 'flatpak') {
    const verb = args.findIndex((arg) => !arg.startsWith('-'));
    const rest = args.slice(verb + 1);
    fromCommand = verb >= 0 && args[verb] === 'run' ? flatpakRefId(rest.find((arg) => !arg.startsWith('-'))) : null;
  }
  if (!app.flatpak) return fromCommand;
  if (!app.command) return app.type === 'desktop' ? app.flatpak : null;
  return fromCommand === app.flatpak ? app.flatpak : null;
}

/** One of this user's processes (the Uid line of /proc/<pid>/status): never another user's, or root's. */
function ownProcess(pid: number): boolean {
  try {
    const uid = /^Uid:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1];
    return uid !== undefined && typeof process.getuid === 'function' && Number(uid) === process.getuid();
  } catch {
    return false;
  }
}

/** A window of an app and the process it reports (_NET_WM_PID), as read together. */
export interface WindowPair { window: string; pid: number | null }

export type Spawner = (file: string, args: string[]) => Pick<ChildProcess, 'pid' | 'kill' | 'once' | 'unref'>;

const defaultSpawner: Spawner = (file, args) =>
  nodeSpawn(file, args, { detached: true, stdio: 'ignore', shell: false });

/** Is `file` executable, either as a path or on $PATH? */
export function isExecutable(file: string, path = process.env.PATH ?? ''): boolean {
  const candidates = file.includes('/') ? [file] : path.split(delimiter).filter(Boolean).map((d) => join(d, file));
  return candidates.some((c) => {
    try {
      accessSync(c, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

export interface OpenResult {
  ok: boolean;
  message?: string;
  /** True when an already-running window was brought forward instead of launching. */
  activated?: boolean;
}

export interface OpenOptions {
  /** Open this URL instead of the app's own (web apps only; must be HTTPS or loopback/LAN HTTP). */
  url?: string;
  /** A two-app presentation keeps both players running. Ordinary navigation pauses the previous app. */
  pausePrevious?: boolean;
}

export interface AppManagerOptions {
  dataDir: string;
  browserFor?: (app: ResolvedApp) => InstalledBrowser | null;
  browserExtensionPath?: string;
  /**
   * Get a web app's profile ready just before it starts. Throws when the app must not start;
   * returns extension folders that could not be prepared, which then start without them
   * (the games helper fails open: a game never waits on it).
   */
  prepareWebApp?: (app: ResolvedApp, browser: InstalledBrowser) => readonly string[] | void;
  /** Windows hosted by Sofa have no separately killable process. */
  managed?: {
    open(app: ResolvedApp): Promise<string>;
    close(app: ResolvedApp): Promise<boolean>;
    pause(app: ResolvedApp): Promise<void>;
  };
  flatpakInstalled?: (id: string) => Promise<boolean>;
  /**
   * Is this app's process running right now (its Flatpak, or its browser profile)? Used when its
   * window can't be found: starting a single-instance app again hands off to the running copy,
   * which opens a second window (Netflix then refuses to play) or knocks it out of full screen.
   * Given the command Sofa would run. Optional: without it, no window means "not running".
   */
  appRunning?: (app: ResolvedApp, file: string, args: string[]) => Promise<boolean>;
  /** Diagnostic lines (journal): which apps were started, brought forward, or not found. */
  log?: (line: string) => void;
  onToast?: (text: string) => void;
  onStateChanged?: () => void;
  spawner?: Spawner;
  isExecutable?: (f: string) => boolean;
  /** Pauses the app being left (MPRIS). Optional; best effort. */
  media?: MediaController;
  /** Whether a process is this user's (Close apps never signals another's); /proc by default. */
  ownProcess?: (pid: number) => boolean;
  /** Awaitable Flatpak command runner; bounded to five seconds. */
  runCommand?: (file: string, args: string[], options: { timeout: number }) => Promise<unknown>;
  /** Signals process-tree kills for apps we didn't spawn ourselves. */
  killPid?: (pid: number) => void;
  /** Called when an app has been opened (spawned or activated); the watchdog hooks in here. */
  onOpened?: (app: ResolvedApp, spawned: boolean) => void;
  /** Called when an app was closed by us, or its spawn failed: nothing left to watch. */
  onClosed?: (app: ResolvedApp) => void;
  /** Called when an opened app has become the app in front (however the open was asked for). */
  onForeground?: (app: ResolvedApp) => void;
  /** The Docker tile (type "containers"): set up?, and its summary dot. Opened by the launcher itself. */
  containers?: { ready(): boolean; status(): TileState['status'] };
  /**
   * Demo/screenshot mode: never start, probe or signal a real process. Launches and closes
   * that would need one are logged and refused; already-"running" (fake) windows still activate.
   */
  demo?: boolean;
}

/**
 * Launches apps, brings already-running ones to the front (never reloading),
 * pauses the one being left, and closes the ones it started.
 */
export class AppManager {
  private started = new Map<string, { app: ResolvedApp; child: Pick<ChildProcess, 'pid' | 'kill'> }>();
  /** Apps being launched right now (a held OK button must not spawn twice). */
  private launching = new Map<string, { controller: AbortController; generation: number }>();
  private navigationGeneration = 0;
  private foregroundAppId: string | null = null;
  /** Apps opened or adopted through Sofa during this session. */
  private sessionApps = new Set<string>();
  private failed = new Set<string>();
  private installations = new Map<string, { expires: number; result: Promise<boolean> }>();
  lastAppId: string | null = null;
  /** Counts every open of an app and every app made current (markCurrent): what the remote's buttons remember lasts until it changes (kept-music.ts). */
  private switchCount = 0;

  constructor(
    private apps: ResolvedApp[],
    private wm: WindowManager,
    private opts: AppManagerOptions,
  ) {}

  /** Hidden from home / panel / chooser, but still opened, found and closed by id. */
  private visible: ResolvedApp[] | null = null;

  /** `apps`: everything that can be opened by id; `visible`: what the home screen lists (default: all). */
  setApps(apps: ResolvedApp[], visible?: ResolvedApp[]) {
    this.apps = apps;
    this.visible = visible ?? null;
  }

  get(id: string) {
    return this.apps.find((a) => a.id === id);
  }

  list(): ResolvedApp[] {
    return this.apps;
  }

  /** The visible apps' tiles (home screen, panel, screen-in-screen chooser). */
  async states(): Promise<TileState[]> {
    return Promise.all((this.visible ?? this.apps).map((a) => this.tileState(a, true)));
  }

  /** Tiles for any apps (Edit home screen), with installed state but no window lookups. */
  async tiles(apps: ResolvedApp[]): Promise<TileState[]> {
    return Promise.all(apps.map((a) => this.tileState(a, false)));
  }

  private async tileState(a: ResolvedApp, withRunning: boolean): Promise<TileState> {
    const browser = this.opts.browserFor?.(a) ?? null;
    a = browserTile(a, browser);
    let file = '';
    try { if (a.type !== 'camera' && a.type !== 'containers' && a.type !== 'piggy') file = launchArgv(a, { dataDir: this.opts.dataDir, browser })[0]; } catch { /* not launchable */ }
    const status = a.type === 'containers' ? this.opts.containers?.status() : undefined;
    return {
      id: a.id,
      name: a.name,
      type: a.type,
      brand: a.brand,
      image: a.image,
      ...(a.group ? { group: a.group } : {}),
      ...(a.artVersion ? { artVersion: a.artVersion } : {}),
      ...(status ? { status } : {}),
      installed: file || a.type === 'camera' || a.type === 'containers' || a.type === 'piggy' ? await this.installed(a, file) : false,
      running: withRunning && !this.failed.has(a.id) && (await this.wm.findByClass(a.wmClass).catch((): string[] => [])).length > 0,
    };
  }

  /**
   * The running apps set to keep playing when left (`pauseWhenLeft = false`: music), each with
   * its first window, in config order. Never Nod.ie, a game or a camera. For the voice hold,
   * the remote's player buttons on Home and Nod.ie's "pause the music" (kept-music.ts).
   */
  async keptWindows(): Promise<AppWindow<ResolvedApp>[]> {
    const out: AppWindow<ResolvedApp>[] = [];
    for (const app of this.apps) {
      if (!keepsPlaying(app)) continue;
      const [windowId] = await this.wm.findByClass(app.wmClass).catch((): string[] => []);
      if (windowId) out.push({ app, windowId });
    }
    return out;
  }

  /** How many times an app has been opened or made current: changes whenever you go to an app. */
  get switches(): number {
    return this.switchCount;
  }

  async isRunning(id: string): Promise<boolean> {
    const app = this.get(id);
    return !!app && (await this.wm.findByClass(app.wmClass).catch((): string[] => [])).length > 0;
  }

  /**
   * Which of our apps owns this X11 window, if any. One WM_CLASS read when
   * possible; otherwise one search per app.
   */
  async appForWindow(windowId: string | null): Promise<ResolvedApp | null> {
    if (!windowId) return null;
    const classes = (await this.wm.classOf(windowId).catch((): string[] => [])).map((c) => c.toLowerCase());
    if (classes.length) return this.apps.find((a) => classes.includes(a.wmClass.toLowerCase())) ?? null;
    for (const a of this.apps) {
      if ((await this.wm.findByClass(a.wmClass).catch((): string[] => [])).includes(windowId)) return a;
    }
    return null;
  }

  private async installed(app: ResolvedApp, file: string): Promise<boolean> {
    if (app.type === 'camera') return !!this.opts.managed;
    if (app.type === 'containers') return this.opts.containers?.ready() ?? false;
    if (app.type === 'piggy') return true;
    if (!app.flatpak) return (this.opts.isExecutable ?? isExecutable)(file);
    const cached = this.installations.get(app.flatpak);
    if (cached && cached.expires > Date.now()) return cached.result;
    const probe = this.opts.flatpakInstalled ?? (this.opts.demo ? async () => true : async (id: string) => {
      await run('flatpak', ['info', id], { timeout: 5000 });
      return true;
    });
    const result = probe(app.flatpak).catch(() => false);
    this.installations.set(app.flatpak, { expires: Date.now() + 60_000, result });
    return result;
  }

  async open(id: string, options: OpenOptions = {}): Promise<OpenResult> {
    const app = this.get(id);
    if (!app) return { ok: false, message: `Unknown app: ${id}` };
    // The containers view is a launcher screen, not a window (index.ts opens it before reaching here).
    if (app.type === 'containers' || app.type === 'piggy') return { ok: false, message: `${app.name} opens from the home screen` };
    this.switchCount++;
    const generation = ++this.navigationGeneration;
    const pending = this.launching.get(id);
    if (pending) {
      pending.generation = generation;
      this.opts.log?.(`Open: ${app.name} is already opening; not starting it again`);
      return { ok: true };
    }
    const controller = new AbortController();
    const launch = { controller, generation };
    this.launching.set(id, launch);
    const cancelled = () => controller.signal.aborted;
    const current = () => launch.generation === this.navigationGeneration && !cancelled();
    const opened = async (spawned: boolean, window: string): Promise<OpenResult> => {
      this.opts.onOpened?.(app, spawned);
      if (!current()) return { ok: false };
      await this.wm.activate(window);
      if (!current()) return { ok: false };
      this.sessionApps.add(id);
      const previous = this.lastAppId;
      this.lastAppId = id;
      this.foregroundAppId = id;
      this.opts.onForeground?.(app);
      if (previous && previous !== id && options.pausePrevious !== false) {
        void this.pause(previous, launch.generation).then((outcome) => {
          if (outcome && !outcome.paused && outcome.kept) this.opts.log?.(`Open: ${this.get(previous)?.name ?? previous} keeps playing (${outcome.reason})`);
        });
      }
      return spawned ? { ok: true } : { ok: true, activated: true, message: `→ ${app.name}` };
    };
    this.failed.delete(id);
    let spawnFailed = false;
    const fail = (text: string) => {
      if (spawnFailed) return;
      spawnFailed = true;
      this.failed.add(id);
      this.started.delete(id);
      if (this.lastAppId === id) this.lastAppId = null;
      controller.abort();
      this.opts.onClosed?.(app);
      if (launch.generation === this.navigationGeneration) this.opts.onToast?.(text);
      this.opts.onStateChanged?.();
    };
    try {
      const log = this.opts.log ?? (() => undefined);
      let searchFailed = false;
      let existing = await this.wm.findByClass(app.wmClass).catch((error: unknown): string[] => {
        searchFailed = true;
        log(`Open: ${app.name}: window search for "${app.wmClass}" failed: ${String(error)}`);
        return [];
      });
      if (!current()) return { ok: false };
      if (app.type === 'camera') {
        if (this.opts.demo) return { ok: false, message: `${app.name} isn't launched in demo mode` };
        if (!this.opts.managed) return { ok: false, message: 'Camera inputs are not configured' };
        if (options.url) return { ok: false, message: 'Camera inputs cannot open arbitrary URLs' };
        try {
          const window = await this.opts.managed.open(app);
          if (!current()) { if (!existing.length) await this.opts.managed.close(app); return { ok: false }; }
          return await opened(!existing.length, window);
        } catch { return { ok: false, message: `${app.name} could not open` }; }
      }
      const activateExisting = async (): Promise<OpenResult> => {
        const window = existing[existing.length - 1]!;
        log(`Open: ${app.name} already running, bringing window ${window} forward (${existing.length} found)`);
        try {
          return await opened(false, window);
        } catch (error) {
          // Not caught, this left the remote with no feedback and every later press failing the same way.
          log(`Open: ${app.name}: couldn't bring window ${window} forward: ${String(error)}`);
          return { ok: false, message: `${app.name} is open but couldn't be brought forward` };
        }
      };
      if (existing.length > 0) return activateExisting();
      if (options.url && (app.type !== 'web' || !isAllowedWebUrl(options.url))) {
        return { ok: false, message: `${app.name} can't open that URL` };
      }
      const browser = this.opts.browserFor?.(app) ?? null;
      if (app.type === 'web' && !browser) return { ok: false, message: NO_BROWSER };
      const [file, launchArgs] = launchArgv(options.url ? { ...app, url: options.url } : app, { dataDir: this.opts.dataDir, browserExtensionPath: this.opts.browserExtensionPath, browser });
      let args = launchArgs;
      if (this.opts.appRunning && !this.opts.demo) {
        const found = await this.awaitRunningWindow(app, file, args, current, searchFailed, log);
        if (!current()) return { ok: false };
        if (found === 'unsearchable') {
          // Starting it again would hand off to the running copy: a second window, or out of full screen.
          return { ok: false, message: `${app.name} is running, but its window can't be found` };
        }
        existing = found;
        if (existing.length > 0) return activateExisting();
      }
      // The one place a launch becomes a process: never in demo mode (games, Steam, Flatpaks, anything).
      if (this.opts.demo) {
        console.log(`[demo] not launching ${app.name}: ${[file, ...args].join(' ')}`);
        return { ok: false, message: `${app.name} isn't launched in demo mode` };
      }
      const installed = await this.installed(app, file);
      if (!current()) return { ok: false };
      if (!installed) return { ok: false, message: `${app.name} isn't installed` };
      const startedAt = Date.now();
      let child: ReturnType<Spawner>;
      try {
        if (app.type === 'web') {
          const unprepared = this.opts.prepareWebApp?.(app, browser!);
          if (unprepared?.length) args = withoutExtensions(args, unprepared);
        }
        log(`Open: starting ${app.name}: ${redactCommand(file, args)}`);
        child = (this.opts.spawner ?? defaultSpawner)(file, args);
      } catch {
        fail(`${app.name} couldn't start`);
        return { ok: false };
      }
      this.started.set(id, { app, child });
      child.once('error', () => {
        if (this.started.get(id)?.child === child) fail(`${app.name} couldn't start`);
      });
      child.once('exit', (code) => {
        if (this.started.get(id)?.child !== child) return;
        if (code !== 0 && Date.now() - startedAt < 2000) fail(`${app.name} couldn't start`);
        // A clean wrapper exit can hand off to another process. Keep discovering
        // and retain ownership/watchdog coverage of the matching window.
      });
      child.unref();
      // Keep the reservation until discovery and activation finish, even for slow starters.
      // Games may first install updates or compile shaders: give them longer.
      const deadline = startedAt + (app.group === 'games' ? 120_000 : 20_000);
      while (!cancelled() && Date.now() < deadline) {
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            controller.signal.removeEventListener('abort', done);
            resolve();
          };
          const timer = setTimeout(done, 500);
          controller.signal.addEventListener('abort', done, { once: true });
        });
        if (cancelled()) return { ok: false };
        const windows = await this.wm.findByClass(app.wmClass).catch((): string[] => []);
        if (cancelled()) return { ok: false };
        if (windows.length) {
          log(`Open: ${app.name} window ${windows[windows.length - 1]} appeared after ${Date.now() - startedAt} ms`);
          return await opened(true, windows[windows.length - 1]!);
        }
      }
      if (!cancelled()) {
        log(`Open: ${app.name} showed no "${app.wmClass}" window within ${deadline - startedAt} ms`);
        fail(`${app.name} didn't open`);
      }
      return { ok: false };
    } finally {
      if (this.launching.get(id) === launch) this.launching.delete(id);
    }
  }

  /**
   * The app's Flatpak is running but its window wasn't found (still mapping, or a lookup that
   * failed). Look again for a few seconds before starting it a second time. Returns the windows
   * found; [] when it isn't running or never showed one; 'unsearchable' when every window
   * search failed, so whether it has a window is unknown and it must not be started again.
   */
  private async awaitRunningWindow(app: ResolvedApp, file: string, args: string[], current: () => boolean, searchFailed: boolean, log: (line: string) => void): Promise<string[] | 'unsearchable'> {
    const running = await this.opts.appRunning!(app, file, args).catch((error: unknown) => {
      log(`Open: ${app.name}: couldn't check whether it is running: ${String(error)}`);
      return false;
    });
    if (!running) return [];
    log(`Open: ${app.name} is running but no "${app.wmClass}" window was found; looking again`);
    const deadline = Date.now() + RUNNING_WINDOW_WAIT_MS;
    let lastError: unknown = searchFailed ? 'the first search failed' : null;
    while (current() && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 250));
      try {
        const windows = await this.wm.findByClass(app.wmClass);
        lastError = null;
        if (windows.length) return windows;
      } catch (error) { lastError = error; }
    }
    if (!current()) {
      log(`Open: ${app.name}: stopped looking for its window (the user moved on)`);
      return [];
    }
    if (lastError !== null) {
      log(`Open: ${app.name} is running but its window search keeps failing (${String(lastError)}); not starting a second copy`);
      return 'unsearchable';
    }
    // Say what windows there are, so a window that exists but isn't found can be diagnosed.
    const windows = await this.wm.describeClass?.(app.wmClass).catch(() => []) ?? [];
    log(`Open: ${app.name} windows: ${windows.length ? windows.map((w) => `${w.id} ${w.mapped ? 'mapped' : 'unmapped'}${w.managed ? ` [${w.states.join(',') || 'no state'}]` : ' (not managed)'}`).join('; ') : 'none'}`);
    log(`Open: ${app.name} is running but has no window after ${RUNNING_WINDOW_WAIT_MS} ms; starting it again to open one`);
    return [];
  }

  /** The app the user is in now (null on Home or while switching). */
  get foreground(): string | null {
    return this.foregroundAppId;
  }

  /**
   * Pause an app's media player (MPRIS), if it has one. Best effort: never rejects. Resolves to
   * what happened, for the log; null when nothing was tried (a game without `pauseWhenLeft = true`,
   * an unknown app, no player support at all). An app with `pauseWhenLeft = false` is left playing: `kept` in the outcome.
   */
  async pause(id: string, generation = this.navigationGeneration): Promise<PauseOutcome | null> {
    const app = this.get(id);
    const shouldPause = () => generation === this.navigationGeneration && this.foregroundAppId !== id;
    const cancelled = (): PauseOutcome => ({ paused: false, reason: this.foregroundAppId === id ? 'it is in front again' : 'cancelled: Sofa moved on before it was paused' });
    if (app?.type === 'camera') {
      if (!this.opts.managed) return null;
      if (!shouldPause()) return cancelled();
      try {
        await this.opts.managed.pause(app);
        return { paused: true, player: 'camera', confirmed: true };
      } catch (error) {
        return { paused: false, reason: shortError(error) };
      }
    }
    if (!app || !this.opts.media) return null;
    // Games get nothing when left: Home and switching apps leave them exactly as they were. A
    // game that opts in with an explicit `pauseWhenLeft = true` (its music should stop: Pallasite)
    // is paused like any other app: Home has already sent its pause key (pauseKeyBeforeHome),
    // and this pauses its player (MPRIS) as a backstop.
    if (app.group === 'games' && app.pauseWhenLeft !== true) return null;
    // Music (TIDAL, Spotify) plays on behind another app, Nod.ie or Home: config or catalogue
    // `pauseWhenLeft = false`. Every way of leaving an app (switching, Home, screen-in-screen)
    // comes through here. While you talk to Nod.ie the voice hold (media-hold.ts) pauses it
    // behind whatever is in front, and plays it again after, through keptWindows().
    if (app.pauseWhenLeft === false) return { paused: false, reason: 'pauseWhenLeft = false', kept: true };
    try {
      const [first] = await this.wm.findByClass(app.wmClass);
      if (!first) return { paused: false, reason: `no "${app.wmClass}" window` };
      if (!shouldPause()) return cancelled();
      const outcome = await this.opts.media.pauseWindow(first, { flatpakId: app.flatpak, shouldPause });
      return !outcome.paused && outcome.reason === 'cancelled' ? cancelled() : outcome;
    } catch (error) {
      return { paused: false, reason: `couldn't look for its window: ${String(error)}` };
    }
  }

  /**
   * Graceful close of one app; true only if something was actually signalled.
   * Chromium browsers exit cleanly on SIGTERM. `flatpak run` leaves a bwrap parent that doesn't
   * forward signals, so flatpak apps get `flatpak kill`. Apps we didn't spawn are
   * signalled via their windows' PIDs.
   */
  async close(id: string): Promise<boolean> {
    this.navigate();
    if (!this.started.has(id)) this.launching.get(id)?.controller.abort();
    const app = this.get(id);
    if (!app) return false;
    // No `flatpak kill`, SIGTERM or window-PID signal in demo mode: nothing real is ours to close.
    if (this.opts.demo) {
      console.log(`[demo] not closing ${app.name}`);
      return false;
    }
    const flatpakId = app.flatpak;
    const ours = this.started.get(id);
    let closed = false;
    try {
      if (app.type === 'camera') {
        closed = await this.opts.managed?.close(app) ?? false;
      } else if (flatpakId) {
        // Only forget ownership once flatpak confirms the kill succeeded.
        if (ours || (await this.wm.findByClass(app.wmClass).catch((): string[] => [])).length > 0) {
          await (this.opts.runCommand ?? run)('flatpak', ['kill', flatpakId], { timeout: 5000 });
          closed = true;
        }
      } else {
        // A hand-off command (`steam -applaunch`) may be the Steam client itself: never signal it.
        if (ours && !app.handOff) {
          try { closed = ours.child.kill('SIGTERM'); } catch { /* wrapper already exited */ }
        }
        // Desktop wrappers may have exited or handed off to a different PID.
        // Also signal the actual selected app windows, avoiding duplicate signals.
        const pids = new Set<number>();
        for (const w of await this.wm.findByClass(app.wmClass).catch((): string[] => [])) {
          const pid = await this.wm.pidOf(w);
          if (pid && pid !== process.pid && !(closed && pid === ours?.child.pid) && !(app.handOff && pid === ours?.child.pid)) pids.add(pid);
        }
        const kill = this.opts.killPid ?? ((p: number) => process.kill(p, 'SIGTERM'));
        for (const pid of pids) {
          try {
            kill(pid);
            closed = true;
          } catch {
            /* already gone */
          }
        }
      }
    } catch {
      closed = false;
    }
    if (!closed) return false;
    this.launching.get(id)?.controller.abort();
    this.started.delete(id);
    this.sessionApps.delete(id);
    if (this.lastAppId === id) this.lastAppId = null;
    this.opts.onClosed?.(app);
    return true;
  }

  /**
   * Whether the app has a window: null if that couldn't be read (never taken for "not running").
   */
  async runningRead(id: string): Promise<boolean | null> {
    const app = this.get(id);
    if (!app) return false;
    try {
      return (await this.wm.findByClass(app.wmClass, { strict: true })).length > 0;
    } catch {
      return null;
    }
  }

  /** Every window of the app's class, app window or not: null if they couldn't be read. */
  private async anyWindows(app: ResolvedApp): Promise<boolean | null> {
    try {
      return (this.wm.describeClass ? await this.wm.describeClass(app.wmClass) : await this.wm.findByClass(app.wmClass, { strict: true })).length > 0;
    } catch {
      return null;
    }
  }

  /**
   * The app's windows, mapped or not (app windows only, not a browser's helper windows), and the
   * process each reports (_NET_WM_PID; null if none): what a Close apps row lists and closes.
   * Null if they couldn't be read (a window search or description that failed or timed out):
   * never taken for "no windows".
   */
  async windowPairs(id: string): Promise<WindowPair[] | null> {
    const app = this.get(id);
    if (!app) return [];
    try {
      const ids = this.wm.describeClass
        ? (await this.wm.describeClass(app.wmClass)).filter(isAppWindow).map((w) => w.id)
        : await this.wm.findByClass(app.wmClass, { strict: true });
      // A process id that couldn't be read fails the read: never taken for a window naming none.
      // A window gone meanwhile (WINDOW_GONE) is left out.
      const pidOf = (window: string) => (this.wm.readPid ? this.wm.readPid(window) : this.wm.pidOf(window));
      const pairs = await Promise.all(ids.map(async (window) => ({ window, pid: await pidOf(window) })));
      return pairs.filter((w): w is WindowPair => w.pid !== WINDOW_GONE);
    } catch {
      return null;
    }
  }

  /**
   * Close apps' close: only the instance its row listed (`listed`, the windows and processes read
   * with the list the user confirmed), never one opened since. `isListedApp`: whether an app entry
   * is the one the row named (its launch identity), for Sofa's own child.
   *
   * - 'gone': none of the listed windows is left, and no other window of the app.
   * - 'changed' (nothing done): a window the list didn't show belongs to another process.
   * - 'opening': it is being opened again: nothing done.
   * - 'refused': it couldn't be closed safely (nothing signalled): the windows couldn't be read
   *   (when listed, `listed` null, or now), a listed window's process changed or can't be read
   *   now, a Flatpak can't be told for certain, or nothing was listed and Sofa has no child of the
   *   row's app to signal.
   * - 'closed': signalled.
   *
   * Only this user's processes are ever signalled (/proc): a process id inside a sandbox means
   * nothing here. A process is signalled only if a listed window still reports it and it owns no
   * window the list didn't show. Sofa's own child of the row's app is signalled only if a listed
   * window still reports it, or if every listed window named no process when listed and still
   * names none (an SDL, Wine or Proton game) and every window of the app is listed, or if the list
   * read no window of it and it has none now (of any kind). A Flatpak (by config, or a command run by `flatpak`) is never signalled
   * through its windows or its `flatpak run` child: `flatpak kill <app>` runs only while every
   * window of the app is a listed one, and no other app here runs as that Flatpak. It kills every
   * running instance of that Flatpak, a windowless one too: the row is the app.
   */
  async closeListed(id: string, listed: readonly WindowPair[] | null, isListedApp: (app: ResolvedApp) => boolean): Promise<'closed' | 'gone' | 'changed' | 'opening' | 'refused'> {
    const app = this.get(id);
    if (!app) return 'gone';
    if (app.type === 'camera') return (await this.close(id)) ? 'closed' : 'gone';
    if (this.launching.has(id)) return 'opening';
    if (!listed) return 'refused'; // its windows couldn't be read for the list
    this.navigate();
    if (this.opts.demo) {
      console.log(`[demo] not closing ${app.name}`);
      return 'gone';
    }
    const ours = this.started.get(id);
    const child = ours && !app.handOff && isListedApp(ours.app) ? ours.child : null;
    const flatpak = flatpakIdOf(app);
    const mine = this.opts.ownProcess ?? ownProcess;
    const childOurs = !!child?.pid && mine(child.pid);
    const listedPid = new Map(listed.map((w) => [w.window, w.pid]));
    const now = await this.windowPairs(id);
    if (!now) return 'refused';
    const still = now.filter((w) => listedPid.has(w.window));
    const others = now.filter((w) => !listedPid.has(w.window));
    /** Processes still behind a listed window, as listed. */
    const same = new Set(still.filter((w) => w.pid !== null && listedPid.get(w.window) === w.pid).map((w) => w.pid!));
    /** A window of the listed instance: listed and reporting the same, or (not a Flatpak) of a listed process. */
    const belongs = (w: WindowPair) => (listedPid.has(w.window) && listedPid.get(w.window) === w.pid) || (flatpak === undefined && w.pid !== null && same.has(w.pid));
    let signalled = false;
    try {
      if (!listed.length) {
        // No window listed: only Sofa's own child of the row's app, and only while it has no window
        // at all now (an app window or not); never a Flatpak's (`flatpak run` ends no app).
        if (flatpak !== undefined || !child || !childOurs || (await this.anyWindows(app)) !== false) return 'refused';
        try { signalled = child.kill('SIGTERM'); } catch { /* already exited */ }
      } else if (!still.length) {
        return others.length ? 'changed' : 'gone';
      } else if (still.some((w) => listedPid.get(w.window) !== null && w.pid !== listedPid.get(w.window))) {
        return 'refused'; // a listed window's process changed, or can't be read now: never another instead
      } else if (flatpak !== undefined) {
        if (flatpak === null) return 'refused';
        // `flatpak kill` kills every instance of that Flatpak: never while another app here runs as it too,
        // or runs as a Flatpak this can't name (it could be the same one).
        if (this.apps.some((a) => a.id !== id && (flatpakIdOf(a) === flatpak || flatpakIdOf(a) === null))) return 'refused';
        if (others.length) return 'changed';
        await (this.opts.runCommand ?? run)('flatpak', ['kill', flatpak], { timeout: 5000 });
        signalled = true;
      } else {
        // Another instance's window: one whose process (unknown, or other) owns no listed window.
        if (others.some((w) => !belongs(w))) return 'changed';
        const nameless = listed.every((w) => w.pid === null) && still.every((w) => w.pid === null);
        if (child && childOurs && (same.has(child.pid!) || (nameless && !others.length))) {
          try { signalled = child.kill('SIGTERM'); } catch { /* wrapper already exited */ }
        }
        const kill = this.opts.killPid ?? ((p: number) => process.kill(p, 'SIGTERM'));
        for (const pid of same) {
          if (pid === process.pid || (signalled && pid === child?.pid) || (app.handOff && pid === ours?.child.pid) || !mine(pid)) continue;
          try { kill(pid); signalled = true; } catch { /* already gone */ }
        }
      }
    } catch {
      return 'refused';
    }
    if (!signalled) return 'refused';
    // Sofa's bookkeeping goes only if nothing but the listed instance is there: not for an
    // instance opened (or brought forward) while it was being closed.
    const after = await this.windowPairs(id);
    const reopened = !after || this.started.get(id) !== ours || this.launching.has(id) || after.some((w) => !belongs(w));
    if (!reopened) {
      this.started.delete(id);
      this.sessionApps.delete(id);
      if (this.lastAppId === id) this.lastAppId = null;
      this.opts.onClosed?.(app);
    }
    return 'closed';
  }

  /**
   * An app that is on screen without having just been opened (the main app when a pinned camera
   * closes) becomes the current app, so Home pauses it. `inFront` is false while Home covers it.
   */
  markCurrent(id: string, inFront: boolean): void {
    if (!this.get(id)) return;
    this.switchCount++;
    this.lastAppId = id;
    if (inFront) this.foregroundAppId = id;
  }

  /** Invalidate pending focus and pause requests when showing the launcher/Home. */
  navigate(): void {
    this.navigationGeneration++;
    this.foregroundAppId = null;
  }

  /** Graceful close of every app this launcher started. */
  async closeStarted(): Promise<void> {
    this.navigate();
    for (const [id, { controller }] of this.launching) {
      if (!this.started.has(id)) controller.abort();
    }
    await Promise.all([...this.started].filter(([, { app }]) => !app.keepOnClose).map(([id]) => this.close(id)));
  }

  startedIds(): string[] {
    return [...this.started.keys()];
  }

  /** Close apps used through Sofa, including windows that were already running. */
  async closeSession(): Promise<void> {
    this.navigate();
    for (const [id, { controller }] of this.launching) {
      if (!this.started.has(id)) controller.abort();
    }
    const ids = new Set([...this.sessionApps, ...this.started.keys()]);
    await Promise.all([...ids].filter((id) => !this.get(id)?.keepOnClose).map((id) => this.close(id)));
  }
}
