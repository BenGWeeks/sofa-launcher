import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { pinnedCameraHidden } from '../src/main/pinned-camera';
import { WindowHandoff } from '../src/main/window-handoff';
import type { PanelState, PipState } from '../src/shared/types';

/**
 * Screen-in-screen's pop-up over the app (index.ts's own functions, run for real with their
 * ports stubbed, as close-apps-wiring.test.ts does): chosen over an app it opens in the panel's
 * overlay, never by showing Home, and closing it returns to the app it covered.
 */
const indexSource = ts.createSourceFile('index.ts', readFileSync('src/main/index.ts', 'utf8'), ts.ScriptTarget.Latest, true);
const NAMES = ['showPipMenu', 'openPanel', 'showPanelView', 'dismissPanel', 'hidePanel', 'panelOpen', 'syncCameraOverlays', 'startPip'];
const js = NAMES.map((name) => {
  const node = indexSource.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === name);
  if (!node) throw new Error(`index.ts has no function ${name}`);
  return ts.transpileModule(node.getText(indexSource), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}).join('\n');

/** The module's own `let`s, kept inside the bundle so its functions share them. */
const STATE = ['pipStartGeneration', 'panelReturnTo', 'panelAppId', 'panelAppIdentity', 'panelShownAt', 'keyboardTarget', 'keyboardMicAllowed', 'pinnedStartHold'];

const PIP_PAIR: PipState = { active: true, pinned: true, baseId: 'youtube', insetId: 'cotcam', focused: 'base', corner: 0, size: 0 };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

/** YouTube's window (22) in front, the panel's window hidden, Home hidden. */
function fixture(options: { pip?: PipState; launcherInFront?: boolean; under?: string | null } = {}) {
  const order: string[] = [];
  const youtube = { id: 'youtube', name: 'YouTube', type: 'web' };
  const cotcam = { id: 'cotcam', name: 'Cot Cam', type: 'camera', wmClass: 'sofa-camera-cotcam' };
  const front = { window: options.under === undefined ? '22' : options.under };
  const panelWin = {
    visible: false,
    isDestroyed: () => false,
    isVisible() { return this.visible; },
    showInactive: vi.fn(function (this: { visible: boolean }) { this.visible = true; order.push('panel shown'); sync(); }),
    hide: vi.fn(function (this: { visible: boolean }) { this.visible = false; order.push('panel hidden'); sync(); }),
    focus: vi.fn(),
    setBounds: vi.fn(),
    webContents: { send: vi.fn(), executeJavaScript: vi.fn(async () => true) },
  };
  const wm = {
    activeWindow: vi.fn(async () => front.window),
    activate: vi.fn(async (id: string) => { order.push(`activate ${id}`); }),
    findByClass: vi.fn(async (wmClass: string) => (wmClass === 'sofa-youtube' ? ['22'] : ['31'])),
  };
  const apps = {
    navigate: vi.fn(),
    appForWindow: vi.fn(async (id: string | null) => (id === '22' ? youtube : null)),
    get: vi.fn((id: string) => ({ youtube: { ...youtube, wmClass: 'sofa-youtube' }, cotcam })[id]),
    open: vi.fn(async (id: string) => { order.push(`open ${id}`); return { ok: true }; }),
  };
  const pip = {
    state: options.pip ?? ({ active: false } as PipState),
    stop: vi.fn(async () => undefined),
    start: vi.fn(async () => { order.push('pip started'); }),
  };
  const cameraInputs = { suppressPinned: vi.fn() };
  const ports: Record<string, unknown> = {
    DEMO: false, panelWin, wm, apps, pip, cameraInputs, pinnedCameraHidden,
    windowHandoff: new WindowHandoff(),
    dictation: { cancel: vi.fn(), settled: async () => undefined },
    launcherInFront: () => options.launcherInFront ?? false,
    showHome: vi.fn(async (reason: string) => { order.push(`Home: ${reason}`); }),
    goHome: vi.fn(async (reason: string) => { order.push(`goHome: ${reason}`); }),
    sendAction: vi.fn(),
    launchIdentity: () => 'identity',
    keepPlayingFor: () => null,
    config: { ui: { browser: 'edge' } },
    lastStates: [],
    resizePanel: vi.fn(),
    panelTransientFor: vi.fn(async () => undefined),
    panelPainted: async () => undefined,
    xWindowId: () => '99',
    pushApps: vi.fn(async () => []),
    console: { log: vi.fn(), warn: vi.fn() },
    homeOverlayOpen: false,
    win: { isVisible: () => false, getBounds: () => ({}) },
    pointer: { stop: vi.fn() },
    screen: { getDisplayMatching: () => ({}) },
    physicalBounds: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    hideLauncher: vi.fn(() => order.push('Home hidden')),
    toast: vi.fn(),
    volumeKeys: [],
  };
  const built = new Function(...Object.keys(ports),
    `let ${STATE.map((name) => `${name} = ${name === 'pinnedStartHold' || name.startsWith('panel') || name === 'keyboardTarget' ? 'null' : name === 'keyboardMicAllowed' ? 'false' : '0'}`).join(', ')};
     ${js};
     return { ${NAMES.join(', ')}, cancel: () => { pipStartGeneration++; }, returnTo: () => panelReturnTo };`,
  )(...Object.values(ports)) as {
    showPipMenu(): Promise<void>; openPanel(view?: 'menu' | 'pip'): Promise<void>; dismissPanel(): void | Promise<void>;
    hidePanel(reactivate: boolean): void | Promise<void>; startPip(base: string, inset: string): Promise<{ ok: boolean; message?: string }>;
    cancel(): void; returnTo(): string | null;
  };
  function sync() { (built as unknown as { syncCameraOverlays(): void }).syncCameraOverlays(); }
  /** Every state the panel's window was sent, in order. */
  const panelStates = () => panelWin.webContents.send.mock.calls.filter(([channel]) => channel === 'panel').map(([, state]) => state as PanelState);
  return { ...built, ports, panelWin, wm, apps, pip, cameraInputs, order, front, panelStates, youtube };
}

