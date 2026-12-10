import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseConfig } from '../src/main/config';
import { RUNNING_LAPSE_MS, createControlDispatcher, hasSearchPage, waitUntilGone, type ControlActions, type ControlApp } from '../src/main/control-dispatch';
import {
  ControlServer, controlSocketPath, failure, handleLine, MAX_REQUEST_BYTES, parseRequest, prepareSocketPath, RateLimiter,
  type ControlDispatch, type ControlList, type ControlReply, type ControlRequest,
} from '../src/main/control-server';
import { withLogTime } from '../src/main/log-time';
import type { DictationResult } from '../src/main/app-dictation';
import type { MediaCommandResult } from '../src/main/media-command';
import { BACKGROUNDS, BACKGROUND_IDS } from '../src/shared/backgrounds';
import { PipManager, insetBounds, type PipWindows, type WindowSnapshot } from '../src/main/pip';
import { lockedOrAway, sessionStateCommand } from '../src/main/power';

const line = (body: unknown) => JSON.stringify(body);

describe('parseRequest', () => {
  it('accepts each command and fills in the defaults', () => {
    expect(parseRequest(line({ v: 1, cmd: 'list' }))).toEqual({ cmd: 'list' });
    expect(parseRequest(line({ v: 1, cmd: 'home' }))).toEqual({ cmd: 'home' });
    expect(parseRequest(line({ v: 1, cmd: 'media', action: 'play' }))).toEqual({ cmd: 'media', action: 'play' });
    expect(parseRequest(line({ v: 1, cmd: 'media', action: 'pause' }))).toEqual({ cmd: 'media', action: 'pause' });
    expect(parseRequest(line({ v: 1, cmd: 'open', appId: 'netflix' }))).toEqual({ cmd: 'open', appId: 'netflix' });
    expect(parseRequest(line({ v: 1, cmd: 'pip', inset: 'front-door' }))).toEqual({ cmd: 'pip', inset: 'front-door', base: 'current', corner: 'bottom-right' });
    expect(parseRequest(line({ v: 1, cmd: 'pip', inset: 'all-cameras', base: 'netflix', corner: 'top-left' }))).toEqual({ cmd: 'pip', inset: 'all-cameras', base: 'netflix', corner: 'top-left' });
    expect(parseRequest(line({ v: 1, cmd: 'pip-close' }))).toEqual({ cmd: 'pip-close', keep: 'base' });
    expect(parseRequest(line({ v: 1, cmd: 'pip-close', keep: 'inset' }))).toEqual({ cmd: 'pip-close', keep: 'inset' });
  });
  it('accepts a background by its id, and the question with no value', () => {
    expect(parseRequest(line({ v: 1, cmd: 'background' }))).toEqual({ cmd: 'background' });
    for (const id of BACKGROUND_IDS) expect(parseRequest(line({ v: 1, cmd: 'background', value: id }))).toEqual({ cmd: 'background', value: id });
    expect(BACKGROUND_IDS).toEqual(expect.arrayContaining(['snowy-night', 'fairy-lights', 'tree-glow']));
    for (const value of ['beach', 'Snowy night', '', '../snowy-night', 'snowy-night.jpg', '/usr/share/wallpapers/x.jpg', 7, null, ['snowy-night'], { id: 'snowy-night' }]) {
      expect(parseRequest(line({ v: 1, cmd: 'background', value }))).toMatchObject({ ok: false, error: 'invalid' });
    }
    expect(parseRequest(line({ v: 1, cmd: 'background', value: 'planet', path: '/tmp/x.jpg' }))).toMatchObject({ ok: false, error: 'invalid', message: 'Unknown field' });
    expect(parseRequest(line({ v: 1, cmd: 'background', id: 'planet' }))).toMatchObject({ ok: false, error: 'invalid' });
  });
  it('refuses anything outside the contract as "invalid"', () => {
    const bad: unknown[] = [
      { cmd: 'list' }, { v: 2, cmd: 'list' }, { v: '1', cmd: 'list' }, // the version
      { v: 1 }, { v: 1, cmd: 'reboot' }, { v: 1, cmd: 'constructor' }, { v: 1, cmd: 7 },
      { v: 1, cmd: 'list', extra: true }, { v: 1, cmd: 'home', appId: 'netflix' }, { v: 1, cmd: 'open', appId: 'netflix', url: 'https://example.com' }, // unknown fields
      { v: 1, cmd: 'open' }, { v: 1, cmd: 'open', appId: 7 }, { v: 1, cmd: 'open', appId: '' }, { v: 1, cmd: 'open', appId: 'x'.repeat(65) },
      { v: 1, cmd: 'open', appId: 'https://example.com' }, { v: 1, cmd: 'open', appId: '../etc' }, { v: 1, cmd: 'open', appId: 'a b' }, { v: 1, cmd: 'open', appId: '-rf' },
      { v: 1, cmd: 'pip' }, { v: 1, cmd: 'pip', inset: 'current' }, { v: 1, cmd: 'pip', inset: 'a', base: 5 },
      { v: 1, cmd: 'pip', inset: 'a', corner: 'middle' }, { v: 1, cmd: 'pip', inset: 'a', corner: 0 },
      { v: 1, cmd: 'pip', inset: 'netflix', base: 'netflix' }, // base == inset
      { v: 1, cmd: 'pip-close', keep: 'both' },
      [], null, 'list', 7,
    ];
    for (const body of bad) expect(parseRequest(line(body)), line(body)).toMatchObject({ ok: false, error: 'invalid' });
    for (const text of ['', '{', 'list', '{"v":1,"cmd":"list"}{']) expect(parseRequest(text)).toMatchObject({ ok: false, error: 'invalid' });
  });
});

describe('RateLimiter', () => {
  it('allows ten a minute and recovers as the minute passes', () => {
    let now = 0;
    const limiter = new RateLimiter(10, 60_000, () => now);
    for (let i = 0; i < 10; i++) { expect(limiter.take()).toBe(true); now += 1000; }
    expect(limiter.take()).toBe(false);
    now = 60_000; // the first one is a minute old
    expect(limiter.take()).toBe(true);
    expect(limiter.take()).toBe(false);
  });
});

