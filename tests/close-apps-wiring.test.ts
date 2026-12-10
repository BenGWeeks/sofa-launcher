import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { AppManager, launchIdentity, type FlatpakInstance, type ProcEntry } from '../src/main/apps';
import { parseConfig, SEED_CONFIG, type ResolvedApp } from '../src/main/config';
import { keepsRunning, listedForClosing } from '../src/main/close-apps';
import { validateAppId, validatePauseWhenLeft } from '../src/main/config-writer';
import { isAssistant } from '../src/main/assistant';
import { FakeWindowManager } from '../src/main/windows';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

// ---- index.ts's own functions, run for real with their ports stubbed --------------------------

const indexSource = ts.createSourceFile('index.ts', readFileSync('src/main/index.ts', 'utf8'), ts.ScriptTarget.Latest, true);
/** Several top-level statements of index.ts, run together (sharing their ports) with their ports stubbed. */
function fromIndex<T extends Record<string, unknown>>(names: string[], ports: Record<string, unknown>): T {
  const js = names.map((name) => {
    const node = indexSource.statements.find((n) =>
      (ts.isFunctionDeclaration(n) && n.name?.text === name) ||
      (ts.isVariableStatement(n) && n.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name)))!;
    return ts.transpileModule(node.getText(indexSource), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  }).join('\n');
  return new Function(...Object.keys(ports), `${js}; return { ${names.join(', ')} };`)(...Object.values(ports));
}

const WINDOWS = { 'sofa-tidal': '11', 'sofa-youtube': '22', 'sofa-netflix': '33', nodie: '44' };
type Result = { outcome: string; home: boolean; rows: unknown[] };
type Bound = { outcome: string; message?: string; partial?: true; navigated: number };

/**
 * Close apps over a real AppManager: TIDAL (window 11, process 111), YouTube (22, 222), Netflix
 * (33, 333), Nod.ie (44, 444) and Jellyfin (Flatpak: instances 111/222/333, wrappers 4100/4200/4300,
 * each holding one of its windows 41/42/43). Sofa's launches are process 5.
 */
