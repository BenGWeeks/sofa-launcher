/**
 * `sofa-launcher --restart`, the command-line side: restart the running launcher for an update,
 * keeping its apps open, and confirm a launcher is running afterwards.
 *
 * Launchers up to 0.9.23 do not know the request: they read it as an empty `open` command and go
 * Home over the film without restarting. So the request is only sent to a launcher that says it
 * is new enough (its version, from running.json or now-playing.json); any other is quit the
 * ordinary way and started again, which closes its apps (once: the next update keeps them).
 *
 * No Electron here: index.ts passes the real steps, the tests pass fakes.
 */

/** The first version whose running launcher understands the restart request. */
export const FIRST_RESTART_VERSION = '0.9.24';
/** How long the old launcher gets to leave, and then the new one to appear. */
export const RESTART_WAIT_MS = 20_000;
/** Written by every launcher from FIRST_RESTART_VERSION on, whatever share_now_playing says. */
export const RUNNING_FILE = 'running.json';

function parts(version: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Whether a launcher of this version understands --restart. Unknown or unreadable: no. */
export function supportsRestart(version: string | null | undefined): boolean {
  const v = version ? parts(version) : null;
  const first = parts(FIRST_RESTART_VERSION)!;
  if (!v) return false;
  for (let i = 0; i < 3; i++) if (v[i] !== first[i]) return v[i]! > first[i]!;
  return true;
}

/**
 * The running launcher's version, from what it publishes: running.json (with its pid, which
 * must be the running one) or, from older launchers, now-playing.json. Null when neither says.
 */
export function runningVersion(files: { running?: string | null; nowPlaying?: string | null }, pid: number): string | null {
  const read = (text: string | null | undefined): { version?: unknown; pid?: unknown } | null => {
    if (!text) return null;
    try {
      const data: unknown = JSON.parse(text);
      return data && typeof data === 'object' ? data as { version?: unknown; pid?: unknown } : null;
    } catch { return null; }
  };
  const ok = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && parts(v) !== null;
  const running = read(files.running);
  if (running && running.pid === pid && ok(running.version)) return running.version;
  const playing = read(files.nowPlaying);
  return playing && ok(playing.version) ? playing.version : null;
}

/** A process of ours, as /proc tells it. */
export interface ProcessInfo { pid: number; args: string[]; startTicks: number }

/**
 * The resident launcher among processes started from `exec`: not Chromium's helpers (--type=),
 * not a one-shot command like this one (--quit, --restart, --setup-user…), not us. The oldest wins.
 */
export function pickResident(procs: ProcessInfo[], exec: string, self: number): number | null {
  const oneShot = ['--type=', '--quit', '--restart', '--setup-user', '--undo-user-setup', '--self-check'];
  const resident = procs
    .filter((p) => p.pid !== self && p.args[0] === exec && !p.args.slice(1).some((a) => oneShot.some((o) => a.startsWith(o)) || !a.startsWith('--')))
    .sort((a, b) => a.startTicks - b.startTicks);
  return resident[0]?.pid ?? null;
}

/** What running.json holds. */
export function formatRunning(version: string, pid: number): string {
  return `${JSON.stringify({ version, pid })}\n`;
}

export interface RestartDeps {
  /** The running launcher's main process, or null. */
  runningPid(): number | null;
  /** Its version (see runningVersion), or null when it does not say. */
  versionOf(pid: number): string | null;
  alive(pid: number): boolean;
  /** Send {restart:true} through the single-instance lock. */
  sendRestart(): void;
  /** `sofa-launcher --quit` (the ordinary quit, which closes the apps); resolves when that command ends. */
  quit(): Promise<void>;
  /** Clear systemd's failed state and start-limit count for the unit (nothing without the unit). */
  resetFailed(): Promise<void>;
  /** Start the launcher: the unit when there is one, otherwise a detached process. */
  start(): Promise<void>;
  sleep(ms: number): Promise<void>;
  now(): number;
  log(line: string): void;
}

/** Poll until `done` or `ms` have passed; true when done. */
async function waitFor(deps: RestartDeps, ms: number, done: () => boolean): Promise<boolean> {
  const until = deps.now() + ms;
  for (;;) {
    if (done()) return true;
    if (deps.now() >= until) return false;
    await deps.sleep(200);
  }
}

/** The exit status for the command: 0 when a launcher is running at the end. */
export async function runRestart(deps: RestartDeps): Promise<number> {
  const newOne = (old: number | null) => () => { const pid = deps.runningPid(); return pid !== null && pid !== old; };
  const start = async () => { await deps.resetFailed(); await deps.start(); };
  /** After a restart request systemd (or the launcher itself) starts the new one: start it only if that does not happen. */
  const ensureRunning = async (old: number | null, started = false): Promise<number> => {
    if (!started && !await waitFor(deps, RESTART_WAIT_MS / 4, newOne(old))) await start();
    if (await waitFor(deps, RESTART_WAIT_MS, newOne(old))) {
      deps.log('Sofa is running again.');
      return 0;
    }
    deps.log('Sofa is not running. See journalctl --user -u sofa-launcher.service or ~/.local/state/sofa-launcher/launcher.log');
    return 1;
  };
  const quitAndStart = async (old: number): Promise<number> => {
    await deps.quit();
    if (!await waitFor(deps, RESTART_WAIT_MS, () => !deps.alive(old))) {
      deps.log(`The running Sofa (process ${old}) did not quit either; leaving it running`);
      return 1;
    }
    // An ordinary quit is not a failure: nothing starts it again but us.
    await start();
    return ensureRunning(old, true);
  };

  const old = deps.runningPid();
  if (old === null) {
    deps.log('Sofa is not running; starting it.');
    await start();
    return ensureRunning(null, true);
  }
  const version = deps.versionOf(old);
  if (!supportsRestart(version)) {
    deps.log(`The running Sofa (${version ? `version ${version}` : 'version unknown'}) cannot restart keeping its apps `
      + `(that needs ${FIRST_RESTART_VERSION} or later). Quitting it completely instead: its open apps close this once.`);
    return quitAndStart(old);
  }
  // The update restart exits with a failure status for Restart=on-failure, and systemd counts
  // every start towards its limit, crash restarts included: start from a clean count.
  await deps.resetFailed();
  deps.log('Restarting Sofa, keeping its apps open.');
  deps.sendRestart();
  if (!await waitFor(deps, RESTART_WAIT_MS, () => !deps.alive(old))) {
    deps.log("The running Sofa didn't restart. Quitting it completely instead: its open apps close.");
    return quitAndStart(old);
  }
  return ensureRunning(old);
}
