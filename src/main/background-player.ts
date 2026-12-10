/**
 * "Playing in the background": the one kept app (`pauseWhenLeft = false`, kept-music.ts) left
 * playing behind Home and other apps, shown on Home as a strip with Play/Pause, Stop and Open.
 *
 * The rule is "only one background item":
 *
 * - Leaving a kept app while its player is Playing (Home, or switching to another app) makes it
 *   the background item. Every other kept app still Playing behind it is first paused over
 *   MPRIS, confirmed. One that is already paused, one in front, and one whose own leave is newer
 *   (its decision follows) are left alone. Games, cameras and Nod.ie (under any id:
 *   assistant.ts) are never touched. If a pause fails, or a status can't be read, the old item
 *   stays, the new one isn't published, and a toast says so.
 * - Opening a kept app in front pauses nothing: only leaving it does.
 * - Leaving the background item while it is paused keeps it (the strip shows Play); leaving
 *   another kept app paused changes nothing.
 * - Stop (on the strip) pauses it and forgets it, so the strip goes; a pause that doesn't take,
 *   or a status that can't be read, keeps the strip. Stop beats the voice hold: the app is marked
 *   stopped there first (MediaHold.stopped), so no release plays it again.
 * - Play on the strip first pauses whatever else plays behind (kept apps, and the last app used).
 *
 * Every decision (leave, sweep, strip Play/Pause, Stop and Open, and the remote's Play/Pause on
 * Home: exclusive()) runs on one queue, one at a time, and carries Sofa's navigation generation
 * from when it was asked for. Every Pause and Play is sent through PlaybackController.send, whose
 * guard runs synchronously right before the D-Bus call, after the status read. The guards compare
 * players, not app ids: never pause a player of the app in front (that includes the app under an
 * open Menu), never send anything once the generation or what is in front has changed, and never
 * play unless still current and unlocked. A leave that was cancelled is decided again from what
 * is true now. Every decision is logged, one line each, never with a title.
 */
import { isAssistant } from './assistant';
import { keepsPlaying, type AppWindow, type KeptApp } from './kept-music';
import type { PlaybackController, PlaybackStatus, SendOutcome } from './mpris';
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

/** The parts of MediaHold used here. */
export interface HoldControl {
  /** Give up a pending resume of this player (one a committed sweep has paused). */
  forget(player: string): Promise<void> | void;
  /** The viewer stopped it: never resumed, whatever hold paused it. Synchronous. */
  stopped(appId: string, player?: string): void;
  /** The viewer played it again. */
  allow(appId: string, player?: string): void;
}

export interface BackgroundPlayerDeps<A extends KeptApp> {
  players: PlaybackController;
  /** AppManager.keptWindows: the running kept apps and their first windows. */
  keptWindows: () => Promise<AppWindow<A>[]>;
  /**
   * The ids of the apps in front: the app in front, the app under an open Menu, and both screens
   * of screen-in-screen unless Home covers them. Synchronous: it is compared right before a send.
   */
  inFront: () => string[];
  /** Every window of the apps in front (minimised ones too): their players are never paused. Rejects when they can't be found. */
  frontWindows: () => Promise<AppWindow<A>[]>;
  /** Every window of an app (minimised ones too): a sweep pauses each of their players. Without it, the window keptWindows gave. Rejects when they can't be listed. */
  windowsOf?: (app: A) => Promise<string[]>;
  /** AppManager.generation: changes with every open, Home, Menu and close. */
  generation: () => number;
  /** The last app used, when it is one that may be paused (not a game, a camera or Nod.ie): strip Play pauses it too. */
  lastApp?: () => Promise<AppWindow<A> | null>;
  hold?: HoldControl;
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

/** What a Pause came to; 'in-front': the player belongs to an app in front (two ids, one player), so it is never sent. */
type PauseOutcome = SendOutcome | 'in-front';

/** The remote's Play/Pause on Home, run inside exclusive(): what the player did. */
export type TransportOutcome = PauseOutcome | 'no-player';

/** What exclusive() hands its task: steps that run on the queue it already holds. */
export interface QueueOps<A extends KeptApp> {
  /** Play/Pause on this app's window: Pause while Playing, else Play while Paused, both guarded. */
  playPause(app: A, windowId: string, generation: number): Promise<TransportOutcome>;
}

/** A sweep: 'stale' when Sofa moved on before a Pause could be sent; else what failed and what it dealt with. */
type Sweep = 'stale' | { failed: string[]; swept: string[] };

const UNKNOWN = Symbol('unknown');
const STATE: Record<PlaybackStatus, BackgroundView['state']> = { Playing: 'playing', Paused: 'paused', Stopped: 'stopped' };
/** How many times a leave is decided again after Sofa moved on in the middle of it. */
const RETRIES = 2;

export class BackgroundPlayer<A extends KeptApp> {
  private item: Item | null = null;
  private shown: BackgroundView | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  /** A refresh waiting its turn: the 3-second poll joins it rather than queue another. */
  private pendingRefresh: Promise<BackgroundView | null> | null = null;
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

