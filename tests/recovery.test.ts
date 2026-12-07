import { describe, expect, it } from 'vitest';
import { Budget, RECOVERY_WINDOW_MS, RESTART_EXIT_CODE, WindowRecovery, isLoadFailure, parseRestartStamps, restartStep } from '../src/main/recovery';

describe('window recovery', () => {
  it('reloads three times with growing delays, then asks for a restart', () => {
    const recovery = new WindowRecovery();
    let now = 1_000_000;
    const steps = [];
    for (let i = 0; i < 4; i++) {
      steps.push(recovery.failed('home', now));
      recovery.settled('home');
      now += 10_000;
    }
    expect(steps).toEqual([
      { action: 'reload', attempt: 1, delayMs: 500 },
      { action: 'reload', attempt: 2, delayMs: 2000 },
      { action: 'reload', attempt: 3, delayMs: 5000 },
      { action: 'restart' },
    ]);
  });
  it('ignores further failures while a reload is on its way', () => {
    const recovery = new WindowRecovery();
    expect(recovery.failed('home', 0).action).toBe('reload');
    expect(recovery.failed('home', 10)).toEqual({ action: 'wait' });
    expect(recovery.failed('home', 20)).toEqual({ action: 'wait' });
    recovery.settled('home');
    expect(recovery.failed('home', 30)).toMatchObject({ action: 'reload', attempt: 2 });
  });
  it('forgets failures older than five minutes', () => {
    const recovery = new WindowRecovery();
    for (const t of [0, 1000, 2000]) { recovery.failed('home', t); recovery.settled('home'); }
    expect(recovery.failed('home', 3000)).toEqual({ action: 'restart' });
    // The first failure has aged out; the two others still count.
    expect(recovery.failed('home', RECOVERY_WINDOW_MS + 500)).toMatchObject({ action: 'reload', attempt: 3 });
  });
  it('counts each window on its own', () => {
    const recovery = new WindowRecovery();
    for (const t of [0, 1, 2]) { recovery.failed('home', t); recovery.settled('home'); }
    expect(recovery.failed('panel', 3)).toMatchObject({ action: 'reload', attempt: 1 });
    expect(recovery.failed('home', 3)).toEqual({ action: 'restart' });
  });
});

describe('launcher restarts', () => {
  it('leaves the count to systemd when supervised', () => {
    const budget = new Budget();
    for (let i = 0; i < 10; i++) expect(restartStep({ supervised: true, budget, now: i })).toEqual({ action: 'exit', code: RESTART_EXIT_CODE });
  });
  it('relaunches three times in five minutes on its own, then gives up', () => {
    let env: string | undefined;
    const actions: string[] = [];
    for (const now of [1000, 2000, 3000, 4000]) {
      // Each launcher process starts from what the previous one handed over.
      const step = restartStep({ supervised: false, budget: new Budget(undefined, undefined, parseRestartStamps(env, now)), now });
      actions.push(step.action);
      if (step.action === 'relaunch') env = step.env;
    }
    expect(actions).toEqual(['relaunch', 'relaunch', 'relaunch', 'give-up']);
    expect(env).toBe('1000,2000,3000');
    const later = RECOVERY_WINDOW_MS + 1500;
    expect(restartStep({ supervised: false, budget: new Budget(undefined, undefined, parseRestartStamps(env, later)), now: later })).toEqual({ action: 'relaunch', env: `2000,3000,${later}` });
  });
  it('ignores a damaged or future-dated hand-over', () => {
    expect(parseRestartStamps(undefined, 5000)).toEqual([]);
    expect(parseRestartStamps('abc,-1,1e3,,4000,9999', 5000)).toEqual([4000]);
    expect(parseRestartStamps('1,2,3,4,5', 10)).toEqual([3, 4, 5]);
  });
});

describe('load failures', () => {
  it('counts main-frame errors only, and not a replaced load', () => {
    expect(isLoadFailure(-6, true)).toBe(true);
    expect(isLoadFailure(-3, true)).toBe(false);
    expect(isLoadFailure(-6, false)).toBe(false);
  });
});
