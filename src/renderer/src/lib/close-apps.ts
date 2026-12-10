/**
 * Menu → "Close apps…" in the slide-up panel: what OK does on a row, what the row says, and
 * where the focus goes. Apart from Panel.svelte so it can be tested without Electron.
 */
import type { RunningAppRow } from '@shared/types';

/** keeps-running: Nod.ie or keepOnClose, never closed here. confirm: it is playing, so OK asks first. */
export type CloseStep = 'close' | 'confirm' | 'keeps-running';

/** OK on a row. A silent app closes at once; a playing one on a second OK, while "Close X?" is showing. */
export function closeStep(row: RunningAppRow, confirming: string | null): CloseStep {
  if (!row.closable) return 'keeps-running';
  return !row.playing || confirming === row.id ? 'close' : 'confirm';
}

/** The line under a row's name. */
export function rowNote(row: RunningAppRow, confirming: string | null): string {
  if (!row.closable) return 'Keeps running';
  if (confirming === row.id) return `Close ${row.name}? OK again`;
  return row.playing ? 'Playing' : '';
}

/** Left/Right along the list, stopping at its ends. */
export function moveCloseFocus(index: number, key: string, count: number): number {
  if (count <= 0) return 0;
  if (key === 'ArrowLeft') return Math.max(0, index - 1);
  if (key === 'ArrowRight') return Math.min(count - 1, index + 1);
  return Math.min(index, count - 1);
}

/** After the list is read again: stay on the same app if it is still there, else on the same place. */
export function focusAfterRefresh(rows: RunningAppRow[], previousId: string | null, index: number): number {
  const same = previousId ? rows.findIndex((r) => r.id === previousId) : -1;
  return same >= 0 ? same : Math.max(0, Math.min(index, rows.length - 1));
}
