import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { appKeptAfterPinned, appsLeftForHome, pauseKeyBeforeHome } from '../src/main/home-pause';

describe('appsLeftForHome', () => {
  it('pauses the app that was in front', () => {
    expect(appsLeftForHome({ active: false }, 'youtube')).toEqual(['youtube']);
    expect(appsLeftForHome({ active: false }, null)).toEqual([]);
  });
  it('pauses both apps of a screen-in-screen pair', () => {
    expect(appsLeftForHome({ active: true, baseId: 'netflix', insetId: 'youtube' }, 'youtube')).toEqual(['netflix', 'youtube']);
  });
  it('pauses only the main app under a pinned camera, even when the camera was opened last', () => {
    expect(appsLeftForHome({ active: true, pinned: true, baseId: 'netflix', insetId: 'camera-cot' }, 'netflix')).toEqual(['netflix']);
    expect(appsLeftForHome({ active: true, pinned: true, baseId: 'netflix', insetId: 'camera-cot' }, 'camera-cot')).toEqual(['netflix']);
    expect(appsLeftForHome({ active: true, pinned: true, insetId: 'camera-cot' }, 'camera-cot')).toEqual([]);
  });
  it('never pauses Nod.ie', () => {
    expect(appsLeftForHome({ active: false }, 'nodie')).toEqual([]);
    expect(appsLeftForHome({ active: true, baseId: 'nodie', insetId: 'youtube' }, 'nodie')).toEqual(['youtube']);
  });
});

describe('appKeptAfterPinned', () => {
  const pinned = { active: true, pinned: true, baseId: 'youtube', insetId: 'camera-cot' } as const;
  it('makes the main app current when its pinned camera closes, so Home pauses it', () => {
    // The camera was opened last; closing it leaves it (or nothing) as the last app.
    expect(appKeptAfterPinned(pinned, { active: false }, 'camera-cot')).toBe('youtube');
    expect(appKeptAfterPinned(pinned, { active: false }, null)).toBe('youtube');
    expect(appsLeftForHome({ active: false }, appKeptAfterPinned(pinned, { active: false }, 'camera-cot'))).toEqual(['youtube']);
  });
  it('leaves the current app alone otherwise', () => {
    expect(appKeptAfterPinned(pinned, { active: false }, 'netflix')).toBeNull(); // another app was opened since
    expect(appKeptAfterPinned(pinned, { ...pinned, corner: 1 }, 'camera-cot')).toBeNull(); // still on
    expect(appKeptAfterPinned({ active: true, pinned: true, insetId: 'camera-cot' }, { active: false }, 'camera-cot')).toBeNull(); // no main app
    expect(appKeptAfterPinned({ active: true, baseId: 'netflix', insetId: 'youtube' }, { active: false }, 'youtube')).toBeNull(); // two apps
    expect(appKeptAfterPinned({ active: false }, { active: false }, null)).toBeNull();
  });
  it('is applied whenever the pair changes', () => {
    const main = readFileSync('src/main/index.ts', 'utf8');
    expect(main).toContain('const kept = appKeptAfterPinned(lastPipState, state, apps.lastAppId);');
    expect(main).toContain('if (kept) apps.markCurrent(kept, !launcherInFront());');
  });
});

// Execute the real goHome with ports stubbed, without booting Electron.
function goHomeWith(inFront: boolean, pause?: (id: string) => Promise<void>) {
  const source = ts.createSourceFile('index.ts', readFileSync('src/main/index.ts', 'utf8'), ts.ScriptTarget.Latest, true);
  const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'goHome')!;
  const js = ts.transpileModule(declaration.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const order: string[] = [];
  // The function captures its ports when built, so what changes later must be read through an object.
  const front = { value: inFront };
  const ports = {
    pipStartGeneration: 0, guideReturnTo: null,
    launcherInFront: () => front.value,
    appsLeftForHome,
    pip: { state: { active: false } },
    homePauses: new Map<string, object>(),
    apps: {
      lastAppId: 'youtube',
      // The app owning the active window (as Back resolves it): the panel, PiP and guides
      // clear AppManager.foreground, so goHome must not rely on it.
      appForWindow: vi.fn(async (windowId: string | null) => windowId ? { name: windowId, hotkeys: windowId === 'netflix' ? { pause: 'ctrl+shift+F7' } : {} as Record<string, string> } : null),
      pause: vi.fn(pause ?? (async (id: string) => { order.push(`pause ${id}`); })),
    },
    pauseKeyBeforeHome: (app: { name: string; hotkeys: Record<string, string> }, send: (k: string) => Promise<boolean>) => pauseKeyBeforeHome(app, send, 700, () => undefined),
    sendKeysToApp: vi.fn(async (key: string) => { order.push(`key ${key}`); return true; }),
    wm: { activeWindow: vi.fn(async () => (inFront ? 'launcher' : 'youtube') as string | null) },
    showHome: vi.fn(async () => { order.push('home'); }),
    sendAction: vi.fn(),
  };
  const goHome = new Function(...Object.keys(ports), `${js}; return goHome;`)(...Object.values(ports)) as () => Promise<void>;
  return { goHome, ports, order, front };
}

