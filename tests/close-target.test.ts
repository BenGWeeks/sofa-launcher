import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppManager, launchIdentity, parseFlatpakInstances, type FlatpakInstance, type Spawner } from '../src/main/apps';
import { parseConfig } from '../src/main/config';
import { FakeWindowManager } from '../src/main/windows';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/**
 * Close apps, bound to what was identified (AppManager.resolveClose / closeTarget): Movie and
 * Music are desktop apps, "assistant" is Nod.ie under another id, Jellyfin a Flatpak app.
 * Each process Sofa starts gets its own pid, and its window that pid.
 */
const CONFIG = `
[[apps]]
id = "movie"
name = "Movie"
type = "desktop"
command = ["/usr/bin/movie-player"]
wmClass = "movie"

[[apps]]
id = "music"
name = "Music"
type = "desktop"
command = ["/usr/bin/music-player"]
wmClass = "music"

[[apps]]
id = "assistant"
catalogue = "nodie"

[[apps]]
id = "jellyfin"
catalogue = "jellyfin"
`;

function setup(options: { instances?: (appId: string) => Promise<FlatpakInstance[]>; killFails?: Set<string>; nodiePids?: number[] } = {}) {
  const apps = parseConfig(CONFIG).apps;
  const wm = new FakeWindowManager();
  const signalled: number[] = [];
  const childKills: number[] = [];
  const flatpakKills: string[] = [];
  const lines: string[] = [];
  let nextPid = 500;
  let nextWindow = 90;
  const spawner: Spawner = (file) => {
    const pid = nextPid++;
    const cls = file.endsWith('movie-player') ? 'movie' : file.endsWith('music-player') ? 'music' : 'nodie';
    const windowId = String(nextWindow++);
    setTimeout(() => { wm.windows.set(cls, [...(wm.windows.get(cls) ?? []), windowId]); wm.pids.set(windowId, pid); wm.classes.set(windowId, cls); }, 100);
    return { pid, kill: vi.fn(() => { childKills.push(pid); return true; }), once: vi.fn(), unref: vi.fn() } as never;
  };
  const mgr = new AppManager(apps, wm, {
    dataDir: '/d', browserFor: () => ({ id: 'edge', binary: '/usr/bin/microsoft-edge-stable' }),
    spawner, isExecutable: () => true, flatpakInstalled: async () => true,
    killPid: (pid) => { signalled.push(pid); },
    programOf: async (pid) => (options.nodiePids?.includes(pid) ? ['nodie-desktop'] : ['player']),
    flatpakInstances: options.instances ?? (async () => []),
    runCommand: async (file, args) => {
      if (file === 'flatpak' && args[0] === 'kill') {
        if (options.killFails?.has(args[1]!)) throw new Error(`no instance ${args[1]}`);
        flatpakKills.push(args[1]!);
      }
    },
    log: (line) => lines.push(line),
  });
  const open = async (id: string) => { const result = mgr.open(id); await vi.advanceTimersByTimeAsync(600); return result; };
  return { apps, wm, mgr, signalled, childKills, flatpakKills, lines, open };
}

describe('Close: launch identity', () => {
  it('a retained child whose id is given to another app (a config reload) is never signalled: only the new app’s own windows are', async () => {
    const { apps, wm, mgr, signalled, childKills, open } = setup();
    expect((await open('music')).ok).toBe(true); // child 500, window 90
    // The reload gives "music" to a film player; its own window is 77, process 777.
    mgr.setApps(apps.map((a) => (a.id === 'music' ? { ...a, name: 'Film', command: ['/usr/bin/film'], wmClass: 'film' } : a)));
    wm.windows.set('film', ['77']);
    wm.pids.set('77', 777);
    const target = (await mgr.resolveClose('music'))!;
    expect(target.ours).toBeUndefined();
    expect(target.pids).toEqual([777]);
    expect((await mgr.closeTarget(target)).closed).toBe(true);
    expect(signalled).toEqual([777]);
    expect(childKills).toEqual([]);
    // The old child is still tracked as what it was started as.
    expect(mgr.startedIds()).toEqual(['music']);
  });

  it('the same app after an unrelated reload (its name, pauseWhenLeft) is still the one Sofa started', async () => {
    const { apps, mgr, childKills, open } = setup();
    await open('music');
    mgr.setApps(apps.map((a) => (a.id === 'music' ? { ...a, name: 'Music!', pauseWhenLeft: false } : a)));
    expect(launchIdentity(mgr.get('music')!)).toBe(launchIdentity(apps.find((a) => a.id === 'music')!));
    const target = (await mgr.resolveClose('music'))!;
    expect(target.ours?.child.pid).toBe(500);
    expect((await mgr.closeTarget(target)).closed).toBe(true);
    expect(childKills).toEqual([500]);
    expect(mgr.startedIds()).toEqual([]);
  });

  it('a window of the app whose process Sofa started as Nod.ie (under another id) makes the whole close Nod.ie’s: refused', async () => {
    const { wm, mgr, open } = setup({ nodiePids: [500] });
    expect((await open('assistant')).ok).toBe(true); // Nod.ie as "assistant": child 500, window 90 (class nodie)
    // Movie shares a generic class with her: Nod.ie's window is among Movie's.
    wm.windows.set('movie', ['70', '90']);
    wm.pids.set('70', 700);
    const target = (await mgr.resolveClose('movie'))!;
    expect(target.assistant).toBe(true);
    expect(target.pids).not.toContain(500);
  });

  it('even when neither her window class nor her program gives her away: what Sofa started her as counts', async () => {
    const { wm, mgr, open } = setup(); // her program reads as an ordinary player's
    await open('assistant');
    wm.windows.set('movie', ['70', '90']);
    wm.pids.set('70', 700);
    wm.classes.set('90', 'movie');
    const target = (await mgr.resolveClose('movie'))!;
    expect(target.assistant).toBe(true);
  });

  it('a window of the app whose process Sofa started as another (ordinary) app is not signalled', async () => {
    const { wm, mgr, signalled, open } = setup();
    expect((await open('music')).ok).toBe(true); // child 500, window 90
    wm.windows.set('movie', ['70', '90']); // Music's window, under Movie's class
    wm.pids.set('70', 700);
    const target = (await mgr.resolveClose('movie'))!;
    expect(target.assistant).toBe(false);
    expect(target.pids).toEqual([700]);
    await mgr.closeTarget(target);
    expect(signalled).toEqual([700]);
  });
});

