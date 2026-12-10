/**
 * Menu → "Keep playing when I leave": whether the slide-up Menu offers the toggle for the app it
 * is over, and what it shows. The toggle writes `pauseWhenLeft` for that app's `[[apps]]` entry
 * (config-writer.ts editAppPauseWhenLeft); what leaving a kept app does is kept-music.ts.
 */
import type { KeepPlayingState } from '@shared/types';
import { isAssistant } from './assistant';
import { keepsPlaying, type KeptApp } from './kept-music';

/**
 * Offered for this app: it has its own `[[apps]]` entry in config.toml (`configured`: not a
 * detected Steam game or Roblox), and it is the kind of app keepsPlaying() can ever apply to: a
 * web or desktop app, not Nod.ie (under any id), a game or a camera.
 */
export function keepPlayingOffered(app: KeptApp | null | undefined, configured: boolean): boolean {
  return !!app && configured && !isAssistant(app) && app.group !== 'games' && (app.type === 'web' || app.type === 'desktop');
}

/** What the Menu shows for the app it is over: null when the toggle isn't offered. On: it keeps playing. */
export function keepPlayingState(app: KeptApp | null | undefined, configured: boolean): KeepPlayingState | null {
  return app && keepPlayingOffered(app, configured) ? { appId: app.id, on: keepsPlaying(app) } : null;
}
