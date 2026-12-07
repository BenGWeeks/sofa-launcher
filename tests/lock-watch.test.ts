import { describe, expect, it } from 'vitest';
import { LOCK_MONITORS, LockWatch, lockEvent, sessionObjectPath, type LockEvent, type MonitorProcess } from '../src/main/lock-watch';

const OURS = '/org/freedesktop/login1/session/_32';
const OTHER = '/org/freedesktop/login1/session/c4';

describe('lockEvent: what a gdbus monitor line says', () => {
  it('logind: Lock, LockedHint, Active and sleep', () => {
    expect(lockEvent(`${OURS}: org.freedesktop.login1.Session.Lock ()`)).toBe('locked');
    expect(lockEvent(`${OURS}: org.freedesktop.login1.Session.Unlock ()`)).toBe('changed');
    expect(lockEvent(`${OURS}: org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.login1.Session', {'LockedHint': <true>}, @as [])`)).toBe('locked');
    expect(lockEvent(`${OURS}: org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.login1.Session', {'Active': <false>}, @as [])`)).toBe('locked');
    expect(lockEvent(`${OURS}: org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.login1.Session', {'LockedHint': <false>}, @as [])`)).toBe('changed');
    expect(lockEvent(`${OURS}: org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.login1.Session', {'IdleHint': <true>}, @as [])`)).toBeNull();
    expect(lockEvent('/org/freedesktop/login1: org.freedesktop.login1.Manager.PrepareForSleep (true,)')).toBe('locked');
    expect(lockEvent('/org/freedesktop/login1: org.freedesktop.login1.Manager.PrepareForSleep (false,)')).toBe('changed');
  });
  it('the screen saver (KDE Plasma 5 at either path)', () => {
    expect(lockEvent('/ScreenSaver: org.freedesktop.ScreenSaver.ActiveChanged (true,)')).toBe('locked');
    expect(lockEvent('/org/freedesktop/ScreenSaver: org.freedesktop.ScreenSaver.ActiveChanged (true,)')).toBe('locked');
    expect(lockEvent('/ScreenSaver: org.freedesktop.ScreenSaver.ActiveChanged (false,)')).toBe('changed');
  });
  it('ignores everything else, including the monitor’s own opening lines', () => {
    for (const line of ['', 'Monitoring signals from all objects owned by org.freedesktop.login1', 'The name org.freedesktop.login1 is owned by :1.3', '/org/freedesktop/login1: org.freedesktop.login1.Manager.SessionNew (\'5\', objectpath \'/org/freedesktop/login1/session/_35\')']) {
      expect(lockEvent(line)).toBeNull();
    }
  });
  it('with our session known, another session’s lines are ignored; sleep and the screen saver still count', () => {
    expect(lockEvent(`${OTHER}: org.freedesktop.login1.Session.Lock ()`, OURS)).toBeNull();
    expect(lockEvent(`${OTHER}: org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.login1.Session', {'Active': <false>}, @as [])`, OURS)).toBeNull();
    expect(lockEvent(`${OURS}: org.freedesktop.login1.Session.Lock ()`, OURS)).toBe('locked');
    expect(lockEvent('/org/freedesktop/login1: org.freedesktop.login1.Manager.PrepareForSleep (true,)', OURS)).toBe('locked');
    expect(lockEvent('/ScreenSaver: org.freedesktop.ScreenSaver.ActiveChanged (true,)', OURS)).toBe('locked');
    // Not known yet: any session's lock counts (fail-closed).
    expect(lockEvent(`${OTHER}: org.freedesktop.login1.Session.Lock ()`)).toBe('locked');
  });
});

describe('sessionObjectPath', () => {
  it('escapes as logind does', () => {
    expect(sessionObjectPath('2')).toBe(OURS);
    expect(sessionObjectPath('c4')).toBe(OTHER);
    expect(sessionObjectPath('12')).toBe('/org/freedesktop/login1/session/_312');
  });
});