describe('handleLine', () => {
  const ok: ControlDispatch = async () => ({ ok: true });
  it('dispatches a checked request and logs it', async () => {
    const logs: string[] = [];
    const dispatch = vi.fn(ok);
    expect(await handleLine(line({ v: 1, cmd: 'open', appId: 'netflix' }), dispatch, new RateLimiter(), (l) => logs.push(l))).toEqual({ ok: true });
    expect(dispatch).toHaveBeenCalledWith({ cmd: 'open', appId: 'netflix' });
    expect(logs).toEqual(['Control: open netflix ok']);
    expect(withLogTime(logs[0], new Date(2026, 0, 2, 9, 5, 7, 42))).toBe('09:05:07.042 Control: open netflix ok');
  });
  it('never dispatches an invalid request, and never logs what it said', async () => {
    const logs: string[] = [];
    const dispatch = vi.fn(ok);
    const reply = await handleLine(line({ v: 1, cmd: 'open', appId: 'rm -rf /' }), dispatch, new RateLimiter(), (l) => logs.push(l));
    expect(reply).toMatchObject({ ok: false, error: 'invalid' });
    expect(dispatch).not.toHaveBeenCalled();
    expect(logs).toEqual(['Control: request refused: invalid (appId must be a tile id)']);
  });
  it('refuses a media action that is not play or pause ("toggle" is reserved), and any extra field', () => {
    for (const body of [
      { v: 1, cmd: 'media' }, { v: 1, cmd: 'media', action: 'toggle' }, { v: 1, cmd: 'media', action: 'stop' }, { v: 1, cmd: 'media', action: 'Play' },
      { v: 1, cmd: 'media', action: 1 }, { v: 1, cmd: 'media', action: ['play'] }, { v: 1, cmd: 'media', action: 'play', appId: 'netflix' },
    ]) expect(parseRequest(line(body)), JSON.stringify(body)).toMatchObject({ ok: false, error: 'invalid' });
  });
  it('counts media towards the ten a minute, and logs only the action', async () => {
    const limiter = new RateLimiter(10, 60_000, () => 0);
    const dispatch = vi.fn(ok);
    const logs: string[] = [];
    for (let i = 0; i < 10; i++) expect(await handleLine(line({ v: 1, cmd: 'media', action: i % 2 ? 'play' : 'pause' }), dispatch, limiter, (l) => logs.push(l))).toEqual({ ok: true });
    expect(await handleLine(line({ v: 1, cmd: 'media', action: 'pause' }), dispatch, limiter)).toMatchObject({ ok: false, error: 'rate_limited' });
    expect(await handleLine(line({ v: 1, cmd: 'home' }), dispatch, limiter)).toMatchObject({ ok: false, error: 'rate_limited' });
    expect(dispatch).toHaveBeenCalledTimes(10);
    expect(logs[0]).toBe('Control: media pause ok');
  });
  it('limits actions to ten a minute but never list', async () => {
    let now = 0;
    const limiter = new RateLimiter(10, 60_000, () => now);
    const dispatch = vi.fn(ok);
    for (let i = 0; i < 10; i++) expect(await handleLine(line({ v: 1, cmd: 'home' }), dispatch, limiter)).toEqual({ ok: true });
    expect(await handleLine(line({ v: 1, cmd: 'home' }), dispatch, limiter)).toMatchObject({ ok: false, error: 'rate_limited' });
    expect(await handleLine('nonsense', dispatch, limiter)).toMatchObject({ ok: false, error: 'rate_limited' });
    expect(dispatch).toHaveBeenCalledTimes(10);
    for (let i = 0; i < 30; i++) expect(await handleLine(line({ v: 1, cmd: 'list' }), dispatch, limiter)).toEqual({ ok: true });
    now = 61_000;
    expect(await handleLine(line({ v: 1, cmd: 'home' }), dispatch, limiter)).toEqual({ ok: true });
  });
  it('answers "failed" when the dispatcher throws, answers nonsense or never finishes', async () => {
    const request = line({ v: 1, cmd: 'home' });
    expect(await handleLine(request, async () => { throw new Error('boom'); }, new RateLimiter())).toMatchObject({ ok: false, error: 'failed' });
    expect(await handleLine(request, (async () => undefined) as unknown as ControlDispatch, new RateLimiter())).toMatchObject({ ok: false, error: 'failed' });
    expect(await handleLine(request, () => new Promise<ControlReply>(() => undefined), new RateLimiter(), undefined, 20)).toEqual(failure('failed', 'That took too long'));
  });
});

// ---- the dispatcher --------------------------------------------------------

const APPS: ControlApp[] = [
  { id: 'netflix', name: 'Netflix', type: 'web' },
  { id: 'jellyfin', name: 'Jellyfin', type: 'desktop' },
  { id: 'nodie', name: 'Nod.ie', type: 'desktop' },
  { id: 'front-door', name: 'Front door', type: 'camera' },
  { id: 'all-cameras', name: 'All cameras', type: 'camera' },
  { id: 'docker', name: 'Docker', type: 'containers' },
  { id: 'steam-1', name: 'A game', type: 'desktop', group: 'games' },
  { id: 'secret', name: 'Hidden', type: 'web' },
];
function dispatcher(over: Partial<ControlActions> = {}) {
  let pair: { baseId?: string; insetId: string } | null = null;
  const toasts: string[] = [];
  const actions = {
    visible: (id: string) => APPS.find((a) => a.id === id && a.id !== 'secret'),
    app: (id: string) => APPS.find((a) => a.id === id),
    tiles: async () => APPS.filter((a) => a.id !== 'secret').map((a) => ({ ...a, running: a.id === 'netflix', installed: true, brand: 'x' })),
    screen: () => ({ screen: 'app' as const, pip: null }),
    locked: vi.fn(async () => false),
    busy: vi.fn(() => false),
    current: vi.fn(async (): Promise<string | null> => 'netflix'),
    open: vi.fn(async () => ({ ok: true })),
    startPip: vi.fn(async (baseId: string, insetId: string) => { pair = { baseId, insetId }; return { ok: true }; }),
    pair: () => pair,
    placeInset: vi.fn(async () => undefined),
    insetShown: vi.fn(() => true),
    closePip: vi.fn(async () => { pair = null; }),
    canSearch: (id: string) => id === 'netflix',
    search: vi.fn(async () => ({ ok: true })),
    history: { enabled: () => true, recent: () => [], get: () => undefined },
    canWatch: () => false,
    watch: vi.fn(async () => ({ ok: true })),
    home: vi.fn(async () => undefined),
    media: vi.fn(async (): Promise<MediaCommandResult> => 'ok'),
    background: vi.fn(() => 'midnight' as const),
    setBackground: vi.fn(async () => ({ ok: true })),
    toast: (text: string) => { toasts.push(text); },
    notify: vi.fn(() => undefined),
    dictation: { giveWay: <T>(_cmd: string, go: () => Promise<T>) => go(), listen: vi.fn(async (): Promise<DictationResult> => ({ ok: true, text: 'coffee beans' })) },
    ...over,
  } satisfies ControlActions;
  return { actions, toasts, dispatch: createControlDispatcher(actions), setPair: (p: typeof pair) => { pair = p; } };
}
/** Everything but `list`: none of it is answered behind a locked screen. */
const LOCKED_OUT: ControlRequest[] = [
  { cmd: 'open', appId: 'netflix' }, { cmd: 'pip', inset: 'front-door', base: 'current', corner: 'bottom-right' }, { cmd: 'pip-close', keep: 'base' }, { cmd: 'home' },
  { cmd: 'search', appId: 'netflix', query: 'peppa pig' }, { cmd: 'recent', limit: 10 }, { cmd: 'resume', id: '9f2c41a07b3e' },
  { cmd: 'notify', text: 'Dinner is ready', source: 'nodie' },
  { cmd: 'background', value: 'snowy-night' }, { cmd: 'background' }, { cmd: 'dictate', appId: 'netflix' },
];
const pipRequest = (over: Partial<Extract<ControlRequest, { cmd: 'pip' }>> = {}): ControlRequest => ({ cmd: 'pip', inset: 'front-door', base: 'current', corner: 'bottom-right', ...over });

