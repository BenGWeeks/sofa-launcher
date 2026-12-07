/**
 * Crash recovery policy: how often a Sofa window may be reloaded, and how often the whole
 * launcher may be started again, before giving up. No Electron and no timers here: the caller
 * passes the time, so the rules can be tested with a fake clock.
 */

/** Tries allowed inside one window of time, for reloads and for restarts alike. */
export const RECOVERY_TRIES = 3;
export const RECOVERY_WINDOW_MS = 5 * 60_000;
/** Wait before each reload in a row: short at first, then longer. */
export const RELOAD_DELAYS_MS = [500, 2000, 5000];
/** Where the times of recent restarts are kept, under $XDG_STATE_HOME/sofa-launcher (mode 0600). */
export const RESTARTS_FILE = 'restarts.json';
/** Set by sofa-launcher.service: systemd starts the launcher again when it exits with an error. */
export const SUPERVISED_ENV = 'SOFA_SUPERVISED';
/** Exit status that asks the supervisor for a restart (any failure status would do). */
export const RESTART_EXIT_CODE = 70;
/** Before a recovery exit, screen-in-screen is undone and state saved; that may take this long. */
export const RECOVERY_CLEANUP_MS = 2000;
/** Cleanup on quit may take this long; then the launcher exits anyway. */
export const QUIT_DEADLINE_MS = 5000;

/** At most `max` tries within `windowMs`; older tries are forgotten. */
export class Budget {
  private stamps: number[];

  constructor(private readonly max = RECOVERY_TRIES, private readonly windowMs = RECOVERY_WINDOW_MS, stamps: number[] = []) {
    this.stamps = [...stamps];
  }

  /** Record a try at `now`. False (and nothing recorded) when the budget is used up. */
  take(now: number): boolean {
    this.stamps = this.used(now);
    if (this.stamps.length >= this.max) return false;
    this.stamps.push(now);
    return true;
  }

  /** Tries still inside the window, oldest first. */
  used(now: number): number[] {
    return this.stamps.filter((t) => t <= now && now - t < this.windowMs);
  }
}

export type WindowRecoveryStep =
  /** Reload the window after `delayMs`; then call `settled`. */
  | { action: 'reload'; attempt: number; delayMs: number }
  /** A reload is already on its way for this window: nothing more to do. */
  | { action: 'wait' }
  /** Reloading did not help: start the launcher again. */
  | { action: 'restart' };

/** Decides, per window, what to do when its page died, hung or failed to load. */
export class WindowRecovery {
  private readonly budgets = new Map<string, Budget>();
  private readonly pending = new Set<string>();

  constructor(private readonly max = RECOVERY_TRIES, private readonly windowMs = RECOVERY_WINDOW_MS) {}

  failed(name: string, now: number): WindowRecoveryStep {
    if (this.pending.has(name)) return { action: 'wait' };
    let budget = this.budgets.get(name);
    if (!budget) this.budgets.set(name, (budget = new Budget(this.max, this.windowMs)));
    if (!budget.take(now)) return { action: 'restart' };
    this.pending.add(name);
    const attempt = budget.used(now).length;
    return { action: 'reload', attempt, delayMs: RELOAD_DELAYS_MS[Math.min(attempt, RELOAD_DELAYS_MS.length) - 1]! };
  }

  /** The scheduled reload was carried out (or dropped): later failures count again. */
  settled(name: string): void {
    this.pending.delete(name);
  }
}

/** The restart times an earlier launcher process wrote down; a damaged file counts as none. */
export function parseRestartState(text: string | undefined, now: number): number[] {
  if (!text) return [];
  let stamps: unknown;
  try { stamps = (JSON.parse(text) as { restarts?: unknown } | null)?.restarts; }
  catch { return []; }
  if (!Array.isArray(stamps)) return [];
  return stamps
    .filter((t): t is number => typeof t === 'number' && Number.isSafeInteger(t) && t >= 0 && t <= now && now - t < RECOVERY_WINDOW_MS)
    .sort((a, b) => a - b)
    .slice(-RECOVERY_TRIES);
}

