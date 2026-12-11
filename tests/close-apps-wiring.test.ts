import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { AppManager } from '../src/main/apps';
import { parseConfig, SEED_CONFIG, type ResolvedApp } from '../src/main/config';
import { keepsRunning, listedForClosing } from '../src/main/close-apps';
import { SettingsChangedError, validateAppId, validatePauseWhenLeft } from '../src/main/config-writer';
import { launchIdentity, listedRowToken, rowToken } from '../src/main/launch-identity';
import { FakeWindowManager } from '../src/main/windows';
import type { TileState } from '../src/shared/types';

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

type Result = { outcome: string; home: boolean; rows: unknown[] };

/**
 * Close apps over a real AppManager (main's close): TIDAL (window 11, process 111), YouTube
 * (22, 222), Netflix (33, 333), Nod.ie (44, 444). Home's running dots are `tiles`.
 */
function wired() {
  const apps = parseConfig(SEED_CONFIG).apps;
  const killed: number[] = [];
  const wm = new FakeWindowManager();
  const windows = { 'sofa-tidal': '11', 'sofa-youtube': '22', 'sofa-netflix': '33', nodie: '44' };
  for (const [cls, id] of Object.entries(windows)) wm.windows.set(cls, [id]);
  wm.pids.set('11', 111).set('22', 222).set('33', 333).set('44', 444);
  const mgr = new AppManager(apps, wm, {
    dataDir: '/d', browserFor: () => ({ id: 'edge', binary: '/usr/bin/microsoft-edge-stable' }),
    isExecutable: () => true, flatpakInstalled: async () => true, killPid: (pid) => { killed.push(pid); }, ownProcess: () => true,
    runCommand: async () => undefined,
  });
  const tiles: TileState[] = ['tidal', 'netflix', 'nodie', 'youtube'].map((id) => ({ id, name: id, type: 'web', running: true, installed: true }));
  const menu = { id: 'netflix' as string | null, front: false };
  const ports = {
    validateAppId, listedForClosing, keepsRunning, rowToken, config: { ui: { browser: 'edge' as string } }, toast: vi.fn(), console: { log: vi.fn() }, goHome: vi.fn(async () => undefined),
    runningApps: vi.fn(async () => ({ stamp: 7, rows: [{ refreshed: true }] })), pipStartGeneration: 0, performance: { now: () => Date.now() }, pushApps: vi.fn(async () => tiles),
    pip: { closing: vi.fn(async () => undefined) }, lastStates: tiles,
    apps: mgr, panelOpen: () => true, menuAppId: () => menu.id, launcherInFront: () => menu.front,
  };
  const close = vi.spyOn(mgr, 'closeListed');
  const { closeRunningApp, listRow } = fromIndex<{ closeRunningApp: (id: unknown, token: unknown) => Promise<Result>; listRow: (app: ResolvedApp, windows: unknown[] | null, read: number) => string }>(['listedRows', 'listRow', 'closesUnderWay', 'CLOSE_SHARED_MS', 'closeRunningApp', 'closeRunningAppNow'], { ...ports, listedRowToken });
  /** The row's token as Close apps lists it now (its windows read with it). */
  const token = async (id: string) => listRow(mgr.get(id)!, await mgr.windowPairs(id), 1);
  return { closeRunningApp, mgr, wm, killed, close, ports, menu, apps, tiles, token, listRow };
}

