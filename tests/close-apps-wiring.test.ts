import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { AppManager, type FlatpakInstance } from '../src/main/apps';
import { parseConfig, SEED_CONFIG } from '../src/main/config';
import { keepsRunning, listedForClosing, needsConfirmation } from '../src/main/close-apps';
import { validateAppId, validatePauseWhenLeft } from '../src/main/config-writer';
import { isAssistant } from '../src/main/assistant';
import { FakePlaybackController } from '../src/main/mpris';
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
const JELLYFIN_INSTANCES: FlatpakInstance[] = [{ instance: '111', pid: 4100 }, { instance: '222', pid: 4200 }, { instance: '333', pid: 4300 }];
type Status = 'Playing' | 'Paused' | 'unknown' | 'none';
type Result = { outcome: string; home: boolean; rows: unknown[]; closeToken?: string };
type Bound = { outcome: string; token?: string; message?: string; partial?: true };

/**
 * Close apps over a real AppManager: TIDAL (window 11, process 111), YouTube (22, 222), Netflix
 * (33, 333), Nod.ie (44, 444) and Jellyfin (Flatpak, instances 111/222/333).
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
  const mgr = new AppManager(apps, wm, {
    dataDir: '/d', browserFor: () => ({ id: 'edge', binary: '/usr/bin/microsoft-edge-stable' }),
    spawner: () => ({ pid: 5, kill: vi.fn((sig: string) => { childKills.push(sig); return true; }), once: vi.fn(), unref: vi.fn() }) as never,
    isExecutable: () => true, flatpakInstalled: async () => true, killPid: (pid) => { killed.push(pid); },
    programOf: async (pid) => (pid === 444 || pid === 445 || pid === 5 ? ['nodie-desktop'] : ['microsoft-edge-stable']),
    flatpakInstances: async (appId) => (appId === 'org.jellyfin.JellyfinDesktop' ? (options.instances ?? (async () => JELLYFIN_INSTANCES))() : []),
    runCommand: async (file, args) => {
      if (file !== 'flatpak' || args[0] !== 'kill') return;
      if (options.killFails?.includes(args[1]!)) throw new Error('no such instance');
      flatpakKills.push(args[1]!);
    },
  });
  const statuses: Record<string, Status[]> = {};
  const menu = { id: 'netflix' as string | null };
  const ports = {
    validateAppId, listedForClosing, keepsRunning, needsConfirmation, isAssistant, toast: vi.fn(), console: { log: vi.fn() }, goHome: vi.fn(async () => undefined),
    playerStatuses: vi.fn(async (t: { app: { id: string }; windows: string[]; pids?: number[] }) => statuses[t.app.id] ?? ['none']),
    runningApps: vi.fn(async () => []), pipStartGeneration: 0,
    pip: { closing: vi.fn(async () => undefined), stop: vi.fn(async () => undefined), state: { active: true, baseId: 'netflix', insetId: 'tidal', pinned: false } },
    lastStates: ['tidal', 'netflix', 'nodie', 'youtube', 'assistant', 'jellyfin'].map((id) => ({ id, name: id, type: 'web', running: true, installed: true })),
    apps: mgr, panelOpen: () => true, menuAppId: () => menu.id, hidePanel: vi.fn(), hideLauncher: vi.fn(),
  };
  const fns = fromIndex<{
    closeRunningApp: (id: string, token: string | null) => Promise<Result>;
    closeBound: (id: string, confirm: { token: string | null } | 'force', from: string, list: boolean) => Promise<Bound>;
    closePipKeeping: (keep: 'base' | 'inset') => Promise<void>;
  }>(['closeBound', 'closeRunningApp', 'closePipKeeping'], ports);
  /** Sofa starts an app (its child is pid 5) and its window appears as `windowId` with that pid. */
  const start = async (id: string, cls: string, windowId: string) => {
    wm.windows.delete(cls);
    const pending = mgr.open(id);
    await vi.advanceTimersByTimeAsync(0);
    wm.windows.set(cls, [windowId]);
    wm.pids.set(windowId, 5);
    await vi.advanceTimersByTimeAsync(500);
    expect((await pending).ok).toBe(true);
  };
  return { ...fns, mgr, wm, killed, childKills, flatpakKills, statuses, ports, menu, apps, start };
}

