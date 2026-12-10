import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppManager } from '../src/main/apps';
import { CATALOGUE } from '../src/main/catalogue';
import { parseConfig, resolveCatalogueApp, SEED_CONFIG, type ResolvedApp } from '../src/main/config';
import { homePauseLine, pauseKeyBeforeHome } from '../src/main/home-pause';
import { MediaHold } from '../src/main/media-hold';
import { mediaCommand } from '../src/main/media-command';
import { MusicButtons } from '../src/main/kept-music';
import { BackgroundPlayer } from '../src/main/background-player';
import { MediaQueue } from '../src/main/media-queue';
import { WindowHandoff } from '../src/main/window-handoff';
import type { OpenOptions } from '../src/main/apps';
import { keepsRunning, listedForClosing, needsConfirmation } from '../src/main/close-apps';
import { validateAppId, validatePauseWhenLeft } from '../src/main/config-writer';
import { isAssistant } from '../src/main/assistant';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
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
    locked: async () => false,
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

describe('pauseWhenLeft: more "pause" and "play" with an app in front', () => {
  it('a game in front: pause and play go to TIDAL', async () => {
    const { players, routes, state } = voice(null);
    state.front = { app: { ...app('youtube'), id: 'game', name: 'Game', group: 'games' as const }, windowId: '55' };
    expect(await mediaCommand('pause', routes)).toBe('ok');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Paused');
    expect(await mediaCommand('play', routes)).toBe('ok');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Playing');
    // With no music behind, a game is still no player.
    expect(await mediaCommand('pause', { ...routes, background: async () => [] })).toBe('invalid');
  });

  it('a camera, or an app with no player and no keys, in front: TIDAL takes it', async () => {
    const { players, routes, state } = voice(null);
    state.front = { app: { ...app('youtube'), id: 'door', type: 'camera' }, windowId: '66' };
    expect(await mediaCommand('pause', routes)).toBe('ok');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Paused');
    state.front = { app: app('youtube'), windowId: '77' }; // a window with no player
    expect(await mediaCommand('play', routes)).toBe('ok');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Playing');
  });

  it('YouTube paused in front, TIDAL playing: "pause" pauses TIDAL, "play" plays YouTube', async () => {
    const { players, routes } = voice('youtube');
    players.status.set(YOUTUBE_PLAYER, 'Paused');
    expect(await mediaCommand('pause', routes)).toBe('ok');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Paused');
    expect(players.status.get(YOUTUBE_PLAYER)).toBe('Paused');
    expect(await mediaCommand('play', routes)).toBe('ok');
    expect(players.status.get(YOUTUBE_PLAYER)).toBe('Playing'); // the video in front had something paused
    expect(players.status.get(TIDAL_PLAYER)).toBe('Paused');
  });

  it('YouTube stopped in front, TIDAL paused: "play" plays TIDAL; YouTube playing: "already playing", no second soundtrack', async () => {
    const { players, routes } = voice('youtube', 'Paused');
    players.status.set(YOUTUBE_PLAYER, 'Stopped');
    expect(await mediaCommand('play', routes)).toBe('ok');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Playing');
    players.status.set(TIDAL_PLAYER, 'Paused').set(YOUTUBE_PLAYER, 'Playing');
    expect(await mediaCommand('play', routes)).toBe('ok');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Paused');
  });

  it('YouTube playing in front stays the one "pause" pauses', async () => {
    const { players, routes } = voice('youtube');
    expect(await mediaCommand('pause', routes)).toBe('ok');
    expect(players.status.get(YOUTUBE_PLAYER)).toBe('Paused');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Playing');
  });

  it('"pause" on Home with TIDAL already paused (not held) answers ok and sends nothing', async () => {
    const { players, routes } = voice(null, 'Paused');
    expect(await mediaCommand('pause', routes)).toBe('ok');
    expect(players.calls).toEqual([]);
  });
});

