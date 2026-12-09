import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppManager } from '../src/main/apps';
import { CATALOGUE } from '../src/main/catalogue';
import { parseConfig, resolveCatalogueApp, SEED_CONFIG, type ResolvedApp } from '../src/main/config';
import { homePauseLine, pauseKeyBeforeHome } from '../src/main/home-pause';
import { MediaHold } from '../src/main/media-hold';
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
    for (const id of ['netflix', 'prime', 'youtube', 'disney', 'iplayer', 'audible', 'fountain', 'jellyfin', 'nodie']) {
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

describe('pauseWhenLeft: the voice hold is separate', () => {
  it('still pauses TIDAL while you talk to Nod.ie', async () => {
    vi.useRealTimers();
    const tidal = resolveCatalogueApp('tidal')!;
    expect(tidal.pauseWhenLeft).toBe(false);
    const player = 'org.mpris.MediaPlayer2.chromium.instance100';
    const players = new FakePlaybackController();
    players.windows.set('11', player);
    players.status.set(player, 'Playing');
    const hold = new MediaHold({
      front: async () => ({ app: tidal, windowId: '11' }),
      players,
      sendKeys: async () => true,
      keyReport: async (_windowId, send) => ({ sent: await send(), report: null }),
      log: () => undefined,
    });
    expect(await hold.hold()).toMatchObject({ held: true, media: { appId: 'tidal', route: 'mpris' } });
    expect(players.status.get(player)).toBe('Paused');
  });
});
