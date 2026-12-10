import { describe, expect, it } from 'vitest';
import { keepsRunning, listedForClosing, runningAppRows, type ClosableApp } from '../src/main/close-apps';
import { closeStep, focusAfterRefresh, moveCloseFocus, rowNote } from '../src/renderer/src/lib/close-apps';
import { parseConfig, SEED_CONFIG } from '../src/main/config';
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

  it('lists running apps in Home’s order, with whether each is playing; not cameras, Docker or Lightning Piggy', async () => {
    const rows = await runningAppRows(tiles, (id) => apps[id], async (a) => a.id === 'tidal');
    expect(rows.map((r) => r.id)).toEqual(['netflix', 'tidal', 'nodie', 'jellyfin', 'steam-220']);
    expect(rows.find((r) => r.id === 'tidal')?.playing).toBe(true);
    expect(rows.find((r) => r.id === 'netflix')?.playing).toBe(false);
  });

  it('Nod.ie and keepOnClose apps are listed, but keep running', async () => {
    const rows = await runningAppRows(tiles, (id) => apps[id], async () => false);
    expect(rows.filter((r) => !r.closable).map((r) => r.id)).toEqual(['nodie', 'jellyfin']);
    expect(keepsRunning({ id: 'nodie' })).toBe(true);
    expect(keepsRunning({ id: 'jellyfin', keepOnClose: true })).toBe(true);
    expect(keepsRunning({ id: 'netflix' })).toBe(false);
    expect(keepsRunning({ id: 'netflix', keepOnClose: false })).toBe(false);
  });

  it('a player that can’t be asked counts as not playing', async () => {
    const rows = await runningAppRows([tile('netflix', 'web')], (id) => apps[id], async () => { throw new Error('bus gone'); });
    expect(rows).toEqual([{ id: 'netflix', name: 'Netflix', playing: false, closable: true }]);
  });

  it('listedForClosing: running apps with a window of their own', () => {
    expect(listedForClosing({ running: true, type: 'web' })).toBe(true);
    expect(listedForClosing({ running: true, type: 'desktop' })).toBe(true);
    expect(listedForClosing({ running: false, type: 'web' })).toBe(false);
    for (const type of ['camera', 'containers', 'piggy'] as const) expect(listedForClosing({ running: true, type })).toBe(false);
  });

  it('from the seed config: Nod.ie keeps running, the others may be closed', async () => {
    const config = parseConfig(SEED_CONFIG);
    const rows = await runningAppRows(config.apps.map((a) => tile(a.id, a.type)), (id) => config.apps.find((a) => a.id === id), async () => false);
    expect(rows.find((r) => r.id === 'nodie')?.closable).toBe(false);
    expect(rows.filter((r) => r.id !== 'nodie').every((r) => r.closable)).toBe(true);
  });
});

describe('Menu → Close apps…: OK, the note and the focus', () => {
  const silent: RunningAppRow = { id: 'netflix', name: 'Netflix', playing: false, closable: true };
  const playing: RunningAppRow = { id: 'tidal', name: 'TIDAL', playing: true, closable: true };
  const nodie: RunningAppRow = { id: 'nodie', name: 'Nodie', playing: true, closable: false };

  it('a silent app closes on one OK; a playing one asks first, and closes on the second', () => {
    expect(closeStep(silent, null)).toBe('close');
    expect(closeStep(playing, null)).toBe('confirm');
    expect(closeStep(playing, 'tidal')).toBe('close');
    expect(closeStep(playing, 'netflix')).toBe('confirm'); // asking about another app doesn't count
  });

  it('never closes Nod.ie or a keepOnClose app, even asked twice', () => {
    expect(closeStep(nodie, null)).toBe('keeps-running');
    expect(closeStep(nodie, 'nodie')).toBe('keeps-running');
  });

  it('says what each row is', () => {
    expect(rowNote(silent, null)).toBe('');
    expect(rowNote(playing, null)).toBe('Playing');
    expect(rowNote(playing, 'tidal')).toBe('Close TIDAL? OK again');
    expect(rowNote(nodie, null)).toBe('Keeps running');
  });

  it('Left/Right move along the list and stop at its ends', () => {
    expect(moveCloseFocus(0, 'ArrowLeft', 3)).toBe(0);
    expect(moveCloseFocus(0, 'ArrowRight', 3)).toBe(1);
    expect(moveCloseFocus(2, 'ArrowRight', 3)).toBe(2);
    expect(moveCloseFocus(4, 'ArrowUp', 3)).toBe(2);
    expect(moveCloseFocus(1, 'ArrowRight', 0)).toBe(0);
  });

  it('after a close, stays on the same app if it is still there, else the same place', () => {
    const rows = [silent, playing, nodie];
    expect(focusAfterRefresh(rows, 'nodie', 0)).toBe(2);
    expect(focusAfterRefresh([silent, nodie], 'tidal', 1)).toBe(1);
    expect(focusAfterRefresh([silent], 'tidal', 1)).toBe(0);
    expect(focusAfterRefresh([], null, 3)).toBe(0);
  });
});
