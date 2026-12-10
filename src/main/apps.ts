import { execFile, spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { basename, delimiter, join } from 'node:path';
import { promisify } from 'node:util';

import type { TileState } from '@shared/types';
import { isAllowedWebUrl } from './web-url';
import { NO_BROWSER, browserTile } from './browsers';
import type { InstalledBrowser } from '../shared/browsers';
import { launchArgv, withoutExtensions } from './argv';
import type { ResolvedApp } from './config';
import { shortError, type MediaController, type PauseOutcome } from './mpris';
import { isAppWindow, type WindowManager } from './windows';
import { isAssistant } from './assistant';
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

/** What closing one app signals: found once (AppManager.resolveClose), then closed exactly (closeTarget). */
export interface CloseTarget {
  /** The app as it was configured when resolved. */
  app: ResolvedApp;
  /** Every one of its windows, minimised ones too. */
  windows: string[];
  /**
   * The processes to signal: its windows' processes, not Sofa's own, and none that is, or is
   * below, a process Sofa started as another app (launchIdentity): only what was identified as this app.
   */
  pids: number[];
  /** The process Sofa started for it, only when it was started as this very app (launchIdentity). */
  ours?: { app: ResolvedApp; child: Pick<ChildProcess, 'pid' | 'kill'> };
  /**
   * The Flatpak instances to kill (a Flatpak app), each by its own instance id, never by app id:
   * only those Sofa launched for this app or holding one of its windows' processes, and never one
   * holding a process Sofa started as another app.
   */
  instances: FlatpakInstance[];
  /** What it is couldn't be told (`flatpak ps`, or the process table, couldn't be read): nothing of it is closed. */
  unreadable: boolean;
  /**
   * It is Nod.ie, or one of those windows or processes is hers (by window class, program, or as
   * the process Sofa started as her, or one below it, under any id).
   */
  assistant: boolean;
  /** The same for the same app, windows, processes and instances: a close confirmed for one snapshot is not one for another. */
  token: string;
}

/** What closeTarget came to. `instances`: a Flatpak app's instances killed, of those to kill. */
export interface CloseReport {
  closed: boolean;
  instances?: { killed: number; of: number };
}

/** One process, from /proc/<pid>/status: its parent, and its pid in each pid namespace (the innermost last). */
export interface ProcEntry {
  pid: number;
  ppid: number | null;
  nspid: number[];
}

/** Every process on this PC (/proc), for telling whose a process is. Rejects when /proc can't be listed. */
export async function readProcesses(): Promise<Map<number, ProcEntry>> {
  const table = new Map<number, ProcEntry>();
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const status = readFileSync(`/proc/${name}/status`, 'utf8');
      const ppid = /^PPid:\s*(\d+)/m.exec(status)?.[1];
      const nspid = /^NSpid:\s*([\d\s]+)$/m.exec(status)?.[1]?.trim().split(/\s+/).map(Number) ?? [Number(name)];
      table.set(Number(name), { pid: Number(name), ppid: ppid ? Number(ppid) : null, nspid });
    } catch { /* gone meanwhile */ }
  }
  return table;
}

/** `pid` and the processes above it (never init), as the table has them. */
export function ancestry(pid: number, table: Map<number, ProcEntry>, maxDepth = 64): number[] {
  const out: number[] = [];
  for (let p: number | null = pid; p !== null && p > 1 && out.length <= maxDepth && !out.includes(p); p = table.get(p)?.ppid ?? null) out.push(p);
  return out;
}

/** One running Flatpak instance: `flatpak ps` instance id, its wrapper's pid and its sandbox's first process. */
export interface FlatpakInstance {
  instance: string;
  pid: number;
  childPid?: number;
}

/** `flatpak ps --columns=application,instance,pid,child-pid`: the instances of `appId`. */
export function parseFlatpakInstances(stdout: string, appId: string): FlatpakInstance[] {
  const out: FlatpakInstance[] = [];
  for (const line of stdout.split('\n')) {
    const [application, instance, pid, childPid] = line.trim().split(/\s+/);
    if (application !== appId || !instance || !/^\d+$/.test(pid ?? '')) continue;
    out.push({ instance, pid: Number(pid), ...(childPid && /^\d+$/.test(childPid) ? { childPid: Number(childPid) } : {}) });
  }
  return out;
}

