import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { build } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PanelState, PipState, TileState } from '../src/shared/types';
import { inRows, levelText, moveGridFocus } from '../src/renderer/src/lib/pip-controls';

/**
 * Screen-in-screen's pop-up in the panel's window over the app (Panel.svelte with PipMenu.svelte,
 * built as for the app and run in a page without a screen, `window.sofa` answered here): the
 * volume rows call main's audio handlers, the remote's arrows and OK reach every control, and
 * Back (or being done) returns to the app.
 */
const root = join(__dirname, '..');
let script = '';
beforeAll(async () => {
  const entry = 'virtual:pip-panel-page';
  const made = await build({
    root, configFile: false, logLevel: 'silent', resolve: { alias: { '@shared': join(root, 'src/shared') } },
    plugins: [svelte(), {
      name: 'page', enforce: 'pre', resolveId: (id: string) => (id.endsWith(entry) ? `\0${entry}` : undefined),
      load: (id: string) => (id === `\0${entry}`
        ? `import { mount } from 'svelte'; import Panel from '${join(root, 'src/renderer/src/lib/Panel.svelte')}'; mount(Panel, { target: document.body });` : undefined),
    }],
    build: { write: false, minify: false, assetsInlineLimit: Number.MAX_SAFE_INTEGER, lib: { entry, formats: ['iife'], name: 'page' } },
  });
  const outputs = (Array.isArray(made) ? made : [made]) as { output: { type: string; code?: string }[] }[];
  script = outputs[0]!.output.find((o) => o.type === 'chunk')!.code!;
}, 60_000);

const tile = (id: string, name: string, type = 'web'): TileState => ({ id, name, type, running: true, installed: true } as TileState);
const APPS = [tile('youtube', 'YouTube'), tile('netflix', 'Netflix'), tile('cotcam', 'Cot Cam', 'camera')];
const PINNED: PipState = { active: true, pinned: true, baseId: 'youtube', insetId: 'cotcam', focused: 'base', corner: 0, size: 0 };
type Level = { available: boolean; volume: number; muted: boolean };

function page(options: { pip?: PipState; audio?: Partial<Record<'base' | 'inset', Level>>; start?: () => Promise<{ ok: boolean; message?: string }> } = {}) {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const calls: { name: string; args: unknown[] }[] = [];
  const levels: Record<'base' | 'inset', Level> = {
    base: { available: true, volume: 40, muted: false },
    inset: { available: true, volume: 70, muted: false },
    ...options.audio,
  };
  /** Audio changes main has not answered yet, oldest first (only when `hold` is on). */
  const pending: (() => void)[] = [];
  let hold = false;
  let pip = options.pip ?? PINNED;
  const answers: Record<string, (...args: unknown[]) => unknown> = {
    listApps: () => Promise.resolve(APPS),
    pipState: () => Promise.resolve(pip),
    cameraThumbnail: () => Promise.resolve(null),
    pipStart: () => (options.start ?? (async () => ({ ok: true })))(),
    pipAudio: (which, action) => {
      const level = levels[which as 'base' | 'inset'];
      if (level.available) {
        if (action === 'up') level.volume += 1;
        else if (action === 'down') level.volume -= 1;
        else if (action === 'mute') level.muted = !level.muted;
      }
      const answer = () => ({ ...level });
      if (!hold || action === 'get') return Promise.resolve(answer());
      return new Promise((resolve) => pending.push(() => resolve(answer())));
    },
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
  function emit(name: string, ...args: unknown[]) { for (const cb of listeners.get(name) ?? []) cb(...args); }
  Object.assign(dom.window, { sofa, matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }) });
  dom.window.HTMLElement.prototype.scrollIntoView = () => undefined;
  dom.window.eval(script);
  const document = dom.window.document;
  const frames = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((resolve) => dom.window.requestAnimationFrame(resolve)); };
  const key = async (k: string, repeat = false) => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, repeat, bubbles: true, cancelable: true })); await frames(2); };
  const named = (name: string) => calls.filter((c) => c.name === name);
  const text = (selector: string) => [...document.querySelectorAll(selector)].map((e) => e.textContent?.replace(/\s+/g, ' ').trim() ?? '');
  /** What the highlight is on: "<app> <button>" for a volume button, or the action's id. */
  const focused = () => {
    const button = document.querySelector('.pip-controls .opt.f') as HTMLElement | null;
    if (!button) return null;
    if (button.dataset.id) return button.dataset.id;
    const row = button.closest('.vol-row')!.querySelector('.vol-name')!.textContent;
    return `${row} ${button.dataset.action}`;
  };
  /** Main showing the panel over YouTube: the pop-up ('pip') or the slide-up menu. */
  async function show(view: 'pip' | 'menu' = 'pip') {
    await frames(); // the page has loaded (its own first read of the apps), as the panel's window has long before
    emit('onPanel', { apps: APPS, currentAppId: 'youtube', pip, view } satisfies PanelState);
    await frames(8);
  }
  function setPip(value: PipState) { pip = value; emit('onPip', value); }
  return { dom, document, emit, key, frames, calls, named, text, focused, show, setPip, levels, pending, holdAudio: () => { hold = true; } };
}

