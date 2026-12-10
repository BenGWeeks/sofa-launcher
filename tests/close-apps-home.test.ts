import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { JSDOM } from 'jsdom';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { build } from 'vite';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { CloseAppResult, RunningAppRow, TileState } from '../src/shared/types';

// ---- main: who may list and close apps --------------------------------------------------------

/**
 * index.ts's real registerIpc, run with `handle` recording each handler and the windows stubbed:
 * Close apps' two handlers answer the panel's page and Home's page, and no other.
 */
function closeAppsHandlers() {
  const source = ts.createSourceFile('index.ts', readFileSync('src/main/index.ts', 'utf8'), ts.ScriptTarget.Latest, true);
  const js = ['registerIpc', 'fromPanel', 'fromHome', 'fromCloseApps'].map((name) => {
    const node = source.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === name);
    if (!node) throw new Error(`index.ts has no function ${name}`);
    return ts.transpileModule(node.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  }).join('\n');
  const handlers = new Map<string, (e: unknown, ...args: unknown[]) => unknown>();
  const panel = { webContents: { id: 'panel' } };
  const home = { webContents: { id: 'home' }, isDestroyed: () => false };
  const toast = { webContents: { id: 'toast' } };
  const ports = {
    handle: (name: string, fn: (e: unknown, ...args: unknown[]) => unknown) => handlers.set(name, fn),
    panelWin: panel, win: home,
    runningApps: vi.fn(async () => ({ stamp: 1, rows: [] })),
    closeRunningApp: vi.fn(async () => ({ outcome: 'closed', home: false, stamp: 2, rows: [] })),
  };
  new Function(...Object.keys(ports), `${js}; registerIpc();`)(...Object.values(ports));
  const from = (w: { webContents: unknown }) => ({ sender: w.webContents });
  return { list: handlers.get('panel:runningApps')!, close: handlers.get('panel:closeRunning')!, ports, panel, home, toast, from };
}

describe('Close apps’ IPC', () => {
  it('lists and closes for the panel’s page and Home’s page', async () => {
    const h = closeAppsHandlers();
    for (const w of [h.panel, h.home]) {
      await expect(h.list(h.from(w))).resolves.toEqual({ stamp: 1, rows: [] });
      await expect(h.close(h.from(w), 'film', 'f'.repeat(64))).resolves.toMatchObject({ outcome: 'closed' });
    }
    expect(h.ports.runningApps).toHaveBeenCalledTimes(2);
    // The same validation as before: main's closeRunningApp checks the id and the token.
    expect(h.ports.closeRunningApp).toHaveBeenCalledWith('film', 'f'.repeat(64));
  });

  it('refuses every other page: the toasts, a camera viewer, anything else', () => {
    const h = closeAppsHandlers();
    for (const sender of [h.toast.webContents, { id: 'camera' }, undefined]) {
      expect(() => h.list({ sender })).toThrow('Close apps: wrong window');
      expect(() => h.close({ sender }, 'film', 'x')).toThrow('Close apps: wrong window');
    }
    expect(h.ports.runningApps).not.toHaveBeenCalled();
    expect(h.ports.closeRunningApp).not.toHaveBeenCalled();
  });

  it('refuses Home’s page once its window has been destroyed', () => {
    const h = closeAppsHandlers();
    h.home.isDestroyed = () => true;
    expect(() => h.list(h.from(h.home))).toThrow('wrong window');
  });
});

// ---- Home: Menu → Close apps… ----------------------------------------------------------------

/** Home's real page (App.svelte), built as for the app and run without a screen, `window.sofa` answered here. */
const root = join(__dirname, '..');
let script = '';
beforeAll(async () => {
  const entry = 'virtual:home-page';
  const made = await build({
    root, configFile: false, logLevel: 'silent', resolve: { alias: { '@shared': join(root, 'src/shared') } },
    plugins: [svelte(), {
      name: 'page', enforce: 'pre', resolveId: (id: string) => (id.endsWith(entry) ? `\0${entry}` : undefined),
      load: (id: string) => (id === `\0${entry}`
        ? `import { mount } from 'svelte'; import App from '${join(root, 'src/renderer/src/App.svelte')}'; mount(App, { target: document.body, props: {} });` : undefined),
    }],
    build: { write: false, minify: false, assetsInlineLimit: Number.MAX_SAFE_INTEGER, lib: { entry, formats: ['iife'], name: 'page' }, rollupOptions: { output: { inlineDynamicImports: true } } },
  });
  const outputs = (Array.isArray(made) ? made : [made]) as { output: { type: string; code?: string }[] }[];
  script = outputs[0]!.output.find((o) => o.type === 'chunk')!.code!;
}, 120_000);

const tile = (id: string, name: string, running: boolean): TileState => ({ id, name, type: 'web', running, installed: true } as TileState);
const FILM: RunningAppRow = { id: 'film', name: 'Film', playing: true, token: 'f'.repeat(64) };
const MUSIC: RunningAppRow = { id: 'music', name: 'Music', playing: false, token: 'a'.repeat(64) };

