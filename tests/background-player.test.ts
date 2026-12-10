import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackgroundPlayer, keepPlayingOffered, keepPlayingState } from '../src/main/background-player';
import type { AppWindow, KeptApp } from '../src/main/kept-music';
import { AppManager } from '../src/main/apps';
import { parseConfig, SEED_CONFIG, type ResolvedApp } from '../src/main/config';
import { FakeMediaController, FakePlaybackController } from '../src/main/mpris';
import { FakeWindowManager } from '../src/main/windows';
import type { BackgroundView } from '../src/shared/types';

const P = (name: string) => `org.mpris.MediaPlayer2.${name}`;
const TIDAL: KeptApp = { id: 'tidal', name: 'TIDAL', type: 'web', pauseWhenLeft: false };
const SPOTIFY: KeptApp = { id: 'spotify', name: 'Spotify', type: 'desktop', flatpak: 'com.spotify.Client', pauseWhenLeft: false };
const PODCASTS: KeptApp = { id: 'sofa-podcasts', name: 'Podcasts', type: 'web', pauseWhenLeft: false };
/** A game set to keep playing: never kept (keepsPlaying), so never touched. */
const GAME: KeptApp = { id: 'steam-1', name: 'A game', type: 'desktop', group: 'games', pauseWhenLeft: false };
const YOUTUBE: KeptApp = { id: 'youtube', name: 'YouTube', type: 'web' };

/** Each app's window is its id with "w-"; its player is its id. */
function setup(running: KeptApp[], status: Record<string, 'Playing' | 'Paused' | 'Stopped'>) {
  const players = new FakePlaybackController();
  const state = {
    running: [...running],
    front: [] as string[],
    locked: false,
    lines: [] as string[],
    changes: [] as (BackgroundView | null)[],
    titles: {} as Record<string, { title: string | null; artist: string | null }>,
  };
  for (const app of running) players.windows.set(`w-${app.id}`, P(app.id));
  for (const [id, s] of Object.entries(status)) players.status.set(P(id), s);
  const bg = new BackgroundPlayer<KeptApp>({
    players,
    keptWindows: async () => state.running.map((app): AppWindow => ({ app, windowId: `w-${app.id}` })),
    inFront: () => state.front,
    details: async (player) => state.titles[player] ?? null,
    locked: async () => state.locked,
    log: (line) => state.lines.push(line),
    changed: (view) => state.changes.push(view),
  });
  return { bg, players, state };
}

describe('only one background item', () => {
  it('leaving a kept app that is playing makes it the background item', async () => {
    const { bg, players, state } = setup([TIDAL], { tidal: 'Playing' });
    state.titles[P('tidal')] = { title: 'Track', artist: 'Band' };
    await bg.left(TIDAL as never);
    expect(bg.appId).toBe('tidal');
    expect(bg.view).toEqual({ appId: 'tidal', name: 'TIDAL', state: 'playing', title: 'Track', artist: 'Band' });
    expect(players.calls).toEqual([]);
    expect(state.lines).toContain('Background: TIDAL left playing: it is the background item');
    expect(state.changes.at(-1)?.appId).toBe('tidal');
  });

  it('a second kept app left playing pauses the first (confirmed), and takes its place', async () => {
    const { bg, players, state } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Playing' });
    // TIDAL left for Spotify, in front and playing too: TIDAL plays on under it (opening pauses nothing).
    state.front = ['spotify'];
    await bg.left(TIDAL as never);
    expect(bg.appId).toBe('tidal');
    expect(players.calls).toEqual([]);
    // Spotify left for Home, still playing.
    state.front = [];
    await bg.left(SPOTIFY as never);
    expect(bg.appId).toBe('spotify');
    expect(players.calls).toEqual([`Pause ${P('tidal')}`]);
    expect(players.status.get(P('tidal'))).toBe('Paused');
    expect(players.status.get(P('spotify'))).toBe('Playing');
    expect(state.lines).toContain('Background: Spotify left playing: it is the background item (was TIDAL)');
    expect(state.lines).toContain('Background: TIDAL behind paused: only one background item');
  });

  it('a kept app that is already paused is left alone', async () => {
    const { bg, players, state } = setup([TIDAL, PODCASTS], { tidal: 'Paused', 'sofa-podcasts': 'Playing' });
    await bg.left(PODCASTS as never);
    expect(bg.appId).toBe('sofa-podcasts');
    expect(players.calls).toEqual([]);
    expect(state.lines).toContain('Background: TIDAL behind is not playing (paused): left alone');
  });

  it('never touches a game, even one set to keep playing, nor an app that pauses when left', async () => {
    const { bg, players, state } = setup([GAME, YOUTUBE, TIDAL], { 'steam-1': 'Playing', youtube: 'Playing', tidal: 'Playing' });
    await bg.left(GAME as never);
    expect(bg.appId).toBeNull();
    await bg.left(YOUTUBE as never);
    expect(bg.appId).toBeNull();
    await bg.left(TIDAL as never);
    expect(bg.appId).toBe('tidal');
    expect(players.calls).toEqual([]);
    expect(state.lines.some((l) => l.includes('A game') || l.includes('YouTube'))).toBe(false);
  });

  it('never pauses a kept app that is in front (switching from one kept app to another)', async () => {
    const { bg, players, state } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Playing' });
    state.front = ['spotify'];
    await bg.left(TIDAL as never);
    expect(bg.appId).toBe('tidal');
    expect(players.calls).toEqual([]);
    expect(state.lines).toContain('Background: Spotify is in front: left playing');
  });

  it('leaving a kept app that is not playing keeps the background item there is', async () => {
    const { bg, players, state } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Paused' });
    await bg.left(TIDAL as never);
    await bg.left(SPOTIFY as never);
    expect(bg.appId).toBe('tidal');
    expect(players.calls).toEqual([]);
    expect(state.lines).toContain('Background: Spotify left (paused); not made the background item (TIDAL still is)');
  });

  it('the background item left paused stays the background item, and shows Play', async () => {
    const { bg, players, state } = setup([TIDAL], { tidal: 'Playing' });
    await bg.left(TIDAL as never);
    players.status.set(P('tidal'), 'Paused');
    await bg.left(TIDAL as never);
    expect(bg.appId).toBe('tidal');
    expect(bg.view?.state).toBe('paused');
    expect(state.lines).toContain('Background: TIDAL left (paused); still the background item');
  });

  it('back in front by the time it is looked at: not made the background item', async () => {
    const { bg, state } = setup([TIDAL], { tidal: 'Playing' });
    state.front = ['tidal'];
    await bg.left(TIDAL as never);
    expect(bg.appId).toBeNull();
    expect(state.lines).toEqual(['Background: TIDAL is in front again; not made the background item']);
  });

  it('never rejects when the players throw', async () => {
    const { bg, players } = setup([TIDAL], {});
    players.playerForWindow = async () => { throw new Error('bus gone'); };
    await expect(bg.left(TIDAL as never)).resolves.toBeUndefined();
    expect(bg.appId).toBeNull();
  });
});

