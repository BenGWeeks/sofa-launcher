import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import ts from 'typescript';
import { build } from 'vite';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { ToastApi, VoiceBarView } from '../src/shared/types';
import { BarWindow, type BarHost } from '../src/main/bar-window';

/**
 * The toast window's real page (Toasts.svelte), built as for the app and run in a page without a
 * screen, behind its real preload (preload/toast.ts) with only Electron's message channel replaced.
 */
const root = join(__dirname, '..');
let script = '';
let preload = '';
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
  preload = ts.transpileModule(readFileSync(join(root, 'src/preload/toast.ts'), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
}, 60_000);

type Invoke = (channel: string, ...args: unknown[]) => void;
/** One load of the page. `invoke`: what it says to the main process. */
function page(invoke: Invoke, height = 60) {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const ipc = new EventEmitter();
  const electron = {
    ipcRenderer: Object.assign(ipc, { invoke: async (channel: string, ...args: unknown[]) => { invoke(channel, ...args); } }),
    contextBridge: { exposeInMainWorld: (name: string, api: ToastApi) => { Object.assign(dom.window, { [name]: api }); } },
  };
  new Function('require', 'exports', preload)((name: string) => { if (name !== 'electron') throw new Error(name); return electron; }, {});
  Object.assign(dom.window, { matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }) });
  // There is no layout here: a bar that is in the page has the height given.
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ height }) as DOMRect;
  dom.window.eval(script);
  const frames = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((resolve) => dom.window.requestAnimationFrame(resolve)); };
  return { hear: (channel: string, ...args: unknown[]) => { ipc.emit(channel, {}, ...args); }, frames, bar: () => dom.window.document.querySelector('.voice')?.textContent ?? '', close: () => dom.window.close() };
}
const bar = (confirm?: number): VoiceBarView => ({ phase: 'listening', caption: '', app: 'Sofa Market', ...(confirm === undefined ? {} : { confirm }) });

describe('the toast window’s page', () => {
  function alone(height?: number) {
    const said: unknown[][] = [];
    const p = page((...message) => said.push(message), height);
    return { ...p, said, show: (view: VoiceBarView | null) => p.hear('voice', view) };
  }
  it('answers each time it is asked, with the number it was asked with', async () => {
    const p = alone();
    p.hear('toast:ask', 3); // not mounted yet: nothing listens, so nothing is answered
    await p.frames();
    p.hear('toast:ask', 4);
    p.hear('toast:ask', 4);
    p.hear('toast:ask', 5);
    expect(p.said).toEqual([['toast:here', 4], ['toast:here', 4], ['toast:here', 5]]);
    p.close();
  });
  it('says that a bar is drawn when it is, and only for one that asks', async () => {
    const p = alone();
    await p.frames();
    p.show(bar());
    await p.frames();
    expect(p.bar()).toContain('Sofa Market');
    expect(p.said).toEqual([]);
    p.show(bar(7));
    expect(p.said).toEqual([]); // not before it has been painted
    await p.frames();
    expect(p.said).toEqual([['toast:voiceDrawn', 7]]);
    p.close();
  });
  it('says nothing for a bar that has gone or been replaced by then, or that takes no room', async () => {
    const p = alone();
    await p.frames();
    p.show(bar(1));
    p.show(null);
    await p.frames();
    p.show(bar(2));
    p.show(bar(3));
    await p.frames();
    expect(p.said).toEqual([['toast:voiceDrawn', 3]]);
    p.close();
    const flat = alone(0);
    await flat.frames();
    flat.show(bar(1));
    await flat.frames();
    expect(flat.said).toEqual([]);
    flat.close();
  });
});

describe('the main process and that page, over a channel that loses and delays messages', () => {
  function connected() {
    const contents = new EventEmitter();
    const window = Object.assign(new EventEmitter(), { webContents: contents, isDestroyed: () => false, isVisible: () => true });
    const channel = { loseAsked: 0, loseAnswers: 0, hold: false, held: [] as (() => void)[] };
    let live: ReturnType<typeof page> | null = null;
    const ready = vi.fn();
    const barWindow = new BarWindow({
      ask: (id) => { if (channel.loseAsked > 0) channel.loseAsked--; else live?.hear('toast:ask', id); },
      show: () => undefined, ready, lost: () => undefined, setTimer: (fn) => setTimeout(fn, 10),
    });
    barWindow.watch(window as unknown as BarHost);
    /** The window loads its page (anew). */
    const load = async () => {
      live?.close();
      contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
      live = page((name, ...args) => {
        if (name !== 'toast:here') return;
        const arrive = () => barWindow.answered(args[0]);
        if (channel.loseAnswers > 0) channel.loseAnswers--; else if (channel.hold) channel.held.push(arrive); else arrive();
      });
      await live.frames(2);
      contents.emit('did-finish-load');
    };
    return { barWindow, channel, ready, load, window, close: () => live?.close() };
  }
  it('is up as soon as it has loaded', async () => {
    const c = connected();
    await c.load();
    expect(c.barWindow.ready).toBe(true);
    c.close();
  });
  it('the first question lost, or the first answers: it is up a moment later, without a reload', async () => {
    for (const lose of ['loseAsked', 'loseAnswers'] as const) {
      const c = connected();
      c.channel[lose] = 3;
      await c.load();
      expect(c.barWindow.ready).toBe(false);
      await vi.waitFor(() => expect(c.barWindow.ready).toBe(true));
      expect(c.ready).toHaveBeenCalledOnce();
      c.close();
    }
  });
  it('an answer of the old page, arriving after a reload, does not speak for the new one', async () => {
    const c = connected();
    c.channel.hold = true;
    await c.load();
    const old = [...c.channel.held];
    expect(old.length).toBeGreaterThan(0);
    await c.load();
    for (const arrive of old) arrive();
    expect(c.barWindow.ready).toBe(false);
    c.channel.held.at(-1)!();
    expect(c.barWindow.ready).toBe(true);
    c.close();
  });
});
