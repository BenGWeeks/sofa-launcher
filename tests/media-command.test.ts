import { describe, expect, it } from 'vitest';
import { CATALOGUE } from '../src/main/catalogue';
import { mediaCommand } from '../src/main/media-command';
import { MediaHold, type HoldApp, type PauseReport } from '../src/main/media-hold';
import { FakePlaybackController } from '../src/main/mpris';

const YOUTUBE: HoldApp = { id: 'youtube', name: 'YouTube', type: 'web', hotkeys: {} };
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
    report: 'paused' as PauseReport,
    /** The page's player follows the extension's keys (as Chrome's does). */
    keysMovePlayer: false,
    lines: [] as string[],
  };
  const routes = {
    locked: async () => false,
    front: async () => state.front,
    players,
    sendKeys: async (key: string) => {
      if (!state.keysDelivered) return false;
      state.keys.push(key);
      if (state.keysMovePlayer && key === NETFLIX.hotkeys.resume) players.status.set(PLAYER, 'Playing');
      return true;
    },
    keyReport: async (_windowId: string, send: () => Promise<boolean>) => {
      const sent = await send();
      if (sent && state.keysMovePlayer) players.status.set(PLAYER, 'Paused');
      return { sent, report: sent ? state.report : null };
    },
    log: (line: string) => { state.lines.push(line); },
  };
  const hold = new MediaHold(routes);
  const run = (action: 'play' | 'pause') => mediaCommand(action, { ...routes, hold });
  return { run, hold, players, state, routes };
}

describe('"play" and the lock', () => {
  /** The screen locks as `step` begins; `app` is paused in front, or held by a dictation. */
  async function locking(step: 'hold' | 'lookup' | 'status' | 'never', app: HoldApp, held: boolean) {
    const { players, state, routes } = setup(app);
    const screen = { locked: false };
    const locked = async () => screen.locked;
    const hold = new MediaHold({ ...routes, locked });
    if (held) await hold.hold();
    players.status.set(PLAYER, 'Paused');
    players.calls.length = 0;
    state.keys.length = 0;
    const { release } = hold;
    if (step === 'hold') hold.release = (options) => { screen.locked = true; return release.call(hold, options); };
    const { playerForWindow, playbackStatus } = players;
    if (step === 'lookup') players.playerForWindow = (...args) => { screen.locked = true; return playerForWindow.apply(players, args); };
    if (step === 'status') players.playbackStatus = (...args) => { screen.locked = true; return playbackStatus.apply(players, args); };
    const answer = await mediaCommand('play', { ...routes, locked, hold });
    return { answer, plays: players.calls.filter((call) => call.startsWith('Play')), keys: state.keys };
  }
  const NOTHING = { answer: 'locked', plays: [], keys: [] };
  it.each([['YouTube', YOUTUBE], ['Netflix', NETFLIX]])('a lock that comes meanwhile wins: no Play and no key (%s)', async (_name, app) => {
    expect(await locking('hold', app, true)).toEqual(NOTHING);
    for (const step of ['lookup', 'status'] as const) {
      expect(await locking(step, app, false), step).toEqual(NOTHING);
      // A hold let go by key never asks for the player's status: that key has gone before the lock.
      if (step === 'lookup' || app === YOUTUBE) expect(await locking(step, app, true), `${step}, held`).toEqual(NOTHING);
    }
    for (const held of [true, false]) expect(await locking('never', app, held)).toMatchObject({ answer: 'ok' });
  });
  it('a hold that was not let go for a lock settles it, whatever is asked after that', async () => {
    const { players, routes } = setup();
    const hold = new MediaHold({ ...routes, locked: async () => true });
    await hold.hold();
    players.calls.length = 0;
    expect(await mediaCommand('play', { ...routes, locked: async () => false, hold })).toBe('locked');
    expect(players.calls).toEqual([]);
  });
  it('the same for the music behind, and when the lock cannot be read', async () => {
    const { players, state, routes } = setup();
    state.front = null;
    players.status.set(PLAYER, 'Paused');
    const behind = { ...routes, background: async () => [{ app: { ...YOUTUBE, pauseWhenLeft: false }, windowId: '7' }] };
    for (const locked of [async () => true, async () => { throw new Error('no logind'); }]) expect(await mediaCommand('play', { ...behind, locked })).toBe('locked');
    expect(players.calls).toEqual([]);
    expect(await mediaCommand('play', { ...behind, locked: async () => false })).toBe('ok');
  });
  it('a lock while the key is on its way: the player is not told to play as well', async () => {
    const { players, state, routes } = setup(NETFLIX);
    players.status.set(PLAYER, 'Paused');
    let isLocked = false;
    const sendKeys = async (key: string) => { state.keys.push(key); isLocked = true; return true; };
    expect(await mediaCommand('play', { ...routes, sendKeys, locked: async () => isLocked })).toBe('locked');
    expect(players.calls).toEqual([]);
  });
});

