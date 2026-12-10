import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackgroundPlayer, keepPlayingOffered, keepPlayingState } from '../src/main/background-player';
import type { AppWindow, KeptApp } from '../src/main/kept-music';
import { AppManager } from '../src/main/apps';
import { parseConfig, SEED_CONFIG, type ResolvedApp } from '../src/main/config';
import { FakeMediaController, FakePlaybackController, type PlaybackStatus } from '../src/main/mpris';
import { MediaQueue } from '../src/main/media-queue';
import { MediaHold, type HoldApp } from '../src/main/media-hold';
import { isAssistant } from '../src/main/assistant';
import { keepsPlaying } from '../src/main/kept-music';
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
    generation: 1,
    toasts: [] as string[],
    forgotten: [] as string[],
    stopped: [] as string[],
    allowed: [] as string[],
    last: null as AppWindow | null,
    /** Extra windows of an app (a second window with its own player). */
    extra: {} as Record<string, string[]>,
  };
  for (const app of running) players.windows.set(`w-${app.id}`, P(app.id));
  for (const [id, s] of Object.entries(status)) players.status.set(P(id), s);
  const bg = new BackgroundPlayer<KeptApp>({
    players,
    keptWindows: async () => state.running.map((app): AppWindow => ({ app, windowId: `w-${app.id}` })),
    inFront: () => state.front,
    frontWindows: async () => state.front.flatMap((id) => [`w-${id}`, ...(state.extra[id] ?? [])].map((windowId) => ({ app: { id, name: id, type: 'web' } as KeptApp, windowId }))),
    windowsOf: async (app) => [`w-${app.id}`, ...(state.extra[app.id] ?? [])],
    generation: () => state.generation,
    lastApp: async () => state.last,
    hold: {
      forget: (player: string) => { state.forgotten.push(player); },
      stopped: (appId: string) => { state.stopped.push(appId); },
      allow: (appId: string) => { state.allowed.push(appId); },
    },
    toast: (text) => state.toasts.push(text),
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
    expect(state.lines).toContain('Background: TIDAL behind is not playing: left alone');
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
    // A status that can't be read is no telling: the strip stays. A player that has gone from the bus: it goes.
    players.status.delete(P('tidal2'));
    expect((await bg.refresh())?.appId).toBe('tidal');
    players.windows.delete('w-tidal');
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
    expect((await bg.toggle('tidal')).view?.state).toBe('paused');
    state.locked = true;
    expect(await bg.toggle('tidal')).toEqual({ view: expect.objectContaining({ state: 'paused' }), message: undefined });
    state.locked = false;
    expect((await bg.toggle('tidal')).view?.state).toBe('playing');
    expect(players.calls).toEqual([`Pause ${P('tidal')}`, `Play ${P('tidal')}`]);
  });

  it('a stopped player is not started from the strip: it says to open the app', async () => {
    const { bg, players } = setup([TIDAL], { tidal: 'Playing' });
    await bg.left(TIDAL as never);
    players.status.set(P('tidal'), 'Stopped');
    expect(await bg.toggle('tidal')).toEqual({ view: expect.objectContaining({ state: 'stopped' }), message: 'Open TIDAL to choose something to play' });
    expect(players.calls).toEqual([]);
  });

  it('Stop pauses it and takes the strip away; a paused one is only forgotten', async () => {
    const { bg, players, state } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Paused' });
    await bg.left(TIDAL as never);
    await bg.stop('tidal');
    expect(bg.appId).toBeNull();
    expect(state.changes.at(-1)).toBeNull();
    expect(players.calls).toEqual([`Pause ${P('tidal')}`]);
    expect(state.lines).toContain('Background: TIDAL stopped from Home: paused; no longer the background item');
    players.status.set(P('spotify'), 'Playing');
    await bg.left(SPOTIFY as never);
    players.status.set(P('spotify'), 'Paused');
    await bg.stop('spotify');
    expect(players.calls).toEqual([`Pause ${P('tidal')}`]);
    expect(bg.appId).toBeNull();
  });
});

