import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppManager, ancestry, launchIdentity, parseFlatpakInstances, type FlatpakInstance, type ProcEntry, type Spawner } from '../src/main/apps';
import { parseConfig } from '../src/main/config';
import { FakeWindowManager } from '../src/main/windows';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/**
 * Closing, bound to what was identified (AppManager.resolveClose / closeTarget), ownership by
 * process tree: Movie and Music are desktop apps, "assistant" is Nod.ie under another id,
 * Jellyfin and "jelly-kids" share one Flatpak package. Each process Sofa starts gets its own pid
 * (500, 501, ...), under Sofa (400), and its window that pid.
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

[[apps]]
id = "jelly-kids"
name = "Jellyfin Kids"
catalogue = "jellyfin"
wmClass = "jellyfin-kids"
`;

function setup(options: { instances?: () => Promise<FlatpakInstance[]>; killFails?: Set<string>; nodiePids?: number[]; processesFail?: boolean } = {}) {
  const apps = parseConfig(CONFIG).apps;
  const wm = new FakeWindowManager();
  const signalled: number[] = [];
  const childKills: number[] = [];
  const flatpakKills: string[] = [];
  const lines: string[] = [];
  const procs = new Map<number, ProcEntry>();
  const proc = (pid: number, ppid: number, sandboxPid?: number) => procs.set(pid, { pid, ppid, nspid: sandboxPid ? [pid, sandboxPid] : [pid] });
  let nextPid = 500;
  let nextWindow = 90;
  /** The class a Flatpak launch's window comes up with (both apps run the same package). */
  const flatpak = { cls: 'jellyfin-desktop' };
  const spawner: Spawner = (file) => {
    const pid = nextPid++;
    proc(pid, 400);
    const cls = file === 'flatpak' ? flatpak.cls : file.endsWith('movie-player') ? 'movie' : file.endsWith('music-player') ? 'music' : 'nodie';
    const windowId = String(nextWindow++);
    // A Flatpak window's pid is the one inside its sandbox.
    setTimeout(() => { wm.windows.set(cls, [...(wm.windows.get(cls) ?? []), windowId]); wm.pids.set(windowId, file === 'flatpak' ? 2 : pid); wm.classes.set(windowId, cls); }, 100);
    return { pid, kill: vi.fn(() => { childKills.push(pid); return true; }), once: vi.fn(), unref: vi.fn() } as never;
  };
  const mgr = new AppManager(apps, wm, {
    dataDir: '/d', browserFor: () => ({ id: 'edge', binary: '/usr/bin/microsoft-edge-stable' }),
    spawner, isExecutable: () => true, flatpakInstalled: async () => true,
    killPid: (pid) => { signalled.push(pid); },
    programOf: async (pid) => (options.nodiePids?.includes(pid) ? ['nodie-desktop'] : ['player']),
    flatpakInstances: options.instances ?? (async () => []),
    processes: async () => { if (options.processesFail) throw new Error('no /proc'); return procs; },
    runCommand: async (file, args) => {
      if (file === 'flatpak' && args[0] === 'kill') {
        if (options.killFails?.has(args[1]!)) throw new Error(`no instance ${args[1]}`);
        flatpakKills.push(args[1]!);
      }
    },
    log: (line) => lines.push(line),
  });
  const open = async (id: string) => { const result = mgr.open(id); await vi.advanceTimersByTimeAsync(600); return result; };
  return { apps, wm, mgr, signalled, childKills, flatpakKills, lines, open, proc, procs, flatpak };
}