describe('media over MPRIS', () => {
  it('pauses and plays the app in front', async () => {
    const { run, players } = setup();
    expect(await run('pause')).toBe('ok');
    expect(players.status.get(PLAYER)).toBe('Paused');
    expect(await run('play')).toBe('ok');
    expect(players.status.get(PLAYER)).toBe('Playing');
    expect(players.calls).toEqual([`Pause ${PLAYER}`, `Play ${PLAYER}`]);
  });
  it('is ok, and sends nothing, when it is already so', async () => {
    const { run, players } = setup();
    expect(await run('play')).toBe('ok');
    players.status.set(PLAYER, 'Paused');
    expect(await run('pause')).toBe('ok');
    players.status.set(PLAYER, 'Stopped');
    expect(await run('pause')).toBe('ok');
    expect(players.calls).toEqual([]);
  });
  it('answers no_base with nothing in front (Home, Sofa’s own screens)', async () => {
    const { run, players } = setup(null);
    expect(await run('pause')).toBe('no_base');
    expect(await run('play')).toBe('no_base');
    expect(players.calls).toEqual([]);
  });
  it('answers invalid for a game, a camera, Nod.ie, and an app with no player', async () => {
    for (const app of [
      { id: 'steam-1', name: 'Game', group: 'games' as const, hotkeys: {} },
      { id: 'front-door', name: 'Front door', type: 'camera', hotkeys: {} },
      { id: 'nodie', name: 'Nod.ie', hotkeys: {} },
    ]) {
      const { run, players } = setup(app);
      expect(await run('pause'), app.id).toBe('invalid');
      expect(await run('play'), app.id).toBe('invalid');
      expect(players.calls).toEqual([]);
    }
    const none = setup(YOUTUBE, '8'); // a window no player belongs to
    expect(await none.run('pause')).toBe('invalid');
    expect(await none.run('play')).toBe('invalid');
  });
  it('answers invalid when the player ignores the request, or never starts a stopped one', async () => {
    const { run, players } = setup();
    players.ignores.add(PLAYER);
    expect(await run('pause')).toBe('invalid');
    players.ignores.clear();
    players.status.set(PLAYER, 'Stopped');
    expect(await run('play')).toBe('invalid');
  });
  it('never rejects', async () => {
    const { run, state } = setup();
    state.front = null;
    const broken = mediaCommand('pause', { locked: async () => false, front: async () => { throw new Error('no xdotool'); }, players: new FakePlaybackController(), sendKeys: async () => true, keyReport: async () => ({ sent: false, report: null }) });
    expect(await broken).toBe('invalid');
    expect(await run('pause')).toBe('no_base');
  });
});

describe('media over the extension’s keys (Netflix, Prime Video)', () => {
  it('pauses with the pause key and plays with the resume key', async () => {
    const { run, state } = setup(NETFLIX);
    state.keysMovePlayer = true;
    expect(await run('pause')).toBe('ok');
    expect(await run('play')).toBe('ok');
    expect(state.keys).toEqual(['ctrl+shift+F7', 'ctrl+shift+F6']);
  });
  it('nothing was playing ("idle") is still paused', async () => {
    const { run, state, players } = setup(NETFLIX);
    state.report = 'idle';
    expect(await run('pause')).toBe('ok');
    expect(players.calls).toEqual([]);
  });
  it('falls back to the player when the extension does not answer the pause key', async () => {
    const { run, state, players } = setup(NETFLIX);
    state.report = null;
    expect(await run('pause')).toBe('ok');
    expect(players.calls).toEqual([`Pause ${PLAYER}`]);
  });
  it('plays through the player what the viewer (not the extension) paused', async () => {
    const { run, state, players } = setup(NETFLIX);
    players.status.set(PLAYER, 'Paused'); // the resume key does nothing for this
    expect(await run('play')).toBe('ok');
    expect(state.keys).toEqual(['ctrl+shift+F6']);
    expect(players.calls).toEqual([`Play ${PLAYER}`]);
  });
  it('with no player to ask, a delivered resume key is taken as done; a dropped one is not', async () => {
    const { run, state } = setup(NETFLIX, '8');
    expect(await run('play')).toBe('ok');
    state.keysDelivered = false;
    expect(await run('play')).toBe('invalid');
  });
});

describe('media while the voice bar holds what it paused', () => {
  it('"pause" leaves it paused and held: nothing is sent', async () => {
    const { run, hold, players } = setup();
    await hold.hold();
    players.calls.length = 0;
    expect(await run('pause')).toBe('ok');
    expect(players.calls).toEqual([]);
    expect(players.status.get(PLAYER)).toBe('Paused');
    // The bar then lets go without playing (voice-ask: a media result never resumes).
    await hold.release({ resume: false });
    expect(players.status.get(PLAYER)).toBe('Paused');
  });
  it('"play" resumes the hold, so the bar has nothing left to undo', async () => {
    const { run, hold, players } = setup();
    await hold.hold();
    expect(await run('play')).toBe('ok');
    expect(players.status.get(PLAYER)).toBe('Playing');
    expect(hold.held).toBeNull();
    expect(await hold.release({ resume: false })).toEqual({ resumed: false, reason: 'nothing-held' });
    expect(players.status.get(PLAYER)).toBe('Playing');
  });
  it('"play" on Netflix resumes through the extension’s own key', async () => {
    const { run, hold, state } = setup(NETFLIX);
    await hold.hold();
    expect(await run('play')).toBe('ok');
    expect(state.keys).toEqual(['ctrl+shift+F7', 'ctrl+shift+F6']);
    expect(hold.held).toBeNull();
  });
  it('a hold on another window is not this command’s business', async () => {
    const { run, hold, state, players } = setup();
    await hold.hold();
    players.windows.set('9', 'org.mpris.MediaPlayer2.other');
    players.status.set('org.mpris.MediaPlayer2.other', 'Playing');
    state.front = { app: { id: 'jellyfin', name: 'Jellyfin', hotkeys: {} }, windowId: '9' };
    expect(await run('pause')).toBe('ok');
    expect(players.status.get('org.mpris.MediaPlayer2.other')).toBe('Paused');
    expect(hold.held).not.toBeNull();
  });
  it('logs the action and the app, never more', async () => {
    const { run, state } = setup();
    await run('pause');
    expect(state.lines).toEqual(['Media: pause done (youtube player)']);
  });
});
