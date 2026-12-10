import { describe, expect, it } from 'vitest';
import { keepsRunning, listedForClosing, runningAppRows, type ClosableApp } from '../src/main/close-apps';
import { launchIdentity, rowToken } from '../src/main/launch-identity';
import { Visits, closeStep, confirmingAfterRefresh, focusAfterRefresh, moveCloseFocus, rowNote, rowsStillRunning } from '../src/renderer/src/lib/close-apps';
import { parseConfig, SEED_CONFIG, type ResolvedApp } from '../src/main/config';
import type { RunningAppRow, TileState } from '../src/shared/types';

const tile = (id: string, type: TileState['type'], running = true, extra: Partial<TileState> = {}): TileState => ({ id, name: id, type, running, installed: true, ...extra });

describe('Menu → Close apps…: which apps are listed', () => {
  const apps: Record<string, ClosableApp> = {
    netflix: { id: 'netflix', name: 'Netflix', type: 'web' },
    tidal: { id: 'tidal', name: 'TIDAL', type: 'web' },
    nodie: { id: 'nodie', name: 'Nodie', type: 'desktop' },
    jellyfin: { id: 'jellyfin', name: 'Jellyfin', type: 'desktop', keepOnClose: true },
    'steam-220': { id: 'steam-220', name: 'A game', type: 'desktop' },
    'camera-door': { id: 'camera-door', name: 'Door', type: 'camera' },
    'all-cameras': { id: 'all-cameras', name: 'All cameras', type: 'camera' },
    docker: { id: 'docker', name: 'Docker', type: 'containers' },
    'lightning-piggy': { id: 'lightning-piggy', name: 'Lightning Piggy', type: 'piggy' },
    youtube: { id: 'youtube', name: 'YouTube', type: 'web' },
  };
  const tiles = [
    tile('netflix', 'web'), tile('youtube', 'web', false), tile('tidal', 'web'), tile('nodie', 'desktop'), tile('jellyfin', 'desktop'),
    tile('steam-220', 'desktop', true, { group: 'games' }), tile('camera-door', 'camera'), tile('all-cameras', 'camera'),
    tile('docker', 'containers'), tile('lightning-piggy', 'piggy'), tile('unknown', 'web'),
  ];
  const token = (a: ClosableApp): string => `t-${a.id}`;

  it('lists running apps in Home’s order, with whether each is playing; not cameras, Docker, Lightning Piggy, Nod.ie or keepOnClose apps', async () => {
    const rows = await runningAppRows(tiles, (id) => apps[id], async (a) => a.id === 'tidal', token);
    expect(rows.map((r) => r.id)).toEqual(['netflix', 'tidal', 'steam-220']);
    expect(rows.find((r) => r.id === 'tidal')).toEqual({ id: 'tidal', name: 'TIDAL', playing: true, token: 't-tidal' });
    expect(rows.find((r) => r.id === 'netflix')?.playing).toBe(false);
  });

  it('keepsRunning: Nod.ie and keepOnClose apps', () => {
    expect(keepsRunning({ id: 'nodie' })).toBe(true);
    expect(keepsRunning({ id: 'jellyfin', keepOnClose: true })).toBe(true);
    expect(keepsRunning({ id: 'netflix' })).toBe(false);
    expect(keepsRunning({ id: 'netflix', keepOnClose: false })).toBe(false);
  });

  it('Nod.ie under another id is not listed either', async () => {
    const alias = parseConfig('[[apps]]\nid = "assistant"\ncatalogue = "nodie"\n').apps[0]!;
    expect(keepsRunning(alias)).toBe(true);
    expect(keepsRunning({ id: 'helper', wmClass: 'nodie' })).toBe(true);
    expect(await runningAppRows([tile('assistant', 'desktop')], () => alias, async () => false, rowToken)).toEqual([]);
  });

  it('an app whose player can’t be asked: listed, not playing', async () => {
    const rows = await runningAppRows([tile('netflix', 'web')], (id) => apps[id], async () => { throw new Error('bus gone'); }, token);
    expect(rows).toEqual([{ id: 'netflix', name: 'Netflix', playing: false, token: 't-netflix' }]);
  });

  it('listedForClosing: running apps with a window of their own', () => {
    expect(listedForClosing({ running: true, type: 'web' })).toBe(true);
    expect(listedForClosing({ running: true, type: 'desktop' })).toBe(true);
    expect(listedForClosing({ running: false, type: 'web' })).toBe(false);
    for (const type of ['camera', 'containers', 'piggy'] as const) expect(listedForClosing({ running: true, type })).toBe(false);
  });

  it('from the seed config: Nod.ie is not listed, the other running apps are', async () => {
    const config = parseConfig(SEED_CONFIG);
    const rows = await runningAppRows<ResolvedApp>(config.apps.map((a) => tile(a.id, a.type)), (id) => config.apps.find((a) => a.id === id), async () => false, rowToken);
    expect(rows.some((r) => r.id === 'nodie')).toBe(false);
    expect(rows.length).toBeGreaterThan(0);
  });
});