describe('races: one queue, the generation and what is in front are read again before each Pause or Play', () => {
  it('TIDAL → Spotify → Home in quick succession: Spotify is the one behind, TIDAL is paused, Spotify never is', async () => {
    const { bg, players } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Playing' });
    // TIDAL left for Spotify (generation 1), then Spotify left for Home (generation 2), both before either is decided.
    const first = bg.left(TIDAL as never, 1);
    const second = bg.left(SPOTIFY as never, 2);
    await Promise.all([first, second]);
    expect(bg.appId).toBe('spotify');
    expect(players.status.get(P('spotify'))).toBe('Playing');
    expect(players.status.get(P('tidal'))).toBe('Paused');
    expect(players.calls).toEqual([`Pause ${P('tidal')}`]);
  });

  it('an app brought to the front while a leave is looking up its player is never paused', async () => {
    const { bg, players, state } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Playing' });
    const lookUp = players.playerForWindow.bind(players);
    players.playerForWindow = async (windowId: string) => {
      // The viewer opens Spotify just as its player is being found.
      if (windowId === 'w-spotify' && !state.front.length) { state.generation++; state.front = ['spotify']; }
      return lookUp(windowId);
    };
    await bg.left(TIDAL as never, 1);
    expect(players.calls).toEqual([]);
    expect(players.status.get(P('spotify'))).toBe('Playing');
    expect(bg.appId).toBe('tidal'); // decided again, from what is true now
    expect(state.lines).toContain('Background: Spotify: its player is the one in front: left playing');
  });

  it('a leave superseded by a newer leave of the same app decides nothing', async () => {
    const { bg, state } = setup([TIDAL], { tidal: 'Playing' });
    const first = bg.left(TIDAL as never, 1);
    const second = bg.left(TIDAL as never, 2);
    await Promise.all([first, second]);
    expect(state.lines[0]).toBe('Background: TIDAL was left again since: the newer leave decides');
    expect(bg.appId).toBe('tidal');
  });

  it('a strip command for an app that is no longer the background item is refused, and sends nothing', async () => {
    const { bg, players, state } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Playing' });
    state.front = ['spotify'];
    await bg.left(TIDAL as never);
    state.front = [];
    // Home still shows TIDAL, but Spotify takes its place before the press is handled.
    const replaced = bg.left(SPOTIFY as never);
    const pressed = bg.toggle('tidal');
    const stopped = bg.stop('tidal');
    await replaced;
    expect(await pressed).toMatchObject({ stale: true });
    expect(await stopped).toMatchObject({ stale: true });
    expect(bg.appId).toBe('spotify');
    expect(players.status.get(P('spotify'))).toBe('Playing');
    expect(players.calls).toEqual([`Pause ${P('tidal')}`]); // the replacement's own pause only
  });

  it('a strip Pause asked for before Sofa moved on is not sent', async () => {
    const { bg, players, state } = setup([TIDAL], { tidal: 'Playing' });
    await bg.left(TIDAL as never);
    const generation = state.generation;
    state.generation++; // an app was opened meanwhile
    expect(await bg.toggle('tidal', generation)).toEqual({ view: expect.objectContaining({ state: 'playing' }) });
    expect(await bg.stop('tidal', generation)).toEqual({ view: expect.objectContaining({ state: 'playing' }) });
    expect(players.calls).toEqual([]);
    expect(bg.appId).toBe('tidal');
  });

  it('Home covering screen-in-screen: its apps have been left, so the music in it is swept like any other', async () => {
    const { bg, players, state } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Playing' });
    state.front = []; // index.ts: Home shown, so not even the pair is in front
    // Home leaves both screens at once (appsLeftForHome): the newer leave decides.
    await Promise.all([bg.left(TIDAL as never), bg.left(SPOTIFY as never)]);
    expect(bg.appId).toBe('spotify');
    expect(players.status.get(P('tidal'))).toBe('Paused');
    expect(players.status.get(P('spotify'))).toBe('Playing');
  });
});

