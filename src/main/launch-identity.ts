/**
 * What an `[[apps]]` id launches: its type, page, command, Flatpak, window class and catalogue
 * entry. A config reload that gives an id to another app changes it; settings that don't change
 * what runs (its name, pauseWhenLeft) don't. Close apps' rows and the Menu's Keep playing toggle
 * are bound to it, so a press made for one app is never applied to another under the same id.
 */
import { createHash } from 'node:crypto';
import type { ResolvedApp } from './config';

export type LaunchFields = Pick<ResolvedApp, 'id' | 'type' | 'url' | 'command' | 'flatpak' | 'wmClass' | 'catalogue'>;

export function launchIdentity(app: LaunchFields): string {
  return JSON.stringify([app.id, app.type, app.url ?? null, app.command ?? null, app.flatpak ?? null, app.wmClass, app.catalogue ?? null]);
}

/** Close apps' row token: a hash of the id and its launch identity. */
export function rowToken(app: LaunchFields): string {
  return createHash('sha256').update(launchIdentity(app)).digest('hex');
}