  /** Read the item again (the strip's poll, and after Home is shown). At most one waits its turn. Never rejects. */
  refresh(): Promise<BackgroundView | null> {
    if (this.pendingRefresh) return this.pendingRefresh;
    const run = this.inTurn(async () => {
      this.pendingRefresh = null;
      return this.read();
    });
    this.pendingRefresh = run;
    return run;
  }

  /** Run `task` on the queue (the remote's Play/Pause on Home): nothing else decides meanwhile. */
  exclusive<T>(task: (ops: QueueOps<A>) => Promise<T>): Promise<T> {
    return this.inTurn(() => task({ playPause: (app, windowId, generation) => this.playPause(app, windowId, generation) }));
  }

  /**
   * Open on the strip showing `appId`, pressed at `generation`: `open` runs (not awaited by the
   * queue) only if that is still the background item and Sofa hasn't moved on since.
   */
  open(appId: string, generation: number, open: () => Promise<unknown>): Promise<boolean> {
    return this.inTurn(async () => {
      if (this.item?.appId !== appId) { this.log(`strip showed ${appId}, which is no longer the background item: Open ignored`); return false; }
      if (this.deps.generation() !== generation) { this.log(`${this.item.name}: Open not done: Sofa moved on since it was pressed`); return false; }
      void open().catch(() => undefined);
      return true;
    });
  }

  /** Play/Pause on the strip showing `appId`: pause it while Playing; while Paused, pause what else plays, then play it. */
  toggle(appId: string, generation = this.deps.generation()): Promise<StripResult> {
    const seq = ++this.seq;
    return this.inTurn(async (): Promise<StripResult> => {
      const view = await this.read();
      const item = this.item;
      if (!view || !item || item.appId !== appId) return this.refused(appId, view);
      if (view.state === 'playing') {
        const outcome = await this.pause(item.player, generation);
        this.log(`${item.name} ${outcome === 'done' ? 'paused' : `not paused (${outcome})`} (strip on Home)`);
        if (outcome === 'cancelled' || outcome === 'in-front') return this.moved(item.name, 'Pause', view);
        return outcome === 'done' || outcome === 'not-playing' ? { view: await this.read() } : { view: await this.read(), message: `Couldn’t pause ${item.name}` };
      }
      if (view.state === 'stopped') {
        this.log(`${item.name} is stopped: the strip can’t play it (open it to choose something)`);
        return { view, message: `Open ${item.name} to choose something to play` };
      }
      // Stale or locked: found out before anything behind is paused for it.
      if (!this.unmoved(generation, appId)) return this.moved(item.name, 'Play', view);
      if (await this.deps.locked().catch(() => true)) { this.log(`${item.name} not played: the screen is locked`); return { view }; }
      // Only one plays behind: what else is playing (the remote may have resumed the last app) is paused first.
      const others = await this.deps.keptWindows().catch((): AppWindow<A>[] => []);
      const last = await this.deps.lastApp?.().catch(() => null) ?? null;
      const sweep = await this.sweep(item, [...others.filter((w) => keepsPlaying(w.app)), ...(last ? [last] : [])], generation, seq);
      if (sweep === 'stale') return this.moved(item.name, 'Play', view);
      if (sweep.failed.length) {
        this.log(`${item.name} not played: ${sweep.failed.join(', ')} could not be paused`);
        return { view, message: `Couldn’t pause ${sweep.failed.join(', ')}` };
      }
      await this.commit(sweep.swept);
      const key = this.frontKey();
      const outcome = await this.deps.players.send(item.player, 'Play', () => this.deps.generation() === generation && this.frontKey() === key && this.item?.appId === appId, this.deps.locked)
        .catch((): SendOutcome => 'unknown');
      this.log(`${item.name} ${outcome === 'done' ? 'playing again' : `not played (${outcome})`} (strip on Home)`);
      if (outcome === 'done') this.deps.hold?.allow(item.appId, item.player);
      if (outcome === 'cancelled') return this.moved(item.name, 'Play', await this.read());
      return { view: await this.read(), ...(outcome === 'done' || outcome === 'locked' ? {} : { message: `${item.name} didn’t play` }) };
    });
  }

  /**
   * Home is about to be shown over these apps (goHome, before it awaits anything): their leaves
   * follow. A leave already waiting treats them as left more recently, so it leaves them alone
   * for their own decision rather than pausing them first.
   */
  leaving(appIds: string[]): void {
    for (const id of appIds) this.leaves.set(id, ++this.seq);
  }

