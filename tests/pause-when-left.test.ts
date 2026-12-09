import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppManager } from '../src/main/apps';
import { CATALOGUE } from '../src/main/catalogue';
import { parseConfig, resolveCatalogueApp, SEED_CONFIG, type ResolvedApp } from '../src/main/config';
import { homePauseLine, pauseKeyBeforeHome } from '../src/main/home-pause';
import { MediaHold } from '../src/main/media-hold';
import { mediaCommand } from '../src/main/media-command';
import { transportTarget } from '../src/main/kept-music';
import { FakeMediaController, FakePlaybackController } from '../src/main/mpris';
import { FakeWindowManager } from '../src/main/windows';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const KEPT = { paused: false, reason: 'pauseWhenLeft = false', kept: true };

/** An AppManager over `apps`, with every app's window already open (class → window id). */
function manager(apps: ResolvedApp[], windows: Record<string, string>) {
  const wm = new FakeWindowManager();
  for (const [cls, id] of Object.entries(windows)) wm.windows.set(cls, [id]);
  const media = new FakeMediaController();
  const lines: string[] = [];
  const mgr = new AppManager(apps, wm, {
    dataDir: '/d', browserFor: () => ({ id: 'edge', binary: '/usr/bin/microsoft-edge-stable' }),
    spawner: () => ({ pid: 1, kill: vi.fn(), once: vi.fn(), unref: vi.fn() }) as never,
    isExecutable: () => true,
    flatpakInstalled: async () => true,
    media,
    log: (line) => lines.push(line),
  });
  const open = async (id: string) => {
    const result = mgr.open(id);
    await vi.advanceTimersByTimeAsync(500);
    return result;
  };
  return { mgr, media, lines, open };
}

const seedApps = () => parseConfig(SEED_CONFIG).apps;
const WINDOWS = { 'sofa-tidal': '11', 'sofa-youtube': '22', 'sofa-netflix': '33', nodie: '44' };

describe('pauseWhenLeft: catalogue defaults', () => {
  it('keeps music playing and pauses films and spoken word', () => {
    expect(CATALOGUE.tidal?.pauseWhenLeft).toBe(false);
    expect(CATALOGUE.spotify?.pauseWhenLeft).toBe(false);
    for (const id of ['netflix', 'prime', 'youtube', 'disney', 'iplayer', 'channel4', 'audible', 'fountain', 'jellyfin', 'nodie']) {
      expect(CATALOGUE[id]?.pauseWhenLeft, id).toBeUndefined();
      expect(resolveCatalogueApp(id)?.pauseWhenLeft ?? true, id).toBe(true);
    }
    expect(resolveCatalogueApp('tidal')?.pauseWhenLeft).toBe(false);
    expect(resolveCatalogueApp('spotify')?.pauseWhenLeft).toBe(false);
    expect(seedApps().find((a) => a.id === 'tidal')?.pauseWhenLeft).toBe(false);
  });
});

describe('pauseWhenLeft: config overrides the catalogue', () => {
  it('true makes TIDAL pause, false keeps Netflix playing', () => {
    const c = parseConfig('[[apps]]\nid="tidal"\ncatalogue="tidal"\npauseWhenLeft=true\n[[apps]]\nid="netflix"\ncatalogue="netflix"\npauseWhenLeft=false');
    expect(c.apps.find((a) => a.id === 'tidal')?.pauseWhenLeft).toBe(true);
    expect(c.apps.find((a) => a.id === 'netflix')?.pauseWhenLeft).toBe(false);
  });
  it('requires a boolean', () => {
    expect(() => parseConfig('[[apps]]\nid="tidal"\ncatalogue="tidal"\npauseWhenLeft="no"')).toThrow();
  });
});

