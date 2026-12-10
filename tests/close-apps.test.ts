import { afterEach, describe, expect, it, vi } from 'vitest';
import { keepsRunning, listedForClosing, runningAppRows, type ClosableApp } from '../src/main/close-apps';
import { launchIdentity as identityWith, rowToken as tokenWith, type LaunchFields } from '../src/main/launch-identity';

/** `[ui].browser = "edge"` unless said otherwise. */
const rowToken = (app: LaunchFields, ui: 'default' | 'edge' | 'brave' = 'edge'): string => tokenWith(app, ui);
const launchIdentity = (app: LaunchFields): string => identityWith(app, 'edge');
import { CloseAppsList, Visits, closeStep, confirmingAfterRefresh, focusAfterRefresh, moveCloseFocus, rowNote } from '../src/renderer/src/lib/close-apps';
import { parseConfig, SEED_CONFIG, type ResolvedApp } from '../src/main/config';
import type { RunningAppRow, RunningAppsList, TileState } from '../src/shared/types';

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
    expect(await runningAppRows([tile('assistant', 'desktop')], () => alias, async () => false, (a) => rowToken(a))).toEqual([]);
  });

  it('replay: the browser changes while a row’s player is asked: the row keeps the token of the app it names', async () => {
    let browserName = 'Microsoft Edge';
    let uiBrowser = 'edge';
    const web: ClosableApp = { id: 'web', name: 'Browser', type: 'web' };
    const rows = await runningAppRows([tile('web', 'web'), tile('netflix', 'web')], (id) => (id === 'web' ? { ...web, name: browserName } : apps[id]), async (a) => {
      if (a.id === 'web') { browserName = 'Brave'; uiBrowser = 'brave'; } // a reload lands while its player is asked
      return false;
    }, (a) => `${a.id}@${uiBrowser}`);
    expect(rows[0]).toEqual({ id: 'web', name: 'Microsoft Edge', playing: false, token: 'web@edge' });
    expect(rows[1]).toEqual({ id: 'netflix', name: 'Netflix', playing: false, token: 'netflix@brave' }); // read after: both new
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
    const rows = await runningAppRows<ResolvedApp>(config.apps.map((a) => tile(a.id, a.type)), (id) => config.apps.find((a) => a.id === id), async () => false, (a) => rowToken(a));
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
    // A web app with no browser of its own runs in [ui].browser: changing that changes it too.
    expect(rowToken(film, 'brave')).not.toBe(rowToken(film, 'edge'));
    expect(rowToken({ ...film, browser: 'edge' }, 'edge')).toBe(rowToken(film, 'edge')); // the same browser, said either way
    expect(rowToken({ ...film, browser: 'edge' }, 'brave')).toBe(rowToken({ ...film, browser: 'edge' }, 'edge')); // its own wins
    const desktop = { ...film, type: 'desktop' as const, url: undefined, command: ['film'] };
    expect(rowToken(desktop, 'brave')).toBe(rowToken(desktop, 'edge')); // not a web app: no browser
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

describe('Close apps…: the list is always main’s, the freshest read wins', () => {
  afterEach(() => vi.useRealTimers());
  const film: RunningAppRow = { id: 'film', name: 'Film', playing: false, token: 'f1' };
  const music: RunningAppRow = { id: 'music', name: 'Music', playing: false, token: 'm1' };
  const radio: RunningAppRow = { id: 'radio', name: 'Radio', playing: false, token: 'r1' };

  /** A list whose reads answer when the test says, in any order, with main's stamp. */
  function list() {
    vi.useFakeTimers();
    const pending: ((answer: RunningAppsList) => void)[] = [];
    const shown: RunningAppRow[][] = [];
    const reads = vi.fn(() => new Promise<RunningAppsList>((resolve) => pending.push(resolve)));
    const closeList = new CloseAppsList(reads, (rows) => shown.push(rows));
    return { closeList, pending, shown, reads };
  }

  it('read once when opened; then nothing at all without a close (no loop)', async () => {
    const { closeList, pending, reads } = list();
    closeList.start();
    pending[0]!({ stamp: 1, rows: [film, music] });
    await vi.advanceTimersByTimeAsync(2000);
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it('replay (Music, Radio, Film): Radio’s fresher “already closed” reply wins over Music’s older follow-up, in either order', async () => {
    for (const followUpFirst of [true, false]) {
      const { closeList, pending, shown } = list();
      closeList.start(); // the menu over Film
      pending[0]!({ stamp: 1, rows: [film, music, radio] });
      await Promise.resolve();
      const visit = closeList.current;
      expect(closeList.apply(visit, { stamp: 2, rows: [film, radio] })).toBe(true); // Music closed
      closeList.afterClosed();
      // Radio confirmed; Music's follow-up reads the state (3) while Radio's close is on its way;
      // Radio exits; Radio's reply reads it after (4): "Radio has already closed", only Film.
      await vi.advanceTimersByTimeAsync(1500);
      const followUp = (): void => pending[1]!({ stamp: 3, rows: [film, radio] });
      const reply = (): boolean => closeList.apply(visit, { stamp: 4, rows: [film] });
      if (followUpFirst) { followUp(); await Promise.resolve(); expect(reply()).toBe(true); }
      else { expect(reply()).toBe(true); followUp(); await Promise.resolve(); }
      expect(shown.at(-1)).toEqual([film]);
    }
  });

  it('a read no fresher than the one shown is dropped', async () => {
    const { closeList, pending, shown } = list();
    closeList.start();
    closeList.readNow();
    pending[1]!({ stamp: 6, rows: [music] });
    await Promise.resolve();
    pending[0]!({ stamp: 5, rows: [film, music] });
    await Promise.resolve();
    expect(closeList.apply(closeList.current, { stamp: 6, rows: [film] })).toBe(false);
    expect(shown).toEqual([[music]]);
  });

  it('the row that went takes its “Close X?” with it, arming nothing; one that comes back is listed again', async () => {
    const { closeList, pending, shown } = list();
    closeList.start();
    pending[0]!({ stamp: 1, rows: [film, music] });
    await Promise.resolve();
    expect(closeList.apply(closeList.current, { stamp: 2, rows: [music] })).toBe(true); // a close's reply without Film
    expect(confirmingAfterRefresh(shown.at(-1)!, { id: 'film', token: 'f1' })).toBeNull();
    closeList.readNow();
    pending[1]!({ stamp: 3, rows: [film, music] }); // Film’s window was only missing for a moment
    await Promise.resolve();
    expect(shown.at(-1)).toEqual([film, music]);
  });

  it('after a close: read once more about 1.5 s later, for a window that lingered after it was told to close; then nothing', async () => {
    const { closeList, reads } = list();
    closeList.start();
    closeList.afterClosed();
    await vi.advanceTimersByTimeAsync(1499);
    expect(reads).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(reads).toHaveBeenCalledTimes(2);
  });

  it('stopped (Back, Home, the panel hidden): nothing more is read; answers from that visit are dropped, even in the next one', async () => {
    const { closeList, pending, shown, reads } = list();
    closeList.start();
    const visit = closeList.current;
    closeList.afterClosed();
    closeList.stop();
    pending[0]!({ stamp: 9, rows: [film] });
    await vi.advanceTimersByTimeAsync(2000);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(closeList.apply(visit, { stamp: 10, rows: [film] })).toBe(false);
    closeList.start(); // opened again: its own reads only
    expect(closeList.apply(visit, { stamp: 11, rows: [film] })).toBe(false);
    pending[1]!({ stamp: 12, rows: [music] });
    await Promise.resolve();
    expect(shown).toEqual([[music]]);
  });
});
