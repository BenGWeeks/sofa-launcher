/**
 * Crash recovery, wired to Electron: a Sofa window whose page died, hung or failed to load is
 * reloaded; when that keeps failing, or the main process throws an error nobody caught, the
 * launcher is started again. The rules (how often, how long to wait) are in recovery.ts.
 */
import { app, type BrowserWindow } from 'electron';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  Budget, RECOVERY_CLEANUP_MS, RECOVERY_TRIES, SUPERVISED_ENV, WindowRecovery, formatRestartState, isLoadFailure, parseRestartState, restartStep, updateRestartStep,
} from './recovery';

/** After giving up on restarts, a dead window is still tried again this often. */
const LAST_RESORT_RELOAD_MS = 60_000;

export interface CrashRecovery {
  /** Reload `window` (by calling `reload`) when its page dies, hangs or fails to load. */
  watch(window: BrowserWindow, name: string, reload: () => void): void;
  /**
   * Exit for an update without closing the apps, and start again: systemd does it under the
   * unit, otherwise the launcher relaunches itself. False when it is not going to happen.
   */
  restartForUpdate(): boolean;
}

function readRestarts(file: string): number[] {
  try { return parseRestartState(readFileSync(file, 'utf8'), Date.now()); }
  catch { return []; }
}

/** False when the restart could not be written down: then the next process could not count it. */
function writeRestarts(file: string, stamps: number[]): boolean {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(`${file}.tmp`, formatRestartState(stamps), { mode: 0o600 });
    chmodSync(`${file}.tmp`, 0o600);
    renameSync(`${file}.tmp`, file);
    return true;
  } catch (error) {
    console.error(`Recovery: could not write ${file}:`, error);
    return false;
  }
}