describe('the dispatcher', () => {
  it('lists the visible tiles with only the agreed fields, cameras marked', async () => {
    const { dispatch } = dispatcher({ screen: () => ({ screen: 'home', pip: { base: { appId: 'netflix', name: 'Netflix' }, inset: { appId: 'front-door', name: 'Front door' }, focused: 'base' } }) });
    const reply = await dispatch({ cmd: 'list' });
    expect(reply).toMatchObject({ ok: true, screen: 'home', pip: { focused: 'base', inset: { appId: 'front-door' } } });
    const tiles = (reply as { tiles: unknown[] }).tiles;
    expect(tiles).toContainEqual({ appId: 'netflix', name: 'Netflix', type: 'app', running: true, searchable: true });
    expect(tiles).toContainEqual({ appId: 'all-cameras', name: 'All cameras', type: 'camera', running: false });
    expect(tiles).toContainEqual({ appId: 'docker', name: 'Docker', type: 'app', running: false });
    expect(tiles.some((t) => (t as { appId: string }).appId === 'secret')).toBe(false);
  });
  it('marks the tiles `search` works on, and leaves every other tile as it was', async () => {
    const web = (id: string, extra = '') => `[[apps]]\nid = "${id}"\nname = "${id}"\ntype = "web"\nurl = "https://example.com/"\n${extra}\n`;
    const apps = parseConfig([
      web('market', 'searchUrl = "https://example.com/?q="'), web('plain'), web('hidden', 'searchUrl = "https://example.com/?q="'),
      '[[apps]]\nid = "youtube"\ncatalogue = "youtube"\n',
      '[[apps]]\nid = "player"\nname = "player"\ntype = "desktop"\ncommand = ["player"]\nwmClass = "player"\nsearchUrl = "https://example.com/?q="\n',
    ].join('')).apps.filter((a) => a.type !== 'camera');
    const visible = apps.filter((a) => a.id !== 'hidden');
    const { dispatch } = dispatcher({
      visible: (id) => visible.find((a) => a.id === id),
      tiles: async () => visible.map((a) => ({ ...a, running: false, artVersion: 'v1' })),
      canSearch: (id) => hasSearchPage(apps.find((a) => a.id === id)),
    });
    const reply = await dispatch({ cmd: 'list' }) as ControlList;
    expect(reply.tiles.filter((t) => ['market', 'plain', 'player', 'hidden'].includes(t.appId))).toEqual([
      { appId: 'market', name: 'market', type: 'app', running: false, searchable: true },
      { appId: 'plain', name: 'plain', type: 'app', running: false },
      { appId: 'player', name: 'player', type: 'app', running: false },
    ]);
    expect(reply.tiles.find((t) => t.appId === 'plain')).not.toHaveProperty('searchable');
    expect(reply.tiles.find((t) => t.appId === 'youtube')).toMatchObject({ searchable: true });
    // The flag and the command agree on every tile.
    for (const tile of reply.tiles) {
      expect(await dispatch({ cmd: 'search', appId: tile.appId, query: 'tea' })).toMatchObject(tile.searchable ? { ok: true } : { ok: false, error: 'invalid' });
    }
    expect(await dispatch({ cmd: 'search', appId: 'hidden', query: 'tea' })).toMatchObject({ error: 'unknown_app' });
  });
  it('lists even while locked or busy, but acts on nothing', async () => {
    const { dispatch, actions } = dispatcher({ locked: async () => true, busy: () => true });
    expect(await dispatch({ cmd: 'list' })).toMatchObject({ ok: true });
    for (const request of LOCKED_OUT) {
      expect(await dispatch(request)).toMatchObject({ ok: false, error: 'locked' });
    }
    expect(actions.open).not.toHaveBeenCalled();
    expect(actions.home).not.toHaveBeenCalled();
    expect(actions.notify).not.toHaveBeenCalled();
    expect(actions.setBackground).not.toHaveBeenCalled();
  });
  it('media: pauses or plays what is in front, quietly, and says why not', async () => {
    const { dispatch, actions, toasts } = dispatcher();
    expect(await dispatch({ cmd: 'media', action: 'pause' })).toEqual({ ok: true });
    expect(await dispatch({ cmd: 'media', action: 'play' })).toEqual({ ok: true });
    expect(actions.media).toHaveBeenNthCalledWith(1, 'pause');
    expect(actions.media).toHaveBeenNthCalledWith(2, 'play');
    expect(toasts).toEqual([]); // nothing over the programme
    expect(await dispatcher({ media: async () => 'no_base' }).dispatch({ cmd: 'media', action: 'pause' })).toMatchObject({ ok: false, error: 'no_base' });
    expect(await dispatcher({ media: async () => 'locked' }).dispatch({ cmd: 'media', action: 'play' })).toMatchObject({ ok: false, error: 'locked' });
    expect(await dispatcher({ media: async () => 'invalid' }).dispatch({ cmd: 'media', action: 'play' })).toMatchObject({ ok: false, error: 'invalid' });
  });
  it('media: refused while locked (or when the lock cannot be read), and while a confirmation is open', async () => {
    for (const locked of [async () => true, async () => { throw new Error('no logind'); }]) {
      const { dispatch, actions } = dispatcher({ locked });
      expect(await dispatch({ cmd: 'media', action: 'pause' })).toMatchObject({ ok: false, error: 'locked' });
      expect(await dispatch({ cmd: 'media', action: 'play' })).toMatchObject({ ok: false, error: 'locked' });
      expect(actions.media).not.toHaveBeenCalled();
    }
    const busy = dispatcher({ busy: () => true });
    expect(await busy.dispatch({ cmd: 'media', action: 'pause' })).toMatchObject({ ok: false, error: 'busy' });
    expect(busy.actions.media).not.toHaveBeenCalled();
  });
  it('keeps the watch history to itself while locked', async () => {
    const recent = vi.fn(() => []);
    const get = vi.fn(() => undefined);
    const { dispatch, actions } = dispatcher({ locked: async () => true, history: { enabled: () => true, recent, get } });
    expect(await dispatch({ cmd: 'recent', limit: 10 })).toEqual({ ok: false, error: 'locked', message: 'The screen is locked' });
    expect(await dispatch({ cmd: 'recent', appId: 'netflix', limit: 1 })).toMatchObject({ ok: false, error: 'locked' });
    expect(await dispatch({ cmd: 'resume', id: '9f2c41a07b3e' })).toMatchObject({ ok: false, error: 'locked' });
    expect(recent).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    expect(actions.search).not.toHaveBeenCalled();
  });
  it('counts a lock that cannot be read as locked', async () => {
    const { dispatch, actions } = dispatcher({ locked: async () => { throw new Error('loginctl is missing'); } });
    expect(await dispatch({ cmd: 'list' })).toMatchObject({ ok: true });
    for (const request of LOCKED_OUT) {
      expect(await dispatch(request)).toMatchObject({ ok: false, error: 'locked' });
    }
    expect(actions.open).not.toHaveBeenCalled();
  });
  it('answers the watch history once unlocked, even while a confirmation is open', async () => {
    const { dispatch } = dispatcher({ busy: () => true });
    expect(await dispatch({ cmd: 'recent', limit: 10 })).toEqual({ ok: true, items: [] });
  });
  it('answers "busy" while a confirmation is open, and while another action is running', async () => {
    expect(await dispatcher({ busy: () => true }).dispatch({ cmd: 'home' })).toMatchObject({ ok: false, error: 'busy' });
    let finish = (): void => undefined;
    const { dispatch } = dispatcher({ open: () => new Promise((resolve) => { finish = () => resolve({ ok: true }); }) });
    const first = dispatch({ cmd: 'open', appId: 'netflix' });
    await new Promise((r) => setTimeout(r, 5)); // the first action is now waiting on its app
    expect(await dispatch({ cmd: 'home' })).toMatchObject({ ok: false, error: 'busy' });
    finish();
    expect(await first).toEqual({ ok: true });
    expect(await dispatch({ cmd: 'home' })).toEqual({ ok: true });
  });
  it('opens a visible tile and says so; hidden and unknown ids are unknown_app', async () => {
    const { dispatch, actions, toasts } = dispatcher();
    expect(await dispatch({ cmd: 'open', appId: 'netflix' })).toEqual({ ok: true });
    expect(actions.open).toHaveBeenCalledWith('netflix');
    expect(toasts).toEqual(['Nodie: opening Netflix']);
    expect(await dispatch({ cmd: 'open', appId: 'front-door' })).toEqual({ ok: true });
    for (const appId of ['secret', 'nope']) expect(await dispatch({ cmd: 'open', appId })).toMatchObject({ ok: false, error: 'unknown_app' });
    expect(actions.open).toHaveBeenCalledTimes(2);
  });
  it('maps a failed or throwing action to "failed" with its short message', async () => {
    expect(await dispatcher({ open: async () => ({ ok: false, message: 'Netflix is not installed' }) }).dispatch({ cmd: 'open', appId: 'netflix' }))
      .toEqual({ ok: false, error: 'failed', message: 'Netflix is not installed' });
    expect(await dispatcher({ open: async () => ({ ok: false }) }).dispatch({ cmd: 'open', appId: 'netflix' })).toMatchObject({ ok: false, error: 'failed', message: 'Netflix couldn’t open' });
    expect(await dispatcher({ home: async () => { throw new Error('x'.repeat(500)); } }).dispatch({ cmd: 'home' })).toMatchObject({ ok: false, error: 'failed', message: 'x'.repeat(120) });
    const after = dispatcher({ startPip: async () => ({ ok: false, message: 'One of the app windows closed' }) });
    expect(await after.dispatch(pipRequest())).toEqual({ ok: false, error: 'failed', message: 'One of the app windows closed' });
    expect(after.actions.placeInset).not.toHaveBeenCalled();
  });
  it('puts a camera over the app in front, in the asked corner', async () => {
    const { dispatch, actions, toasts } = dispatcher();
    expect(await dispatch(pipRequest({ corner: 'top-right' }))).toEqual({ ok: true });
    expect(actions.startPip).toHaveBeenCalledWith('netflix', 'front-door');
    expect(actions.placeInset).toHaveBeenCalledWith(3);
    expect(toasts).toEqual(['Nodie: Front door in the corner']);
  });
  it('answers failed, not ok, when the inset is not on screen after starting', async () => {
    const { dispatch, actions, setPair } = dispatcher({ insetShown: vi.fn(() => false) });
    expect(await dispatch(pipRequest())).toEqual({ ok: false, error: 'failed', message: 'Front door didn’t appear in the corner' });
    expect(actions.startPip).toHaveBeenCalledOnce();
    // Only moving an inset that is already there: a menu may rightly be hiding it.
    setPair({ baseId: 'netflix', insetId: 'front-door' });
    expect(await dispatch(pipRequest({ corner: 'top-left' }))).toEqual({ ok: true });
    expect(await dispatch(pipRequest({ base: 'netflix', corner: 'top-right' }))).toEqual({ ok: true });
    expect(actions.startPip).toHaveBeenCalledOnce();
  });
  it('uses a named base, and the corner numbers the pair manager uses', async () => {
    const { dispatch, actions } = dispatcher();
    expect(await dispatch(pipRequest({ inset: 'netflix', base: 'jellyfin', corner: 'bottom-left' }))).toEqual({ ok: true });
    expect(actions.startPip).toHaveBeenCalledWith('jellyfin', 'netflix');
    expect(actions.placeInset).toHaveBeenCalledWith(1);
    expect(actions.current).not.toHaveBeenCalled();
    await dispatch(pipRequest({ inset: 'netflix', base: 'jellyfin', corner: 'top-left' }));
    expect(actions.placeInset).toHaveBeenLastCalledWith(2);
    expect(actions.startPip).toHaveBeenCalledTimes(1); // the same pair again only moves
  });
  it('only moves an inset that is already in the corner when the base is "current"', async () => {
    const { dispatch, actions, setPair } = dispatcher();
    setPair({ insetId: 'front-door' }); // pinned over Home: no main app
    expect(await dispatch(pipRequest({ corner: 'top-left' }))).toEqual({ ok: true });
    expect(actions.startPip).not.toHaveBeenCalled();
    expect(actions.placeInset).toHaveBeenCalledWith(2);
  });
  it('answers no_base when nothing is in front, or the inset itself is', async () => {
    expect(await dispatcher({ current: async () => null }).dispatch(pipRequest())).toMatchObject({ ok: false, error: 'no_base' });
    expect(await dispatcher({ current: async () => 'front-door' }).dispatch(pipRequest())).toMatchObject({ ok: false, error: 'no_base' });
  });
  it('refuses unknown or hidden apps and tiles the chooser does not offer', async () => {
    const { dispatch, actions } = dispatcher();
    expect(await dispatch(pipRequest({ inset: 'nope' }))).toMatchObject({ ok: false, error: 'unknown_app' });
    expect(await dispatch(pipRequest({ base: 'secret' }))).toMatchObject({ ok: false, error: 'unknown_app' });
    expect(await dispatch(pipRequest({ inset: 'docker' }))).toMatchObject({ ok: false, error: 'invalid' });
    expect(await dispatch(pipRequest({ base: 'steam-1' }))).toMatchObject({ ok: false, error: 'invalid' });
    expect(actions.startPip).not.toHaveBeenCalled();
  });
  it('closes the pair keeping the asked app, and fails when there is no pair', async () => {
    const { dispatch, actions, setPair } = dispatcher();
    expect(await dispatch({ cmd: 'pip-close', keep: 'base' })).toMatchObject({ ok: false, error: 'failed' });
    setPair({ baseId: 'netflix', insetId: 'front-door' });
    expect(await dispatch({ cmd: 'pip-close', keep: 'inset' })).toEqual({ ok: true });
    expect(actions.closePip).toHaveBeenCalledWith('inset');
  });
  it('goes Home', async () => {
    const { dispatch, actions } = dispatcher();
    expect(await dispatch({ cmd: 'home' })).toEqual({ ok: true });
    expect(actions.home).toHaveBeenCalledOnce();
  });
});

