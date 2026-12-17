import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { cameraDipBounds, pinnedCameraHidden } from '../src/main/pinned-camera';
import { insetBounds } from '../src/main/pip';
import { WindowHandoff } from '../src/main/window-handoff';
import { MusicButtons } from '../src/main/kept-music';
import { LEFT_FOR_HOME } from '../src/main/app-dictation';
import { isYoutubeTv } from '../src/main/web-url';
import type { PlaybackStatus } from '../src/main/mpris';
import { PanelQueue, Superseded } from '../src/main/panel-queue';
import type { PanelState, PipState } from '../src/shared/types';

/**
 * Screen-in-screen's pop-up over the app (index.ts's own functions, run for real with their
 * ports stubbed, as close-apps-wiring.test.ts does): chosen over an app it opens in the panel's
 * overlay, never by showing Home; closing it returns to the app it covered; a pinned camera
 * stays in view; a start chosen there is owned by it from the first app opening to the last.
 */
const indexSource = ts.createSourceFile('index.ts', readFileSync('src/main/index.ts', 'utf8'), ts.ScriptTarget.Latest, true);
const NAMES = ['panelBounds', 'resizePanel', 'showPipMenu', 'openPanel', 'showPanelView', 'focusPanel', 'dismissPanel', 'dismissPanelFrom', 'panelBlurred', 'hidePanel',
  'panelOpen', 'syncCameraOverlays', 'raisePinnedInset', 'startPip', 'startPipNow', 'openKeyboard', 'pipForPanel', 'openPanelStep', 'openPanelNow', 'playOnUnderPanel', 'markAppCurrent', 'showHomeNow', 'refocusHome', 'openPanelFromEdge', 'newShowing', 'openAppNow', 'refocusApp', 'makingShowing', 'stopPipFromControl', 'pairStoppedFromPanel', 'onAction', 'userActed', 'cancelPipStart'];
const js = NAMES.map((name) => {
  const node = indexSource.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === name);
  if (!node) throw new Error(`index.ts has no function ${name}`);
  return ts.transpileModule(node.getText(indexSource), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}).join('\n');

/** The module's own `let`s, kept inside the bundle so its functions share them. */
const STATE = `let pipStartGeneration = 0, panelReturnTo = null, panelAppId = null, panelAppIdentity = null, panelShownAt = 0,
  keyboardTarget = null, keyboardMicAllowed = false, pinnedStartHold = null, pipStartInPanel = null, panelView = 'menu',
  latestPipStart = 0, panelShowing = { id: 0, token: 0 }, latestOpenId = null, showingsPending = 0, panelCurrentMoved = false, startSwitches = null, guideReturnTo = null, buttonTesting = false, containersViewOpen = false, remoteGeneration = 0; const CANCELLED = { ok: false, message: 'Cancelled' };`;

const PIP_PAIR: PipState = { active: true, pinned: true, baseId: 'youtube', insetId: 'cotcam', focused: 'base', corner: 0, size: 0 };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

type Built = {
  showPipMenu(): Promise<void>; openPanel(view?: 'menu' | 'pip'): Promise<number | 'home' | null>; dismissPanel(): void | Promise<void>;
  dismissPanelFrom(e: unknown): void | Promise<void>; hidePanel(reactivate: boolean, openedId?: string): void | Promise<void>;
  startPip(base: string, inset: string): Promise<{ ok: boolean; message?: string }>; openKeyboard(): Promise<void>;
  syncCameraOverlays(): void; panelBlurred(): void; showHomeNow(reason: string): Promise<void>; openPanelFromEdge(): Promise<void>;
  dismissPanelFrom(e: unknown, showing?: unknown): void | Promise<void>; openAppNow(id: string, options: object, source: string): Promise<{ ok: boolean }>;
  cancel(): void; returnTo(): string | null; stopPipFromControl(): Promise<void>; onAction(action: string): Promise<void>; userActed(): number;
};

/**
 * YouTube's window (22) in front, Cot Cam's viewer (31), the panel's window (99) hidden, Home
 * hidden. Activating any window but the panel's takes the focus from it, and the panel's real
 * blur handler runs, as KWin and Electron do. `clock` is Date.now().
 */
