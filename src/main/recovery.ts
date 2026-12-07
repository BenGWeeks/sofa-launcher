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
/** Carries the times of earlier restarts to the next launcher process (not under systemd). */
export const RESTARTS_ENV = 'SOFA_RECOVERY_RESTARTS';
/** Set by sofa-launcher.service: systemd starts the launcher again when it exits with an error. */
export const SUPERVISED_ENV = 'SOFA_SUPERVISED';
/** Exit status that asks the supervisor for a restart (any failure status would do). */
export const RESTART_EXIT_CODE = 70;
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

/** Restart times handed over by the previous launcher process; anything odd is ignored. */
export function parseRestartStamps(value: string | undefined, now: number): number[] {
  if (!value) return [];
  return value.split(',')
    .filter((s) => /^\d{1,16}$/.test(s))
    .map(Number)
    .filter((t) => t <= now && now - t < RECOVERY_WINDOW_MS)
    .slice(-RECOVERY_TRIES);
}

export type RestartStep =
  /** Under systemd: exit with an error status; the unit's start limit stops a loop. */
  | { action: 'exit'; code: number }
  /** On our own: start a new process and pass it `env` so it knows the count. */
  | { action: 'relaunch'; env: string }
  /** Too many restarts in a row. */
  | { action: 'give-up' };

export function restartStep(opts: { supervised: boolean; budget: Budget; now: number }): RestartStep {
  if (opts.supervised) return { action: 'exit', code: RESTART_EXIT_CODE };
  if (!opts.budget.take(opts.now)) return { action: 'give-up' };
  return { action: 'relaunch', env: opts.budget.used(opts.now).join(',') };
}

/** A failed load of the page itself. Chromium's ERR_ABORTED (-3) is a load replaced by another. */
export function isLoadFailure(errorCode: number, isMainFrame: boolean): boolean {
  return isMainFrame && errorCode !== -3 && errorCode !== 0;
}
