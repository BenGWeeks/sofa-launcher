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

/** The hold lasts until this long passes with nothing to repair, and never longer than the cap. */
export const HOLD_FULLSCREEN_QUIET_MS = 6000;
export const HOLD_FULLSCREEN_MAX_MS = 30_000;

type HoldWm = Pick<WindowManager, 'findByClass' | 'isFullscreen' | 'setFullscreen' | 'activeWindow'>;

/**
 * Some apps settle after their window first appears. Jellyfin Desktop, handed a second
 * `--fullscreen` launch while running, drops to a small window and back again for several
 * seconds before ending up maximised. Keep putting the window back while it keeps changing,
 * but only while it is the window in front.
 *
 * `inFront` false (Home showing, or the app still opening) only pauses the hold; `abandoned`
 * true (another app was asked for) ends it. A second press of the same tile must not end it.
 * `lastRequest` is when this app was last asked for: a repeat press extends the hold.
 */
export async function holdFullscreen(
  app: ResolvedApp,
  wm: HoldWm,
  pip: () => PipState,
  options: {
    abandoned: () => boolean;
    inFront: () => boolean;
    lastRequest?: () => number;
    quietMs?: number;
    maxMs?: number;
    intervalMs?: number;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    log?: (line: string) => void;
  },
): Promise<number> {
  if (!wm.isFullscreen || !wm.setFullscreen || !requiresFullscreen(app)) return 0;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => undefined);
  const started = now();
  const quiet = options.quietMs ?? HOLD_FULLSCREEN_QUIET_MS;
  const cap = started + (options.maxMs ?? HOLD_FULLSCREEN_MAX_MS);
  let lastChange = started;
  let restored = 0;
  let reason = 'settled';
  log(`Fullscreen: holding ${app.name} full screen`);
  for (;;) {
    const deadline = Math.min(cap, Math.max(lastChange, options.lastRequest?.() ?? 0) + quiet);
    if (now() >= deadline) { if (now() >= cap) reason = 'time limit'; break; }
    await sleep(options.intervalMs ?? 500);
    if (options.abandoned()) { reason = 'another app was opened'; break; }
    if (!options.inFront()) continue;
    try {
      const windows = await wm.findByClass(app.wmClass);
      const active = await wm.activeWindow();
      // Never resize a window that isn't in front: that could pull it over what the user chose.
      if (!active || !windows.includes(active)) continue;
    } catch { continue; }
    if (options.abandoned()) { reason = 'another app was opened'; break; }
    if (await restoreFullscreen(app, wm, pip, log)) { restored++; lastChange = now(); }
  }
  log(`Fullscreen: stopped holding ${app.name} (${reason}) after ${now() - started} ms, ${restored} repair${restored === 1 ? '' : 's'}`);
  return restored;
}

/**
 * A later check for the app the user is in: catches a window knocked out of full screen by
 * something Sofa didn't start (another launch of the app, a desktop shortcut). Desktop apps
 * only: browsers leave and enter full screen for their own videos.
 */
export async function guardForeground(
  app: ResolvedApp | undefined,
  wm: Pick<WindowManager, 'findByClass' | 'isFullscreen' | 'setFullscreen' | 'activeWindow'>,
  pip: () => PipState,
  log?: (line: string) => void,
): Promise<boolean> {
  if (!app || app.type !== 'desktop') return false;
  try {
    const active = await wm.activeWindow();
    if (!active || !(await wm.findByClass(app.wmClass)).includes(active)) return false;
  } catch { return false; }
  return restoreFullscreen(app, wm, pip, log);
}
