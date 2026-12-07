import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseConfig, ConfigError, SEED_CONFIG } from '../src/main/config';
import { editBackground } from '../src/main/config-writer';
import { BACKGROUNDS, BACKGROUND_IDS, backgroundMotion } from '../src/shared/backgrounds';
import { FLAKE_COUNT, SNOW_FPS, advance, flakeX, frameDue, makeFlakes, quiet, snowMode, type SnowConditions } from '../src/renderer/src/lib/snow';

const assets = join('src', 'renderer', 'src', 'assets', 'backgrounds');
const css = readFileSync(join('src', 'renderer', 'src', 'app.css'), 'utf8');
const CHRISTMAS = [['snowy-night', 'Snowy night'], ['fairy-lights', 'Fairy lights'], ['tree-glow', 'Tree glow']] as const;

/** Width and height from a JPEG's frame header. */
function jpegSize(path: string): { width: number; height: number } {
  const data = readFileSync(path);
  for (let at = 2; at < data.length;) {
    const marker = data[at + 1]!;
    if (marker >= 0xc0 && marker <= 0xc2) return { height: data.readUInt16BE(at + 5), width: data.readUInt16BE(at + 7) };
    at += 2 + data.readUInt16BE(at + 2);
  }
  throw new Error(`${path} has no frame header`);
}

describe('the background list', () => {
  it('ends with the three Christmas backgrounds, a row of their own in the six-wide picker', () => {
    expect(BACKGROUNDS.slice(-3).map((b) => [b.id, b.label])).toEqual(CHRISTMAS);
    expect(BACKGROUNDS).toHaveLength(21);
    expect((BACKGROUNDS.length - 3) % 6).toBe(0);
    expect(new Set(BACKGROUND_IDS).size).toBe(BACKGROUND_IDS.length);
  });

  it('has a 4K picture under about 1 MB and a 640×360 thumbnail for each Christmas background', () => {
    for (const [id] of CHRISTMAS) {
      const picture = join(assets, `${id}.jpg`);
      expect(jpegSize(picture)).toEqual({ width: 3840, height: 2160 });
      expect(statSync(picture).size).toBeLessThan(1_100_000);
      expect(jpegSize(join(assets, 'thumbs', `${id}.jpg`))).toEqual({ width: 640, height: 360 });
    }
  });

  it('paints every background that is a picture from its file, and its swatch from the thumbnail', () => {
    for (const id of BACKGROUND_IDS) {
      const picture = existsSync(join(assets, `${id}.jpg`));
      expect(css.includes(`url('./assets/backgrounds/${id}.jpg')`), id).toBe(picture);
      expect(css.includes(`url('./assets/backgrounds/thumbs/${id}.jpg')`), id).toBe(picture);
      expect(existsSync(join(assets, 'thumbs', `${id}.jpg`)), id).toBe(picture);
      if (id !== 'midnight') expect(css, id).toContain(`[data-background="${id}"]`);
    }
  });

  it('gives only Snowy night a motion', () => {
    expect(BACKGROUND_IDS.filter((id) => backgroundMotion(id) !== null)).toEqual(['snowy-night']);
    expect(backgroundMotion('snowy-night')).toBe('snow');
  });
});

