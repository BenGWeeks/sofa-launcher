import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fakeApp = vi.hoisted(() => ({ exit: vi.fn(), relaunch: vi.fn(), quit: vi.fn() }));
vi.mock('electron', () => ({ app: fakeApp }));

import { startCrashRecovery } from '../src/main/recovery-electron';
import { SUPERVISED_ENV, UPDATE_RESTART_EXIT_CODE, formatRestartState } from '../src/main/recovery';

let dir: string;
let stateFile: string;
const listeners = { uncaught: [] as NodeJS.UncaughtExceptionListener[], rejection: [] as NodeJS.UnhandledRejectionListener[] };

beforeEach(() => {
  vi.clearAllMocks();
  dir = mkdtempSync(join(tmpdir(), 'sofa-recovery-'));
  stateFile = join(dir, 'restarts.json');
  listeners.uncaught = process.listeners('uncaughtException');
  listeners.rejection = process.listeners('unhandledRejection');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  // startCrashRecovery hooks the process: leave vitest's own handlers as they were.
  for (const l of process.listeners('uncaughtException')) if (!listeners.uncaught.includes(l)) process.off('uncaughtException', l);
  for (const l of process.listeners('unhandledRejection')) if (!listeners.rejection.includes(l)) process.off('unhandledRejection', l);
  delete process.env[SUPERVISED_ENV];
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** The launcher's two ways out: the ordinary quit (closes the apps) and the cleanup that keeps them. */
function launcher(opts: { supervised: boolean; restarts?: boolean }) {
  if (opts.supervised) process.env[SUPERVISED_ENV] = '1';
  let quitting = false;
  const closeSession = vi.fn();
  // index.ts closes the session's apps only on app.quit (its before-quit handler).
  fakeApp.quit.mockImplementation(() => closeSession());
  const beforeExit = vi.fn(async () => { quitting = true; });
  const recovery = startCrashRecovery({
    restarts: opts.restarts ?? true,
    quitting: () => quitting,
    stateFile,
    beforeExit,
    relaunchArgs: () => ['--flag'],
  });
  return { recovery, beforeExit, closeSession };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('restart for an update (sofa-launcher --restart)', () => {
  it('under systemd: cleans up, exits with the update status and never closes the apps', async () => {
    const { recovery, beforeExit, closeSession } = launcher({ supervised: true });
    expect(recovery.restartForUpdate()).toBe(true);
    await settle();
    expect(beforeExit).toHaveBeenCalledTimes(1);
    expect(fakeApp.exit).toHaveBeenCalledWith(UPDATE_RESTART_EXIT_CODE);
    expect(fakeApp.relaunch).not.toHaveBeenCalled();
    expect(fakeApp.quit).not.toHaveBeenCalled();
    expect(closeSession).not.toHaveBeenCalled();
  });

  it('on its own: relaunches with its own flags and exits cleanly, apps left open', async () => {
    const { recovery, closeSession } = launcher({ supervised: false });
    expect(recovery.restartForUpdate()).toBe(true);
    await settle();
    expect(fakeApp.relaunch).toHaveBeenCalledWith({ args: ['--flag'] });
    expect(fakeApp.exit).toHaveBeenCalledWith(0);
    expect(closeSession).not.toHaveBeenCalled();
  });

  it('is not counted as a crash: restarts.json is neither created nor changed', async () => {
    const first = launcher({ supervised: true });
    first.recovery.restartForUpdate();
    await settle();
    expect(existsSync(stateFile)).toBe(false);

    const recent = formatRestartState([Date.now() - 2000, Date.now() - 1000]);
    writeFileSync(stateFile, recent);
    const second = launcher({ supervised: true });
    second.recovery.restartForUpdate();
    await settle();
    expect(readFileSync(stateFile, 'utf8')).toBe(recent);
  });

  it('goes only once, and not at all while quitting or in development/demo', async () => {
    const { recovery, beforeExit } = launcher({ supervised: true });
    expect(recovery.restartForUpdate()).toBe(true);
    expect(recovery.restartForUpdate()).toBe(true);
    await settle();
    expect(beforeExit).toHaveBeenCalledTimes(1);
    expect(fakeApp.exit).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    const dev = launcher({ supervised: true, restarts: false });
    expect(dev.recovery.restartForUpdate()).toBe(false);
    await settle();
    expect(dev.beforeExit).not.toHaveBeenCalled();
    expect(fakeApp.exit).not.toHaveBeenCalled();
  });
});
