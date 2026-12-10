/**
 * "Playing in the background": the one kept app (`pauseWhenLeft = false`, kept-music.ts) left
 * playing behind Home and other apps, shown on Home as a strip with Play/Pause, Stop and Open.
 *
 * The rule is "only one background item":
 *
 * - Leaving a kept app while its player is Playing (Home, or switching to another app) makes it
 *   the background item. Every other kept app still Playing behind it is first paused over
 *   MPRIS, with the pause confirmed (Playing → Paused, as media-hold.ts does). One that is
 *   already paused, one in front, and one whose own leave is newer (its decision follows) are
 *   left alone. Games, cameras and Nod.ie (under any id: assistant.ts) are never kept, so never
 *   touched. If a pause fails, the old item stays, the new one isn't published, and a toast says so.
 * - Opening a kept app in front pauses nothing: only leaving it does.
 * - Leaving the background item while it is paused keeps it (the strip shows Play); leaving
 *   another kept app paused changes nothing.
 * - Stop (on the strip) pauses it and forgets it, so the strip goes; a pause that doesn't take
 *   keeps the strip. So does the app closing, losing its player, or no longer being kept.
 * - Play on the strip first pauses whatever else plays behind (kept apps, and the last app used).
 *
 * Every decision (leave, sweep, Play/Pause, Stop, Open) runs on one queue, one at a time, and
 * carries Sofa's navigation generation from when it was asked for. Right before each Pause or
 * Play the generation and what is in front are read again: if either changed, nothing is sent
 * (logged), and a leave is decided again from what is true now. Strip commands carry the app
 * the strip showed and are refused once that is no longer the background item. Stop and a
 * replacement also give up any resume the voice hold had pending for that player.
 * Every decision is logged, one line each, never with a title.
 */
import { isAssistant } from './assistant';
import { keepsPlaying, type AppWindow, type KeptApp } from './kept-music';
import type { PlaybackController, PlaybackStatus, PlayOutcome } from './mpris';
import type { BackgroundView, KeepPlayingState } from '@shared/types';

/**
 * Menu → "Keep playing when I leave" is offered for this app: it has its own `[[apps]]` entry
 * in config.toml (`configured`: not a detected Steam game or Roblox), and it is the kind of app
 * keepsPlaying() can ever apply to: a web or desktop app, not Nod.ie (under any id), a game or a camera.
 */
export function keepPlayingOffered(app: KeptApp | null | undefined, configured: boolean): boolean {
  return !!app && configured && !isAssistant(app) && app.group !== 'games' && (app.type === 'web' || app.type === 'desktop');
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
  /** The ids of the apps in front (the app in front; both screens of screen-in-screen, unless Home covers them). Never paused here. */
  inFront: () => string[];
  /** AppManager.generation: changes with every open, Home and close. */
  generation: () => number;
  /** The last app used, when it is one that may be paused (not a game, a camera or Nod.ie): strip Play pauses it too. */
  lastApp?: () => Promise<AppWindow<A> | null>;
  /** The voice hold (MediaHold.forget): a player stopped or replaced is not resumed when the answer ends. */
  hold?: { forget(player: string): Promise<void> | void };
  details?: PlayerDetails;
  /** Locked, or no telling: Play is not sent then. */
  locked: () => Promise<boolean>;
  log?: (line: string) => void;
  /** A pause that didn't take, during a leave (no one else is there to say it). */
  toast?: (text: string) => void;
  /** The strip's state changed (null: it goes). */
  changed?: (view: BackgroundView | null) => void;
}

interface Item {
  appId: string;
  name: string;
  windowId: string;
  player: string;
}

/** What a strip command came to: `message` for a toast; `stale` when the strip showed another app. */
export interface StripResult {
  view: BackgroundView | null;
  message?: string;
  stale?: boolean;
}

/** A sweep: 'stale' when Sofa moved on before a Pause could be sent; else the apps whose pause didn't take. */
type Sweep = 'stale' | { failed: string[] };

const STATE: Record<PlaybackStatus, BackgroundView['state']> = { Playing: 'playing', Paused: 'paused', Stopped: 'stopped' };
/** How many times a leave is decided again after Sofa moved on in the middle of it. */
const RETRIES = 2;

