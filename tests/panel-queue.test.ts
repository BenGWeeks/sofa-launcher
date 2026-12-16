import { describe, expect, it } from 'vitest';
import { PanelQueue } from '../src/main/panel-queue';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

describe('PanelQueue', () => {
  it('drops a rejection when a newer step wins in the same turn', async () => {
    const q = new PanelQueue();
    let reject!: (error: Error) => void;
    const work = new Promise<void>((_, no) => { reject = no; });
    const first = q.run(step => step.wait(work));
    await Promise.resolve();
    reject(new Error('old window gone'));
    const next = q.run(async () => 'next');
    expect(await first).toBeNull();
    expect(await next).toBe('next');
  });
  it('runs one step at a time; a newer one supersedes the running one at its next wait, which then does nothing more', async () => {
    const q = new PanelQueue();
    const log: string[] = [];
    const slow = deferred<string>();
    const first = q.run(async (step) => { log.push('first starts'); const v = await step.wait(slow.promise); log.push(`first got ${v}`); return 1; });
    await Promise.resolve(); await Promise.resolve();
    expect(q.busy).toBe(true);
    const second = q.run(async () => { log.push('second runs'); return 2; });
    expect(await first).toBeNull(); // superseded: stopped at its wait at once
    expect(await second).toBe(2);
    slow.resolve('late');
    await Promise.resolve();
    expect(log).toEqual(['first starts', 'second runs']);
    expect(q.busy).toBe(false);
  });

  it('newest wins: steps queued behind a running one are dropped when a newer one comes', async () => {
    const q = new PanelQueue();
    const log: string[] = [];
    const gate = deferred<void>();
    const a = q.run(async (step) => { await step.wait(gate.promise); log.push('a'); });
    const b = q.run(async () => { log.push('b'); });
    const c = q.run(async () => { log.push('c'); });
    expect([await a, await b, await c]).toEqual([null, null, undefined]);
    expect(log).toEqual(['c']);
  });

  it('a hide at once (supersede) ends the running step too', async () => {
    const q = new PanelQueue();
    const gate = deferred<void>();
    let after = false;
    const a = q.run(async (step) => { await step.wait(gate.promise); after = true; });
    await Promise.resolve(); await Promise.resolve();
    q.supersede();
    expect(await a).toBeNull();
    gate.resolve();
    await Promise.resolve();
    expect(after).toBe(false);
  });

  it('passes on a step’s own errors', async () => {
    const q = new PanelQueue();
    await expect(q.run(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(await q.run(async () => 'next')).toBe('next');
  });

  it('a clean-up waits its turn without superseding, and the focus is reasserted only if nothing newer has happened', async () => {
    const q = new PanelQueue();
    const focused: string[] = [];
    await q.run(async () => { q.settle(async () => { focused.push('youtube'); }); });
    await q.later(async () => { await q.reassert(); });
    expect(focused).toEqual(['youtube']);
    q.supersede(); // something newer (a hide, Home)
    await q.later(async () => { await q.reassert(); });
    expect(focused).toEqual(['youtube']);
  });

  it('a leftover: pending until its work and clean-up are done; the clean-up runs in the queue’s turn', async () => {
    const q = new PanelQueue();
    const work = deferred<void>();
    const log: string[] = [];
    q.afterLeftover(work.promise, async () => { log.push('clean-up'); await q.reassert(); });
    expect(q.leftoverPending).toBe(true);
    q.settle(async () => { log.push('refocus'); });
    work.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(log).toEqual(['clean-up', 'refocus']);
    expect(q.leftoverPending).toBe(false);
  });

  it('a refocus that has to look first is told whether it is still wanted when it has', async () => {
    const q = new PanelQueue();
    const looked = deferred<void>();
    const log: string[] = [];
    q.settle(async (still) => { await looked.promise; log.push(still() ? 'refocused' : 'left alone'); });
    const reasserting = q.reassert();
    q.supersede(); // Home pressed meanwhile
    looked.resolve();
    await reasserting;
    expect(log).toEqual(['left alone']);
  });
});
