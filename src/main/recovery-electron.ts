/**
 * Crash recovery, wired to Electron: a Sofa window whose page died, hung or failed to load is
 * reloaded; when that keeps failing, or the main process throws an error nobody caught, the
 * launcher is started again. The rules (how often, how long to wait) are in recovery.ts.
 */
import { app, type BrowserWindow } from 'electron';
import {
  Budget, RECOVERY_TRIES, RESTARTS_ENV, SUPERVISED_ENV, WindowRecovery, isLoadFailure, parseRestartStamps, restartStep,
} from './recovery';

/** After giving up on restarts, a dead window is still tried again this often. */
const LAST_RESORT_RELOAD_MS = 60_000;

export interface CrashRecovery {
  /** Reload `window` (by calling `reload`) when its page dies, hangs or fails to load. */
  watch(window: BrowserWindow, name: string, reload: () => void): void;
}

export function startCrashRecovery(opts: {
  /** False for one-shot command-line runs, demo and development: errors are logged, nothing restarts. */
  restarts: boolean;
  quitting: () => boolean;
}): CrashRecovery {
  const supervised = process.env[SUPERVISED_ENV] === '1';
  const budget = new Budget(undefined, undefined, parseRestartStamps(process.env[RESTARTS_ENV], Date.now()));
  // For this process only: the apps the launcher opens must not inherit them.
  delete process.env[SUPERVISED_ENV];
  delete process.env[RESTARTS_ENV];
  const windows = new WindowRecovery();
  let restarting = false;

  /** True when the launcher is on its way out to be started again. */
  function restart(why: string): boolean {
    if (restarting) return true;
    if (!opts.restarts || opts.quitting()) return false;
    const step = restartStep({ supervised, budget, now: Date.now() });
    if (step.action === 'give-up') {
      console.error(`Recovery: ${why}. Not starting Sofa again: ${RECOVERY_TRIES} restarts in 5 minutes did not help`);
      return false;
    }
    restarting = true;
    // app.exit, not app.quit: the ordinary quit closes the apps Sofa opened, and after a crash
    // whatever is playing should keep playing. The new launcher finds their windows again.
    if (step.action === 'exit') {
      console.error(`Recovery: ${why}. Exiting with status ${step.code}; systemd starts Sofa again`);
      app.exit(step.code);
    } else {
      console.error(`Recovery: ${why}. Starting Sofa again (restart ${step.env.split(',').length} of ${RECOVERY_TRIES} in 5 minutes)`);
      process.env[RESTARTS_ENV] = step.env;
      app.relaunch();
      app.exit(0);
    }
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
