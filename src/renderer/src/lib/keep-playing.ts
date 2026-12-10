/**
 * The slide-up Menu's "Keep playing when I leave" toggle (main/keep-playing.ts): when it shows
 * and what it says, kept apart from Panel.svelte so it can be tested without Electron.
 */
import type { KeepPlayingState } from '@shared/types';

/** The Menu's toggle is shown for the app the Menu is over, and only when main offered it. */
export function keepPlayingShown(state: KeepPlayingState | null | undefined, currentAppId: string | null): state is KeepPlayingState {
  return !!state && !!currentAppId && state.appId === currentAppId;
}

export function keepPlayingLabel(state: KeepPlayingState): string {
  return `Keep playing when I leave: ${state.on ? 'On' : 'Off'}`;
}
