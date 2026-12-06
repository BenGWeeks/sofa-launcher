import { describe, expect, it } from 'vitest';
import { parseConfig, SEED_CONFIG } from '../src/main/config';
import { guardForeground, holdFullscreen, restoreFullscreen } from '../src/main/restore-fullscreen';
import { FakeWindowManager } from '../src/main/windows';

const apps = parseConfig(SEED_CONFIG).apps;
const netflix = apps.find((a) => a.id === 'netflix')!;

function setup() {
  const wm = new FakeWindowManager();
  wm.windows.set(netflix.wmClass, ['10', '11']);
  return wm;
}

describe('restoreFullscreen', () => {
  it('puts back an app window that left full screen', async () => {
    const wm = setup();
    expect(await restoreFullscreen(netflix, wm, () => ({ active: false }))).toBe(true);
    // The window apps.open activates is the last one.
    expect([...wm.fullscreen]).toEqual(['11']);
  });

  it('leaves a window that is already full screen alone', async () => {
    const wm = setup();
    wm.fullscreen.add('11');
    expect(await restoreFullscreen(netflix, wm, () => ({ active: false }))).toBe(false);
  });

  it('never resizes either window of a screen-in-screen pair', async () => {
    for (const pip of [{ active: true, baseId: 'netflix', insetId: 'youtube' }, { active: true, baseId: 'youtube', insetId: 'netflix' }]) {
      const wm = setup();
      expect(await restoreFullscreen(netflix, wm, () => pip)).toBe(false);
      expect(wm.fullscreen.size).toBe(0);
    }
  });

  it('still restores the main app under a pinned camera, and apps outside a pair', async () => {
    expect(await restoreFullscreen(netflix, setup(), () => ({ active: true, pinned: true, baseId: 'netflix', insetId: 'camera-cot' }))).toBe(true);
    expect(await restoreFullscreen(netflix, setup(), () => ({ active: true, baseId: 'youtube', insetId: 'prime' }))).toBe(true);
  });

  it('leaves the window alone when a pair starts while it is being looked up', async () => {
    const wm = setup();
    let state: { active: boolean; baseId?: string; insetId?: string } = { active: false };
    const find = wm.findByClass.bind(wm);
    wm.findByClass = async (cls) => { const found = await find(cls); state = { active: true, baseId: 'netflix', insetId: 'youtube' }; return found; };
    expect(await restoreFullscreen(netflix, wm, () => state)).toBe(false);
    expect(wm.fullscreen.size).toBe(0);
  });

  it('does nothing for apps that never promised full screen, or with no window', async () => {
    const wm = setup();
    expect(await restoreFullscreen({ ...netflix, fullBrowser: true }, wm, () => ({ active: false }))).toBe(false);
    expect(await restoreFullscreen(netflix, new FakeWindowManager(), () => ({ active: false }))).toBe(false);
  });

  it('is best effort when the window manager fails', async () => {
    const wm = setup();
    wm.setFullscreen = async () => { throw new Error('no display'); };
    expect(await restoreFullscreen(netflix, wm, () => ({ active: false }))).toBe(false);
  });
});

describe('holdFullscreen', () => {
  const jellyfin = apps.find((a) => a.id === 'jellyfin')!;
  function hold(wm: FakeWindowManager, o: { abandoned?: () => boolean; inFront?: () => boolean; lastRequest?: () => number; pip?: () => { active: boolean; baseId?: string; insetId?: string } } = {}) {
    let t = 0;
    const lines: string[] = [];
    const done = holdFullscreen(jellyfin, wm, o.pip ?? (() => ({ active: false })), {
      abandoned: o.abandoned ?? (() => false), inFront: o.inFront ?? (() => true), lastRequest: o.lastRequest,
      quietMs: 3000, maxMs: 10_000, intervalMs: 500,
      now: () => t, sleep: async (ms) => { t += ms; }, log: (l) => lines.push(l),
    });
    return { done, lines, time: () => t };
  }
  function jellyfinWindow() {
    const wm = new FakeWindowManager();
    wm.windows.set('jellyfin-desktop', ['5']);
    wm.active = '5';
    return wm;
  }

  it('keeps putting back a window that keeps leaving full screen, and logs start and end', async () => {
    const wm = jellyfinWindow();
    // Like Jellyfin handed a second launch: it drops out of full screen again after each fix.
    const set = wm.setFullscreen.bind(wm);
    let fixes = 0;
    wm.setFullscreen = async (id) => { fixes++; await set(id); if (fixes < 3) wm.fullscreen.delete(id); };
    const h = hold(wm);
    expect(await h.done).toBe(3);
    expect(wm.fullscreen.has('5')).toBe(true);
    expect(h.lines[0]).toBe('Fullscreen: holding Jellyfin full screen');
    expect(h.lines.at(-1)).toMatch(/stopped holding Jellyfin \(settled\) after \d+ ms, 3 repairs/);
  });

  it('keeps going while repairs continue, up to the cap', async () => {
    const wm = jellyfinWindow();
    const set = wm.setFullscreen.bind(wm);
    wm.setFullscreen = async (id) => { await set(id); wm.fullscreen.delete(id); }; // never settles
    const h = hold(wm);
    await h.done;
    expect(h.time()).toBe(10_000);
    expect(h.lines.at(-1)).toMatch(/\(time limit\)/);
  });

  it('is extended by a repeat request for the same app', async () => {
    const h = hold(jellyfinWindow(), { lastRequest: () => 4000 });
    await h.done;
    expect(h.time()).toBe(7000);
  });

  it('only pauses while the app is not in front, and does not touch a window behind', async () => {
    const wm = jellyfinWindow();
    let front = false;
    const h = hold(wm, { inFront: () => front });
    expect(wm.fullscreen.size).toBe(0);
    front = true; // e.g. a double press: the app finishes opening after the hold started
    expect(await h.done).toBe(1);
    const other = jellyfinWindow();
    other.active = '9';
    expect(await hold(other).done).toBe(0);
  });

  it('ends when another app is asked for, or a screen-in-screen pair starts', async () => {
    const h = hold(jellyfinWindow(), { abandoned: () => true });
    expect(await h.done).toBe(0);
    expect(h.lines.at(-1)).toMatch(/another app was opened/);
    const wm = jellyfinWindow();
    expect(await hold(wm, { pip: () => ({ active: true, baseId: 'jellyfin', insetId: 'youtube' }) }).done).toBe(0);
    expect(wm.fullscreen.size).toBe(0);
  });

  it('carries on when a window search fails', async () => {
    const wm = jellyfinWindow();
    const find = wm.findByClass.bind(wm);
    let calls = 0;
    wm.findByClass = async (c) => { if (++calls === 1) throw new Error('xdotool'); return find(c); };
    expect(await hold(wm).done).toBe(1);
  });
});

describe('guardForeground', () => {
  const jellyfin = apps.find((a) => a.id === 'jellyfin')!;
  it('puts back the desktop app in front, and leaves browsers and windows behind alone', async () => {
    const wm = new FakeWindowManager();
    wm.windows.set('jellyfin-desktop', ['5']);
    wm.windows.set(netflix.wmClass, ['6']);
    wm.active = '5';
    expect(await guardForeground(jellyfin, wm, () => ({ active: false }))).toBe(true);
    wm.active = '6';
    expect(await guardForeground(netflix, wm, () => ({ active: false }))).toBe(false);
    wm.fullscreen.clear();
    expect(await guardForeground(jellyfin, wm, () => ({ active: false }))).toBe(false);
    expect(await guardForeground(undefined, wm, () => ({ active: false }))).toBe(false);
  });
});