describe('the strip: refresh, Play/Pause, Stop', () => {
  it('goes when the app closes, or no longer keeps playing', async () => {
    const { bg, state } = setup([TIDAL], { tidal: 'Playing' });
    await bg.left(TIDAL as never);
    state.running = [];
    expect(await bg.refresh()).toBeNull();
    expect(bg.appId).toBeNull();
    expect(state.changes.at(-1)).toBeNull();
    expect(state.lines).toContain('Background: TIDAL has closed or no longer keeps playing; no longer the background item');
  });

  it('goes when its player has gone; follows a player that came back under a new name', async () => {
    const { bg, players } = setup([TIDAL], { tidal: 'Playing' });
    await bg.left(TIDAL as never);
    players.status.delete(P('tidal'));
    players.windows.set('w-tidal', P('tidal2'));
    players.status.set(P('tidal2'), 'Paused');
    expect((await bg.refresh())?.state).toBe('paused');
    expect(bg.appId).toBe('tidal');
    players.status.delete(P('tidal2'));
    expect(await bg.refresh()).toBeNull();
  });

  it('tells the page only when something it shows has changed', async () => {
    const { bg, state } = setup([TIDAL], { tidal: 'Playing' });
    await bg.left(TIDAL as never);
    const count = state.changes.length;
    await bg.refresh();
    expect(state.changes.length).toBe(count);
    state.titles[P('tidal')] = { title: 'Next track', artist: null };
    await bg.refresh();
    expect(state.changes.at(-1)?.title).toBe('Next track');
  });

  it('Play/Pause pauses it while playing and plays it while paused, and nothing behind a lock', async () => {
    const { bg, players, state } = setup([TIDAL], { tidal: 'Playing' });
    await bg.left(TIDAL as never);
    expect((await bg.toggle()).view?.state).toBe('paused');
    state.locked = true;
    expect(await bg.toggle()).toEqual({ view: expect.objectContaining({ state: 'paused' }), message: undefined });
    state.locked = false;
    expect((await bg.toggle()).view?.state).toBe('playing');
    expect(players.calls).toEqual([`Pause ${P('tidal')}`, `Play ${P('tidal')}`]);
  });

  it('a stopped player is not started from the strip: it says to open the app', async () => {
    const { bg, players } = setup([TIDAL], { tidal: 'Playing' });
    await bg.left(TIDAL as never);
    players.status.set(P('tidal'), 'Stopped');
    expect(await bg.toggle()).toEqual({ view: expect.objectContaining({ state: 'stopped' }), message: 'Open TIDAL to choose something to play' });
    expect(players.calls).toEqual([]);
  });

  it('Stop pauses it and takes the strip away; a paused one is only forgotten', async () => {
    const { bg, players, state } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Paused' });
    await bg.left(TIDAL as never);
    await bg.stop();
    expect(bg.appId).toBeNull();
    expect(state.changes.at(-1)).toBeNull();
    expect(players.calls).toEqual([`Pause ${P('tidal')}`]);
    expect(state.lines).toContain('Background: TIDAL stopped from Home: paused; no longer the background item');
    players.status.set(P('spotify'), 'Playing');
    await bg.left(SPOTIFY as never);
    players.status.set(P('spotify'), 'Paused');
    await bg.stop();
    expect(players.calls).toEqual([`Pause ${P('tidal')}`]);
    expect(bg.appId).toBeNull();
  });
});

