/**
 * Music that keeps playing behind other apps, Nod.ie and Home: apps with `pauseWhenLeft = false`
 * (TIDAL and Spotify by default). Leaving them doesn't pause them (AppManager.pause), so the
 * voice hold, the remote's player buttons on Home and Nod.ie's "pause the music" have to find
 * them where they are: running, but not in front. Only their media player (MPRIS) is used, as
 * a key would go to the window in front instead.
 */
import type { PlaybackController, PlaybackStatus } from './mpris';
import { isAssistant } from './assistant';

/** The parts of a ResolvedApp read here. */
export interface KeptApp {
  id: string;
  name: string;
  type?: string;
  group?: 'games';
  flatpak?: string;
  pauseWhenLeft?: boolean;
  /** Read to tell Nod.ie under another id (assistant.ts). */
  catalogue?: string;
  wmClass?: string;
  command?: string[];
}

/** A running app and its window (the first one: the one AppManager.pause would have paused). */
export interface AppWindow<A extends KeptApp = KeptApp> {
  app: A;
  windowId: string;
}

/** A kept app, its player and what that player says it is doing (null: no player, or it doesn't say). */
export interface KeptPlayer<A extends KeptApp = KeptApp> {
  target: AppWindow<A>;
  player: string | null;
  status: PlaybackStatus | null;
}

type Players = Pick<PlaybackController, 'playerForWindow' | 'playbackStatus'>;

/** Set to keep playing when left. Never Nod.ie (under any id: assistant.ts), a game or a camera, whatever their config says. */
export function keepsPlaying(app: KeptApp): boolean {
  return app.pauseWhenLeft === false && !isAssistant(app) && app.group !== 'games' && app.type !== 'camera';
}

/** Each kept app's player and status, in the order given, once per app. Never rejects. */
export async function keptPlayers<A extends KeptApp>(candidates: AppWindow<A>[], players: Players): Promise<KeptPlayer<A>[]> {
  const out: KeptPlayer<A>[] = [];
  for (const target of candidates) {
    if (!keepsPlaying(target.app) || out.some((o) => o.target.app.id === target.app.id)) continue;
    const player = await players.playerForWindow(target.windowId, { flatpakId: target.app.flatpak }).catch(() => null);
    const status = player ? await players.playbackStatus(player).catch(() => null) : null;
    out.push({ target, player, status });
  }
  return out;
}

/**
 * Which music a "pause" or "play" is for (media-command.ts): "pause" the first one playing,
 * else one `held` (paused by the voice bar), else one already paused (paused enough: "ok");
 * "play" one held, else the first playing (already playing), else the first paused.
 */
export function pickMusic<A extends KeptApp>(action: 'pause' | 'play', kept: KeptPlayer<A>[], held: (target: AppWindow<A>) => boolean): KeptPlayer<A> | null {
  const playing = kept.find((k) => k.status === 'Playing');
  const holding = kept.find((k) => held(k.target));
  const paused = kept.find((k) => k.status === 'Paused');
  return (action === 'pause' ? playing ?? holding ?? paused : holding ?? playing ?? paused) ?? null;
}

export interface MusicButtonsDeps<A extends KeptApp> {
  players: Players;
  appForWindow: (windowId: string | null) => Promise<A | null>;
  /** AppManager.keptWindows. */
  keptWindows: () => Promise<AppWindow<A>[]>;
  /** AppManager.switches: changes whenever an app is opened or made current. */
  switches: () => number;
  /** Every window of an app (minimised ones too): an app plays if any of its windows' players does. Without it, the one window given. */
  windowsOf?: (app: A) => Promise<string[]>;
}

/**
 * The remote's player buttons (Play/Pause, Stop, Next, Previous) on Home and with Nod.ie in
 * front: the music behind gets them when the last app isn't playing. In order:
 *
 * 1. the last app (or Nod.ie), when its player is Playing;
 * 2. else the first kept app that is Playing;
 * 3. else the kept app these buttons last went to, while it is still Paused and no app has been
 *    opened or switched to since: so a second Play/Pause plays again the music the first paused;
 * 4. else the last app (Play resumes it), as before.
 *
 * A kept app it picks is remembered; picking the last app forgets it.
 */
export class MusicButtons<A extends KeptApp> {
  private last: { appId: string; windowId: string; switches: number } | null = null;

  constructor(private readonly deps: MusicButtonsDeps<A>) {}

  /** The window to send a button to, given the one it would go to otherwise. `onHome`: Home is in front. Never rejects. */
  async windowFor(windowId: string | null, onHome: boolean): Promise<string | null> {
    try {
      const front = await this.deps.appForWindow(windowId).catch(() => null);
      if (!onHome && front?.id !== 'nodie') return windowId;
      const pick = await this.target(front && windowId ? { app: front, windowId } : null, await this.deps.keptWindows());
      return pick?.windowId ?? windowId;
    } catch {
      return windowId;
    }
  }

  /** Steps 1-4 above, for `last` (the app the button would go to) and the running kept apps. */
  async target(last: AppWindow<A> | null, candidates: AppWindow<A>[]): Promise<AppWindow<A> | null> {
    if (last) {
      const playing = await this.playingWindow(last);
      if (playing) return this.chose(playing, false);
    }
    const others = candidates.filter((c) => c.app.id !== last?.app.id);
    for (const c of others) {
      if (!keepsPlaying(c.app) || !this.deps.windowsOf) continue;
      const playing = await this.playingWindow(c);
      if (playing) return this.chose(playing, true);
    }
    const kept = await keptPlayers(others, this.deps.players);
    const playing = kept.find((k) => k.status === 'Playing');
    if (playing) return this.chose(playing.target, true);
    const remembered = this.last?.switches === this.deps.switches()
      ? kept.find((k) => k.target.app.id === this.last!.appId && k.target.windowId === this.last!.windowId && k.status === 'Paused')
      : undefined;
    if (remembered) return this.chose(remembered.target, true);
    return last ? this.chose(last, false) : (this.last = null);
  }

  /** The window of this app whose player plays (any of its windows, given windowsOf), or null. */
  private async playingWindow(target: AppWindow<A>): Promise<AppWindow<A> | null> {
    const { players } = this.deps;
    const windows = this.deps.windowsOf ? await this.deps.windowsOf(target.app).catch(() => [target.windowId]) : [target.windowId];
    for (const windowId of [target.windowId, ...windows.filter((w) => w !== target.windowId)]) {
      const player = await players.playerForWindow(windowId, { flatpakId: target.app.flatpak }).catch(() => null);
      if (player && await players.playbackStatus(player).catch(() => null) === 'Playing') return { app: target.app, windowId };
    }
    return null;
  }

  private chose(target: AppWindow<A>, music: boolean): AppWindow<A> {
    this.last = music ? { appId: target.app.id, windowId: target.windowId, switches: this.deps.switches() } : null;
    return target;
  }
}