describe('pauseWhenLeft: AppManager.pause', () => {
  it('switching apps leaves TIDAL playing, and logs why', async () => {
    const { media, lines, open } = manager(seedApps(), WINDOWS);
    await open('tidal');
    await open('youtube');
    expect(media.paused).toEqual([]);
    expect(lines).toContain('Open: TIDAL keeps playing (pauseWhenLeft = false)');
  });

  it('switching to Nod.ie leaves TIDAL playing', async () => {
    const { media, open } = manager(seedApps(), WINDOWS);
    await open('tidal');
    await open('nodie');
    expect(media.paused).toEqual([]);
  });

  it('still pauses other apps by default when you switch', async () => {
    const { media, open } = manager(seedApps(), WINDOWS);
    await open('youtube');
    await open('tidal');
    expect(media.paused.map((p) => p.windowId)).toEqual(['22']);
  });

  it('Home and screen-in-screen (both call pause(id)) leave TIDAL playing and say so', async () => {
    const { mgr, media } = manager(seedApps(), WINDOWS);
    expect(await mgr.pause('tidal')).toEqual(KEPT);
    expect(media.paused).toEqual([]);
    expect(homePauseLine('TIDAL', await mgr.pause('tidal'))).toBe('Home: TIDAL keeps playing (pauseWhenLeft = false)');
    // A video is still paused by Home and screen-in-screen.
    expect(await mgr.pause('youtube')).toMatchObject({ paused: true });
    expect(media.paused.map((p) => p.windowId)).toEqual(['22']);
  });

  it('follows a config override both ways', async () => {
    const apps = parseConfig('[[apps]]\nid="tidal"\ncatalogue="tidal"\npauseWhenLeft=true\n[[apps]]\nid="netflix"\ncatalogue="netflix"\npauseWhenLeft=false\n[[apps]]\nid="youtube"\ncatalogue="youtube"').apps;
    const { mgr, media, open } = manager(apps, WINDOWS);
    await open('tidal');
    await open('youtube');
    expect(media.paused.map((p) => p.windowId)).toEqual(['11']); // TIDAL set to pause: paused
    expect(await mgr.pause('netflix')).toEqual(KEPT);             // Netflix set to keep playing
    expect(media.paused).toHaveLength(1);
  });
});

describe('pauseWhenLeft: pause key before Home', () => {
  it('sends no pause key to an app set to keep playing', async () => {
    const send = vi.fn(async () => true);
    await pauseKeyBeforeHome({ name: 'Netflix', hotkeys: { pause: 'ctrl+shift+F7' }, pauseWhenLeft: false }, send, 700, () => undefined);
    expect(send).not.toHaveBeenCalled();
    await pauseKeyBeforeHome({ name: 'Netflix', hotkeys: { pause: 'ctrl+shift+F7' }, pauseWhenLeft: true }, send, 700, () => undefined);
    expect(send).toHaveBeenCalledWith('ctrl+shift+F7');
  });
});

describe('pauseWhenLeft: games and cameras are unaffected', () => {
  it('a game set to keep playing is still left alone, and a camera is still paused', async () => {
    const base = seedApps().find((a) => a.id === 'youtube')!;
    const game = { ...base, id: 'game', name: 'Game', wmClass: 'game', group: 'games' as const, pauseWhenLeft: false };
    const camera = { ...base, id: 'door', name: 'Door', type: 'camera' as const, wmClass: 'sofa-camera', pauseWhenLeft: false };
    const managed = { open: vi.fn(async () => ''), close: vi.fn(async () => true), pause: vi.fn(async () => undefined) };
    const wm = new FakeWindowManager();
    wm.windows.set('game', ['55']);
    const media = new FakeMediaController();
    const mgr = new AppManager([game, camera], wm, { dataDir: '/d', isExecutable: () => true, media, managed });
    expect(await mgr.pause('game')).toBeNull();
    expect(await mgr.pause('door')).toEqual({ paused: true, player: 'camera', confirmed: true });
    expect(managed.pause).toHaveBeenCalledOnce();
    expect(media.paused).toEqual([]);
    // Neither counts as music behind.
    expect(await mgr.keptWindows()).toEqual([]);
  });
});

describe('pauseWhenLeft: the "keeps playing" line', () => {
  it('is logged only for an app set to keep playing', async () => {
    const { lines, open } = manager(seedApps(), WINDOWS);
    await open('youtube');
    await open('netflix');
    await open('tidal');
    expect(lines.filter((l) => l.includes('keeps playing'))).toEqual([]);
    expect(homePauseLine('YouTube', { paused: true, player: 'x', confirmed: true })).toBe('Home: paused YouTube');
  });
});