function wired(options: { instances?: () => Promise<FlatpakInstance[]>; killFails?: string[] } = {}) {
  const apps = parseConfig(SEED_CONFIG).apps;
  const killed: number[] = [];
  const childKills: string[] = [];
  const flatpakKills: string[] = [];
  const wm = new FakeWindowManager();
  for (const [cls, id] of Object.entries(WINDOWS)) wm.windows.set(cls, [id]);
  wm.pids.set('11', 111).set('22', 222).set('33', 333).set('44', 444);
  for (const [cls, id] of Object.entries(WINDOWS)) wm.classes.set(id, cls);
  wm.windows.set('jellyfin-desktop', ['41', '42', '43']);
  wm.pids.set('41', 4100).set('42', 4200).set('43', 4300);
  const procs = new Map<number, ProcEntry>();
  const proc = (pid: number, ppid: number) => procs.set(pid, { pid, ppid, nspid: [pid] });
  for (const pid of [111, 222, 223, 333, 444, 4100, 4200, 4300, 5]) proc(pid, 1);
  const mgr = new AppManager(apps, wm, {
    dataDir: '/d', browserFor: () => ({ id: 'edge', binary: '/usr/bin/microsoft-edge-stable' }),
    spawner: () => ({ pid: 5, kill: vi.fn((sig: string) => { childKills.push(sig); return true; }), once: vi.fn(), unref: vi.fn() }) as never,
    isExecutable: () => true, flatpakInstalled: async () => true, killPid: (pid) => { killed.push(pid); },
    programOf: async (pid) => (pid === 444 ? ['nodie-desktop'] : ['microsoft-edge-stable']),
    processes: async () => procs,
    flatpakInstances: async (appId) => (appId === 'org.jellyfin.JellyfinDesktop'
      ? (options.instances ?? (async () => [{ instance: '111', pid: 4100 }, { instance: '222', pid: 4200 }, { instance: '333', pid: 4300 }]))()
      : []),
    runCommand: async (file, args) => {
      if (file !== 'flatpak' || args[0] !== 'kill') return;
      if (options.killFails?.includes(args[1]!)) throw new Error('no such instance');
      flatpakKills.push(args[1]!);
    },
  });
  const menu = { id: 'netflix' as string | null };
  const ports = {
    validateAppId, listedForClosing, keepsRunning, isAssistant, launchIdentity, toast: vi.fn(), console: { log: vi.fn() }, goHome: vi.fn(async () => undefined),
    runningApps: vi.fn(async () => []), pipStartGeneration: 0,
    pip: { closing: vi.fn(async () => undefined), stop: vi.fn(async () => undefined), state: { active: true, baseId: 'netflix', insetId: 'tidal', pinned: false } as Record<string, unknown> },
    lastStates: ['tidal', 'netflix', 'nodie', 'youtube', 'assistant', 'jellyfin', 'movie'].map((id) => ({ id, name: id, type: 'web', running: true, installed: true })),
    apps: mgr, panelOpen: () => true, menuAppId: () => menu.id, hidePanel: vi.fn(), hideLauncher: vi.fn(),
  };
  const fns = fromIndex<{
    closeRunningApp: (id: string, token: unknown) => Promise<Result>;
    closeBound: (id: string, confirm: { token: string } | 'force', from: string, list: boolean, bind?: { identity?: string }) => Promise<Bound>;
    closePipKeeping: (keep: 'base' | 'inset') => Promise<void>;
  }>(['closeBound', 'closeRunningApp', 'closePipKeeping'], ports);
  /** The token of the row Close apps lists for an app now. */
  const listed = async (id: string) => (await mgr.resolveClose(id))!.token;
  /** Sofa starts an app (its launch is process 5) and its window appears as `windowId` of that process. */
  const start = async (id: string, cls: string, windowId: string) => {
    wm.windows.delete(cls);
    const pending = mgr.open(id);
    await vi.advanceTimersByTimeAsync(0);
    wm.windows.set(cls, [windowId]);
    wm.pids.set(windowId, 5);
    await vi.advanceTimersByTimeAsync(500);
    expect((await pending).ok).toBe(true);
  };
  return { ...fns, mgr, wm, killed, childKills, flatpakKills, ports, menu, apps, start, listed, proc };
}

describe('Close apps…: every close is confirmed, for the snapshot the row was listed with', () => {
  it('the confirmed row’s token closes it; Home only for the app under the menu; never Nod.ie; no token, no close', async () => {
    const { closeRunningApp, killed, ports, listed } = wired();
    expect(await closeRunningApp('tidal', await listed('tidal'))).toEqual({ outcome: 'closed', home: false, rows: [] });
    expect(killed).toEqual([111]);
    expect(ports.goHome).not.toHaveBeenCalled();
    expect(await closeRunningApp('nodie', await listed('nodie'))).toEqual({ outcome: 'keeps-running', home: false, rows: [] });
    expect(ports.toast).toHaveBeenCalledWith('Nodie keeps running');
    expect(await closeRunningApp('netflix', await listed('netflix'))).toEqual({ outcome: 'closed', home: true, rows: [] });
    expect(ports.goHome).toHaveBeenCalledTimes(1);
    expect(killed).toEqual([111, 333]);
    await expect(closeRunningApp('youtube', null)).rejects.toThrow('not a confirmed close');
    await expect(closeRunningApp('prime', 'a'.repeat(64))).rejects.toThrow('not a running app');
  });

  it('replay: the list showed Movie, its id is given to Concert before OK: nothing is signalled, the list is read again', async () => {
    const { closeRunningApp, killed, mgr, apps, wm, ports, listed, proc } = wired();
    const netflix = apps.find((a) => a.id === 'netflix')!;
    mgr.setApps([...apps, { ...netflix, id: 'movie', name: 'Movie', wmClass: 'sofa-movie' }]);
    wm.windows.set('sofa-movie', ['60']);
    wm.pids.set('60', 600);
    wm.windows.set('sofa-concert', ['61']);
    wm.pids.set('61', 610);
    proc(600, 1);
    proc(610, 1);
    const row = await listed('movie');
    mgr.setApps([...apps, { ...netflix, id: 'movie', name: 'Concert', wmClass: 'sofa-concert' }]);
    expect(await closeRunningApp('movie', row)).toEqual({ outcome: 'changed', home: false, rows: [] });
    expect(ports.toast).toHaveBeenCalledWith('That app changed. Check the list again.');
    expect(ports.runningApps).toHaveBeenCalled();
    expect(killed).toEqual([]);
    // A window more since it was listed: the same.
    const tidal = await listed('tidal');
    wm.windows.set('sofa-tidal', ['11', '12']);
    wm.pids.set('12', 112);
    proc(112, 1);
    expect((await closeRunningApp('tidal', tidal)).outcome).toBe('changed');
    expect(killed).toEqual([]);
  });

  it('every window counts, minimised ones too', async () => {
    const { closeRunningApp, killed, wm, listed } = wired();
    wm.hidden.set('sofa-youtube', [{ id: '23', mapped: false, managed: true, states: ['HIDDEN'] }]);
    wm.pids.set('23', 223);
    expect((await closeRunningApp('youtube', await listed('youtube'))).outcome).toBe('closed');
    expect(killed.sort()).toEqual([222, 223]);
  });

  it('replay: another navigation during the close (another app opened): it doesn’t send you Home after all', async () => {
    const { closeRunningApp, ports, mgr, listed } = wired();
    ports.pip.closing.mockImplementationOnce(async () => { mgr.navigate(); }); // you opened something else meanwhile
    expect(await closeRunningApp('netflix', await listed('netflix'))).toEqual({ outcome: 'closed', home: false, rows: [] });
    expect(ports.goHome).not.toHaveBeenCalled();
  });
});