// ---- the socket ------------------------------------------------------------

/** Send chunks (with optional pauses), then read until the server closes. */
function talk(path: string, chunks: (string | Buffer | number)[], { halfClose = false } = {}): Promise<{ text: string; socket: Socket }> {
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    let text = '';
    socket.on('data', (d) => { text += d.toString('utf8'); });
    socket.on('error', (e: NodeJS.ErrnoException) => { if (e.code === 'EPIPE' || e.code === 'ECONNRESET') resolve({ text, socket }); else reject(e); });
    socket.on('close', () => resolve({ text, socket }));
    socket.on('connect', async () => {
      for (const chunk of chunks) {
        if (typeof chunk === 'number') await new Promise((r) => setTimeout(r, chunk));
        else if (!socket.destroyed) socket.write(chunk);
      }
      if (halfClose) socket.end();
    });
  });
}
const ask = async (path: string, body: unknown) => JSON.parse((await talk(path, [`${line(body)}\n`])).text) as ControlReply;

describe('ControlServer', () => {
  let runtime: string;
  let servers: ControlServer[];
  const logs: string[] = [];
  const start = async (over: Partial<ConstructorParameters<typeof ControlServer>[0]> = {}) => {
    const server = new ControlServer({ demo: false, env: { XDG_RUNTIME_DIR: runtime }, dispatch: async () => ({ ok: true }), log: (l) => logs.push(l), ...over });
    servers.push(server);
    return { server, path: await server.start() };
  };
  beforeEach(() => { runtime = mkdtempSync(join(tmpdir(), 'sofa-control-')); servers = []; logs.length = 0; });
  afterEach(() => { for (const s of servers) s.dispose(); rmSync(runtime, { recursive: true, force: true }); });

  it('listens on a 0600 socket in a 0700 folder and answers one line', async () => {
    const { path } = await start();
    expect(path).toBe(join(runtime, 'sofa-launcher', 'control.sock'));
    expect(statSync(join(runtime, 'sofa-launcher')).mode & 0o777).toBe(0o700);
    expect(lstatSync(path!).isSocket()).toBe(true);
    expect(statSync(path!).mode & 0o777).toBe(0o600);
    const { text } = await talk(path!, [`${line({ v: 1, cmd: 'home' })}\n`]);
    expect(text).toBe('{"ok":true}\n');
    expect(logs).toEqual(['Control: listening', 'Control: home ok']);
  });
  it('sends a long list whole, well under the 64 KB Nod.ie reads', async () => {
    const tiles = Array.from({ length: 200 }, (_, i) => ({ appId: `${'a'.repeat(60)}-${i}`, name: 'é'.repeat(40), type: 'app' as const, running: false, searchable: true as const }));
    const { path } = await start({ dispatch: async () => ({ ok: true, tiles, screen: 'home', pip: null }) });
    const { text } = await talk(path!, [`${line({ v: 1, cmd: 'list' })}\n`]);
    expect((JSON.parse(text) as ControlList).tiles).toEqual(tiles);
    expect(Buffer.byteLength(text)).toBeLessThan(64 * 1024);
  });
  it('tightens a folder that was too open', async () => {
    mkdirSync(join(runtime, 'sofa-launcher'), { mode: 0o755 });
    chmodSync(join(runtime, 'sofa-launcher'), 0o755);
    const { path } = await start();
    expect(path).not.toBeNull();
    expect(statSync(join(runtime, 'sofa-launcher')).mode & 0o777).toBe(0o700);
  });
  it('reads a request that arrives in pieces, and ignores what follows the first line', async () => {
    const dispatch = vi.fn(async (): Promise<ControlReply> => ({ ok: true }));
    const { path } = await start({ dispatch });
    const { text } = await talk(path!, ['{"v":1,"cm', 10, 'd":"open","appId":"net', 10, 'flix"}', 10, '\n{"v":1,"cmd":"home"}\n']);
    expect(text).toBe('{"ok":true}\n');
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ cmd: 'open', appId: 'netflix' });
  });
  it('still answers a caller that half-closes after its request', async () => {
    const { path } = await start({ dispatch: () => new Promise((r) => setTimeout(() => r({ ok: true }), 30)) });
    expect((await talk(path!, [`${line({ v: 1, cmd: 'home' })}\n`], { halfClose: true })).text).toBe('{"ok":true}\n');
  });
  it('closes without an answer when the request is over 4 KB', async () => {
    const dispatch = vi.fn(async (): Promise<ControlReply> => ({ ok: true }));
    const { path } = await start({ dispatch });
    expect((await talk(path!, ['x'.repeat(MAX_REQUEST_BYTES + 1)])).text).toBe('');
    expect((await talk(path!, ['x'.repeat(3000), 10, 'x'.repeat(3000), 10, '\n'])).text).toBe('');
    const padded = `{"v":1,"cmd":"home"${' '.repeat(MAX_REQUEST_BYTES)}}\n`;
    expect((await talk(path!, [padded])).text).toBe('');
    expect(dispatch).not.toHaveBeenCalled();
    // Exactly at the limit is fine.
    const exact = `{"v":1,"cmd":"home"${' '.repeat(MAX_REQUEST_BYTES - 21)}}\n`;
    expect(Buffer.byteLength(exact)).toBe(MAX_REQUEST_BYTES);
    expect((await talk(path!, [exact])).text).toBe('{"ok":true}\n');
  });
  it('a caller that goes on sending too much does not fill the log', async () => {
    let now = 0;
    const { path } = await start({ now: () => now });
    logs.length = 0;
    for (let i = 0; i < 8; i++) await talk(path!, ['x'.repeat(MAX_REQUEST_BYTES + 1)]);
    expect(logs).toEqual(Array(3).fill('Control: request refused: too long'));
    expect(await ask(path!, { v: 1, cmd: 'home' })).toEqual({ ok: true }); // and costs nobody anything
    now = 60_001;
    logs.length = 0;
    await talk(path!, ['x'.repeat(MAX_REQUEST_BYTES + 1)]);
    expect(logs).toHaveLength(1);
  });
  it('drops a caller that never finishes its line, after the idle timeout', async () => {
    const dispatch = vi.fn(async (): Promise<ControlReply> => ({ ok: true }));
    const { path } = await start({ dispatch, idleTimeoutMs: 60 });
    const began = Date.now();
    expect((await talk(path!, ['{"v":1,"cmd":"home"}'])).text).toBe('');
    expect(Date.now() - began).toBeGreaterThanOrEqual(50);
    expect(dispatch).not.toHaveBeenCalled();
  });
  it('answers "invalid" when the caller stops sending before the newline', async () => {
    const { path } = await start();
    expect(JSON.parse((await talk(path!, ['{"v":1,"cmd":"home"}'], { halfClose: true })).text)).toMatchObject({ ok: false, error: 'invalid' });
  });
  it('answers errors as one JSON line', async () => {
    const { path } = await start({ dispatch: async () => failure('unknown_app', 'No tile with that id') });
    expect(await ask(path!, { v: 1, cmd: 'open', appId: 'nope' })).toEqual({ ok: false, error: 'unknown_app', message: 'No tile with that id' });
    expect(await ask(path!, { v: 1, cmd: 'open', appId: 'nope', more: 1 })).toMatchObject({ ok: false, error: 'invalid' });
    expect(await ask(path!, { v: 3, cmd: 'list' })).toMatchObject({ ok: false, error: 'invalid' });
  });
  it('rate limits over the socket', async () => {
    const { path } = await start({ rateLimit: 2 });
    expect(await ask(path!, { v: 1, cmd: 'home' })).toEqual({ ok: true });
    expect(await ask(path!, { v: 1, cmd: 'home' })).toEqual({ ok: true });
    expect(await ask(path!, { v: 1, cmd: 'home' })).toMatchObject({ ok: false, error: 'rate_limited' });
    expect(await ask(path!, { v: 1, cmd: 'list' })).toEqual({ ok: true });
  });
  it('holds at most four connections at once', async () => {
    const { path } = await start({ idleTimeoutMs: 300 });
    const idle = Array.from({ length: 4 }, () => talk(path!, ['{']));
    await new Promise((r) => setTimeout(r, 50));
    expect(await ask(path!, { v: 1, cmd: 'list' })).toMatchObject({ ok: false, error: 'busy' });
    await Promise.all(idle);
    expect(await ask(path!, { v: 1, cmd: 'list' })).toEqual({ ok: true });
  });
  it('never lets a throwing dispatcher reach the launcher', async () => {
    const { path } = await start({ dispatch: async () => { throw new Error('boom'); } });
    expect(await ask(path!, { v: 1, cmd: 'home' })).toMatchObject({ ok: false, error: 'failed' });
  });

  it('does not listen in demo mode, or without an absolute XDG_RUNTIME_DIR', async () => {
    expect((await start({ demo: true })).path).toBeNull();
    expect(existsSync(join(runtime, 'sofa-launcher'))).toBe(false);
    for (const env of [{}, { XDG_RUNTIME_DIR: '' }, { XDG_RUNTIME_DIR: 'relative/run' }]) {
      expect(controlSocketPath(env)).toBeNull();
      expect((await start({ env })).path).toBeNull();
    }
    expect(logs).toEqual(Array(3).fill('Control: not listening: XDG_RUNTIME_DIR is not set to an absolute path'));
  });
  it('refuses a linked folder, and a runtime folder that is not there', async () => {
    const elsewhere = join(runtime, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(runtime, 'sofa-launcher'));
    expect((await start()).path).toBeNull();
    expect(existsSync(join(elsewhere, 'control.sock'))).toBe(false);
    expect(logs[0]).toMatch(/^Control: not listening: .*is not a directory/);
    expect((await start({ env: { XDG_RUNTIME_DIR: join(runtime, 'missing') } })).path).toBeNull();
    expect(existsSync(join(runtime, 'missing'))).toBe(false);
  });
  it('refuses a folder that belongs to someone else', () => {
    const uid = vi.spyOn(process, 'getuid').mockReturnValue(4242);
    try { expect(() => prepareSocketPath(join(runtime, 'sofa-launcher', 'control.sock'))).toThrow(/another user/); }
    finally { uid.mockRestore(); }
  });
  it('clears a socket left by an earlier run, but never a file that is not a socket', async () => {
    const dir = join(runtime, 'sofa-launcher');
    const path = join(dir, 'control.sock');
    mkdirSync(dir, { mode: 0o700 });
    // A socket file nobody will clean up (as after a crash): ours and a socket, so it is removed.
    const holder = createServer();
    await new Promise<void>((resolve) => holder.listen(path, resolve));
    expect(lstatSync(path).isSocket()).toBe(true);
    prepareSocketPath(path);
    expect(existsSync(path)).toBe(false);
    await new Promise<void>((resolve) => holder.close(() => resolve()));

    writeFileSync(path, 'not a socket');
    expect(() => prepareSocketPath(path)).toThrow(/not our socket/);
    expect((await start()).path).toBeNull();
    expect(existsSync(path)).toBe(true);
    rmSync(path);
    symlinkSync(join(runtime, 'target'), path);
    expect((await start()).path).toBeNull();
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(existsSync(join(runtime, 'target'))).toBe(false);
  });
  it('takes over the socket path from a server that did not clean up', async () => {
    const first = await start();
    // Simulate a crash: the old listener never unlinks, a new launcher starts.
    const second = await start();
    expect(second.path).toBe(first.path);
    expect(await ask(second.path!, { v: 1, cmd: 'home' })).toEqual({ ok: true });
  });
  it('refuses a path too long for a socket address', () => {
    expect(() => prepareSocketPath(join(runtime, 'x'.repeat(120), 'control.sock'))).toThrow(/too long/);
  });
  it('dispose closes open connections, stops listening and removes the socket', async () => {
    const { server, path } = await start({ idleTimeoutMs: 5000 });
    const hanging = talk(path!, ['{']);
    await new Promise((r) => setTimeout(r, 30));
    server.dispose();
    expect((await hanging).text).toBe('');
    expect(existsSync(path!)).toBe(false);
    expect(server.path).toBeNull();
    await expect(talk(path!, ['x'])).rejects.toThrow();
    server.dispose(); // twice is harmless
  });
});

