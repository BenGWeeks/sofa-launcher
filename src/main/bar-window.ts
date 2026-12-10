/**
 * Whether the voice bar can really be seen. The bar is drawn by the page in the toast window, so
 * that takes a page that is there and answers, a window that is showing, and nothing of Sofa's
 * own above it (the launch cover is). An app's dictation opens the microphone only behind a bar
 * this has confirmed, and is told (`lost`) the moment that stops being true.
 *
 * Whether the page is there is asked of the page itself, again and again until it answers, so one
 * lost message never leaves Record or "Hey Nodie" off. Each time that comes into doubt (it loads,
 * dies, hangs) the number asked goes up, so a late answer from before counts for nothing.
 * A bar that asked for it is confirmed the same way, by its own number (`drawn`).
 */
import type { VoiceBarView } from '@shared/types';

/** A page that has loaded and not answered is asked again this often. */
export const ASK_AGAIN_MS = 1000;

/** As much of a BrowserWindow as this uses. */
export interface BarHost {
  isDestroyed(): boolean;
  isVisible(): boolean;
  on(event: 'hide' | 'closed' | 'unresponsive' | 'responsive', listener: () => void): unknown;
  webContents: {
    on(event: 'render-process-gone' | 'did-finish-load', listener: () => void): unknown;
    on(event: 'did-start-navigation', listener: (details: { isMainFrame: boolean; isSameDocument: boolean }) => void): unknown;
  };
}

export class BarWindow {
  private window: BarHost | null = null;
  /** The page has answered the number it was last asked. */
  private there = false;
  private asked = 0;
  /** Asked, and not answered yet. */
  private asking: unknown = null;
  /** Sofa's launch cover is above it (`cover`). */
  covered = false;
  /** A bar is up. */
  private up = false;
  /** Its number, if it asked to be confirmed (`confirm`). */
  private current: number | null = null;
  private last = 0;
  private confirmed: () => void = () => undefined;

  constructor(private readonly deps: {
    show(view: VoiceBarView): void;
    /** Ask the page whether it is there: it is to answer with the same number (`answered`). */
    ask(id: number): void;
    /** The page can show something (again): it has come up, or answers after hanging. */
    ready(): void;
    /** A bar could no longer be seen, with why: whoever relies on it must stop. */
    lost(why: string): void;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (timer: unknown) => void;
  }) {}

  /** The page can show something: what Record, "Hey Nodie" and toasts need. */
  get ready(): boolean { return !!this.window && !this.window.isDestroyed() && this.there; }
  /** A bar put up now would be seen: what opening the microphone for an app needs as well. */
  get clear(): boolean { return this.ready && !this.covered; }

  watch(window: BarHost): void {
    this.window = window;
    window.webContents.on('did-start-navigation', (details) => { if (details.isMainFrame && !details.isSameDocument) this.doubt('its page is loading'); });
    window.webContents.on('did-finish-load', () => { if (!this.there) this.ask(); });
    window.webContents.on('render-process-gone', () => this.doubt('its page has died'));
    window.on('closed', () => this.doubt('its window was closed'));
    window.on('unresponsive', () => { this.doubt('its page does not answer'); this.ask(); });
    window.on('responsive', () => { if (this.asking !== null) this.ask(); });
    // Taking a bar down hides the window too, but not before `put(null)`.
    window.on('hide', () => { if (this.up && (window.isDestroyed() || !window.isVisible())) this.lose('its window was hidden'); });
  }

  /** The page is up, with its listeners in place, and answers what it was asked. */
  answered(id: unknown): void {
    if (id !== this.asked || this.there) return;
    this.there = true;
    this.stopAsking();
    this.deps.ready();
  }

  /** Sofa's launch cover goes above the toast window, or comes down again. */
  cover(above: boolean): void {
    this.covered = above;
    if (above) this.lose('the launch cover is over it');
  }

  /** What the bar shows has changed (null: it is down). */
  put(view: VoiceBarView | null): void {
    this.up = view !== null;
    this.current = view?.confirm ?? null;
  }

  /**
   * Put a bar up. Resolves once the page has drawn it, with a way to ask whether that same bar is
   * still to be seen. May never resolve: the caller stops waiting.
   */
  draw(view: VoiceBarView): Promise<() => boolean> {
    return new Promise((resolve) => {
      const id = ++this.last;
      this.confirmed = () => resolve(() => this.seen(id));
      this.deps.show({ ...view, confirm: id });
    });
  }

  /** The page has drawn the bar numbered `id`. */
  drawn(id: unknown): void {
    if (typeof id === 'number' && this.seen(id)) this.confirmed();
  }

  /** The page may not be there any more: what it says next counts only for the next number. */
  private doubt(why: string): void {
    this.there = false;
    this.asked++;
    this.stopAsking();
    this.lose(why);
  }

  private ask(): void {
    this.stopAsking();
    if (!this.window || this.window.isDestroyed()) return;
    this.asking = (this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms).unref()))(() => this.ask(), ASK_AGAIN_MS);
    try { this.deps.ask(this.asked); } catch { /* it is asked again */ }
  }

  private stopAsking(): void {
    (this.deps.clearTimer ?? ((timer) => clearTimeout(timer as NodeJS.Timeout)))(this.asking);
    this.asking = null;
  }

  private seen(id: number): boolean { return this.current === id && this.clear && this.window!.isVisible(); }

  private lose(why: string): void {
    this.current = null;
    this.deps.lost(why);
  }
}