describe('[ui] background and background_motion', () => {
  it('accepts the Christmas backgrounds and saves them', () => {
    for (const [id] of CHRISTMAS) {
      expect(parseConfig(`[ui]\nbackground="${id}"`).ui.background).toBe(id);
      expect(editBackground('[ui]\nbackground = "midnight"\n', id)).toBe(`[ui]\nbackground = "${id}"\n`);
      expect(SEED_CONFIG).toContain(id);
    }
  });

  it('lets a background move unless background_motion is false', () => {
    expect(parseConfig('').ui.backgroundMotion).toBe(true);
    expect(parseConfig('[ui]\ntheme = "nodie"').ui.backgroundMotion).toBe(true);
    expect(parseConfig(SEED_CONFIG).ui.backgroundMotion).toBe(true);
    expect(SEED_CONFIG).toContain('background_motion = true');
    expect(parseConfig('[ui]\nbackground_motion = false').ui.backgroundMotion).toBe(false);
    expect(parseConfig('[ui]\nbackground_motion = true').ui).not.toHaveProperty('background_motion');
    for (const bad of ['"false"', '0', '"off"']) expect(() => parseConfig(`[ui]\nbackground_motion = ${bad}`)).toThrow(ConfigError);
  });

  it('survives a change of background made from the menu', () => {
    const edited = editBackground('[ui]\nbackground_motion = false # keep\nbackground = "midnight"\n', 'snowy-night');
    expect(edited).toBe('[ui]\nbackground_motion = false # keep\nbackground = "snowy-night"\n');
    expect(parseConfig(edited).ui).toMatchObject({ background: 'snowy-night', backgroundMotion: false });
  });

  it('reaches the renderer with the rest of the appearance', () => {
    const main = readFileSync('src/main/index.ts', 'utf8');
    expect(main).toContain('backgroundMotion: config.ui.backgroundMotion');
  });
});