describe('goHome', () => {
  it('pauses the app being left, after Home is showing', async () => {
    const f = goHomeWith(false);
    await f.goHome();
    expect(f.order).toEqual(['home', 'pause youtube']);
  });
  it('asks again for a pause that a second Home press interrupted', async () => {
    let finish!: () => void;
    const slow = () => new Promise<void>((resolve) => { finish = resolve; });
    const f = goHomeWith(false, slow);
    await f.goHome();                       // leaves YouTube: its pause is still looking for the player
    f.front.value = true;                   // Home is now in front
    await f.goHome();                       // second press
    expect(f.ports.apps.pause).toHaveBeenCalledTimes(2);
    expect(f.ports.apps.pause).toHaveBeenLastCalledWith('youtube');
    finish(); await new Promise((resolve) => setTimeout(resolve, 0));
    expect(f.ports.homePauses.size).toBe(0);
    await f.goHome();                       // nothing unfinished: Home on Home pauses nothing
    expect(f.ports.apps.pause).toHaveBeenCalledTimes(2);
  });
  it('pauses nothing when Home is pressed on Home', async () => {
    const f = goHomeWith(true);
    await f.goHome();
    expect(f.ports.showHome).toHaveBeenCalledOnce();
    expect(f.ports.apps.pause).not.toHaveBeenCalled();
  });
});

describe('pause key before Home', () => {
  it('sends the app\'s pause key before Home shows, then still pauses through the player', async () => {
    const f = goHomeWith(false);
    f.ports.apps.lastAppId = 'netflix'; f.ports.wm.activeWindow.mockResolvedValue('netflix');
    await f.goHome();
    expect(f.order).toEqual(['key ctrl+shift+F7', 'home', 'pause netflix']);
  });
  it('finds the app by the window with the keyboard (after the panel or PiP cleared the foreground app)', async () => {
    const f = goHomeWith(false);
    f.ports.apps.lastAppId = 'youtube';                     // PiP: YouTube opened last as the inset...
    f.ports.wm.activeWindow.mockResolvedValue('netflix');   // ...but Netflix has the keyboard
    await f.goHome();
    expect(f.ports.sendKeysToApp).toHaveBeenCalledWith('ctrl+shift+F7');
    f.ports.wm.activeWindow.mockResolvedValue(null);         // no window with the keyboard: nothing sent
    f.ports.sendKeysToApp.mockClear();
    await f.goHome();
    expect(f.ports.sendKeysToApp).not.toHaveBeenCalled();
  });
  it('sends nothing for an app without a pause key, or when Home is already in front', async () => {
    const f = goHomeWith(false);
    await f.goHome();
    expect(f.ports.sendKeysToApp).not.toHaveBeenCalled();
    const g = goHomeWith(true);
    await g.goHome();
    expect(g.ports.sendKeysToApp).not.toHaveBeenCalled();
  });
  it('never holds Home up for long, and never throws', async () => {
    vi.useFakeTimers();
    const lines: string[] = [];
    const stuck = pauseKeyBeforeHome({ name: 'Netflix', hotkeys: { pause: 'ctrl+shift+F7' } }, () => new Promise<boolean>(() => {}), 700, (l) => lines.push(l));
    await vi.advanceTimersByTimeAsync(700);
    await stuck;
    expect(lines).toEqual(['Home: pause key for Netflix: not sent']);
    vi.useRealTimers();
    await expect(pauseKeyBeforeHome({ name: 'Netflix', hotkeys: { pause: 'x' } }, async () => { throw new Error('no xdotool'); }, 700, () => undefined)).resolves.toBeUndefined();
    await expect(pauseKeyBeforeHome(undefined, async () => true)).resolves.toBeUndefined();
  });
});