// ---- the pieces the launcher adds for it -----------------------------------

describe('PipManager.place', () => {
  const screen = { x: 0, y: 0, width: 1920, height: 1080 };
  const snapshot = (id: string): WindowSnapshot => ({ id, bounds: { x: 0, y: 0, width: 1280, height: 720 }, states: [], decorations: null, transientFor: null, ownerPid: Number(id) });
  it('moves the inset straight to a corner and ignores anything that is not one', async () => {
    const windows: PipWindows = {
      snapshot: vi.fn(async (id: string) => snapshot(id)), inset: vi.fn(async () => undefined), restore: vi.fn(async () => undefined),
      move: vi.fn(async () => undefined), activate: vi.fn(async () => undefined),
    };
    const pip = new PipManager(windows);
    await pip.place(2); // no pair: nothing
    expect(windows.move).not.toHaveBeenCalled();
    await pip.start({ appId: 'a', name: 'A', windowId: '1' }, { appId: 'b', name: 'B', windowId: '2' }, screen);
    await pip.place(0); // already there
    expect(windows.move).not.toHaveBeenCalled();
    await pip.place(3);
    expect(windows.move).toHaveBeenCalledWith(snapshot('2'), insetBounds(screen, 3, 0));
    expect(pip.state.corner).toBe(3);
    const top = insetBounds(screen, 3, 0);
    expect(top.y).toBeLessThan(100); // top…
    expect(top.x).toBeGreaterThan(960); // …right
    for (const bad of [4, -1, 1.5, Number.NaN]) await pip.place(bad);
    expect(pip.state.corner).toBe(3);
    expect(windows.move).toHaveBeenCalledTimes(1);
  });
});

