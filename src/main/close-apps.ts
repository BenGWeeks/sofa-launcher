/**
 * Menu → "Close apps…": the apps Sofa considers running (the same running state as Home's dots,
 * AppManager.states), each with whether its player is Playing (a hint) and its row token. Cameras,
 * the Docker view and Lightning Piggy aren't apps with a window of their own to close, and Nod.ie
 * (under any id) and apps with `keepOnClose` are never closed from here: none of them are listed.
 * A close is the panel's own Close app (AppManager.close), asked for twice on the same row, and
 * only while the id still launches what the row showed (its token, launch-identity.ts).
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
 * The list, in Home's order: running apps that may be closed here. `playing` asks whether an
 * app's player is Playing (a hint only; a failure counts as not playing); `token` is its row token.
 */
export async function runningAppRows<A extends ClosableApp>(
  tiles: TileState[],
  get: (id: string) => A | undefined,
  playing: (app: A) => Promise<boolean>,
  /** Asked at the same moment as its name is read (never after `playing`). */
  token: (app: A) => string,
): Promise<RunningAppRow[]> {
  const rows: RunningAppRow[] = [];
  for (const tile of tiles) {
    const app = get(tile.id);
    if (!app || !listedForClosing(tile) || keepsRunning(app)) continue;
    // Its name and token together, before anything is awaited: a row never names one app and confirms another.
    const row = { id: app.id, name: app.name, token: token(app) };
    rows.push({ ...row, playing: await playing(app).catch(() => false) });
  }
  return rows;
}