describe('Close apps…: asked at the moment of closing, bound to a snapshot', () => {
  it('asks first for a playing app, closes on the second OK with its token; Home only for the app under the menu; never Nod.ie', async () => {
    const { closeRunningApp, killed, statuses, ports } = wired();
    statuses.tidal = ['Paused', 'Playing'];
    const asked = await closeRunningApp('tidal', null);
    expect(asked).toMatchObject({ outcome: 'confirm', home: false, rows: [], closeToken: expect.any(String) });
    expect(killed).toEqual([]);
    expect(ports.pip.closing).not.toHaveBeenCalled(); // backing out leaves screen-in-screen as it was
    expect(await closeRunningApp('tidal', asked.closeToken!)).toEqual({ outcome: 'closed', home: false, rows: [] });
    expect(killed).toEqual([111]);
    expect(ports.goHome).not.toHaveBeenCalled();
    statuses.netflix = ['unknown'];
    expect((await closeRunningApp('netflix', null)).outcome).toBe('confirm');
    statuses.netflix = ['Paused'];
    expect(await closeRunningApp('nodie', null)).toEqual({ outcome: 'keeps-running', home: false, rows: [] });
    expect(ports.toast).toHaveBeenCalledWith('Nodie keeps running');
    expect(await closeRunningApp('netflix', null)).toEqual({ outcome: 'closed', home: true, rows: [] });
    expect(ports.goHome).toHaveBeenCalledTimes(1);
    expect(killed).toEqual([111, 333]);
    await expect(closeRunningApp('prime', null)).rejects.toThrow('not a running app');
  });

  it('the second OK confirms only the snapshot it was asked about', async () => {
    const { closeRunningApp, killed, statuses, mgr, apps, wm } = wired();
    statuses.tidal = ['Playing'];
    const asked = await closeRunningApp('tidal', null);
    mgr.setApps(apps.map((a) => (a.id === 'tidal' ? { ...a, wmClass: 'sofa-netflix' } : a)));
    const again = await closeRunningApp('tidal', asked.closeToken!);
    expect(again.outcome).toBe('confirm');
    expect(again.closeToken).not.toBe(asked.closeToken);
    expect(killed).toEqual([]);
    mgr.setApps(apps);
    const first = await closeRunningApp('tidal', null);
    wm.windows.set('sofa-tidal', ['11', '12']);
    wm.pids.set('12', 112);
    expect((await closeRunningApp('tidal', first.closeToken!)).outcome).toBe('confirm');
    expect(killed).toEqual([]);
  });

  it('a window whose process can’t be read is no telling, so it asks first', async () => {
    const { closeRunningApp, killed, wm } = wired();
    wm.pids.delete('22');
    expect((await closeRunningApp('youtube', null)).outcome).toBe('confirm');
    expect(killed).toEqual([]);
  });

  it('every window counts, minimised ones too, for the snapshot and the signal', async () => {
    const { closeBound, killed, wm, ports } = wired();
    wm.hidden.set('sofa-youtube', [{ id: '23', mapped: false, managed: true, states: ['HIDDEN'] }]);
    wm.pids.set('23', 223);
    ports.playerStatuses.mockImplementation(async (t: { app: { id: string }; windows: string[]; pids?: number[] }) => ((t.pids ?? []).includes(223) ? ['Paused', 'Playing'] : ['Paused']));
    const asked = await closeBound('youtube', { token: null }, 'Close apps', true);
    expect(asked.outcome).toBe('confirm');
    expect((await closeBound('youtube', { token: asked.token! }, 'Close apps', true)).outcome).toBe('closed');
    expect(killed.sort()).toEqual([222, 223]);
  });
});

