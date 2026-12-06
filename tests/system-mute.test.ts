import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Any real process start would go through node:child_process: fail loudly if a test reaches it.
const child = vi.hoisted(() => ({
  spawn: vi.fn(() => { throw new Error('spawn in a test'); }),
  execFile: vi.fn(() => { throw new Error('execFile in a test'); }),
}));
vi.mock('node:child_process', async (importOriginal) => ({ ...(await importOriginal<object>()), ...child }));

import { createSystemMute, isSinkEvent, muteBadgeBounds, muteBadgeVisible, parseSinkMute, SystemMuteWatcher, type MuteSources } from '../src/main/system-mute';
import { withLogTime } from '../src/main/log-time';

/** A fake pactl: `answer` is what get-sink-mute prints; subscribers are started and ended by hand. */
function fakePactl() {
  const fake = {
    answer: 'Mute: no\n' as string | Error,
    queries: 0,
    subscribers: [] as { line(text: string): void; exit(): void; stopped: boolean }[],
    failSubscribe: false,
    sources: {} as MuteSources,
  };
  fake.sources = {
    query: async () => {
      fake.queries++;
      if (fake.answer instanceof Error) throw fake.answer;
      return fake.answer;
    },
    subscribe: (onLine, onExit) => {
      if (fake.failSubscribe) throw new Error('spawn pactl ENOENT');
      const subscriber = { line: onLine, exit: onExit, stopped: false };
      fake.subscribers.push(subscriber);
      return { stop: () => { subscriber.stopped = true; } };
    },
  };
  return fake;
}
const SINK = "Event 'change' on sink #53";
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.useRealTimers();
  child.spawn.mockClear();
  child.execFile.mockClear();
});

describe('parseSinkMute', () => {
  it('reads pactl get-sink-mute', () => {
    expect(parseSinkMute('Mute: yes\n')).toBe(true);
    expect(parseSinkMute('Mute: no\n')).toBe(false);
    expect(parseSinkMute('  mute:  YES  ')).toBe(true);
  });
  it('is null for anything else', () => {
    expect(parseSinkMute('')).toBeNull();
    expect(parseSinkMute('Stumm: ja\n')).toBeNull();
    expect(parseSinkMute('Mute: maybe\n')).toBeNull();
    expect(parseSinkMute('Failure: No such entity\n')).toBeNull();
  });
});

describe('isSinkEvent', () => {
  it('is true for sink and server events only', () => {
    expect(isSinkEvent(SINK)).toBe(true);
    expect(isSinkEvent("Event 'new' on sink #70")).toBe(true);
    expect(isSinkEvent("Event 'remove' on sink #70\n")).toBe(true);
    expect(isSinkEvent("Event 'change' on server #4294967295")).toBe(true);
    expect(isSinkEvent("Event 'change' on sink-input #81")).toBe(false);
    expect(isSinkEvent("Event 'change' on source #54")).toBe(false);
    expect(isSinkEvent("Event 'new' on client #99")).toBe(false);
    expect(isSinkEvent('')).toBe(false);
  });
});