export class BackgroundPlayer<A extends KeptApp> {
  private item: Item | null = null;
  private shown: BackgroundView | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  /** Every leave and strip command takes the next number when asked for; per app, the number of its newest leave. */
  private seq = 0;
  private leaves = new Map<string, number>();

  constructor(private readonly deps: BackgroundPlayerDeps<A>) {}

  /** The background item's app id, if there is one. */
  get appId(): string | null {
    return this.item?.appId ?? null;
  }

  /** What the strip shows now (as last read). */
  get view(): BackgroundView | null {
    return this.shown;
  }

  /** A kept app was left (AppManager.pause), at that navigation generation. Never rejects. */
  left(app: A, generation = this.deps.generation()): Promise<void> {
    const seq = ++this.seq;
    this.leaves.set(app.id, seq);
    return this.inTurn(() => this.decideLeave(app, generation, seq, 0));
  }

  /** Read the item again (the strip's poll, and after Home is shown): forgets it when it is gone. Never rejects. */
  refresh(): Promise<BackgroundView | null> {
    return this.inTurn(() => this.read());
  }

  /** Is this still the background item (once everything asked for before has been decided)? */
  isCurrent(appId: string): Promise<boolean> {
    return this.inTurn(async () => this.item?.appId === appId);
  }

  /** Play/Pause on the strip showing `appId`: pause it while Playing; while Paused, pause what else plays, then play it. */
  toggle(appId: string, generation = this.deps.generation()): Promise<StripResult> {
    const seq = ++this.seq;
    return this.inTurn(async (): Promise<StripResult> => {
      const view = await this.read();
      const item = this.item;
      if (!view || !item || item.appId !== appId) return this.refused(appId, view);
      const { players } = this.deps;
      if (view.state === 'playing') {
        if (!this.current(generation, item.appId)) return this.moved(item.name, 'Pause', view);
        const paused = await players.pausePlayer(item.player).catch(() => false);
        this.log(`${item.name} ${paused ? 'paused' : 'did not pause'} (strip on Home)`);
        return paused ? { view: await this.read() } : { view: await this.read(), message: `Couldn’t pause ${item.name}` };
      }
      if (view.state === 'stopped') {
        this.log(`${item.name} is stopped: the strip can’t play it (open it to choose something)`);
        return { view, message: `Open ${item.name} to choose something to play` };
      }
      // Only one plays behind: what else is playing (the remote may have resumed the last app) is paused first.
      const others = await this.deps.keptWindows().catch((): AppWindow<A>[] => []);
      const last = await this.deps.lastApp?.().catch(() => null) ?? null;
      const sweep = await this.sweep(item.appId, [...others.filter((w) => keepsPlaying(w.app)), ...(last ? [last] : [])], generation, seq);
      if (sweep === 'stale') return this.moved(item.name, 'Play', view);
      if (sweep.failed.length) {
        this.log(`${item.name} not played: ${sweep.failed.join(', ')} still playing`);
        return { view, message: `Couldn’t pause ${sweep.failed.join(', ')}` };
      }
      if (!this.current(generation, item.appId)) return this.moved(item.name, 'Play', view);
      const outcome: PlayOutcome = await players.playPlayer(item.player, this.deps.locked).catch((): PlayOutcome => 'failed');
      this.log(`${item.name} ${outcome === 'playing' ? 'playing again' : outcome === 'locked' ? 'not played: the screen is locked' : 'didn’t play'} (strip on Home)`);
      return { view: await this.read(), ...(outcome === 'failed' ? { message: `${item.name} didn’t play` } : {}) };
    });
  }

