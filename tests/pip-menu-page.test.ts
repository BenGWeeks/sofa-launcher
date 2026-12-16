import { join } from 'node:path';
import { pageDom } from './support/page-dom';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { build } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PanelState, PipState, TileState } from '../src/shared/types';
import { boxRegion, inRows, intersects, levelText, moveGridFocus, volumeRowsStacked, type Rect, type Size } from '../src/renderer/src/lib/pip-controls';
import { insetBounds } from '../src/main/pip';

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
/** Where main puts the inset on a screen this size, at 1×: the page is given it (PipState.insetRect). */
const mainInset = (screen: Size, corner: number, size: number): Rect => insetBounds({ x: 0, y: 0, ...screen }, corner, size);

function page(options: {
  pip?: PipState; audio?: Partial<Record<'base' | 'inset', Level>>; start?: () => Promise<{ ok: boolean; message?: string }>;
  apps?: () => Promise<TileState[]>; control?: (action: unknown) => Promise<void>; boxHeight?: number; screen?: Size;
} = {}) {
  const { dom } = pageDom();
  if (options.screen) {
    Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: options.screen.width });
    Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: options.screen.height });
  }
  const screen = { width: dom.window.innerWidth, height: dom.window.innerHeight };
  /** As main sends a pair to the panel's page: with where the inset is (pipForPanel). */
  const measured = (value: PipState): PipState => (value.active && value.insetId && !value.expanded && !value.insetRect
    ? { ...value, insetRect: mainInset(screen, value.corner ?? 0, value.size ?? 0) } : value);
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
  let pip = measured(options.pip ?? PINNED);
  const answers: Record<string, (...args: unknown[]) => unknown> = {
    listApps: () => (options.apps ?? (() => Promise.resolve(APPS)))(),
    pipControl: (action) => (options.control ?? (async () => undefined))(action),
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
      const answer = { ...level }; // as main read it when asked
      if (!hold || action === 'get') return Promise.resolve(answer);
      return new Promise((resolve) => pending.push(() => resolve(answer)));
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
  /** Each element scrolled into view, in order. */
  const scrolled: Element[] = [];
  dom.window.HTMLElement.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
  // No layout here: the controls' box measures this tall, everything else nothing.
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetHeight', {
    configurable: true, get(this: Element) { return this.classList.contains('pip-controls') ? options.boxHeight ?? 500 : 0; },
  });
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
  let showings = 0;
  /** Main showing the panel over YouTube: the pop-up ('pip') or the slide-up menu. */
  async function show(view: 'pip' | 'menu' = 'pip') {
    await frames(); // the page has loaded (its own first read of the apps), as the panel's window has long before
    emit('onPanel', { apps: APPS, currentAppId: 'youtube', pip, view, showing: ++showings } satisfies PanelState);
    await frames(8);
  }
  function setPip(value: PipState) { pip = measured(value); emit('onPip', pip); }
  /** A positioned element's rectangle, from its inline style. */
  const rect = (selector: string): Rect => {
    const style = (document.querySelector(selector) as HTMLElement).style;
    return { x: parseFloat(style.left), y: parseFloat(style.top), width: parseFloat(style.width), height: parseFloat(style.height) };
  };
  return { dom, document, emit, key, frames, calls, named, text, focused, show, setPip, levels, pending, scrolled, rect, holdAudio: () => { hold = true; } };
}

