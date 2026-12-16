import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { appKeptAfterPinned, appsLeftForHome, homePauseLine, pauseKeyBeforeHome } from '../src/main/home-pause';
import type { PauseOutcome } from '../src/main/mpris';
import type { PipState } from '../src/shared/types';
import { LEFT_FOR_HOME } from '../src/main/app-dictation';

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

// Execute the remote handler and goHome with ports stubbed, without booting Electron.
function goHomeWith(inFront: boolean, pause?: (id: string) => Promise<PauseOutcome | null>) {
  const source = ts.createSourceFile('index.ts', readFileSync('src/main/index.ts', 'utf8'), ts.ScriptTarget.Latest, true);
  const declarations = ['goHome', 'onAction'].map(name =>
    source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name)!.getText(source));
  const js = ts.transpileModule(declarations.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const order: string[] = [];
  const logs: string[] = [];
  // The function captures its ports when built, so what changes later must be read through an object.
  const front = { value: inFront };
  const ports = {
    quitting: false, buttonTesting: false, debouncer: { allow: () => true },
    dictation: { active: false }, pointer: { active: false }, voice: { cancel: vi.fn() }, LEFT_FOR_HOME,
    containersViewOpen: false, panelOpen: vi.fn(() => false), userActed: vi.fn(),
    pipStartGeneration: 0, guideReturnTo: null,
    launcherInFront: () => front.value,
    appsLeftForHome,
    pip: { state: { active: false } as PipState },
    homePauses: new Map<string, object>(),
    apps: {
      lastAppId: 'youtube',
      // The app owning the active window (as Back resolves it): the panel, PiP and guides
      // clear AppManager.foreground, so goHome must not rely on it.
      appForWindow: vi.fn(async (windowId: string | null) => windowId ? { name: windowId, hotkeys: windowId === 'netflix' ? { pause: 'ctrl+shift+F7' } : {} as Record<string, string> } : null),
      pause: vi.fn(pause ?? (async (id: string): Promise<PauseOutcome | null> => { order.push(`pause ${id}`); return { paused: true, player: 'p', confirmed: true }; })),
      get: (id: string) => ({ jellyfin: { name: 'Jellyfin' }, youtube: { name: 'YouTube' } } as Record<string, { name: string }>)[id],
    },
    homePauseLine,
    console: { log: (line: string) => logs.push(line) },
    pauseKeyBeforeHome: (app: { name: string; hotkeys: Record<string, string> }, send: (k: string) => Promise<boolean>) => pauseKeyBeforeHome(app, send, 700, () => undefined),
    sendKeysToApp: vi.fn(async (key: string) => { order.push(`key ${key}`); return true; }),
    wm: { activeWindow: vi.fn(async () => (inFront ? 'launcher' : 'youtube') as string | null) },
    showHome: vi.fn(async () => { order.push('home'); }),
    sendAction: vi.fn(),
  };
  const handlers = new Function(...Object.keys(ports), `${js}; return { goHome, onAction };`)(...Object.values(ports)) as {
    goHome(): Promise<void>;
    onAction(action: 'home' | 'power'): Promise<void>;
  };
  return { ...handlers, ports, order, front, logs };
}

