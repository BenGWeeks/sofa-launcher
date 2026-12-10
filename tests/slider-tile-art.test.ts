import { join } from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { build } from 'vite';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { PanelState, RunningAppRow, TileState } from '../src/shared/types';

/**
 * The slider (Panel.svelte) and the screen-in-screen chooser (PipMenu.svelte), built as for the app
 * and run in a page without a screen: an app whose only picture is its own `art` (it has an
 * `artVersion`) shows that picture there, as on Home; an app without one looks as it always did.
 */
const root = join(__dirname, '..');

async function bundle(name: string, mountCode: string): Promise<string> {
  const entry = `virtual:${name}`;
  const made = await build({
    root, configFile: false, logLevel: 'silent', resolve: { alias: { '@shared': join(root, 'src/shared') } },
    plugins: [svelte(), {
      name: 'page', enforce: 'pre', resolveId: (id: string) => (id.endsWith(entry) ? `\0${entry}` : undefined),
      load: (id: string) => (id === `\0${entry}` ? mountCode : undefined),
    }],
    build: { write: false, minify: false, assetsInlineLimit: Number.MAX_SAFE_INTEGER, lib: { entry, formats: ['iife'], name: 'page' } },
  });
  const outputs = (Array.isArray(made) ? made : [made]) as { output: { type: string; code?: string }[] }[];
  return outputs[0]!.output.find((o) => o.type === 'chunk')!.code!;
}

let panelScript = '';
let pipScript = '';
beforeAll(async () => {
  [panelScript, pipScript] = await Promise.all([
    bundle('panel-art', `import { mount } from 'svelte'; import Panel from '${join(root, 'src/renderer/src/lib/Panel.svelte')}'; mount(Panel, { target: document.body });`),
    // PipMenu takes Home's apps as a prop: the page hands it the ones the test put on window.
    bundle('pip-art', `import { mount } from 'svelte'; import PipMenu from '${join(root, 'src/renderer/src/lib/PipMenu.svelte')}'; mount(PipMenu, { target: document.body, props: { apps: window.testApps, onclose: () => undefined } });`),
  ]);
}, 60_000);

const MARKET_ART = 'data:image/jpeg;base64,bWFya2V0';
const NEWER_ART = 'data:image/jpeg;base64,bmV3ZXI=';
const MARKET: TileState = { id: 'market', name: 'Plebeian Market', type: 'web', running: true, installed: true, artVersion: '0123456789abcdef' };
const PLAIN: TileState = { id: 'plain', name: 'Plain App', type: 'web', running: false, installed: true };
const CAMERA: TileState = { id: 'door', name: 'Door', type: 'camera', running: false, installed: true };
const APPS = [MARKET, PLAIN, CAMERA];

const pages: { dom: JSDOM; errors: unknown[] }[] = [];
afterEach(() => {
  const open = pages.splice(0);
  for (const p of open) p.dom.window.close();
  expect(open.flatMap((p) => p.errors).map(String), 'errors in the page').toEqual([]);
});