describe('Close apps…: a confirmed row closes as the panel’s Close app does', () => {
  it('the row’s token: screen-in-screen lets go of it, then AppManager.close (main’s); Home only for the app under the menu', async () => {
    const { closeRunningApp, killed, close, ports, token } = wired();
    expect(await closeRunningApp('tidal', await token('tidal'))).toEqual({ outcome: 'closed', home: false, stamp: 7, rows: [{ refreshed: true }] });
    expect(ports.pip.closing).toHaveBeenCalledWith('tidal');
    expect(close).toHaveBeenCalledWith('tidal', [{ window: '11', pid: 111 }], expect.any(Function)); // the windows its row listed
    expect(killed).toEqual([111]);
    expect(ports.toast).toHaveBeenCalledWith('Closed TIDAL');
    expect(ports.goHome).not.toHaveBeenCalled();
    expect(await closeRunningApp('netflix', await token('netflix'))).toEqual({ outcome: 'closed', home: true, stamp: 0, rows: [] });
    expect(ports.goHome).toHaveBeenCalledTimes(1);
    expect(killed).toEqual([111, 333]);
  });

  it('no token, or not the row’s: nothing closed, “changed”, the list read again', async () => {
    const { closeRunningApp, close, ports } = wired();
    for (const bad of [undefined, null, '', 'a'.repeat(64), 42]) {
      expect(await closeRunningApp('youtube', bad)).toEqual({ outcome: 'changed', home: false, stamp: 7, rows: [{ refreshed: true }] });
    }
    expect(close).not.toHaveBeenCalled();
    expect(ports.toast).toHaveBeenCalledWith('That app changed. Check the list again.');
  });

  it('replay: the list showed Movie, its id is given to Concert before the second OK: nothing closed, the list read again', async () => {
    const { closeRunningApp, close, killed, mgr, apps, tiles, token } = wired();
    const netflix = apps.find((a) => a.id === 'netflix')!;
    mgr.setApps([...apps, { ...netflix, id: 'movie', name: 'Movie', url: 'https://movie.example/' }]);
    tiles.push({ id: 'movie', name: 'Movie', type: 'web', running: true, installed: true });
    const row = await token('movie');
    mgr.setApps([...apps, { ...netflix, id: 'movie', name: 'Concert', url: 'https://concert.example/' }]);
    expect((await closeRunningApp('movie', row)).outcome).toBe('changed');
    expect(close).not.toHaveBeenCalled();
    expect(killed).toEqual([]);
  });

  it('replay: the id is given to another app while the running state is read: nothing closed', async () => {
    const { closeRunningApp, close, mgr, apps, ports, token } = wired();
    const row = await token('youtube');
    const youtube = apps.find((a) => a.id === 'youtube')!;
    ports.pushApps.mockImplementationOnce(async () => {
      mgr.setApps(apps.map((a) => (a.id === 'youtube' ? { ...youtube, url: 'https://other.example/' } : a)));
      return ports.lastStates;
    });
    expect((await closeRunningApp('youtube', row)).outcome).toBe('changed');
    expect(close).not.toHaveBeenCalled();
  });

  it('already closed, or gone from the config: “X has already closed” with the list as it is now, never an error', async () => {
    const { closeRunningApp, close, ports, tiles, token, mgr, apps, wm } = wired();
    const row = await token('tidal');
    tiles[0] = { ...tiles[0]!, running: false };
    wm.windows.delete('sofa-tidal');
    expect(await closeRunningApp('tidal', row)).toEqual({ outcome: 'not-running', home: false, stamp: 7, rows: [{ refreshed: true }] });
    expect(ports.toast).toHaveBeenCalledWith('TIDAL has already closed');
    const yt = await token('youtube');
    mgr.setApps(apps.filter((a) => a.id !== 'youtube'));
    expect(await closeRunningApp('youtube', yt)).toEqual({ outcome: 'not-running', home: false, stamp: 7, rows: [{ refreshed: true }] });
    expect(ports.toast).toHaveBeenCalledWith('youtube has already closed'); // its name as Home last showed it
    expect(close).not.toHaveBeenCalled();
    await expect(closeRunningApp('../x', row)).rejects.toThrow(); // not an id at all: as every other id check
  });

  it('Nod.ie, or an app set to keepOnClose since it was listed: never closed', async () => {
    const { closeRunningApp, close, mgr, apps, token } = wired();
    expect((await closeRunningApp('nodie', await token('nodie'))).outcome).toBe('changed');
    const row = await token('youtube');
    mgr.setApps(apps.map((a) => (a.id === 'youtube' ? { ...a, keepOnClose: true } : a)));
    expect((await closeRunningApp('youtube', row)).outcome).toBe('changed');
    expect(close).not.toHaveBeenCalled();
  });

  it('replay: keepOnClose set, or the id given to another app, while screen-in-screen lets go of it: nothing signalled', async () => {
    const { closeRunningApp, close, killed, mgr, apps, ports, token } = wired();
    ports.pip.closing.mockImplementationOnce(async () => { mgr.setApps(apps.map((a) => (a.id === 'tidal' ? { ...a, keepOnClose: true } : a))); });
    expect((await closeRunningApp('tidal', await token('tidal'))).outcome).toBe('changed');
    mgr.setApps(apps);
    const row = await token('youtube');
    ports.pip.closing.mockImplementationOnce(async () => { mgr.setApps(apps.map((a) => (a.id === 'youtube' ? { ...a, url: 'https://other.example/' } : a))); });
    expect((await closeRunningApp('youtube', row)).outcome).toBe('changed');
    mgr.setApps(apps);
    const nodieAlias = await token('netflix');
    ports.pip.closing.mockImplementationOnce(async () => { mgr.setApps(apps.map((a) => (a.id === 'netflix' ? { ...a, catalogue: 'nodie' } : a))); });
    expect((await closeRunningApp('netflix', nodieAlias)).outcome).toBe('changed');
    expect(ports.pip.closing).toHaveBeenCalledTimes(3); // screen-in-screen let go of it: fine
    expect(close).not.toHaveBeenCalled();
    expect(killed).toEqual([]);
  });

  it('replay: the entry removed while screen-in-screen lets go of it: “already closed”, nothing signalled', async () => {
    const { closeRunningApp, close, killed, mgr, apps, ports, token } = wired();
    ports.pip.closing.mockImplementationOnce(async () => { mgr.setApps(apps.filter((a) => a.id !== 'tidal')); });
    expect(await closeRunningApp('tidal', await token('tidal'))).toEqual({ outcome: 'not-running', home: false, stamp: 7, rows: [{ refreshed: true }] });
    expect(ports.toast).toHaveBeenCalledWith('TIDAL has already closed');
    expect(close).not.toHaveBeenCalled();
    expect(killed).toEqual([]);
  });

  it('replay: [ui].browser changed after the list was read: a web app with no browser of its own is another app now', async () => {
    const { closeRunningApp, close, ports, token } = wired();
    const row = await token('youtube');
    ports.config.ui.browser = 'brave';
    expect((await closeRunningApp('youtube', row)).outcome).toBe('changed');
    expect(close).not.toHaveBeenCalled();
  });

  it('replay: another app opened during the close: it doesn’t send you Home after all', async () => {
    const { closeRunningApp, ports, mgr, token } = wired();
    ports.pip.closing.mockImplementationOnce(async () => { (mgr as unknown as { switchCount: number }).switchCount++; }); // you opened Music meanwhile
    expect((await closeRunningApp('netflix', await token('netflix'))).home).toBe(false);
    expect(ports.goHome).not.toHaveBeenCalled();
  });

  it('asked again while that app is still closing (the page stopped waiting): the same close, not a second', async () => {
    const { closeRunningApp, close, ports, token, killed } = wired();
    let letGo!: () => void;
    ports.pip.closing.mockImplementationOnce(() => new Promise<undefined>((resolve) => { letGo = () => resolve(undefined); }));
    const first = closeRunningApp('tidal', await token('tidal'));
    await vi.waitFor(() => expect(ports.pip.closing).toHaveBeenCalledOnce());
    const retry = closeRunningApp('tidal', await token('tidal'));
    expect(retry).toBe(first);
    letGo();
    expect(await retry).toEqual(await first);
    expect(close).toHaveBeenCalledOnce();
    expect(ports.toast).toHaveBeenCalledOnce();
    expect(killed).toEqual([111]);
    // Answered: a later close of it is a new one (it has already closed by then).
    await closeRunningApp('tidal', await token('tidal'));
    expect(ports.pip.closing).toHaveBeenCalledTimes(2);
    // Another app's close is never held up by it.
    expect((await closeRunningApp('youtube', await token('youtube'))).outcome).toBe('closed');
  });

  it('a close stuck for 30 s no longer holds that row: a retry takes over, and the stuck one, waking, signals nothing', async () => {
    const { closeRunningApp, ports, token, close, killed } = wired();
    let wake!: () => void;
    ports.pip.closing.mockImplementationOnce(() => new Promise<undefined>((resolve) => { wake = () => resolve(undefined); }));
    const stuck = closeRunningApp('tidal', await token('tidal'));
    await vi.waitFor(() => expect(ports.pip.closing).toHaveBeenCalledOnce());
    expect(closeRunningApp('tidal', await token('tidal'))).toBe(stuck); // shared while it may still answer
    vi.advanceTimersByTime(30_000);
    const retry = closeRunningApp('tidal', await token('tidal'));
    expect(retry).not.toBe(stuck);
    expect((await retry).outcome).toBe('closed');
    expect(ports.toast).toHaveBeenCalledTimes(1);
    wake(); // the stuck one lets go at last
    expect((await stuck).outcome).toBe('not-running');
    expect(close).toHaveBeenCalledOnce();
    expect(killed).toEqual([111]);
    expect(ports.toast).toHaveBeenCalledTimes(1);
    expect(ports.goHome).not.toHaveBeenCalled();
  });

  it('the instance the confirmed row listed, nothing else: a window it didn’t list (opened again) is “changed”, nothing signalled', async () => {
    const { closeRunningApp, ports, token, killed, wm } = wired();
    const listed = await token('tidal'); // TIDAL's window 11, process 111
    wm.windows.set('sofa-tidal', ['11', '12']);
    wm.pids.set('12', 112);
    expect((await closeRunningApp('tidal', listed)).outcome).toBe('changed');
    expect(killed).toEqual([]);
    expect(ports.toast).toHaveBeenCalledWith('That app changed. Check the list again.');
  });

  it('a listed window that now reports another process: “Couldn’t close TIDAL”, never “isn’t running”, nothing signalled', async () => {
    const { closeRunningApp, ports, token, killed, wm } = wired();
    const listed = await token('tidal');
    wm.pids.set('11', 112);
    expect((await closeRunningApp('tidal', listed)).outcome).toBe('failed');
    expect(killed).toEqual([]);
    expect(ports.toast).toHaveBeenCalledWith('Couldn’t close TIDAL');
  });

  it('the app being opened again when OK lands: “TIDAL is still opening”, nothing signalled', async () => {
    const { closeRunningApp, ports, token, close, killed } = wired();
    const listed = await token('tidal');
    close.mockResolvedValueOnce('opening');
    expect((await closeRunningApp('tidal', listed)).outcome).toBe('changed');
    expect(killed).toEqual([]);
    expect(ports.toast).toHaveBeenCalledWith('TIDAL is still opening');
  });

  it('a token no list gave (or another app’s): “changed”, nothing signalled', async () => {
    const { closeRunningApp, token, killed } = wired();
    expect((await closeRunningApp('tidal', 'f'.repeat(64))).outcome).toBe('changed');
    expect((await closeRunningApp('tidal', await token('youtube'))).outcome).toBe('changed');
    expect(killed).toEqual([]);
  });

  it('a stuck close that wakes after the retry closed the app and it was opened again: the new one is not closed', async () => {
    const { closeRunningApp, ports, token, close, killed, wm } = wired();
    let wake!: () => void;
    ports.pip.closing.mockImplementationOnce(() => new Promise<undefined>((resolve) => { wake = () => resolve(undefined); }));
    const stuck = closeRunningApp('tidal', await token('tidal'));
    await vi.waitFor(() => expect(ports.pip.closing).toHaveBeenCalledOnce());
    vi.advanceTimersByTime(30_000);
    await closeRunningApp('tidal', await token('tidal'));
    expect(killed).toEqual([111]);
    // TIDAL opened again: a new window and process, the same row token.
    wm.windows.set('sofa-tidal', ['12']);
    wm.pids.set('12', 112);
    wake();
    await stuck;
    expect(close).toHaveBeenCalledOnce();
    expect(killed).toEqual([111]);
  });

  /** The window lookup inside AppManager.close (the second, after processesOf's), held until `found`. */
  /** The window lookup inside AppManager.closeListed (the second, after the list's), held until `found`. */
  function holdCloseLookup(wm: FakeWindowManager) {
    let found!: (ids: string[]) => void;
    let calls = 0;
    const real = wm.describeClass.bind(wm);
    const lookup = vi.spyOn(wm, 'describeClass').mockImplementation((cls: string) => ++calls === 2
      ? new Promise((resolve) => { found = (ids) => resolve(ids.map((id) => ({ id, mapped: true, managed: true, states: [] }))); })
      : real(cls));
    return { lookup: () => calls, found: (ids: string[]) => found(ids), restore: () => lookup.mockRestore() };
  }

  it('a close held up while it signals (a window lookup inside AppManager.close) stays shared past 30 s: one signal, never a second', async () => {
    const { closeRunningApp, ports, token, close, killed, wm } = wired();
    const held = holdCloseLookup(wm);
    const first = closeRunningApp('tidal', await token('tidal'));
    await vi.waitFor(() => expect(held.lookup()).toBe(2));
    vi.advanceTimersByTime(60_000);
    const retry = closeRunningApp('tidal', await token('tidal'));
    expect(retry).toBe(first); // joined: it has begun signalling
    held.found(['11']); // TIDAL still there, lingering
    expect((await retry).outcome).toBe('closed');
    expect(close).toHaveBeenCalledOnce();
    expect(killed).toEqual([111]);
    expect(ports.toast).toHaveBeenCalledOnce();
  });

  it('…and if TIDAL exited and was opened again meanwhile, the lookup finding the new window: the new one is never signalled', async () => {
    const { closeRunningApp, token, killed, wm } = wired();
    const held = holdCloseLookup(wm);
    const first = closeRunningApp('tidal', await token('tidal'));
    await vi.waitFor(() => expect(held.lookup()).toBe(2));
    wm.windows.set('sofa-tidal', ['12']); // the replacement window, process 112
    wm.pids.set('12', 112);
    held.found(['12']);
    await first;
    expect(killed).toEqual([]);
  });

  it('“already closed” toasted, then its list read stalls past 30 s: a retry joins it, and the toast is not repeated', async () => {
    const { closeRunningApp, ports, token, tiles, wm } = wired();
    tiles[0] = { ...tiles[0]!, running: false }; // TIDAL has exited
    wm.windows.delete('sofa-tidal');
    let read!: () => void;
    ports.runningApps.mockImplementationOnce(() => new Promise((resolve) => { read = () => resolve({ stamp: 8, rows: [] }); }));
    const first = closeRunningApp('tidal', await token('tidal'));
    await vi.waitFor(() => expect(ports.toast).toHaveBeenCalledWith('TIDAL has already closed'));
    vi.advanceTimersByTime(30_000);
    expect(closeRunningApp('tidal', await token('tidal'))).toBe(first);
    read();
    expect((await first).outcome).toBe('not-running');
    expect(ports.toast).toHaveBeenCalledOnce();
  });

  it('a stuck first read that wakes after the retry closed the app: no “already closed” toast after “Closed TIDAL”', async () => {
    const { closeRunningApp, ports, token, tiles } = wired();
    let read!: () => void;
    ports.pushApps.mockImplementationOnce(() => new Promise<TileState[]>((resolve) => { read = () => resolve(tiles); }));
    const stuck = closeRunningApp('tidal', await token('tidal'));
    await vi.waitFor(() => expect(ports.pushApps).toHaveBeenCalledOnce());
    vi.advanceTimersByTime(30_000);
    expect((await closeRunningApp('tidal', await token('tidal'))).outcome).toBe('closed');
    tiles[0] = { ...tiles[0]!, running: false }; // TIDAL gone
    read();
    expect((await stuck).outcome).toBe('not-running');
    expect(ports.toast.mock.calls).toEqual([['Closed TIDAL']]);
  });

  it('an app that exited while screen-in-screen let go of it: “already closed”, nothing signalled', async () => {
    const { closeRunningApp, ports, token, close, tiles, wm } = wired();
    ports.pip.closing.mockImplementationOnce(async () => { tiles[0] = { ...tiles[0]!, running: false }; wm.windows.delete('sofa-tidal'); return undefined; });
    expect((await closeRunningApp('tidal', await token('tidal'))).outcome).toBe('not-running');
    expect(close).not.toHaveBeenCalled();
  });

  it('listed as not running because its window search failed (not read as gone): “Couldn’t close TIDAL”, never “already closed”', async () => {
    const { closeRunningApp, ports, token, close, tiles, wm, killed } = wired();
    const row = await token('tidal');
    tiles[0] = { ...tiles[0]!, running: false }; // Home's read: the search failed, taken as no window
    vi.spyOn(wm, 'findByClass').mockRejectedValue(new Error('xdotool gave no answer'));
    expect((await closeRunningApp('tidal', row)).outcome).toBe('failed');
    expect(ports.toast).toHaveBeenCalledWith('Couldn’t close TIDAL');
    expect(close).not.toHaveBeenCalled();
    expect(killed).toEqual([]);
  });

  it('a row whose windows couldn’t be read when listed: its close refuses (“Couldn’t close TIDAL”), nothing signalled', async () => {
    const { closeRunningApp, ports, close, mgr, killed, listRow } = wired();
    const row = listRow(mgr.get('tidal')!, null, 1);
    expect((await closeRunningApp('tidal', row)).outcome).toBe('failed');
    expect(close).toHaveBeenCalledWith('tidal', null, expect.any(Function));
    expect(killed).toEqual([]);
    expect(ports.toast).toHaveBeenCalledWith('Couldn’t close TIDAL');
  });

  it('the same id with another token while one close is on its way (the id given to another app): checked afresh, never that close’s answer', async () => {
    const { closeRunningApp, close, ports, mgr, apps, token } = wired();
    const youtube = apps.find((a) => a.id === 'youtube')!;
    const filmRow = await token('youtube');
    let letGo!: () => void;
    ports.pip.closing.mockImplementationOnce(() => new Promise<undefined>((resolve) => { letGo = () => resolve(undefined); }));
    const film = closeRunningApp('youtube', filmRow);
    await vi.waitFor(() => expect(ports.pip.closing).toHaveBeenCalledOnce());
    // The id now launches Radio: the page lists it with Radio's token and asks.
    mgr.setApps(apps.map((a) => (a.id === 'youtube' ? { ...youtube, name: 'Radio', url: 'https://radio.example/' } : a)));
    const radioRow = await token('youtube');
    expect(radioRow).not.toBe(filmRow);
    const radio = closeRunningApp('youtube', radioRow);
    expect(radio).not.toBe(film);
    expect((await radio).outcome).toBe('closed'); // Radio's own close, its own checks
    expect(ports.pip.closing).toHaveBeenCalledTimes(2);
    letGo();
    expect((await film).outcome).toBe('changed'); // Film's row no longer matches what the id launches
    expect(close).toHaveBeenCalledOnce();
  });
});