function fixture(options: { pip?: PipState; launcherInFront?: boolean; under?: string | null } = {}) {
  const order: string[] = [];
  const clock = { now: 1_000_000 };
  const youtube = { id: 'youtube', name: 'YouTube', type: 'web', wmClass: 'sofa-youtube', hotkeys: {} as Record<string, string>, url: undefined as string | undefined };
  const cotcam = { id: 'cotcam', name: 'Cot Cam', type: 'camera', wmClass: 'sofa-camera-cotcam', hotkeys: {} as Record<string, string> };
  const netflix = { id: 'netflix', name: 'Netflix', type: 'web', wmClass: 'sofa-netflix', hotkeys: {} as Record<string, string> };
  const music = { id: 'music', name: 'Music', type: 'web', wmClass: 'sofa-music', hotkeys: {} as Record<string, string> };
  const windowOf: Record<string, string> = { youtube: '22', cotcam: '31', netflix: '33', music: '44' };
  const front = { window: options.under === undefined ? '22' : options.under };
  let built!: Built;
  /** Home's window (X11 window 1), hidden. */
  const home = {
    visible: false,
    focused: false,
    isDestroyed: () => false,
    isVisible() { return this.visible; },
    isFocused() { return this.focused; },
    isFullScreen: () => true,
    setFullScreen: vi.fn(),
    getBounds: () => ({}),
    once(_event: string, listener: () => void) { queueMicrotask(listener); },
    show() { this.visible = true; order.push('Home shown'); },
    focus() { this.focused = true; },
  };
  const panelWin = {
    visible: false,
    focused: false,
    isDestroyed: () => false,
    isVisible() { return this.visible; },
    isFocused() { return this.focused; },
    showInactive: vi.fn(function (this: { visible: boolean }) { this.visible = true; order.push('panel shown'); built.syncCameraOverlays(); }),
    hide: vi.fn(function (this: { visible: boolean; focused: boolean }) { this.visible = false; this.focused = false; order.push('panel hidden'); built.syncCameraOverlays(); }),
    focus: vi.fn(function (this: { focused: boolean }) { this.focused = true; }),
    setBounds: vi.fn(),
    webContents: { send: vi.fn(), executeJavaScript: vi.fn(async () => true) },
  };
  const wm = {
    activeWindow: vi.fn(async () => front.window),
    activate: vi.fn(async (id: string) => {
      order.push(`activate ${id}`);
      front.window = id;
      if (id === '99') return;
      // Another window took the keyboard: the panel's window is told it lost focus.
      if (panelWin.focused) { panelWin.focused = false; built.panelBlurred(); }
    }),
    findByClass: vi.fn(async (wmClass: string) => [({ 'sofa-youtube': '22', 'sofa-netflix': '33', 'sofa-music': '44' } as Record<string, string>)[wmClass] ?? '31']),
  };
  /**
   * As AppManager does (apps.ts open/navigate/markCurrent): each open is a navigation; one that
   * navigation has moved on from by the time its window is up never activates it or becomes the
   * current app. `held`: an app whose launch waits for that promise (a cold start).
   */
  const nav = { generation: 0, switches: 0, lastAppId: null as string | null, foreground: null as string | null, held: new Map<string, Promise<unknown>>() };
  async function openApp(id: string, options?: { insetStart?: number }): Promise<{ ok: boolean; message?: string }> {
    nav.switches++;
    const generation = ++nav.generation;
    order.push(`open ${id}`);
    const held = nav.held.get(id);
    if (held) { nav.held.delete(id); await held; }
    if (generation !== nav.generation) return { ok: false };
    if (options?.insetStart !== undefined) return { ok: true };
    await wm.activate(windowOf[id]!);
    if (generation !== nav.generation) return { ok: false };
    nav.lastAppId = id;
    nav.foreground = id;
    return { ok: true };
  }
  const apps = {
    navigate: vi.fn(() => { nav.generation++; nav.foreground = null; }),
    markCurrent: vi.fn((id: string, inFront: boolean) => { nav.switches++; nav.lastAppId = id; nav.foreground = inFront ? id : null; }),
    get switches() { return nav.switches; },
    get lastAppId() { return nav.lastAppId; },
    get foreground() { return nav.foreground; },
    appForWindow: vi.fn(async (id: string | null) => ({ '22': youtube, '31': cotcam, '33': netflix, '44': music } as Record<string, typeof netflix>)[id ?? ''] ?? null),
    get: vi.fn((id: string) => ({ youtube, cotcam, netflix, music } as Record<string, unknown>)[id]),
    open: vi.fn(openApp),
  };
  const pip = {
    state: options.pip ?? ({ active: false } as PipState),
    get pinned() { return !!this.state.pinned; },
    get insetArea() { return this.state.active && !this.state.expanded ? insetBounds({ x: 0, y: 0, width: 1920, height: 1080 }, this.state.corner ?? 0, this.state.size ?? 0) : null; },
    stop: vi.fn(async () => undefined),
    opening: vi.fn(async () => undefined),
    opened: vi.fn(async () => undefined),
    start: vi.fn(async () => { order.push('pip started'); }),
    home: vi.fn(async () => { order.push('camera raised'); }),
  };
  const cameraInputs = { suppressPinned: vi.fn(), windowsFor: () => ['31'], discardStaged: vi.fn() };
  const panelKeys = {
    active: false,
    start: vi.fn((): boolean => false),
    stop: vi.fn(() => { panelKeys.active = false; }),
  };
  const ports: Record<string, unknown> = {
    DEMO: false, panelWin, wm, apps, pip, cameraInputs, pinnedCameraHidden, cameraDipBounds, panelQueue: new PanelQueue(), Superseded,
    homeScreen: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    Date: { now: () => clock.now },
    windowHandoff: new WindowHandoff(),
    dictation: { cancel: vi.fn(), settled: async () => undefined }, LEFT_FOR_HOME, isYoutubeTv,
    panelKeys,
    launcherInFront: () => options.launcherInFront ?? false,
    showHome: vi.fn(async (reason: string) => { order.push(`Home: ${reason}`); }),
    goHome: vi.fn(async (reason: string) => { order.push(`goHome: ${reason}`); }),
    sendAction: vi.fn(),
    launchIdentity: () => 'identity',
    keepPlayingFor: () => null,
    config: { ui: { browser: 'edge' } },
    lastStates: [],
    panelTransientFor: vi.fn(async () => undefined),
    panelPainted: vi.fn(async () => undefined),
    xWindowId: (w: unknown) => (w === home ? '1' : '99'),
    pushApps: vi.fn(async () => []),
    console: { log: vi.fn(), warn: vi.fn() },
    homeOverlayOpen: false,
    win: home,
    quitting: false, DEV: false, coverLaunch: { cancel: vi.fn() }, debouncer: { allow: () => true },
    // openAppNow's own: an app opened from Home (no cover here, nothing pinned).
    openRequestedAt: new Map(), fullscreenHolds: new Set([]), bringToHomeScreen: async () => undefined, restoreFullscreen: async () => undefined,
    holdFullscreen: async () => undefined, voice: { active: false, cancel: () => false }, requiresFullscreen: () => false, launchCoverTimeout: () => 8000,
    openContainers: vi.fn(), openPiggy: vi.fn(),
    pointer: { stop: vi.fn() },
    screen: { getDisplayMatching: () => ({}), screenToDipPoint: (p: { x: number; y: number }) => p, getDisplayNearestPoint: () => ({ scaleFactor: 1 }) },
    physicalBounds: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    hideLauncher: vi.fn(() => order.push('Home hidden')),
    toast: vi.fn(),
    volumeKeys: [],
    fromPanel: (e: { sender: string }) => e.sender === 'panel',
  };
  built = new Function(...Object.keys(ports),
    `${STATE}\n${js};\nreturn { ${NAMES.join(', ')}, cancel: () => { pipStartGeneration++; }, returnTo: () => panelReturnTo };`,
  )(...Object.values(ports)) as Built;
  /** Every state the panel's window was sent, in order. */
  const panelStates = () => panelWin.webContents.send.mock.calls.filter(([channel]) => channel === 'panel').map(([, state]) => state as PanelState);
  /** Some time passes: the panel is no longer "just shown". */
  const later = (ms = 2000) => { clock.now += ms; };
  /** `id`'s next launch waits for `until` (its window not up yet). */
  const hold = (id: string, until: Promise<unknown>) => { nav.held.set(id, until); };
  nav.lastAppId = 'youtube'; nav.foreground = 'youtube'; // YouTube in front
  return { ...built, ports, panelWin, panelKeys, wm, apps, pip, cameraInputs, order, front, panelStates, later, youtube, hold };
}

describe('Screen-in-screen over an app', () => {
  it('anchors the menu to the lower edge on a 4K display at 3×', () => {
    const screen = { x: 0, y: 720, width: 1280, height: 720 };
    const bounds = new Function('homeScreen', 'DEMO', `${js}; return panelBounds();`)(() => screen, false);
    expect((bounds.y - screen.y) * 3).toBe(6);
    expect(bounds.y + bounds.height).toBe(screen.y + screen.height);
  });

  it.each([true, false])('Menu and its chooser keep the YouTube player focused when panel shortcuts are available (%s)', async (available) => {
    const f = fixture();
    f.youtube.url = 'https://www.youtube.com/tv';
    f.panelKeys.start.mockImplementation(() => (f.panelKeys.active = available));
    await f.openPanel();
    expect(f.panelKeys.start).toHaveBeenCalledOnce();
    // Keeping focus alone is insufficient if X11 reports the player fully obscured.
    expect(f.panelWin.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 2, width: 1920, height: 1078 });
    await f.showPipMenu();
    expect(f.front.window).toBe(available ? '22' : '99');
    expect(f.panelWin.visible).toBe(true);
    expect(f.ports.showHome).not.toHaveBeenCalled();
    await f.dismissPanel();
    expect(f.panelKeys.active).toBe(false);
    expect(f.front.window).toBe('22');
    expect(f.panelWin.visible).toBe(false);
  });
  it('Back before Red has found the window cancels the chooser and stays in the video', async () => {
    const f = fixture();
    const lookup = deferred<string>();
    f.wm.activeWindow.mockImplementationOnce(() => lookup.promise);
    const red = f.onAction('cameraToggle');
    await vi.waitFor(() => expect(f.wm.activeWindow).toHaveBeenCalledOnce());
    await f.onAction('back');
    lookup.resolve('22');
    await red;
    expect(f.panelWin.visible).toBe(false);
    expect(f.front.window).toBe('22');
    expect(f.ports.showHome).not.toHaveBeenCalled();
  });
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
    expect(f.panelWin.focused).toBe(true);
    // Kept in the app's fullscreen layer, as the slide-up menu is.
    expect(f.ports.panelTransientFor).toHaveBeenCalledWith('22');
    expect(f.returnTo()).toBe('22');
  });

  it('opens over the window Red was pressed over, read once', async () => {
    const f = fixture();
    const first = deferred<null>();
    f.apps.appForWindow.mockImplementationOnce(async (id) => { await first.promise; return id === '22' ? f.youtube : null; });
    const opening = f.showPipMenu();
    await vi.waitFor(() => expect(f.wm.activeWindow).toHaveBeenCalled());
    f.front.window = '5'; // something else came forward meanwhile
    first.resolve(null);
    await opening;
    expect(f.wm.activeWindow).toHaveBeenCalledOnce();
    expect(f.returnTo()).toBe('22');
    expect(f.ports.panelTransientFor).toHaveBeenCalledWith('22');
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

  it('only the panel’s own page may dismiss it', async () => {
    const f = fixture({ pip: PIP_PAIR });
    await f.showPipMenu();
    expect(() => f.dismissPanelFrom({ sender: 'home' })).toThrow('wrong window');
    expect(f.panelWin.visible).toBe(true);
    await f.dismissPanelFrom({ sender: 'panel' });
    expect(f.panelWin.visible).toBe(false);
  });

  it('Input while the pop-up is up does not open a keyboard under it', async () => {
    const f = fixture({ pip: PIP_PAIR });
    await f.showPipMenu();
    await f.openKeyboard();
    expect(f.panelWin.webContents.send).not.toHaveBeenCalledWith('keyboard', true);
    expect(f.ports.toast).toHaveBeenCalledWith('Close Screen-in-screen to use the keyboard');
    // The slide-up menu still offers it.
    const g = fixture();
    await g.openPanel();
    await g.openKeyboard();
    expect(g.panelWin.webContents.send).toHaveBeenCalledWith('keyboard', true);
  });
});