/** One page running `script`, with `window.sofa` answered here (gameArt: MARKET_ART for Market only). */
function page(script: string) {
  const errors: unknown[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => { if (!/^Not implemented:/.test(error.message)) errors.push(error); });
  virtualConsole.on('error', (...args: unknown[]) => errors.push(args.map(String).join(' ')));
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole });
  pages.push({ dom, errors });
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const calls: { name: string; args: unknown[] }[] = [];
  const running: RunningAppRow[] = [{ id: 'market', name: 'Plebeian Market', playing: false, token: 'm'.repeat(64) }, { id: 'plain', name: 'Plain App', playing: false, token: 'p'.repeat(64) }];
  const answers: Record<string, (...args: unknown[]) => unknown> = {
    listApps: () => Promise.resolve(APPS),
    gameArt: (id) => Promise.resolve(id === 'market' ? MARKET_ART : null),
    cameraThumbnail: () => Promise.resolve(null),
    pipState: () => Promise.resolve({ active: false }),
    pipAudio: () => Promise.resolve({ available: false, muted: false, volume: 0 }),
    runningApps: () => Promise.resolve({ stamp: 1, rows: running }),
  };
  const sofa = new Proxy({}, {
    get: (_t, name: string) => (...args: unknown[]) => {
      calls.push({ name, args });
      if (name.startsWith('on')) {
        listeners.set(name, [...(listeners.get(name) ?? []), args[0] as (...a: unknown[]) => void]);
        return () => undefined;
      }
      return answers[name] ? answers[name]!(...args) : Promise.resolve(undefined);
    },
  });
  const emit = (name: string, ...args: unknown[]) => { for (const cb of listeners.get(name) ?? []) cb(...args); };
  Object.assign(dom.window, { sofa, testApps: APPS, matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }) });
  dom.window.HTMLElement.prototype.scrollIntoView = () => undefined;
  dom.window.eval(script);
  const frames = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((resolve) => dom.window.requestAnimationFrame(resolve)); };
  const key = async (k: string) => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true })); await frames(2); };
  const asked = () => calls.filter((c) => c.name === 'gameArt').map((c) => c.args[0]);
  /** The picture (img.art) inside the element `selector` finds whose text holds `name`, or null. */
  const artIn = (selector: string, name: string) =>
    [...dom.window.document.querySelectorAll(selector)].find((el) => el.textContent?.includes(name) || el.querySelector(`img[alt="${name}"]`))?.querySelector('img.art')?.getAttribute('src') ?? null;
  return { dom, emit, frames, key, asked, artIn };
}

describe('the slider (Panel)', () => {
  it("shows an app's own artwork on its tile, and the plain tile as before", async () => {
    const p = page(panelScript);
    await p.frames();
    expect(p.artIn('.tiles .slot', 'Plebeian Market')).toBe(MARKET_ART);
    expect(p.artIn('.tiles .slot', 'Plain App')).toBeNull();
    // The plain app keeps its name on the tile; the camera keeps its icon.
    const plain = [...p.dom.window.document.querySelectorAll('.tiles .slot')].find((el) => el.textContent?.includes('Plain App'))!;
    expect(plain.querySelector('.tile')?.textContent).toContain('Plain App');
    const camera = [...p.dom.window.document.querySelectorAll('.tiles .slot')].find((el) => el.textContent?.includes('Door'))!;
    expect(camera.querySelector('svg.camera')).not.toBeNull();
    expect(camera.querySelector('img')).toBeNull();
    // Only the tile with a picture is asked about, and only once.
    expect(p.asked()).toEqual(['market']);
  });

  it('shows artwork that arrives later', async () => {
    const p = page(panelScript);
    await p.frames();
    p.emit('onGameArt', { appId: 'market', value: NEWER_ART });
    await p.frames();
    expect(p.artIn('.tiles .slot', 'Plebeian Market')).toBe(NEWER_ART);
  });

  it("shows the artwork in Close apps' running list too", async () => {
    const p = page(panelScript);
    await p.frames();
    p.emit('onPanel', { apps: APPS, currentAppId: 'plain', pip: { active: false } } satisfies PanelState);
    await p.frames();
    // Menu → Close apps…
    const closeApps = [...p.dom.window.document.querySelectorAll<HTMLButtonElement>('.actions .act')].find((b) => b.textContent?.includes('Close apps'))!;
    closeApps.click();
    await p.frames();
    expect(p.dom.window.document.querySelectorAll('.running-app').length).toBe(2);
    expect(p.artIn('.running-app', 'Plebeian Market')).toBe(MARKET_ART);
    expect(p.artIn('.running-app', 'Plain App')).toBeNull();
  });
});

describe('the screen-in-screen chooser (PipMenu)', () => {
  it("shows an app's own artwork, the plain app and the camera as before", async () => {
    const p = page(pipScript);
    await p.frames();
    expect(p.artIn('.choices button', 'Plebeian Market')).toBe(MARKET_ART);
    expect(p.artIn('.choices button', 'Plain App')).toBeNull();
    const camera = [...p.dom.window.document.querySelectorAll('.choices button')].find((el) => el.textContent?.includes('Door'))!;
    expect(camera.querySelector('span.thumb svg')).not.toBeNull();
    expect(p.asked()).toEqual(['market']);
  });
});
