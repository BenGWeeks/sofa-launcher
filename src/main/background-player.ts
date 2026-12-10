/**
 * "Playing in the background": the one kept app (`pauseWhenLeft = false`, kept-music.ts) left
 * playing behind Home and other apps, shown on Home as a strip with Play/Pause, Stop and Open.
 *
 * The rule is "only one background item":
 *
 * - Leaving a kept app while its player is Playing (Home, or switching to another app) makes it
 *   the background item. Every other kept app still Playing behind it is then paused over MPRIS,
 *   with the pause confirmed (Playing → Paused, as media-hold.ts does). One that is already
 *   paused, and anything in front, is left alone. Games, Nod.ie and cameras are never kept
 *   (keepsPlaying), so never touched.
 * - Opening a kept app in front pauses nothing: only leaving it does.
 * - Leaving the background item while it is paused keeps it (the strip shows Play); leaving
 *   another kept app paused changes nothing.
 * - Stop (on the strip) pauses it and forgets it, so the strip goes. So does the app closing,
 *   losing its player, or no longer being kept (Menu → Keep playing when I leave: Off).
 *
 * Every decision is logged, one line each, never with a title. Calls run one at a time, in order.
 */
import { keepsPlaying, type AppWindow, type KeptApp } from './kept-music';
import type { PlaybackController, PlaybackStatus, PlayOutcome } from './mpris';
import type { BackgroundView, KeepPlayingState } from '@shared/types';

/**
 * Menu → "Keep playing when I leave" is offered for this app: it has its own `[[apps]]` entry
 * in config.toml (`configured`: not a detected Steam game or Roblox), and it is the kind of app
 * keepsPlaying() can ever apply to: a web or desktop app, not Nod.ie, a game or a camera.
 */
export function keepPlayingOffered(app: KeptApp | null | undefined, configured: boolean): boolean {
  return !!app && configured && app.id !== 'nodie' && app.group !== 'games' && (app.type === 'web' || app.type === 'desktop');
}

/** What the Menu shows for the app it is over: null when the toggle isn't offered. On: it keeps playing. */
export function keepPlayingState(app: KeptApp | null | undefined, configured: boolean): KeepPlayingState | null {
  return app && keepPlayingOffered(app, configured) ? { appId: app.id, on: keepsPlaying(app) } : null;
}

/** The MPRIS title and artist of a player (already cleaned for showing): null when it says nothing. */
export type PlayerDetails = (player: string) => Promise<{ title: string | null; artist: string | null } | null>;

export interface BackgroundPlayerDeps<A extends KeptApp> {
  players: PlaybackController;
  /** AppManager.keptWindows: the running kept apps and their first windows. */
  keptWindows: () => Promise<AppWindow<A>[]>;
  /** The ids of the apps in front (the app in front, both screens of screen-in-screen): never paused here. */
  inFront: () => string[];
  details?: PlayerDetails;
  /** Locked, or no telling: Play is not sent then. */
  locked: () => Promise<boolean>;
  log?: (line: string) => void;
  /** The strip's state changed (null: it goes). */
  changed?: (view: BackgroundView | null) => void;
}

interface Item {
  appId: string;
  name: string;
  windowId: string;
  player: string;
}

const STATE: Record<PlaybackStatus, BackgroundView['state']> = { Playing: 'playing', Paused: 'paused', Stopped: 'stopped' };