describe('Screen-in-screen over an app', () => {
  it('from the panel over YouTube, shows the pop-up in the panel over it, without showing Home', async () => {
    const f = fixture({ pip: PIP_PAIR });
    await f.openPanel();
    expect(f.panelStates().at(-1)).toMatchObject({ currentAppId: 'youtube', view: 'menu' });
    await f.showPipMenu();
    expect(f.ports.showHome).not.toHaveBeenCalled();
    expect(f.ports.goHome).not.toHaveBeenCalled();
    expect(f.ports.sendAction).not.toHaveBeenCalled();
    // The same panel window, still over YouTube, now showing the pop-up with the active pair.
    expect(f.panelStates().at(-1)).toMatchObject({ currentAppId: 'youtube', view: 'pip', pip: PIP_PAIR });
    expect(f.panelWin.visible).toBe(true);
    expect(f.panelWin.showInactive).toHaveBeenCalledOnce();
    expect(f.returnTo()).toBe('22');
  });

  it('with Red over YouTube (no panel up), opens the pop-up over the app the same way', async () => {
    const f = fixture();
    await f.showPipMenu();
    expect(f.ports.showHome).not.toHaveBeenCalled();
    expect(f.panelStates()).toEqual([expect.objectContaining({ currentAppId: 'youtube', view: 'pip', pip: { active: false } })]);
    expect(f.panelWin.visible).toBe(true);
    // Kept in the app's fullscreen layer, as the slide-up menu is.
    expect(f.ports.panelTransientFor).toHaveBeenCalledWith('22');
    expect(f.returnTo()).toBe('22');
  });

  it('on Home, or over a window that is not one of Sofa’s apps, still opens on Home', async () => {
    const home = fixture({ launcherInFront: true });
    await home.showPipMenu();
    expect(home.ports.showHome).toHaveBeenCalledWith('screen-in-screen chooser');
    expect(home.ports.sendAction).toHaveBeenCalledWith({ action: 'cameraToggle', context: 'home', appId: undefined });
    expect(home.panelWin.showInactive).not.toHaveBeenCalled();

    const desktop = fixture({ under: '5' });
    await desktop.showPipMenu();
    expect(desktop.ports.showHome).toHaveBeenCalledWith('screen-in-screen chooser');
    expect(desktop.panelWin.showInactive).not.toHaveBeenCalled();
  });

  it('closing the pop-up returns focus to the app it covered', async () => {
    const f = fixture({ pip: PIP_PAIR });
    await f.showPipMenu();
    await f.dismissPanel();
    expect(f.wm.activate).toHaveBeenLastCalledWith('22');
    expect(f.panelWin.visible).toBe(false);
    // YouTube is re-activated before the overlay goes, so nothing else shows in between.
    expect(f.order.slice(-2)).toEqual(['activate 22', 'panel hidden']);
    expect(f.ports.goHome).not.toHaveBeenCalled();
  });

  it('once an action has handed focus on (the panel already hidden), closing does nothing more', async () => {
    const f = fixture({ pip: PIP_PAIR });
    await f.showPipMenu();
    await f.hidePanel(false); // e.g. Control YouTube: main activated it and hid the overlay
    f.wm.activate.mockClear();
    await f.dismissPanel();
    expect(f.wm.activate).not.toHaveBeenCalled();
    expect(f.ports.goHome).not.toHaveBeenCalled();
  });

  it('keeps a pinned camera unmapped while the pop-up is over it, and maps it again on close', async () => {
    const f = fixture({ pip: PIP_PAIR });
    await f.showPipMenu();
    expect(f.cameraInputs.suppressPinned).toHaveBeenLastCalledWith(true);
    await f.dismissPanel();
    expect(f.cameraInputs.suppressPinned).toHaveBeenLastCalledWith(false);
  });

  it('a newer press, Home or Stop meanwhile cancels an earlier one', async () => {
    const f = fixture();
    const slow = deferred<string | null>();
    f.wm.activeWindow.mockImplementationOnce(() => slow.promise);
    const first = f.showPipMenu();
    f.cancel(); // what goHome, startPip and pip:control stop do
    slow.resolve('22');
    await first;
    expect(f.panelWin.showInactive).not.toHaveBeenCalled();
    expect(f.ports.showHome).not.toHaveBeenCalled();

    const again = deferred<string | null>();
    f.wm.activeWindow.mockImplementationOnce(() => again.promise);
    const older = f.showPipMenu();
    await f.showPipMenu(); // pressed twice: only the newer one opens
    again.resolve('22');
    await older;
    expect(f.panelWin.showInactive).toHaveBeenCalledOnce();
    expect(f.panelStates().filter((s) => s.view === 'pip')).toHaveLength(1);
  });

  it('a start chosen in the pop-up and cancelled with Back stops before Home is shown', async () => {
    const f = fixture();
    await f.showPipMenu();
    const opening = deferred<{ ok: boolean }>();
    f.apps.open.mockImplementationOnce(() => opening.promise);
    const start = f.startPip('youtube', 'cotcam');
    f.cancel(); // Back while "Opening both apps…": pip:control stop
    opening.resolve({ ok: true });
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    expect(f.ports.showHome).not.toHaveBeenCalled();
    expect(f.pip.start).not.toHaveBeenCalled();
  });

  it('a start chosen in the pop-up covers the desktop with Home while windows move, then leaves the pair', async () => {
    const f = fixture();
    await f.showPipMenu();
    const before = f.order.length;
    expect(await f.startPip('youtube', 'cotcam')).toEqual({ ok: true });
    expect(f.order.slice(before).filter((line) => !line.startsWith('open')))
      .toEqual(['Home: screen-in-screen starting', 'pip started', 'panel hidden', 'Home hidden']);
    expect(f.panelWin.visible).toBe(false);
  });
});
