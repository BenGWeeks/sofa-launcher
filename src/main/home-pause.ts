import type { PipState } from '@shared/types';
import type { PauseOutcome } from './mpris';

/**
 * The apps to pause when Home takes over the screen: the app that was in front, both
 * apps of a screen-in-screen pair (Home covers them and they keep running), or the
 * main app under a pinned camera.
 * Nod.ie is left alone: Home must not cut the assistant off mid-reply.
 * Games are skipped later, by AppManager.pause (unless one sets `pauseWhenLeft = true`).
 */
export function appsLeftForHome(pip: PipState, lastAppId: string | null): string[] {
  // Under a pinned camera the last app opened is the camera itself: pause the main app.
  const ids = !pip.active ? [lastAppId] : pip.pinned ? [pip.baseId] : [pip.baseId, pip.insetId];
  return [...new Set(ids.filter((id): id is string => !!id && id !== 'nodie'))];
}

/**
 * Some web apps can't be paused through their media player (MPRIS): Netflix ignores it. Sofa's
 * browser extension pauses them on a key instead (hotkeys.pause). A key only reaches the window
 * in front, so this runs before Home covers the app, and gives up after `timeoutMs` so Home is
 * never held up by a remote button that stays down. Never rejects.
 */
export async function pauseKeyBeforeHome(
  app: { name: string; hotkeys: Record<string, string>; pauseWhenLeft?: boolean; group?: string } | null | undefined,
  sendKeys: (key: string) => Promise<boolean>,
  timeoutMs = 700,
  log: (line: string) => void = console.log,
): Promise<void> {
  const key = app?.hotkeys.pause;
  // An app set to keep playing when left (pauseWhenLeft = false) gets no pause key either.
  if (!app || !key || app.pauseWhenLeft === false) return;
  // Games are left exactly as they were, unless one opts in with an explicit `pauseWhenLeft = true`
  // (a stray key in a game is worse than none).
  if (app.group === 'games' && app.pauseWhenLeft !== true) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sent = await Promise.race([
    sendKeys(key).catch(() => false),
    new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); }),
  ]);
  clearTimeout(timer);
  log(`Home: pause key for ${app.name}: ${sent ? 'sent' : 'not sent'}`);
}

/**
 * The app left on screen when a pinned camera's screen-in-screen ends: its main app. The camera
 * was the last app opened, so without this nothing is "the current app" afterwards and Home
 * pauses nothing. Null when the pair did not just end, had no main app, or another app was
 * opened since (then that one is current).
 */
export function appKeptAfterPinned(before: PipState, after: PipState, lastAppId: string | null): string | null {
  if (!before.active || !before.pinned || !before.baseId || after.active) return null;
  return lastAppId === null || lastAppId === before.insetId ? before.baseId : null;
}

/**
 * The log line for one pause Home asked for, so a film that kept playing can be traced:
 * "Home: paused Jellyfin", "Home: TIDAL keeps playing (pauseWhenLeft = false)" or
 * "Home: could not pause Jellyfin (<reason>)". Null when nothing was
 * tried (a game is left as it is, unless it sets `pauseWhenLeft = true`).
 */
export function homePauseLine(name: string, outcome: PauseOutcome | null): string | null {
  if (!outcome) return null;
  if (outcome.paused) return `Home: paused ${name}${outcome.confirmed ? '' : ' (Pause sent; its player does not say whether it is playing)'}`;
  // Nothing playing is not a failure, and nor is an app meant to keep playing (TIDAL).
  if (outcome.already) return `Home: ${name} already ${outcome.already.toLowerCase()}`;
  if (outcome.kept) return `Home: ${name} keeps playing (${outcome.reason})`;
  return `Home: could not pause ${name} (${outcome.reason})`;
}