describe('a pinned camera and the pop-up', () => {
  it('stays in view while the pop-up is over the app, and is raised above it', async () => {
    const f = fixture({ pip: PIP_PAIR });
    await f.showPipMenu();
    expect(f.cameraInputs.suppressPinned).not.toHaveBeenCalledWith(true);
    expect(f.pip.home).toHaveBeenCalled(); // re-raised without focus, after the overlay took it
    expect(f.order.indexOf('camera raised')).toBeGreaterThan(f.order.indexOf('activate 99'));
    await f.dismissPanel();
    expect(f.cameraInputs.suppressPinned).not.toHaveBeenCalledWith(true);
  });

  it('stays in view when the slide-up menu switches to the pop-up', async () => {
    const f = fixture({ pip: PIP_PAIR });
    await f.openPanel();
    expect(f.cameraInputs.suppressPinned).toHaveBeenLastCalledWith(true); // the menu still hides it
    await f.showPipMenu();
    expect(f.cameraInputs.suppressPinned).toHaveBeenLastCalledWith(false);
    expect(f.pip.home).toHaveBeenCalledOnce();
  });

  it('is still hidden under the slide-up menu, and shown again when it closes', async () => {
    const f = fixture({ pip: PIP_PAIR });
    await f.openPanel();
    expect(f.cameraInputs.suppressPinned).toHaveBeenLastCalledWith(true);
    expect(f.pip.home).not.toHaveBeenCalled();
    await f.dismissPanel();
    expect(f.cameraInputs.suppressPinned).toHaveBeenLastCalledWith(false);
  });

  it('the rule itself: only the pop-up view leaves it in view', () => {
    const none = { starting: false, homeOverlayOpen: false, homeVisible: false, panelOpen: true };
    expect(pinnedCameraHidden({ ...none })).toBe(true);
    expect(pinnedCameraHidden({ ...none, panelView: 'menu' })).toBe(true);
    expect(pinnedCameraHidden({ ...none, panelView: 'pip' })).toBe(false);
    // A start still hides it until X11 has prepared it, whatever the panel shows.
    expect(pinnedCameraHidden({ ...none, panelView: 'pip', starting: true })).toBe(true);
  });
});

describe('cancelling a request for the pop-up', () => {
  it('a newer press, Home or Stop before the window is read cancels it', async () => {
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
    await vi.waitFor(() => expect(f.wm.activeWindow).toHaveBeenCalledTimes(2)); // its window is being read
    await f.showPipMenu(); // pressed twice: only the newer one opens
    again.resolve('22');
    await older;
    expect(f.panelWin.showInactive).toHaveBeenCalledOnce();
    expect(f.panelStates().filter((s) => s.view === 'pip')).toHaveLength(1);
  });

  it('cancelled during the transient setup, it is never shown or focused', async () => {
    const f = fixture();
    const transient = deferred<undefined>();
    (f.ports.panelTransientFor as ReturnType<typeof vi.fn>).mockImplementationOnce(() => transient.promise);
    const opening = f.showPipMenu();
    await vi.waitFor(() => expect(f.ports.panelTransientFor).toHaveBeenCalled());
    f.cancel();
    transient.resolve(undefined);
    await opening;
    expect(f.panelWin.showInactive).not.toHaveBeenCalled();
    expect(f.panelWin.focus).not.toHaveBeenCalled();
    expect(f.wm.activate).not.toHaveBeenCalledWith('99');
  });

  it('cancelled while it paints, it never takes the focus and goes again', async () => {
    const f = fixture();
    // Cancelled as it is shown, before its first frame has painted.
    f.panelWin.showInactive.mockImplementationOnce(function (this: { visible: boolean }) { this.visible = true; f.cancel(); });
    await f.showPipMenu();
    expect(f.panelWin.focus).not.toHaveBeenCalled();
    expect(f.wm.activate).not.toHaveBeenCalledWith('99');
    expect(f.panelWin.visible).toBe(false); // not left over YouTube, unfocused
    expect(f.front.window).toBe('22');
  });

  it('Back on the slide-up menu before a Red press is answered drops that press', async () => {
    const f = fixture({ pip: PIP_PAIR });
    await f.openPanel();
    const lookup = deferred<typeof f.youtube | null>();
    f.apps.appForWindow.mockImplementationOnce(() => lookup.promise);
    const red = f.showPipMenu();
    await f.dismissPanel(); // Back: YouTube has the focus again
    expect(f.panelWin.visible).toBe(false);
    expect(f.front.window).toBe('22');
    lookup.resolve(f.youtube);
    await red;
    expect(f.panelWin.showInactive).toHaveBeenCalledOnce(); // the menu's showing only
    expect(f.panelWin.visible).toBe(false);
    expect(f.panelStates().some((s) => s.view === 'pip')).toBe(false);
    expect(f.front.window).toBe('22');
    expect(f.ports.showHome).not.toHaveBeenCalled();
  });
});

describe('Input and the pop-up opening at once', () => {
  it('Input from a hidden panel, then Red before its first paint: the pop-up, and no keyboard', async () => {
    const f = fixture({ pip: PIP_PAIR });
    const paint = deferred<undefined>();
    (f.ports.panelPainted as ReturnType<typeof vi.fn>).mockImplementationOnce(() => paint.promise);
    const input = f.openKeyboard();
    await vi.waitFor(() => expect(f.panelWin.showInactive).toHaveBeenCalled());
    await f.showPipMenu(); // Red, while the menu Input opened has not painted yet
    paint.resolve(undefined);
    await input;
    expect(f.panelStates().map((s) => s.view)).toEqual(['menu', 'pip']);
    expect(f.panelWin.webContents.send).not.toHaveBeenCalledWith('keyboard', true);
    expect(f.panelWin.visible).toBe(true); // the pop-up's, still up
    expect(f.ports.toast).not.toHaveBeenCalled();
  });

  it('Input, then Back before its first paint: no keyboard, and the panel does not stay', async () => {
    const f = fixture();
    const paint = deferred<undefined>();
    (f.ports.panelPainted as ReturnType<typeof vi.fn>).mockImplementationOnce(() => paint.promise);
    const input = f.openKeyboard();
    await vi.waitFor(() => expect(f.panelWin.showInactive).toHaveBeenCalled());
    const back = f.dismissPanel();
    paint.resolve(undefined);
    await back;
    await input;
    expect(f.panelWin.webContents.send).not.toHaveBeenCalledWith('keyboard', true);
    expect(f.panelWin.visible).toBe(false);
  });
});