  /** Stop on the strip showing `appId`: pause it (if Playing) and stop it being the background item. Not confirmed: the strip stays. */
  stop(appId: string, generation = this.deps.generation()): Promise<StripResult> {
    ++this.seq;
    return this.inTurn(async (): Promise<StripResult> => {
      const item = this.item;
      if (!item || item.appId !== appId) return this.refused(appId, this.shown);
      // Before the status is read: a voice hold that starts from here on can't play it again.
      this.deps.hold?.stopped(item.appId, item.player);
      const outcome = await this.pause(item.player, generation);
      if (outcome === 'cancelled' || outcome === 'in-front') return this.moved(item.name, 'Pause', this.shown);
      if (outcome !== 'done' && outcome !== 'not-playing') {
        // Not confirmed (no telling, or it didn't take): the strip stays as it is.
        this.log(`${item.name}: Stop on Home, but it ${outcome === 'unknown' ? 'can’t be told whether it paused' : 'did not pause'}; still the background item`);
        return { view: this.shown, message: `Couldn’t pause ${item.name}` };
      }
      this.log(`${item.name} stopped from Home${outcome === 'done' ? ': paused' : ' (it was not playing)'}; no longer the background item`);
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
    const player = await this.lookup(target);
    if (player === UNKNOWN) return this.log(`${app.name} left, but its player can’t be found now (the session bus didn’t answer); nothing decided`);
    const status = player ? await this.deps.players.playbackStatus(player).catch(() => null) : null;
    const mine = this.item?.appId === app.id;
    if (!player || status !== 'Playing') {
      const why = player ? (status ?? 'its status can’t be read').toLowerCase() : 'no media player';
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
    const sweep = await this.sweep({ appId: app.id, player }, windows.filter((w) => keepsPlaying(w.app)), generation, seq);
    if (sweep === 'stale') {
      if (attempt >= RETRIES) return this.log(`${app.name}: Sofa kept moving on; nothing decided`);
      this.log(`${app.name}: Sofa moved on while deciding; deciding again`);
      return this.decideLeave(app, this.deps.generation(), seq, attempt + 1);
    }
    if (sweep.failed.length) {
      this.log(`${app.name} left playing, but ${sweep.failed.join(', ')} could not be paused: not made the background item${this.item ? ` (${this.item.name} still is)` : ''}`);
      this.deps.toast?.(`Couldn’t pause ${sweep.failed.join(', ')}`);
      return;
    }
    await this.commit(sweep.swept);
    // Playing again since any Stop: the viewer played it.
    this.deps.hold?.allow(app.id, player);
    const before = this.item;
    this.item = { appId: app.id, name: app.name, windowId: target.windowId, player };
    this.log(`${app.name} left playing: it is the background item${before && !mine ? ` (was ${before.name})` : ''}`);
    await this.read();
  }

  /**
   * Pause everything in `candidates` that is Playing, except the item being kept (its app or its
   * player), anything in front, and any app whose own leave is newer than `seq`. A status or a
   * player that can't be read is a failure, never "not playing". 'stale' as soon as a guard says no.
   */
  private async sweep(keep: { appId: string; player: string }, candidates: AppWindow<A>[], generation: number, seq: number): Promise<Sweep> {
    const failed: string[] = [];
    const swept: string[] = [];
    const seen = new Set([keep.appId]);
    for (const candidate of candidates) {
      const { app } = candidate;
      if (seen.has(app.id) || isAssistant(app) || app.group === 'games' || app.type === 'camera') continue;
      seen.add(app.id);
      if ((this.leaves.get(app.id) ?? 0) > seq) { this.log(`${app.name} was left more recently: its own decision follows`); continue; }
      if (this.deps.inFront().includes(app.id)) { this.log(`${app.name} is in front: left playing`); continue; }
      const players = await this.playersOf(candidate);
      if (players === UNKNOWN) { this.log(`${app.name} behind: its player can’t be found now`); failed.push(app.name); continue; }
      let failedHere = false;
      for (const player of players) {
        if (player === keep.player) continue;
        const outcome = await this.pause(player, generation);
        if (outcome === 'in-front') { this.log(`${app.name}: its player is the one in front: left playing`); continue; }
        if (outcome === 'cancelled') {
          this.log(`${app.name} not paused: Sofa moved on, or it is in front (an app opened, Home, Menu)`);
          return 'stale';
        }
        if (outcome === 'done') { this.log(`${app.name} behind paused: only one background item`); swept.push(player); }
        else if (outcome === 'not-playing') { this.log(`${app.name} behind is not playing: left alone`); swept.push(player); }
        else { this.log(`${app.name} behind ${outcome === 'unknown' ? 'can’t be told whether it plays' : 'did not pause'}`); failedHere = true; }
      }
      if (failedHere) failed.push(app.name);
    }
    return { failed, swept };
  }

  /** A committed sweep: the voice hold won't play again what it dealt with. */
  private async commit(swept: string[]): Promise<void> {
    for (const player of swept) {
      try { await this.deps.hold?.forget(player); } catch { /* best effort */ }
    }
  }

  /**
   * Send Pause to `player`, never to a player of the app in front. The players in front are
   * found first; the guard, called right before the D-Bus Pause, says no if the generation, what
   * is in front, or (so) its players may have changed since.
   */
  private async pause(player: string, generation: number): Promise<PauseOutcome> {
    const key = this.frontKey();
    const front = await this.frontPlayers();
    // Which players are in front can't be told: not sent, and not confirmed either.
    if (front === UNKNOWN) { this.log('the players in front can’t be found now: nothing paused'); return 'unknown'; }
    if (front.has(player)) return 'in-front';
    return this.deps.players.send(player, 'Pause', () => this.deps.generation() === generation && this.frontKey() === key && !front.has(player))
      .catch((): SendOutcome => 'unknown');
  }

  /** The remote's Play/Pause on Home, on the queue: guarded like the strip's own commands. */
  private async playPause(app: A, windowId: string, generation: number): Promise<TransportOutcome> {
    const player = await this.lookup({ app, windowId });
    if (player === UNKNOWN || !player) return 'no-player';
    const paused = await this.pause(player, generation);
    if (paused !== 'not-playing') { this.log(`remote Pause on Home: ${app.name} ${paused}`); return paused; }
    const key = this.frontKey();
    const played = await this.deps.players.send(player, 'Play', () => this.deps.generation() === generation && this.frontKey() === key, this.deps.locked)
      .catch((): SendOutcome => 'unknown');
    if (played === 'done') this.deps.hold?.allow(app.id, player);
    this.log(`remote Play on Home: ${app.name} ${played}`);
    return played;
  }

  private async frontPlayers(): Promise<Set<string> | typeof UNKNOWN> {
    const windows = await this.deps.frontWindows().catch(() => null);
    if (!windows) return UNKNOWN;
    const players = new Set<string>();
    for (const w of windows) {
      const player = await this.lookup(w);
      if (player === UNKNOWN) return UNKNOWN;
      if (player) players.add(player);
    }
    return players;
  }

  /** The players of every window of the app (one each, no repeats); UNKNOWN when a window or player can't be found. */
  private async playersOf(candidate: AppWindow<A>): Promise<string[] | typeof UNKNOWN> {
    const windows = this.deps.windowsOf ? await this.deps.windowsOf(candidate.app).catch(() => null) : [candidate.windowId];
    if (!windows) return UNKNOWN;
    const players = new Set<string>();
    for (const windowId of windows) {
      const player = await this.lookup({ app: candidate.app, windowId });
      if (player === UNKNOWN) return UNKNOWN;
      if (player) players.add(player);
    }
    return [...players];
  }

  private async lookup(w: AppWindow<A>): Promise<string | null | typeof UNKNOWN> {
    return this.deps.players.playerForWindow(w.windowId, { flatpakId: w.app.flatpak }).catch(() => UNKNOWN);
  }

  private frontKey(): string {
    return this.deps.inFront().join('\u0000');
  }

  /** Nothing has moved on since `generation`, and `appId` isn't in front. */
  private unmoved(generation: number, appId: string): boolean {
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

  /** The item's state now; forgets it when its app has gone, is no longer kept, or has lost its player. */
  private async read(): Promise<BackgroundView | null> {
    const item = this.item;
    if (!item) return this.show(null);
    const windows = await this.deps.keptWindows().catch((): AppWindow<A>[] => []);
    const target = windows.find((w) => w.app.id === item.appId);
    if (!target) {
      this.log(`${item.name} has closed or no longer keeps playing; no longer the background item`);
      return this.clear();
    }
    let status = await this.deps.players.playbackStatus(item.player).catch(() => null);
    if (status === null || target.windowId !== item.windowId) {
      // A new window, or a player that went and came back (a new bus name): look it up again.
      const player = await this.lookup(target);
      if (player === UNKNOWN) return this.shown; // the bus didn't answer: keep what is shown
      if (!player) {
        this.log(`${item.name} has no media player now; no longer the background item`);
        return this.clear();
      }
      this.item = { ...item, windowId: target.windowId, player };
      status = await this.deps.players.playbackStatus(player).catch(() => null);
      if (status === null) return this.shown; // there, but its status can't be read now: no telling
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
