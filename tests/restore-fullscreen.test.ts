import { describe, expect, it } from 'vitest';
import { parseConfig, SEED_CONFIG } from '../src/main/config';
import { holdFullscreen, restoreFullscreen } from '../src/main/restore-fullscreen';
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
  function hold(wm: FakeWindowManager, stillCurrent: () => boolean) {
    let t = 0;
    return holdFullscreen(jellyfin, wm, () => ({ active: false }), {
      stillCurrent, durationMs: 3000, intervalMs: 500,
      now: () => t, sleep: async (ms) => { t += ms; },
    });
  }

  it('keeps putting back a window that keeps leaving full screen', async () => {
    const wm = new FakeWindowManager();
    wm.windows.set('jellyfin-desktop', ['5']);
    wm.active = '5';
    // Like Jellyfin handed a second launch: it drops out of full screen again after each fix.
    const set = wm.setFullscreen.bind(wm);
    let fixes = 0;
    wm.setFullscreen = async (id) => { fixes++; await set(id); if (fixes < 3) wm.fullscreen.delete(id); };
    expect(await hold(wm, () => true)).toBe(3);
    expect(wm.fullscreen.has('5')).toBe(true);
  });

  it('leaves the window alone once it is not in front, or the user has moved on', async () => {
    const wm = new FakeWindowManager();
    wm.windows.set('jellyfin-desktop', ['5']);
    wm.active = '9';
    expect(await hold(wm, () => true)).toBe(0);
    wm.active = '5';
    expect(await hold(wm, () => false)).toBe(0);
    expect(wm.fullscreen.size).toBe(0);
  });
});