describe('panel transitions, one at a time (the newest wins)', () => {
  it('two Reds 520 ms apart, the first still painting when the second reads the app: one chooser, up and focused', async () => {
    const f = fixture();
    const paint = deferred<undefined>();
    (f.ports.panelPainted as ReturnType<typeof vi.fn>).mockImplementationOnce(() => paint.promise);
    const first = f.showPipMenu();
    await vi.waitFor(() => expect(f.panelWin.showInactive).toHaveBeenCalled());
    f.later(520);
    const lookup = deferred<typeof f.youtube | null>();
    f.apps.appForWindow.mockImplementationOnce(() => lookup.promise);
    const second = f.showPipMenu();
    await vi.waitFor(() => expect(f.apps.appForWindow).toHaveBeenCalledTimes(2)); // the second reads the app
    paint.resolve(undefined); // the first's frame: it was superseded, it does nothing more
    await first;
    lookup.resolve(f.youtube);
    await second;
    expect(f.panelWin.visible).toBe(true);
    expect(f.panelWin.focused).toBe(true);
    expect(f.panelWin.showInactive).toHaveBeenCalledOnce();
    expect(f.panelStates().at(-1)).toMatchObject({ view: 'pip', currentAppId: 'youtube' });
    expect(f.front.window).toBe('99');
  });

  it('Back on the slider, then Red while YouTube is still painting: the chooser stays up', async () => {
    const f = fixture();
    await f.openPanel();
    f.later();
    const paint = deferred<undefined>();
    (f.ports.panelPainted as ReturnType<typeof vi.fn>).mockImplementationOnce(() => paint.promise);
    const back = f.dismissPanel();
    await vi.waitFor(() => expect(f.front.window).toBe('22')); // YouTube activated, the panel not yet gone
    expect(f.panelWin.visible).toBe(true);
    await f.showPipMenu(); // Red
    paint.resolve(undefined); // the earlier Back's paint: superseded, it hides nothing
    await back;
    expect(f.panelWin.visible).toBe(true);
    expect(f.panelWin.focused).toBe(true);
    expect(f.panelStates().at(-1)).toMatchObject({ view: 'pip' });
    expect(f.order.filter((o) => o === 'panel hidden')).toEqual([]);
  });

  it('a first frame that fails (or never comes), its request cancelled meanwhile: hidden, the camera not held, no focus', async () => {
    const f = fixture({ pip: PIP_PAIR });
    (f.ports.panelPainted as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => { f.cancel(); throw new Error('Window did not paint in time'); });
    await f.showPipMenu();
    expect(f.panelWin.visible).toBe(false);
    expect(f.panelWin.focus).not.toHaveBeenCalled();
    expect(f.cameraInputs.suppressPinned).toHaveBeenLastCalledWith(false);
    expect(f.front.window).toBe('22');
  });

  it('a first frame that fails, nothing cancelled: the same path as painted, up and focused', async () => {
    const f = fixture();
    (f.ports.panelPainted as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => { throw new Error('Window did not paint in time'); });
    await f.showPipMenu();
    expect(f.panelWin.visible).toBe(true);
    expect(f.panelWin.focused).toBe(true);
  });

  it('Back while the pop-up takes the focus: no camera raise or app refresh afterwards', async () => {
    const f = fixture({ pip: PIP_PAIR });
    const focusing = deferred<undefined>();
    const activate = f.wm.activate.getMockImplementation()!;
    f.wm.activate.mockImplementation(async (id: string) => { await activate(id); if (id === '99') await focusing.promise; });
    const red = f.showPipMenu();
    await vi.waitFor(() => expect(f.wm.activate).toHaveBeenCalledWith('99'));
    f.later();
    await f.dismissPanel();
    expect(f.panelWin.visible).toBe(false);
    const after = f.order.length;
    focusing.resolve(undefined);
    await red;
    expect(f.order.slice(after)).toEqual([]);
    expect(f.pip.home).not.toHaveBeenCalled();
    expect(f.ports.pushApps).not.toHaveBeenCalled();
  });

  it('Back while a failed start gives the pop-up the focus back: no toast over YouTube', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    f.wm.findByClass.mockImplementationOnce(async () => []); // YouTube's window has gone
    const focusing = deferred<undefined>();
    const activate = f.wm.activate.getMockImplementation()!;
    let opened = 0;
    f.wm.activate.mockImplementation(async (id: string) => { await activate(id); if (id === '99' && ++opened === 3) await focusing.promise; });
    const start = f.startPip('youtube', 'cotcam');
    await vi.waitFor(() => expect(opened).toBe(3)); // after each app, then the error's
    await f.dismissPanel();
    focusing.resolve(undefined);
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    expect(f.ports.toast).not.toHaveBeenCalled();
    expect(f.front.window).toBe('22');
  });

  it('Back while the pair is being arranged: the arranging activates Netflix, then YouTube gets the focus back', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    const arranging = deferred<undefined>();
    f.pip.start.mockImplementationOnce(async () => {
      f.order.push('pip starting');
      await arranging.promise;
      await f.wm.activate('33'); // PipManager.start activates the new main app
    });
    const start = f.startPip('netflix', 'cotcam');
    await vi.waitFor(() => expect(f.pip.start).toHaveBeenCalled());
    await f.dismissPanel(); // Back: YouTube again
    expect(f.front.window).toBe('22');
    expect(f.panelWin.visible).toBe(false);
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    const stops = f.pip.stop.mock.calls.length;
    arranging.resolve(undefined);
    await vi.waitFor(() => expect(f.order).toContain('activate 33'));
    await vi.waitFor(() => expect(f.front.window).toBe('22'));
    expect(f.order.slice(-2)).toEqual(['activate 33', 'activate 22']);
    expect(f.pip.stop).toHaveBeenCalledTimes(stops + 1); // the pair it made is undone
    expect(f.panelWin.visible).toBe(false);
    expect(f.ports.toast).not.toHaveBeenCalled();
    // Netflix was opened (and became the current app) for the pair; Back made YouTube current again.
    expect(f.apps.lastAppId).toBe('youtube');
    expect(f.apps.foreground).toBe('youtube');
  });

  it('…and if Red has opened the chooser again by then, the chooser gets it back', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    const arranging = deferred<undefined>();
    f.pip.start.mockImplementationOnce(async () => { await arranging.promise; await f.wm.activate('33'); });
    const start = f.startPip('netflix', 'cotcam');
    await vi.waitFor(() => expect(f.pip.start).toHaveBeenCalled());
    await f.dismissPanel();
    await start;
    await f.showPipMenu(); // Red again: the chooser over YouTube, focused
    arranging.resolve(undefined);
    await vi.waitFor(() => expect(f.order).toContain('activate 33'));
    await vi.waitFor(() => expect(f.front.window).toBe('99'));
    expect(f.pip.stop).toHaveBeenCalled(); // its pair is still undone
    expect(f.panelWin.visible).toBe(true);
    expect(f.panelWin.focused).toBe(true);
  });

  it('Red again while an app chosen in the chooser is still opening: the fresh chooser keeps the focus when that app comes up', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    const launching = deferred<undefined>();
    // Netflix launches cold: its window appears late, and the window manager gives it the focus
    // (AppManager itself no longer activates or records it once navigation has moved on).
    f.hold('netflix', launching.promise.then(() => f.wm.activate('33')));
    const start = f.startPip('youtube', 'netflix');
    await vi.waitFor(() => expect(f.apps.open).toHaveBeenCalledTimes(2)); // Netflix is opening
    await f.showPipMenu(); // Red: a fresh chooser, focused
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    expect(f.front.window).toBe('99');
    f.later(); // well after it was shown: a blur alone would hide it
    launching.resolve(undefined); // Netflix comes up and takes the focus
    await vi.waitFor(() => expect(f.order).toContain('activate 33'));
    await vi.waitFor(() => expect(f.front.window).toBe('99'));
    expect(f.panelWin.visible).toBe(true);
    expect(f.panelWin.focused).toBe(true);
    expect(f.order.filter((o) => o === 'panel hidden')).toEqual([]);
    expect(f.apps.lastAppId).toBe('youtube'); // Netflix never became the current app
  });

  it('Home while the pair is being arranged: the arranging activates YouTube, then Home gets the focus back', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    const arranging = deferred<undefined>();
    f.pip.start.mockImplementationOnce(async () => { await arranging.promise; await f.wm.activate('22'); });
    const start = f.startPip('youtube', 'cotcam');
    await vi.waitFor(() => expect(f.pip.start).toHaveBeenCalled());
    f.cancel(); // goHome: what was asked for screen-in-screen is over
    await f.showHomeNow('Home pressed');
    expect(f.front.window).toBe('1');
    expect(f.panelWin.visible).toBe(false);
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    const stops = f.pip.stop.mock.calls.length;
    arranging.resolve(undefined);
    await vi.waitFor(() => expect(f.order).toContain('activate 22'));
    await vi.waitFor(() => expect(f.front.window).toBe('1'));
    expect(f.pip.stop).toHaveBeenCalledTimes(stops + 1);
  });

  it('Home, then Music opened, while a cold Netflix inset was still launching: Netflix comes up, Music gets the focus back', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    const launching = deferred<undefined>();
    // Netflix launches cold: its window appears late, and the window manager gives it the focus
    // (AppManager itself no longer activates or records it once navigation has moved on).
    f.hold('netflix', launching.promise.then(() => f.wm.activate('33')));
    const start = f.startPip('youtube', 'netflix');
    await vi.waitFor(() => expect(f.apps.open).toHaveBeenCalledTimes(2)); // Netflix is launching
    f.cancel(); // Home
    await f.showHomeNow('Home pressed');
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    expect((await f.openAppNow('music', {}, 'home tile')).ok).toBe(true); // Music, from its tile
    expect(f.front.window).toBe('44');
    launching.resolve(undefined); // Netflix's window appears and takes the focus
    await vi.waitFor(() => expect(f.order).toContain('activate 33'));
    await vi.waitFor(() => expect(f.front.window).toBe('44'));
    expect(f.order.slice(-2)).toEqual(['activate 33', 'activate 44']);
    expect(f.apps.lastAppId).toBe('music');
  });

  it('a late inset does not displace an app chosen while the pop-up was open', async () => {
    const f = fixture();
    await f.showPipMenu();
    const launching = deferred<undefined>();
    f.hold('netflix', launching.promise.then(() => f.wm.activate('33')));
    const start = f.startPip('youtube', 'netflix');
    await vi.waitFor(() => expect(f.apps.open).toHaveBeenCalledTimes(2));
    await f.showPipMenu();
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    await f.openAppNow('music', {}, 'local control');
    await f.hidePanel(false, 'music');
    launching.resolve(undefined);
    await vi.waitFor(() => expect(f.order.slice(-2)).toEqual(['activate 33', 'activate 44']));
    expect(f.front.window).toBe('44');
  });

  it('a tile that fails to open while a cancelled pairing finishes: Home keeps the focus target, and gets it back', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    const arranging = deferred<undefined>();
    f.pip.start.mockImplementationOnce(async () => { await arranging.promise; await f.wm.activate('22'); });
    const start = f.startPip('youtube', 'cotcam');
    await vi.waitFor(() => expect(f.pip.start).toHaveBeenCalled());
    f.cancel();
    await f.showHomeNow('Home pressed');
    await start;
    f.apps.open.mockImplementationOnce(async () => ({ ok: false, message: 'Music couldn’t open' }));
    expect((await f.openAppNow('music', {}, 'home tile')).ok).toBe(false);
    arranging.resolve(undefined); // pairing ends: YouTube activated
    await vi.waitFor(() => expect(f.order).toContain('activate 22'));
    await vi.waitFor(() => expect(f.front.window).toBe('1'));
  });

  it('a bottom-edge look begun before Red gives way to Red: no slider over the chooser', async () => {
    const f = fixture();
    const looking = deferred<string | null>();
    f.wm.activeWindow.mockImplementationOnce(() => looking.promise);
    const edge = f.openPanelFromEdge();
    const redLooking = deferred<typeof f.youtube | null>();
    await vi.waitFor(() => expect(f.wm.activeWindow).toHaveBeenCalledOnce());
    const read = f.apps.appForWindow.getMockImplementation()!;
    f.apps.appForWindow.mockImplementationOnce(read).mockImplementationOnce(() => redLooking.promise);
    const red = f.showPipMenu(); // Red, reading the app under it
    await vi.waitFor(() => expect(f.wm.activeWindow).toHaveBeenCalledTimes(2));
    looking.resolve('22'); // the edge's look ends first, while Red is still reading
    await edge;
    redLooking.resolve(f.youtube);
    await red;
    expect(f.panelStates().map((st) => st.view)).toEqual(['pip']);
    expect(f.panelWin.focused).toBe(true);
  });

  it('Choose different apps (Netflix + Cot Cam), then Back (or Menu) while Cot Cam opens: YouTube is current again, Cot Cam never comes forward', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    const launching = deferred<undefined>();
    f.hold('cotcam', launching.promise);
    const start = f.startPip('netflix', 'cotcam');
    await vi.waitFor(() => expect(f.apps.open).toHaveBeenCalledTimes(2)); // Netflix up (and current), Cot Cam opening
    expect(f.apps.lastAppId).toBe('netflix');
    await f.dismissPanel(); // Back; Menu over the pop-up closes it the same way
    expect(f.front.window).toBe('22');
    expect(f.apps.lastAppId).toBe('youtube'); // what Home would pause
    expect(f.apps.foreground).toBe('youtube');
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    launching.resolve(undefined);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(f.order).not.toContain('activate 31');
    expect(f.apps.lastAppId).toBe('youtube');
    expect(f.front.window).toBe('22');
  });

  it('an opening given up on before it was shown leaves the hidden panel no app or return window', async () => {
    const f = fixture();
    const transient = deferred<undefined>();
    (f.ports.panelTransientFor as ReturnType<typeof vi.fn>).mockImplementationOnce(() => transient.promise);
    const opening = f.showPipMenu();
    await vi.waitFor(() => expect(f.ports.panelTransientFor).toHaveBeenCalledWith('22'));
    f.cancel();
    transient.resolve(undefined);
    await opening;
    expect(f.panelWin.visible).toBe(false);
    expect(f.returnTo()).toBeNull();
    expect(f.ports.panelTransientFor).toHaveBeenLastCalledWith(null);
  });

  it('Input over a bare desktop: Home, and the hint to open an app first', async () => {
    const f = fixture({ under: '5' });
    await f.openKeyboard();
    expect(f.ports.goHome).toHaveBeenCalledWith('no app under the panel');
    expect(f.ports.toast).toHaveBeenCalledWith('Open an app and select a text field first');
    expect(f.panelWin.webContents.send).not.toHaveBeenCalledWith('keyboard', true);
  });
});

