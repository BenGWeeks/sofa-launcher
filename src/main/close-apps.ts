/**
 * Menu → "Close apps…": the apps Sofa considers running (the same running state as Home's dots,
 * AppManager.states), each with whether its player is Playing and whether it may be closed here.
 * Cameras, the Docker view and Lightning Piggy aren't apps with a window of their own to close,
 * so they are not listed. Nod.ie and apps with `keepOnClose` are listed but kept running. Each row
 * carries the snapshot it was listed with: a close is asked for that snapshot, never another.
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
 * The list, in Home's order. `look` gives each listed app's snapshot token (AppManager.resolveClose:
 * what a close of it would signal, now) and whether its player says Playing (a hint only: closing
 * always asks first). A failure lists it as not playing with no token, which no close matches.
 */
export async function runningAppRows<A extends ClosableApp>(
  tiles: TileState[],
  get: (id: string) => A | undefined,
  look: (app: A) => Promise<{ playing: boolean; token: string }>,
): Promise<RunningAppRow[]> {
  const rows: RunningAppRow[] = [];
  for (const tile of tiles) {
    const app = get(tile.id);
    if (!app || !listedForClosing(tile)) continue;
    const { playing, token } = await look(app).catch(() => ({ playing: false, token: '' }));
    rows.push({ id: app.id, name: app.name, playing, closable: !keepsRunning(app), token });
  }
  return rows;
}