describe('Close apps’ list answers are stamped when main reads the running state', () => {
  it('reads one at a time: a later read looks at the state only after the earlier one has finished', async () => {
    const states: ((tiles: TileState[]) => void)[] = [];
    const players: (() => void)[] = [];
    const film = parseConfig('[[apps]]\nid = "film"\nname = "Film"\ntype = "web"\nurl = "https://film.example/"\n').apps[0]!;
    const { runningApps } = fromIndex<{ runningApps: () => Promise<{ stamp: number; rows: { id: string }[] }> }>(['closeListReads', 'closeListQueue', 'listedRows', 'listRow', 'runningApps', 'readRunningApps'], { listedRowToken,
      pushApps: () => new Promise<TileState[]>((resolve) => states.push(resolve)),
      runningAppRows: async (tiles: TileState[], get: (id: string) => ResolvedApp | undefined, playing: (a: ResolvedApp) => Promise<boolean>) => {
        await new Promise<void>((resolve) => players.push(resolve)); // its players are asked after
        return tiles.map((t) => ({ id: t.id, playing: void playing, app: get(t.id) }));
      },
      apps: { get: () => film }, DEMO: true, wm: {}, mediaRoutes: {}, rowToken: () => 't', config: { ui: { browser: 'edge' } },
    });
    const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
    // The follow-up read sees Radio still running, then waits on its players.
    const followUp = runningApps();
    const closeReply = runningApps();
    await tick();
    expect(states).toHaveLength(1); // the close reply's read hasn't looked yet
    states[0]!([{ id: 'radio', name: 'Radio', type: 'web', running: true, installed: true }]);
    await tick();
    expect(states).toHaveLength(1); // still waiting on the follow-up's players
    players[0]!();
    const a = await followUp;
    await tick();
    expect(states).toHaveLength(2); // only now does the close reply look: Radio has gone
    states[1]!([]);
    await tick();
    players[1]!();
    const b = await closeReply;
    expect(a).toMatchObject({ stamp: 1, rows: [{ id: 'radio' }] });
    expect(b).toMatchObject({ stamp: 2, rows: [] }); // the later look wins in the panel
  });
  it('a window lookup that never answers costs one row its "Playing" hint, not the list or the reads behind it', async () => {
    vi.useFakeTimers();
    try {
      const film = parseConfig('[[apps]]\nid = "film"\nname = "Film"\ntype = "web"\nurl = "https://film.example/"\n').apps[0]!;
      const { runningApps } = fromIndex<{ runningApps: () => Promise<{ stamp: number; rows: { id: string; playing: boolean }[] }> }>(['PLAYING_HINT_MS', 'withinHint', 'closeListReads', 'closeListQueue', 'listedRows', 'listRow', 'runningApps', 'readRunningApps'], { listedRowToken,
        pushApps: async () => [{ id: 'film', name: 'Film', type: 'web', running: true, installed: true }],
        runningAppRows: async (tiles: TileState[], _get: unknown, playing: (a: ResolvedApp) => Promise<boolean>) => Promise.all(tiles.map(async (t) => ({ id: t.id, playing: await playing(film) }))),
        apps: { get: () => film, windowPairs: async () => [] }, DEMO: false, rowToken: () => 't', config: { ui: { browser: 'edge' } },
        wm: { findByClass: () => new Promise<string[]>(() => {}) }, // hangs for ever
        mediaRoutes: { players: {} },
      });
      const first = runningApps();
      const second = runningApps();
      await vi.advanceTimersByTimeAsync(1000);
      expect(await first).toEqual({ stamp: 1, rows: [{ id: 'film', playing: false }] });
      await vi.advanceTimersByTimeAsync(1000);
      expect(await second).toEqual({ stamp: 2, rows: [{ id: 'film', playing: false }] });
    } finally { vi.useRealTimers(); }
  });
  it('a read that fails doesn\'t stop the next', async () => {
    let n = 0;
    const { runningApps } = fromIndex<{ runningApps: () => Promise<{ stamp: number; rows: unknown[] }> }>(['closeListReads', 'closeListQueue', 'listedRows', 'listRow', 'runningApps', 'readRunningApps'], { listedRowToken,
      pushApps: async () => { if (n++ === 0) throw new Error('no windows'); return []; },
      runningAppRows: async () => [], apps: { get: () => undefined }, DEMO: true, wm: {}, mediaRoutes: {}, rowToken: () => 't', config: { ui: { browser: 'edge' } },
    });
    const first = runningApps();
    const second = runningApps();
    await expect(first).rejects.toThrow('no windows');
    expect(await second).toEqual({ stamp: 1, rows: [] });
  });
});