describe('Close apps’ row token: the id and what it launches', () => {
  const film = parseConfig('[[apps]]\nid = "film"\nname = "Film"\ntype = "web"\nurl = "https://film.example/"\n').apps[0]!;
  it('is a 64-hex hash, the same for the same app', () => {
    expect(rowToken(film)).toMatch(/^[0-9a-f]{64}$/);
    expect(rowToken({ ...film })).toBe(rowToken(film));
    expect(launchIdentity(film)).toContain('https://film.example/');
  });
  it('changes when the id launches something else, not when only its name or pauseWhenLeft change', () => {
    expect(rowToken({ ...film, url: 'https://music.example/' })).not.toBe(rowToken(film));
    expect(rowToken({ ...film, type: 'desktop', command: ['film'] })).not.toBe(rowToken(film));
    expect(rowToken({ ...film, flatpak: 'org.example.Film' })).not.toBe(rowToken(film));
    expect(rowToken({ ...film, wmClass: 'other' })).not.toBe(rowToken(film));
    expect(rowToken({ ...film, catalogue: 'nodie' })).not.toBe(rowToken(film));
    expect(rowToken({ ...film, id: 'film2' })).not.toBe(rowToken(film));
    expect(rowToken({ ...film, name: 'Films', pauseWhenLeft: false } as typeof film)).toBe(rowToken(film));
  });
  it('changes with the browser and everything else that changes the program, its arguments or profile', () => {
    const browser = parseConfig('[[apps]]\nid = "web"\ncatalogue = "edge"\nbrowser = "edge"\n').apps[0]!;
    expect(rowToken({ ...browser, browser: 'brave' })).not.toBe(rowToken(browser));
    for (const change of [{ fullBrowser: false }, { userAgent: 'TV' }, { remoteNavigation: true }, { group: 'games' as const }, { okKey: 'Space' as const }, { menuHelper: false }, { handOff: true }, { entity: 'camera.door' }]) {
      expect(rowToken({ ...film, ...change }), JSON.stringify(change)).not.toBe(rowToken(film));
    }
    expect(rowToken({ ...film, art: '/a.png', hotkeys: { x: 'y' }, keepOnClose: true, brand: 'b' } as typeof film)).toBe(rowToken(film));
  });
});

