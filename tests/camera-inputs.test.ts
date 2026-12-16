import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  let nextId = 100;
  class Window extends EventEmitter {
    static created: Window[] = [];
    destroyed = false;
    id = nextId++;
    webContents = Object.assign(new EventEmitter(), { mainFrame: { url: '' }, send: vi.fn(), setWindowOpenHandler: vi.fn(), setWebRTCIPHandlingPolicy: vi.fn() });
    constructor(readonly options: unknown) { super(); Window.created.push(this); }
    isDestroyed() { return this.destroyed; }
    getNativeWindowHandle() { const value = Buffer.alloc(4); value.writeUInt32LE(this.id); return value; }
    async loadFile(file: string, options: { hash: string }) { this.webContents.mainFrame.url = pathToFileURL(file).href + '#' + options.hash; }
    async loadURL(url: string) { this.webContents.mainFrame.url = url; }
    visible = false;
    isVisible() { return this.visible; }
    show = vi.fn(() => { this.visible = true; });
    hide = vi.fn(() => { this.visible = false; });
    setTitle = vi.fn();
    setFocusable = vi.fn();
    setFullScreen = vi.fn();
    setBounds = vi.fn();
    setAlwaysOnTop = vi.fn();
    showInactive = vi.fn(() => { this.visible = true; });
    moveTop = vi.fn();
    close() { this.destroyed = true; this.emit('closed'); }
    destroy() { this.close(); }
  }
  const handlers = new Map();
  return {
    BrowserWindow: Window,
    nativeImage: { createFromBuffer: (bytes: Buffer) => {
      // Test images: [width high byte, width low byte, ...]; resize records the requested width.
      const image = (data: Buffer, width: number): any => ({ isEmpty: () => !data.length, toJPEG: () => data, getSize: () => ({ width, height: Math.round(width * 9 / 16) }),
        resize: ({ width: w }: { width: number }) => image(Buffer.from([w >> 8, w & 255]), w) });
      return image(bytes, bytes.length >= 2 ? (bytes[0]! << 8) + bytes[1]! : 0);
    } },
    safeStorage: { isEncryptionAvailable: () => false },
    ipcMain: { handle: (name: string, callback: unknown) => handlers.set(name, callback), removeHandler: (name: string) => handlers.delete(name), handlers },
  };
});
import { BrowserWindow, ipcMain } from 'electron';
import { pinCamera } from '../src/main/pinned-camera';
import { CameraInputs } from '../src/main/camera-inputs';
import { PipManager } from '../src/main/pip';
import { pinnedCameraHidden } from '../src/main/pinned-camera';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { PanelQueue, Superseded } from '../src/main/panel-queue';
const folders: string[] = [];
const services: CameraInputs[] = [];
afterEach(() => { for (const service of services.splice(0)) service.dispose(); for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true }); });
function fixture() {
  const folder = mkdtempSync(join(tmpdir(), 'sofa-camera-window-')); folders.push(folder);
  const inputs = new CameraInputs({ origin: 'https://ha.example', credentialPath: join(folder, 'token.json'), rendererHtml: '/bundle/index.html', preloadPath: '/bundle/camera.js', setClass: vi.fn(async () => undefined) });
  services.push(inputs);
  inputs.setInputs([
    { id: 'camera-front', name: 'Front', entity: 'camera.front', wmClass: 'sofa-camera-front' },
    { id: 'camera-barn', name: 'Barn', entity: 'camera.barn', wmClass: 'sofa-camera-barn' },
    { id: 'all-cameras', name: 'All cameras', entity: 'all', wmClass: 'sofa-all-cameras' },
  ]);
  return inputs;
}
const windows = () => (BrowserWindow as unknown as { created: { id: number; options: any; webContents: any; setTitle: ReturnType<typeof vi.fn>; emit(event: string, ...args: any[]): boolean; isDestroyed(): boolean }[] }).created;
const handlers = () => (ipcMain as unknown as { handlers: Map<string, (...args: any[]) => any> }).handlers;