describe('AppManager.keptWindows', () => {
  it('lists running kept apps with their first window, in config order', async () => {
    const { mgr } = manager(seedApps(), WINDOWS);
    expect((await mgr.keptWindows()).map((k) => [k.app.id, k.windowId])).toEqual([['tidal', '11']]);
    const none = manager(seedApps(), { 'sofa-youtube': '22' });
    expect(await none.mgr.keptWindows()).toEqual([]); // TIDAL not running
  });
});

// ---- the voice hold, transport and "pause the music" reach music behind --------------------

const TIDAL_PLAYER = 'org.mpris.MediaPlayer2.chromium.instance11';
const YOUTUBE_PLAYER = 'org.mpris.MediaPlayer2.chromium.instance22';
const NETFLIX_PLAYER = 'org.mpris.MediaPlayer2.chromium.instance33';
const app = (id: string) => (id === 'nodie' ? resolveCatalogueApp('nodie')! : resolveCatalogueApp(id)!);

/** Real MediaHold and a fake session bus: TIDAL in window 11, YouTube in 22, Netflix in 33, Nod.ie in 44. */
function voice(front: string | null, tidal: 'Playing' | 'Paused' = 'Playing') {
  const players = new FakePlaybackController();
  players.windows.set('11', TIDAL_PLAYER).set('22', YOUTUBE_PLAYER).set('33', NETFLIX_PLAYER);
  players.status.set(TIDAL_PLAYER, tidal).set(YOUTUBE_PLAYER, 'Playing').set(NETFLIX_PLAYER, 'Paused');
  const windowOf: Record<string, string> = { tidal: '11', youtube: '22', netflix: '33', nodie: '44' };
  const state = { front: front ? { app: app(front), windowId: windowOf[front]! } : null as { app: ResolvedApp; windowId: string } | null };
  const lines: string[] = [];
  const background = async () => [{ app: app('tidal'), windowId: '11' }];
  const routes = {
    front: async () => state.front,
    players,
    sendKeys: async () => true,
    keyReport: async (_windowId: string, send: () => Promise<boolean>) => ({ sent: await send(), report: null }),
    background,
    log: (line: string) => lines.push(line),
  };
  return { hold: new MediaHold(routes), players, state, lines, routes };
}

describe('pauseWhenLeft: the voice hold pauses music behind', () => {
  it.each([
    ['Home', null],
    ['Nod.ie', 'nodie'],
    ['YouTube', 'youtube'],
  ])('with %s in front: TIDAL is paused during the ask and plays again after', async (_name, front) => {
    const { hold, players, lines } = voice(front);
    const held = await hold.hold();
    expect(held.behind).toEqual([{ appId: 'tidal', windowId: '11', route: 'mpris', player: TIDAL_PLAYER }]);
    expect(players.status.get(TIDAL_PLAYER)).toBe('Paused');
    expect(hold.heldBehind).toHaveLength(1);
    if (front === 'youtube') {
      expect(held).toMatchObject({ held: true, media: { appId: 'youtube' } });
      expect(players.status.get(YOUTUBE_PLAYER)).toBe('Paused');
    }
    const released = await hold.release();
    expect(released.behind).toEqual([{ resumed: true, media: { appId: 'tidal', windowId: '11', route: 'mpris', player: TIDAL_PLAYER } }]);
    expect(players.status.get(TIDAL_PLAYER)).toBe('Playing');
    if (front === 'youtube') expect(players.status.get(YOUTUBE_PLAYER)).toBe('Playing');
    expect(hold.heldBehind).toEqual([]);
    expect(lines).toContain('Hold: paused tidal behind (mpris)');
    expect(lines).toContain('Hold: resumed tidal behind (mpris)');
  });

  it('never holds or resumes TIDAL that was already paused', async () => {
    const { hold, players } = voice(null, 'Paused');
    expect(await hold.hold()).toEqual({ held: false, reason: 'nothing-in-front' });
    expect(await hold.release()).toEqual({ resumed: false, reason: 'nothing-held' });
    expect(players.status.get(TIDAL_PLAYER)).toBe('Paused');
    expect(players.calls).toEqual([]);
  });

  it('leaves TIDAL paused when the viewer acted (release without resume, as after "wake")', async () => {
    const { hold, players } = voice('nodie');
    await hold.hold();
    expect((await hold.release({ resume: false })).behind).toEqual([{ resumed: false, reason: 'not-asked' }]);
    expect(players.status.get(TIDAL_PLAYER)).toBe('Paused');
  });

  it('does not play TIDAL again if the viewer already did', async () => {
    const { hold, players } = voice(null);
    await hold.hold();
    players.status.set(TIDAL_PLAYER, 'Playing'); // pressed Play during the ask
    expect((await hold.release()).behind).toEqual([{ resumed: false, reason: 'no-longer-paused' }]);
    expect(players.calls).toEqual([`Pause ${TIDAL_PLAYER}`]);
  });

  it('a second hold keeps the first, music behind included', async () => {
    const { hold, players } = voice(null);
    const first = await hold.hold();
    expect(await hold.hold()).toBe(first);
    expect(players.calls).toEqual([`Pause ${TIDAL_PLAYER}`]);
  });

  it('with TIDAL itself in front, pauses it once, as the app in front', async () => {
    const { hold, players } = voice('tidal');
    const held = await hold.hold();
    expect(held).toMatchObject({ held: true, media: { appId: 'tidal' } });
    expect(held.behind).toBeUndefined();
    expect(players.calls).toEqual([`Pause ${TIDAL_PLAYER}`]);
  });
});

