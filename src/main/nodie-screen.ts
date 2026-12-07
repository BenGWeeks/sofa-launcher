/**
 * Telling Nod.ie what is in front, for "Hey Nodie": "home" while Sofa's home screen is, "app"
 * for everything else (an app, the panel over one, the lock screen). The voice bar and toasts
 * are neither. One request on her voice socket, `{"v":1,"type":"screen","value":…}`, answered
 * `{"type":"ok","screen":…}`; only sent to a Nod.ie whose `ping` offers `screen`.
 *
 * The sender follows the presence sender (nodie-presence.ts): a real change always sends, even
 * the same word again; the timer repeats it every 30 s (a restarted Nod.ie knows nothing, and
 * she stops trusting an old report); at most one send per 2 s, the newest value winning.
 */
import { connect } from 'node:net';
import { FrameDecoder, jsonFrame } from './voice-frames';

export type NodieScreen = 'home' | 'app';

/** "home" only for Sofa's home screen in front of an unlocked session. */
export function nodieScreen(state: { homeInFront: boolean; locked: boolean }): NodieScreen {
  return state.homeInFront && !state.locked ? 'home' : 'app';
}

/**
 * Tell her over her socket. True only when she answers ok with the same word; false when there
 * is no socket, she answers anything else, or nothing comes within `timeoutMs`. Never rejects.
 */
export function sendScreenToSocket(path: string | null, value: NodieScreen, timeoutMs = 2000): Promise<boolean> {
  if (!path) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let done = false;
    const decoder = new FrameDecoder();
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const socket = connect(path);
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once('connect', () => socket.write(jsonFrame({ v: 1, type: 'screen', value })));
    socket.on('data', (chunk: Buffer) => {
      try {
        for (const frame of decoder.push(chunk)) {
          if (frame.kind !== 'json') continue;
          return finish(frame.message.type === 'ok' && frame.message.screen === value);
        }
      } catch { finish(false); }
    });
    socket.once('error', () => finish(false));
    socket.once('close', () => finish(false));
  });
}

export interface NodieScreenDeps {
  /** What her `ping` offers; null when she isn't there. Asked before every send. */
  caps: () => Promise<string[] | null>;
  /** sendScreenToSocket: true when she answered ok. */
  send: (value: NodieScreen) => Promise<boolean>;
  log?: (line: string) => void;
  /** Wait before sending, so a state that flickers while windows change hands is sent once. */
  settleMs?: number;
  /** The least time between two sends. */
  gapMs?: number;
  /** How often the same value is repeated. */
  repeatMs?: number;
  /** After a send that failed (or a Nod.ie that takes no reports), how long before the timer tries again. */
  retryMs?: number;
  delay?: (ms: number) => Promise<void>;
  now?: () => number;
}

export class NodieScreenSender {
  private wanted: NodieScreen | null = null;
  /** What she was last told, and answered ok to; null when she hasn't been. */
  private told: NodieScreen | null = null;
  /** Send even though `wanted` is what she was told. */
  private dirty = false;
  private busy = false;
  private waiters: (() => void)[] = [];
  private triedAt = -Infinity;
  private retryAt = -Infinity;
  private lastLine = '';

  constructor(private readonly deps: NodieScreenDeps) {}

  private now(): number { return (this.deps.now ?? Date.now)(); }

  /** What is in front changed: send, whatever was sent before. */
  changed(value: NodieScreen): void {
    this.wanted = value;
    this.dirty = true;
    void this.pump();
  }

  /** The timer: send when the value differs from what she was told, and every `repeatMs` to repeat it. */
  tick(value: NodieScreen): void {
    this.wanted = value;
    void this.pump();
  }

  /** Resolves once nothing is on its way to her: at once when nothing is. Never rejects. */
  settled(): Promise<void> {
    return this.busy ? new Promise((resolve) => { this.waiters.push(resolve); }) : Promise.resolve();
  }

  private pending(): boolean {
    if (this.wanted === null) return false;
    if (this.dirty) return true;
    const now = this.now();
    if (this.wanted !== this.told) return now >= this.retryAt;
    return now - this.triedAt >= (this.deps.repeatMs ?? 30_000);
  }

  /** One line per outcome, however often it repeats. */
  private log(line: string): void {
    if (line === this.lastLine) return;
    this.lastLine = line;
    this.deps.log?.(line);
  }

  private async pump(): Promise<void> {
    if (this.busy) return; // the loop already running picks the newest value up
    this.busy = true;
    const delay = this.deps.delay ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    try {
      while (this.pending()) {
        await delay(Math.max(this.deps.settleMs ?? 300, this.triedAt + (this.deps.gapMs ?? 2000) - this.now()));
        if (!this.pending()) continue;
        const value = this.wanted!;
        this.dirty = false;
        const caps = await this.deps.caps().catch(() => null);
        const ok = !!caps?.includes('screen') && await this.deps.send(value).catch(() => false);
        this.triedAt = this.now();
        if (ok) {
          this.told = value;
          this.retryAt = -Infinity;
          this.log(`Nodie: screen ${value}`);
        } else {
          this.told = null;
          this.retryAt = this.triedAt + (this.deps.retryMs ?? 30_000);
          this.log(`Nodie: screen not sent (${!caps ? 'no voice service' : caps.includes('screen') ? 'no answer' : 'this Nod.ie takes no screen reports'})`);
        }
      }
    } catch {
      this.dirty = false;
      this.told = null;
      this.retryAt = this.now() + (this.deps.retryMs ?? 30_000);
    } finally {
      this.busy = false;
      for (const done of this.waiters.splice(0)) done();
    }
  }
}
