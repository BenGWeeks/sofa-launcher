/**
 * Whether the voice bar can really be seen. The bar is drawn by the page in the toast window, so
 * that takes a page that is there and answers, a window that is showing, and nothing of Sofa's
 * own above it (the launch cover is). An app's dictation opens the microphone only behind a bar
 * this has confirmed, and is told (`lost`) the moment that stops being true.
 *
 * The page says for itself when it is there (`mounted`, sent once its listeners are in place) and
 * when it has drawn a bar that asked for that (`drawn`): neither is guessed from loading events.
 */
import type { VoiceBarView } from '@shared/types';

/** As much of a BrowserWindow as this uses. */
export interface BarHost {
  isDestroyed(): boolean;
  isVisible(): boolean;
  on(event: 'hide' | 'closed' | 'unresponsive' | 'responsive', listener: () => void): unknown;
  webContents: {
    on(event: 'render-process-gone', listener: () => void): unknown;
    on(event: 'did-start-navigation', listener: (details: { isMainFrame: boolean; isSameDocument: boolean }) => void): unknown;
  };
}

export class BarWindow {
  private window: BarHost | null = null;
  private there = false;
  private hung = false;
  private covered = false;
  /** A bar is up. */
  private up = false;
  /** Its number, if it asked to be confirmed (`confirm`). */
  private current: number | null = null;
  private last = 0;
  private confirmed: () => void = () => undefined;

  constructor(private readonly deps: {
    show(view: VoiceBarView): void;
    /** The page can show something (again): it has come up, or answers after hanging. */
    ready(): void;
    /** A bar could no longer be seen, with why: whoever relies on it must stop. */
    lost(why: string): void;
  }) {}

  /** The page can show something: what Record, "Hey Nodie" and toasts need. */
  get ready(): boolean { return !!this.window && !this.window.isDestroyed() && this.there && !this.hung; }
  /** A bar put up now would be seen: what opening the microphone for an app needs as well. */
  get clear(): boolean { return this.ready && !this.covered; }

  watch(window: BarHost): void {
    this.window = window;
    const gone = (why: string) => { this.there = false; this.lose(why); };
    window.webContents.on('did-start-navigation', (details) => { if (details.isMainFrame && !details.isSameDocument) gone('its page is loading'); });
    window.webContents.on('render-process-gone', () => gone('its page has died'));
    window.on('closed', () => gone('its window was closed'));
    window.on('unresponsive', () => { this.hung = true; this.lose('its page does not answer'); });
    window.on('responsive', () => { if (this.hung) { this.hung = false; if (this.ready) this.deps.ready(); } });
    // Taking a bar down hides the window too, but not before `put(null)`.
    window.on('hide', () => { if (this.up && (window.isDestroyed() || !window.isVisible())) this.lose('its window was hidden'); });
  }

  /** The page is up, with its listeners in place. A page that can say so is not hung either. */
  mounted(): void {
    this.there = true;
    this.hung = false;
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

  private seen(id: number): boolean { return this.current === id && this.clear && this.window!.isVisible(); }

  private lose(why: string): void {
    this.current = null;
    this.deps.lost(why);
  }
}
