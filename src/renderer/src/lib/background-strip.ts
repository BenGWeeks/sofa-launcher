/**
 * Home's "Playing in the background" strip (main/background-player.ts) and the Menu's "Keep
 * playing when I leave" toggle: what they say and how focus moves, kept apart from the
 * components so it can be tested without Electron.
 */
import type { BackgroundControl, BackgroundView, KeepPlayingState } from '@shared/types';

/** The strip's buttons, left to right. Play/Pause comes first: it is where Up lands. */
export const STRIP_BUTTONS: readonly BackgroundControl[] = ['toggle', 'stop', 'open'];

/** What a button says. */
export function stripLabel(view: BackgroundView, button: BackgroundControl): string {
  if (button === 'toggle') return view.state === 'playing' ? 'Pause' : 'Play';
  if (button === 'stop') return 'Stop';
  return `Open ${view.name}`;
}

/** The strip's small heading. */
export function stripHeading(view: BackgroundView): string {
  return view.state === 'playing' ? 'Playing in the background' : view.state === 'paused' ? 'Paused in the background' : 'Stopped in the background';
}

/** The line under the app's name: title and artist when the player says them, else nothing. */
export function stripLine(view: BackgroundView): string {
  return [view.title, view.artist].filter((part): part is string => !!part).join(' · ');
}

/** Focus on the strip: Left/Right move between its buttons and stop at its ends; Down leaves it (null). */
export function moveStripFocus(index: number, key: string, count = STRIP_BUTTONS.length): number | null {
  switch (key) {
    case 'ArrowLeft': return Math.max(0, index - 1);
    case 'ArrowRight': return Math.min(count - 1, index + 1);
    case 'ArrowDown': return null;
    default: return index;
  }
}

/**
 * Up reaches the strip from the top of Home's tiles: when there is a strip, focus was on a tile
 * (not the footer), and Up moved the tiles' focus nowhere (it was on the top line already).
 */
export function entersStrip(key: string, hasStrip: boolean, onFooter: boolean, moved: boolean): boolean {
  return key === 'ArrowUp' && hasStrip && !onFooter && !moved;
}

/** The Menu's toggle is shown for the app the Menu is over, and only when main offered it. */
export function keepPlayingShown(state: KeepPlayingState | null | undefined, currentAppId: string | null): state is KeepPlayingState {
  return !!state && !!currentAppId && state.appId === currentAppId;
}

export function keepPlayingLabel(state: KeepPlayingState): string {
  return `Keep playing when I leave: ${state.on ? 'On' : 'Off'}`;
}
