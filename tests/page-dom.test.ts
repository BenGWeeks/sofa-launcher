import { describe, expect, it } from 'vitest';
import { pageDom } from './support/page-dom';

/** The page helper itself: a page ends with its test (tests run in order within this file). */
describe('pageDom', () => {
  const ran: string[] = [];
  it('a page leaves a timer and a frame behind', () => {
    const { dom } = pageDom();
    dom.window.setTimeout(() => ran.push('timer'), 20);
    dom.window.requestAnimationFrame(() => ran.push('frame'));
  });

  it('they never run once its test is over', async () => {
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(ran).toEqual([]);
  });
});