  /** Stop on the strip showing `appId`: pause it (if Playing) and stop it being the background item. A pause that doesn't take keeps it. */
  stop(appId: string, generation = this.deps.generation()): Promise<StripResult> {
    ++this.seq;
    return this.inTurn(async (): Promise<StripResult> => {
      const item = this.item;
      if (!item || item.appId !== appId) return this.refused(appId, this.shown);
      const { players } = this.deps;
      // The voice hold must not play it again when the answer ends.
      await this.forgetHold(item.player);
      const status = await players.playbackStatus(item.player).catch(() => null);
      if (status === 'Playing') {
        if (!this.current(generation, item.appId)) return this.moved(item.name, 'Pause', this.shown);
        if (!await players.pausePlayer(item.player).catch(() => false)) {
          this.log(`${item.name}: Stop on Home, but it did not pause; still the background item`);
          return { view: await this.read(), message: `Couldn’t pause ${item.name}` };
        }
        this.log(`${item.name} stopped from Home: paused; no longer the background item`);
      } else this.log(`${item.name} stopped from Home (${(status ?? 'no status').toLowerCase()}); no longer the background item`);
      return { view: this.clear() };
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

  private async decideLeave(app: A, generation: number, seq: number, attempt: number): Promise<void> {
    if (!keepsPlaying(app)) return;
    if ((this.leaves.get(app.id) ?? 0) > seq) return this.log(`${app.name} was left again since: the newer leave decides`);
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
    const sweep = await this.sweep(app.id, windows.filter((w) => keepsPlaying(w.app)), generation, seq);
    if (sweep === 'stale') {
      if (attempt >= RETRIES) return this.log(`${app.name}: Sofa kept moving on; nothing decided`);
      this.log(`${app.name}: Sofa moved on while deciding; deciding again`);
      return this.decideLeave(app, this.deps.generation(), seq, attempt + 1);
    }
    if (sweep.failed.length) {
      this.log(`${app.name} left playing, but ${sweep.failed.join(', ')} did not pause: not made the background item${this.item ? ` (${this.item.name} still is)` : ''}`);
      this.deps.toast?.(`Couldn’t pause ${sweep.failed.join(', ')}`);
      return;
    }
    const before = this.item;
    this.item = { appId: app.id, name: app.name, windowId: target.windowId, player };
    this.log(`${app.name} left playing: it is the background item${before && !mine ? ` (was ${before.name})` : ''}`);
    await this.read();
  }

  /**
   * Pause everything in `candidates` that is Playing, except `keepId`, anything in front and any
   * app whose own leave is newer than `seq`. Kept apps only, unless a candidate was given as the
   * last app. Each player's pending voice resume is given up. Right before each Pause the
   * generation and what is in front are read again: 'stale' if either changed.
   */
  private async sweep(keepId: string, candidates: AppWindow<A>[], generation: number, seq: number): Promise<Sweep> {
    const { players } = this.deps;
    const failed: string[] = [];
    const seen = new Set([keepId]);
    for (const { app, windowId } of candidates) {
      if (seen.has(app.id) || isAssistant(app) || app.group === 'games' || app.type === 'camera') continue;
      seen.add(app.id);
      if ((this.leaves.get(app.id) ?? 0) > seq) { this.log(`${app.name} was left more recently: its own decision follows`); continue; }
      if (this.deps.inFront().includes(app.id)) { this.log(`${app.name} is in front: left playing`); continue; }
      const player = await players.playerForWindow(windowId, { flatpakId: app.flatpak }).catch(() => null);
      if (!player) continue;
      await this.forgetHold(player);
      const status = await players.playbackStatus(player).catch(() => null);
      if (status !== 'Playing') {
        this.log(`${app.name} behind is not playing (${(status ?? 'no status').toLowerCase()}): left alone`);
        continue;
      }
      if (!this.current(generation, app.id)) {
        this.log(`${app.name} not paused: Sofa moved on (an app opened, Home, or it came to the front)`);
        return 'stale';
      }
      if (await players.pausePlayer(player).catch(() => false)) this.log(`${app.name} behind paused: only one background item`);
      else {
        this.log(`${app.name} behind did not pause`);
        failed.push(app.name);
      }
    }
    return { failed };
  }

  /** Nothing has moved on since `generation`, and `appId` isn't in front. */
  private current(generation: number, appId: string): boolean {
    return this.deps.generation() === generation && !this.deps.inFront().includes(appId);
  }

  private moved(name: string, what: 'Pause' | 'Play', view: BackgroundView | null): StripResult {
    this.log(`${name}: ${what} not sent: Sofa moved on`);
    return { view };
  }

  private refused(appId: string, view: BackgroundView | null): StripResult {
    this.log(`strip showed ${appId}, which is no longer the background item: ignored`);
    return { view, stale: true };
  }

  private async forgetHold(player: string): Promise<void> {
    try { await this.deps.hold?.forget(player); } catch { /* the hold is best effort too */ }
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