describe('goHome', () => {
  it.each(['home', 'power'] as const)('%s from the panel pauses YouTube under a pinned camera and sends only the requested action', async (action) => {
    const f = goHomeWith(false);
    f.ports.panelOpen.mockReturnValue(true);
    f.ports.wm.activeWindow.mockResolvedValue(null);
    f.ports.apps.lastAppId = 'camera-front';
    f.ports.pip.state = { active: true, pinned: true, baseId: 'youtube', insetId: 'camera-front' };
    await f.onAction(action);
    expect(f.ports.userActed).toHaveBeenCalledOnce();
    expect(f.ports.voice.cancel).toHaveBeenCalledWith(expect.any(String), { resume: false, resumeBehind: true });
    expect(f.order).toEqual(['home', 'pause youtube']);
    expect(f.ports.sendAction).toHaveBeenCalledExactlyOnceWith({ action, context: 'home' });
  });
  it('Power on Home toggles its menu without pausing a player again', async () => {
    const f = goHomeWith(true);
    await f.onAction('power');
    expect(f.ports.apps.pause).not.toHaveBeenCalled();
    expect(f.ports.sendAction).toHaveBeenCalledExactlyOnceWith({ action: 'power', context: 'home' });
  });
  it('pauses the app being left, after Home is showing', async () => {
    const f = goHomeWith(false);
    await f.goHome();
    expect(f.order).toEqual(['home', 'pause youtube']);
  });
  it('asks again for a pause that a second Home press interrupted', async () => {
    let finish!: () => void;
    const slow = () => new Promise<PauseOutcome | null>((resolve) => { finish = () => resolve(null); });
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
  it('logs every pause it asks for, paused or not, with the reason', async () => {
    const f = goHomeWith(false);
    f.ports.apps.lastAppId = 'jellyfin';
    await f.goHome();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(f.logs).toEqual(['Home: paused Jellyfin']);

    const g = goHomeWith(false, async () => ({ paused: false, reason: 'no media player (MPRIS) is on the session bus' }));
    g.ports.apps.lastAppId = 'jellyfin';
    await g.goHome();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(g.logs).toEqual(['Home: could not pause Jellyfin (no media player (MPRIS) is on the session bus)']);

    const games = goHomeWith(false, async () => null); // a game: nothing tried, nothing logged
    await games.goHome();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(games.logs).toEqual([]);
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
  it('sends a game\'s pause key only when it opts in with pauseWhenLeft = true', async () => {
    const sent: string[] = [];
    const send = async (key: string) => { sent.push(key); return true; };
    await pauseKeyBeforeHome({ name: 'Space game', group: 'games', hotkeys: { pause: 'p' } }, send, 700, () => undefined);
    expect(sent).toEqual([]); // games are left as they were
    await pauseKeyBeforeHome({ name: 'Pallasite', group: 'games', pauseWhenLeft: true, hotkeys: { pause: 'p' } }, send, 700, () => undefined);
    expect(sent).toEqual(['p']);
  });
  it('for an opted-in game: its pause key while it is in front, then Home, then the player (MPRIS) pause', async () => {
    const f = goHomeWith(false);
    f.ports.apps.lastAppId = 'pallasite';
    f.ports.wm.activeWindow.mockResolvedValue('pallasite');
    f.ports.apps.appForWindow.mockImplementation(async () => ({ name: 'Pallasite', group: 'games', pauseWhenLeft: true, hotkeys: { pause: 'p' } }) as never);
    await f.goHome();
    expect(f.order).toEqual(['key p', 'home', 'pause pallasite']);
  });
  it('for a game without the opt-in: no key (and AppManager.pause tries nothing)', async () => {
    const f = goHomeWith(false, async () => null);
    f.ports.apps.lastAppId = 'zappers';
    f.ports.wm.activeWindow.mockResolvedValue('zappers');
    f.ports.apps.appForWindow.mockImplementation(async () => ({ name: 'Zappers', group: 'games', hotkeys: { pause: 'p' } }) as never);
    await f.goHome();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(f.ports.sendKeysToApp).not.toHaveBeenCalled();
    expect(f.order).toEqual(['home']);
    expect(f.logs).toEqual([]);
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

describe('homePauseLine', () => {
  it('says whether Home paused the app, and why not', () => {
    expect(homePauseLine('Jellyfin', { paused: true, player: 'org.mpris.MediaPlayer2.JellyfinDesktop.profile_ab', confirmed: true })).toBe('Home: paused Jellyfin');
    expect(homePauseLine('Jellyfin', { paused: true, player: 'x', confirmed: false })).toBe('Home: paused Jellyfin (Pause sent; its player does not say whether it is playing)');
    expect(homePauseLine('Jellyfin', { paused: false, reason: 'JellyfinDesktop.profile_ab was not playing (Paused)', already: 'Paused' })).toBe('Home: Jellyfin already paused');
    expect(homePauseLine('Jellyfin', { paused: false, reason: 'x was not playing (Stopped)', already: 'Stopped' })).toBe('Home: Jellyfin already stopped');
    expect(homePauseLine('Jellyfin', { paused: false, reason: 'no "jellyfin-desktop" window' })).toBe('Home: could not pause Jellyfin (no "jellyfin-desktop" window)');
    expect(homePauseLine('Steam game', null)).toBeNull();
  });
});