describe('Close apps…: the decision is taken after the second look', () => {
  it('silent in the first look, playing in the second (started before the decision): asks', async () => {
    const { closeBound, killed, ports } = wired();
    let looks = 0;
    ports.playerStatuses.mockImplementation(async () => (looks++ === 0 ? ['Paused'] : ['Paused', 'Playing']));
    expect((await closeBound('netflix', { token: null }, 'Close apps', true)).outcome).toBe('confirm');
    expect(looks).toBe(2);
    expect(killed).toEqual([]);
  });

  it('playback that starts during the decided teardown is closed anyway (the same verified target)', async () => {
    const { closeBound, killed, ports, statuses } = wired();
    statuses.netflix = ['Paused'];
    ports.pip.closing.mockImplementationOnce(async () => { statuses.netflix = ['Playing']; });
    expect((await closeBound('netflix', { token: null }, 'Close apps', true)).outcome).toBe('closed');
    expect(killed).toEqual([333]);
    expect(ports.playerStatuses).toHaveBeenCalledTimes(2); // not looked at again after the decision
  });
});

describe('Close: Nod.ie and launch identity, for every way of closing', () => {
  it('a config swap during the teardown never reaches Nod.ie; resolved after it, nothing is signalled', async () => {
    const { closeRunningApp, closeBound, killed, statuses, ports, mgr, apps } = wired();
    statuses.tidal = ['Paused'];
    ports.pip.closing.mockImplementationOnce(async () => {
      mgr.setApps(apps.map((a) => (a.id === 'tidal' ? { ...a, wmClass: 'nodie' } : a)));
    });
    expect((await closeRunningApp('tidal', null)).outcome).toBe('closed');
    expect(killed).toEqual([111]);
    expect((await closeBound('tidal', 'force', 'Close', false)).outcome).toBe('keeps-running');
    expect(killed).toEqual([111]);
    // The panel's own Close app over Nod.ie herself still closes her, as before; Close apps never does.
    expect((await closeBound('nodie', { token: null }, 'Close apps', true)).outcome).toBe('keeps-running');
    expect((await closeBound('nodie', 'force', 'Close', false)).outcome).toBe('closed');
    expect(killed).toEqual([111, 444]);
  });

  it('Nod.ie started under another id, that id then given to Movie: Movie is closed, her process is never signalled', async () => {
    const { closeRunningApp, killed, childKills, mgr, apps, wm, start } = wired();
    const nodie = apps.find((a) => a.id === 'nodie')!;
    mgr.setApps([...apps, { ...nodie, id: 'assistant', name: 'Assistant', catalogue: 'nodie' }]);
    await start('assistant', 'nodie', '45');
    const netflix = apps.find((a) => a.id === 'netflix')!;
    mgr.setApps([...apps, { ...netflix, id: 'assistant', name: 'Movie', wmClass: 'sofa-movie' }]);
    wm.windows.set('sofa-movie', ['46']);
    wm.pids.set('46', 446);
    expect((await closeRunningApp('assistant', null)).outcome).toBe('closed');
    expect(killed).toEqual([446]);
    expect(childKills).toEqual([]);
  });

  it('Movie whose windows include the window of Nod.ie started under another id (one generic class and program): refused, nothing signalled', async () => {
    const { closeRunningApp, closeBound, killed, childKills, mgr, apps, wm, start, ports } = wired();
    const nodie = apps.find((a) => a.id === 'nodie')!;
    const movie = { ...apps.find((a) => a.id === 'netflix')!, id: 'movie', name: 'Movie', wmClass: 'electron' };
    mgr.setApps([...apps, { ...nodie, id: 'assistant', name: 'Assistant', catalogue: 'nodie', wmClass: 'electron' }, movie]);
    await start('assistant', 'electron', '45');
    wm.windows.set('electron', ['45', '46']);
    wm.pids.set('46', 446);
    wm.classes.set('45', 'electron').set('46', 'electron');
    ports.lastStates.push({ id: 'movie', name: 'movie', type: 'web', running: true, installed: true });
    expect((await closeRunningApp('movie', null)).outcome).toBe('keeps-running');
    // Forced (the panel's Close app) skips only the playback question, never this.
    expect((await closeBound('movie', 'force', 'Close', false)).outcome).toBe('keeps-running');
    expect(killed).toEqual([]);
    expect(childKills).toEqual([]);
  });

  it('screen-in-screen’s Close second screen goes through the same bound close: an alias of Nod.ie there is refused, and screen-in-screen stays', async () => {
    const { closePipKeeping, killed, childKills, mgr, apps, wm, start, ports } = wired();
    const nodie = apps.find((a) => a.id === 'nodie')!;
    mgr.setApps([...apps, { ...nodie, id: 'assistant', name: 'Assistant', catalogue: 'nodie' }]);
    await start('assistant', 'nodie', '45');
    // The retained alias is remapped to Movie, which shares her window.
    const netflix = apps.find((a) => a.id === 'netflix')!;
    mgr.setApps([...apps, { ...netflix, id: 'assistant', name: 'Movie', wmClass: 'nodie' }]);
    wm.windows.set('nodie', ['45']);
    ports.pip.state = { active: true, baseId: 'netflix', insetId: 'assistant', pinned: false };
    await closePipKeeping('base');
    expect(killed).toEqual([]);
    expect(childKills).toEqual([]);
    expect(ports.pip.stop).not.toHaveBeenCalled();
    expect(ports.toast).toHaveBeenCalledWith('Movie keeps running');
  });

  it('screen-in-screen’s Close second screen: decided first, then screen-in-screen let go of, then closed', async () => {
    const { closePipKeeping, killed, ports } = wired();
    const order: string[] = [];
    ports.pip.stop.mockImplementation(async () => { order.push(`stop (killed ${killed.length})`); });
    ports.pip.state = { active: true, baseId: 'netflix', insetId: 'tidal', pinned: false };
    await closePipKeeping('base');
    expect(order).toEqual(['stop (killed 0)']);
    expect(killed).toEqual([111]);
    expect(ports.pip.closing).not.toHaveBeenCalled(); // its own teardown, not Close apps'
  });
});