describe('Close: Nod.ie and launch identity, for every way of closing', () => {
  it('a config swap during the teardown never reaches Nod.ie; resolved after it, nothing is signalled', async () => {
    const { closeRunningApp, closeBound, killed, ports, mgr, apps, listed } = wired();
    ports.pip.closing.mockImplementationOnce(async () => {
      mgr.setApps(apps.map((a) => (a.id === 'tidal' ? { ...a, wmClass: 'nodie' } : a)));
    });
    expect((await closeRunningApp('tidal', await listed('tidal'))).outcome).toBe('closed');
    expect(killed).toEqual([111]);
    // Resolved after such a reload, and asked for then: Nod.ie's window and program are found, nothing is signalled.
    expect((await closeBound('tidal', 'force', 'Close', false)).outcome).toBe('keeps-running');
    expect(killed).toEqual([111]);
    // The panel's own Close app over Nod.ie herself still closes her, as before; Close apps never does.
    expect((await closeBound('nodie', { token: await listed('nodie') }, 'Close apps', true)).outcome).toBe('keeps-running');
    expect((await closeBound('nodie', 'force', 'Close', false)).outcome).toBe('closed');
    expect(killed).toEqual([111, 444]);
  });

  it('forced, bound to the app as it was when asked for: an id given to another app meanwhile is not closed', async () => {
    const { closeBound, killed, mgr, apps } = wired();
    const asked = launchIdentity(mgr.get('tidal')!);
    mgr.setApps(apps.map((a) => (a.id === 'tidal' ? { ...a, wmClass: 'sofa-netflix' } : a)));
    expect((await closeBound('tidal', 'force', 'Close', false, { identity: asked })).outcome).toBe('changed');
    expect(killed).toEqual([]);
  });

  it('Nod.ie started under another id, that id then given to Movie: Movie is closed, her process is never signalled', async () => {
    const { closeRunningApp, killed, childKills, mgr, apps, wm, start, listed, proc } = wired();
    const nodie = apps.find((a) => a.id === 'nodie')!;
    mgr.setApps([...apps, { ...nodie, id: 'assistant', name: 'Assistant', catalogue: 'nodie' }]);
    await start('assistant', 'nodie', '45');
    const netflix = apps.find((a) => a.id === 'netflix')!;
    mgr.setApps([...apps, { ...netflix, id: 'assistant', name: 'Movie', wmClass: 'sofa-movie' }]);
    wm.windows.set('sofa-movie', ['46']);
    wm.pids.set('46', 446);
    proc(446, 1);
    expect((await closeRunningApp('assistant', await listed('assistant'))).outcome).toBe('closed');
    expect(killed).toEqual([446]);
    expect(childKills).toEqual([]);
  });

  it('replay: Movie’s window belongs to a child of Nod.ie’s launcher (one generic class): refused, forced or not, nothing signalled', async () => {
    const { closeRunningApp, closeBound, killed, childKills, mgr, apps, wm, start, listed, proc } = wired();
    const nodie = apps.find((a) => a.id === 'nodie')!;
    const movie = { ...apps.find((a) => a.id === 'netflix')!, id: 'movie', name: 'Movie', wmClass: 'electron' };
    mgr.setApps([...apps, { ...nodie, id: 'assistant', name: 'Assistant', catalogue: 'nodie', wmClass: 'electron' }, movie]);
    await start('assistant', 'electron', '45'); // her launcher: process 5
    proc(511, 5); // her window's process, below it
    wm.windows.set('electron', ['45', '46']);
    wm.pids.set('45', 511).set('46', 446);
    wm.classes.set('45', 'electron').set('46', 'electron');
    proc(446, 1);
    expect((await closeRunningApp('movie', await listed('movie'))).outcome).toBe('keeps-running');
    expect((await closeBound('movie', 'force', 'Close', false)).outcome).toBe('keeps-running');
    expect(killed).toEqual([]);
    expect(childKills).toEqual([]);
  });
});

