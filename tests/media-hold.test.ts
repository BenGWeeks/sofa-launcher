import { describe, expect, it } from 'vitest';
import { CATALOGUE } from '../src/main/catalogue';
import { MediaHold, pauseReportWatcher, type HoldApp, type PauseReport } from '../src/main/media-hold';
import { FakePlaybackController } from '../src/main/mpris';

const YOUTUBE: HoldApp = { id: 'youtube', name: 'YouTube', type: 'web', hotkeys: {} };
const JELLYFIN: HoldApp = { id: 'jellyfin', name: 'Jellyfin', type: 'native', flatpak: 'org.jellyfin.JellyfinDesktop', hotkeys: {} };
const NETFLIX: HoldApp = { id: 'netflix', name: 'Netflix', type: 'web', hotkeys: CATALOGUE.netflix!.hotkeys! };
const PLAYER = 'org.mpris.MediaPlayer2.chromium.instance100';

function setup(app: HoldApp | null = YOUTUBE, windowId = '7') {
  const players = new FakePlaybackController();
  players.windows.set('7', PLAYER);
  players.status.set(PLAYER, 'Playing');
  const state = {
    front: app ? { app, windowId } : null as { app: HoldApp; windowId: string } | null,
    keys: [] as string[],
    keysDelivered: true,
    /** What the extension answers to the pause key. */
    report: 'paused' as PauseReport,
    /** The page's player goes Paused when the pause key lands (as Chrome's does). */
    keyPausesPlayer: false,
    lines: [] as string[],
  };
  const hold = new MediaHold({
    front: async () => state.front,
    players,
    sendKeys: async (key) => { if (state.keysDelivered) state.keys.push(key); return state.keysDelivered; },
    keyReport: async (_windowId, send) => {
      const sent = await send();
      if (sent && state.keyPausesPlayer) players.status.set(PLAYER, 'Paused');
      return { sent, report: sent ? state.report : null };
    },
    log: (line) => state.lines.push(line),
  });
  return { hold, players, state };
}