export function formatRestartState(stamps: number[]): string {
  return `${JSON.stringify({ restarts: stamps })}\n`;
}

export type RestartStep =
  /** Under systemd: exit with an error status; the unit starts the launcher again. */
  | { action: 'exit'; code: number; stamps: number[] }
  /** On our own: start a new process. */
  | { action: 'relaunch'; stamps: number[] }
  /** Too many restarts in a row: log it and keep running. */
  | { action: 'give-up' };

/**
 * The same budget with and without systemd. `stamps` must be written down before leaving, so
 * the next process counts this restart. Under systemd too: left to the unit's start limit alone,
 * an error that keeps coming back would end with the unit failed and a bare desktop.
 */
export function restartStep(opts: { supervised: boolean; budget: Budget; now: number }): RestartStep {
  if (!opts.budget.take(opts.now)) return { action: 'give-up' };
  const stamps = opts.budget.used(opts.now);
  return opts.supervised ? { action: 'exit', code: RESTART_EXIT_CODE, stamps } : { action: 'relaunch', stamps };
}
/** A failed load of the page itself. Chromium's ERR_ABORTED (-3) is a load replaced by another. */
export function isLoadFailure(errorCode: number, isMainFrame: boolean): boolean {
  return isMainFrame && errorCode !== -3 && errorCode !== 0;
}

/**
 * Exit status of a restart for an update (`sofa-launcher --restart`). Any failure status makes
 * the unit's Restart=on-failure start Sofa again; its own number tells it apart from a crash
 * restart in the journal.
 */
export const UPDATE_RESTART_EXIT_CODE = 75;

export type UpdateRestartStep =
  /** Under systemd: exit with UPDATE_RESTART_EXIT_CODE; the unit starts the new version. */
  | { action: 'exit'; code: number }
  /** On our own: start a new process (the new version, when the package was replaced). */
  | { action: 'relaunch' };

/**
 * A restart asked for by an update. Unlike restartStep it takes nothing from the crash budget
 * and writes nothing to restarts.json: deploying a release is not a crash, and a few deploys in
 * a row must not stop the launcher recovering from a real one.
 */
export function updateRestartStep(opts: { supervised: boolean }): UpdateRestartStep {
  return opts.supervised ? { action: 'exit', code: UPDATE_RESTART_EXIT_CODE } : { action: 'relaunch' };
}

/** What a second `sofa-launcher` process asks of the running one, through the single-instance lock. */
export type LockRequest =
  /** --quit: the ordinary quit, which closes the session's apps. */
  | { kind: 'quit' }
  /** --restart: exit for an update, leaving the apps open, and start again. */
  | { kind: 'restart' }
  /** `open …` or nothing: handed to the command parser, which re-validates it. */
  | { kind: 'open'; open: unknown };

/** The additionalData for requestSingleInstanceLock, from our own flags and command. */
export function lockRequestData(opts: { quit: boolean; restart: boolean; open?: unknown }): { quit: true } | { restart: true } | { open: unknown } | undefined {
  if (opts.quit && opts.restart) throw new Error('Choose either --quit or --restart');
  if (opts.quit) return { quit: true };
  if (opts.restart) return { restart: true };
  return opts.open ? { open: opts.open } : undefined;
}

/** Read what another process sent; never trusts it (only exactly `true` counts as a request). */
export function parseLockRequest(data: unknown): LockRequest {
  if (!data || typeof data !== 'object') return { kind: 'open', open: undefined };
  const d = data as { quit?: unknown; restart?: unknown; open?: unknown };
  if (d.quit === true) return { kind: 'quit' };
  if (d.restart === true) return { kind: 'restart' };
  return { kind: 'open', open: d.open };
}