/** A Flatpak app's running instances, from `flatpak ps`. Rejects when they can't be listed. */
async function listFlatpakInstances(appId: string, runCommand?: AppManagerOptions['runCommand']): Promise<FlatpakInstance[]> {
  const result = await (runCommand ?? run)('flatpak', ['ps', '--columns=application,instance,pid,child-pid'], { timeout: 5000 });
  const stdout = (result as { stdout?: unknown } | undefined)?.stdout;
  if (typeof stdout !== 'string') throw new Error('flatpak ps gave nothing to read');
  return parseFlatpakInstances(stdout, appId);
}

/** A process's program names: its executable's base name and argv[0]'s. Empty when it can't be read. */
async function procProgram(pid: number): Promise<string[]> {
  const out: string[] = [];
  try { out.push(basename(readlinkSync(`/proc/${pid}/exe`))); } catch { /* gone, or not ours to read */ }
  try {
    const argv0 = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')[0];
    if (argv0) out.push(basename(argv0));
  } catch { /* gone */ }
  return out;
}

/**
 * What Sofa launched an app as. A process started under an id whose entry has changed since (a
 * config reload gave the id to another app) is that other launch, not this app: a close of this
 * app never signals it. Settings that don't change what runs (its name, pauseWhenLeft) don't count.
 */
