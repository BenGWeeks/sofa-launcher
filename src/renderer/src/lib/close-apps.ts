/**
 * Menu → "Close apps…" in the slide-up panel: what OK asks main for, what a row says, where the
 * focus goes, and which answers still belong to the list on screen. Apart from Panel.svelte so it
 * can be tested without Electron. Every close asks "Close X?" first, for the row's token (its id
 * and what it launches); main closes only if the id still launches that ('changed' otherwise).
 * The row's "Playing" is only what it was when listed.
 */
import type { RunningAppRow } from '@shared/types';

/** A "Close X?" showing: the app, and the token of the row it was asked for (what it reached when listed). */
export interface Confirming {
  id: string;
  token: string;
}

/**
 * OK on a row: the close, with the token confirmed, when "Close X?" shows for that row (the
 * second OK); else "Close X?" for that row, armed with the row's own token. Every close is asked
 * first: one OK never closes. (Nod.ie and keepOnClose apps aren't listed at all.)
 */
export function closeStep(row: RunningAppRow, confirming: Confirming | null): { ask: Confirming } | { close: string } {
  if (confirming?.id === row.id) return { close: confirming.token };
  return { ask: { id: row.id, token: row.token } };
}

/**
 * After the list is read again: "Close X?" stays only while its row is still there, still the
 * same snapshot. Gone or changed, it is dropped: no other row is ever armed by it.
 */
export function confirmingAfterRefresh(rows: RunningAppRow[], confirming: Confirming | null): Confirming | null {
  if (!confirming) return null;
  return rows.some((r) => r.id === confirming.id && r.token === confirming.token) ? confirming : null;
}

/** The line under a row's name. "Playing" is a hint only: every close asks first. */
export function rowNote(row: RunningAppRow, confirming: Confirming | null): string {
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

/**
 * The list while Close apps is open, always as main reads it (never filtered here: a brief
 * "not running" heals on the next read). Every read, and every close reply's rows, has a number;
 * an answer older than the one shown is dropped, so an earlier reply never overwrites a newer list.
 * `soon()` (Home's apps changed, a close answered) reads again after a short pause, one read for
 * a burst; `afterClosed()` once more a little later, for a window that lingers after it was told
 * to close. Stopped (Back, Home): nothing more is read or shown.
 */
export class CloseAppsList {
  private issued = 0;
  private shown = 0;
  private open = false;
  private soonTimer: ReturnType<typeof setTimeout> | undefined;
  private lingerTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly read: () => Promise<RunningAppRow[]>,
    private readonly show: (rows: RunningAppRow[]) => void,
    private readonly soonMs = 250,
    private readonly lingerMs = 1500,
  ) {}

  /** Close apps… opened: read the list now. */
  start(): void {
    this.stop();
    this.open = true;
    this.readNow();
  }

  /** Back, or Home: drops every answer still on its way. */
  stop(): void {
    this.open = false;
    this.shown = this.issued;
    clearTimeout(this.soonTimer);
    clearTimeout(this.lingerTimer);
    this.soonTimer = this.lingerTimer = undefined;
  }

  /** A number for a close about to be sent: its reply's rows count as a read made now. */
  ticket(): number {
    return ++this.issued;
  }

  /** Shows `rows` unless a newer answer is already shown (or the list was left). */
  apply(ticket: number, rows: RunningAppRow[]): boolean {
    if (!this.open || ticket <= this.shown) return false;
    this.shown = ticket;
    this.show(rows);
    return true;
  }

  readNow(): void {
    if (!this.open) return;
    const ticket = this.ticket();
    void this.read().then((rows) => this.apply(ticket, rows), () => undefined);
  }

  soon(): void {
    if (!this.open) return;
    clearTimeout(this.soonTimer);
    this.soonTimer = setTimeout(() => { this.soonTimer = undefined; this.readNow(); }, this.soonMs);
  }

  afterClosed(): void {
    if (!this.open) return;
    clearTimeout(this.lingerTimer);
    this.lingerTimer = setTimeout(() => { this.lingerTimer = undefined; this.readNow(); }, this.lingerMs);
  }
}