describe('a dismissal names the showing it is for', () => {
  const showingNow = (f: ReturnType<typeof fixture>) => f.panelStates().at(-1)!.showing!;

  it('the pop-up’s own showing: dismissed, back to YouTube', async () => {
    const f = fixture({ pip: PIP_PAIR });
    await f.showPipMenu();
    f.later();
    await f.dismissPanelFrom({ sender: 'panel' }, showingNow(f));
    expect(f.panelWin.visible).toBe(false);
    expect(f.front.window).toBe('22');
  });

  it('an earlier showing’s: ignored', async () => {
    const f = fixture({ pip: PIP_PAIR });
    await f.openPanel();
    const slider = showingNow(f);
    await f.showPipMenu();
    expect(showingNow(f)).toBeGreaterThan(slider);
    await f.dismissPanelFrom({ sender: 'panel' }, slider);
    expect(f.panelWin.visible).toBe(true);
    expect(f.panelWin.focused).toBe(true);
  });

  it('Close second screen ending while Red still reads the app under the pop-up: the chooser appears, not dismissed', async () => {
    const f = fixture({ pip: PIP_PAIR });
    await f.showPipMenu(); // the pair's controls
    f.later();
    const old = showingNow(f);
    const lookup = deferred<typeof f.youtube | null>();
    f.apps.appForWindow.mockImplementationOnce(() => lookup.promise);
    const red = f.showPipMenu(); // Red, while Close second screen is still under way
    await vi.waitFor(() => expect(f.apps.appForWindow).toHaveBeenCalledWith('22'));
    const dismissed = f.dismissPanelFrom({ sender: 'panel' }, old); // the old control's ending
    lookup.resolve(f.youtube);
    await red;
    await dismissed;
    expect(f.panelWin.visible).toBe(true);
    expect(f.panelWin.focused).toBe(true);
    expect(f.panelStates().at(-1)).toMatchObject({ view: 'pip' });
    expect(showingNow(f)).toBeGreaterThan(old);
  });

  it('Back while “Opening both apps…” (Netflix’s window withheld): YouTube has the remote at once, the start is cancelled', async () => {
    const f = fixture();
    await f.showPipMenu(); // the chooser over YouTube
    f.later();
    const launching = deferred<undefined>();
    // Netflix launches cold: its window appears late, and the window manager gives it the focus
    // (AppManager itself no longer activates or records it once navigation has moved on).
    f.hold('netflix', launching.promise.then(() => f.wm.activate('33')));
    const start = f.startPip('youtube', 'netflix');
    await vi.waitFor(() => expect(f.apps.open).toHaveBeenCalledTimes(2));
    // The pop-up's Back: Stop, then its dismissal for its own showing.
    f.cancel();
    await f.dismissPanelFrom({ sender: 'panel' }, f.panelStates().at(-1)!.showing);
    expect(f.panelWin.visible).toBe(false);
    expect(f.front.window).toBe('22');
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    expect(f.pip.start).not.toHaveBeenCalled();
    launching.resolve(undefined); // Netflix comes up at last, and is given back to YouTube
    await vi.waitFor(() => expect(f.order).toContain('activate 33'));
    await vi.waitFor(() => expect(f.front.window).toBe('22'));
    expect(f.apps.lastAppId).toBe('youtube');
  });

  it('Back cancels a cold start, its late window is given back, Home is pressed while YouTube is being activated again: YouTube is not made the app in front', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    const launching = deferred<undefined>();
    f.hold('music', launching.promise.then(() => f.wm.activate('44')));
    const start = f.startPip('youtube', 'music');
    await vi.waitFor(() => expect(f.apps.open).toHaveBeenCalledTimes(2));
    f.cancel();
    await f.dismissPanelFrom({ sender: 'panel' }, f.panelStates().at(-1)!.showing); // Back
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    // The clean-up's activation of YouTube is slow to be acknowledged.
    const ack = deferred<undefined>();
    const activate = f.wm.activate.getMockImplementation()!;
    let slowed = false;
    f.wm.activate.mockImplementation(async (id: string) => {
      if (id === '22' && !slowed) { slowed = true; await ack.promise; }
      return activate(id);
    });
    launching.resolve(undefined); // Music's window appears and takes the focus
    await vi.waitFor(() => expect(slowed).toBe(true));
    await f.showHomeNow('Home pressed'); // meanwhile
    expect(f.apps.foreground).toBeNull();
    ack.resolve(undefined);
    await new Promise((resolve) => setTimeout(resolve, 10));
    // Home's pause would skip an app "in front again": it must not be.
    expect(f.apps.foreground).toBeNull();
  });

  it('pair controls over YouTube, Choose different apps (Netflix + Music), Red while Music opens: the chooser’s YouTube is the last app again, not in front', async () => {
    const f = fixture({ pip: PIP_PAIR });
    await f.showPipMenu();
    f.later();
    const launching = deferred<undefined>();
    f.hold('music', launching.promise);
    const start = f.startPip('netflix', 'music');
    await vi.waitFor(() => expect(f.apps.open).toHaveBeenCalledTimes(2)); // Netflix up and current
    expect(f.apps.lastAppId).toBe('netflix');
    await f.showPipMenu(); // Red: the chooser again, over YouTube
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    expect(f.panelStates().at(-1)!.currentAppId).toBe('youtube');
    expect(f.apps.lastAppId).toBe('youtube'); // what Home pauses
    expect(f.apps.foreground).not.toBe('youtube'); // under the chooser, not in front
    launching.resolve(undefined);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(f.apps.lastAppId).toBe('youtube');
  });

  it('a start superseded after the user opened another app (voice, local control): that open is not cancelled, by Back’s Stop or by the dismissal', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    const launching = deferred<undefined>();
    f.hold('netflix', launching.promise);
    const start = f.startPip('youtube', 'netflix');
    await vi.waitFor(() => expect(f.apps.open).toHaveBeenCalledTimes(2));
    // Local control opens Music (slow too) while Netflix is still opening; then Back.
    const asked = deferred<undefined>();
    f.hold('music', asked.promise);
    const voice = f.apps.open('music');
    const navigations = f.apps.navigate.mock.calls.length;
    // The pop-up's Back, as the remote sends it: Stop (pip:control), then its dismissal.
    await f.stopPipFromControl();
    await f.dismissPanelFrom({ sender: 'panel' }, f.panelStates().at(-1)!.showing);
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    expect(f.apps.navigate.mock.calls.length).toBe(navigations); // the superseded start left navigation alone
    asked.resolve(undefined);
    expect(await voice).toEqual({ ok: true });
    expect(f.apps.lastAppId).toBe('music');
    launching.resolve(undefined);
  });

  it('Stop with no app opened since the start: the start’s own open is cancelled, as before', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    const launching = deferred<undefined>();
    f.hold('netflix', launching.promise);
    const start = f.startPip('youtube', 'netflix');
    await vi.waitFor(() => expect(f.apps.open).toHaveBeenCalledTimes(2));
    await f.stopPipFromControl();
    await f.dismissPanelFrom({ sender: 'panel' }, f.panelStates().at(-1)!.showing);
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    launching.resolve(undefined);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(f.order).not.toContain('activate 33');
    expect(f.apps.lastAppId).toBe('youtube');
  });

  it('Red while a start chosen in the pair’s controls arranges its windows: the start is cancelled, its main app never brought forward', async () => {
    const f = fixture({ pip: PIP_PAIR });
    await f.showPipMenu(); // the pair's controls over YouTube
    f.later();
    const arranging = deferred<undefined>();
    f.pip.start.mockImplementationOnce(async () => {
      await arranging.promise;
      await f.wm.activate('44'); // PipManager.start brings the new main app forward
    });
    const start = f.startPip('music', 'netflix'); // Choose different apps: Music main, Netflix inset
    await vi.waitFor(() => expect(f.pip.start).toHaveBeenCalled());
    const stops = f.pip.stop.mock.calls.length;
    expect(f.apps.foreground).toBe('music'); // preparing the inset preserves the base
    await f.onAction('cameraToggle'); // Red
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    expect(f.apps.lastAppId).toBe('youtube');
    expect(f.apps.foreground).toBeNull(); // Now Playing: not the cancelled inset
    arranging.resolve(undefined); // the arranging finishes after all
    await vi.waitFor(() => expect(f.pip.stop.mock.calls.length).toBeGreaterThan(stops + 1)); // that pair is stopped too
    await vi.waitFor(() => expect(f.front.window).not.toBe('44'));
    expect(f.apps.lastAppId).toBe('youtube');
  });

  it('Back while an app opened by local control comes forward during Back’s own activation: that app keeps the screen', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    const launching = deferred<undefined>();
    f.hold('netflix', launching.promise);
    const start = f.startPip('youtube', 'netflix');
    await vi.waitFor(() => expect(f.apps.open).toHaveBeenCalledTimes(2));
    const asked = deferred<undefined>();
    f.hold('music', asked.promise);
    const local = f.apps.open('music');
    const activate = f.wm.activate.getMockImplementation()!;
    let raced = false;
    f.wm.activate.mockImplementation(async (id: string) => {
      if (id === '22' && !raced) {
        raced = true;
        asked.resolve(undefined); // Music comes up (activated and recorded) just as Back activates YouTube
        await local;
      }
      return activate(id);
    });
    await f.stopPipFromControl();
    await f.dismissPanelFrom({ sender: 'panel' }, f.panelStates().at(-1)!.showing);
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    expect(f.apps.lastAppId).toBe('music');
    expect(f.front.window).toBe('44'); // not YouTube over it
    launching.resolve(undefined);
  });

  it('a cancelled cold start, Back, then a press for YouTube itself (subtitles), then the late window: YouTube is in front', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    const launching = deferred<undefined>();
    f.hold('netflix', launching.promise.then(() => f.wm.activate('33')));
    const start = f.startPip('youtube', 'netflix');
    await vi.waitFor(() => expect(f.apps.open).toHaveBeenCalledTimes(2));
    await f.stopPipFromControl();
    await f.dismissPanelFrom({ sender: 'panel' }, f.panelStates().at(-1)!.showing); // Back
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    expect(f.front.window).toBe('22');
    await f.onAction('spareE'); // subtitles: for YouTube, in front
    expect(f.ports.toast).toHaveBeenCalledWith('Subtitles are not available in this app');
    launching.resolve(undefined); // Netflix's window appears and takes the focus
    await vi.waitFor(() => expect(f.order).toContain('activate 33'));
    await vi.waitFor(() => expect(f.front.window).toBe('22'));
    expect(f.apps.lastAppId).toBe('youtube');
  });

  it.each(['home', 'power'])('%s pressed while Back is giving the screen to an app that came forward keeps Home in front', async (action) => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    const launching = deferred<undefined>();
    f.hold('netflix', launching.promise);
    const start = f.startPip('youtube', 'netflix');
    await vi.waitFor(() => expect(f.apps.open).toHaveBeenCalledTimes(2));
    const asked = deferred<undefined>();
    f.hold('music', asked.promise);
    const local = f.apps.open('music');
    const activate = f.wm.activate.getMockImplementation()!;
    let raced = false;
    f.wm.activate.mockImplementation(async (id: string) => {
      if (id === '22' && !raced) { raced = true; asked.resolve(undefined); await local; }
      return activate(id);
    });
    // Back's lookup of Music's window is slow; Home is pressed meanwhile.
    const lookup = deferred<string[]>();
    f.wm.findByClass.mockImplementationOnce(() => lookup.promise);
    await f.stopPipFromControl();
    const back = f.dismissPanelFrom({ sender: 'panel' }, f.panelStates().at(-1)!.showing);
    await vi.waitFor(() => expect(f.wm.findByClass).toHaveBeenCalledWith('sofa-music'));
    await f.onAction(action);
    await f.showHomeNow(action === 'home' ? 'Home button' : 'Power button');
    expect(f.front.window).toBe('1');
    lookup.resolve(['44']);
    await back;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(f.front.window).toBe('1'); // Back did not raise Music over Home
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    launching.resolve(undefined);
  });

  it('only a switch (no other app current) during Back: the app under the panel is still brought forward, but not marked over it', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    f.pip.start.mockRejectedValueOnce(new Error('App refused to leave fullscreen'));
    await f.startPip('youtube', 'netflix'); // failed: YouTube is still the last app
    expect(f.panelWin.visible).toBe(true); // the chooser, with the error
    const back = f.dismissPanelFrom({ sender: 'panel' }, f.panelStates().at(-1)!.showing);
    f.apps.markCurrent('youtube', false); // a switch, the same last app
    const marks = f.apps.markCurrent.mock.calls.length;
    await back;
    expect(f.front.window).toBe('22'); // YouTube brought forward
    expect(f.apps.markCurrent.mock.calls.length).toBe(marks); // not marked over the switch
  });

  it('Stop on the pair’s controls: YouTube is the app Home pauses at once, before the pop-up has gone (Home during the restore)', async () => {
    const f = fixture({ pip: PIP_PAIR });
    f.apps.markCurrent('netflix', false);
    f.pip.stop.mockImplementation(async () => { f.pip.state = { active: false } as PipState; });
    await f.showPipMenu();
    f.later();
    await f.stopPipFromControl(); // Stop: the dismissal has not come yet
    expect(f.apps.lastAppId).toBe('youtube');
    expect(f.apps.foreground).not.toBe('youtube'); // under the pop-up: not in front yet
  });

  it('Red over the pair’s controls stops the pair: YouTube is the app Home pauses', async () => {
    const f = fixture({ pip: PIP_PAIR });
    f.apps.markCurrent('netflix', false);
    f.pip.stop.mockImplementation(async () => { f.pip.state = { active: false } as PipState; });
    await f.showPipMenu();
    f.later();
    await f.onAction('cameraToggle'); // Red
    expect(f.pip.stop).toHaveBeenCalled();
    expect(f.ports.toast).toHaveBeenCalledWith('Screen-in-screen stopped');
    expect(f.apps.lastAppId).toBe('youtube');
    await f.dismissPanelFrom({ sender: 'panel' }, f.panelStates().at(-1)!.showing); // then Back
    expect(f.apps.lastAppId).toBe('youtube');
    expect(f.apps.foreground).toBe('youtube');
  });

  it('Back over a start while an app opened by local control comes up during the dismissal: that app stays current, not YouTube', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    const launching = deferred<undefined>();
    f.hold('netflix', launching.promise);
    const start = f.startPip('youtube', 'netflix');
    await vi.waitFor(() => expect(f.apps.open).toHaveBeenCalledTimes(2));
    const asked = deferred<undefined>();
    f.hold('music', asked.promise);
    const local = f.apps.open('music'); // local control (moving it to Home's display takes a while)
    const paint = deferred<undefined>();
    (f.ports.panelPainted as ReturnType<typeof vi.fn>).mockImplementationOnce(() => paint.promise);
    await f.stopPipFromControl();
    const back = f.dismissPanelFrom({ sender: 'panel' }, f.panelStates().at(-1)!.showing);
    await vi.waitFor(() => expect(f.ports.panelPainted).toHaveBeenCalled());
    asked.resolve(undefined); // Music comes up while the dismissal waits for its paint
    expect(await local).toEqual({ ok: true });
    expect(f.apps.lastAppId).toBe('music');
    paint.resolve(undefined);
    await back;
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(f.apps.lastAppId).toBe('music');
    expect(f.apps.foreground).toBe('music');
    launching.resolve(undefined);
  });

  it('YouTube + Netflix inset, Menu → Screen-in-screen → Stop: YouTube, back in front, is the app Home pauses', async () => {
    const f = fixture({ pip: PIP_PAIR });
    f.apps.markCurrent('netflix', false); // the pair's start opened Netflix last
    f.pip.stop.mockImplementation(async () => { f.pip.state = { active: false } as PipState; });
    await f.openPanel('menu');
    f.later();
    await f.showPipMenu(); // Screen-in-screen: the pair's controls
    f.later();
    await f.stopPipFromControl(); // Stop
    await f.dismissPanelFrom({ sender: 'panel' }, f.panelStates().at(-1)!.showing);
    expect(f.front.window).toBe('22');
    expect(f.apps.lastAppId).toBe('youtube');
    expect(f.apps.foreground).toBe('youtube');
  });

  it('a plain Menu → Back changes nothing about the current app: the music Pause paused is what Play resumes', async () => {
    const f = fixture();
    const tidal = { id: 'tidal', name: 'TIDAL', type: 'web', pauseWhenLeft: false };
    const status: Record<string, PlaybackStatus> = { '22': 'Paused', '55': 'Playing' };
    const buttons = new MusicButtons({
      players: { playerForWindow: async (w: string) => w, playbackStatus: async (p: string) => status[p] ?? null } as never,
      appForWindow: async () => null,
      keptWindows: async () => [],
      switches: () => f.apps.switches,
    });
    const last = { app: f.youtube, windowId: '22' };
    const kept = [{ app: tidal, windowId: '55' }];
    expect((await buttons.target(last, kept))?.app.id).toBe('tidal'); // Pause goes to TIDAL
    status['55'] = 'Paused';
    const switches = f.apps.switches;
    await f.openPanel('menu'); // Menu over YouTube
    f.later();
    await f.dismissPanel(); // Back
    expect(f.apps.switches).toBe(switches);
    expect(f.apps.markCurrent).not.toHaveBeenCalled();
    expect((await buttons.target(last, kept))?.app.id).toBe('tidal'); // Play resumes TIDAL
  });

  it('…and if Red gives way without showing anything, the dismissal applies once it has', async () => {
    const f = fixture({ pip: PIP_PAIR });
    await f.showPipMenu();
    f.later();
    const lookup = deferred<typeof f.youtube | null>();
    f.apps.appForWindow.mockImplementationOnce(() => lookup.promise);
    const red = f.showPipMenu();
    await vi.waitFor(() => expect(f.apps.appForWindow).toHaveBeenCalledWith('22'));
    const dismissed = f.dismissPanelFrom({ sender: 'panel' }, showingNow(f));
    f.cancel(); // Stop: Red's request is over
    lookup.resolve(f.youtube);
    await red;
    await dismissed;
    expect(f.panelWin.visible).toBe(false);
    expect(f.front.window).toBe('22');
  });
});