describe('MediaHold over MPRIS', () => {
  it('pauses the app in front and resumes exactly that player', async () => {
    const { hold, players } = setup();
    expect(await hold.hold()).toEqual({ held: true, media: { appId: 'youtube', windowId: '7', route: 'mpris', player: PLAYER } });
    expect(players.status.get(PLAYER)).toBe('Paused');
    expect(await hold.release()).toMatchObject({ resumed: true });
    expect(players.status.get(PLAYER)).toBe('Playing');
    expect(players.calls).toEqual([`Pause ${PLAYER}`, `Play ${PLAYER}`]);
  });

  it('was already paused: holds nothing and never resumes', async () => {
    const { hold, players } = setup();
    players.status.set(PLAYER, 'Paused');
    expect(await hold.hold()).toEqual({ held: false, reason: 'not-playing' });
    expect(hold.held).toBeNull();
    expect(await hold.release()).toEqual({ resumed: false, reason: 'nothing-held' });
    expect(players.status.get(PLAYER)).toBe('Paused');
    expect(players.calls).toEqual([]);
  });

  it('a player that ignores Pause is not held', async () => {
    const { hold, players } = setup();
    players.ignores.add(PLAYER);
    expect(await hold.hold()).toEqual({ held: false, reason: 'not-playing' });
    expect(await hold.release()).toEqual({ resumed: false, reason: 'nothing-held' });
  });

  it('app changed: does not resume', async () => {
    const { hold, players, state } = setup();
    await hold.hold();
    state.front = { app: JELLYFIN, windowId: '9' };
    expect(await hold.release()).toEqual({ resumed: false, reason: 'app-changed' });
    expect(players.status.get(PLAYER)).toBe('Paused');
    // Back in the app later: that hold is over, nothing resumes it.
    state.front = { app: YOUTUBE, windowId: '7' };
    expect(await hold.release()).toEqual({ resumed: false, reason: 'nothing-held' });
    expect(players.status.get(PLAYER)).toBe('Paused');
  });

  it('Home in front, or the same app in another window: does not resume', async () => {
    const home = setup();
    await home.hold.hold();
    home.state.front = null;
    expect(await home.hold.release()).toEqual({ resumed: false, reason: 'app-changed' });
    const reopened = setup();
    await reopened.hold.hold();
    reopened.state.front = { app: YOUTUBE, windowId: '8' };
    expect(await reopened.hold.release()).toEqual({ resumed: false, reason: 'app-changed' });
    expect(reopened.players.calls).toEqual([`Pause ${PLAYER}`]);
  });

  it('app closed (player gone), stopped, or already playing again: does not send Play', async () => {
    for (const [status, reason] of [[null, 'player-gone'], ['Stopped', 'no-longer-paused'], ['Playing', 'no-longer-paused']] as const) {
      const { hold, players } = setup();
      await hold.hold();
      if (status) players.status.set(PLAYER, status); else players.status.delete(PLAYER);
      expect(await hold.release()).toEqual({ resumed: false, reason });
      expect(players.calls).toEqual([`Pause ${PLAYER}`]);
    }
  });

  it('release({ resume: false }) forgets the hold and leaves it paused', async () => {
    const { hold, players } = setup();
    await hold.hold();
    expect(await hold.release({ resume: false })).toEqual({ resumed: false, reason: 'not-asked' });
    expect(await hold.release()).toEqual({ resumed: false, reason: 'nothing-held' });
    expect(players.status.get(PLAYER)).toBe('Paused');
  });

  it('is idempotent: a second hold keeps the first, a second release does nothing', async () => {
    const { hold, players } = setup();
    const [first, second] = await Promise.all([hold.hold(), hold.hold()]);
    expect(second).toEqual(first);
    expect(first.held).toBe(true);
    const [resumed, again] = await Promise.all([hold.release(), hold.release()]);
    expect(resumed.resumed).toBe(true);
    expect(again).toEqual({ resumed: false, reason: 'nothing-held' });
    expect(players.calls).toEqual([`Pause ${PLAYER}`, `Play ${PLAYER}`]);
  });

  it('skips games, Nod.ie, Home and an app that is not the one in front', async () => {
    const game = setup({ ...YOUTUBE, id: 'game', group: 'games' });
    expect(await game.hold.hold()).toEqual({ held: false, reason: 'game' });
    const nodie = setup({ ...YOUTUBE, id: 'nodie', hotkeys: { pause: 'p', resume: 'r' } });
    expect(await nodie.hold.hold()).toEqual({ held: false, reason: 'nodie' });
    const home = setup(null);
    expect(await home.hold.hold()).toEqual({ held: false, reason: 'nothing-in-front' });
    const other = setup();
    expect(await other.hold.hold('jellyfin')).toEqual({ held: false, reason: 'not-in-front' });
    expect(await other.hold.hold('youtube')).toMatchObject({ held: true });
    for (const s of [game, nodie, home]) {
      expect(s.players.calls).toEqual([]);
      expect(s.state.keys).toEqual([]);
    }
  });

  it('reports no player, and survives dependencies that throw', async () => {
    const { hold, players } = setup();
    players.windows.clear();
    expect(await hold.hold()).toEqual({ held: false, reason: 'no-player' });
    const broken = new MediaHold({
      front: async () => { throw new Error('no X'); },
      players, sendKeys: async () => true, keyReport: async () => ({ sent: false, report: null }), log: () => undefined,
    });
    expect(await broken.hold()).toEqual({ held: false, reason: 'not-playing' });
    expect(await broken.release()).toEqual({ resumed: false, reason: 'nothing-held' });
  });
});

