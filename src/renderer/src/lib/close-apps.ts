/**
 * Menu → "Close apps…" in the slide-up panel: what OK asks main for, what a row says, where the
 * focus goes, and which answers still belong to the list on screen. Apart from Panel.svelte so it
 * can be tested without Electron. Whether a close needs a second OK is decided by main at the
 * moment of closing (its answer 'confirm'); the row's "Playing" is only what it was when listed.
 */
import type { RunningAppRow } from '@shared/types';

/** A "Close X?" showing: the app, and main's token for what it asked about. */
export interface Confirming {
  id: string;
  token: string;
}

/**
 * OK on a row: null for Nod.ie or a keepOnClose app (never closed here); else a close, with the
 * token of the "Close X?" showing for that row (the second OK), or null (a first OK).
 */
export function closeRequest(row: RunningAppRow, confirming: Confirming | null): { token: string | null } | null {
  return row.closable ? { token: confirming?.id === row.id ? confirming.token : null } : null;
}

/** The line under a row's name. */
export function rowNote(row: RunningAppRow, confirming: Confirming | null): string {
  if (!row.closable) return 'Keeps running';
  if (confirming?.id === row.id) return `Close ${row.name}? OK again`;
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

/**
 * Each opening of the list is a visit with its own number. An answer is used only while the
 * list is open and on the visit that asked for it: one from an earlier visit (Back, then Close
 * apps… again) is dropped, so it can't move the focus onto another app.
 */
export class Visits {
  private current = 0;
  private open = false;
  /** The list opened: the number its answers must carry. */
  start(): number { this.open = true; return ++this.current; }
  /** The list closed (Back, or the panel shown again): every answer still on its way is dropped. */
  end(): void { this.open = false; this.current++; }
  /** The visit now, for a request made during it. */
  get token(): number { return this.current; }
  fresh(token: number): boolean { return this.open && token === this.current; }
}
