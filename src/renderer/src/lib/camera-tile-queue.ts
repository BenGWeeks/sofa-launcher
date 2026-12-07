/**
 * Home-screen camera tiles connect a few at a time: eight cameras starting together would open
 * eight Home Assistant sessions (and decoders) in the same instant. A tile holds its turn from
 * asking for the stream until its first frame, or until it gives up.
 */
export const TILE_START_CONCURRENCY = 2;
/** No picture this long after starting: the attempt is abandoned and retried later. */
export const TILE_START_TIMEOUT_MS = 30_000;

export interface Turn { ready: Promise<void>; release(): void }
export class StartQueue {
  private running = 0;
  private waiting: (() => void)[] = [];
  constructor(private limit = TILE_START_CONCURRENCY) {}
  /** `ready` resolves when it is this caller's turn. `release` (safe to repeat) ends the turn, or leaves the queue. */
  acquire(): Turn {
    let state: 'waiting' | 'running' | 'done' = 'waiting';
    let go!: () => void;
    const ready = new Promise<void>(resolve => { go = () => { state = 'running'; this.running++; resolve(); }; });
    if (this.running < this.limit) go(); else this.waiting.push(go);
    return { ready, release: () => {
      if (state === 'running') { this.running--; this.waiting.shift()?.(); }
      else if (state === 'waiting') this.waiting = this.waiting.filter(value => value !== go);
      state = 'done';
    } };
  }
}
/** One queue for every tile on the page. */
export const tileStarts = new StartQueue();

/** Wait before trying a failed or stalled tile again: 5 s, doubling to a minute. Never a tight loop. */
export function retryDelay(failures: number): number {
  return Math.min(60_000, 5_000 * 2 ** Math.min(10, Math.max(0, failures - 1)));
}
