import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

/**
 * Is the system's sound (the default output) muted?
 *
 * Outside screen-in-screen the remote's Mute and volume buttons belong to the desktop, whose
 * own volume display appears under Sofa's full-screen windows. So Sofa watches the default
 * sink itself (`pactl subscribe`, or a poll where that is unavailable) and shows it.
 */

/** "Mute: yes" / "Mute: no" from `pactl get-sink-mute` (run with LC_ALL=C); null if unreadable. */
export function parseSinkMute(output: string): boolean | null {
  const answer = /^\s*Mute:\s*(yes|no)\s*$/im.exec(output)?.[1]?.toLowerCase();
  return answer === undefined ? null : answer === 'yes';
}

/**
 * Does this `pactl subscribe` line call for another look? A sink changing (mute, volume), a
 * sink appearing or going, or the server changing (a new default sink). Streams, sources and
 * clients do not.
 */
export function isSinkEvent(line: string): boolean {
  return /^Event '(change|new|remove)' on (sink|server) #\d+\s*$/.test(line.trim());
}

export interface MuteSubscription { stop(): void }

export interface MuteSources {
  /** The output of `pactl get-sink-mute @DEFAULT_SINK@`. */
  query(): Promise<string>;
  /** Start `pactl subscribe`: a line per event; `onExit` once when it ends or cannot start. */
  subscribe(onLine: (line: string) => void, onExit: () => void): MuteSubscription;
}

export interface MuteOptions {
  /** Several events (a held volume button) lead to one look, this long after the first. */
  debounceMs?: number;
  /** Look this often while the subscriber is not running. */
  pollMs?: number;
  /** Wait before restarting a subscriber that ended; doubles each time, up to `maxBackoffMs`. */
  backoffMs?: number;
  maxBackoffMs?: number;
  /** A subscriber that ran this long was healthy: the next restart starts from `backoffMs` again. */
  stableMs?: number;
  now?: () => number;
}

/** `initial`: the first reading after start (not a change the viewer just made). */
export type MuteListener = (muted: boolean, initial: boolean) => void;

export class SystemMuteWatcher {
  private state: boolean | null = null;
  private running = false;
  private subscription: MuteSubscription | null = null;
  private subscribedAt = 0;
  private backoff: number;
  private restartTimer: ReturnType<typeof setTimeout> | undefined;
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private querying = false;
  private again = false;
  private readonly options: Required<MuteOptions>;

  constructor(private readonly sources: MuteSources, private readonly onChange: MuteListener, options: MuteOptions = {}) {
    this.options = { debounceMs: 150, pollMs: 5000, backoffMs: 1000, maxBackoffMs: 60_000, stableMs: 10_000, now: Date.now, ...options };
    this.backoff = this.options.backoffMs;
  }