describe('Close: a Flatpak app, instance by instance', () => {
  it('flatpak ps failing: “Couldn’t close X”, nothing torn down or killed, forced or not', async () => {
    const { closeRunningApp, closeBound, closePipKeeping, flatpakKills, ports } = wired({ instances: async () => { throw new Error('flatpak ps failed'); } });
    expect((await closeRunningApp('jellyfin', null)).outcome).toBe('failed');
    expect(ports.toast).toHaveBeenCalledWith('Couldn’t close Jellyfin');
    expect(await closeBound('jellyfin', 'force', 'Close', false)).toEqual({ outcome: 'failed', message: 'Couldn’t close Jellyfin' });
    ports.pip.state = { active: true, baseId: 'netflix', insetId: 'jellyfin', pinned: false };
    await closePipKeeping('base');
    expect(ports.pip.closing).not.toHaveBeenCalled();
    expect(ports.pip.stop).not.toHaveBeenCalled(); // screen-in-screen stays
    expect(flatpakKills).toEqual([]);
  });

  it('one instance that won’t close: the others still are, and it says “Closed 2 of 3 windows of X”', async () => {
    const { closeRunningApp, flatpakKills, ports } = wired({ killFails: ['222'] });
    expect((await closeRunningApp('jellyfin', null)).outcome).toBe('closed');
    expect(flatpakKills).toEqual(['111', '333']);
    expect(ports.toast).toHaveBeenCalledWith('Closed 2 of 3 windows of Jellyfin');
  });

  it('none of them closing: “Couldn’t close X”, not “isn’t running”', async () => {
    const { closeRunningApp, ports } = wired({ killFails: ['111', '222', '333'] });
    expect((await closeRunningApp('jellyfin', null)).outcome).toBe('failed');
    expect(ports.toast).toHaveBeenCalledWith('Couldn’t close Jellyfin');
  });
});

