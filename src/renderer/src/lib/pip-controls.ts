/**
 * The screen-in-screen pop-up's controls: a volume row for each window of the pair (Down, Up,
 * Mute), then its actions two to a row. Pure, so the remote's movement can be unit-tested.
 */

/** Where the highlight is: a row, and a button along it. */
export interface GridFocus { row: number; col: number }

/** One app's own sound, as main's `pipAudio` answers it. */
export interface AudioLevel { available: boolean; volume: number; muted: boolean }

/** The buttons of a volume row, left to right. */
export const VOLUME_ACTIONS = ['down', 'up', 'mute'] as const;
export type VolumeAction = (typeof VOLUME_ACTIONS)[number];

/**
 * Arrows over rows of different lengths (`rows`: the number of buttons in each). Left/Right
 * stay on the row; Up/Down keep the column where the next row has it, or take its last
 * button. The highlight never wraps and never leaves the grid.
 */
export function moveGridFocus(at: GridFocus, key: string, rows: readonly number[]): GridFocus {
  const lengths = rows.filter((n) => n > 0);
  if (!lengths.length) return { row: 0, col: 0 };
  const row = Math.max(0, Math.min(at.row, lengths.length - 1));
  const last = (r: number) => lengths[r]! - 1;
  const col = Math.max(0, Math.min(at.col, last(row)));
  switch (key) {
    case 'ArrowLeft': return { row, col: Math.max(0, col - 1) };
    case 'ArrowRight': return { row, col: Math.min(last(row), col + 1) };
    case 'ArrowUp': { const r = Math.max(0, row - 1); return { row: r, col: Math.min(col, last(r)) }; }
    case 'ArrowDown': { const r = Math.min(lengths.length - 1, row + 1); return { row: r, col: Math.min(col, last(r)) }; }
    default: return { row, col };
  }
}

/** Split a list into rows of `size`. */
export function inRows<T>(items: readonly T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size));
  return rows;
}

/** A volume row's level: still asking, no sound to control yet, muted, or the percentage. */
export function levelText(level: AudioLevel | null): string {
  if (!level) return 'Checking…';
  if (!level.available) return 'No sound yet';
  return level.muted ? 'Muted' : `${level.volume}%`;
}

// ---- keeping the pop-up off the inset ---------------------------------------------------------

export interface Size { width: number; height: number }
export interface Rect extends Size { x: number; y: number }

const INSET_SIZES = [0.3, 0.4, 0.5];

/** The gap main leaves between the inset and the screen's edges (pip.ts insetBounds), kept between the box and the inset too. */
export function insetMargin(screen: Size): number {
  return Math.max(12, Math.round(screen.width * 0.015));
}

/**
 * Where main puts the inset (pip.ts insetBounds) on a screen of this size, its origin at 0,0:
 * corner 0 bottom-right, 1 bottom-left, 2 top-left, 3 top-right; size 30%, 40% or 50% of the width.
 */
export function insetRect(screen: Size, corner: number, size: number): Rect {
  const margin = insetMargin(screen);
  const width = Math.round(Math.min(screen.width * INSET_SIZES[size % INSET_SIZES.length]!, (screen.height - margin * 2) * 16 / 9));
  const height = Math.round(width * 9 / 16);
  return {
    x: corner === 0 || corner === 3 ? screen.width - width - margin : margin,
    y: corner < 2 ? screen.height - height - margin : margin,
    width, height,
  };
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/**
 * The part of the screen the pop-up's box may use, so it never covers the inset: the whole
 * screen when the box, centred, is clear of it; otherwise the side away from it. Beside the
 * inset (the full height) is preferred, then above or below it (the full width), whichever
 * the box fits; if it fits neither, the one that shows more of it (the box then shrinks to fit).
 */
export function boxRegion(screen: Size, inset: Rect | null, box: Size): Rect {
  const full = { x: 0, y: 0, width: screen.width, height: screen.height };
  if (!inset) return full;
  const gap = insetMargin(screen);
  const centred = { x: (screen.width - box.width) / 2, y: (screen.height - box.height) / 2, width: box.width, height: box.height };
  const around = { x: inset.x - gap, y: inset.y - gap, width: inset.width + gap * 2, height: inset.height + gap * 2 };
  if (!intersects(centred, around)) return full;
  const right = inset.x + inset.width / 2 > screen.width / 2;
  const bottom = inset.y + inset.height / 2 > screen.height / 2;
  const beside = right
    ? { x: 0, y: 0, width: Math.max(0, inset.x - gap), height: screen.height }
    : { x: inset.x + inset.width + gap, y: 0, width: Math.max(0, screen.width - inset.x - inset.width - gap), height: screen.height };
  const across = bottom
    ? { x: 0, y: 0, width: screen.width, height: Math.max(0, inset.y - gap) }
    : { x: 0, y: inset.y + inset.height + gap, width: screen.width, height: Math.max(0, screen.height - inset.y - inset.height - gap) };
  const fits = (r: Rect) => box.width <= r.width && box.height <= r.height;
  if (fits(beside)) return beside;
  if (fits(across)) return across;
  const shown = (r: Rect) => Math.min(box.width, r.width) * Math.min(box.height, r.height);
  return shown(beside) >= shown(across) ? beside : across;
}