describe('a pause that does not take is never reported as done', () => {
  it('Stop: the strip stays, and says it could not pause', async () => {
    const { bg, players } = setup([TIDAL], { tidal: 'Playing' });
    await bg.left(TIDAL as never);
    players.ignores.add(P('tidal'));
    expect(await bg.stop('tidal')).toEqual({ view: expect.objectContaining({ appId: 'tidal', state: 'playing' }), message: 'Couldn’t pause TIDAL' });
    expect(bg.appId).toBe('tidal');
  });

  it('a replacement: the old item stays, the new one is not published, and a toast says so', async () => {
    const { bg, players, state } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Playing' });
    state.front = ['spotify'];
    await bg.left(TIDAL as never);
    state.front = [];
    players.ignores.add(P('tidal'));
    const changes = state.changes.length;
    await bg.left(SPOTIFY as never);
    expect(bg.appId).toBe('tidal');
    expect(state.changes.length).toBe(changes);
    expect(state.toasts).toEqual(['Couldn’t pause TIDAL']);
  });

  it('strip Pause that does not take says so', async () => {
    const { bg, players } = setup([TIDAL], { tidal: 'Playing' });
    await bg.left(TIDAL as never);
    players.ignores.add(P('tidal'));
    expect((await bg.toggle('tidal')).message).toBe('Couldn’t pause TIDAL');
  });
});

describe('strip Play: only one plays behind', () => {
  it('pauses the last app (resumed by the remote meanwhile) and any other kept app first, then plays', async () => {
    const YT_WINDOW: AppWindow = { app: YOUTUBE, windowId: 'w-youtube' };
    const { bg, players, state } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Paused' });
    players.windows.set('w-youtube', P('youtube'));
    players.status.set(P('youtube'), 'Playing');
    await bg.left(TIDAL as never);
    await bg.toggle('tidal'); // paused from the strip
    players.status.set(P('spotify'), 'Playing'); // the remote's Play on Home resumed Spotify
    state.last = YT_WINDOW;
    expect((await bg.toggle('tidal')).view?.state).toBe('playing');
    expect(players.status.get(P('spotify'))).toBe('Paused');
    expect(players.status.get(P('youtube'))).toBe('Paused');
    expect(players.calls.slice(-3)).toEqual([`Pause ${P('spotify')}`, `Pause ${P('youtube')}`, `Play ${P('tidal')}`]);
  });

  it('does not play when something behind would not pause', async () => {
    const { bg, players } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Paused' });
    await bg.left(TIDAL as never);
    await bg.toggle('tidal');
    players.status.set(P('spotify'), 'Playing');
    players.ignores.add(P('spotify'));
    expect(await bg.toggle('tidal')).toEqual({ view: expect.objectContaining({ state: 'paused' }), message: 'Couldn’t pause Spotify' });
    expect(players.status.get(P('tidal'))).toBe('Paused');
  });
});

describe('the voice hold gives up what Stop or a replacement took over', () => {
  it('Stop during an answer: the music is not played again when the answer ends', async () => {
    const players = new FakePlaybackController();
    players.windows.set('w-tidal', P('tidal'));
    players.status.set(P('tidal'), 'Playing');
    const tidal: HoldApp = { id: 'tidal', name: 'TIDAL', type: 'web', hotkeys: {}, pauseWhenLeft: false };
    const hold = new MediaHold({
      front: async () => null, players, sendKeys: async () => false, keyReport: async () => ({ sent: false, report: null }),
      background: async () => [{ app: tidal, windowId: 'w-tidal' }], locked: async () => false, log: () => undefined,
    });
    const bg = new BackgroundPlayer<KeptApp>({
      players, keptWindows: async () => [{ app: TIDAL, windowId: 'w-tidal' }], inFront: () => [], frontWindows: async () => [], generation: () => 1,
      hold, locked: async () => false, log: () => undefined,
    });
    await bg.left(TIDAL as never);
    expect((await hold.hold()).behind?.map((m) => m.appId)).toEqual(['tidal']); // Record: TIDAL paused while she listens
    await bg.stop('tidal'); // Stop on Home meanwhile
    expect(bg.appId).toBeNull();
    const released = await hold.release();
    expect(released.behind).toEqual([{ resumed: false, reason: 'stopped' }]);
    expect(players.status.get(P('tidal'))).toBe('Paused');
  });

  it('a replacement gives up the voice hold’s resume of the app it pauses', async () => {
    const { bg, state } = setup([TIDAL, SPOTIFY], { tidal: 'Paused', spotify: 'Playing' });
    await bg.left(SPOTIFY as never);
    expect(state.forgotten).toEqual([P('tidal')]);
  });
});