describe('session state', () => {
  it('asks loginctl only about a plain session id', () => {
    expect(sessionStateCommand('c2')).toEqual({ file: 'loginctl', args: ['show-session', 'c2', '-p', 'LockedHint', '-p', 'Active'] });
    expect(sessionStateCommand(undefined)).toBeNull();
    expect(sessionStateCommand('2; reboot')).toBeNull();
  });
  it('reads locked, and "the login screen or another account is showing"', () => {
    expect(lockedOrAway('LockedHint=no\nActive=yes\n')).toBe(false);
    expect(lockedOrAway('LockedHint=yes\nActive=yes\n')).toBe(true);
    expect(lockedOrAway('Active=no\nLockedHint=no\n')).toBe(true);
    expect(lockedOrAway('')).toBe(false);
  });
});

describe('a control action that never finishes', () => {
  afterEach(() => { vi.useRealTimers(); });
  it('stops holding the one-at-a-time lock after a while', async () => {
    vi.useFakeTimers();
    const { dispatch } = dispatcher({ open: vi.fn(() => new Promise<{ ok: boolean }>(() => undefined)) });
    void dispatch({ cmd: 'open', appId: 'netflix' });
    await vi.advanceTimersByTimeAsync(0);
    expect(await dispatch({ cmd: 'open', appId: 'jellyfin' })).toMatchObject({ ok: false, error: 'busy' });
    await vi.advanceTimersByTimeAsync(RUNNING_LAPSE_MS);
    expect((await dispatch({ cmd: 'home' })).ok).toBe(true);
  });
  it('does not let go of a newer action’s lock when it finally ends', async () => {
    vi.useFakeTimers();
    const finish: Record<string, (r: { ok: boolean }) => void> = {};
    const { dispatch } = dispatcher({ open: vi.fn((id: string) => new Promise<{ ok: boolean }>((resolve) => { finish[id] = resolve; })) });
    const first = dispatch({ cmd: 'open', appId: 'netflix' });
    await vi.advanceTimersByTimeAsync(RUNNING_LAPSE_MS); // the first one's hold lapses…
    const second = dispatch({ cmd: 'open', appId: 'jellyfin' }); // …and a newer action takes the lock
    await vi.advanceTimersByTimeAsync(0);
    expect(await dispatch({ cmd: 'home' })).toMatchObject({ ok: false, error: 'busy' });
    finish.netflix!({ ok: true }); // the old one ends at last: the lock is no longer its to release
    expect(await first).toEqual({ ok: true });
    expect(await dispatch({ cmd: 'home' })).toMatchObject({ ok: false, error: 'busy', message: 'Still doing the last request' });
    // Nor does the old one's timer, had it been left running, free the newer action early.
    await vi.advanceTimersByTimeAsync(RUNNING_LAPSE_MS - 1);
    expect(await dispatch({ cmd: 'home' })).toMatchObject({ ok: false, error: 'busy' });
    finish.jellyfin!({ ok: true });
    expect(await second).toEqual({ ok: true });
    expect(await dispatch({ cmd: 'home' })).toEqual({ ok: true });
  });
});

