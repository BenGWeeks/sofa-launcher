/**
 * Menu → "Close apps…": the apps Sofa considers running (the same running state as Home's dots,
 * AppManager.states), each with whether its player is Playing and whether it may be closed here.
 * Cameras, the Docker view and Lightning Piggy aren't apps with a window of their own to close,
 * so they are not listed. Nod.ie and apps with `keepOnClose` are listed but kept running.
 */
import type { RunningAppRow, TileState } from '@shared/types';
import { isAssistant, type AppIdentity } from './assistant';

/** The parts of a ResolvedApp read here. */
export interface ClosableApp extends AppIdentity {
  name: string;
  type: string;
  keepOnClose?: boolean;
}

/** Listed at all: running, and an app with a window (not a camera, the Docker view or Lightning Piggy). */
export function listedForClosing(tile: Pick<TileState, 'running' | 'type'>): boolean {
  return tile.running && tile.type !== 'camera' && tile.type !== 'containers' && tile.type !== 'piggy';
}

/** Never closed from this list: Nod.ie (under any id: assistant.ts), and apps set to keep running when Sofa closes things. */
export function keepsRunning(app: AppIdentity & { keepOnClose?: boolean }): boolean {
  return isAssistant(app) || app.keepOnClose === true;
}

/**
 * Close now, or ask first? Asked at the moment of closing, for every window of the app: any
 * player Playing, or one whose status can't be read, needs the viewer's second OK.
 */
export function needsConfirmation(statuses: ('Playing' | 'Paused' | 'Stopped' | 'unknown' | 'none')[]): boolean {
  return statuses.some((s) => s === 'Playing' || s === 'unknown');
}

/**
 * The list, in Home's order. `playing` asks whether an app's player is Playing (only asked for
 * apps that are listed; a failure counts as not playing).
 */
export async function runningAppRows<A extends ClosableApp>(
  tiles: TileState[],
  get: (id: string) => A | undefined,
  playing: (app: A) => Promise<boolean>,
): Promise<RunningAppRow[]> {
  const rows: RunningAppRow[] = [];
  for (const tile of tiles) {
    const app = get(tile.id);
    if (!app || !listedForClosing(tile)) continue;
    rows.push({ id: app.id, name: app.name, playing: await playing(app).catch(() => false), closable: !keepsRunning(app) });
  }
  return rows;
}