describe('the screen-in-screen pop-up over the app', () => {
  it('shows the pair’s controls in place of the slide-up menu, with a volume row for each window', async () => {
    const p = page();
    await p.show();
    expect(p.document.querySelector('.panel')).toBeNull();
    expect(p.document.querySelector('.dim.overlay .pip-controls')).not.toBeNull();
    expect(p.text('.pip-controls h3')).toEqual(['Cot Cam over YouTube']);
    expect(p.text('.vol-row .vol-name')).toEqual(['YouTube', 'Cot Cam']);
    expect(p.text('.vol-row .vol-level')).toEqual(['40%', '70%']);
    expect(p.named('pipAudio').map((c) => c.args)).toEqual(expect.arrayContaining([['base', 'get'], ['inset', 'get']]));
    // No separate audio sub-menus any more.
    expect(p.text('.pip-controls .options .opt').some((label) => /audio/i.test(label))).toBe(false);
    expect(p.focused()).toBe('YouTube down');
  });

  it('reaches every volume button with the arrows, and OK calls main’s audio handler for that window', async () => {
    const p = page();
    await p.show();
    await p.key('ArrowRight');
    expect(p.focused()).toBe('YouTube up');
    await p.key('Enter');
    expect(p.named('pipAudio').at(-1)!.args).toEqual(['base', 'up']);
    expect(p.text('.vol-row .vol-level')[0]).toBe('41%');

    await p.key('ArrowDown');
    expect(p.focused()).toBe('Cot Cam up');
    await p.key('ArrowLeft');
    await p.key('Enter');
    expect(p.named('pipAudio').at(-1)!.args).toEqual(['inset', 'down']);
    expect(p.text('.vol-row .vol-level')[1]).toBe('69%');

    await p.key('ArrowRight');
    await p.key('ArrowRight');
    await p.key('ArrowRight'); // stays on the row's last button
    expect(p.focused()).toBe('Cot Cam mute');
    await p.key('Enter');
    expect(p.named('pipAudio').at(-1)!.args).toEqual(['inset', 'mute']);
    expect(p.text('.vol-row .vol-level')[1]).toBe('Muted');
    expect(p.text('.vol-row[data-role="inset"] .opt[data-action="mute"]')).toEqual(['Unmute']);

    // Down again leaves the volume rows for the actions, two to a row.
    await p.key('ArrowDown');
    expect(p.focused()).toBe('base');
    await p.key('ArrowLeft');
    expect(p.focused()).toBe('close-inset');
  });

  it('holding OK on Up keeps going, one change at a time', async () => {
    const p = page();
    await p.show();
    p.holdAudio();
    await p.key('ArrowRight');
    await p.key('Enter');
    await p.key('Enter', true);
    await p.key('Enter', true);
    // Still waiting for the first: the held presses are not queued behind it.
    expect(p.named('pipAudio').filter((c) => c.args[1] === 'up')).toHaveLength(1);
    p.pending.shift()!();
    await p.frames();
    await p.key('Enter', true);
    expect(p.named('pipAudio').filter((c) => c.args[1] === 'up')).toHaveLength(2);
    // A held OK on Mute does not toggle it back and forth.
    await p.key('ArrowRight');
    await p.key('Enter', true);
    expect(p.named('pipAudio').filter((c) => c.args[1] === 'mute')).toHaveLength(0);
  });

  it('an app with no sound yet says so, and its buttons do nothing', async () => {
    const p = page({ audio: { base: { available: false, volume: 0, muted: false } } });
    await p.show();
    expect(p.text('.vol-row .vol-level')).toEqual(['No sound yet', '70%']);
    await p.key('Enter');
    expect(p.named('pipAudio').filter((c) => c.args[1] !== 'get')).toHaveLength(0);
  });

  it('a pinned camera whose main app has closed has only its own row', async () => {
    const p = page({ pip: { ...PINNED, baseId: undefined } });
    await p.show();
    expect(p.text('.vol-row .vol-name')).toEqual(['Cot Cam']);
    expect(p.named('pipAudio').map((c) => c.args)).toEqual([['inset', 'get']]);
    expect(p.text('.volume .note')[0]).toMatch(/Main app closed/);
  });

  it('Back, from the keyboard or the remote, closes it and returns to the app', async () => {
    const p = page();
    await p.show();
    await p.key('Escape');
    expect(p.named('panelDismiss')).toHaveLength(1);
    expect(p.document.querySelector('.pip-controls')).toBeNull();

    await p.show();
    p.emit('onAction', { action: 'back', context: 'panel' });
    await p.frames();
    expect(p.named('panelDismiss')).toHaveLength(2);
    expect(p.document.querySelector('.pip-controls')).toBeNull();
  });

  it('an action that hands the remote to an app closes the pop-up once', async () => {
    const p = page({ pip: { ...PINNED, pinned: false, insetId: 'netflix' } });
    await p.show();
    await p.key('ArrowDown');
    await p.key('ArrowDown'); // close-inset | browse
    await p.key('ArrowDown'); // base | inset
    expect(p.focused()).toBe('base');
    await p.key('Enter');
    await p.frames();
    expect(p.named('pipControl').map((c) => c.args)).toEqual([['base']]);
    expect(p.named('panelDismiss')).toHaveLength(1);
    // The pair ending afterwards (main's 'pip' message) does not close it a second time.
    p.setPip({ active: false });
    await p.frames();
    expect(p.named('panelDismiss')).toHaveLength(1);
  });

  it('closes when the pair is stopped (Red) while it is open', async () => {
    const p = page();
    await p.show();
    p.setPip({ active: false });
    await p.frames();
    expect(p.named('panelDismiss')).toHaveLength(1);
    expect(p.document.querySelector('.pip-controls')).toBeNull();
  });

  it('with no pair yet, shows the chooser over the app, YouTube as the main app', async () => {
    const p = page({ pip: { active: false } });
    await p.show();
    const chooser = p.document.querySelector('.pip-chooser.overlay');
    expect(chooser).not.toBeNull();
    expect(chooser!.textContent).toContain('Choose what to show over YouTube');
    expect(p.text('.choices .label').map((l) => l.split(/(Already|Open)/)[0])).toEqual(['Netflix', 'Cot Cam']);
    await p.key('ArrowRight');
    await p.key('Enter');
    expect(p.named('pipStart').map((c) => c.args)).toEqual([['youtube', 'cotcam']]);
    await p.frames();
    // Started: main has moved on, and this closes once (main ignores it if the panel has gone).
    expect(p.named('panelDismiss')).toHaveLength(1);
  });

  it('Back while both apps are opening cancels the start and returns to the app', async () => {
    let finish!: (value: { ok: boolean; message?: string }) => void;
    const p = page({ pip: { active: false }, start: () => new Promise((resolve) => { finish = resolve; }) });
    await p.show();
    await p.key('Enter');
    expect(p.document.querySelector('.pip-chooser')!.textContent).toContain('Opening both apps');
    await p.key('Escape');
    expect(p.named('pipControl').map((c) => c.args)).toEqual([['stop']]);
    expect(p.named('panelDismiss')).toHaveLength(1);
    finish({ ok: false, message: 'Cancelled' });
    await p.frames();
    expect(p.named('panelDismiss')).toHaveLength(1);
  });

  it('the slide-up menu no longer carries the second screen’s volume; its Screen-in-screen asks main for the pop-up', async () => {
    const p = page();
    await p.show('menu');
    expect(p.document.querySelector('.panel')).not.toBeNull();
    expect(p.document.querySelector('.pip-controls')).toBeNull();
    const labels = p.text('.actions .act');
    expect(labels.some((l) => /quieter|louder|^Mute /.test(l))).toBe(false);
    expect(labels).toContain('Close second screen');
    const index = labels.indexOf('Screen-in-screen');
    await p.key('ArrowDown');
    for (let i = 0; i < index; i++) await p.key('ArrowRight');
    await p.key('Enter');
    expect(p.named('pipShow')).toHaveLength(1);
  });
});

