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