describe('the panel hidden, however it went: Close apps is told; a blur alone is not a hide', () => {
  it('the panel window’s own hide sends panel:hidden; its blur doesn’t; other overlays never do', async () => {
    const { EventEmitter } = await import('node:events');
    const made: { kind: string; sent: string[]; w: InstanceType<typeof EventEmitter> & { hide: () => void } }[] = [];
    class FakeWindow extends EventEmitter {
      sent: string[] = [];
      webContents = { send: (channel: string) => this.sent.push(channel) };
      setAlwaysOnTop() {} setIgnoreMouseEvents() {}
      isDestroyed() { return false; }
      getNativeWindowHandle() { return Buffer.alloc(4); }
      hide() { this.emit('hide'); }
    }
    const { createOverlay } = fromIndex<{ createOverlay: (kind: string) => FakeWindow }>(['createOverlay'], {
      BrowserWindow: FakeWindow, homeScreen: () => ({ x: 0, y: 0, width: 10, height: 10 }), muteBadgeBounds: () => ({}), micDotBounds: () => ({}),
      webPreferences: () => ({}), lockDown: () => undefined, keyboardTarget: null, keyboardMicAllowed: false, quitting: false,
      wm: { setClass: async () => undefined }, xWindowId: () => '1', DEMO: true, SELF_CHECK: false, crashRecovery: {}, load: () => undefined,
    });
    for (const kind of ['panel', 'toast']) {
      const w = createOverlay(kind);
      made.push({ kind, sent: w.sent, w });
    }
    const [panel, toast] = made;
    panel!.w.emit('blur'); // ignored by main (just shown, a handoff): not a hide
    expect(panel!.sent).toEqual([]);
    panel!.w.hide(); // hidePanel, or the close handler's own w.hide()
    expect(panel!.sent).toEqual(['panel:hidden']);
    toast!.w.hide();
    expect(toast!.sent).toEqual([]);
  });
});

