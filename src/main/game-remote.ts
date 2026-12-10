import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The games remote helper (resources/game-remote): a small browser extension loaded only into
 * the profiles of web apps in the Games row. Each game gets its own copy under the data dir,
 * whose settings.js carries the game's `okKey` and `menuHelper`, so nothing reaches the page through its URL, a
 * shell or the network. The copy keeps one path per game, so the browser sees the same
 * extension every time; it is rewritten only when a file differs.
 */
export type OkKey = 'Enter' | 'Space';
export const OK_KEYS = ['Enter', 'Space'] as const;

/** The files copied as they are from the shipped extension; settings.js is written per game. */
export const GAME_REMOTE_FILES = ['manifest.json', 'game-remote.js'] as const;

/** One game's settings from config.toml: `okKey` and `menuHelper` (both optional). */
export interface GameRemoteOptions {
  okKey?: OkKey;
  menuHelper?: boolean;
}

/** settings.js for one game: read (and removed from the page) by game-remote.js as it starts. */
export function gameRemoteSettings(options: GameRemoteOptions = {}): string {
  const settings = { okKey: options.okKey === 'Space' ? 'Space' : 'Enter', menuHelper: options.menuHelper !== false };
  return `/* Written by Sofa from config.toml (okKey, menuHelper). */\nwindow.__sofaGameRemote = ${JSON.stringify(settings)};\n`;
}

/** Make (or bring up to date) one game's copy of the extension in `dir`, from the shipped `sourceDir`. */
export function writeGameRemote(dir: string, sourceDir: string, options: GameRemoteOptions = {}): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const files: [string, string][] = GAME_REMOTE_FILES.map((name) => [name, readFileSync(join(sourceDir, name), 'utf8')]);
  files.push(['settings.js', gameRemoteSettings(options)]);
  for (const [name, content] of files) {
    const path = join(dir, name);
    if (existsSync(path) && readFileSync(path, 'utf8') === content) continue;
    const temp = `${path}.sofa-${process.pid}`;
    try {
      writeFileSync(temp, content, { mode: 0o600, flag: 'wx' });
      renameSync(temp, path);
    } catch (error) {
      try { unlinkSync(temp); } catch { /* never written */ }
      throw error;
    }
  }
}