describe('playerStatuses: every player of the close target, each Flatpak instance’s too', () => {
  function statusesOf(players: FakePlaybackController) {
    const { playerStatuses } = fromIndex<{ playerStatuses: (t: unknown) => Promise<string[]> }>(['playerStatuses'], { DEMO: false, mediaRoutes: { players } });
    return playerStatuses;
  }

  it('two Jellyfin instances, the second playing: found, so it asks', async () => {
    const players = new FakePlaybackController();
    players.instancePlayers.set('111', ['org.mpris.MediaPlayer2.JellyfinDesktop.a']).set('222', ['org.mpris.MediaPlayer2.JellyfinDesktop.b']);
    players.status.set('org.mpris.MediaPlayer2.JellyfinDesktop.a', 'Paused').set('org.mpris.MediaPlayer2.JellyfinDesktop.b', 'Playing');
    const target = { app: { id: 'jellyfin', flatpak: 'org.jellyfin.JellyfinDesktop' }, pids: [2, 2], instances: JELLYFIN_INSTANCES.slice(0, 2) };
    const statuses = await statusesOf(players)(target);
    expect(statuses).toEqual(['Paused', 'Playing']);
    expect(needsConfirmation(statuses as never)).toBe(true);
  });

  it('an ordinary app: the players of its processes and the one Sofa started; none, unknown, and a status that can’t be read', async () => {
    const players = new FakePlaybackController();
    players.ownedBy.set(111, ['org.mpris.MediaPlayer2.a']).set(5, ['org.mpris.MediaPlayer2.b']);
    players.status.set('org.mpris.MediaPlayer2.a', 'Paused');
    const playerStatuses = statusesOf(players);
    expect(await playerStatuses({ app: { id: 'tidal' }, pids: [111], ours: { child: { pid: 5 } }, instances: [] })).toEqual(['Paused', 'unknown']);
    expect(await playerStatuses({ app: { id: 'tidal' }, pids: [999], instances: [] })).toEqual(['none']);
    players.scopeFails = true;
    expect(await playerStatuses({ app: { id: 'tidal' }, pids: [111], instances: [] })).toEqual(['unknown']);
  });
});

describe('Menu → Keep playing when I leave: setKeepPlaying', () => {
  it('applies to the app Sofa holds before the write; a failed write puts it back; only for the app under the menu, taken at once', async () => {
    const tidal = { id: 'tidal', name: 'TIDAL', pauseWhenLeft: false as boolean | undefined };
    const seen: (boolean | undefined)[] = [];
    let fail = false;
    const menu = { id: 'tidal' as string | null };
    const ports = {
      validateAppId, validatePauseWhenLeft, DEMO: false, configPath: '/config.toml', toast: vi.fn(), console: { log: vi.fn(), error: vi.fn() }, loadConfig: vi.fn(async () => undefined),
      keepPlayingFor: (id: string) => ({ appId: id, on: tidal.pauseWhenLeft === false }), panelOpen: () => true, menuAppId: () => menu.id,
      apps: { get: () => tidal },
      writeAppPauseWhenLeft: (_path: string, _id: string, value: boolean) => { seen.push(tidal.pauseWhenLeft); if (fail) throw new Error('odd TOML'); expect(value).toBe(tidal.pauseWhenLeft); },
    };
    const { setKeepPlaying } = fromIndex<{ setKeepPlaying: (id: string, on: boolean) => Promise<unknown> }>(['setKeepPlaying'], ports);
    const pressed = setKeepPlaying('tidal', false);
    menu.id = 'youtube';
    expect(tidal.pauseWhenLeft).toBe(true); // applied at once: a leave right now already pauses it
    expect(await pressed).toEqual({ appId: 'tidal', on: false, ok: true });
    expect(seen).toEqual([true]);
    menu.id = 'tidal';
    fail = true;
    expect(await setKeepPlaying('tidal', true)).toEqual({ appId: 'tidal', on: false, ok: false });
    expect(tidal.pauseWhenLeft).toBe(true); // put back
    expect(ports.toast).toHaveBeenCalledWith('Couldn’t save that setting for TIDAL');
    await expect(setKeepPlaying('youtube', true)).rejects.toThrow();
    menu.id = 'other';
    await expect(setKeepPlaying('tidal', true)).rejects.toThrow('not the app under the menu');
  });
});
