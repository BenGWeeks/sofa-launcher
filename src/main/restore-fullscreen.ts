import type { PipState } from '@shared/types';
import type { ResolvedApp } from './config';
import { requiresFullscreen } from './launch-cover';
import type { WindowManager } from './windows';

/**
 * Opening an app must leave it full screen, even when something took it out since it
 * started: a mouse on the browser's exit-full-screen button, F11 or Esc on a keyboard,
 * or the title-bar buttons that appear afterwards. Without this the app comes back at
 * whatever size it was left, which can be a sliver nobody can see.
 *
 * Screen-in-screen sizes its two windows on purpose, so that pair is left alone.
 * Returns true when a window was put back.
 */
export async function restoreFullscreen(
  app: ResolvedApp,
  wm: Pick<WindowManager, 'findByClass' | 'isFullscreen' | 'setFullscreen'>,
  pip: () => PipState,
  log: (line: string) => void = () => undefined,
): Promise<boolean> {
  if (!wm.isFullscreen || !wm.setFullscreen || !requiresFullscreen(app)) return false;
  const paired = () => {
    const state = pip();
    return state.active && !state.pinned && [state.baseId, state.insetId].includes(app.id);
  };
  if (paired()) return false;
  try {
    const window = (await wm.findByClass(app.wmClass)).at(-1);
    if (!window || await wm.isFullscreen(window)) return false;
    // Read again: a pair may have been started while the window was being looked up.
    if (paired()) return false;
    await wm.setFullscreen(window);
    log(`Fullscreen: ${app.name} window ${window} wasn't full screen; put it back`);
    return true;
  } catch (error) {
    log(`Fullscreen: couldn't restore ${app.name}: ${String(error)}`);
    return false; // best effort: the app is open either way
  }
}

export const HOLD_FULLSCREEN_MS = 8000;

/**
 * Some apps settle after their window first appears. Jellyfin Desktop, handed a second
 * `--fullscreen` launch while running, drops to a small window and back again for several
 * seconds before ending up maximised. Keep putting the window back for a short while, but
 * only while this app is still the one in front and the user hasn't moved on.
 */
export async function holdFullscreen(
  app: ResolvedApp,
  wm: Pick<WindowManager, 'findByClass' | 'isFullscreen' | 'setFullscreen' | 'activeWindow'>,
  pip: () => PipState,
  options: {
    /** False once the user has opened something else (or gone Home). */
    stillCurrent: () => boolean;
    durationMs?: number;
    intervalMs?: number;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    log?: (line: string) => void;
  },
): Promise<number> {
  if (!wm.isFullscreen || !wm.setFullscreen || !requiresFullscreen(app)) return 0;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;
  const deadline = now() + (options.durationMs ?? HOLD_FULLSCREEN_MS);
  let restored = 0;
  while (now() < deadline) {
    await sleep(options.intervalMs ?? 500);
    if (!options.stillCurrent()) break;
    try {
      const windows = await wm.findByClass(app.wmClass);
      const active = await wm.activeWindow();
      // Never resize a window that isn't in front: that could pull it over what the user chose.
      if (!active || !windows.includes(active)) continue;
    } catch { continue; }
    if (!options.stillCurrent()) break;
    if (await restoreFullscreen(app, wm, pip, options.log)) restored++;
  }
  return restored;
}