describe('Close: Flatpak instances', () => {
  const three: FlatpakInstance[] = [{ instance: '111', pid: 4100 }, { instance: '222', pid: 4200 }, { instance: '333', pid: 4300 }];

  it('each instance is killed by its own id; one that fails is that one’s alone, and the report says how many', async () => {
    const { wm, mgr, flatpakKills, lines } = setup({ instances: async () => three, killFails: new Set(['222']) });
    wm.windows.set('jellyfin-desktop', ['42']);
    wm.pids.set('42', 2);
    const target = (await mgr.resolveClose('jellyfin'))!;
    expect(target.instances.map((i) => i.instance)).toEqual(['111', '222', '333']);
    expect(await mgr.closeTarget(target)).toEqual({ closed: true, instances: { killed: 2, of: 3 } });
    expect(flatpakKills).toEqual(['111', '333']);
    expect(lines).toContain('Close: Jellyfin: instance 222 not closed: no instance 222');
  });

  it('every instance failing closes nothing', async () => {
    const { mgr, flatpakKills } = setup({ instances: async () => three, killFails: new Set(['111', '222', '333']) });
    expect(await mgr.closeTarget((await mgr.resolveClose('jellyfin'))!)).toEqual({ closed: false, instances: { killed: 0, of: 3 } });
    expect(flatpakKills).toEqual([]);
  });

  it('flatpak ps failing: nothing to kill, and it says so (instancesFailed, unknown)', async () => {
    const { mgr, flatpakKills } = setup({ instances: async () => { throw new Error('flatpak ps failed'); } });
    const target = (await mgr.resolveClose('jellyfin'))!;
    expect(target).toMatchObject({ instancesFailed: true, unknown: true, instances: [] });
    expect((await mgr.closeTarget(target)).closed).toBe(false);
    expect(flatpakKills).toEqual([]);
  });

  it('parses flatpak ps: application, instance, pid and child pid; other apps and odd lines skipped', () => {
    const out = 'org.jellyfin.JellyfinDesktop\t111\t4100\t4102\ncom.spotify.Client\t999\t9000\t9001\norg.jellyfin.JellyfinDesktop\t222\t4200\nnonsense\n';
    expect(parseFlatpakInstances(out, 'org.jellyfin.JellyfinDesktop')).toEqual([{ instance: '111', pid: 4100, childPid: 4102 }, { instance: '222', pid: 4200 }]);
  });

  it('the token changes with the instances found', async () => {
    let instances = three.slice(0, 2);
    const { mgr } = setup({ instances: async () => instances });
    const before = (await mgr.resolveClose('jellyfin'))!.token;
    expect((await mgr.resolveClose('jellyfin'))!.token).toBe(before);
    instances = three;
    expect((await mgr.resolveClose('jellyfin'))!.token).not.toBe(before);
  });
});

describe('Close: what can’t be found is unknown', () => {
  it('its windows, or a window’s process', async () => {
    const { wm, mgr } = setup();
    wm.windows.set('movie', ['42']);
    expect((await mgr.resolveClose('movie'))!.unknown).toBe(true); // no pid for window 42
    wm.pids.set('42', 4200);
    expect((await mgr.resolveClose('movie'))!.unknown).toBe(false);
    wm.findByClass = async () => { throw new Error('X server gone'); };
    wm.describeClass = async () => { throw new Error('X server gone'); };
    expect((await mgr.resolveClose('movie'))!).toMatchObject({ unknown: true, windows: [] });
  });
});
