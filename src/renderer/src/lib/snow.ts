/**
 * Falling snow behind the home screen's tiles (the Snowy night background). The sums live here,
 * away from the canvas, so they can be tested: Snow.svelte only draws what this says.
 *
 * Positions are fractions of the screen (0–1 across and down), so the snow looks the same at
 * 720p and 4K.
 */
import { backgroundMotion, type Background } from '@shared/backgrounds';

export const FLAKE_COUNT = 110;
/** Frames a second at most: snow this slow gains nothing from more. */
export const SNOW_FPS = 30;

/** `off`: no snow layer at all. `still`: flakes drawn once, never moved. `falling`: animated. */
export type SnowMode = 'off' | 'still' | 'falling';

export interface SnowConditions {
  background: Background;
  /** `[ui] background_motion`. */
  enabled: boolean;
  /** The desktop's "reduce motion" setting, or Sofa's own data-motion="reduce". */
  reducedMotion: boolean;
  /** Home is shown and in front (no app over it). */
  inFront: boolean;
  /** The page itself is visible (document.visibilityState). */
  visible: boolean;
}

/**
 * Whether there is snow, and whether it moves. It moves only while someone can see it: with an
 * app in front or the window hidden nothing is scheduled, so it costs no CPU there.
 */
export function snowMode(c: SnowConditions): SnowMode {
  if (!c.enabled || backgroundMotion(c.background) !== 'snow') return 'off';
  return c.reducedMotion || !c.inFront || !c.visible ? 'still' : 'falling';
}

export interface Flake {
  x: number;
  y: number;
  /** Radius, as a fraction of the screen's width. */
  r: number;
  /** Screen heights a second. */
  fall: number;
  /** Screen widths a second: a slight, steady drift. */
  drift: number;
  /** Sway: how far (fraction of the width), how fast (radians a second) and where in the swing. */
  sway: number;
  swaySpeed: number;
  phase: number;
  alpha: number;
}

/** A small seeded generator, so the same flakes are made every time (and in tests). */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Flakes spread over the whole screen: mostly small, slow and faint, a few nearer ones larger and quicker. */
export function makeFlakes(count = FLAKE_COUNT, random: () => number = seededRandom(1225)): Flake[] {
  return Array.from({ length: count }, () => {
    const near = random() ** 2.2; // 0 far … 1 near; most are far
    return {
      x: random(),
      y: random(),
      r: 0.0009 + near * 0.0026,
      fall: 0.018 + near * 0.03 + random() * 0.006, // the screen's height in about 20–55 s
      drift: 0.002 + random() * 0.004,
      sway: 0.003 + random() * 0.007,
      swaySpeed: 0.5 + random() * 0.7,
      phase: random() * Math.PI * 2,
      alpha: 0.18 + (1 - near) * 0.25 + random() * 0.08,
    };
  });
}

/** Move every flake on by `seconds`. One leaving the bottom or the right comes back in at the other side. */
export function advance(flakes: Flake[], seconds: number): void {
  // A long gap (the window was hidden, the machine slept) must not fling the snow across the screen.
  const dt = seconds > 0 ? Math.min(seconds, 0.1) : 0;
  for (const f of flakes) {
    f.phase += f.swaySpeed * dt;
    f.y += f.fall * dt;
    f.x += f.drift * dt;
    if (f.y > 1 + f.r * 4) f.y = -f.r * 4;
    if (f.x > 1.02) f.x -= 1.04;
  }
}

/** Where a flake is drawn across the screen: its place plus the swing of its sway. */
export const flakeX = (f: Flake): number => f.x + Math.sin(f.phase) * f.sway;

/**
 * How much of a flake's brightness is kept at a place on screen. The top left holds the greeting
 * and the top right the clock, both straight on the picture: snow there is fainter, so the words
 * always read. (Tiles, menus and every other part of Home are drawn over the snow.)
 */
export function quiet(x: number, y: number): number {
  const band = Math.min(1, Math.max(0, (y - 0.14) / 0.1)); // 0 down to 14% of the height, 1 from 24%
  const side = x < 0.5 ? 0.35 : 0.6;
  return side + (1 - side) * band;
}

/** True when the next frame is due: holds the animation to `fps` whatever the screen's own rate. */
export function frameDue(now: number, last: number, fps = SNOW_FPS): boolean {
  return now - last >= 1000 / fps - 1; // 1 ms of slack, so every second frame of a 60 Hz screen counts
}