describe('MediaHold over the extension keys (Netflix, Prime Video)', () => {
  it('the catalogue gives Netflix and Prime Video both keys', () => {
    for (const id of ['netflix', 'prime']) expect(CATALOGUE[id]!.hotkeys).toMatchObject({ pause: 'ctrl+shift+F7', resume: 'ctrl+shift+F6' });
  });

  it('pauses on the pause key and resumes on the resume key, leaving MPRIS alone', async () => {
    const { hold, players, state } = setup(NETFLIX);
    expect(await hold.hold('netflix')).toEqual({ held: true, media: { appId: 'netflix', windowId: '7', route: 'key', resumeKey: 'ctrl+shift+F6' } });
    expect(await hold.release()).toMatchObject({ resumed: true });
    expect(state.keys).toEqual(['ctrl+shift+F7', 'ctrl+shift+F6']);
    expect(players.calls).toEqual([]);
  });

  it('was already paused (the extension says idle): no resume key later', async () => {
    const { hold, players, state } = setup(NETFLIX);
    state.report = 'idle';
    expect(await hold.hold()).toEqual({ held: false, reason: 'not-playing' });
    expect(await hold.release()).toEqual({ resumed: false, reason: 'nothing-held' });
    expect(state.keys).toEqual(['ctrl+shift+F7']);
    expect(players.calls).toEqual([]);
  });

  it('app changed: the resume key is not sent', async () => {
    const { hold, state } = setup(NETFLIX);
    await hold.hold();
    state.front = { app: YOUTUBE, windowId: '9' };
    expect(await hold.release()).toEqual({ resumed: false, reason: 'app-changed' });
    expect(state.keys).toEqual(['ctrl+shift+F7']);
  });

  it('a dropped resume key is reported', async () => {
    const { hold, state } = setup(NETFLIX);
    await hold.hold();
    state.keysDelivered = false;
    expect(await hold.release()).toEqual({ resumed: false, reason: 'key-not-sent' });
  });

  it('falls back to MPRIS when the extension does not answer or the key is dropped', async () => {
    const silent = setup(NETFLIX);
    silent.state.report = null;
    expect(await silent.hold.hold()).toMatchObject({ held: true, media: { route: 'mpris', player: PLAYER } });
    expect(await silent.hold.release()).toMatchObject({ resumed: true });
    expect(silent.state.keys).toEqual(['ctrl+shift+F7']);
    const dropped = setup(NETFLIX);
    dropped.state.keysDelivered = false;
    expect(await dropped.hold.hold()).toMatchObject({ held: true, media: { route: 'mpris' } });
  });

  it('answer missed but the player went Playing → Paused on the key: held by key, resumed by key', async () => {
    const { hold, players, state } = setup(NETFLIX);
    state.report = null;
    state.keyPausesPlayer = true;
    expect(await hold.hold()).toMatchObject({ held: true, media: { route: 'key', resumeKey: 'ctrl+shift+F6' } });
    expect(await hold.release()).toMatchObject({ resumed: true });
    expect(state.keys).toEqual(['ctrl+shift+F7', 'ctrl+shift+F6']);
    expect(players.calls).toEqual([]);
  });

  it('answer missed and the player was already paused before the key: nothing held', async () => {
    const { hold, players, state } = setup(NETFLIX);
    state.report = null;
    players.status.set(PLAYER, 'Paused');
    expect(await hold.hold()).toEqual({ held: false, reason: 'not-playing' });
    expect(await hold.release()).toEqual({ resumed: false, reason: 'nothing-held' });
    expect(state.keys).toEqual(['ctrl+shift+F7']);
  });

  it('an app with a pause key but no resume key uses MPRIS only', async () => {
    const { hold, state } = setup({ ...NETFLIX, hotkeys: { pause: 'ctrl+shift+F7' } });
    expect(await hold.hold()).toMatchObject({ held: true, media: { route: 'mpris' } });
    expect(state.keys).toEqual([]);
  });
});

describe('pauseReportWatcher', () => {
  const watcher = (titles: string[], sent = true) => {
    let reads = 0;
    let sends = 0;
    const watch = pauseReportWatcher({ title: async () => titles[Math.min(reads++, titles.length - 1)]!, sleep: async () => undefined, attempts: 4 });
    return { run: () => watch('7', async () => { sends++; return sent; }), reads: () => reads, sends: () => sends };
  };
  it('sends the key, then reads paused or idle from the window title as soon as it appears', async () => {
    const paused = watcher(['Netflix', 'Netflix', '[sofa:paused-abc1] Netflix']);
    expect(await paused.run()).toEqual({ sent: true, report: 'paused' });
    expect(paused.reads()).toBe(3);
    expect(paused.sends()).toBe(1);
    expect(await watcher(['Netflix', '[sofa:home] [sofa:idle-abc1] Netflix']).run()).toEqual({ sent: true, report: 'idle' });
  });
  it('ignores an answer that was already in the title before the key', async () => {
    const stale = watcher(['[sofa:paused-old1] Netflix']);
    expect(await stale.run()).toEqual({ sent: true, report: null });
    const fresh = watcher(['[sofa:paused-old1] Netflix', '[sofa:paused-old1] Netflix', '[sofa:idle-new2] Netflix']);
    expect(await fresh.run()).toEqual({ sent: true, report: 'idle' });
  });
  it('gives up with null when the page says nothing, the title cannot be read, or the key was dropped', async () => {
    const silent = watcher(['Netflix']);
    expect(await silent.run()).toEqual({ sent: true, report: null });
    expect(silent.reads()).toBe(5);
    const failing = pauseReportWatcher({ title: async () => { throw new Error('gone'); }, sleep: async () => undefined, attempts: 2 });
    expect(await failing('7', async () => true)).toEqual({ sent: true, report: null });
    const dropped = watcher(['Netflix'], false);
    expect(await dropped.run()).toEqual({ sent: false, report: null });
    expect(dropped.reads()).toBe(1);
  });
});