describe('closing the background item', () => {
  it('forget() takes the strip away at once when the background item is closed; another app’s close changes nothing', async () => {
    const { bg, state } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Paused' });
    await bg.left(TIDAL as never);
    await bg.forget('spotify');
    expect(bg.appId).toBe('tidal');
    await bg.forget('tidal');
    expect(bg.appId).toBeNull();
    expect(state.changes.at(-1)).toBeNull();
    expect(state.lines).toContain('Background: TIDAL was closed; no longer the background item');
  });
});

describe('Menu → Keep playing when I leave: who is offered it', () => {
  it('a web or desktop app with its own [[apps]] entry, on when it keeps playing', () => {
    expect(keepPlayingState(TIDAL, true)).toEqual({ appId: 'tidal', on: true });
    expect(keepPlayingState(YOUTUBE, true)).toEqual({ appId: 'youtube', on: false });
    expect(keepPlayingState({ ...TIDAL, pauseWhenLeft: true }, true)).toEqual({ appId: 'tidal', on: false });
    expect(keepPlayingState(SPOTIFY, true)).toEqual({ appId: 'spotify', on: true });
  });

  it('not for games, cameras, Nod.ie, Docker, Lightning Piggy, a detected app with no entry, or nothing', () => {
    expect(keepPlayingOffered(GAME, true)).toBe(false);
    expect(keepPlayingOffered({ id: 'camera-door', name: 'Door', type: 'camera' }, true)).toBe(false);
    expect(keepPlayingOffered({ id: 'nodie', name: 'Nod.ie', type: 'web' }, true)).toBe(false);
    expect(keepPlayingOffered({ id: 'docker', name: 'Docker', type: 'containers' }, true)).toBe(false);
    expect(keepPlayingOffered({ id: 'lightning-piggy', name: 'Lightning Piggy', type: 'piggy' }, true)).toBe(false);
    expect(keepPlayingOffered({ id: 'steam-220', name: 'A game', type: 'desktop', group: 'games' }, false)).toBe(false);
    expect(keepPlayingOffered(YOUTUBE, false)).toBe(false);
    expect(keepPlayingOffered(null, true)).toBe(false);
    expect(keepPlayingState(undefined, true)).toBeNull();
  });

  it('from config.toml: the seed apps and a web app of your own', () => {
    const config = parseConfig(`${SEED_CONFIG}\n[[apps]]\nid = "sofa-podcasts"\nname = "Podcasts"\ntype = "web"\nurl = "https://podcasts.example.org/"\npauseWhenLeft = false\n`);
    const offered = (id: string) => keepPlayingState(config.apps.find((a) => a.id === id), config.configuredApps.some((c) => c.app.id === id));
    expect(offered('tidal')).toEqual({ appId: 'tidal', on: true });
    expect(offered('netflix')).toEqual({ appId: 'netflix', on: false });
    expect(offered('sofa-podcasts')).toEqual({ appId: 'sofa-podcasts', on: true });
    expect(offered('nodie')).toBeNull();
  });
});

describe('AppManager tells it when a kept app is left', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('switching away from TIDAL calls onKeptLeft; leaving YouTube does not', async () => {
    const apps = parseConfig(SEED_CONFIG).apps;
    const wm = new FakeWindowManager();
    for (const [cls, id] of Object.entries({ 'sofa-tidal': '11', 'sofa-youtube': '22' })) wm.windows.set(cls, [id]);
    const left: string[] = [];
    const mgr = new AppManager(apps, wm, {
      dataDir: '/d', browserFor: () => ({ id: 'edge', binary: '/usr/bin/microsoft-edge-stable' }),
      isExecutable: () => true, flatpakInstalled: async () => true, media: new FakeMediaController(),
      onKeptLeft: (app: ResolvedApp) => left.push(app.id),
    });
    const open = async (id: string) => { const r = mgr.open(id); await vi.advanceTimersByTimeAsync(500); return r; };
    await open('tidal');
    await open('youtube');
    expect(left).toEqual(['tidal']);
    await open('tidal');
    expect(left).toEqual(['tidal']);
    // Home: the app left is paused (or kept) after navigate().
    mgr.navigate();
    await mgr.pause('tidal');
    expect(left).toEqual(['tidal', 'tidal']);
  });
});
