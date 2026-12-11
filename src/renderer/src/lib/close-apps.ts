/**
 * Menu → "Close apps…" in the slide-up panel: what OK asks main for, what a row says, where the
 * focus goes, and which answers still belong to the list on screen. Apart from Panel.svelte so it
 * can be tested without Electron. Every close asks "Close X?" first, for the row's token (its id
 * and what it launches); main closes only if the id still launches that ('changed' otherwise).
 * The row's "Playing" is only what it was when listed.
 */
import type { CloseAppResult, RunningAppRow, RunningAppsList } from '@shared/types';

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

/** The same app as listed: its id and its row's token (an id a reload gives another app is another row). */
export function sameRow(row: Confirming | RunningAppRow | null, other: Confirming | null): boolean {
  return !!row && !!other && row.id === other.id && row.token === other.token;
}

/**
 * The line under a row's name. "Playing" is a hint only: every close asks first. `closing`: the
 * row being closed now. `after`: the name of the app being closed, when this row's second OK is
 * waiting for that close to be answered.
 */
export function rowNote(row: RunningAppRow, confirming: Confirming | null, closing: Confirming | null = null, after: string | null = null): string {
  if (sameRow(row, closing)) return 'Closing…';
  if (confirming?.id === row.id) return after ? `Close ${row.name}? after ${after} closes` : `Close ${row.name}? OK again`;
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

/** How long a close is waited for before the page gives up on it (main keeps closing it). */
export const CLOSE_LIMIT_MS = 10_000;

/** A close main had not answered in time: its late answer, if it ever comes, is not used. */
export class CloseTimedOut extends Error {}

/**
 * One close at a time for the page, whichever opening of the list asked for it. The list is
 * mounted afresh each time it is opened, so a guard of its own would be new each time: Back and
 * Close apps… again while main is still closing an app could send a second close before the
 * first was answered. This one lives as long as the page. Each close is waited for at most
 * `limitMs`: one that main never answers can't leave every later close refused. Asked again after
 * that, main gives the same close's answer if it is still closing that app (closeRunningApp).
 */
export class CloseGuard<T = unknown, L = string> {
  private pending = false;
  private pendingLabel: L | null = null;
  private settled: Promise<T | undefined> = Promise.resolve(undefined);
  private readonly late = new Set<(answer: T) => void>();
  constructor(private readonly limitMs = CLOSE_LIMIT_MS) {}
  /**
   * An answer that came after the close was given up on (its rows are stale by then, and not
   * used): the list open now reads again. Returns the unsubscribe.
   */
  onLateAnswer(listener: (answer: T) => void): () => void {
    this.late.add(listener);
    return () => { this.late.delete(listener); };
  }
  /** A close has been sent and not yet answered (nor given up on). */
  get busy(): boolean { return this.pending; }
  /** What the close on its way is for (the label it was sent with), while busy. */
  get label(): L | null { return this.pending ? this.pendingLabel : null; }
  /** When the close on its way (if any) is over: its answer, or undefined if it failed or timed out. */
  whenIdle(): Promise<T | undefined> { return this.settled; }
  /** Sends it, if no other close is waiting; null when one is (nothing is sent). Rejects with CloseTimedOut after the limit. */
  run(send: () => Promise<T>, label: L | null = null): Promise<T> | null {
    if (this.pending) return null;
    this.pending = true;
    this.pendingLabel = label;
    let sent: Promise<T>;
    try { sent = send(); } catch (error) {
      this.pending = false;
      this.settled = Promise.resolve(undefined); // not an earlier close's answer
      return Promise.reject(error);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { timedOut = true; reject(new CloseTimedOut(`No answer to the close in ${this.limitMs / 1000} s`)); }, this.limitMs);
    });
    void sent.then((answer) => { if (timedOut) for (const listener of [...this.late]) listener(answer); }, () => undefined);
    const done = Promise.race([sent, limit]).finally(() => { clearTimeout(timer); this.pending = false; });
    this.settled = done.then((answer) => answer, () => undefined);
    return done;
  }
}

/** The page's own: the panel's window and Home's each have one, kept across openings of the list. */
export const pageCloses = new CloseGuard<CloseAppResult, Confirming>();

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
 * The list while Close apps is open, always as main read it (never filtered here). It is read
 * when Close apps opens, comes with each close's reply, and is read once more a little after a
 * close (`afterClosed`), for a window that lingers after it was told to close. Nothing else reads
 * it: an app that exits on its own meanwhile stays listed, and OK on it says it has already closed.
 * Main stamps each answer when it reads the running state; an answer no fresher than the one shown
 * is dropped, whichever arrives first. Stopped (Back, Home, the panel hidden): nothing more is read
 * or shown, and answers from that visit are dropped.
 */
export class CloseAppsList {
  private visit = 0;
  private shown = 0;
  private open = false;
  private lingerTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly read: () => Promise<RunningAppsList>,
    private readonly show: (rows: RunningAppRow[]) => void,
    private readonly lingerMs = 1500,
    /** A read of this visit failed. */
    private readonly failed: () => void = () => undefined,
  ) {}

  /** Close apps… opened: read the list now. */
  start(): void {
    this.stop();
    this.open = true;
    this.shown = 0;
    this.readNow();
  }

  /** Back, Home, or the panel hidden: drops every answer still on its way. */
  stop(): void {
    this.open = false;
    this.visit++;
    clearTimeout(this.lingerTimer);
    this.lingerTimer = undefined;
  }

  /** This visit: a close sent now gives it back with its reply. */
  get current(): number {
    return this.visit;
  }

  /** Shows the answer if it belongs to this visit and is fresher than the one shown. */
  apply(visit: number, answer: RunningAppsList): boolean {
    if (!this.open || visit !== this.visit || answer.stamp <= this.shown) return false;
    this.shown = answer.stamp;
    this.show(answer.rows);
    return true;
  }

  /**
   * Reads the list now. Resolves once that read has answered: true if it did (its rows shown, or
   * fresher ones already were), false if it failed or the list has gone meanwhile.
   */
  readNow(): Promise<boolean> {
    if (!this.open) return Promise.resolve(false);
    const visit = this.visit;
    return this.read().then((answer) => { this.apply(visit, answer); return this.open && visit === this.visit; }, () => {
      if (this.open && visit === this.visit) this.failed();
      return false;
    });
  }

  afterClosed(): void {
    if (!this.open) return;
    clearTimeout(this.lingerTimer);
    this.lingerTimer = setTimeout(() => { this.lingerTimer = undefined; this.readNow(); }, this.lingerMs);
  }
}
