import { JSDOM, VirtualConsole } from 'jsdom';
import { afterEach, expect } from 'vitest';

/**
 * A page without a screen for the renderer tests, that never hides the page's own failures. jsdom
 * reports an exception in an event handler, timer, frame or effect to its console and carries on,
 * so a page could throw while it starts and its test still pass on what had rendered by then. Each
 * such error (and each console.error) is kept, and the test that made the page fails on it.
 */
const open: { dom: JSDOM; errors: unknown[] }[] = [];

export function pageDom(html = '<!doctype html><body></body>', options: ConstructorParameters<typeof JSDOM>[1] = {}): { dom: JSDOM; errors: unknown[] } {
  const errors: unknown[] = [];
  const virtualConsole = new VirtualConsole();
  // jsdom's own gaps ("Not implemented: HTMLCanvasElement's getContext()") are not the page's
  // errors: it answers them as a browser without the feature would (null), and the page carries on.
  virtualConsole.on('jsdomError', (error) => { if (!/^Not implemented:/.test(error.message)) errors.push(error); });
  virtualConsole.on('error', (...args: unknown[]) => errors.push(args.map(String).join(' ')));
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, ...options, virtualConsole });
  dom.window.addEventListener('error', (event) => errors.push((event as ErrorEvent).error ?? (event as ErrorEvent).message));
  open.push({ dom, errors });
  return { dom, errors };
}

afterEach(() => {
  const pages = open.splice(0);
  // Closed with its test: no timer, frame or listener of its page can run (and fail) in the next.
  for (const page of pages) { try { page.dom.window.close(); } catch { /* closed already */ } }
  const seen = pages.flatMap((page) => page.errors);
  expect(seen.map((e) => (e instanceof Error ? `${e.message}\n${(e as Error & { detail?: unknown }).detail ?? ''}` : String(e))), 'errors in the page').toEqual([]);
});