describe('Close: launch identity, by process tree', () => {
  it('a retained child whose id is given to another app (a config reload) is never signalled: only the new app’s own windows are', async () => {
    const { apps, wm, mgr, signalled, childKills, open, proc } = setup();
    expect((await open('music')).ok).toBe(true); // child 500, window 90
    mgr.setApps(apps.map((a) => (a.id === 'music' ? { ...a, name: 'Film', command: ['/usr/bin/film'], wmClass: 'film' } : a)));
    wm.windows.set('film', ['77']);
    wm.pids.set('77', 777);
    proc(777, 1);
    const target = (await mgr.resolveClose('music'))!;
    expect(target.ours).toBeUndefined();
    expect(target.pids).toEqual([777]);
    expect((await mgr.closeTarget(target)).closed).toBe(true);
    expect(signalled).toEqual([777]);
    expect(childKills).toEqual([]);
    expect(mgr.startedIds()).toEqual(['music']); // the old child is still tracked as what it was started as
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

  it('replay: Nod.ie’s launcher is 510 and her window belongs to its child 511: Movie’s close is refused, 511 never signalled', async () => {
    const { wm, mgr, open, proc, signalled } = setup();
    expect((await open('assistant')).ok).toBe(true); // Nod.ie as "assistant": launch 500
    proc(511, 500); // her Electron window's process, below her launcher
    wm.windows.set('movie', ['70', '91']);
    wm.pids.set('70', 700).set('91', 511);
    wm.classes.set('91', 'movie'); // a generic class: nothing but the process tree gives her away
    proc(700, 1);
    const target = (await mgr.resolveClose('movie'))!;
    expect(target.assistant).toBe(true);
    expect(target.pids).toEqual([700]);
    expect(signalled).toEqual([]);
  });

  it('a window of the app whose process is below one Sofa started as another (ordinary) app is not signalled', async () => {
    const { wm, mgr, signalled, open, proc } = setup();
    expect((await open('music')).ok).toBe(true); // launch 500
    proc(512, 500);
    proc(700, 1);
    wm.windows.set('movie', ['70', '92']);
    wm.pids.set('70', 700).set('92', 512);
    const target = (await mgr.resolveClose('movie'))!;
    expect(target.assistant).toBe(false);
    expect(target.pids).toEqual([700]);
    await mgr.closeTarget(target);
    expect(signalled).toEqual([700]);
  });

  it('the process table can’t be read: nothing is identified to signal (unreadable)', async () => {
    const { wm, mgr, signalled } = setup({ processesFail: true });
    wm.windows.set('movie', ['70']);
    wm.pids.set('70', 700);
    const target = (await mgr.resolveClose('movie'))!;
    expect(target).toMatchObject({ unreadable: true, pids: [] });
    expect((await mgr.closeTarget(target)).closed).toBe(false);
    expect(signalled).toEqual([]);
  });

  it('ancestry: the process and those above it, never init, as far as the table knows', () => {
    const procs = new Map<number, ProcEntry>([[30, { pid: 30, ppid: 20, nspid: [30] }], [20, { pid: 20, ppid: 1, nspid: [20] }]]);
    expect(ancestry(30, procs)).toEqual([30, 20]);
    expect(ancestry(99, procs)).toEqual([99]);
  });
});

describe('Close: a Flatpak app’s instances', () => {
  it('replay: two apps share the package; the instance holding the other app’s launch is never killed, the one with this app’s window is', async () => {
    const instances: FlatpakInstance[] = [];
    const { wm, mgr, flatpakKills, open, proc, flatpak } = setup({ instances: async () => instances });
    flatpak.cls = 'jellyfin-kids';
    expect((await open('jelly-kids')).ok).toBe(true); // launched: 500
    instances.push({ instance: 'A', pid: 500, childPid: 550 }, { instance: 'B', pid: 600, childPid: 650 });
    proc(550, 500, 2);
    proc(600, 1);
    proc(650, 600, 2);
    wm.windows.set('jellyfin-desktop', ['42']);
    wm.pids.set('42', 2); // Jellyfin's window: pid 2 inside its sandbox, as in both instances
    const target = (await mgr.resolveClose('jellyfin'))!;
    expect(target.instances.map((i) => i.instance)).toEqual(['B']);
    await mgr.closeTarget(target);
    expect(flatpakKills).toEqual(['B']);
  });

  it('two instances that neither Sofa launched nor can be told apart by the window: neither is killed', async () => {
    const { wm, mgr, proc } = setup({ instances: async () => [{ instance: 'A', pid: 600, childPid: 650 }, { instance: 'B', pid: 700, childPid: 750 }] });
    proc(650, 600, 2);
    proc(750, 700, 2);
    wm.windows.set('jellyfin-desktop', ['42']);
    wm.pids.set('42', 2);
    expect((await mgr.resolveClose('jellyfin'))!.instances).toEqual([]);
  });

  it('by host pid, or as Sofa’s own launch, never every instance of the package', async () => {
    const { wm, mgr, open, proc } = setup({ instances: async () => [{ instance: 'A', pid: 500 }, { instance: 'B', pid: 600, childPid: 650 }, { instance: 'C', pid: 800 }] });
    await open('jellyfin'); // launch 500 is instance A's wrapper
    proc(650, 600);
    proc(800, 1);
    wm.windows.set('jellyfin-desktop', ['42']);
    wm.pids.set('42', 650); // a window whose pid is a host pid of instance B
    expect((await mgr.resolveClose('jellyfin'))!.instances.map((i) => i.instance)).toEqual(['A', 'B']);
  });

  it('each instance is killed by its own id; one that fails is that one’s alone, and the report says how many', async () => {
    const three: FlatpakInstance[] = [{ instance: '111', pid: 4100 }, { instance: '222', pid: 4200 }, { instance: '333', pid: 4300 }];
    const { wm, mgr, flatpakKills, lines, proc } = setup({ instances: async () => three, killFails: new Set(['222']) });
    for (const pid of [4100, 4200, 4300]) proc(pid, 1);
    wm.windows.set('jellyfin-desktop', ['41', '42', '43']);
    wm.pids.set('41', 4100).set('42', 4200).set('43', 4300);
    const target = (await mgr.resolveClose('jellyfin'))!;
    expect(await mgr.closeTarget(target)).toEqual({ closed: true, instances: { killed: 2, of: 3 } });
    expect(flatpakKills).toEqual(['111', '333']);
    expect(lines).toContain('Close: Jellyfin: instance 222 not closed: no instance 222');
  });

  it('replay: Sofa’s own instance won’t close while a sibling does: it stays Sofa’s, and cleanup tries it again', async () => {
    const instances: FlatpakInstance[] = [];
    const failing = new Set(['A']);
    const { wm, mgr, flatpakKills, open, proc } = setup({ instances: async () => instances, killFails: failing });
    await open('jellyfin'); // launch 500
    instances.push({ instance: 'A', pid: 500 }, { instance: 'B', pid: 600 });
    proc(600, 1);
    wm.windows.set('jellyfin-desktop', ['42']);
    wm.pids.set('42', 600);
    expect(await mgr.closeTarget((await mgr.resolveClose('jellyfin'))!)).toEqual({ closed: true, instances: { killed: 1, of: 2 } });
    expect(mgr.startedIds()).toEqual(['jellyfin']);
    instances.splice(1); // B has gone
    wm.windows.delete('jellyfin-desktop');
    failing.clear();
    await mgr.closeStarted();
    expect(flatpakKills).toEqual(['B', 'A']);
    expect(mgr.startedIds()).toEqual([]);
  });

  it('replay: session cleanup never kills a headless instance of an adopted app whose window has gone', async () => {
    const instances: FlatpakInstance[] = [{ instance: 'A', pid: 600, childPid: 650 }];
    const { wm, mgr, flatpakKills, open, proc } = setup({ instances: async () => instances });
    proc(650, 600, 2);
    wm.windows.set('jellyfin-desktop', ['42']);
    wm.pids.set('42', 2);
    await open('jellyfin'); // adopted: Sofa launched nothing
    wm.windows.delete('jellyfin-desktop');
    instances.splice(0, 1, { instance: 'C', pid: 900, childPid: 950 }); // a later headless one
    proc(950, 900, 2);
    await mgr.closeSession();
    expect(flatpakKills).toEqual([]);
  });

  it('flatpak ps failing: nothing to kill, and it says so (unreadable)', async () => {
    const { mgr, flatpakKills } = setup({ instances: async () => { throw new Error('flatpak ps failed'); } });
    const target = (await mgr.resolveClose('jellyfin'))!;
    expect(target).toMatchObject({ unreadable: true, instances: [] });
    expect((await mgr.closeTarget(target)).closed).toBe(false);
    expect(flatpakKills).toEqual([]);
  });

  it('parses flatpak ps: application, instance, pid and child pid; other apps and odd lines skipped', () => {
    const out = 'org.jellyfin.JellyfinDesktop\t111\t4100\t4102\ncom.spotify.Client\t999\t9000\t9001\norg.jellyfin.JellyfinDesktop\t222\t4200\nnonsense\n';
    expect(parseFlatpakInstances(out, 'org.jellyfin.JellyfinDesktop')).toEqual([{ instance: '111', pid: 4100, childPid: 4102 }, { instance: '222', pid: 4200 }]);
  });

  it('the token changes with the instances to kill', async () => {
    let instances: FlatpakInstance[] = [{ instance: 'A', pid: 600 }];
    const { wm, mgr, proc } = setup({ instances: async () => instances });
    proc(600, 1);
    proc(700, 1);
    wm.windows.set('jellyfin-desktop', ['42', '43']);
    wm.pids.set('42', 600).set('43', 700);
    const before = (await mgr.resolveClose('jellyfin'))!.token;
    expect((await mgr.resolveClose('jellyfin'))!.token).toBe(before);
    instances = [...instances, { instance: 'B', pid: 700 }];
    expect((await mgr.resolveClose('jellyfin'))!.token).not.toBe(before);
  });
});