describe('round c: guards at the point of sending', () => {
  it('the app brought to the front during the Pause’s own status read is never paused', async () => {
    const { bg, players, state } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Playing' });
    // The viewer opens Spotify one await later than the lookup: while Pause reads its status.
    players.onRead = (player) => { if (player === P('spotify')) state.front = ['spotify']; };
    await bg.left(TIDAL as never, 1);
    expect(players.calls).toEqual([]);
    expect(players.status.get(P('spotify'))).toBe('Playing');
    expect(bg.appId).toBe('tidal'); // decided again, from what is true now
  });

  it('two app ids resolving to one player: the player in front is never paused', async () => {
    const WEB: KeptApp = { id: 'spotify-web', name: 'Spotify Web', type: 'web', pauseWhenLeft: false };
    const { bg, players, state } = setup([TIDAL, SPOTIFY, WEB], { tidal: 'Playing', spotify: 'Playing' });
    players.windows.set('w-spotify-web', P('spotify'));
    state.front = ['spotify'];
    await bg.left(TIDAL as never);
    expect(players.calls).toEqual([]);
    expect(players.status.get(P('spotify'))).toBe('Playing');
    expect(bg.appId).toBe('tidal');
    expect(state.lines).toContain('Background: Spotify Web: its player is the one in front: left playing');
  });

  it('a second window with its own player is swept too', async () => {
    const { bg, players, state } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Paused' });
    state.extra.spotify = ['w-spotify-2'];
    players.windows.set('w-spotify-2', P('spotify2'));
    players.status.set(P('spotify2'), 'Playing');
    await bg.left(TIDAL as never);
    expect(players.calls).toEqual([`Pause ${P('spotify2')}`]);
    expect(bg.appId).toBe('tidal');
  });

  it('ListNames failing is never "no player": the replacement is not published, and says so', async () => {
    const { bg, players, state } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Playing' });
    state.front = ['spotify'];
    await bg.left(TIDAL as never);
    state.front = [];
    players.failing.add('w-tidal');
    await bg.left(SPOTIFY as never);
    expect(bg.appId).toBe('tidal');
    expect(state.toasts).toEqual(['Couldn’t pause TIDAL']);
    expect(players.calls).toEqual([]);
    // The strip's own read keeps what it shows while the bus doesn't answer.
    expect((await bg.refresh())?.appId).toBe('tidal');
  });

  it('the players in front can’t be found: nothing is paused, and nothing counts as paused', async () => {
    const { bg, players, state } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Playing' });
    state.front = ['spotify'];
    await bg.left(TIDAL as never);
    state.front = ['youtube'];
    players.failing.add('w-youtube');
    expect(await bg.stop('tidal')).toEqual({ view: expect.objectContaining({ appId: 'tidal' }), message: 'Couldn’t pause TIDAL' });
    expect(players.calls).toEqual([]);
  });

  it('an unreadable status is not Paused: Stop keeps the strip and says so', async () => {
    const { bg, players } = setup([TIDAL], { tidal: 'Playing' });
    await bg.left(TIDAL as never);
    players.status.delete(P('tidal'));
    expect(await bg.stop('tidal')).toEqual({ view: expect.objectContaining({ appId: 'tidal', state: 'playing' }), message: 'Couldn’t pause TIDAL' });
    expect(bg.appId).toBe('tidal');
    expect((await bg.refresh())?.appId).toBe('tidal'); // still there; no telling is not "gone"
  });

  it('strip Play: stale or locked is found out before anything behind is paused, and no voice resume is given up', async () => {
    const { bg, players, state } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Paused' });
    await bg.left(TIDAL as never);
    await bg.toggle('tidal');
    players.status.set(P('spotify'), 'Playing');
    state.forgotten = [];
    const calls = players.calls.length;
    state.locked = true;
    expect(await bg.toggle('tidal')).toEqual({ view: expect.objectContaining({ state: 'paused' }) });
    state.locked = false;
    const pressed = state.generation;
    state.generation++; // an app opened meanwhile
    expect(await bg.toggle('tidal', pressed)).toEqual({ view: expect.objectContaining({ state: 'paused' }) });
    expect(players.calls.length).toBe(calls);
    expect(players.status.get(P('spotify'))).toBe('Playing');
    expect(state.forgotten).toEqual([]);
  });

  it('strip Play: Sofa moving on during the sweep gives up no voice resume and plays nothing', async () => {
    const { bg, players, state } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Paused' });
    await bg.left(TIDAL as never);
    await bg.toggle('tidal');
    players.status.set(P('spotify'), 'Playing');
    state.forgotten = [];
    players.onRead = (player) => { if (player === P('spotify')) state.generation++; };
    await bg.toggle('tidal');
    expect(players.status.get(P('spotify'))).toBe('Playing');
    expect(players.status.get(P('tidal'))).toBe('Paused');
    expect(state.forgotten).toEqual([]);
  });

  it('strip Play: Sofa moving on during the Play’s own status read sends no Play', async () => {
    const { bg, players, state } = setup([TIDAL], { tidal: 'Playing' });
    await bg.left(TIDAL as never);
    await bg.toggle('tidal');
    state.allowed = [];
    players.onRead = (player) => { if (player === P('tidal')) state.front = ['tidal']; };
    await bg.toggle('tidal');
    expect(players.status.get(P('tidal'))).toBe('Paused');
    expect(state.allowed).toEqual([]);
  });

  it('Stop beats a voice hold that starts between Stop and its status read, and a player that comes back under a new name', async () => {
    const players = new FakePlaybackController();
    players.windows.set('w-tidal', P('tidal'));
    players.status.set(P('tidal'), 'Playing');
    const tidal: HoldApp = { id: 'tidal', name: 'TIDAL', type: 'web', hotkeys: {}, pauseWhenLeft: false };
    const hold = new MediaHold({
      front: async () => null, players, sendKeys: async () => false, keyReport: async () => ({ sent: false, report: null }),
      background: async () => [{ app: tidal, windowId: 'w-tidal' }], locked: async () => false, log: () => undefined,
    });
    let holdDuringStop = false;
    const bg = new BackgroundPlayer<KeptApp>({
      players, keptWindows: async () => [{ app: TIDAL, windowId: 'w-tidal' }], inFront: () => [],
      // Record pressed while Stop looks at what is in front: the hold pauses TIDAL first.
      frontWindows: async () => { if (holdDuringStop) { holdDuringStop = false; await hold.hold(); } return []; },
      generation: () => 1, hold, locked: async () => false, log: () => undefined,
    });
    await bg.left(TIDAL as never);
    holdDuringStop = true;
    expect(await bg.stop('tidal')).toEqual({ view: null }); // it saw Paused: the hold had it
    expect(players.status.get(P('tidal'))).toBe('Paused');
    expect((await hold.release()).behind).toEqual([{ resumed: false, reason: 'stopped' }]);
    expect(players.status.get(P('tidal'))).toBe('Paused');
    // TIDAL's player comes back under a new name; a new hold of it is not resumed either.
    players.windows.set('w-tidal', P('tidal2'));
    players.status.set(P('tidal2'), 'Playing');
    await hold.hold();
    await hold.release();
    expect(players.status.get(P('tidal2'))).toBe('Paused');
    // An explicit Play lets it go.
    hold.allow('tidal', P('tidal2'));
    await players.playPlayer(P('tidal2'), async () => false);
    await hold.hold();
    await hold.release();
    expect(players.status.get(P('tidal2'))).toBe('Playing');
  });

  it('Stop marks the app for the voice hold; leaving it playing again lets the mark go', async () => {
    const { bg, players, state } = setup([TIDAL], { tidal: 'Playing' });
    await bg.left(TIDAL as never);
    state.allowed = [];
    await bg.stop('tidal');
    expect(state.stopped).toEqual(['tidal']);
    players.status.set(P('tidal'), 'Playing'); // played again in TIDAL itself
    await bg.left(TIDAL as never);
    expect(state.allowed).toEqual(['tidal']);
    expect(bg.appId).toBe('tidal');
  });

  it('remote Play/Pause on Home waits its turn behind strip Play, and is guarded the same way', async () => {
    const { bg, players, state } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Paused' });
    await bg.left(TIDAL as never);
    await bg.toggle('tidal'); // paused from the strip
    const order: string[] = [];
    const strip = bg.toggle('tidal');
    // The remote's turn starts only once strip Play has played TIDAL: nothing in between.
    const remote = bg.exclusive(async (ops) => { order.push(`remote starts, TIDAL ${players.status.get(P('tidal'))}`); return ops.playPause(SPOTIFY as never, 'w-spotify', state.generation); });
    await Promise.all([strip, remote]);
    expect(order).toEqual(['remote starts, TIDAL Playing']);
    // Its Play swept the background item first: only one plays.
    expect(players.status.get(P('spotify'))).toBe('Playing');
    expect(players.status.get(P('tidal'))).toBe('Paused');
    // A remote Play asked for before Sofa moved on is not sent.
    players.status.set(P('spotify'), 'Paused');
    const pressed = state.generation;
    state.generation++;
    expect(await bg.exclusive((ops) => ops.playPause(SPOTIFY as never, 'w-spotify', pressed))).toBe('cancelled');
    expect(players.status.get(P('spotify'))).toBe('Paused');
  });

  it('a delayed strip Open is not done once Sofa has moved on', async () => {
    const { bg, state } = setup([TIDAL], { tidal: 'Playing' });
    await bg.left(TIDAL as never);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    // Something slow holds the queue (a refresh); Open is pressed, then YouTube is opened before it gets its turn.
    const opened = vi.fn(async () => undefined);
    const blocked = bg.exclusive(() => gate);
    const slow = bg.refresh();
    const pressedAt = state.generation;
    const open = bg.open('tidal', pressedAt, opened);
    state.generation++;
    release();
    await Promise.all([slow, blocked]);
    expect(await open).toBe(false);
    expect(opened).not.toHaveBeenCalled();
    // Pressed now: done.
    expect(await bg.open('tidal', state.generation, opened)).toBe(true);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(await bg.open('spotify', state.generation, opened)).toBe(false);
  });

  it('the 3-second refreshes are coalesced: at most one waits its turn', async () => {
    const { bg } = setup([TIDAL], { tidal: 'Playing' });
    await bg.left(TIDAL as never);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const blocked = bg.exclusive(() => gate);
    const a = bg.refresh();
    const b = bg.refresh();
    expect(a).toBe(b);
    release();
    await blocked;
    expect((await a)?.appId).toBe('tidal');
    expect(bg.refresh()).not.toBe(a);
  });

  it('Home’s leaves are marked first: an older leave waiting its turn leaves them to their own decision', async () => {
    const { bg, players, state } = setup([TIDAL, SPOTIFY], { tidal: 'Playing', spotify: 'Playing' });
    // TIDAL left for Spotify; Home pressed before that leave is decided: Spotify's leave follows.
    const tidalLeft = bg.left(TIDAL as never, 1);
    state.generation = 2;
    bg.leaving(['spotify']);
    await tidalLeft;
    expect(players.status.get(P('spotify'))).toBe('Playing');
    await bg.left(SPOTIFY as never, 2);
    expect(bg.appId).toBe('spotify');
    expect(players.status.get(P('tidal'))).toBe('Paused');
    expect(players.status.get(P('spotify'))).toBe('Playing');
  });
});

