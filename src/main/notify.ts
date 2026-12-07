/**
 * Banners: a short line of text another program of the same login (Nod.ie, when she is off
 * screen) asks Sofa to show over whatever is playing. Silent, never focused, one at a time.
 *
 * This file is the rules only: what text is allowed, how often, and the queue. The window is
 * the toast overlay (index.ts, Toasts.svelte); the request is `notify` in control-server.ts.
 */

export const MAX_NOTIFY_CHARS = 140;
/** How long one banner stays up. */
export const NOTIFY_MS = 8000;
/** Banners waiting behind the one showing; a newer one pushes the oldest out. */
export const MAX_NOTIFY_QUEUE = 3;
/** Who may send a banner, and the pictures a banner may carry (never a path or an address). */
export const NOTIFY_SOURCES = ['nodie'] as const;
export const NOTIFY_ICONS = ['nodie'] as const;
export type NotifySource = typeof NOTIFY_SOURCES[number];
export type NotifyIcon = typeof NOTIFY_ICONS[number];
/** One banner, already checked. Without `icon` it carries Sofa's own. */
export interface Banner { text: string; icon?: NotifyIcon }

/** Characters, not UTF-16 halves: an emoji counts once. */
export const charCount = (text: string): number => [...text].length;

/**
 * Plain text for a banner, or null when it is not 1–140 characters once cleaned. White space
 * (new lines included) becomes single spaces; control characters and invisible format
 * characters (direction overrides and marks, zero-width characters, the byte-order mark) go.
 */
export function sanitizeNotifyText(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  // Half a surrogate pair is not text: refuse it rather than show a replacement box.
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text)) return null;
  const clean = text.replace(/\s+/gu, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/ {2,}/g, ' ').trim();
  const length = charCount(clean);
  return length === 0 || length > MAX_NOTIFY_CHARS ? null : clean;
}

/** The banners' own budget: at most `perMinute` in any minute, and `burst` in any `burstMs`. */
export class NotifyLimiter {
  private times: number[] = [];
  constructor(private perMinute = 4, private burst = 2, private burstMs = 10_000, private now: () => number = Date.now) {}
  take(): boolean {
    const t = this.now();
    this.times = this.times.filter((at) => t - at < 60_000);
    if (this.times.length >= this.perMinute) return false;
    if (this.times.filter((at) => t - at < this.burstMs).length >= this.burst) return false;
    this.times.push(t);
    return true;
  }
}

export interface NotifyQueueOptions {
  /** Put this banner on screen (it replaces the one before). */
  show(banner: Banner, ms: number): void;
  /** Nothing is left to show: take the banner off screen now. */
  clear(): void;
  ms?: number;
  max?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

/** One banner at a time, each for `ms`; up to `max` wait their turn, the oldest waiting one dropped first. */
export class NotifyQueue {
  private waiting: Banner[] = [];
  private timer: unknown = null;
  private showing = false;
  /** The banner on screen, so a pause can put it back in the queue. */
  private current: Banner | null = null;
  private paused = false;
  private readonly ms: number;
  private readonly max: number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;

  constructor(private options: NotifyQueueOptions) {
    this.ms = options.ms ?? NOTIFY_MS;
    this.max = options.max ?? MAX_NOTIFY_QUEUE;
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer as NodeJS.Timeout));
  }

  /** Banners waiting behind the one on screen. */
  get pending(): number { return this.waiting.length; }
  /** A banner is on screen, or one is waiting behind a pause. */
  get active(): boolean { return this.showing || this.waiting.length > 0; }

  push(banner: Banner): void {
    if (!this.showing && !this.paused) return this.present(banner);
    this.waiting.push(banner);
    while (this.waiting.length > this.max) this.waiting.shift();
  }

  /**
   * Something else has the top of the screen (the voice bar): take the banner down and show
   * nothing until resume(). The banner that was up goes back to the front of the queue and is
   * shown again, for its full time, afterwards.
   */
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    if (!this.showing) return;
    this.clearTimer(this.timer);
    this.timer = null;
    this.showing = false;
    if (this.current) this.waiting.unshift(this.current);
    this.current = null;
    this.options.clear();
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    const next = this.waiting.shift();
    if (next) this.present(next);
  }

  /** Drop everything, the banner on screen included (the screen locked, or Sofa is quitting). */
  cancel(): void {
    this.waiting = [];
    if (!this.showing) return;
    this.clearTimer(this.timer);
    this.timer = null;
    this.showing = false;
    this.current = null;
    this.options.clear();
  }

  private present(banner: Banner): void {
    this.showing = true;
    this.current = banner;
    this.options.show(banner, this.ms);
    this.timer = this.setTimer(() => {
      this.timer = null;
      const next = this.waiting.shift();
      if (next) return this.present(next);
      this.showing = false;
      this.current = null;
      this.options.clear();
    }, this.ms);
  }
}