describe('search', () => {
  it('accepts a tile id and printable words only', () => {
    expect(parseRequest('{"v":1,"cmd":"search","appId":"youtube","query":"  peppa pig "}')).toEqual({ cmd: 'search', appId: 'youtube', query: 'peppa pig' });
    expect(parseRequest('{"v":1,"cmd":"search","appId":"youtube","query":""}')).toMatchObject({ ok: false, error: 'invalid' });
    expect(parseRequest(`{"v":1,"cmd":"search","appId":"youtube","query":"${'a'.repeat(201)}"}`)).toMatchObject({ ok: false, error: 'invalid' });
    expect(parseRequest('{"v":1,"cmd":"search","appId":"https://evil.example","query":"x"}')).toMatchObject({ ok: false, error: 'invalid' });
    expect(parseRequest('{"v":1,"cmd":"search","appId":"youtube","query":"x","url":"y"}')).toMatchObject({ ok: false, error: 'invalid' });
  });
  it('opens the app on its results, and refuses apps without a search page', async () => {
    const { dispatch, actions, toasts } = dispatcher();
    expect(await dispatch({ cmd: 'search', appId: 'netflix', query: 'the crown' })).toEqual({ ok: true });
    expect(actions.search).toHaveBeenCalledWith('netflix', 'the crown');
    expect(toasts.at(-1)).toBe('Nodie: searching Netflix for “the crown”');
    expect(await dispatch({ cmd: 'search', appId: 'jellyfin', query: 'x' })).toMatchObject({ ok: false, error: 'invalid' });
    expect(await dispatch({ cmd: 'search', appId: 'secret', query: 'x' })).toMatchObject({ ok: false, error: 'unknown_app' });
  });
});

