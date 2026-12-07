import { describe, expect, it } from 'vitest';
import { StartQueue, retryDelay } from '../src/renderer/src/lib/camera-tile-queue';

const settled = async (promise: Promise<void>) => { let done = false; void promise.then(() => { done = true; }); await Promise.resolve(); await Promise.resolve(); return done; };

describe('home tile stream starts', () => {
  it('lets only a few tiles connect at once, in order', async () => {
    const queue = new StartQueue(2);
    const turns = [queue.acquire(), queue.acquire(), queue.acquire(), queue.acquire()];
    expect(await Promise.all(turns.map(turn => settled(turn.ready)))).toEqual([true, true, false, false]);
    turns[0]!.release();
    expect(await Promise.all(turns.map(turn => settled(turn.ready)))).toEqual([true, true, true, false]);
    turns[0]!.release(); // repeating a release must not free a second place
    expect(await settled(turns[3]!.ready)).toBe(false);
    turns[2]!.release();
    expect(await settled(turns[3]!.ready)).toBe(true);
  });
  it('drops a tile that stops while it is still waiting', async () => {
    const queue = new StartQueue(1);
    const first = queue.acquire(); const gone = queue.acquire(); const last = queue.acquire();
    gone.release();
    first.release();
    expect(await settled(gone.ready)).toBe(false);
    expect(await settled(last.ready)).toBe(true);
  });
  it('waits longer after each failure, up to a minute', () => {
    expect([1, 2, 3, 4, 5, 6, 50, 5000].map(retryDelay)).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000, 60_000]);
    expect(retryDelay(0)).toBe(5_000);
  });
});
