import type { Bounds, PipWindow } from './pip';

interface ScreenCoordinates {
  screenToDipPoint(point: { x: number; y: number }): { x: number; y: number };
  getDisplayNearestPoint(point: { x: number; y: number }): { scaleFactor: number };
}

/** X11 uses physical pixels; Electron window bounds use DIP. No Windows-only APIs. */
export function cameraDipBounds(screen: ScreenCoordinates, bounds: Bounds): Bounds {
  const origin = screen.screenToDipPoint({ x: bounds.x, y: bounds.y });
  const { scaleFactor } = screen.getDisplayNearestPoint(origin);
  return { ...origin, width: Math.round(bounds.width / scaleFactor), height: Math.round(bounds.height / scaleFactor) };
}

/** Shared by the main process and the native Electron regression smoke. */
export async function pinCamera(
  inputs: { pin(appId: string, bounds: Bounds, deferVisibility?: boolean): void; raise(appId: string): void },
  windows: { preparePinned(id: string, bounds: Bounds): Promise<void>; keepAbove(id: string): Promise<void> },
  screen: ScreenCoordinates, window: PipWindow, bounds: Bounds,
): Promise<void> {
  // Electron must leave fullscreen before X11 finalizes decorations/geometry.
  // Keep the viewer mapped until EWMH requests finish, then apply suppression.
  inputs.pin(window.appId, cameraDipBounds(screen, bounds), true);
  try {
    await windows.preparePinned(window.windowId, bounds);
    await windows.keepAbove(window.windowId);
  } finally { inputs.raise(window.appId); }
}

/**
 * Whether a pinned camera viewer is kept unmapped. A menu over it (a Home overlay, the panel)
 * hides it, and so does screen-in-screen starting: KWin only puts the viewer above a full-screen
 * app when it is mapped again after X11 has prepared it. Started from the chooser, the chooser's
 * overlay did that by accident; started from anywhere else (local control) nothing did, and the
 * viewer stayed under the app.
 *
 * Hidden because of where it sits, not because of input: the viewer never takes focus, and X11
 * keeps it above everything (_KDE_NET_WM_WINDOW_TYPE_CRITICAL_NOTIFICATION, raised with
 * moveTop), so a menu under it would be covered. The screen-in-screen pop-up over an app
 * (the panel's 'pip' view) is the exception: it is about this camera, so the camera stays in
 * view and the pop-up keeps its box, and any veil, off the camera's rectangle instead.
 */
export function pinnedCameraHidden(state: { starting: boolean; homeOverlayOpen: boolean; homeVisible: boolean; panelOpen: boolean; panelView?: 'menu' | 'pip' }): boolean {
  return state.starting || (state.homeOverlayOpen && state.homeVisible) || (state.panelOpen && state.panelView !== 'pip');
}