describe('Close second screen (screen-in-screen): the same bound close', () => {
  function keeping(w: ReturnType<typeof wired>) {
    const open = vi.spyOn(w.mgr, 'open').mockResolvedValue({ ok: true });
    return open;
  }

  it('an id that names another app over Nod.ie’s window is refused, and screen-in-screen stays as it was', async () => {
    const w = wired();
    const { closePipKeeping, killed, childKills, mgr, apps, wm, start, ports } = w;
    const nodie = apps.find((a) => a.id === 'nodie')!;
    mgr.setApps([...apps, { ...nodie, id: 'assistant', name: 'Assistant', catalogue: 'nodie' }]);
    await start('assistant', 'nodie', '45');
    // The retained alias's id is given to Movie, which shares her window.
    const netflix = apps.find((a) => a.id === 'netflix')!;
    mgr.setApps([...apps, { ...netflix, id: 'assistant', name: 'Movie', wmClass: 'nodie' }]);
    wm.windows.set('nodie', ['45']);
    const open = keeping(w);
    ports.pip.state = { active: true, baseId: 'netflix', insetId: 'assistant', pinned: false };
    await closePipKeeping('base');
    expect(killed).toEqual([]);
    expect(childKills).toEqual([]);
    expect(ports.pip.stop).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(ports.toast).toHaveBeenCalledWith('Movie keeps running');
  });

  it('decided first, then screen-in-screen let go of, then closed, then the screen kept comes forward', async () => {
    const w = wired();
    const { closePipKeeping, killed, ports } = w;
    const open = keeping(w);
    const order: string[] = [];
    ports.pip.stop.mockImplementation(async () => { order.push(`stop (killed ${killed.length})`); });
    await closePipKeeping('base');
    expect(order).toEqual(['stop (killed 0)']);
    expect(killed).toEqual([111]);
    expect(open).toHaveBeenCalledWith('netflix', { pausePrevious: false });
  });

  it('replay: every Flatpak kill fails after screen-in-screen stopped: the screen kept still comes forward', async () => {
    const w = wired({ killFails: ['111', '222', '333'] });
    const { closePipKeeping, ports } = w;
    const open = keeping(w);
    ports.pip.state = { active: true, baseId: 'netflix', insetId: 'jellyfin', pinned: false };
    await closePipKeeping('base');
    expect(ports.pip.stop).toHaveBeenCalledTimes(1);
    expect(ports.toast).toHaveBeenCalledWith('Screen-in-screen stopped; Couldn’t close Jellyfin');
    expect(open).toHaveBeenCalledWith('netflix', { pausePrevious: false });
  });

  it('flatpak ps failing: refused before anything is torn down, screen-in-screen stays', async () => {
    const w = wired({ instances: async () => { throw new Error('flatpak ps failed'); } });
    const open = keeping(w);
    w.ports.pip.state = { active: true, baseId: 'netflix', insetId: 'jellyfin', pinned: false };
    await w.closePipKeeping('base');
    expect(w.ports.pip.stop).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(w.ports.toast).toHaveBeenCalledWith('Couldn’t close Jellyfin');
  });
});