describe('Menu → Keep playing when I leave: setKeepPlaying', () => {
  function keepPlaying(app: { id: string; name: string; pauseWhenLeft?: boolean } & Partial<ResolvedApp>, options: { identity?: string } = {}) {
    const seen: (boolean | undefined)[] = [];
    const state = { fail: false, menu: app.id as string | null, onDisk: '' };
    const ports = {
      validateAppId, validatePauseWhenLeft, launchIdentity, config: { ui: { browser: 'edge' } }, DEMO: false, configPath: '/config.toml', toast: vi.fn(), console: { log: vi.fn(), error: vi.fn() }, loadConfig: vi.fn(async () => undefined),
      keepPlayingFor: (id: string) => ({ appId: id, on: app.pauseWhenLeft === false }), panelOpen: () => true, menuAppId: () => state.menu,
      panelAppIdentity: options.identity ?? launchIdentity(app as ResolvedApp, 'edge'),
      apps: { get: () => app },
      SettingsChangedError,
      writeAppPauseWhenLeft: vi.fn((_path: string, id: string, value: boolean, identity?: string) => {
        seen.push(app.pauseWhenLeft);
        if (state.fail) throw new Error('odd TOML');
        if (state.onDisk && state.onDisk !== identity) throw new SettingsChangedError(id);
        expect(value).toBe(app.pauseWhenLeft);
      }),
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
    const { setKeepPlaying, ports } = keepPlaying(radio, { identity: launchIdentity(film as ResolvedApp, 'edge') });
    expect(await setKeepPlaying('tidal', false)).toEqual({ appId: 'tidal', on: true, ok: false });
    expect(ports.toast).toHaveBeenCalledWith('Settings changed: open the Menu again');
    expect(ports.writeAppPauseWhenLeft).not.toHaveBeenCalled();
    expect(radio.pauseWhenLeft).toBe(false);
  });

  it('replay: Film’s id given to Radio in the file, not yet reloaded (175 ms after the save): refused, Sofa’s Film put back', async () => {
    const film = { ...TIDAL, name: 'Film', url: 'https://film.example.org/' };
    const { setKeepPlaying, ports, state } = keepPlaying(film);
    state.onDisk = launchIdentity({ ...film, url: 'https://radio.example.org/' } as ResolvedApp, 'edge');
    expect(await setKeepPlaying('tidal', false)).toEqual({ appId: 'tidal', on: true, ok: false });
    expect(ports.writeAppPauseWhenLeft).toHaveBeenCalledWith('/config.toml', 'tidal', true, launchIdentity(film as ResolvedApp, 'edge'));
    expect(ports.toast).toHaveBeenCalledWith('Settings changed: open the Menu again');
    expect(film.pauseWhenLeft).toBe(false);
    expect(ports.loadConfig).not.toHaveBeenCalled();
  });
});
