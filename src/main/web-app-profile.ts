import type { ResolvedApp } from './config';
import type { BrowserId } from '../shared/browsers';
import { gameRemoteDir, profileDir, usesBrowserExtension, usesGameRemote } from './argv';
import { prepareRemoteProfile } from './browser-profile';
import { writeGameRemote } from './game-remote';
import { shortError } from './mpris';

export interface WebAppProfilePaths {
  dataDir: string;
  /** The streaming apps' extension (resources/browser-remote). */
  remoteExtensionPath: string;
  /** The games helper as shipped (resources/game-remote); each game gets a copy. */
  gameRemoteSource: string;
}

/**
 * Get a web app's browser profile ready for its extensions, just before it starts. Returns the
 * extension folders that could not be prepared (the app then starts without them).
 *
 * The streaming extension is needed for the app to work as before, so a failure there throws
 * (the app doesn't start, as it always has). The games helper is only a help: if its copy can't
 * be written, or the game's profile can't be prepared for it, that is logged and the game starts
 * without it.
 */
export function prepareWebAppProfile(app: ResolvedApp, browser: BrowserId, paths: WebAppProfilePaths, log: (line: string) => void = console.log): string[] {
  const profile = profileDir(app.id, paths.dataDir, browser);
  const remote = usesBrowserExtension(app);
  const game = usesGameRemote(app) ? gameRemoteDir(app.id, paths.dataDir) : null;
  let gameReady = false;
  if (game) {
    try {
      writeGameRemote(game, paths.gameRemoteSource, { okKey: app.okKey, menuHelper: app.menuHelper });
      gameReady = true;
    } catch (error) {
      log(`Open: ${app.name}: games remote helper not loaded (couldn't write its copy: ${shortError(error)})`);
    }
  }
  const keep = [...(remote ? [paths.remoteExtensionPath] : []), ...(game && gameReady ? [game] : [])];
  if (remote) prepareRemoteProfile(profile, keep);
  else if (gameReady) {
    try {
      prepareRemoteProfile(profile, keep);
    } catch (error) {
      gameReady = false;
      log(`Open: ${app.name}: games remote helper not loaded (${shortError(error)})`);
    }
  }
  return game && !gameReady ? [game] : [];
}