/** Fake gdbus processes and a fake clock. */
function fixture(session?: string) {
  const procs: { args: readonly string[]; data: (chunk: string) => void; end: (kind: 'exit' | 'error') => void; killed: boolean }[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const events: LockEvent[] = [];
  const log: string[] = [];
  let spawnThrows = false;
  const run = (args: readonly string[]): MonitorProcess => {
    if (spawnThrows) throw new Error('no gdbus');
    let data: (chunk: string) => void = () => {};
    const listeners: Record<string, () => void> = {};
    const one = { args, data: (chunk: string) => data(chunk), end: (kind: 'exit' | 'error') => listeners[kind]?.(), killed: false };
    procs.push(one);
    return {
      stdout: { on: (_event, listener) => { data = (chunk) => listener(chunk); } },
      once: (event, listener) => { listeners[event] = listener; },
      kill: () => { one.killed = true; },
    };
  };
  const watch = new LockWatch({
    onEvent: (event) => events.push(event),
    session: () => session,
    run,
    restartMs: 1000,
    setTimer: (fn, ms) => { const timer = { fn, ms }; timers.push(timer); return timer; },
    clearTimer: (timer) => { const at = timers.indexOf(timer as typeof timers[number]); if (at >= 0) timers.splice(at, 1); },
    log: (line) => log.push(line),
  });
  const fire = () => { const due = timers.shift()!; due.fn(); return due.ms; };
  return { watch, procs, timers, events, log, fire, set spawnThrows(v: boolean) { spawnThrows = v; } };
}

describe('LockWatch', () => {
  it('starts one monitor per bus, once, and reports lines as they arrive, split anywhere', () => {
    const f = fixture();
    f.watch.start();
    f.watch.start();
    expect(f.procs.map((p) => p.args)).toEqual(LOCK_MONITORS);
    f.procs[1]!.data('/ScreenSaver: org.freedesktop.ScreenSaver.Active');
    expect(f.events).toEqual([]);
    f.procs[1]!.data('Changed (true,)\n/ScreenSaver: org.freedesktop.ScreenSaver.ActiveChanged (false,)\n');
    f.procs[0]!.data(`${OURS}: org.freedesktop.login1.Session.Lock ()\n`);
    expect(f.events).toEqual(['locked', 'changed', 'locked']);
  });
  it('filters by this session once it is known', () => {
    const f = fixture(OURS);
    f.watch.start();
    f.procs[0]!.data(`${OTHER}: org.freedesktop.login1.Session.Lock ()\n${OURS}: org.freedesktop.login1.Session.Lock ()\n`);
    expect(f.events).toEqual(['locked']);
  });
  it('a monitor that ends is restarted with backoff, doubling, and logged once', () => {
    const f = fixture();
    f.watch.start();
    f.procs[0]!.end('exit');
    expect(f.log).toHaveLength(1);
    expect(f.fire()).toBe(1000);
    expect(f.procs).toHaveLength(3);
    f.procs[2]!.end('error');
    expect(f.fire()).toBe(2000);
    f.procs[3]!.end('exit');
    expect(f.fire()).toBe(4000);
    expect(f.log).toHaveLength(1);
    // The other monitor was never touched, and the new one still reports.
    expect(f.procs[1]!.killed).toBe(false);
    f.procs[4]!.data(`${OURS}: org.freedesktop.login1.Session.Lock ()\n`);
    expect(f.events).toEqual(['locked']);
  });
  it('backoff resets once a restarted monitor has worked, and never passes 5 minutes', () => {
    const f = fixture();
    f.watch.start();
    for (let i = 0; i < 12; i++) { f.procs.at(-1)!.end('exit'); f.fire(); }
    f.procs.at(-1)!.end('exit');
    expect(f.fire()).toBe(300_000);
    f.procs.at(-1)!.data('a\nb\nc\n'); // past its opening lines
    f.procs.at(-1)!.end('exit');
    expect(f.fire()).toBe(1000);
  });
  it('gdbus missing: tries again later, without throwing', () => {
    const f = fixture();
    f.spawnThrows = true;
    expect(() => f.watch.start()).not.toThrow();
    expect(f.timers).toHaveLength(2);
    f.spawnThrows = false;
    f.fire();
    expect(f.procs).toHaveLength(1);
  });
  it('a dead monitor’s late lines and exits are ignored', () => {
    const f = fixture();
    f.watch.start();
    const old = f.procs[0]!;
    old.end('exit');
    old.end('error');
    expect(f.timers).toHaveLength(1);
    old.data(`${OURS}: org.freedesktop.login1.Session.Lock ()\n`);
    expect(f.events).toEqual([]);
  });
  it('stop kills both monitors and cancels restarts; nothing is started after it', () => {
    const f = fixture();
    f.watch.start();
    f.procs[0]!.end('exit');
    f.watch.stop();
    expect(f.procs[1]!.killed).toBe(true);
    expect(f.timers).toHaveLength(0);
    f.procs[1]!.end('exit');
    expect(f.timers).toHaveLength(0);
    expect(f.watch.active).toBe(false);
    f.watch.start();
    expect(f.procs).toHaveLength(4);
  });
});