describe('round d: one queue with the voice hold; Stop and strip Play only commit what they did', () => {
  /** TIDAL (the background item) and Spotify, both kept; a real MediaHold on the same queue as the background rule. */
  async function shared(status: { tidal: PlaybackStatus; spotify: PlaybackStatus }) {
    const players = new FakePlaybackController();
    players.windows.set('w-tidal', P('tidal')).set('w-spotify', P('spotify'));
    players.status.set(P('tidal'), 'Playing').set(P('spotify'), 'Paused');
    const screen = { locked: false, slowLock: 0 };
    const locked = async () => {
      if (screen.slowLock) await new Promise((resolve) => setTimeout(resolve, screen.slowLock));
      return screen.locked;
    };
    const queue = new MediaQueue();
    const holdApp = (app: KeptApp): HoldApp => ({ ...app, hotkeys: {} });
    const hold = new MediaHold({
      front: async () => null, players, sendKeys: async () => false, keyReport: async () => ({ sent: false, report: null }),
      background: async () => [{ app: holdApp(TIDAL), windowId: 'w-tidal' }, { app: holdApp(SPOTIFY), windowId: 'w-spotify' }],
      locked, log: () => undefined, queue,
    });
    const state = { generation: 1 };
    const bg = new BackgroundPlayer<KeptApp>({
      players, keptWindows: async () => [{ app: TIDAL, windowId: 'w-tidal' }, { app: SPOTIFY, windowId: 'w-spotify' }],
      inFront: () => [], frontWindows: async () => [], generation: () => state.generation, hold, locked, log: () => undefined, queue,
    });
    await bg.left(TIDAL as never); // TIDAL, playing, is the background item
    players.status.set(P('tidal'), status.tidal).set(P('spotify'), status.spotify);
    return { players, hold, bg, screen, state };
  }

  it('Stop pressed while a voice release waits on the lock: the release finishes first, then Stop pauses it, and the strip goes', async () => {
    vi.useFakeTimers();
    try {
      const { players, hold, bg, screen } = await shared({ tidal: 'Playing', spotify: 'Paused' });
      expect((await hold.hold()).behind?.map((m) => m.appId)).toEqual(['tidal']);
      screen.slowLock = 100;
      const release = hold.release();
      await vi.advanceTimersByTimeAsync(10); // the release is in its lock probe
      const stop = bg.stop('tidal');
      await vi.advanceTimersByTimeAsync(200);
      await release;
      expect(await stop).toEqual({ view: null });
      expect(players.status.get(P('tidal'))).toBe('Paused');
      expect(bg.appId).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('strip Play pressed while a voice release waits on the lock: never two playing', async () => {
    vi.useFakeTimers();
    try {
      const { players, hold, bg, screen } = await shared({ tidal: 'Paused', spotify: 'Playing' });
      expect((await hold.hold()).behind?.map((m) => m.appId)).toEqual(['spotify']); // Spotify voice-held
      screen.slowLock = 100;
      const release = hold.release();
      await vi.advanceTimersByTimeAsync(10);
      const play = bg.toggle('tidal');
      await vi.advanceTimersByTimeAsync(500);
      await release;
      await play;
      expect(players.status.get(P('tidal'))).toBe('Playing');
      expect(players.status.get(P('spotify'))).toBe('Paused');
    } finally {
      vi.useRealTimers();
    }
  });

  it('strip Play that a lock stops at the last moment gives up no voice resume: the release still plays Spotify', async () => {
    const { players, hold, bg, screen } = await shared({ tidal: 'Paused', spotify: 'Playing' });
    await hold.hold(); // Spotify voice-held (paused)
    let asked = 0;
    const real = players.send.bind(players);
    // The lock comes during the Play's own probe, after the strip's first look said unlocked.
    players.send = async (player, action, guard, locked) => real(player, action, guard, locked && (async () => { asked++; screen.locked = true; return locked(); }));
    await bg.toggle('tidal');
    expect(asked).toBe(1);
    expect(players.status.get(P('tidal'))).toBe('Paused');
    players.send = real;
    screen.locked = false;
    await hold.release();
    expect(players.status.get(P('spotify'))).toBe('Playing');
  });

  it('strip Play when TIDAL’s status can’t be read sends nothing, and pauses nothing behind', async () => {
    const { players, bg } = await shared({ tidal: 'Paused', spotify: 'Playing' });
    await bg.refresh();
    players.status.delete(P('tidal'));
    const calls = players.calls.length;
    expect((await bg.toggle('tidal')).message).toBe('Couldn’t tell whether TIDAL is playing');
    expect(players.calls.length).toBe(calls);
    expect(players.status.get(P('spotify'))).toBe('Playing');
  });

  it('a stale Stop changes nothing: no marks, and the strip stays, even for a paused item', async () => {
    const { bg, state } = setup([TIDAL], { tidal: 'Playing' });
    await bg.left(TIDAL as never);
    await bg.toggle('tidal'); // paused
    const pressed = state.generation;
    state.generation++;
    expect(await bg.stop('tidal', pressed)).toEqual({ view: expect.objectContaining({ appId: 'tidal', state: 'paused' }) });
    expect(state.stopped).toEqual([]);
    expect(bg.appId).toBe('tidal');
  });

  it('allow(app) lets go of every player name the app was stopped under', async () => {
    const players = new FakePlaybackController();
    players.windows.set('w-tidal', P('tidal'));
    players.status.set(P('tidal'), 'Playing');
    const tidal: HoldApp = { id: 'tidal', name: 'TIDAL', type: 'web', hotkeys: {}, pauseWhenLeft: false };
    const hold = new MediaHold({
      front: async () => null, players, sendKeys: async () => false, keyReport: async () => ({ sent: false, report: null }),
      background: async () => [{ app: tidal, windowId: 'w-tidal' }], locked: async () => false, log: () => undefined,
    });
    hold.stopped('tidal', P('tidal'));
    hold.allow('tidal'); // opened again: no player named
    await hold.hold();
    expect((await hold.release()).behind).toEqual([{ resumed: true, media: expect.objectContaining({ player: P('tidal') }) }]);
    expect(players.status.get(P('tidal'))).toBe('Playing');
  });

  it('a bus that doesn’t answer still lets the voice hold try the app’s own pause key', async () => {
    const players = new FakePlaybackController();
    players.failing.add('w-film');
    const keys: string[] = [];
    const film: HoldApp = { id: 'netflix', name: 'Netflix', type: 'web', hotkeys: { pause: 'ctrl+shift+F7', resume: 'ctrl+shift+F8' } };
    const hold = new MediaHold({
      front: async () => ({ app: film, windowId: 'w-film' }), players, sendKeys: async (key) => { keys.push(key); return true; },
      keyReport: async (_w, send) => ({ sent: await send(), report: 'paused' }), locked: async () => false, log: () => undefined,
    });
    expect(await hold.hold()).toMatchObject({ held: true, media: { route: 'key' } });
    expect(keys).toEqual(['ctrl+shift+F7']);
  });

  it('a leave waits for navigation to settle, then decides from what is in front', async () => {
    const nav = { count: 1, waiters: [] as (() => void)[] };
    const queue = new MediaQueue({ navigating: () => nav.count, settled: () => (nav.count ? new Promise<void>((resolve) => nav.waiters.push(resolve)) : Promise.resolve()) });
    const players = new FakePlaybackController();
    players.windows.set('w-tidal', P('tidal')).set('w-spotify', P('spotify'));
    players.status.set(P('tidal'), 'Playing').set(P('spotify'), 'Playing');
    const front: string[] = [];
    const bg = new BackgroundPlayer<KeptApp>({
      players, keptWindows: async () => [{ app: TIDAL, windowId: 'w-tidal' }, { app: SPOTIFY, windowId: 'w-spotify' }],
      inFront: () => front, frontWindows: async () => front.map((id) => ({ app: id === 'spotify' ? SPOTIFY : TIDAL, windowId: `w-${id}` })),
      generation: () => 1, navigating: () => nav.count > 0, locked: async () => false, log: () => undefined, queue,
    });
    // Spotify is opening (foreground not set yet) when TIDAL's leave comes.
    const left = bg.left(TIDAL as never);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(players.calls).toEqual([]);
    front.push('spotify'); // the open sets the foreground, then ends its navigation
    nav.count = 0;
    for (const resolve of nav.waiters.splice(0)) resolve();
    await left;
    expect(players.calls).toEqual([]);
    expect(players.status.get(P('spotify'))).toBe('Playing');
    expect(bg.appId).toBe('tidal');
  });
});

describe('Nod.ie under another id', () => {
  const alias = parseConfig('[[apps]]\nid = "assistant"\ncatalogue = "nodie"\npauseWhenLeft = false\n').apps[0]!;
  it('is still Nod.ie: by catalogue, window class or program', () => {
    expect(alias.catalogue).toBe('nodie');
    expect(isAssistant(alias)).toBe(true);
    expect(isAssistant({ id: 'helper', wmClass: 'Nodie' })).toBe(true);
    expect(isAssistant({ id: 'helper', command: ['/home/someone/.local/bin/nodie-desktop', '--tv'] })).toBe(true);
    expect(isAssistant({ id: 'tidal', catalogue: 'tidal', wmClass: 'sofa-tidal', command: ['/usr/bin/edge'] })).toBe(false);
  });
  it('is never kept playing, offered the toggle, or swept', async () => {
    expect(keepsPlaying(alias)).toBe(false);
    expect(keepPlayingOffered(alias, true)).toBe(false);
    const { bg, players } = setup([TIDAL, { ...alias, type: 'desktop' }], { tidal: 'Playing', assistant: 'Playing' });
    await bg.left(alias as never);
    expect(bg.appId).toBeNull();
    await bg.left(TIDAL as never);
    expect(players.calls).toEqual([]);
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