export function launchIdentity(app: ResolvedApp): string {
  return JSON.stringify([app.id, app.type, app.url ?? null, app.command ?? null, app.flatpak ?? null, app.wmClass, app.catalogue ?? null, app.handOff ?? false]);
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
  /** Awaitable Flatpak command runner; bounded to five seconds. */
  runCommand?: (file: string, args: string[], options: { timeout: number }) => Promise<unknown>;
  /** Signals process-tree kills for apps we didn't spawn ourselves. */
  killPid?: (pid: number) => void;
  /** The program names a process runs as (its executable's and argv[0]'s base names), for the Nod.ie check before a close. */
  programOf?: (pid: number) => Promise<string[]>;
  /** A Flatpak app's running instances; rejects when they can't be listed. Default: `flatpak ps`. */
  flatpakInstances?: (appId: string) => Promise<FlatpakInstance[]>;
  /** Every process and its parent, to tell whose a process is before a close. Default: /proc (readProcesses). */
  processes?: () => Promise<Map<number, ProcEntry>>;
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

  /**
   * Counts every navigation (an open, Home, Menu, screen-in-screen stopping, a close): a step
   * decided at one count (going Home after a close) is not taken once it has moved on.
   */
  get generation(): number {
    return this.navigationGeneration;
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
   * What closing an app would signal, found once: the app as configured now, every one of its
   * windows (minimised ones too), their processes, the Flatpak instances to kill, and whether any
   * of it is Nod.ie. Ownership goes by process tree (readProcesses): a process that is, or is
   * below, one Sofa started as another app (launchIdentity) is never kept to be signalled (Nod.ie's
   * makes it `assistant`), the process Sofa started under this id only if it was started as this
   * very app, and a Flatpak app's instances only those Sofa launched for it or holding one of its
   * windows (by host pid, or by the pid inside the sandbox when that names one instance only),
   * never one holding another app's launch. closeTarget() signals exactly this, so a config
   * reload in between can't make a close reach another app. Null for an unknown app.
   */
  async resolveClose(id: string): Promise<CloseTarget | null> {
    const app = this.get(id);
    if (!app) return null;
    const identity = launchIdentity(app);
    const windows = await this.windowsOf(app.wmClass).catch((): string[] => []);
    // Demo mode never asks this PC's processes anything (nothing real is closed either).
    const table = this.opts.demo ? new Map<number, ProcEntry>() : await (this.opts.processes ?? readProcesses)().catch(() => null);
    let unreadable = table === null;
    const procs = table ?? new Map<number, ProcEntry>();
    const chain = (pid: number) => ancestry(pid, procs);
    // Every process Sofa started, by what it was started as (under any id).
    const tracked = [...this.started.values()].flatMap(({ app: as, child }) => (child.pid ? [{ pid: child.pid, as, same: launchIdentity(as) === identity }] : []));
    const foreign = (pids: number[]) => tracked.find((t) => !t.same && pids.includes(t.pid));
    const retained = this.started.get(id);
    const ours = retained && launchIdentity(retained.app) === identity ? retained : undefined;
    let assistant = isAssistant(app);
    const windowPids = new Set<number>();
    const pids = new Set<number>();
    const classes = new Set<string>();
    for (const w of windows) {
      const pid = await this.wm.pidOf(w).catch(() => null);
      for (const c of await this.wm.classOf(w).catch((): string[] => [])) classes.add(c);
      if (!pid || pid === process.pid) continue; // whose window it is can't be told: nothing to signal for it
      windowPids.add(pid);
      // A Flatpak window's pid is the one inside its sandbox: it only picks instances (below).
      if (app.flatpak) continue;
      const owner = foreign(chain(pid));
      if (owner) {
        if (isAssistant(owner.as)) assistant = true;
        continue; // another launch's (or below it): not this app's to signal
      }
      if (table) pids.add(pid);
    }
    let instances: FlatpakInstance[] = [];
    if (app.flatpak && app.type !== 'camera' && !this.opts.demo) {
      const all = await (this.opts.flatpakInstances ?? ((appId: string) => listFlatpakInstances(appId, this.opts.runCommand)))(app.flatpak)
        .catch((): FlatpakInstance[] | null => null);
      if (!all) unreadable = true;
      else if (table) instances = this.instancesToKill(all, windowPids, procs, tracked, ours?.child.pid);
    }
    const programOf = this.opts.programOf ?? (this.opts.demo ? async (): Promise<string[]> => [] : procProgram);
    const programs: string[] = [];
    for (const pid of [...pids, ...(ours?.child.pid ? [ours.child.pid] : []), ...instances.map((i) => i.pid)]) programs.push(...await programOf(pid).catch((): string[] => []));
    assistant = assistant
      || [...classes].some((wmClass) => isAssistant({ id: '', wmClass }))
      || programs.some((program) => isAssistant({ id: '', command: [program] }));
    const token = createHash('sha256').update(JSON.stringify([
      identity, ours?.child.pid ?? null,
      [...windows].sort(), [...pids].sort((a, b) => a - b), instances.map((i) => i.instance).sort(), unreadable,
    ])).digest('hex');
    return { app, windows, pids: [...pids], ours, instances, unreadable, assistant, token };
  }

  /**
   * A Flatpak app's instances to kill: those Sofa launched for it (below its launch), or holding
   * one of its windows' processes: by host pid, or by the pid inside the sandbox when only one
   * instance (of those it may be) has a process of that pid. Never one that holds, or is below,
   * another app's launch.
   */
  private instancesToKill(
    all: FlatpakInstance[], windowPids: Set<number>, procs: Map<number, ProcEntry>,
    tracked: { pid: number; same: boolean }[], launched: number | undefined,
  ): FlatpakInstance[] {
    const members = (inst: FlatpakInstance): ProcEntry[] => [...procs.values()].filter((p) => ancestry(p.pid, procs).some((a) => a === inst.pid || a === inst.childPid));
    const seen = all.map((inst) => {
      const inside = members(inst);
      const pids = new Set([inst.pid, ...(inst.childPid ? [inst.childPid] : []), ...inside.map((p) => p.pid)]);
      const above = ancestry(inst.pid, procs);
      const foreign = tracked.some((t) => !t.same && (pids.has(t.pid) || above.includes(t.pid)));
      const ours = !!launched && (pids.has(launched) || above.includes(launched));
      const host = [...windowPids].some((w) => pids.has(w));
      const sandboxed = new Set(inside.filter((p) => p.nspid.length > 1).map((p) => p.nspid.at(-1)!));
      return { inst, foreign, ours, host, sandboxed };
    });
    const eligible = seen.filter(({ foreign }) => !foreign);
    return eligible.filter(({ ours, host, sandboxed }) => ours || host
      || [...windowPids].some((w) => sandboxed.has(w) && eligible.filter((other) => other.sandboxed.has(w)).length === 1)).map(({ inst }) => inst);
  }

  /**
   * Every window of a class: visible and minimised alike (the browser's unmapped helper windows
   * are not app windows). Rejects when the windows can't be listed.
   */
  async windowsOf(wmClass: string): Promise<string[]> {
    const described = this.wm.describeClass ? await this.wm.describeClass(wmClass).catch(() => null) : null;
    if (described) return described.filter((d) => d.mapped || isAppWindow(d)).map((d) => d.id);
    return this.wm.findByClass(wmClass);
  }

  /**
   * Graceful close of one app; true only if something was actually signalled.
   * Resolves what to signal (resolveClose) and closes exactly that (closeTarget).
   */
  async close(id: string): Promise<boolean> {
    const target = await this.resolveClose(id);
    if (!target) {
      this.navigate();
      return false;
    }
    return (await this.closeTarget(target)).closed;
  }

  /**
   * Graceful close of one resolved app; `closed` only if something was actually signalled.
   * Whether Nod.ie (`assistant`) may be closed is the caller's to decide.
   * Chromium browsers exit cleanly on SIGTERM. `flatpak run` leaves a bwrap parent that doesn't
   * forward signals, so flatpak apps get `flatpak kill`, one instance at a time (a failure is
   * that instance's alone). Apps we didn't spawn are signalled via their windows' PIDs.
   */
  async closeTarget(target: CloseTarget): Promise<CloseReport> {
    this.navigate();
    const { app } = target;
    const id = app.id;
    if (!this.started.has(id)) this.launching.get(id)?.controller.abort();
    // No `flatpak kill`, SIGTERM or window-PID signal in demo mode: nothing real is ours to close.
    if (this.opts.demo) {
      console.log(`[demo] not closing ${app.name}`);
      return { closed: false };
    }
    const flatpakId = app.flatpak;
    const { ours } = target;
    const report: CloseReport = { closed: false };
    let closed = false;
    let survivors = false;
    try {
      if (app.type === 'camera') {
        closed = await this.opts.managed?.close(app) ?? false;
      } else if (flatpakId) {
        // Each instance found, by its own id: an instance started since is not this one. Only
        // forget ownership once flatpak confirms a kill succeeded.
        let killed = 0;
        for (const { instance } of target.instances) {
          try {
            await (this.opts.runCommand ?? run)('flatpak', ['kill', instance], { timeout: 5000 });
            killed++;
          } catch (error) {
            this.opts.log?.(`Close: ${app.name}: instance ${instance} not closed: ${shortError(error)}`);
          }
        }
        report.instances = { killed, of: target.instances.length };
        closed = killed > 0;
        survivors = killed < target.instances.length;
      } else {
        // A hand-off command (`steam -applaunch`) may be the Steam client itself: never signal it.
        if (ours && !app.handOff) {
          try { closed = ours.child.kill('SIGTERM'); } catch { /* wrapper already exited */ }
        }
        // Desktop wrappers may have exited or handed off to a different PID.
        // Also signal the app's own windows found, avoiding duplicate signals.
        const pids = target.pids.filter((pid) => !(closed && pid === ours?.child.pid) && !(app.handOff && pid === ours?.child.pid));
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
    report.closed = closed;
    if (!closed) return report;
    // An instance that wouldn't close is still running: it stays Sofa's (session cleanup tries it again).
    if (survivors) return report;
    this.launching.get(id)?.controller.abort();
    // The process started under this id is let go of only if it was started as this app.
    if (ours) this.started.delete(id);
    this.sessionApps.delete(id);
    if (this.lastAppId === id) this.lastAppId = null;
    this.opts.onClosed?.(app);
    return report;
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