describe('where the page is told the inset is', () => {
  it('is main’s own measure, in the panel’s pixels: on a 2× screen it rounds as the camera does', () => {
    const physical = { x: 0, y: 0, width: 1280, height: 720 };
    const pair: PipState = { ...PIP_PAIR, corner: 0, size: 2 };
    const pip = { state: pair, insetArea: insetBounds(physical, 0, 2) };
    const screen = {
      screenToDipPoint: (p: { x: number; y: number }) => ({ x: Math.round(p.x / 2), y: Math.round(p.y / 2) }),
      getDisplayNearestPoint: () => ({ scaleFactor: 2 }),
    };
    const pipForPanel = new Function('pip', 'screen', 'cameraDipBounds', 'homeScreen', 'DEMO', `${js}; return pipForPanel;`)(
      pip, screen, cameraDipBounds, () => ({ x: 0, y: 0, width: 640, height: 360 }), false) as (s?: PipState) => PipState;
    // The hole moves up in panel coordinates by the amount the panel moved down.
    const camera = cameraDipBounds(screen as never, pip.insetArea);
    expect(camera).toEqual({ x: 311, y: 171, width: 320, height: 180 });
    expect(pipForPanel()).toEqual({ ...pair, insetRect: { ...camera, y: camera.y - 2 } });
    // Browsed full screen, or no pair: nothing to keep clear of.
    pip.insetArea = null as never;
    expect(pipForPanel({ ...pair, expanded: true })).toEqual({ ...pair, expanded: true });
    expect(pipForPanel({ active: false })).toEqual({ active: false });
  });
});