describe('the screen-in-screen pop-up over the app', () => {
  it('can choose the camera with the remote while the player has focus', async () => {
    const p = page({ pip: { active: false } });
    await p.show();
    for (const key of ['ArrowRight', 'Enter']) {
      p.emit('onAction', { action: 'panelKey', context: 'panel', key });
      await p.frames();
    }
    expect(p.named('pipStart').map(c => c.args)).toEqual([['youtube', 'cotcam']]);
  });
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

  it('Back, from the keyboard or the remote, closes it and returns to the app, once', async () => {
    const p = page();
    await p.show();
    await p.key('Escape');
    expect(p.named('panelDismiss').map((c) => c.args)).toEqual([[1]]); // for main's showing 1
    // Until main has returned to the app and hidden the window, the pop-up stays, taking no keys:
    // the slide-up menu never shows in between, and another Back asks nothing more.
    expect(p.document.querySelector('.pip-controls')).not.toBeNull();
    expect(p.document.querySelector('.panel')).toBeNull();
    await p.key('Escape');
    await p.key('ArrowRight');
    await p.key('Enter');
    expect(p.named('panelDismiss')).toHaveLength(1);
    expect(p.named('pipAudio').filter((c) => c.args[1] !== 'get')).toHaveLength(0);
    p.emit('onPanelHidden');
    await p.frames();
    expect(p.document.querySelector('.pip-controls')).toBeNull();

    await p.show();
    p.emit('onAction', { action: 'back', context: 'panel' });
    await p.frames();
    p.emit('onAction', { action: 'back', context: 'panel' });
    await p.frames();
    expect(p.named('panelDismiss')).toHaveLength(2);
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
    p.emit('onPanelHidden');
    await p.frames();
    expect(p.document.querySelector('.pip-controls')).toBeNull();
  });

  it('Close second screen: the pair ending meanwhile does not close it; the action’s end does, once', async () => {
    let finish!: () => void;
    const p = page({ control: () => new Promise<void>((resolve) => { finish = resolve; }) });
    await p.show();
    await p.key('ArrowDown');
    await p.key('ArrowDown');
    expect(p.focused()).toBe('close-inset');
    await p.key('Enter');
    // Main stops the pair first, while it still arranges where the focus goes.
    p.setPip({ active: false });
    await p.frames();
    expect(p.named('panelDismiss')).toHaveLength(0);
    finish();
    await p.frames();
    expect(p.named('pipControl').map((c) => c.args)).toEqual([['close-inset']]);
    expect(p.named('panelDismiss')).toHaveLength(1);
  });

  it('keeps the highlight in view as the arrows move it', async () => {
    const p = page({ pip: { ...PINNED, pinned: false, insetId: 'netflix' } });
    await p.show();
    for (let i = 0; i < 6; i++) await p.key('ArrowDown');
    await p.key('ArrowRight');
    expect(p.focused()).toBe('stop');
    expect(p.scrolled.at(-1)).toBe(p.document.querySelector('.pip-controls .opt.f'));
  });

  it('a late answer to the page’s own first read of the apps never replaces the pop-up', async () => {
    let answer!: (apps: TileState[]) => void;
    const p = page({ apps: () => new Promise((resolve) => { answer = resolve; }) });
    await p.frames(); // mounted, its own read of the apps still unanswered
    p.emit('onPanel', { apps: APPS, currentAppId: 'youtube', pip: PINNED, view: 'pip' } satisfies PanelState);
    await p.frames(8);
    expect(p.document.querySelector('.pip-controls')).not.toBeNull();
    answer([...APPS, tile('tidal', 'TIDAL')]);
    await p.frames(8);
    expect(p.document.querySelector('.pip-controls')).not.toBeNull();
    expect(p.text('.pip-controls h3')).toEqual(['Cot Cam over YouTube']);
  });

  it('a window with no sound yet is asked again, on OK and every few seconds, and comes alive', async () => {
    const p = page({ audio: { base: { available: false, volume: 0, muted: false } } });
    await p.show();
    expect(p.text('.vol-row .vol-level')[0]).toBe('No sound yet');
    await p.key('Enter'); // OK on a row with nothing to control: look again
    expect(p.named('pipAudio').filter((c) => c.args[0] === 'base').map((c) => c.args[1])).toEqual(['get', 'get']);
    p.levels.base.available = true; p.levels.base.volume = 55; // YouTube starts playing
    await new Promise((resolve) => setTimeout(resolve, 2300));
    await p.frames();
    expect(p.text('.vol-row .vol-level')[0]).toBe('55%');
    await p.key('ArrowRight');
    await p.key('Enter');
    expect(p.named('pipAudio').at(-1)!.args).toEqual(['base', 'up']);
  });

  it('a level read for an earlier main app is dropped when the main app changes', async () => {
    const p = page();
    p.holdAudio();
    await p.show();
    await p.key('ArrowRight');
    await p.key('Enter'); // YouTube up: main has not answered yet
    p.levels.base.volume = 12; // Netflix's level, read afresh below
    p.setPip({ ...PINNED, baseId: 'netflix' }); // Netflix opened: the camera's main app now
    await p.frames();
    expect(p.text('.vol-row .vol-level')[0]).toBe('12%');
    p.pending.shift()!(); // the late answer about YouTube (41%)
    await p.frames();
    expect(p.text('.vol-row .vol-name')[0]).toBe('Netflix');
    expect(p.text('.vol-row .vol-level')[0]).toBe('12%');
    expect(p.named('pipAudio').filter((c) => c.args[0] === 'base' && c.args[1] === 'get').length).toBeGreaterThanOrEqual(2);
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
    expect(labels).not.toContain('Close second screen');
    expect(labels).not.toContain('Browse second screen');
    const index = labels.indexOf('Screen-in-screen');
    await p.key('ArrowDown');
    for (let i = 0; i < index; i++) await p.key('ArrowRight');
    await p.key('Enter');
    expect(p.named('pipShow')).toHaveLength(1);
  });

  it('after Back, a click or pointing on a volume button does nothing until main has hidden it', async () => {
    const p = page();
    await p.show();
    await p.key('Escape');
    expect(p.named('panelDismiss')).toHaveLength(1);
    const up = p.document.querySelector('.vol-row[data-role="base"] .opt[data-action="up"]') as HTMLElement;
    up.dispatchEvent(new p.dom.window.Event('pointermove', { bubbles: true }));
    up.click();
    (p.document.querySelector('.vol-row[data-role="inset"] .opt[data-action="mute"]') as HTMLElement).click();
    (p.document.querySelector('.pip-controls .opt[data-id="stop"]') as HTMLElement).click();
    (p.document.querySelector('.dim') as HTMLElement).click();
    await p.frames();
    expect(p.named('pipAudio').filter((c) => c.args[1] !== 'get')).toHaveLength(0);
    expect(p.named('pipControl')).toHaveLength(0);
    expect(p.named('panelDismiss')).toHaveLength(1);
    expect(p.focused()).toBe('YouTube down');
    expect(p.document.querySelector('.dim.shut')).not.toBeNull(); // and nothing reacts to the pointer
  });

  it('Back while Close second screen is still being done waits for it: one ending, after the control’s', async () => {
    let finish!: () => void;
    const p = page({ control: () => new Promise<void>((resolve) => { finish = resolve; }) });
    await p.show();
    await p.key('ArrowDown');
    await p.key('ArrowDown');
    expect(p.focused()).toBe('close-inset');
    await p.key('Enter');
    await p.key('Escape'); // main is still handing the focus on
    (p.document.querySelector('.pip-controls .close') as HTMLElement | null)?.click();
    await p.frames();
    expect(p.named('panelDismiss')).toHaveLength(0);
    // Nothing else is taken meanwhile.
    await p.key('ArrowUp');
    await p.key('Enter');
    expect(p.named('pipAudio').filter((c) => c.args[1] !== 'get')).toHaveLength(0);
    finish();
    await p.frames();
    expect(p.named('pipControl').map((c) => c.args)).toEqual([['close-inset']]);
    expect(p.named('panelDismiss')).toHaveLength(1);
  });

  it('Choose different apps while Close second screen is still being done does nothing: Back still waits for the control', async () => {
    let finish!: () => void;
    const p = page({ control: () => new Promise<void>((resolve) => { finish = resolve; }) });
    await p.show();
    await p.key('ArrowDown');
    await p.key('ArrowDown');
    expect(p.focused()).toBe('close-inset');
    await p.key('Enter');
    (p.document.querySelector('.pip-controls .opt[data-id="choose"]') as HTMLElement).click();
    await p.frames();
    expect(p.document.querySelector('.pip-controls')).not.toBeNull(); // still the controls, not the chooser
    expect(p.document.querySelector('.pip-chooser')).toBeNull();
    await p.key('Escape');
    expect(p.named('panelDismiss')).toHaveLength(0);
    finish();
    await p.frames();
    expect(p.named('panelDismiss')).toHaveLength(1);
  });

  it('Close second screen still finishing when Red asks for a fresh chooser: the fresh one is never closed by it', async () => {
    let finish!: () => void;
    const p = page({ control: () => new Promise<void>((resolve) => { finish = resolve; }) });
    await p.show();
    await p.key('ArrowDown');
    await p.key('ArrowDown');
    expect(p.focused()).toBe('close-inset');
    await p.key('Enter');
    p.setPip({ active: false }); // main stops the pair while the inset app is still closing
    await p.frames();
    p.emit('onPanel', { apps: APPS, currentAppId: 'youtube', pip: { active: false }, view: 'pip' } satisfies PanelState); // Red: a fresh chooser
    await p.frames(8);
    expect(p.document.querySelector('.pip-chooser')).not.toBeNull();
    finish(); // the old control returns
    await p.frames();
    expect(p.named('panelDismiss')).toHaveLength(0);
    expect(p.document.querySelector('.pip-chooser')).not.toBeNull();
    expect(p.document.querySelector('.pip-chooser.shut')).toBeNull(); // still takes keys
    await p.key('ArrowRight');
    await p.key('Enter');
    expect(p.named('pipStart')).toHaveLength(1);
  });

  it.each(['Back', 'pair ended'])('%s during a move closes the pop-up once the move finishes', async (event) => {
    let finish!: () => void;
    const p = page({ control: () => new Promise<void>((resolve) => { finish = resolve; }) });
    await p.show();
    for (let i = 0; i < 3; i++) await p.key('ArrowDown');
    expect(p.focused()).toBe('corner');
    await p.key('Enter');
    if (event === 'Back') await p.key('Escape');
    else p.setPip({ active: false });
    expect(p.named('panelDismiss')).toHaveLength(0);
    finish();
    await p.frames();
    expect(p.named('panelDismiss')).toHaveLength(1);
  });
});