describe('managed camera windows', () => {
  it('first shows a staged viewer at inset size without ever focusing it', async () => {
    const inputs = fixture();
    const id = await inputs.open('camera-front', 1);
    const window = windows().find(value => String(value.id) === id)! as any;
    expect(window.options.fullscreen).toBe(false);
    expect(inputs.isShown('camera-front')).toBe(false);
    inputs.pin('camera-front', { x: 10, y: 20, width: 320, height: 180 }, true);
    expect(window.show).not.toHaveBeenCalled();
    expect(window.showInactive).toHaveBeenCalledOnce();
    expect(window.setFocusable).toHaveBeenCalledWith(false);
    expect(window.setBounds.mock.invocationCallOrder[0]).toBeLessThan(window.showInactive.mock.invocationCallOrder[0]);
    inputs.discardStaged('camera-front', 1);
    expect(inputs.isShown('camera-front')).toBe(true);
  });
  it('discards only the hidden camera owned by a cancelled start', async () => {
    const inputs = fixture();
    await inputs.open('camera-front', 1);
    await inputs.open('camera-front', 2);
    inputs.discardStaged('camera-front', 1);
    expect(inputs.isOpen('camera-front')).toBe(true);
    inputs.discardStaged('camera-front', 2);
    expect(inputs.isOpen('camera-front')).toBe(false);
  });
  it('pins only its own viewer above fullscreen without taking focus', async () => {
    const inputs = fixture(); const id = await inputs.open('camera-front');
    const window = windows().find(value => String(value.id) === id)! as any;
    inputs.pin('camera-front', { x: 30, y: 40, width: 400, height: 225 });
    expect(window.setFocusable).toHaveBeenCalledWith(false);
    expect(window.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver');
    expect(window.setFullScreen).toHaveBeenCalledWith(false);
    expect(window.setBounds).toHaveBeenCalledWith({ x: 30, y: 40, width: 400, height: 225 });
    expect(window.showInactive).toHaveBeenCalledOnce();
  });
  it('hides pinned cameras during overlapping Sofa overlays and restores without focus or pause', async () => {
    const inputs = fixture(); const id = await inputs.open('camera-front');
    const window = windows().find(value => String(value.id) === id)! as any;
    inputs.suppressPinned(true); // An overlay can already be open when pinning starts.
    inputs.pin('camera-front', { x: 10, y: 20, width: 320, height: 180 });
    expect(window.hide).toHaveBeenCalledOnce();
    expect(window.showInactive).not.toHaveBeenCalled();
    inputs.raise('camera-front');
    expect(window.showInactive).not.toHaveBeenCalled();
    inputs.suppressPinned(false);
    expect(window.showInactive).toHaveBeenCalledOnce();
    expect(window.webContents.send).not.toHaveBeenCalledWith('camera:pause');
    expect(window.setFocusable).toHaveBeenCalledExactlyOnceWith(false);
  });
  it('prepares X11 while mapped before pinning hides the viewer under an open overlay', async () => {
    const inputs = fixture(); const id = await inputs.open('camera-front');
    const window = windows().find(value => String(value.id) === id)! as any;
    inputs.suppressPinned(true);
    const bounds = { x: 10, y: 20, width: 320, height: 180 };
    let finish!: () => void;
    const x11 = {
      preparePinned: vi.fn(() => new Promise<void>(resolve => { finish = resolve; })),
      keepAbove: vi.fn(async () => { expect(window.hide).not.toHaveBeenCalled(); }),
    };
    const screen = { screenToDipPoint: (point: { x: number; y: number }) => point, getDisplayNearestPoint: () => ({ scaleFactor: 1 }) };
    const pinning = pinCamera(inputs, x11, screen, { appId: 'camera-front', name: 'Front', windowId: id }, bounds);
    expect(window.show).toHaveBeenCalledOnce();
    expect(window.hide).not.toHaveBeenCalled();
    expect(window.setFullScreen).toHaveBeenCalledWith(false);
    expect(x11.keepAbove).not.toHaveBeenCalled();
    finish(); await pinning;
    expect(x11.preparePinned).toHaveBeenCalledExactlyOnceWith(id, bounds);
    expect(window.hide).toHaveBeenCalledOnce();
    expect(window.showInactive).not.toHaveBeenCalled();
    inputs.suppressPinned(false);
    expect(window.showInactive).toHaveBeenCalledOnce();
    expect(window.setBounds).toHaveBeenCalledExactlyOnceWith(bounds);
    expect(window.setFocusable).toHaveBeenCalledExactlyOnceWith(false);
  });
  it('returns only JPEG data over owner-checked snapshot IPC and tolerates failure', async () => {
    const inputs = fixture(); const id = await inputs.open('camera-front');
    const window = windows().find(value => String(value.id) === id)!;
    const snapshot = handlers().get('camera:snapshot')!;
    const owner = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
    const request = vi.spyOn(inputs.service, 'snapshot').mockResolvedValue(new Uint8Array([255, 216, 255]));
    expect(await snapshot(owner, 0)).toBe('data:image/jpeg;base64,/9j/');
    expect(request).toHaveBeenCalledExactlyOnceWith('camera.front');
    await expect(snapshot(owner, 1)).rejects.toThrow('Unknown camera');
    await expect(snapshot(owner, '../token')).rejects.toThrow('Invalid camera');
    await expect(snapshot({ ...owner, senderFrame: { url: 'https://evil.example' } }, 0)).rejects.toThrow('Untrusted');
    request.mockRejectedValueOnce(new Error('network failure'));
    expect(await snapshot(owner, 0)).toBeNull();
  });
  it('gives home-screen tiles a small still only once Home Assistant is connected', async () => {
    const inputs = fixture();
    expect(inputs.stillIds()).toEqual([]); // no token: nothing may be requested
    vi.spyOn(inputs.service, 'connected', 'get').mockReturnValue(true);
    expect(inputs.stillIds()).toEqual(['camera-front', 'camera-barn']); // never the All cameras grid
    const request = vi.spyOn(inputs.service, 'snapshot').mockResolvedValue(new Uint8Array([0x07, 0x80, 1, 2])); // 1920 wide
    expect(await inputs.tileStill('camera-front')).toBe(`data:image/jpeg;base64,${Buffer.from([0x01, 0xe0]).toString('base64')}`); // resized to 480
    expect(request).toHaveBeenCalledExactlyOnceWith('camera.front', { width: 480, timeoutMs: 8000 });
    request.mockResolvedValueOnce(new Uint8Array([0x01, 0x40, 9])); // already 320 wide: kept as is
    expect(await inputs.tileStill('camera-barn')).toBe(`data:image/jpeg;base64,${Buffer.from([0x01, 0x40, 9]).toString('base64')}`);
    await expect(inputs.tileStill('all-cameras')).rejects.toThrow('Unknown camera');
    await expect(inputs.tileStill('camera-missing')).rejects.toThrow('Unknown camera');
    request.mockResolvedValueOnce(new Uint8Array());
    await expect(inputs.tileStill('camera-front')).rejects.toThrow('invalid image');
  });
  it('keeps camera audio separate even though both windows belong to Electron', async () => {
    const inputs = fixture();
    const front = await inputs.open('camera-front'); const barn = await inputs.open('camera-barn');
    expect(await inputs.audio('camera-front', 'mute')).toEqual({ available: true, volume: 100, muted: false });
    expect(await inputs.audio('camera-front', 'down')).toEqual({ available: true, volume: 99, muted: false });
    expect(await inputs.audio('camera-barn', 'get')).toEqual({ available: true, volume: 100, muted: true });
    const frontWindow = windows().find(value => String(value.id) === front)!;
    const barnWindow = windows().find(value => String(value.id) === barn)!;
    expect(frontWindow.webContents.send).toHaveBeenLastCalledWith('camera:audio', { volume: 99, muted: false });
    expect(barnWindow.webContents.send).toHaveBeenCalledExactlyOnceWith('camera:audio', { volume: 100, muted: true });
  });
  it('closes only the requested camera and resumes an already open viewer', async () => {
    const inputs = fixture();
    const front = await inputs.open('camera-front'); const barn = await inputs.open('camera-barn');
    inputs.pause('camera-front');
    expect(await inputs.open('camera-front')).toBe(front);
    expect(windows().find(value => String(value.id) === front)!.webContents.send).toHaveBeenLastCalledWith('camera:resume');
    expect(inputs.close('camera-front')).toBe(true);
    expect(inputs.windowsFor('camera-front')).toEqual([]);
    expect(inputs.windowsFor('camera-barn')).toEqual([barn]);
    expect(await inputs.audio('camera-front', 'mute')).toEqual({ available: false, volume: 0, muted: true });
  });
  it('locks the native camera title and restricts ICE gathering to the default LAN route', async () => {
    const inputs = fixture(); const id = await inputs.open('camera-front');
    const window = windows().find(value => String(value.id) === id)!;
    expect(window.setTitle).toHaveBeenLastCalledWith('Front');
    expect(window.webContents.setWebRTCIPHandlingPolicy).toHaveBeenCalledWith('default_public_and_private_interfaces');
    const event = { preventDefault: vi.fn() };
    window.emit('page-title-updated', event, 'Sofa Launcher');
    expect(event.preventDefault).toHaveBeenCalledOnce();
    const candidate = handlers().get('camera:rtc-candidate')!;
    const sender = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
    // A stopped peer may still have ICE callbacks queued in Chromium.
    expect(() => candidate(sender, '01020304-0506-0708-090a-0b0c0d0e0f10', { candidate: 'late' })).not.toThrow();
    expect(() => candidate(sender, 'invalid-id', { candidate: 'late' })).toThrow('Invalid camera');
  });
  it('accepts IPC only from its own bundled top frame', async () => {
    const inputs = fixture(); const id = await inputs.open('camera-front');
    const window = windows().find(value => String(value.id) === id)!;
    const state = handlers().get('camera:state')!;
    expect(await state({ sender: window.webContents, senderFrame: window.webContents.mainFrame })).toMatchObject({ name: 'Front', connected: false, cameras: [], audio: { volume: 100, muted: true } });
    expect(() => state({ sender: window.webContents, senderFrame: { url: 'https://evil.example/' } })).toThrow('Untrusted');
    expect(() => state({ sender: {}, senderFrame: window.webContents.mainFrame })).toThrow('Untrusted');
    const start = handlers().get('camera:start')!;
    await expect(start({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, 999)).rejects.toThrow('Unknown camera');
    expect(window.options.webPreferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true });
  });
});

// The real startPip and syncCameraOverlays from index.ts, with a real CameraInputs and PipManager
// over fake windows: what happens to the camera viewer when a pair is started.
async function startOver(start: { homeVisible: boolean; homeOverlayOpen: boolean }, prepare: () => Promise<void> = async () => undefined) {
  const source = ts.createSourceFile('index.ts', readFileSync('src/main/index.ts', 'utf8'), ts.ScriptTarget.Latest, true);
  const text = (name: string) => source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name)!.getText(source);
  const js = ts.transpileModule(`${text('syncCameraOverlays')}\n${text('startPip')}\n${text('startPipNow')}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const cameraInputs = fixture();
  const order: string[] = [];
  const screen = { screenToDipPoint: (point: { x: number; y: number }) => point, getDisplayNearestPoint: () => ({ scaleFactor: 1 }), getDisplayMatching: () => ({}) };
  const snapshot = async (id: string) => ({ id, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, states: [], decorations: null, transientFor: null, ownerPid: 1 });
  const x11 = { preparePinned: vi.fn(prepare), keepAbove: vi.fn(async () => undefined) };
  const pip = new PipManager({
    snapshot, inset: vi.fn(async () => undefined), restore: vi.fn(async () => undefined), move: vi.fn(async () => undefined),
    activate: vi.fn(async (window: { id: string }) => { order.push(`activate ${window.id}`); }),
    pin: (window, bounds) => pinCamera(cameraInputs, x11, screen, window, bounds),
    closePinned: async (window) => { cameraInputs.close(window.appId); },
    movePinned: async (window, bounds) => { cameraInputs.pin(window.appId, bounds); },
  });
  const ports: Record<string, any> = {
    DEMO: false, pip, cameraInputs, pinnedCameraHidden, screen, volumeKeys: [], homeOverlayOpen: start.homeOverlayOpen,
    panelOpen: () => false, panelView: 'menu', panelQueue: new PanelQueue(), Superseded, physicalBounds: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    pointer: { stop: () => undefined }, toast: () => undefined, hidePanel: () => undefined,
    apps: {
      get: (id: string) => ({ youtube: { name: 'YouTube', type: 'web', wmClass: 'sofa-youtube' }, 'camera-front': { name: 'Front', type: 'camera', wmClass: 'sofa-camera-front' } })[id],
      open: async (id: string) => { if (id === 'camera-front') await cameraInputs.open(id); return { ok: true }; },
    },
    wm: { findByClass: async (wmClass: string) => wmClass === 'sofa-youtube' ? ['7'] : cameraInputs.windowsFor('camera-front') },
  };
  // Home's own window: showing or hiding it re-reads what is over the camera, as in index.ts.
  ports.win = {
    visible: start.homeVisible, isVisible() { return this.visible; }, getBounds: () => ({}),
    hide() { this.visible = false; order.push('home hidden'); sync(); },
  };
  ports.showHome = async () => { ports.win.visible = true; sync(); };
  ports.hideLauncher = () => ports.win.hide();
  const built = new Function(...Object.keys(ports), `let pipStartGeneration = 0; let pinnedStartHold = null; let pipStartInPanel = null; let latestPipStart = 0; let startSwitches = null; const userActed = () => 0; const CANCELLED = { ok: false, message: 'Cancelled' }; ${js}; return { startPip, syncCameraOverlays };`)(...Object.values(ports)) as { startPip(base: string, inset: string): Promise<{ ok: boolean; message?: string }>; syncCameraOverlays(): void };
  function sync() { built.syncCameraOverlays(); }
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const result = await built.startPip('youtube', 'camera-front').finally(() => log.mockRestore());
  const window = windows().filter(value => value.options.title === 'Front').at(-1)! as any;
  return { result, window, order, cameraInputs, pip, x11, sync, ports };
}

describe('starting screen-in-screen with a camera', () => {
  it.each([
    ['from an app, by local control (Home hidden, no chooser)', { homeVisible: false, homeOverlayOpen: false }],
    ['from the chooser on Home', { homeVisible: true, homeOverlayOpen: true }],
  ])('maps the viewer again once its main app is in front: %s', async (_name, start) => {
    const { result, window, order, cameraInputs, x11 } = await startOver(start);
    expect(result).toEqual({ ok: true });
    // Unmapped after X11 prepared it, and mapped again (without focus) after Home has gone:
    // KWin only then puts it above the full-screen main app.
    expect(x11.keepAbove).toHaveBeenCalledOnce();
    expect(window.hide).toHaveBeenCalledOnce();
    expect(window.showInactive).toHaveBeenCalledOnce();
    expect(window.hide.mock.invocationCallOrder[0]).toBeGreaterThan(x11.keepAbove.mock.invocationCallOrder[0]!);
    expect(window.showInactive.mock.invocationCallOrder[0]).toBeGreaterThan(window.hide.mock.invocationCallOrder[0]);
    expect(order).toEqual(['activate 7', 'home hidden']);
    expect(cameraInputs.isShown('camera-front')).toBe(true);
    expect(window.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'screen-saver');
  });
  it('moves a pinned camera to another corner and keeps it showing', async () => {
    const { window, cameraInputs, pip } = await startOver({ homeVisible: false, homeOverlayOpen: false });
    await pip.place(2);
    expect(window.setBounds).toHaveBeenCalledTimes(2);
    expect(window.setBounds.mock.calls[1][0]).not.toEqual(window.setBounds.mock.calls[0][0]);
    expect(window.hide).toHaveBeenCalledOnce(); // not hidden again by the move
    expect(cameraInputs.isShown('camera-front')).toBe(true);
  });
  it('never leaves a viewer held hidden when the start fails', async () => {
    const { result, cameraInputs, sync, ports } = await startOver({ homeVisible: false, homeOverlayOpen: false }, async () => { throw new Error('App refused to leave fullscreen'); });
    expect(result).toEqual({ ok: false, message: 'App refused to leave fullscreen' });
    // A later pin with nothing over it shows at once: the failed start released its hold.
    ports.win.visible = false; sync();
    await cameraInputs.open('camera-barn');
    cameraInputs.pin('camera-barn', { x: 0, y: 0, width: 320, height: 180 });
    expect(cameraInputs.isShown('camera-barn')).toBe(true);
  });
});
