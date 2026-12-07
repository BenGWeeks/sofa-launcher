import { describe, expect, it } from 'vitest';
import {
  Budget, RECOVERY_WINDOW_MS, RESTART_EXIT_CODE, UPDATE_RESTART_EXIT_CODE, WindowRecovery, formatRestartState, isLoadFailure,
  lockRequestData, parseLockRequest, parseRestartState, restartStep, updateRestartStep,
} from '../src/main/recovery';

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
  it.each([true, false])('restarts three times in five minutes, then gives up and stays (supervised: %s)', (supervised) => {
    // Each launcher process starts from the file the previous one wrote.
    let file: string | undefined;
    const steps = [];
    for (const now of [1000, 2000, 3000, 4000, 5000]) {
      const step = restartStep({ supervised, budget: new Budget(undefined, undefined, parseRestartState(file, now)), now });
      steps.push(step);
      if (step.action !== 'give-up') file = formatRestartState(step.stamps);
    }
    const leave = supervised ? { action: 'exit', code: RESTART_EXIT_CODE } : { action: 'relaunch' };
    expect(steps).toEqual([
      { ...leave, stamps: [1000] },
      { ...leave, stamps: [1000, 2000] },
      { ...leave, stamps: [1000, 2000, 3000] },
      { action: 'give-up' },
      { action: 'give-up' },
    ]);
    // Fewer than systemd's StartLimitBurst=5, so the unit never fails because of these.
    expect(file).toBe('{"restarts":[1000,2000,3000]}\n');
    const later = RECOVERY_WINDOW_MS + 1500;
    expect(restartStep({ supervised, budget: new Budget(undefined, undefined, parseRestartState(file, later)), now: later })).toEqual({ ...leave, stamps: [2000, 3000, later] });
  });
  it('one process that keeps failing gives up too', () => {
    const budget = new Budget();
    expect([1, 2, 3, 4].map((now) => restartStep({ supervised: true, budget, now }).action)).toEqual(['exit', 'exit', 'exit', 'give-up']);
  });
  it('ignores a damaged, future-dated or over-long state file', () => {
    expect(parseRestartState(undefined, 5000)).toEqual([]);
    expect(parseRestartState('not json', 5000)).toEqual([]);
    expect(parseRestartState('null', 5000)).toEqual([]);
    expect(parseRestartState('{"restarts":"1,2"}', 5000)).toEqual([]);
    expect(parseRestartState('{"restarts":["4000",-1,1.5,4000,9999,null]}', 5000)).toEqual([4000]);
    expect(parseRestartState('{"restarts":[5,1,2,3,4]}', 10)).toEqual([3, 4, 5]);
  });
});

describe('load failures', () => {
  it('counts main-frame errors only, and not a replaced load', () => {
    expect(isLoadFailure(-6, true)).toBe(true);
    expect(isLoadFailure(-3, true)).toBe(false);
    expect(isLoadFailure(-6, false)).toBe(false);
  });
});

describe('restart for an update', () => {
  it('exits with its own status under systemd and relaunches otherwise, taking nothing from the crash budget', () => {
    expect(updateRestartStep({ supervised: true })).toEqual({ action: 'exit', code: UPDATE_RESTART_EXIT_CODE });
    expect(updateRestartStep({ supervised: false })).toEqual({ action: 'relaunch' });
    expect(UPDATE_RESTART_EXIT_CODE).not.toBe(0);
    expect(UPDATE_RESTART_EXIT_CODE).not.toBe(RESTART_EXIT_CODE);
  });
  it('sends --quit, --restart or an open command to the running launcher', () => {
    expect(lockRequestData({ quit: true, restart: false })).toEqual({ quit: true });
    expect(lockRequestData({ quit: false, restart: true, open: { ok: true } })).toEqual({ restart: true });
    expect(lockRequestData({ quit: false, restart: false, open: { ok: true } })).toEqual({ open: { ok: true } });
    expect(lockRequestData({ quit: false, restart: false })).toBeUndefined();
    expect(() => lockRequestData({ quit: true, restart: true })).toThrow(/either/);
  });
  it('reads requests from another process without trusting them', () => {
    expect(parseLockRequest({ quit: true })).toEqual({ kind: 'quit' });
    expect(parseLockRequest({ restart: true })).toEqual({ kind: 'restart' });
    expect(parseLockRequest(lockRequestData({ quit: false, restart: true }))).toEqual({ kind: 'restart' });
    // Only exactly `true` is a request; anything else is an (empty) open command.
    expect(parseLockRequest({ restart: 'true' })).toEqual({ kind: 'open', open: undefined });
    expect(parseLockRequest({ restart: 1, open: { ok: true } })).toEqual({ kind: 'open', open: { ok: true } });
    expect(parseLockRequest(null)).toEqual({ kind: 'open', open: undefined });
    expect(parseLockRequest('restart')).toEqual({ kind: 'open', open: undefined });
    // Both at once: Quit, the request that asked for more.
    expect(parseLockRequest({ quit: true, restart: true })).toEqual({ kind: 'quit' });
  });
});