describe('Close: a Flatpak app, instance by instance', () => {
  it('flatpak ps failing: “Couldn’t close X”, nothing torn down or killed, forced or not', async () => {
    const { closeRunningApp, closeBound, flatpakKills, ports, listed } = wired({ instances: async () => { throw new Error('flatpak ps failed'); } });
    expect((await closeRunningApp('jellyfin', await listed('jellyfin'))).outcome).toBe('failed');
    expect(ports.toast).toHaveBeenCalledWith('Couldn’t close Jellyfin');
    expect(await closeBound('jellyfin', 'force', 'Close', false)).toEqual({ outcome: 'failed', message: 'Couldn’t close Jellyfin', navigated: 0 });
    expect(ports.pip.closing).not.toHaveBeenCalled();
    expect(flatpakKills).toEqual([]);
  });

  it('one instance that won’t close: the others still are, and it says “Closed 2 of 3 windows of X”', async () => {
    const { closeRunningApp, flatpakKills, ports, listed } = wired({ killFails: ['222'] });
    expect((await closeRunningApp('jellyfin', await listed('jellyfin'))).outcome).toBe('closed');
    expect(flatpakKills).toEqual(['111', '333']);
    expect(ports.toast).toHaveBeenCalledWith('Closed 2 of 3 windows of Jellyfin');
  });

  it('none of them closing: “Couldn’t close X”, not “isn’t running”', async () => {
    const { closeRunningApp, ports, listed } = wired({ killFails: ['111', '222', '333'] });
    expect((await closeRunningApp('jellyfin', await listed('jellyfin'))).outcome).toBe('failed');
    expect(ports.toast).toHaveBeenCalledWith('Couldn’t close Jellyfin');
  });

  it('windows, but no instance that can be told to hold them: “Couldn’t close X”, nothing killed', async () => {
    const { closeBound, flatpakKills, wm } = wired();
    wm.pids.set('41', 2).set('42', 2).set('43', 2); // pids inside sandboxes no instance can be matched to
    expect((await closeBound('jellyfin', 'force', 'Close', false)).outcome).toBe('failed');
    expect(flatpakKills).toEqual([]);
  });
});

describe('restartAt: bound to the app asked for before anything is awaited', () => {
  it('replay: the id is given to a Nod.ie alias while it checks whether the app runs: nothing is closed or opened', async () => {
    const w = wired();
    const { mgr, apps, killed, childKills } = w;
    const nodie = apps.find((a) => a.id === 'nodie')!;
    const openApp = vi.fn(async () => ({ ok: true }));
    const isRunning = vi.spyOn(mgr, 'isRunning').mockImplementation(async () => {
      mgr.setApps(apps.map((a) => (a.id === 'youtube' ? { ...nodie, id: 'youtube', name: 'Assistant', catalogue: 'nodie' } : a)));
      return true;
    });
    const ports = { ...w.ports, pointer: { stop: vi.fn() }, waitUntilGone: vi.fn(async () => true), openApp, setTimeout: vi.fn(), pushApps: vi.fn() };
    const { restartAt } = fromIndex<{ restartAt: (id: string, url: string, why: string) => Promise<{ ok: boolean; message?: string }> }>(['closeBound', 'restartAt'], ports);
    expect(await restartAt('youtube', 'https://example.org/', 'test')).toEqual({ ok: false, message: 'Couldn’t restart YouTube' });
    expect(isRunning).toHaveBeenCalled();
    expect(killed).toEqual([]);
    expect(childKills).toEqual([]);
    expect(openApp).not.toHaveBeenCalled();
  });

  it('the same app: closed, then opened on the page', async () => {
    const w = wired();
    vi.spyOn(w.mgr, 'isRunning').mockResolvedValue(true);
    const openApp = vi.fn(async () => ({ ok: true }));
    const ports = { ...w.ports, pointer: { stop: vi.fn() }, waitUntilGone: vi.fn(async () => true), openApp, setTimeout: vi.fn(), pushApps: vi.fn() };
    const { restartAt } = fromIndex<{ restartAt: (id: string, url: string, why: string) => Promise<{ ok: boolean }> }>(['closeBound', 'restartAt'], ports);
    expect((await restartAt('youtube', 'https://example.org/', 'test')).ok).toBe(true);
    expect(w.killed).toEqual([222]);
    expect(openApp).toHaveBeenCalledWith('youtube', { url: 'https://example.org/' }, 'test');
  });
});