describe('the pop-up beside a pinned camera', () => {
  it.each([0, 1, 2, 3])('keeps its box off the inset in corner %s, and leaves the inset unveiled', async (corner) => {
    const p = page({ pip: { ...PINNED, corner, size: 0 } });
    await p.show();
    const screen = { width: p.dom.window.innerWidth, height: p.dom.window.innerHeight };
    const inset = mainInset(screen, corner, 0);
    expect(p.document.querySelector('.dim.holed')).not.toBeNull();
    expect(p.rect('.dim .hole')).toEqual(inset);
    expect(intersects(p.rect('.dim .place'), inset)).toBe(false);
    // The box is centred in that place, so it is clear too.
    const place = p.rect('.dim .place');
    expect(place.width).toBeGreaterThanOrEqual(screen.width * 0.62);
  });

  it('is centred when that is clear of the inset', async () => {
    const p = page({ pip: { ...PINNED, corner: 0, size: 0 }, boxHeight: 200 });
    await p.show();
    expect(p.rect('.dim .place')).toEqual({ x: 0, y: 0, width: p.dom.window.innerWidth, height: p.dom.window.innerHeight });
  });

  it('keeps both windows’ names beside a 50% inset on a 1920×1080 screen: each above its controls', async () => {
    const p = page({ pip: { ...PINNED, corner: 0, size: 2 }, screen: { width: 1920, height: 1080 }, boxHeight: 700 });
    await p.show();
    const region = p.rect('.dim .place');
    expect(region.width).toBe(902); // beside the camera, as the review measured
    expect(p.document.querySelectorAll('.vol-row.stacked')).toHaveLength(2);
    expect(p.text('.vol-row .vol-name')).toEqual(['YouTube', 'Cot Cam']);
  });

  it('keeps each name in line with its controls when the box has the room', async () => {
    const p = page({ pip: { ...PINNED, corner: 0, size: 0 }, screen: { width: 1920, height: 1080 }, boxHeight: 300 });
    await p.show();
    expect(p.document.querySelectorAll('.vol-row')).toHaveLength(2);
    expect(p.document.querySelectorAll('.vol-row.stacked')).toHaveLength(0);
  });

  it('follows main’s measure of the inset, not its own sum (a 2× screen rounds differently)', async () => {
    const insetRect = { x: 311, y: 171, width: 320, height: 180 };
    const p = page({ pip: { ...PINNED, corner: 0, size: 2, insetRect }, screen: { width: 640, height: 360 } });
    await p.show();
    expect(p.rect('.dim .hole')).toEqual(insetRect);
    expect(intersects(p.rect('.dim .place'), insetRect)).toBe(false);
  });

  it('a click on the inset does not close it', async () => {
    const p = page();
    await p.show();
    (p.document.querySelector('.dim .hole') as HTMLElement).click();
    await p.frames();
    expect(p.named('panelDismiss')).toHaveLength(0);
  });

  it('Choose different apps keeps the chooser beside the inset too', async () => {
    const p = page({ pip: { ...PINNED, corner: 3, size: 2 } });
    await p.show();
    for (let i = 0; i < 4; i++) await p.key('ArrowDown');
    expect(p.focused()).toBe('choose');
    await p.key('Enter');
    const screen = { width: p.dom.window.innerWidth, height: p.dom.window.innerHeight };
    expect(p.document.querySelector('.pip-chooser.holed')).not.toBeNull();
    expect(intersects(p.rect('.chooser-body'), mainInset(screen, 3, 2))).toBe(false);
  });

  it('on Home, or with no pair, nothing is cut out', async () => {
    const p = page({ pip: { active: false } });
    await p.show();
    expect(p.document.querySelector('.hole')).toBeNull();
    expect(p.document.querySelector('.pip-chooser.holed')).toBeNull();
  });
});

