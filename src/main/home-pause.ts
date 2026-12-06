import type { PipState } from '@shared/types';

/**
 * The apps to pause when Home takes over the screen: the app that was in front, both
 * apps of a screen-in-screen pair (Home covers them and they keep running), or the
 * main app under a pinned camera.
 * Nod.ie is left alone: Home must not cut the assistant off mid-reply.
 * Games are skipped later, by AppManager.pause.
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
  app: { name: string; hotkeys: Record<string, string> } | null | undefined,
  sendKeys: (key: string) => Promise<boolean>,
  timeoutMs = 700,
  log: (line: string) => void = console.log,
): Promise<void> {
  const key = app?.hotkeys.pause;
  if (!app || !key) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sent = await Promise.race([
    sendKeys(key).catch(() => false),
    new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); }),
  ]);
  clearTimeout(timer);
  log(`Home: pause key for ${app.name}: ${sent ? 'sent' : 'not sent'}`);
}