describe('pauseWhenLeft: the voice hold, in detail', () => {
  it('pauses the music behind while the app in front is still being paused', async () => {
    const { players, routes, state } = voice(null);
    state.front = { app: app('netflix'), windowId: '33' };  // the key route: waits for the extension's answer
    let answer!: (r: { sent: boolean; report: 'paused' }) => void;
    const hold = new MediaHold({ ...routes, keyReport: () => new Promise((resolve) => { answer = resolve; }) });
    const result = hold.hold();
    for (let i = 0; i < 20 && players.status.get(TIDAL_PLAYER) !== 'Paused'; i++) await Promise.resolve();
    expect(players.status.get(TIDAL_PLAYER)).toBe('Paused'); // before Netflix has answered
    answer({ sent: true, report: 'paused' });
    expect(await result).toEqual({ held: true, media: { appId: 'netflix', windowId: '33', route: 'key', resumeKey: app('netflix').hotkeys.resume }, behind: [{ appId: 'tidal', windowId: '11', route: 'mpris', player: TIDAL_PLAYER }] });
  });

  it('holds music whose Pause was not seen to take, and plays it only if it is Paused at release', async () => {
    const { hold, players, lines } = voice(null);
    players.ignores.add(TIDAL_PLAYER);                      // takes Pause late, or not at all
    expect((await hold.hold()).behind).toHaveLength(1);
    expect(lines).toContain('Hold: tidal behind: Pause sent, not yet seen to take');
    expect((await hold.release()).behind).toEqual([{ resumed: false, reason: 'no-longer-paused' }]); // still playing: nothing sent
    expect(players.calls).toEqual([`Pause ${TIDAL_PLAYER}`]);

    const late = voice(null);
    late.players.ignores.add(TIDAL_PLAYER);
    await late.hold.hold();
    late.players.ignores.delete(TIDAL_PLAYER);
    late.players.status.set(TIDAL_PLAYER, 'Paused');       // the Pause took after all
    expect((await late.hold.release()).behind).toMatchObject([{ resumed: true }]);
    expect(late.players.status.get(TIDAL_PLAYER)).toBe('Playing');
  });

  it('resumeBehind decides for the music on its own; the app in front keeps `resume`', async () => {
    const { hold, players } = voice('youtube');
    await hold.hold();
    const released = await hold.release({ resume: false, resumeBehind: true });
    expect(released).toMatchObject({ resumed: false, reason: 'not-asked', behind: [{ resumed: true }] });
    expect(players.status.get(YOUTUBE_PLAYER)).toBe('Paused');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Playing');
    players.status.set(YOUTUBE_PLAYER, 'Playing');
    await hold.hold();
    expect((await hold.release({ resume: true, resumeBehind: false })).behind).toEqual([{ resumed: false, reason: 'not-asked' }]);
    expect(players.status.get(YOUTUBE_PLAYER)).toBe('Playing');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Paused');
  });

  it('never takes the app in front for music behind, even when it keeps playing', async () => {
    const { routes, players } = voice('tidal');
    const hold = new MediaHold({ ...routes, background: async () => [{ app: app('tidal'), windowId: '11' }, { app: app('spotify'), windowId: '12' }] });
    players.windows.set('12', 'org.mpris.MediaPlayer2.chromium.instance12');
    players.status.set('org.mpris.MediaPlayer2.chromium.instance12', 'Playing');
    const held = await hold.hold();
    expect(held).toMatchObject({ held: true, media: { appId: 'tidal' } });
    expect(held.behind?.map((m) => m.appId)).toEqual(['spotify']);
  });

  it('leaves the app in front to the front rules, even if its playing window is listed behind', async () => {
    const { routes, players } = voice(null);
    const hold = new MediaHold({ ...routes, front: async () => ({ app: app('tidal'), windowId: '13' }) }); // a TIDAL window with no player
    expect(await hold.hold()).toEqual({ held: false, reason: 'no-player' });
    expect(players.status.get(TIDAL_PLAYER)).toBe('Playing');
  });
});

/** Real MusicButtons over a fake bus; `press` sends a button the way onTransport does, toggling the player. */
function buttons(lastPlaying = false) {
  const { players } = voice(null);
  players.status.set(YOUTUBE_PLAYER, lastPlaying ? 'Playing' : 'Paused');
  const classes: Record<string, string> = { '11': 'tidal', '22': 'youtube', '33': 'netflix', '44': 'nodie' };
  const state = { switches: 0 };
  const mb = new MusicButtons({
    players,
    appForWindow: async (w) => (w && classes[w] ? app(classes[w]!) : null),
    keptWindows: async () => [{ app: app('tidal'), windowId: '11' }],
    switches: () => state.switches,
  });
  const press = async (windowId: string | null, onHome = true) => {
    const target = await mb.windowFor(windowId, onHome);
    const player = target ? players.windows.get(target) : undefined;
    if (player) players.status.set(player, players.status.get(player) === 'Playing' ? 'Paused' : 'Playing');
    return target;
  };
  return { players, state, press };
}

describe('pauseWhenLeft: the remote\'s player buttons on Home and with Nod.ie in front', () => {
  it('a second Play/Pause plays again the music the first paused', async () => {
    const { players, press } = buttons();
    expect(await press('22')).toBe('11');            // YouTube paused, TIDAL playing: TIDAL
    expect(players.status.get(TIDAL_PLAYER)).toBe('Paused');
    expect(await press('22')).toBe('11');            // nothing playing: the music it paused
    expect(players.status.get(TIDAL_PLAYER)).toBe('Playing');
    expect(await press('22')).toBe('11');
    expect(players.status.get(YOUTUBE_PLAYER)).toBe('Paused');
  });

  it('forgets that music once an app is opened or switched to', async () => {
    const { state, press } = buttons();
    expect(await press('22')).toBe('11');
    state.switches++;
    expect(await press('22')).toBe('22');            // back to the last app
  });

  it('the last app keeps the buttons while it plays, and then forgets the music', async () => {
    const { players, press } = buttons(true);
    expect(await press('22')).toBe('22');            // YouTube playing: paused
    expect(await press('22')).toBe('11');            // now TIDAL is the one playing: paused
    expect(await press('22')).toBe('11');            // remembered: played again
    expect(await press('22')).toBe('11');            // playing: paused, still remembered
    players.status.set(YOUTUBE_PLAYER, 'Playing');
    expect(await press('22')).toBe('22');            // YouTube playing again: it gets the button (paused)
    expect(players.status.get(TIDAL_PLAYER)).toBe('Paused');
    expect(await press('22')).toBe('22');            // the music was forgotten when YouTube was picked
  });

  it('with Nod.ie in front, by the same rule; anywhere else, unchanged', async () => {
    const { players, press } = buttons();
    expect(await press('44', false)).toBe('11');
    expect(await press('44', false)).toBe('11');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Playing');
    expect(await press('33', false)).toBe('33');      // Netflix in front: the buttons are its own
    expect(await press(null)).toBe('11');             // Home with no last app
  });
});