  /** True only when the default output is known to be muted. */
  get muted(): boolean { return this.state === true; }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.refresh();
    this.subscribe();
  }

  /** Stop the subscriber and every timer; nothing is reported afterwards. */
  dispose(): void {
    this.running = false;
    clearTimeout(this.restartTimer);
    clearTimeout(this.debounceTimer);
    this.debounceTimer = undefined;
    this.stopPolling();
    const subscription = this.subscription;
    this.subscription = null;
    try { subscription?.stop(); } catch { /* already gone */ }
  }

  private subscribe(): void {
    if (!this.running) return;
    let ended = false;
    const exit = () => {
      if (ended) return;
      ended = true;
      if (this.subscription === started) this.subscription = null;
      this.subscriberEnded();
    };
    let started: MuteSubscription | null = null;
    try {
      this.subscribedAt = this.options.now();
      started = this.sources.subscribe((line) => {
        if (!ended && this.running && isSinkEvent(line)) this.schedule();
      }, exit);
    } catch {
      return exit();
    }
    if (ended || !this.running) {
      try { started.stop(); } catch { /* already gone */ }
      return;
    }
    this.subscription = started;
    this.stopPolling();
    // Anything that changed while no subscriber was listening.
    this.schedule();
  }

  private subscriberEnded(): void {
    if (!this.running) return;
    if (this.options.now() - this.subscribedAt >= this.options.stableMs) this.backoff = this.options.backoffMs;
    const wait = this.backoff;
    this.backoff = Math.min(this.backoff * 2, this.options.maxBackoffMs);
    // Until it is back, look every few seconds instead.
    this.pollTimer ??= setInterval(() => this.refresh(), this.options.pollMs);
    clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => this.subscribe(), wait);
  }

  private stopPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = undefined;
  }

  private schedule(): void {
    this.debounceTimer ??= setTimeout(() => {
      this.debounceTimer = undefined;
      this.refresh();
    }, this.options.debounceMs);
  }

  /** One query at a time; an event during a query leads to one more afterwards. */
  private refresh(): void {
    if (!this.running) return;
    if (this.querying) { this.again = true; return; }
    this.querying = true;
    let reading: Promise<string>;
    try { reading = Promise.resolve(this.sources.query()); } catch (error) { reading = Promise.reject(error); }
    void reading.then(parseSinkMute, () => null).then((muted) => {
      this.querying = false;
      if (!this.running) return;
      // Unreadable (no pactl, no sound server yet): keep what was last known.
      if (muted !== null && muted !== this.state) {
        const initial = this.state === null;
        this.state = muted;
        try { this.onChange(muted, initial); } catch { /* a listener's failure is not ours */ }
      }
      if (this.again) { this.again = false; this.refresh(); }
    });
  }
}

/** pactl answers in the session's language: ask in C so "Mute: yes" and "Event 'change'" parse. */
const pactlEnv = () => ({ ...process.env, LC_ALL: 'C' });

export const pactlSources: MuteSources = {
  query: () => new Promise((resolve, reject) => {
    execFile('pactl', ['get-sink-mute', '@DEFAULT_SINK@'], { timeout: 3000, maxBuffer: 100_000, env: pactlEnv() },
      (error, stdout) => error ? reject(error) : resolve(String(stdout)));
  }),
  subscribe: (onLine, onExit) => {
    const child = spawn('pactl', ['subscribe'], { stdio: ['ignore', 'pipe', 'ignore'], env: pactlEnv() });
    child.once('error', onExit);
    child.once('exit', onExit);
    const lines = createInterface({ input: child.stdout! });
    lines.on('line', onLine);
    return { stop: () => { lines.close(); child.kill(); } };
  },
};

export interface SystemMute { readonly muted: boolean; start(): void; dispose(): void }

/**
 * The launcher's watcher. Demo mode never runs pactl: the sound is "on", or muted with
 * `--demo-muted` (for the screenshot), and nothing is ever reported.
 */
export function createSystemMute(mode: { demo: boolean; demoMuted?: boolean }, onChange: MuteListener, sources: MuteSources = pactlSources): SystemMute {
  if (mode.demo) return { muted: !!mode.demoMuted, start: () => undefined, dispose: () => undefined };
  return new SystemMuteWatcher(sources, onChange);
}

/** The badge over apps: only while muted, and not where Home (which shows its own) or the panel is. */
export function muteBadgeVisible(state: { muted: boolean; homeInFront: boolean; panelOpen: boolean }): boolean {
  return state.muted && !state.homeInFront && !state.panelOpen;
}

export interface Rect { x: number; y: number; width: number; height: number }

/**
 * Where the badge sits: the screen's top-right corner inside a safe margin, small. With a
 * screen-in-screen inset in that corner (corner 3, see insetBounds), the top-left instead.
 */
export function muteBadgeBounds(screen: Rect, insetCorner?: number): Rect {
  const width = Math.round(screen.width * 0.1), height = Math.round(screen.height * 0.06);
  const marginX = Math.round(screen.width * 0.03), marginY = Math.round(screen.height * 0.04);
  return {
    x: insetCorner === 3 ? screen.x + marginX : screen.x + screen.width - width - marginX,
    y: screen.y + marginY,
    width, height,
  };
}
