import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { build } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';
import type { VoiceBarView } from '../src/shared/types';

/** The toast window's real page (Toasts.svelte), built as for the app and run in a page without a screen. */
const root = join(__dirname, '..');
let script = '';
beforeAll(async () => {
  const entry = 'virtual:page';
  const made = await build({
    root, configFile: false, logLevel: 'silent', resolve: { alias: { '@shared': join(root, 'src/shared') } },
    plugins: [svelte(), {
      name: 'page', enforce: 'pre', resolveId: (id: string) => (id.endsWith(entry) ? `\0${entry}` : undefined),
      load: (id: string) => (id === `\0${entry}`
        ? `import { mount } from 'svelte'; import Toasts from '${join(root, 'src/renderer/src/lib/Toasts.svelte')}'; mount(Toasts, { target: document.body });` : undefined),
    }],
    build: { write: false, minify: false, lib: { entry, formats: ['iife'], name: 'page' } },
  });
  const outputs = (Array.isArray(made) ? made : [made]) as { output: { type: string; code?: string }[] }[];
  script = outputs[0]!.output.find((o) => o.type === 'chunk')!.code!;
}, 60_000);

function page(height = 60) {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const said: string[] = [];
  let show: (view: VoiceBarView | null) => void = () => undefined;
  const listens = (name: string) => { said.push(name); return () => undefined; };
  Object.assign(dom.window, {
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    sofa: {
      onToast: () => listens('toasts'), onBanner: () => listens('banners'), onVoiceLevel: () => () => undefined,
      onVoice: (cb: typeof show) => { show = cb; return listens('voice'); },
      toastsMounted: async () => { said.push('mounted'); },
      voiceDrawn: async (id: number) => { said.push(`drawn ${id}, ${dom.window.document.querySelector('.voice')?.textContent?.includes('Sofa Market') ? 'for Sofa Market' : 'wrong'}`); },
    },
  });
  // There is no layout here: a bar that is in the page has the height given.
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ height }) as DOMRect;
  dom.window.eval(script);
  const frames = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((resolve) => dom.window.requestAnimationFrame(resolve)); };
  return { said, show: (view: VoiceBarView | null) => show(view), frames, close: () => dom.window.close() };
}
const bar = (confirm?: number): VoiceBarView => ({ phase: 'listening', caption: '', app: 'Sofa Market', ...(confirm === undefined ? {} : { confirm }) });

describe('the toast window’s page', () => {
  it('says that it is up once it listens to everything, and not before', async () => {
    const p = page();
    await p.frames();
    expect(p.said).toEqual(['toasts', 'banners', 'voice', 'mounted']);
    p.close();
  });
  it('says that a bar is drawn when it is, and only for one that asks', async () => {
    const p = page();
    await p.frames();
    p.said.length = 0;
    p.show(bar());
    await p.frames();
    expect(p.said).toEqual([]);
    p.show(bar(7));
    expect(p.said).toEqual([]); // not before it has been painted
    await p.frames();
    expect(p.said).toEqual(['drawn 7, for Sofa Market']);
    p.close();
  });
  it('says nothing for a bar that has gone or been replaced by then, or that takes no room', async () => {
    const p = page();
    await p.frames();
    p.said.length = 0;
    p.show(bar(1));
    p.show(null);
    await p.frames();
    p.show(bar(2));
    p.show(bar(3));
    await p.frames();
    expect(p.said).toEqual(['drawn 3, for Sofa Market']);
    p.close();
    const flat = page(0);
    await flat.frames();
    flat.said.length = 0;
    flat.show(bar(1));
    await flat.frames();
    expect(flat.said).toEqual([]);
    flat.close();
  });
});