describe('Menu → Close apps…: OK, the note and the focus', () => {
  const silent: RunningAppRow = { id: 'netflix', name: 'Netflix', playing: false, token: 'n1' };
  const playing: RunningAppRow = { id: 'tidal', name: 'TIDAL', playing: true, token: 't1' };
  const music: RunningAppRow = { id: 'music', name: 'Music', playing: false, token: 'm1' };

  it('every close asks first: OK on a row shows "Close X?" for that row’s snapshot; only the next OK on it closes, with that token', () => {
    expect(closeStep(silent, null)).toEqual({ ask: { id: 'netflix', token: 'n1' } });
    expect(closeStep(playing, null)).toEqual({ ask: { id: 'tidal', token: 't1' } });
    expect(closeStep(playing, { id: 'tidal', token: 't1' })).toEqual({ close: 't1' });
    expect(closeStep(playing, { id: 'netflix', token: 'n1' })).toEqual({ ask: { id: 'tidal', token: 't1' } }); // asked about another app: asks again
  });

  it('replay: the row being confirmed disappears on a refresh: "Close X?" is dropped, so OK on the row the focus lands on only asks', () => {
    const film: RunningAppRow = { id: 'film', name: 'Film', playing: false, token: 'f1' };
    const music: RunningAppRow = { id: 'music', name: 'Music', playing: false, token: 'm1' };
    const confirming = closeStep(film, null);
    expect(confirming).toEqual({ ask: { id: 'film', token: 'f1' } });
    const rows = [music]; // Film exited meanwhile
    const kept = confirmingAfterRefresh(rows, (confirming as { ask: { id: string; token: string } }).ask);
    expect(kept).toBeNull();
    const focus = focusAfterRefresh(rows, 'film', 0);
    expect(rows[focus]!.id).toBe('music');
    expect(closeStep(rows[focus]!, kept)).toEqual({ ask: { id: 'music', token: 'm1' } }); // never a close
  });

  it('"Close X?" stays on a refresh only while its row is the same snapshot', () => {
    expect(confirmingAfterRefresh([playing], { id: 'tidal', token: 't1' })).toEqual({ id: 'tidal', token: 't1' });
    expect(confirmingAfterRefresh([{ ...playing, token: 't2' }], { id: 'tidal', token: 't1' })).toBeNull(); // it changed
    expect(confirmingAfterRefresh([silent], { id: 'tidal', token: 't1' })).toBeNull(); // gone
    expect(confirmingAfterRefresh([playing], null)).toBeNull();
  });

  it('replay: Home’s dots say Film stopped after its close: its row goes, its "Close Film?" with it, and nothing else is armed', () => {
    const film: RunningAppRow = { id: 'film', name: 'Film', playing: false, token: 'f1' };
    const rows = [film, music];
    const confirming = { id: 'film', token: 'f1' };
    const kept = rowsStillRunning(rows, [{ id: 'film', running: false }, { id: 'music', running: true }]);
    expect(kept).toEqual([music]);
    expect(confirmingAfterRefresh(kept, confirming)).toBeNull();
    expect(closeStep(kept[focusAfterRefresh(kept, 'film', 0)]!, null)).toEqual({ ask: { id: 'music', token: 'm1' } });
    // Still running, or not on Home at all: kept.
    expect(rowsStillRunning(rows, [{ id: 'film', running: true }])).toEqual(rows);
    expect(rowsStillRunning(rows, [])).toEqual(rows);
  });

  it('drops answers from an earlier opening of the list', () => {
    const visits = new Visits();
    const first = visits.start();
    expect(visits.fresh(first)).toBe(true);
    visits.end(); // Back
    const second = visits.start(); // Close apps… again
    expect(visits.fresh(first)).toBe(false);
    expect(visits.fresh(second)).toBe(true);
    expect(visits.token).toBe(second);
    visits.end();
    expect(visits.fresh(second)).toBe(false);
  });

  it('says what each row is', () => {
    expect(rowNote(silent, null)).toBe('');
    expect(rowNote(playing, null)).toBe('Playing');
    expect(rowNote(playing, { id: 'tidal', token: 't' })).toBe('Close TIDAL? OK again');
  });

  it('Left/Right move along the list and stop at its ends', () => {
    expect(moveCloseFocus(0, 'ArrowLeft', 3)).toBe(0);
    expect(moveCloseFocus(0, 'ArrowRight', 3)).toBe(1);
    expect(moveCloseFocus(2, 'ArrowRight', 3)).toBe(2);
    expect(moveCloseFocus(4, 'ArrowUp', 3)).toBe(2);
    expect(moveCloseFocus(1, 'ArrowRight', 0)).toBe(0);
  });

  it('after a close, stays on the same app if it is still there, else the same place', () => {
    const rows = [silent, playing, music];
    expect(focusAfterRefresh(rows, 'music', 0)).toBe(2);
    expect(focusAfterRefresh([silent, music], 'tidal', 1)).toBe(1);
    expect(focusAfterRefresh([silent], 'tidal', 1)).toBe(0);
    expect(focusAfterRefresh([], null, 3)).toBe(0);
  });
});