describe('a start chosen in the pop-up', () => {
  it.each(['cotcam', 'netflix'])('keeps YouTube focused through selection of %s', async inset => {
    const f = fixture();
    f.youtube.url = 'https://www.youtube.com/tv';
    f.panelKeys.start.mockImplementation(() => (f.panelKeys.active = true));
    await f.openPanel();
    await f.showPipMenu();
    f.pip.start.mockImplementationOnce(async () => {
      expect(f.apps.lastAppId).toBe('youtube');
      expect(f.front.window).toBe('22');
    });
    expect(await f.startPip('youtube', inset)).toEqual({ ok: true });
    expect(f.wm.activate.mock.calls.some(([id]) => id !== '22')).toBe(false);
    expect(f.ports.showHome).not.toHaveBeenCalled();
    expect(f.panelWin.visible).toBe(false);
  });

  it('keeps the pop-up focused while the base opens and the inset is prepared', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later(); // well past the panel's "just shown" grace
    const before = f.order.length;
    expect(await f.startPip('youtube', 'cotcam')).toEqual({ ok: true });
    expect(f.ports.showHome).not.toHaveBeenCalled(); // the pop-up is the cover
    expect(f.order.slice(before)).toEqual([
      'open youtube', 'activate 22', 'activate 99', // YouTube took the focus; the pop-up took it back
      'open cotcam', 'activate 99',
      'pip started', 'panel hidden', 'Home hidden', // Home was never shown: hiding it is a no-op
    ]);
    // Without the start's ownership, the first blur would have hidden it: blur now does.
    f.panelWin.visible = true; f.panelWin.focused = true;
    await f.wm.activate('22');
    expect(f.panelWin.visible).toBe(false);
  });

  it('Back while the second app is opening cancels it, and the pop-up is still there to say so', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    const opening = deferred<{ ok: boolean }>();
    f.apps.open.mockImplementationOnce(async (id) => { f.order.push(`open ${id}`); await f.wm.activate('22'); return { ok: true }; })
      .mockImplementationOnce(async (id) => { f.order.push(`open ${id}`); await f.wm.activate('31'); return opening.promise; });
    const start = f.startPip('youtube', 'cotcam');
    await vi.waitFor(() => expect(f.apps.open).toHaveBeenCalledTimes(2));
    // The first app's activation blurred the panel: it is still up (and the remote's Back, a
    // global key, reaches it).
    expect(f.panelWin.visible).toBe(true);
    f.cancel(); // Back: pip:control stop
    opening.resolve({ ok: true });
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    expect(f.ports.showHome).not.toHaveBeenCalled();
    expect(f.pip.start).not.toHaveBeenCalled();
    expect(f.panelWin.visible).toBe(true);
  });

  it('an app that fails to open leaves the pop-up up, focused, with the error', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    f.apps.open.mockImplementationOnce(async () => { await f.wm.activate('22'); return { ok: true }; })
      .mockImplementationOnce(async () => ({ ok: false, message: 'Cot Cam couldn’t open' }));
    expect(await f.startPip('youtube', 'cotcam')).toEqual({ ok: false, message: 'Cot Cam couldn’t open' });
    expect(f.panelWin.visible).toBe(true);
    expect(f.panelWin.focused).toBe(true);
    expect(f.ports.showHome).not.toHaveBeenCalled();
  });

  it('a pair that fails to arrange (Netflix over YouTube), then Back: YouTube is in front and is the app Home pauses', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    f.pip.start.mockRejectedValueOnce(new Error('App refused to leave fullscreen'));
    expect(await f.startPip('youtube', 'netflix')).toEqual({ ok: false, message: 'App refused to leave fullscreen' });
    expect(f.apps.lastAppId).toBe('youtube'); // Home still pauses the player, even before Back
    await f.dismissPanelFrom({ sender: 'panel' }, f.panelStates().at(-1)!.showing); // Back
    expect(f.front.window).toBe('22');
    expect(f.apps.lastAppId).toBe('youtube');
    expect(f.apps.foreground).toBe('youtube'); // what Now Playing reports
  });

  it('a failure while windows move leaves the pop-up up and focused, not Home', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    f.pip.start.mockRejectedValueOnce(new Error('App refused to leave fullscreen'));
    expect(await f.startPip('youtube', 'cotcam')).toEqual({ ok: false, message: 'App refused to leave fullscreen' });
    expect(f.panelWin.visible).toBe(true);
    expect(f.panelWin.focused).toBe(true);
    expect(f.ports.showHome).not.toHaveBeenCalled();
    expect(f.ports.toast).toHaveBeenCalledWith('App refused to leave fullscreen');
  });

  it('Back during the window lookup, then a window gone: the cancelled start leaves YouTube alone', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    const lookup = deferred<string[]>();
    f.wm.findByClass.mockImplementationOnce(() => lookup.promise);
    const start = f.startPip('youtube', 'cotcam');
    await vi.waitFor(() => expect(f.wm.findByClass).toHaveBeenCalled());
    const stops = f.pip.stop.mock.calls.length;
    await f.dismissPanel(); // Back: the pop-up goes and YouTube has the focus again
    expect(f.panelWin.visible).toBe(false);
    expect(f.front.window).toBe('22');
    const after = f.order.length;
    lookup.resolve([]); // YouTube's window is not found: the start would fail
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    expect(f.ports.showHome).not.toHaveBeenCalled(); // not Home over YouTube
    expect(f.pip.stop).toHaveBeenCalledTimes(stops);
    expect(f.order.slice(after)).toEqual([]); // no focus change, nothing shown
    expect(f.ports.toast).not.toHaveBeenCalled();
    expect(f.front.window).toBe('22');
  });

  it('the same with Back’s stop first (the chooser’s Back while opening): still nothing', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    const lookup = deferred<string[]>();
    f.wm.findByClass.mockImplementationOnce(() => lookup.promise);
    const start = f.startPip('youtube', 'cotcam');
    await vi.waitFor(() => expect(f.wm.findByClass).toHaveBeenCalled());
    f.cancel(); // pip:control stop
    await f.dismissPanel();
    const stops = f.pip.stop.mock.calls.length;
    lookup.resolve([]);
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    expect(f.ports.showHome).not.toHaveBeenCalled();
    expect(f.pip.stop).toHaveBeenCalledTimes(stops);
    expect(f.front.window).toBe('22');
  });

  it('Back while an app is opening ends the start too, though nothing pressed Stop', async () => {
    const f = fixture();
    await f.showPipMenu();
    f.later();
    const opening = deferred<{ ok: boolean }>();
    f.apps.open.mockImplementationOnce(async (id) => { f.order.push(`open ${id}`); await f.wm.activate('22'); return opening.promise; });
    const start = f.startPip('youtube', 'cotcam');
    await vi.waitFor(() => expect(f.apps.open).toHaveBeenCalledOnce());
    await f.dismissPanel();
    const after = f.order.length;
    opening.resolve({ ok: true });
    expect(await start).toEqual({ ok: false, message: 'Cancelled' });
    expect(f.order.slice(after)).toEqual([]); // the pop-up does not take the focus back, Cot Cam is not opened
    expect(f.pip.start).not.toHaveBeenCalled();
    expect(f.ports.showHome).not.toHaveBeenCalled();
  });

  it('not from the pop-up (local control), Home still covers the start', async () => {
    const f = fixture();
    expect(await f.startPip('youtube', 'cotcam')).toEqual({ ok: true });
    expect(f.ports.showHome).toHaveBeenCalledWith('screen-in-screen starting');
    expect(f.wm.activate).not.toHaveBeenCalledWith('99');
  });
});