export function startCrashRecovery(opts: {
  /** False for one-shot command-line runs, demo and development: errors are logged, nothing restarts. */
  restarts: boolean;
  quitting: () => boolean;
  /** restarts.json: the times of recent restarts, so the count outlives the process. */
  stateFile: string;
  /**
   * What must not be skipped even on the way out after a crash (undo screen-in-screen, save
   * state). It gets RECOVERY_CLEANUP_MS; the exit does not wait longer.
   */
  beforeExit: () => Promise<void>;
  /** Arguments for a relaunch: the launcher's own flags, without a one-shot command. */
  relaunchArgs: () => string[];
}): CrashRecovery {
  const supervised = process.env[SUPERVISED_ENV] === '1';
  // For this process only: the apps the launcher opens must not inherit it.
  delete process.env[SUPERVISED_ENV];
  const budget = new Budget(undefined, undefined, opts.restarts ? readRestarts(opts.stateFile) : []);
  const windows = new WindowRecovery();
  let restarting = false;

  /** True when the launcher is on its way out to be started again. */
  function restart(why: string): boolean {
    if (restarting) return true;
    if (!opts.restarts || opts.quitting()) return false;
    const step = restartStep({ supervised, budget, now: Date.now() });
    // Written before leaving. If it cannot be written, staying is the safe choice: an uncounted
    // restart could repeat until systemd gives up on the unit and the TV shows a bare desktop.
    if (step.action === 'give-up' || !writeRestarts(opts.stateFile, step.stamps)) {
      console.error(`Recovery: ${why}. Not starting Sofa again (at most ${RECOVERY_TRIES} restarts in 5 minutes); it keeps running`);
      return false;
    }
    restarting = true;
    const count = `restart ${step.stamps.length} of ${RECOVERY_TRIES} in 5 minutes`;
    console.error(step.action === 'exit'
      ? `Recovery: ${why}. Exiting with status ${step.code}; systemd starts Sofa again (${count})`
      : `Recovery: ${why}. Starting Sofa again (${count})`);
    leaveKeepingApps(step);
    return true;
  }

  /**
   * Undo screen-in-screen and save state (RECOVERY_CLEANUP_MS at most), then exit or relaunch.
   * app.exit, not app.quit: the ordinary quit (before-quit) closes the apps Sofa opened, and
   * after a crash or for an update whatever is playing should keep playing. The new launcher
   * finds their windows again.
   */
  function leaveKeepingApps(step: { action: 'exit'; code: number } | { action: 'relaunch' }): void {
    let deadlineTimer: NodeJS.Timeout | undefined;
    const leave = () => {
      clearTimeout(deadlineTimer);
      if (step.action === 'exit') return app.exit(step.code);
      app.relaunch({ args: opts.relaunchArgs() });
      app.exit(0);
    };
    let cleanup: Promise<void>;
    try { cleanup = opts.beforeExit(); }
    catch (error) { cleanup = Promise.reject(error); }
    const deadline = new Promise<void>((resolve) => {
      deadlineTimer = setTimeout(() => {
        console.error(`Recovery: cleanup did not finish in ${RECOVERY_CLEANUP_MS / 1000} s; leaving without it`);
        resolve();
      }, RECOVERY_CLEANUP_MS);
    });
    void Promise.race([cleanup.catch((error) => console.error('Recovery: cleanup failed:', error)), deadline]).then(leave, leave);
  }

  /** `sofa-launcher --restart`: leave the apps open, take nothing from the crash budget. */
  function restartForUpdate(): boolean {
    if (restarting) return true;
    if (!opts.restarts) {
      console.error('Restart: not available in this mode (development, demo or a one-shot run); ignored');
      return false;
    }
    if (opts.quitting()) return false;
    restarting = true;
    const step = updateRestartStep({ supervised });
    console.error(step.action === 'exit'
      ? `Restart: asked to restart for an update, keeping the apps open. Exiting with status ${step.code}; systemd starts Sofa again (not counted as a crash)`
      : 'Restart: asked to restart for an update, keeping the apps open. Starting Sofa again (not counted as a crash)');
    leaveKeepingApps(step);
    return true;
  }

  // Electron's default for an uncaught error is a dialog box: no use on a TV with a remote.
  process.on('uncaughtException', (error) => {
    console.error('Recovery: uncaught error in the launcher:', error);
    restart('Uncaught error');
  });
  process.on('unhandledRejection', (reason) => {
    console.error('Recovery: unhandled promise rejection (logged only):', reason);
  });

  return {
    restartForUpdate,
    watch(window, name, reload) {
      const contents = window.webContents;
      let timer: NodeJS.Timeout | undefined;
      let hung = false;
      let forcedCrash = false;
      const gone = () => opts.quitting() || window.isDestroyed();
      const later = (ms: number, run: () => void) => {
        clearTimeout(timer);
        timer = setTimeout(() => { timer = undefined; if (!gone()) run(); }, ms);
      };
      const failed = (what: string, becauseHung = false) => {
        if (gone() || restarting) return;
        const step = windows.failed(name, Date.now());
        if (step.action === 'wait') return;
        if (step.action === 'restart') {
          if (restart(`The ${name} window ${what} after ${RECOVERY_TRIES} reloads in 5 minutes`) || timer) return;
          // Still running with a dead window: keep trying, slowly, rather than leave it dead.
          console.error(`Recovery: reloading the ${name} window in ${LAST_RESORT_RELOAD_MS / 1000} s`);
          later(LAST_RESORT_RELOAD_MS, reload);
          return;
        }
        console.error(`Recovery: the ${name} window ${what}; reloading in ${step.delayMs} ms (try ${step.attempt} of ${RECOVERY_TRIES})`);
        later(step.delayMs, () => {
          windows.settled(name);
          if (becauseHung) {
            if (!hung) { console.error(`Recovery: the ${name} window answers again; not reloading`); return; }
            // A hung page cannot be navigated away from: end its process, then load afresh.
            forcedCrash = true;
            try { contents.forcefullyCrashRenderer(); } catch { forcedCrash = false; }
          }
          reload();
        });
      };
      contents.on('render-process-gone', (_event, details) => {
        hung = false;
        if (forcedCrash) { forcedCrash = false; return; }
        if (details.reason !== 'clean-exit') failed(`lost its page (${details.reason}, exit code ${details.exitCode})`);
      });
      contents.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
        if (isLoadFailure(errorCode, isMainFrame)) failed(`failed to load (${errorCode} ${errorDescription})`);
      });
      contents.on('did-finish-load', () => { forcedCrash = false; });
      window.on('unresponsive', () => { hung = true; failed('stopped answering', true); });
      window.on('responsive', () => { hung = false; });
      window.on('closed', () => clearTimeout(timer));
    },
  };
}
