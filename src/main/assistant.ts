/**
 * Is this app Nod.ie, the voice assistant, whatever its id? An `[[apps]]` entry can use the
 * catalogue's Nod.ie under another id (`id = "assistant"`, `catalogue = "nodie"`), or start the
 * same program or window by hand. It must still never be closed from Close apps, kept playing
 * or paused as music: the same protection as the id "nodie".
 */
import { basename } from 'node:path';
import { CATALOGUE } from './catalogue';

export interface AppIdentity {
  id: string;
  catalogue?: string;
  wmClass?: string;
  command?: string[];
}

const NODIE = CATALOGUE.nodie!;

export function isAssistant(app: AppIdentity): boolean {
  if (app.id === 'nodie' || app.catalogue === 'nodie') return true;
  if (app.wmClass && NODIE.wmClass && app.wmClass.toLowerCase() === NODIE.wmClass.toLowerCase()) return true;
  const program = app.command?.[0];
  return !!program && !!NODIE.command?.[0] && basename(program) === basename(NODIE.command[0]);
}
