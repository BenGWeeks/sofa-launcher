/**
 * Music that keeps playing behind other apps, Nod.ie and Home: apps with `pauseWhenLeft = false`
 * (TIDAL and Spotify by default). Leaving them doesn't pause them (AppManager.pause), so the
 * voice hold, the remote's player buttons on Home and Nod.ie's "pause the music" have to find
 * them where they are: running, but not in front. Only their media player (MPRIS) is used, as
 * a key would go to the window in front instead.
 */
import type { PlaybackController, PlaybackStatus } from './mpris';

/** The parts of a ResolvedApp read here. */
export interface KeptApp {
  id: string;
  name: string;
  type?: string;
  group?: 'games';
  flatpak?: string;
  pauseWhenLeft?: boolean;
}

/** A running app and its window (the first one: the one AppManager.pause would have paused). */
export interface AppWindow<A extends KeptApp = KeptApp> {
  app: A;
  windowId: string;
}

/** Set to keep playing when left. Never Nod.ie, a game or a camera, whatever their config says. */
export function keepsPlaying(app: KeptApp): boolean {
  return app.pauseWhenLeft === false && app.id !== 'nodie' && app.group !== 'games' && app.type !== 'camera';
}

/** Each kept app's player and what it says it is doing (null: no player, or it doesn't say). Never rejects. */
export async function keptPlayers<A extends KeptApp>(
  candidates: AppWindow<A>[],
  players: Pick<PlaybackController, 'playerForWindow' | 'playbackStatus'>,
): Promise<{ target: AppWindow<A>; player: string | null; status: PlaybackStatus | null }[]> {
  const out: { target: AppWindow<A>; player: string | null; status: PlaybackStatus | null }[] = [];
  for (const target of candidates) {
    if (!keepsPlaying(target.app) || out.some((o) => o.target.app.id === target.app.id)) continue;
    const player = await players.playerForWindow(target.windowId, { flatpakId: target.app.flatpak }).catch(() => null);
    const status = player ? await players.playbackStatus(player).catch(() => null) : null;
    out.push({ target, player, status });
  }
  return out;
}

/**
 * Which window the remote's player buttons control on Home: the last app, unless it isn't
 * playing and a kept app is (the music you left on behind it); then that one. With nothing
 * playing anywhere, still the last app (Play resumes it). In the order given: first wins.
 */
export async function transportTarget<A extends KeptApp>(
  last: AppWindow<A> | null,
  candidates: AppWindow<A>[],
  players: Pick<PlaybackController, 'playerForWindow' | 'playbackStatus'>,
): Promise<AppWindow<A> | null> {
  if (last) {
    const player = await players.playerForWindow(last.windowId, { flatpakId: last.app.flatpak }).catch(() => null);
    if (player && await players.playbackStatus(player).catch(() => null) === 'Playing') return last;
  }
  const playing = (await keptPlayers(candidates.filter((c) => c.app.id !== last?.app.id), players)).find((k) => k.status === 'Playing');
  return playing?.target ?? last;
}