// ---- the index.ts wiring, run for real with its ports stubbed ----------------------------------

const indexSource = ts.createSourceFile('index.ts', readFileSync('src/main/index.ts', 'utf8'), ts.ScriptTarget.Latest, true);
function fromIndex(name: string, ports: Record<string, unknown>) {
  const node = indexSource.statements.find((n) =>
    (ts.isFunctionDeclaration(n) && n.name?.text === name) ||
    (ts.isVariableStatement(n) && n.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name)))!;
  const js = ts.transpileModule(node.getText(indexSource), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(ports), `${js}; return ${name};`)(...Object.values(ports));
}


/** Several top-level statements of index.ts, run together with their ports stubbed. */
function fromIndexMany<T extends Record<string, unknown>>(names: string[], ports: Record<string, unknown>): T {
  const js = names.map((name) => {
    const node = indexSource.statements.find((n) =>
      (ts.isFunctionDeclaration(n) && n.name?.text === name) ||
      (ts.isVariableStatement(n) && n.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name)))!;
    return ts.transpileModule(node.getText(indexSource), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  }).join('\n');
  return new Function(...Object.keys(ports), `${js}; return { ${names.join(', ')} };`)(...Object.values(ports));
}

describe('pauseWhenLeft: index.ts wiring', () => {
  it('mediaRoutes.background is the running kept apps, so the real hold pauses TIDAL behind Home', async () => {
    const { mgr } = manager(seedApps(), WINDOWS);
    const routes = fromIndex('mediaRoutes', {
      launcherInFront: () => true, wm: {}, apps: mgr, GdbusMediaController: class {}, sendKeysToApp: vi.fn(),
      pauseReportWatcher: () => vi.fn(), windowTitle: vi.fn(), presenceLocked: async () => false, console: { log: vi.fn() },
    });
    expect((await routes.background()).map((k: { app: { id: string }; windowId: string }) => [k.app.id, k.windowId])).toEqual([['tidal', '11']]);
    const { players } = voice(null);
    const hold = new MediaHold({ ...routes, players, log: () => undefined });
    expect((await hold.hold()).behind?.map((m) => m.appId)).toEqual(['tidal']);
    expect(players.status.get(TIDAL_PLAYER)).toBe('Paused');
  });

  /** The real backgroundPlayer (and what it counts as in front) over an AppManager with TIDAL (11) and Spotify (55). */
  function wiredBackground(options: { pip?: { state: { active: boolean; baseId?: string; insetId?: string } } } = {}) {
    const apps = parseConfig(`${SEED_CONFIG}\n[[apps]]\nid = "spotify"\ncatalogue = "spotify"\n`).apps;
    const { mgr } = manager(apps, { ...WINDOWS, 'sofa-spotify': '55' });
    const { players } = voice(null);
    const SPOTIFY_PLAYER = 'org.mpris.MediaPlayer2.spotify';
    players.windows.set('55', SPOTIFY_PLAYER);
    players.status.set(SPOTIFY_PLAYER, 'Playing');
    const sent: unknown[] = [];
    const home = { visible: false };
    const menu = { id: null as string | null };
    const pip = options.pip ?? { state: { active: false } };
    const { backgroundPlayer } = fromIndexMany<{ backgroundPlayer: BackgroundPlayer<ResolvedApp> }>(['backgroundPlayerFront', 'backgroundPlayer'], {
      BackgroundPlayer, mediaRoutes: { players }, apps: mgr, pip, playerDetails: async () => ({ title: 'Track', artist: null }),
      presenceLocked: async () => false, console: { log: vi.fn() }, isAssistant, wm: { findByClass: async () => [] },
      mediaHold: { forget: vi.fn(), stopped: vi.fn(), allow: vi.fn() }, toast: vi.fn(), menuAppId: () => menu.id,
      mediaQueue: new MediaQueue({ navigating: () => mgr.navigating, settled: () => mgr.settled() }),
      win: { isDestroyed: () => false, isVisible: () => home.visible, webContents: { send: (_c: string, v: unknown) => sent.push(v) } },
    });
    return { background: backgroundPlayer, mgr, players, SPOTIFY_PLAYER, sent, home, menu };
  }

  it('backgroundPlayer: screen-in-screen apps are in front over an app, and have been left once Home covers them', async () => {
    // A screen-in-screen pair, YouTube with Spotify as the inset; it stays active when Home is shown (pip.home keeps it).
    const { background, mgr, players, SPOTIFY_PLAYER, sent, home } = wiredBackground({ pip: { state: { active: true, baseId: 'youtube', insetId: 'spotify' } } });
    // TIDAL left for the pair: Spotify, in front as the inset, plays on.
    await background.left(mgr.get('tidal')!, mgr.generation);
    expect(background.appId).toBe('tidal');
    expect(players.status.get(SPOTIFY_PLAYER)).toBe('Playing');
    // Home: the pair is still active, but covered; Spotify has been left, playing: it is the one behind now.
    home.visible = true;
    mgr.navigate();
    await background.left(mgr.get('spotify')!, mgr.generation);
    expect(background.appId).toBe('spotify');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Paused');
    expect(players.status.get(SPOTIFY_PLAYER)).toBe('Playing');
    expect(sent.at(-1)).toEqual({ appId: 'spotify', name: 'Spotify', state: 'playing', title: 'Track', artist: null });
  });

  it('backgroundPlayer: Menu opened over Spotify while TIDAL’s leave waits: Spotify, under the Menu, is never paused', async () => {
    const { background, mgr, players, SPOTIFY_PLAYER, menu } = wiredBackground();
    const left = background.left(mgr.get('tidal')!, mgr.generation);
    // openPanel: the app under it is taken, then navigate() clears the app in front.
    menu.id = 'spotify';
    mgr.navigate();
    await left;
    expect(players.status.get(SPOTIFY_PLAYER)).toBe('Playing');
    expect(players.calls).toEqual([]);
    expect(background.appId).toBe('tidal');
  });

  /** Close apps over a real AppManager: TIDAL (window 11, process 111) and Nod.ie (window 44, process 444). */
  function wiredClose() {
    const apps = seedApps();
    const killed: number[] = [];
    const childKills: string[] = [];
    const wm = new FakeWindowManager();
    for (const [cls, id] of Object.entries(WINDOWS)) wm.windows.set(cls, [id]);
    wm.pids.set('11', 111).set('22', 222).set('33', 333).set('44', 444);
    for (const [cls, id] of Object.entries(WINDOWS)) wm.classes.set(id, cls);
    const mgr = new AppManager(apps, wm, {
      dataDir: '/d', browserFor: () => ({ id: 'edge', binary: '/usr/bin/microsoft-edge-stable' }),
      spawner: () => ({ pid: 5, kill: vi.fn((sig: string) => { childKills.push(sig); return true; }), once: vi.fn(), unref: vi.fn() }) as never,
      isExecutable: () => true, flatpakInstalled: async () => true, killPid: (pid) => { killed.push(pid); },
      programOf: async (pid) => (pid === 444 || pid === 445 ? ['nodie-desktop'] : ['microsoft-edge-stable']),
      flatpakInstances: async () => [],
    });
    const statuses: Record<string, ('Playing' | 'Paused' | 'unknown' | 'none')[]> = {};
    const menu = { id: 'netflix' as string | null };
    const ports = {
      validateAppId, listedForClosing, keepsRunning, needsConfirmation, isAssistant, toast: vi.fn(), console: { log: vi.fn() }, goHome: vi.fn(async () => undefined),
      playerStatuses: vi.fn(async (t: { app: { id: string }; windows: string[] }) => statuses[t.app.id] ?? t.windows.map(() => 'none')),
      runningApps: vi.fn(async () => []), pipStartGeneration: 0, pip: { closing: vi.fn(async () => undefined) },
      lastStates: ['tidal', 'netflix', 'nodie', 'youtube', 'assistant'].map((id) => ({ id, name: id, type: 'web', running: true, installed: true })),
      apps: mgr, panelOpen: () => true, menuAppId: () => menu.id,
    };
    type Result = { outcome: string; home: boolean; rows: unknown[]; closeToken?: string };
    const fns = fromIndexMany<{ closeRunningApp: (id: string, token: string | null) => Promise<Result>; closeBound: (id: string, confirm: { token: string | null } | 'force', from: string, list: boolean) => Promise<{ outcome: string; token?: string }> }>(['closeBound', 'closeRunningApp'], ports);
    return { ...fns, mgr, wm, killed, childKills, statuses, ports, menu, apps };
  }

  it('closeRunningApp (Menu → Close apps…): main asks first for a playing app, closes on the second OK with its token; Home only for the app under the menu; never Nod.ie', async () => {
    const { closeRunningApp, killed, statuses, ports } = wiredClose();
    statuses.tidal = ['Paused', 'Playing'];
    // TIDAL's second window plays: the first OK only asks, whatever the list showed.
    const asked = await closeRunningApp('tidal', null);
    expect(asked).toMatchObject({ outcome: 'confirm', home: false, rows: [], closeToken: expect.any(String) });
    expect(killed).toEqual([]);
    expect(ports.pip.closing).not.toHaveBeenCalled(); // backing out leaves screen-in-screen as it was
    expect(await closeRunningApp('tidal', asked.closeToken!)).toEqual({ outcome: 'closed', home: false, rows: [] });
    expect(killed).toEqual([111]);
    expect(ports.goHome).not.toHaveBeenCalled();
    // No telling whether it plays: asked first, not closed.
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

  it('closeRunningApp: the second OK confirms only the snapshot it was asked about', async () => {
    const { closeRunningApp, killed, statuses, mgr, apps, wm } = wiredClose();
    statuses.tidal = ['Playing'];
    const asked = await closeRunningApp('tidal', null);
    // Before the second OK, the id is given to another app (a config reload): asked again, nothing signalled.
    mgr.setApps(apps.map((a) => (a.id === 'tidal' ? { ...a, wmClass: 'sofa-netflix' } : a)));
    const again = await closeRunningApp('tidal', asked.closeToken!);
    expect(again.outcome).toBe('confirm');
    expect(again.closeToken).not.toBe(asked.closeToken);
    expect(killed).toEqual([]);
    // A window more since: asked again too.
    mgr.setApps(apps);
    const first = await closeRunningApp('tidal', null);
    wm.windows.set('sofa-tidal', ['11', '12']);
    wm.pids.set('12', 112);
    expect((await closeRunningApp('tidal', first.closeToken!)).outcome).toBe('confirm');
    expect(killed).toEqual([]);
  });

  it('closeRunningApp: a window whose process can’t be read is no telling, so it asks first', async () => {
    const { closeRunningApp, killed, wm } = wiredClose();
    wm.pids.delete('22');
    expect((await closeRunningApp('youtube', null)).outcome).toBe('confirm');
    expect(killed).toEqual([]);
  });

  it('closeBound: a config swap during the teardown never reaches Nod.ie; nor does a close of an app Sofa started as her', async () => {
    const { closeRunningApp, closeBound, killed, childKills, statuses, ports, mgr, apps, wm } = wiredClose();
    // A config reload during the teardown points TIDAL at Nod.ie's window: the close signals what it found, TIDAL.
    statuses.tidal = ['Paused'];
    ports.pip.closing.mockImplementationOnce(async () => {
      mgr.setApps(apps.map((a) => (a.id === 'tidal' ? { ...a, wmClass: 'nodie' } : a)));
    });
    expect((await closeRunningApp('tidal', null)).outcome).toBe('closed');
    expect(killed).toEqual([111]);
    // Resolved after such a reload: Nod.ie's window and program are found, and nothing is signalled.
    expect((await closeBound('tidal', 'force', 'Close', false)).outcome).toBe('keeps-running');
    expect(killed).toEqual([111]);
    // The panel's own Close app over Nod.ie herself still closes her, as before; Close apps never does.
    expect((await closeBound('nodie', { token: null }, 'Close apps', true)).outcome).toBe('keeps-running');
    expect((await closeBound('nodie', 'force', 'Close', false)).outcome).toBe('closed');
    expect(killed).toEqual([111, 444]);
    // An alias of Nod.ie (catalogue = "nodie") that Sofa started, whose id is then given to a film app.
    const nodie = apps.find((a) => a.id === 'nodie')!;
    mgr.setApps([...apps, { ...nodie, id: 'assistant', name: 'Assistant', catalogue: 'nodie' }]);
    wm.windows.delete('nodie');
    const pending = mgr.open('assistant');
    await vi.advanceTimersByTimeAsync(0);
    wm.windows.set('nodie', ['45']);
    wm.pids.set('45', 445);
    await vi.advanceTimersByTimeAsync(500);
    expect((await pending).ok).toBe(true);
    const netflix = apps.find((a) => a.id === 'netflix')!;
    mgr.setApps([...apps, { ...netflix, id: 'assistant', name: 'Movie', wmClass: 'sofa-movie' }]);
    wm.windows.set('sofa-movie', ['46']);
    wm.pids.set('46', 446);
    expect((await closeRunningApp('assistant', null)).outcome).toBe('keeps-running');
    expect(childKills).toEqual([]);
    expect(killed).toEqual([111, 444]);
  });

  it('closeBound: every window counts, minimised ones too, for the playback check and the signal', async () => {
    const { closeBound, killed, mgr, ports } = wiredClose();
    // YouTube has a visible window (22) and a minimised one (23, its own process) that plays.
    const wm = (mgr as unknown as { wm: FakeWindowManager }).wm;
    wm.hidden.set('sofa-youtube', [{ id: '23', mapped: false, managed: true, states: ['HIDDEN'] }]);
    wm.pids.set('23', 223);
    ports.playerStatuses.mockImplementation(async (t: { windows: string[] }) => t.windows.map((w) => (w === '23' ? 'Playing' : 'Paused')));
    const asked = await closeBound('youtube', { token: null }, 'Close apps', true);
    expect(asked.outcome).toBe('confirm');
    expect((await closeBound('youtube', { token: asked.token! }, 'Close apps', true)).outcome).toBe('closed');
    expect(killed.sort()).toEqual([222, 223]);
  });

  it('closeBound: playback read twice, every window at once: one that starts while its siblings are read asks first', async () => {
    const { closeBound, killed, ports } = wiredClose();
    let reads = 0;
    ports.playerStatuses.mockImplementation(async (t: { windows: string[] }) => t.windows.map(() => (reads++ === 0 ? 'Paused' : 'Playing')));
    expect((await closeBound('netflix', { token: null }, 'Close apps', true)).outcome).toBe('confirm');
    expect(killed).toEqual([]);
  });

  it('playerStatuses: every window of the close target; a player that can’t be found or read is unknown', async () => {
    const players = {
      playerForWindow: async (w: string) => { if (w === '3') throw new Error('ListNames failed'); return w === '1' ? 'org.mpris.MediaPlayer2.a' : w === '2' ? 'org.mpris.MediaPlayer2.b' : null; },
      playbackStatus: async (p: string) => (p.endsWith('.a') ? 'Paused' : null),
    };
    const playerStatuses = fromIndex('playerStatuses', { DEMO: false, mediaRoutes: { players } });
    expect(await playerStatuses({ app: { wmClass: 'x' }, windows: ['1', '2', '3', '4'] })).toEqual(['Paused', 'unknown', 'unknown', 'none']);
  });

  it('setKeepPlaying: applies to the app Sofa holds before the write; a failed write puts it back; only for the app under the menu, taken at once', async () => {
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
    const setKeepPlaying = fromIndex('setKeepPlaying', ports);
    // The menu moves on right after the press: the app under it was taken before anything was awaited.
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

  /** onTransport (and its dispatch) over the real background rule, MusicButtons and an AppManager. */
  function wiredTransport(options: { pip?: { pinned?: boolean; state: Record<string, unknown> } } = {}) {
    const apps = parseConfig(`${SEED_CONFIG}\n[[apps]]\nid = "spotify"\ncatalogue = "spotify"\n`).apps;
    const windows: Record<string, string> = { ...WINDOWS, 'sofa-spotify': '55' };
    const { mgr } = manager(apps, windows);
    const fakeWm = (mgr as unknown as { wm: FakeWindowManager }).wm;
    const { players } = voice(null);
    const SPOTIFY_PLAYER = 'org.mpris.MediaPlayer2.spotify';
    players.windows.set('55', SPOTIFY_PLAYER);
    players.status.set(SPOTIFY_PLAYER, 'Paused');
    const controlWindow = vi.fn(async () => true);
    const home = { inFront: true, active: null as string | null };
    const musicButtons = new MusicButtons({ players, appForWindow: (w) => mgr.appForWindow(w), keptWindows: () => mgr.keptWindows(), switches: () => mgr.switches, windowsOf: (a) => mgr.windowsOf(a.wmClass) });
    const backgroundPlayer = new BackgroundPlayer<ResolvedApp>({
      players, keptWindows: () => mgr.keptWindows(), inFront: () => [], frontWindows: async () => [], windowsOf: (a) => mgr.windowsOf(a.wmClass),
      generation: () => mgr.generation, navigating: () => mgr.navigating > 0, locked: async () => false, log: () => undefined,
      queue: new MediaQueue({ navigating: () => mgr.navigating, settled: () => mgr.settled() }),
    });
    const refresh = vi.spyOn(backgroundPlayer, 'refresh');
    const ports = {
      quitting: false, lastTransport: 0, pip: options.pip ?? { pinned: false, state: { active: false } }, toast: vi.fn(), panelOpen: () => false, panelReturnTo: null,
      wm: { activeWindow: async () => home.active, findByClass: (cls: string) => fakeWm.findByClass(cls) },
      apps: mgr, launcherInFront: () => home.inFront, musicButtons, mediaKeys: { desktopFallback: vi.fn(async () => undefined) }, sendKeysToApp: vi.fn(async () => true), media: { controlWindow },
      backgroundPlayer, console: { log: vi.fn() },
    };
    const { onTransport } = fromIndexMany<{ onTransport: (c: string) => Promise<void> }>(['onTransport', 'dispatchTransport'], ports);
    return { mgr, players, SPOTIFY_PLAYER, controlWindow, backgroundPlayer, refresh, onTransport, home, ports, fakeWm };
  }

  it('onTransport on Home: Play/Pause twice pauses TIDAL, then plays it again, in turn with the background rule', async () => {
    const { mgr, players, backgroundPlayer, refresh, onTransport, controlWindow } = wiredTransport();
    mgr.lastAppId = 'youtube';
    players.status.set(YOUTUBE_PLAYER, 'Paused');
    await backgroundPlayer.left(mgr.get('tidal')!, mgr.generation);
    expect(backgroundPlayer.appId).toBe('tidal');
    refresh.mockClear();
    await onTransport('PlayPause');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Paused');
    // Home's "Playing in the background" strip is read again once the player has had time to change.
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(800);
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(400); // past the repeat guard
    await onTransport('PlayPause');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Playing');
    expect(players.status.get(YOUTUBE_PLAYER)).toBe('Paused');
    expect(players.calls).toEqual([`Pause ${TIDAL_PLAYER}`, `Play ${TIDAL_PLAYER}`]);
    expect(controlWindow).not.toHaveBeenCalled(); // sent by the guarded path, not the plain command
  });

  it('onTransport on Home: remote Play overlapping strip Play never leaves two playing', async () => {
    const { mgr, players, SPOTIFY_PLAYER, backgroundPlayer, onTransport } = wiredTransport();
    await backgroundPlayer.left(mgr.get('tidal')!, mgr.generation);
    await backgroundPlayer.toggle('tidal', mgr.generation); // TIDAL paused from the strip
    mgr.lastAppId = 'spotify'; // Spotify, paused, was the last app
    // Strip Play and the remote's Play/Pause pressed together.
    await Promise.all([backgroundPlayer.toggle('tidal', mgr.generation), onTransport('PlayPause')]);
    const playing = [TIDAL_PLAYER, SPOTIFY_PLAYER].filter((p) => players.status.get(p) === 'Playing');
    expect(playing.length).toBeLessThanOrEqual(1);
    expect(players.status.get(SPOTIFY_PLAYER)).toBe('Paused');
  });

});

describe('round d: the reviewer’s replays over the index.ts wiring', () => {
  /** The real backgroundPlayer over a real AppManager and MediaQueue (as wiredBackground in the block above, which is not in scope here). */
  function wired() {
    const apps = parseConfig(`${SEED_CONFIG}\n[[apps]]\nid = "spotify"\ncatalogue = "spotify"\n`).apps;
    const { mgr } = manager(apps, { ...WINDOWS, 'sofa-spotify': '55' });
    const fakeWm = (mgr as unknown as { wm: FakeWindowManager }).wm;
    const { players } = voice(null);
    const SPOTIFY_PLAYER = 'org.mpris.MediaPlayer2.spotify';
    players.windows.set('55', SPOTIFY_PLAYER);
    players.status.set(SPOTIFY_PLAYER, 'Playing');
    const menu = { id: null as string | null };
    const { backgroundPlayer } = fromIndexMany<{ backgroundPlayer: BackgroundPlayer<ResolvedApp> }>(['backgroundPlayerFront', 'backgroundPlayer'], {
      BackgroundPlayer, mediaRoutes: { players }, apps: mgr, pip: { state: { active: false } }, playerDetails: async () => null,
      presenceLocked: async () => false, console: { log: vi.fn() }, isAssistant, wm: { findByClass: async () => [] },
      mediaHold: { forget: vi.fn(), stopped: vi.fn(), allow: vi.fn() }, toast: vi.fn(), menuAppId: () => menu.id,
      mediaQueue: new MediaQueue({ navigating: () => mgr.navigating, settled: () => mgr.settled() }),
      win: { isDestroyed: () => false, isVisible: () => true, webContents: { send: vi.fn() } },
    });
    return { background: backgroundPlayer, mgr, fakeWm, players, SPOTIFY_PLAYER, menu };
  }
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it('a leave that Spotify’s open overtakes waits for the open to settle: Spotify, now in front, is never paused', async () => {
    const { background, mgr, fakeWm, players, SPOTIFY_PLAYER } = wired();
    const lookUp = players.playerForWindow.bind(players);
    players.playerForWindow = async (windowId: string) => { await wait(60); return lookUp(windowId); };
    const activate = fakeWm.activate.bind(fakeWm);
    fakeWm.activate = async (windowId: string) => { await wait(180); return activate(windowId); };
    const left = background.left(mgr.get('tidal')!);
    await vi.advanceTimersByTimeAsync(90); // TIDAL's player found; Spotify's being looked up
    const opening = mgr.open('spotify');
    await vi.advanceTimersByTimeAsync(3000);
    expect((await opening).ok).toBe(true);
    await left;
    expect(mgr.foreground).toBe('spotify');
    expect(players.status.get(SPOTIFY_PLAYER)).toBe('Playing');
    expect(players.calls).toEqual([]);
    expect(background.appId).toBe('tidal');
  });

  it('Back from Menu: the app under it is in front again before the Menu lets go, so a waiting leave never pauses it', async () => {
    const { background, mgr, players, SPOTIFY_PLAYER, menu } = wired();
    const opened = mgr.open('spotify');
    await vi.advanceTimersByTimeAsync(500);
    await opened;
    // Menu over Spotify: the app in front is cleared, the Menu's own mark holds it.
    menu.id = 'spotify';
    mgr.navigate();
    const { hidePanel } = fromIndexMany<{ hidePanel: (reactivate: boolean) => Promise<void> }>(['hidePanel'], {
      panelReturnTo: '55', menuAppId: () => menu.id, goHome: vi.fn(), apps: mgr, windowHandoff: new WindowHandoff(),
      wm: { activate: async () => undefined }, panelPainted: async () => undefined, keyboardTarget: null, keyboardMicAllowed: false,
      panelWin: { webContents: { send: vi.fn() }, hide: () => { menu.id = null; } }, menuApp: null, resizePanel: vi.fn(), panelTransientFor: async () => undefined,
    });
    await hidePanel(true);
    expect(menu.id).toBeNull();
    expect(mgr.foreground).toBe('spotify');
    await background.left(mgr.get('tidal')!);
    expect(players.status.get(SPOTIFY_PLAYER)).toBe('Playing');
    expect(players.calls).toEqual([]);
  });

  it('strip Open: Home pressed while it waits on screen-in-screen letting go: the open is refused', async () => {
    const { mgr, fakeWm } = wired();
    const openApp = vi.fn(async (id: string, options: OpenOptions) => { await wait(400); return mgr.open(id, options); });
    const { openTile } = fromIndexMany<{ openTile: (id: string, source: string, viaPanel: boolean, expect?: number) => Promise<{ ok: boolean }> }>(['openTile', 'openTileNow'], {
      apps: mgr, console: { log: vi.fn() }, pipStartGeneration: 0, pip: { state: { active: false } }, openApp, toast: vi.fn(), hidePanel: vi.fn(), pushApps: vi.fn(),
    });
    const pressed = mgr.generation;
    const opening = openTile('tidal', 'background strip', false, pressed);
    await vi.advanceTimersByTimeAsync(220);
    mgr.beginNavigation()(); // Home pressed, and shown
    await vi.advanceTimersByTimeAsync(1000);
    expect(await opening).toEqual({ ok: false });
    expect(fakeWm.activated).toEqual([]);
    expect(mgr.navigating).toBe(0);
    // Pressed before Home, asked for after it: refused at once.
    expect(await openTile('tidal', 'background strip', false, pressed)).toEqual({ ok: false });
    expect(openApp).toHaveBeenCalledTimes(1);
  });
});

describe('round d: the remote on Home, over the real dispatch', () => {
  function transport(pipState?: Record<string, unknown>) {
    const apps = parseConfig(`${SEED_CONFIG}\n[[apps]]\nid = "spotify"\ncatalogue = "spotify"\n`).apps;
    const { mgr } = manager(apps, { ...WINDOWS, 'sofa-spotify': '55' });
    const fakeWm = (mgr as unknown as { wm: FakeWindowManager }).wm;
    const { players } = voice(null);
    const SPOTIFY_PLAYER = 'org.mpris.MediaPlayer2.spotify';
    players.windows.set('55', SPOTIFY_PLAYER);
    players.status.set(SPOTIFY_PLAYER, 'Paused');
    const controlWindow = vi.fn(async () => true);
    const home = { inFront: true, active: null as string | null };
    const musicButtons = new MusicButtons({ players, appForWindow: (w) => mgr.appForWindow(w), keptWindows: () => mgr.keptWindows(), switches: () => mgr.switches, windowsOf: (a) => mgr.windowsOf(a.wmClass) });
    const backgroundPlayer = new BackgroundPlayer<ResolvedApp>({
      players, keptWindows: () => mgr.keptWindows(), inFront: () => [], frontWindows: async () => [], windowsOf: (a) => mgr.windowsOf(a.wmClass),
      generation: () => mgr.generation, navigating: () => mgr.navigating > 0, locked: async () => false, log: () => undefined,
      queue: new MediaQueue({ navigating: () => mgr.navigating, settled: () => mgr.settled() }),
    });
    const ports = {
      quitting: false, lastTransport: 0, pip: pipState ? { pinned: !!pipState.pinned, state: pipState } : { pinned: false, state: { active: false } }, toast: vi.fn(), panelOpen: () => false, panelReturnTo: null,
      wm: { activeWindow: async () => home.active, findByClass: (cls: string) => fakeWm.findByClass(cls) },
      apps: mgr, launcherInFront: () => home.inFront, musicButtons, mediaKeys: { desktopFallback: vi.fn(async () => undefined) }, sendKeysToApp: vi.fn(async () => true), media: { controlWindow },
      backgroundPlayer, console: { log: vi.fn() },
    };
    const { onTransport } = fromIndexMany<{ onTransport: (c: string) => Promise<void> }>(['onTransport', 'dispatchTransport'], ports);
    return { mgr, fakeWm, players, SPOTIFY_PLAYER, controlWindow, backgroundPlayer, onTransport, home, ports };
  }

  it('a button on Home that waits its turn sends nothing (no key, no command, no fallback) once an app has opened since', async () => {
    const { mgr, players, backgroundPlayer, onTransport, controlWindow, home, ports } = transport();
    mgr.lastAppId = 'youtube';
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const blocked = backgroundPlayer.exclusive(() => gate);
    const pressed = onTransport('PlayPause');
    await vi.advanceTimersByTimeAsync(220);
    const opened = mgr.open('tidal'); // TIDAL opens: its window is the active one, Home is gone
    await vi.advanceTimersByTimeAsync(500);
    await opened;
    home.inFront = false;
    home.active = '11';
    release();
    await blocked;
    await pressed;
    expect(players.calls).toEqual([]);
    expect(controlWindow).not.toHaveBeenCalled();
    expect(ports.sendKeysToApp).not.toHaveBeenCalled();
    expect(ports.mediaKeys.desktopFallback).not.toHaveBeenCalled();
  });

  it('screen-in-screen behind Home (a pinned camera): Play for its main app goes through the same turn and sweep', async () => {
    const { mgr, players, SPOTIFY_PLAYER, backgroundPlayer, onTransport } = transport({ active: true, pinned: true, baseId: 'spotify', insetId: 'camera-door', focused: 'base' });
    await backgroundPlayer.left(mgr.get('tidal')!); // TIDAL, playing, is the background item
    expect(backgroundPlayer.appId).toBe('tidal');
    await onTransport('PlayPause');
    expect(players.status.get(SPOTIFY_PLAYER)).toBe('Playing');
    expect(players.status.get(TIDAL_PLAYER)).toBe('Paused');
  });

  it('TIDAL playing in its second window gets the Pause; paused Spotify, the last app, never plays', async () => {
    const { mgr, fakeWm, players, SPOTIFY_PLAYER, onTransport } = transport();
    const TIDAL_2 = 'org.mpris.MediaPlayer2.chromium.instance12';
    fakeWm.windows.set('sofa-tidal', ['11', '12']);
    players.windows.set('12', TIDAL_2);
    players.status.set(TIDAL_PLAYER, 'Paused').set(TIDAL_2, 'Playing');
    mgr.lastAppId = 'spotify';
    await onTransport('PlayPause');
    expect(players.status.get(SPOTIFY_PLAYER)).toBe('Paused');
    expect(players.status.get(TIDAL_2)).toBe('Paused');
  });
});