export class BackgroundPlayer<A extends KeptApp> {
  private item: Item | null = null;
  private shown: BackgroundView | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: BackgroundPlayerDeps<A>) {}

  /** The background item's app id, if there is one. */
  get appId(): string | null {
    return this.item?.appId ?? null;
  }

  /** What the strip shows now (as last read). */
  get view(): BackgroundView | null {
    return this.shown;
  }

  /** A kept app was left (AppManager.pause): the one-at-a-time rule. Never rejects. */
  left(app: A): Promise<void> {
    return this.inTurn(async () => {
      if (!keepsPlaying(app)) return;
      if (this.deps.inFront().includes(app.id)) return this.log(`${app.name} is in front again; not made the background item`);
      const windows = await this.deps.keptWindows().catch((): AppWindow<A>[] => []);
      const target = windows.find((w) => w.app.id === app.id);
      if (!target) return this.log(`${app.name} left, but it has no window; not made the background item`);
      const player = await this.deps.players.playerForWindow(target.windowId, { flatpakId: app.flatpak }).catch(() => null);
      const status = player ? await this.deps.players.playbackStatus(player).catch(() => null) : null;
      const mine = this.item?.appId === app.id;
      if (!player || status !== 'Playing') {
        const why = player ? (status ?? 'its player doesn’t say').toLowerCase() : 'no media player';
        if (mine && player) {
          this.item = { appId: app.id, name: app.name, windowId: target.windowId, player };
          this.log(`${app.name} left (${why}); still the background item`);
          await this.read();
        } else if (mine) {
          this.log(`${app.name} left (${why}); no longer the background item`);
          this.clear();
        } else this.log(`${app.name} left (${why}); not made the background item${this.item ? ` (${this.item.name} still is)` : ''}`);
        return;
      }
      const before = this.item;
      this.item = { appId: app.id, name: app.name, windowId: target.windowId, player };
      this.log(`${app.name} left playing: it is the background item${before && !mine ? ` (was ${before.name})` : ''}`);
      await this.pauseOthers(app.id, windows);
      await this.read();
    });
  }

  /** Read the item again (the strip's poll, and after Home is shown): forgets it when it is gone. Never rejects. */
  refresh(): Promise<BackgroundView | null> {
    return this.inTurn(() => this.read());
  }

  /** Play/Pause on the strip: pause it while Playing, play it while Paused. A message to show when nothing could be done. */
  toggle(): Promise<{ view: BackgroundView | null; message?: string }> {
    return this.inTurn(async () => {
      const view = await this.read();
      const item = this.item;
      if (!view || !item) return { view };
      const { players } = this.deps;
      if (view.state === 'playing') {
        const paused = await players.pausePlayer(item.player).catch(() => false);
        this.log(`${item.name} ${paused ? 'paused' : 'sent Pause, not yet seen to take'} (strip on Home)`);
        return { view: await this.read() };
      }
      if (view.state === 'stopped') {
        this.log(`${item.name} is stopped: the strip can’t play it (open it to choose something)`);
        return { view, message: `Open ${item.name} to choose something to play` };
      }
      const outcome: PlayOutcome = await players.playPlayer(item.player, this.deps.locked).catch((): PlayOutcome => 'failed');
      this.log(`${item.name} ${outcome === 'playing' ? 'playing again' : outcome === 'locked' ? 'not played: the screen is locked' : 'didn’t play'} (strip on Home)`);
      return outcome === 'playing' ? { view: await this.read() } : { view: await this.read(), message: outcome === 'locked' ? undefined : `${item.name} didn’t play` };
    });
  }

  /** Stop on the strip: pause it (if Playing) and stop it being the background item. Never rejects. */
  stop(): Promise<void> {
    return this.inTurn(async () => {
      const item = this.item;
      if (!item) return;
      const { players } = this.deps;
      const status = await players.playbackStatus(item.player).catch(() => null);
      if (status === 'Playing') {
        const paused = await players.pausePlayer(item.player).catch(() => false);
        this.log(`${item.name} stopped from Home: ${paused ? 'paused' : 'Pause sent, not yet seen to take'}; no longer the background item`);
      } else this.log(`${item.name} stopped from Home (${(status ?? 'no status').toLowerCase()}); no longer the background item`);
      this.clear();
    });
  }

  /** The app was closed (AppManager's onClosed): if it was the background item, the strip goes at once. Never rejects. */
  forget(appId: string): Promise<void> {
    return this.inTurn(async () => {
      if (this.item?.appId !== appId) return;
      this.log(`${this.item.name} was closed; no longer the background item`);
      this.clear();
    });
  }

  /** Pause every other kept app Playing behind the new background item (not one in front). */
  private async pauseOthers(itemId: string, windows: AppWindow<A>[]): Promise<void> {
    const { players } = this.deps;
    const front = this.deps.inFront();
    for (const { app, windowId } of windows) {
      if (app.id === itemId || !keepsPlaying(app)) continue;
      if (front.includes(app.id)) { this.log(`${app.name} is in front: left playing`); continue; }
      const player = await players.playerForWindow(windowId, { flatpakId: app.flatpak }).catch(() => null);
      const status = player ? await players.playbackStatus(player).catch(() => null) : null;
      if (!player || status !== 'Playing') {
        this.log(`${app.name} behind is not playing (${player ? (status ?? 'no status').toLowerCase() : 'no media player'}): left alone`);
        continue;
      }
      const paused = await players.pausePlayer(player).catch(() => false);
      this.log(`${app.name} behind ${paused ? 'paused' : 'sent Pause, not yet seen to take'}: only one background item`);
    }
  }

  /** The item's state now; forgets it when its app has gone, is no longer kept, or has lost its player. */
  private async read(): Promise<BackgroundView | null> {
    const item = this.item;
    if (!item) return this.show(null);
    const { players } = this.deps;
    const windows = await this.deps.keptWindows().catch((): AppWindow<A>[] => []);
    const target = windows.find((w) => w.app.id === item.appId);
    if (!target) {
      this.log(`${item.name} has closed or no longer keeps playing; no longer the background item`);
      return this.clear();
    }
    let status = await players.playbackStatus(item.player).catch(() => null);
    if (status === null || target.windowId !== item.windowId) {
      // A new window, or a player that went and came back (a new bus name): look it up again.
      const player = await players.playerForWindow(target.windowId, { flatpakId: target.app.flatpak }).catch(() => null);
      status = player ? await players.playbackStatus(player).catch(() => null) : null;
      if (!player || status === null) {
        this.log(`${item.name} has no media player now; no longer the background item`);
        return this.clear();
      }
      this.item = { ...item, windowId: target.windowId, player };
    }
    const details = await this.deps.details?.(this.item!.player).catch(() => null) ?? null;
    return this.show({ appId: item.appId, name: target.app.name, state: STATE[status], title: details?.title ?? null, artist: details?.artist ?? null });
  }

  private clear(): null {
    this.item = null;
    this.show(null);
    return null;
  }

  private show(view: BackgroundView | null): BackgroundView | null {
    if (JSON.stringify(view) !== JSON.stringify(this.shown)) {
      this.shown = view;
      try { this.deps.changed?.(view); } catch { /* the window may be gone */ }
    }
    return view;
  }

  private log(line: string): void {
    try { (this.deps.log ?? console.log)(`Background: ${line}`); } catch { /* logging must not break this */ }
  }

  private inTurn<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