describe('restarting an app for a search', () => {
  it('waits until the old window has gone, and gives up after the time limit', async () => {
    const sleep = vi.fn(async () => undefined);
    let checks = 0;
    expect(await waitUntilGone(async () => ++checks < 3, 8_000, 250, sleep)).toBe(true);
    expect(checks).toBe(3);
    expect(await waitUntilGone(async () => true, 1_000, 250, sleep)).toBe(false);
  });
  it('refuses search text with a broken character', () => {
    expect(parseRequest('{"v":1,"cmd":"search","appId":"youtube","query":"a\\ud800b"}')).toMatchObject({ ok: false, error: 'invalid' });
  });
});

describe('the background command', () => {
  it('changes the background through the launcher, with the usual toast', async () => {
    const { dispatch, actions, toasts } = dispatcher();
    expect(await dispatch({ cmd: 'background', value: 'snowy-night' })).toEqual({ ok: true });
    expect(actions.setBackground).toHaveBeenCalledExactlyOnceWith('snowy-night');
    expect(toasts).toEqual(['Nodie: background Snowy night']);
  });
  it('says so when the choice could not be saved', async () => {
    const { dispatch } = dispatcher({ setBackground: async () => ({ ok: false }) });
    expect(await dispatch({ cmd: 'background', value: 'tree-glow' })).toEqual({ ok: false, error: 'failed', message: 'Couldn’t save the background' });
  });
  it('waits for a confirmation on screen, like any other change', async () => {
    const { dispatch, actions } = dispatcher({ busy: () => true });
    expect(await dispatch({ cmd: 'background', value: 'planet' })).toMatchObject({ ok: false, error: 'busy' });
    expect(actions.setBackground).not.toHaveBeenCalled();
  });
  it('answers which background is on and what there is, changing nothing', async () => {
    const { dispatch, actions, toasts } = dispatcher({ background: () => 'fairy-lights', busy: () => true });
    const reply = await dispatch({ cmd: 'background' });
    expect(reply).toEqual({ ok: true, value: 'fairy-lights', options: BACKGROUNDS.map((b) => ({ id: b.id, name: b.label })) });
    expect(reply).toMatchObject({ options: expect.arrayContaining([{ id: 'snowy-night', name: 'Snowy night' }, { id: 'fairy-lights', name: 'Fairy lights' }, { id: 'tree-glow', name: 'Tree glow' }]) });
    expect(actions.setBackground).not.toHaveBeenCalled();
    expect(toasts).toEqual([]);
  });
  it('counts a change against the rate limit, but not the question', async () => {
    const { dispatch } = dispatcher();
    const limiter = new RateLimiter(1, 60_000, () => 0);
    for (let i = 0; i < 3; i++) expect(await handleLine(line({ v: 1, cmd: 'background' }), dispatch, limiter)).toMatchObject({ ok: true, value: 'midnight' });
    expect(await handleLine(line({ v: 1, cmd: 'background', value: 'planet' }), dispatch, limiter)).toEqual({ ok: true });
    expect(await handleLine(line({ v: 1, cmd: 'background', value: 'nebula' }), dispatch, limiter)).toMatchObject({ ok: false, error: 'rate_limited' });
    // An unknown id is refused before it reaches the launcher, and logged without the value.
    const logs: string[] = [];
    expect(await handleLine(line({ v: 1, cmd: 'background', value: 'beach' }), dispatch, new RateLimiter(), (l) => logs.push(l))).toMatchObject({ ok: false, error: 'invalid' });
    expect(logs).toEqual(['Control: request refused: invalid (value must be a background id)']);
  });
  it('is wired to the config writer, so the choice is saved and every window repaints', () => {
    const main = readFileSync('src/main/index.ts', 'utf8');
    expect(main).toContain('try { writeBackground(configPath, id); }');
    expect(main).toContain('await loadConfig(); // every window repaints, as after Menu → Background');
    expect(main).toContain('background: () => config.ui.background,');
  });
});