function home() {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const calls: { name: string; args: unknown[] }[] = [];
  let tiles = [tile('film', 'Film', true), tile('music', 'Music', true)];
  let rows = [FILM, MUSIC];
  let stamp = 0;
  function emit(name: string, ...args: unknown[]) { for (const cb of listeners.get(name) ?? []) cb(...args); }
  const answers: Record<string, (...args: unknown[]) => unknown> = {
    listApps: () => Promise.resolve(tiles),
    // As main does: reading the list pushes the apps to every window.
    runningApps: () => { emit('onApps', tiles); return Promise.resolve({ stamp: ++stamp, rows }); },
    closeRunningApp: (id) => {
      tiles = tiles.map((t) => (t.id === id ? { ...t, running: false } : t));
      rows = rows.filter((r) => r.id !== id);
      emit('onApps', tiles);
      return Promise.resolve({ outcome: 'closed', home: false, stamp: ++stamp, rows } satisfies CloseAppResult);
    },
    buttons: () => Promise.resolve({}),
    browsers: () => Promise.resolve({ choice: 'default', installed: [], defaultBrowser: null }),
    homeInFront: () => Promise.resolve(true),
    appearance: () => Promise.resolve({ theme: 'knowall', background: 'aurora', version: '0.0.0', hostname: 'tv' }),
    cameraStills: () => Promise.resolve({}),
    systemMuted: () => Promise.resolve(false),
  };
  const api = () => new Proxy({}, {
    get: (_t, name: string) => (...args: unknown[]) => {
      calls.push({ name, args });
      if (name.startsWith('on')) {
        listeners.set(name, [...(listeners.get(name) ?? []), args[0] as (...a: unknown[]) => void]);
        return () => undefined;
      }
      return answers[name] ? answers[name]!(...args) : Promise.resolve(undefined);
    },
  });
  Object.assign(dom.window, {
    sofa: api(), sofaContainers: api(), sofaPiggy: api(),
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
  });
  dom.window.HTMLElement.prototype.scrollIntoView = () => undefined;
  dom.window.eval(script);
  const document = dom.window.document;
  const frames = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((resolve) => dom.window.requestAnimationFrame(resolve)); };
  const key = async (k: string) => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); await frames(3); };
  const named = (name: string) => calls.filter((c) => c.name === name);
  const text = (selector: string) => [...document.querySelectorAll(selector)].map((e) => e.textContent?.replace(/\s+/g, ' ').trim() ?? '');
  return { dom, document, emit, frames, key, named, text };
}

describe('Home → Menu → Close apps…', () => {
  it('lists the running apps, closes one with OK then OK again, and Back returns to Settings', async () => {
    const h = home();
    await h.frames(10);
    h.emit('onAction', { action: 'menu', context: 'home' });
    await h.frames(10);
    // Settings opens on Close apps…, near the top.
    expect(h.document.querySelector('.opt.f')?.textContent).toContain('Close apps…');
    await h.key('Enter');
    await h.frames(10);
    expect(h.named('runningApps')).toHaveLength(1);
    expect(h.text('.running-app .running-name')).toEqual(['Film', 'Music']);
    expect(h.text('.running-note')).toEqual(['Playing']);

    await h.key('Enter'); // "Close Film?"
    expect(h.text('.running-app.asking .running-note')).toEqual(['Close Film? OK again']);
    expect(h.named('closeRunningApp')).toHaveLength(0);
    await h.key('Enter'); // closes it, for the token of the row confirmed
    await h.frames(10);
    expect(h.named('closeRunningApp').map((c) => c.args)).toEqual([['film', FILM.token]]);
    expect(h.text('.running-app .running-name')).toEqual(['Music']);

    await h.key('Escape');
    await h.frames(5);
    expect(h.document.querySelector('.running')).toBeNull();
    expect(h.document.querySelector('.opt.f')?.textContent).toContain('Close apps…');
  });

  it('Home’s running dots follow the close', async () => {
    const h = home();
    await h.frames(10);
    const filmDot = () => [...h.document.querySelectorAll('.dot')].find((d) => d.closest('.slot, .tile, button')?.textContent?.includes('Film'));
    await h.frames(5);
    expect(filmDot()?.classList.contains('on')).toBe(true);
    h.emit('onAction', { action: 'menu', context: 'home' });
    await h.frames(10);
    await h.key('Enter');
    await h.frames(10);
    await h.key('Enter');
    await h.key('Enter');
    await h.frames(10);
    expect(filmDot()?.classList.contains('on')).toBe(false);
  });

  it('the remote’s Back (main’s action) returns to Settings too', async () => {
    const h = home();
    await h.frames(10);
    h.emit('onAction', { action: 'menu', context: 'home' });
    await h.frames(10);
    await h.key('Enter');
    await h.frames(10);
    h.emit('onAction', { action: 'back', context: 'home' });
    await h.frames(5);
    expect(h.document.querySelector('.running')).toBeNull();
    expect(h.document.querySelector('.opt.f')?.textContent).toContain('Close apps…');
  });
});