describe('when the snow falls', () => {
  const seen: SnowConditions = { background: 'snowy-night', enabled: true, reducedMotion: false, inFront: true, visible: true };

  it('falls on Snowy night while Home is in front and visible', () => {
    expect(snowMode(seen)).toBe('falling');
  });
  it('is on no other background', () => {
    for (const id of BACKGROUND_IDS.filter((b) => b !== 'snowy-night')) expect(snowMode({ ...seen, background: id })).toBe('off');
  });
  it('is off altogether with background_motion = false', () => {
    expect(snowMode({ ...seen, enabled: false })).toBe('off');
  });
  it('keeps still for reduced motion', () => {
    expect(snowMode({ ...seen, reducedMotion: true })).toBe('still');
  });
  it('stops while an app is in front, the window is hidden or the page is not visible', () => {
    expect(snowMode({ ...seen, inFront: false })).toBe('still');
    expect(snowMode({ ...seen, visible: false })).toBe('still');
    expect(snowMode({ ...seen, inFront: false, visible: false, reducedMotion: true })).toBe('still');
  });

  it('schedules frames only while falling, behind Home, and never takes a click', () => {
    const snow = readFileSync(join('src', 'renderer', 'src', 'lib', 'Snow.svelte'), 'utf8');
    // The only scheduling is requestAnimationFrame, after the check that the snow is falling, and it is cancelled on leaving.
    expect(snow).not.toMatch(/setInterval|setTimeout/);
    expect(snow.indexOf("if (mode !== 'falling') return;")).toBeGreaterThan(0);
    expect(snow.indexOf("if (mode !== 'falling') return;")).toBeLessThan(snow.indexOf('requestAnimationFrame'));
    expect(snow).toContain('return () => cancelAnimationFrame(frame);');
    expect(snow).toContain('(prefers-reduced-motion: reduce)');
    expect(snow).toContain("document.visibilityState === 'visible'");
    expect(snow).toContain('window.sofa.onHomeInFront(');
    expect(snow).toMatch(/\.snow \{[^}]*pointer-events: none;/);
    expect(snow).not.toMatch(/\.snow \{[^}]*z-index/);
    // Home's own content comes after it in the page, so it paints over the snow.
    const home = readFileSync(join('src', 'renderer', 'src', 'App.svelte'), 'utf8');
    expect(home.indexOf('<Snow />')).toBeGreaterThan(0);
    expect(home.indexOf('<Snow />')).toBeLessThan(home.indexOf('<main '));
    expect(home).toMatch(/main \{ position: relative;/);
  });

  it('is told by main whenever Home comes to the front or leaves it', () => {
    const main = readFileSync('src/main/index.ts', 'utf8');
    expect(main).toContain("w.webContents.send('home-in-front', win === w && launcherInFront())");
    for (const event of ['focus', 'blur', 'show', 'hide']) expect(main).toContain(`w.on('${event}', tellInFront);`);
    expect(main).toContain("handle('launcher:homeInFront', () => launcherInFront());");
  });
});

describe('the flakes', () => {
  it('are about a hundred, of varied size, the same every time', () => {
    const flakes = makeFlakes();
    expect(flakes).toHaveLength(FLAKE_COUNT);
    expect(FLAKE_COUNT).toBeGreaterThanOrEqual(80);
    expect(FLAKE_COUNT).toBeLessThanOrEqual(150);
    expect(makeFlakes()).toEqual(flakes);
    const sizes = flakes.map((f) => f.r);
    expect(Math.max(...sizes) / Math.min(...sizes)).toBeGreaterThan(2);
    // Soft and small: at 4K the largest is under 14 px across its bright middle, and none is opaque.
    expect(Math.max(...sizes) * 3840 * 2).toBeLessThan(28);
    for (const f of flakes) {
      expect(f.alpha).toBeGreaterThan(0);
      expect(f.alpha).toBeLessThan(0.7);
      expect(f.x).toBeGreaterThanOrEqual(0);
      expect(f.x).toBeLessThan(1);
      expect(f.y).toBeGreaterThanOrEqual(0);
      expect(f.y).toBeLessThan(1);
    }
  });

  it('fall slowly, drift and sway a little, and come round again', () => {
    const flakes = makeFlakes();
    const before = flakes.map((f) => ({ ...f }));
    advance(flakes, 1 / SNOW_FPS);
    flakes.forEach((f, i) => {
      expect(f.y).toBeGreaterThan(before[i]!.y);
      expect(f.y - before[i]!.y).toBeLessThan(0.06 / SNOW_FPS); // the whole screen takes over 16 s
      expect(Math.abs(flakeX(f) - flakeX(before[i]!))).toBeLessThan(0.001);
    });
    for (let i = 0; i < SNOW_FPS * 120; i++) advance(flakes, 1 / SNOW_FPS); // two minutes
    for (const f of flakes) {
      expect(f.y).toBeGreaterThan(-0.05);
      expect(f.y).toBeLessThan(1.05);
      expect(f.x).toBeGreaterThan(-0.05);
      expect(f.x).toBeLessThan(1.05);
    }
  });

  it('do not leap after a long pause', () => {
    const flakes = makeFlakes();
    const before = flakes.map((f) => f.y);
    advance(flakes, 3600);
    flakes.forEach((f, i) => expect(Math.abs(f.y - before[i]!)).toBeLessThan(0.01));
    advance(flakes, -5);
    advance(flakes, Number.NaN);
    for (const f of flakes) expect(Number.isFinite(f.y) && Number.isFinite(f.x)).toBe(true);
  });

  it('are fainter over the greeting and the clock than over the rest', () => {
    expect(quiet(0.1, 0.05)).toBeLessThan(0.5);
    expect(quiet(0.9, 0.05)).toBeLessThan(0.7);
    expect(quiet(0.1, 0.05)).toBeLessThan(quiet(0.9, 0.05));
    expect(quiet(0.1, 0.5)).toBe(1);
    expect(quiet(0.9, 0.9)).toBe(1);
  });

  it('are drawn at 30 frames a second at most', () => {
    expect(SNOW_FPS).toBe(30);
    // A 60 Hz screen: every second frame. A 120 Hz one: every fourth.
    for (const hz of [60, 120, 144]) {
      let last = 0;
      let drawn = 0;
      for (let frame = 1; frame <= hz * 10; frame++) {
        const now = frame * 1000 / hz;
        if (frameDue(now, last)) { drawn++; last = now; }
      }
      expect(drawn / 10, `${hz} Hz`).toBeLessThanOrEqual(30.5);
      expect(drawn / 10, `${hz} Hz`).toBeGreaterThan(24);
    }
  });
});
