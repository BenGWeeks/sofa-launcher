/**
 * What an `[[apps]]` id launches: every setting that changes the program, its arguments or its
 * browser profile (argv.ts, web-app-profile.ts, browsers.ts), the catalogue entry it came from,
 * and the window class it is found by. A config reload that gives an id to another app, or another
 * browser, changes it; settings that don't change what runs (its name, picture, hotkeys,
 * pauseWhenLeft, keepOnClose: checked on its own) don't. Close apps' rows and the Menu's Keep playing toggle
 * are bound to it, so a press made for one app is never applied to another under the same id.
 */
import { createHash } from 'node:crypto';
import type { ResolvedApp } from './config';
import type { BrowserChoice } from '../shared/browsers';

/** The fields that decide what an id launches. The browser profile is the id and browser's (argv.ts profileDir). */
const LAUNCH_FIELDS = [
  'id', 'type', 'url', 'command', 'flatpak', 'wmClass', 'catalogue', 'browser', 'fullBrowser', 'userAgent',
  'remoteNavigation', 'group', 'okKey', 'menuHelper', 'handOff', 'entity',
] as const satisfies readonly (keyof ResolvedApp)[];

export type LaunchFields = Pick<ResolvedApp, (typeof LAUNCH_FIELDS)[number]>;

/**
 * `uiBrowser`: config.toml's `[ui].browser`. A web app without a `browser` of its own runs in that
 * one (index.ts browserFor), so its identity holds the browser it resolves to, not just its own field.
 */
export function launchIdentity(app: LaunchFields, uiBrowser: BrowserChoice): string {
  const resolved: LaunchFields = app.type === 'web' ? { ...app, browser: app.browser ?? uiBrowser } : app;
  return JSON.stringify(LAUNCH_FIELDS.map((field) => resolved[field] ?? null));
}

/** Close apps' row token: a hash of the id and its launch identity. */
export function rowToken(app: LaunchFields, uiBrowser: BrowserChoice): string {
  return createHash('sha256').update(launchIdentity(app, uiBrowser)).digest('hex');
}

/**
 * A Close apps row's token: the app's launch identity (rowToken) and its windows with the process
 * each reported, as read for the list. Another window, or one now reporting another process, is
 * another row: confirming the old one closes nothing.
 */
export function listedRowToken(identity: string, windows: readonly { window: string; pid: number | null }[] | null): string {
  const listed = windows ? windows.map((w) => `${w.window}:${w.pid ?? '-'}`).sort().join(',') : 'unread';
  return createHash('sha256').update(`${identity}\n${listed}`).digest('hex');
}