describe('pauseWhenLeft: "pause" and "play" over local control reach music behind', () => {
  it.each([['Home', null], ['Nod.ie', 'nodie']])('with %s in front, pauses and plays TIDAL', async (_name, front) => {
    const { players, routes } = voice(front);
    expect(await mediaCommand('pause', routes)).toBe('ok');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Paused');
    expect(await mediaCommand('play', routes)).toBe('ok');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Playing');
  });

  it('answers as before when there is no music behind', async () => {
    const { routes } = voice(null);
    const none = { ...routes, background: async () => [] };
    expect(await mediaCommand('pause', none)).toBe('no_base');
    const nodie = voice('nodie').routes;
    expect(await mediaCommand('pause', { ...nodie, background: async () => [] })).toBe('invalid');
  });

  it('still controls a media app in front, not the music behind', async () => {
    const { players, routes } = voice('youtube');
    expect(await mediaCommand('pause', routes)).toBe('ok');
    expect(players.status.get(YOUTUBE_PLAYER)).toBe('Paused');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Playing');
  });

  it('while the voice bar holds TIDAL: "pause" keeps it paused, "play" lets the hold go', async () => {
    const { hold, players, routes } = voice(null);
    await hold.hold();
    expect(await mediaCommand('pause', { ...routes, hold })).toBe('ok');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Paused');
    expect(await mediaCommand('play', { ...routes, hold })).toBe('ok');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Playing');
    expect(hold.heldBehind).toEqual([]);
  });
});

describe('pauseWhenLeft: the remote\'s player buttons on Home', () => {
  const kept = [{ app: app('tidal'), windowId: '11' }];
  it('go to TIDAL when the last app is not playing and TIDAL is', async () => {
    const { players } = voice(null);
    const netflix = { app: app('netflix'), windowId: '33' };   // paused
    expect(await transportTarget(netflix, kept, players)).toEqual(kept[0]);
    expect(await transportTarget(null, kept, players)).toEqual(kept[0]);
  });
  it('stay with the last app when it is playing, or when nothing is', async () => {
    const { players } = voice(null);
    const youtube = { app: app('youtube'), windowId: '22' };   // playing
    expect(await transportTarget(youtube, kept, players)).toEqual(youtube);
    players.status.set(TIDAL_PLAYER, 'Paused');
    const netflix = { app: app('netflix'), windowId: '33' };
    expect(await transportTarget(netflix, kept, players)).toEqual(netflix);
    expect(await transportTarget(null, kept, players)).toBeNull();
  });
});