describe('Menu → Keep playing when I leave: setKeepPlaying', () => {
  function keepPlaying(app: { id: string; name: string; pauseWhenLeft?: boolean } & Partial<ResolvedApp>, options: { identity?: string } = {}) {
    const seen: (boolean | undefined)[] = [];
    const state = { fail: false, menu: app.id as string | null };
    const ports = {
      validateAppId, validatePauseWhenLeft, launchIdentity, DEMO: false, configPath: '/config.toml', toast: vi.fn(), console: { log: vi.fn(), error: vi.fn() }, loadConfig: vi.fn(async () => undefined),
      keepPlayingFor: (id: string) => ({ appId: id, on: app.pauseWhenLeft === false }), panelOpen: () => true, menuAppId: () => state.menu,
      panelAppIdentity: options.identity ?? launchIdentity(app as ResolvedApp),
      apps: { get: () => app },
      writeAppPauseWhenLeft: vi.fn((_path: string, _id: string, value: boolean) => { seen.push(app.pauseWhenLeft); if (state.fail) throw new Error('odd TOML'); expect(value).toBe(app.pauseWhenLeft); }),
    };
    const { setKeepPlaying } = fromIndex<{ setKeepPlaying: (id: string, on: boolean) => Promise<unknown> }>(['setKeepPlaying'], ports);
    return { setKeepPlaying, seen, state, ports };
  }
  const TIDAL = { ...parseConfig(SEED_CONFIG).apps.find((a) => a.id === 'tidal')!, pauseWhenLeft: false as boolean | undefined };

  it('applies to the app Sofa holds before the write; a failed write puts it back; only for the app under the menu, taken at once', async () => {
    const tidal = { ...TIDAL };
    const { setKeepPlaying, seen, state, ports } = keepPlaying(tidal);
    const pressed = setKeepPlaying('tidal', false);
    state.menu = 'youtube';
    expect(tidal.pauseWhenLeft).toBe(true); // applied at once: a leave right now already pauses it
    expect(await pressed).toEqual({ appId: 'tidal', on: false, ok: true });
    expect(seen).toEqual([true]);
    state.menu = 'tidal';
    state.fail = true;
    expect(await setKeepPlaying('tidal', true)).toEqual({ appId: 'tidal', on: false, ok: false });
    expect(tidal.pauseWhenLeft).toBe(true); // put back
    expect(ports.toast).toHaveBeenCalledWith('Couldn’t save that setting for TIDAL');
    await expect(setKeepPlaying('youtube', true)).rejects.toThrow();
    state.menu = 'other';
    await expect(setKeepPlaying('tidal', true)).rejects.toThrow('not the app under the menu');
  });

  it('replay: the Menu was opened over Film, its id since given to Radio: refused, nothing written or changed', async () => {
    const radio = { ...TIDAL, name: 'Radio', url: 'https://radio.example.org/' };
    const film = { ...TIDAL, name: 'Film', url: 'https://film.example.org/' };
    const { setKeepPlaying, ports } = keepPlaying(radio, { identity: launchIdentity(film as ResolvedApp) });
    expect(await setKeepPlaying('tidal', false)).toEqual({ appId: 'tidal', on: true, ok: false });
    expect(ports.toast).toHaveBeenCalledWith('Settings changed: open the Menu again');
    expect(ports.writeAppPauseWhenLeft).not.toHaveBeenCalled();
    expect(radio.pauseWhenLeft).toBe(false);
  });
});