describe('SystemMuteWatcher', () => {
  it('reports the first reading as initial and later ones as changes', async () => {
    const pactl = fakePactl();
    pactl.answer = 'Mute: yes\n';
    const seen: [boolean, boolean][] = [];
    const watcher = new SystemMuteWatcher(pactl.sources, (muted, initial) => seen.push([muted, initial]));
    expect(watcher.muted).toBe(false);
    watcher.start();
    await settle();
    expect(seen).toEqual([[true, true]]);
    expect(watcher.muted).toBe(true);

    pactl.answer = 'Mute: no\n';
    pactl.subscribers[0]!.line(SINK);
    await vi.advanceTimersByTimeAsync(150);
    expect(seen).toEqual([[true, true], [false, false]]);
    expect(watcher.muted).toBe(false);
    watcher.dispose();
  });

  it('looks once for a burst of events, and not at all for other events or an unchanged state', async () => {
    const pactl = fakePactl();
    const onChange = vi.fn();
    const watcher = new SystemMuteWatcher(pactl.sources, onChange);
    watcher.start();
    await vi.advanceTimersByTimeAsync(150); // the first reading, and the look after subscribing
    onChange.mockClear();
    const before = pactl.queries;

    for (let i = 0; i < 20; i++) pactl.subscribers[0]!.line(SINK); // a held volume button
    await vi.advanceTimersByTimeAsync(149);
    expect(pactl.queries).toBe(before);
    await vi.advanceTimersByTimeAsync(1);
    expect(pactl.queries).toBe(before + 1);
    expect(onChange).not.toHaveBeenCalled(); // volume changed, mute did not

    pactl.subscribers[0]!.line("Event 'change' on sink-input #81");
    await vi.advanceTimersByTimeAsync(1000);
    expect(pactl.queries).toBe(before + 1);
    watcher.dispose();
  });

  it('looks again when the default sink changes', async () => {
    const pactl = fakePactl();
    const onChange = vi.fn();
    const watcher = new SystemMuteWatcher(pactl.sources, onChange);
    watcher.start();
    await vi.advanceTimersByTimeAsync(150);
    pactl.answer = 'Mute: yes\n'; // the new default output is muted
    pactl.subscribers[0]!.line("Event 'change' on server #4294967295");
    await vi.advanceTimersByTimeAsync(150);
    expect(onChange).toHaveBeenLastCalledWith(true, false);
    watcher.dispose();
  });

  it('does not poll while the subscriber runs', async () => {
    const pactl = fakePactl();
    const watcher = new SystemMuteWatcher(pactl.sources, vi.fn());
    watcher.start();
    await vi.advanceTimersByTimeAsync(150);
    const before = pactl.queries;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pactl.queries).toBe(before);
    watcher.dispose();
  });

  it('restarts a subscriber that exits, waiting twice as long each time, and polls meanwhile', async () => {
    const pactl = fakePactl();
    const onChange = vi.fn();
    const watcher = new SystemMuteWatcher(pactl.sources, onChange);
    watcher.start();
    await settle();
    expect(pactl.subscribers).toHaveLength(1);

    pactl.subscribers[0]!.exit();
    pactl.subscribers[0]!.exit(); // 'error' and 'exit' can both fire: counted once
    await vi.advanceTimersByTimeAsync(999);
    expect(pactl.subscribers).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(pactl.subscribers).toHaveLength(2);

    pactl.subscribers[1]!.exit(); // again, at once: 2 s this time
    await vi.advanceTimersByTimeAsync(1999);
    expect(pactl.subscribers).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(pactl.subscribers).toHaveLength(3);

    pactl.subscribers[2]!.exit(); // 4 s
    await vi.advanceTimersByTimeAsync(4000);
    expect(pactl.subscribers).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(150);
    pactl.subscribers[3]!.exit(); // 8 s: long enough for one 5 s poll
    pactl.answer = 'Mute: yes\n';
    await vi.advanceTimersByTimeAsync(4999);
    expect(onChange).not.toHaveBeenCalledWith(true, false);
    await vi.advanceTimersByTimeAsync(1);
    expect(onChange).toHaveBeenLastCalledWith(true, false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(pactl.subscribers).toHaveLength(5);
    watcher.dispose();
  });

  it('starts from the short wait again after a subscriber that ran for a while', async () => {
    const pactl = fakePactl();
    const watcher = new SystemMuteWatcher(pactl.sources, vi.fn());
    watcher.start();
    await settle();
    pactl.subscribers[0]!.exit();
    await vi.advanceTimersByTimeAsync(1000);
    pactl.subscribers[1]!.exit();
    await vi.advanceTimersByTimeAsync(2000);
    expect(pactl.subscribers).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(10_000); // healthy
    pactl.subscribers[2]!.exit();
    await vi.advanceTimersByTimeAsync(1000);
    expect(pactl.subscribers).toHaveLength(4);
    watcher.dispose();
  });

  it('falls back to polling every 5 s when subscribe is unavailable, with restarts capped at a minute', async () => {
    const pactl = fakePactl();
    pactl.failSubscribe = true;
    const onChange = vi.fn();
    const watcher = new SystemMuteWatcher(pactl.sources, onChange);
    expect(() => watcher.start()).not.toThrow();
    await settle();
    expect(onChange).toHaveBeenLastCalledWith(false, true);
    pactl.answer = 'Mute: yes\n';
    await vi.advanceTimersByTimeAsync(5000);
    expect(onChange).toHaveBeenLastCalledWith(true, false);
    pactl.answer = 'Mute: no\n';
    await vi.advanceTimersByTimeAsync(5000);
    expect(onChange).toHaveBeenLastCalledWith(false, false);

    // Much later subscribe works: one more attempt within the cap, then no more polling.
    await vi.advanceTimersByTimeAsync(600_000);
    pactl.failSubscribe = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pactl.subscribers).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(150);
    const before = pactl.queries;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(pactl.queries).toBe(before);
    watcher.dispose();
  });

  it('keeps the last known state when pactl fails or prints nonsense, and survives a throwing listener', async () => {
    const pactl = fakePactl();
    pactl.answer = 'Mute: yes\n';
    const onChange = vi.fn(() => { throw new Error('listener failed'); });
    const watcher = new SystemMuteWatcher(pactl.sources, onChange);
    watcher.start();
    await vi.advanceTimersByTimeAsync(150);
    expect(watcher.muted).toBe(true);

    pactl.answer = new Error('Connection refused');
    pactl.subscribers[0]!.line(SINK);
    await vi.advanceTimersByTimeAsync(150);
    pactl.answer = 'garbage';
    pactl.subscribers[0]!.line(SINK);
    await vi.advanceTimersByTimeAsync(150);
    expect(watcher.muted).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(1);

    pactl.answer = 'Mute: no\n';
    pactl.subscribers[0]!.line(SINK);
    await vi.advanceTimersByTimeAsync(150);
    expect(watcher.muted).toBe(false);
    watcher.dispose();
  });

  it('survives a query that throws rather than rejects', async () => {
    const onChange = vi.fn();
    const watcher = new SystemMuteWatcher({
      query: () => { throw new Error('execFile failed'); },
      subscribe: () => ({ stop: () => undefined }),
    }, onChange);
    expect(() => watcher.start()).not.toThrow();
    await vi.advanceTimersByTimeAsync(1000);
    expect(onChange).not.toHaveBeenCalled();
    watcher.dispose();
  });

  it('stops the subscriber and everything else on dispose', async () => {
    const pactl = fakePactl();
    const onChange = vi.fn();
    const watcher = new SystemMuteWatcher(pactl.sources, onChange);
    watcher.start();
    await vi.advanceTimersByTimeAsync(150);
    onChange.mockClear();
    const before = pactl.queries;
    pactl.subscribers[0]!.line(SINK); // a look is pending
    watcher.dispose();
    expect(pactl.subscribers[0]!.stopped).toBe(true);
    pactl.answer = 'Mute: yes\n';
    pactl.subscribers[0]!.line(SINK);
    pactl.subscribers[0]!.exit(); // killed: must not restart
    await vi.advanceTimersByTimeAsync(120_000);
    expect(pactl.queries).toBe(before);
    expect(pactl.subscribers).toHaveLength(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('createSystemMute', () => {
  it('never runs pactl in demo mode', async () => {
    const pactl = fakePactl();
    const onChange = vi.fn();
    // Default sources (the real pactl) and fakes alike: neither may be used.
    for (const mute of [createSystemMute({ demo: true }, onChange), createSystemMute({ demo: true }, onChange, pactl.sources)]) {
      mute.start();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(mute.muted).toBe(false);
      mute.dispose();
    }
    expect(child.spawn).not.toHaveBeenCalled();
    expect(child.execFile).not.toHaveBeenCalled();
    expect(pactl.queries).toBe(0);
    expect(pactl.subscribers).toHaveLength(0);
    expect(onChange).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shows the badge in demo mode with --demo-muted, still without pactl', async () => {
    const mute = createSystemMute({ demo: true, demoMuted: true }, vi.fn());
    mute.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mute.muted).toBe(true);
    expect(child.spawn).not.toHaveBeenCalled();
    expect(child.execFile).not.toHaveBeenCalled();
  });

  it('watches for real outside demo mode', async () => {
    const pactl = fakePactl();
    pactl.answer = 'Mute: yes\n';
    const mute = createSystemMute({ demo: false, demoMuted: true }, vi.fn(), pactl.sources);
    expect(mute.muted).toBe(false);
    mute.start();
    await settle();
    expect(mute.muted).toBe(true);
    mute.dispose();
  });

  it('does not throw into the app when the real pactl cannot be started', async () => {
    // node:child_process is mocked to throw here, as a missing or broken pactl would.
    const onChange = vi.fn();
    const mute = createSystemMute({ demo: false }, onChange);
    expect(() => mute.start()).not.toThrow();
    await vi.advanceTimersByTimeAsync(5000);
    expect(child.spawn).toHaveBeenCalledWith('pactl', ['subscribe'], expect.objectContaining({ env: expect.objectContaining({ LC_ALL: 'C' }) }));
    expect(child.execFile).toHaveBeenCalledWith('pactl', ['get-sink-mute', '@DEFAULT_SINK@'], expect.anything(), expect.anything());
    expect(mute.muted).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    mute.dispose();
  });
});

describe('the badge over apps', () => {
  it('shows only while muted, away from Home and the panel', () => {
    expect(muteBadgeVisible({ muted: true, homeInFront: false, panelOpen: false })).toBe(true);
    expect(muteBadgeVisible({ muted: false, homeInFront: false, panelOpen: false })).toBe(false);
    expect(muteBadgeVisible({ muted: true, homeInFront: true, panelOpen: false })).toBe(false);
    expect(muteBadgeVisible({ muted: true, homeInFront: false, panelOpen: true })).toBe(false);
  });

  it('sits small in the top-right corner, inside the screen it is given', () => {
    const screen = { x: 1280, y: 0, width: 1280, height: 720 }; // a 4K TV at 3×, right of another screen
    const badge = muteBadgeBounds(screen);
    expect(badge).toEqual({ x: 1280 + 1280 - 128 - 38, y: 29, width: 128, height: 43 });
    expect(badge.x + badge.width).toBeLessThan(screen.x + screen.width);
  });

  it('moves to the top-left when a screen-in-screen inset has the top-right corner', () => {
    const screen = { x: 0, y: 0, width: 1280, height: 720 };
    expect(muteBadgeBounds(screen, 3).x).toBe(38);
    for (const corner of [0, 1, 2]) expect(muteBadgeBounds(screen, corner)).toEqual(muteBadgeBounds(screen));
  });
});

describe('the log lines', () => {
  it('carry the time like the other tagged lines', () => {
    expect(withLogTime('Audio: system output muted', new Date(2026, 11, 6, 9, 5, 7, 42))).toBe('09:05:07.042 Audio: system output muted');
  });
});