describe('pip-controls', () => {
  it('moves over rows of different lengths without wrapping', () => {
    const rows = [3, 3, 2, 2, 1];
    expect(moveGridFocus({ row: 0, col: 2 }, 'ArrowRight', rows)).toEqual({ row: 0, col: 2 });
    expect(moveGridFocus({ row: 1, col: 2 }, 'ArrowDown', rows)).toEqual({ row: 2, col: 1 });
    expect(moveGridFocus({ row: 3, col: 1 }, 'ArrowDown', rows)).toEqual({ row: 4, col: 0 });
    expect(moveGridFocus({ row: 4, col: 0 }, 'ArrowDown', rows)).toEqual({ row: 4, col: 0 });
    expect(moveGridFocus({ row: 0, col: 0 }, 'ArrowUp', rows)).toEqual({ row: 0, col: 0 });
    expect(moveGridFocus({ row: 2, col: 1 }, 'ArrowUp', rows)).toEqual({ row: 1, col: 1 });
    // A grid that lost a row (the main app closed) clamps the highlight back inside it.
    expect(moveGridFocus({ row: 9, col: 9 }, 'Enter', [3, 2])).toEqual({ row: 1, col: 1 });
    expect(moveGridFocus({ row: 0, col: 0 }, 'ArrowDown', [])).toEqual({ row: 0, col: 0 });
  });

  it('splits actions into rows and words each level', () => {
    expect(inRows([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(levelText(null)).toBe('Checking…');
    expect(levelText({ available: false, volume: 0, muted: false })).toBe('No sound yet');
    expect(levelText({ available: true, volume: 30, muted: true })).toBe('Muted');
    expect(levelText({ available: true, volume: 30, muted: false })).toBe('30%');
  });
});