describe('pip-controls placement', () => {
  const tv = { width: 1920, height: 1080 };
  it('never gives the box a place over the inset, whatever the corner, size or box', () => {
    for (const corner of [0, 1, 2, 3]) for (const size of [0, 1, 2]) for (const height of [300, 700, 1000]) {
      const inset = mainInset(tv, corner, size);
      const region = boxRegion(tv, inset, { width: 1190, height });
      // The box as the page lays it out: centred in its place, shrunk to it if need be.
      const width = Math.min(1190, region.width);
      const tall = Math.min(height, region.height);
      const placed = { x: region.x + (region.width - width) / 2, y: region.y + (region.height - tall) / 2, width, height: tall };
      expect(intersects(placed, inset), `corner ${corner} size ${size} height ${height}`).toBe(false);
    }
  });

  it('puts the volume names on their own line only when the box is squeezed', () => {
    // Beside a 50% inset at 1920×1080 the box has 902 px: the level, buttons and gaps alone need 40.2rem of it.
    expect(volumeRowsStacked(tv, 902)).toBe(true);
    expect(volumeRowsStacked(tv, tv.width)).toBe(false);
    expect(volumeRowsStacked({ width: 1280, height: 720 }, 1280)).toBe(false);
  });

  it('puts the box on the side away from the inset', () => {
    const box = { width: 1190, height: 700 };
    const right = boxRegion(tv, mainInset(tv, 0, 0), box); // bottom-right inset
    expect(right.x).toBe(0);
    expect(right.width).toBeGreaterThanOrEqual(box.width);
    const left = boxRegion(tv, mainInset(tv, 2, 0), box); // top-left inset
    expect(left.x + left.width).toBe(tv.width);
    expect(boxRegion(tv, null, box)).toEqual({ x: 0, y: 0, ...tv });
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
