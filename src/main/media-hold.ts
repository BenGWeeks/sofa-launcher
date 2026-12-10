/**
 * "Pause what's playing, later resume exactly what Sofa paused": for voice (pause while Nod.ie
 * listens, resume after her answer unless the screen changed). Used by voice-ask.ts (Record and
 * "Hey Nodie"), wired in index.ts (`mediaRoutes`).
 *
 * `hold()` pauses the app in front and remembers how it did so; `release()` resumes only that.
 * It also pauses music left playing behind (apps with `pauseWhenLeft = false`, kept-music.ts),
 * by its media player only, whatever is in front (an app, Nod.ie or Home), at the same time as
 * the app in front so it doesn't play into the start of listening. release() plays that again
 * only if the hold sent it Pause, only if it is Paused then, and only when asked to
 * (`resumeBehind`, which the voice bar sets by its own rule: voice-ask.ts).
 * Nothing is remembered, and so nothing is ever resumed, unless the pause is known to have
 * stopped something that was playing. Two routes:
 *
 * - key: apps with both `hotkeys.pause` and `hotkeys.resume` (Netflix, Prime Video). Sofa's
 *   browser extension pauses the page and says so in the window title ("[sofa:paused-…]", or
 *   "[sofa:idle-…]" when nothing was playing). If that answer is missed but the app's player
 *   went from Playing to Paused on the key, that counts too. The resume key plays again only what the extension
 *   itself paused, on the same page, and only if the viewer hasn't pressed Play since.
 * - mpris: everything else (YouTube, Jellyfin, …), and the fallback when the extension doesn't
 *   answer. The player must go Playing → Paused; release() sends Play only while it is still Paused.
 *
 * Unlike AppManager.pause (for apps being left) this pauses the app that is in front. Games and
 * Nod.ie are never paused. release() does not resume the app that was in front if another app,
 * another window or Home is in front by then (music behind needs no such check). Nothing at all
 * is played while the screen is locked: that is asked right before each Play.
 *
 * A hold has an owner (Record and "Hey Nodie", or an app's dictation). A second hold() by the same
 * one keeps the first. One by another takes it over: what is paused stays paused, whatever plays
 * by then is paused too, and the release() of the one before has nothing left to let go.
 * release() with nothing held is a no-op; calls run one at a time, in order.
 */
import { keepsPlaying, type AppWindow } from './kept-music';
import type { PlaybackController, SendOutcome } from './mpris';
import { MediaQueue } from './media-queue';

/**
 * What Sofa's browser extension puts at the front of the window title after its pause key:
 * "[sofa:paused-<token>]" when it stopped something, "[sofa:idle-<token>]" when nothing was
 * playing. The token is new for every key, so an answer still showing from an earlier pause
 * is not taken for this one.
 */
export const PAUSE_REPORT_RE = /\[sofa:(paused|idle)-([a-z0-9]+)\]/;

/** What the extension said after the pause key; null when it said nothing in time. */
export type PauseReport = 'paused' | 'idle' | null;

/**
 * Send the pause key to a web app and watch its window title briefly for the extension's answer.
 * The title is read first: only an answer that wasn't already there counts. `sent` is false when
 * the key was dropped (then nothing is watched).
 */
export function pauseReportWatcher(deps: {
  title: (windowId: string) => Promise<string>;
  sleep?: (ms: number) => Promise<void>;
  attempts?: number;
  intervalMs?: number;
}): (windowId: string, send: () => Promise<boolean>) => Promise<{ sent: boolean; report: PauseReport }> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const attempts = deps.attempts ?? 10;
  const intervalMs = deps.intervalMs ?? 80;
  const read = async (windowId: string) => (await deps.title(windowId).catch(() => '')).match(PAUSE_REPORT_RE);
  return async (windowId, send) => {
    const stale = (await read(windowId))?.[2];
    if (!await send().catch(() => false)) return { sent: false, report: null };
    for (let i = 0; i < attempts; i++) {
      await sleep(intervalMs);
      const answer = await read(windowId);
      if (answer && answer[2] !== stale) return { sent: true, report: answer[1] as 'paused' | 'idle' };
    }
    return { sent: true, report: null };
  };
}

/** The parts of a ResolvedApp that MediaHold reads. */
export interface HoldApp {
  id: string;
  name: string;
  type?: string;
  group?: 'games';
  flatpak?: string;
  hotkeys: Record<string, string>;
  /** false: music left playing behind other apps; the hold pauses it wherever it is. */
  pauseWhenLeft?: boolean;
}

export interface MediaHoldDeps {
  /** The app that has the keyboard and its window; null on Home, in Sofa's own screens, or when unknown. */
  front: () => Promise<{ app: HoldApp; windowId: string } | null>;
  players: PlaybackController;
  /** Send a key to the window in front; false when it was dropped. */
  sendKeys: (key: string) => Promise<boolean>;
  /** Send the pause key (by calling `send`) and return the extension's answer to it: pauseReportWatcher. */
  keyReport: (windowId: string, send: () => Promise<boolean>) => Promise<{ sent: boolean; report: PauseReport }>;
  /**
   * The running apps that keep playing when left (AppManager.keptWindows): their players are
   * paused too, wherever they are. Without it, only the app in front is.
   */
  background?: () => Promise<AppWindow<HoldApp>[]>;
  /** Locked, or no telling: nothing is played then. Asked right before each Play or resume key. */
  locked: () => Promise<boolean>;
  log?: (line: string) => void;
  /**
   * The queue the background rule's decisions run on (media-queue.ts): hold and release take
   * their turn there, so neither can act in the middle of a strip Play, a sweep or a Stop.
   * Without it, a queue of the hold's own.
   */
  queue?: MediaQueue;
}

/** Exactly what a hold paused. */
export type HeldMedia =
  | { appId: string; windowId: string; route: 'mpris'; player: string }
  | { appId: string; windowId: string; route: 'key'; resumeKey: string };

/** Music behind that a hold paused: always by its player. */
export type HeldBehind = Extract<HeldMedia, { route: 'mpris' }>;

/** What happened to the app in front; `behind`, when there was any, the music paused behind it. */
export type HoldResult = (
  | { held: true; media: HeldMedia }
  | { held: false; reason: 'nothing-in-front' | 'not-in-front' | 'nodie' | 'game' | 'no-player' | 'not-playing' }
) & { behind?: HeldBehind[] };

export type ReleaseResult =
  | { resumed: true; media: HeldMedia }
  | { resumed: false; reason: 'nothing-held' | 'not-asked' | 'app-changed' | 'key-not-sent' | 'player-gone' | 'no-longer-paused' | 'did-not-resume' | 'locked' | 'stopped' };

/** What release() did with the app that was in front; `behind`, each piece of music it had paused behind. */
export type ReleaseOutcome = ReleaseResult & { behind?: ReleaseResult[] };

export class MediaHold {
  private current: HeldMedia | null = null;
  private behind: HeldBehind[] = [];
  /** What the hold now in place answered, to answer again to a second hold(). */
  private holding: HoldResult | null = null;
  private owner = '';
  /**
   * Stopped by the viewer (Home's strip Stop), by app and by player: release() never plays these
   * again, whenever the hold that paused them began. The app is kept as well as the player, so
   * a player that comes back under a new name is covered. An explicit Play (the strip's, the
   * remote's on Home), opening the app, or leaving it playing again lets it go (allow).
   */
  private userStopped = new Map<string, Set<string>>();
  private stoppedPlayers = new Set<string>();
  /** Counts holds and forget()s: a player forgotten after the hold that paused it began is never resumed by it. */
  private epoch = 0;
  private heldAt = 0;
  private forgottenAt = new Map<string, number>();
  private readonly ownQueue = new MediaQueue();

  constructor(private readonly deps: MediaHoldDeps) {}

  /** What is held now in front, if anything. */
  get held(): HeldMedia | null {
    return this.current;
  }

  /** The music behind that is held now (paused by this hold). */
  get heldBehind(): readonly HeldBehind[] {
    return this.behind;
  }

  /**
   * Pause the app in front and remember what was paused; then, for the foreground hold, the music
   * playing behind it. With an app id, only that app, and only if it is the one in front. Never rejects.
   */
  hold(target: string | 'foreground' = 'foreground', owner = ''): Promise<HoldResult> {
    return this.inTurn(async () => {
      if (this.holding && this.owner === owner) return this.holding;
      this.owner = owner;
      if (!this.holding) this.heldAt = ++this.epoch;
      const front = await this.deps.front().then((f) => ({ f }), () => null);
      // Taken over from another owner: the app in front, if it is still there, and the music behind.
      const kept = this.current && front?.f?.windowId === this.current.windowId && front.f.app.id === this.current.appId ? this.current : null;
      const keptBehind = this.behind;
      // Both at once: the music doesn't wait for the app in front's pause key and its answer.
      const [inFront, paused] = await Promise.all([
        kept ? Promise.resolve<HoldResult>({ held: true, media: kept }) : front
          ? this.pause(target, front.f).catch((): HoldResult => ({ held: false, reason: 'not-playing' }))
          : Promise.resolve<HoldResult>({ held: false, reason: 'not-playing' }),
        target === 'foreground' ? this.pauseBehind(front?.f?.app.id) : Promise.resolve<HeldBehind[]>([]),
      ]);
      this.log(`Hold: ${inFront.held ? `paused ${inFront.media.appId} (${inFront.media.route})` : `nothing paused (${inFront.reason})`}`);
      for (const m of paused) this.log(`Hold: paused ${m.appId} behind (${m.route})`);
      const behind = [...keptBehind.filter((m) => !paused.some((p) => p.appId === m.appId)), ...paused];
      const result: HoldResult = behind.length ? { ...inFront, behind } : inFront;
      this.current = inFront.held ? inFront.media : null;
      this.behind = behind;
      this.holding = inFront.held || behind.length ? result : null;
      return result;
    });
  }

  /**
   * End the hold. With `resume` (the default) play again what hold() paused in front, if the
   * same app and window are still in front and it is still paused; with `resumeBehind` (default:
   * as `resume`) each piece of music behind that is Paused now. Either way the hold is
   * forgotten. Never rejects. For the key route `resumed` means the resume key was delivered:
   * the extension decides. With `owner`, only that one's hold; without, whoever's it is.
   */
  release(options: { resume?: boolean; resumeBehind?: boolean; owner?: string } = {}): Promise<ReleaseOutcome> {
    return this.inTurn(async () => {
      if (options.owner !== undefined && options.owner !== this.owner) return { resumed: false, reason: 'nothing-held' };
      const media = this.current;
      const behind = this.behind;
      this.current = null;
      this.behind = [];
      this.holding = null;
      const notAsked: ReleaseResult = { resumed: false, reason: 'not-asked' };
      let result: ReleaseResult = { resumed: false, reason: 'nothing-held' };
      if (media) {
        result = options.resume === false ? notAsked : await this.resume(media).catch((): ReleaseResult => ({ resumed: false, reason: 'did-not-resume' }));
        this.log(`Hold: ${result.resumed ? `resumed ${media.appId} (${media.route})` : `${media.appId} left paused (${result.reason})`}`);
      }
      if (!behind.length) return result;
      const resumedBehind: ReleaseResult[] = [];
      for (const m of behind) {
        const r = (options.resumeBehind ?? options.resume) === false ? notAsked : await this.resumePlayer(m).catch((): ReleaseResult => ({ resumed: false, reason: 'did-not-resume' }));
        this.log(`Hold: ${r.resumed ? `resumed ${m.appId} behind (${m.route})` : `${m.appId} left paused behind (${r.reason})`}`);
        resumedBehind.push(r);
      }
      return { ...result, behind: resumedBehind };
    });
  }

  /**
   * The viewer stopped this app (its player, if known). Synchronous: called by the strip's Stop
   * from inside the shared queue, right as its guard lets the Pause go.
   */
  stopped(appId: string, player?: string): void {
    const players = this.userStopped.get(appId) ?? new Set<string>();
    if (player) { players.add(player); this.stoppedPlayers.add(player); }
    this.userStopped.set(appId, players);
  }

  /** The viewer played or opened this app again: release() may resume it as before, under any player name it was stopped with. */
  allow(appId: string, player?: string): void {
    for (const p of this.userStopped.get(appId) ?? []) this.stoppedPlayers.delete(p);
    if (player) this.stoppedPlayers.delete(player);
    this.userStopped.delete(appId);
  }

  private isStopped(appId: string, player?: string): boolean {
    return this.userStopped.has(appId) || (!!player && this.stoppedPlayers.has(player));
  }

  /** Release may still play this player: not stopped, and not given up (forget) since the hold began. */
  private mayResume(appId: string, player?: string): boolean {
    return !this.isStopped(appId, player) && !(player && (this.forgottenAt.get(player) ?? 0) > this.heldAt);
  }

  /**
   * Give up what is held for this player: release() will not play it again. For music that a
   * strip Play or a replacement paused or took over (background-player.ts). Synchronous: it is
   * called from inside the shared queue, so no release can be half-way through meanwhile.
   */
  forget(player: string): void {
    this.forgottenAt.set(player, ++this.epoch);
    const behind = this.behind.filter((m) => m.player !== player);
    const front = this.current?.route === 'mpris' && this.current.player === player;
    if (behind.length === this.behind.length && !front) return;
    this.behind = behind;
    if (front) this.current = null;
    if (!this.current && !this.behind.length) this.holding = null;
    this.log(`Hold: ${player.replace(/^org\.mpris\.MediaPlayer2\./, '')} will not be resumed (stopped or replaced meanwhile)`);
  }

  private inTurn<T>(task: () => Promise<T>): Promise<T> {
    return (this.deps.queue ?? this.ownQueue).run(task);
  }

  private log(line: string): void {
    (this.deps.log ?? console.log)(line);
  }

  /**
   * Pause each kept app's player that is Playing (not the app in front: pause() has had it).
   * Music already paused is never held, so never resumed. Pause sent but not seen to take within
   * pausePlayer's wait is still held: release() plays it only if it is Paused by then.
   */
  private async pauseBehind(frontId: string | undefined): Promise<HeldBehind[]> {
    const { players } = this.deps;
    const candidates = await this.deps.background?.().catch((): AppWindow<HoldApp>[] => []) ?? [];
    const out: HeldBehind[] = [];
    for (const { app, windowId } of candidates) {
      if (!keepsPlaying(app) || app.id === frontId || out.some((m) => m.appId === app.id)) continue;
      const player = await players.playerForWindow(windowId, { flatpakId: app.flatpak }).catch(() => null);
      if (!player) continue;
      const outcome = await players.send(player, 'Pause', () => true).catch((): SendOutcome => 'unknown');
      if (outcome !== 'done' && outcome !== 'failed') continue; // not playing, or no telling: not held
      if (outcome === 'failed') this.log(`Hold: ${app.id} behind: Pause sent, not yet seen to take`);
      out.push({ appId: app.id, windowId, route: 'mpris', player });
    }
    return out;
  }

  private async pause(target: string, front: { app: HoldApp; windowId: string } | null): Promise<HoldResult> {
    if (!front) return { held: false, reason: 'nothing-in-front' };
    const { app, windowId } = front;
    if (target !== 'foreground' && app.id !== target) return { held: false, reason: 'not-in-front' };
    if (app.id === 'nodie') return { held: false, reason: 'nodie' };
    if (app.group === 'games') return { held: false, reason: 'game' };
    if (app.type === 'camera') return { held: false, reason: 'no-player' };

    const { players } = this.deps;
    // A bus that doesn't answer still leaves the app's own pause key to try.
    const player = await players.playerForWindow(windowId, { flatpakId: app.flatpak }).catch(() => null);
    const { pause: pauseKey, resume: resumeKey } = app.hotkeys;
    if (pauseKey && resumeKey) {
      const keyHold: HeldMedia = { appId: app.id, windowId, route: 'key', resumeKey };
      // Read first: if the extension's answer is missed, the player's own status can still show
      // that the key stopped it.
      const before = player ? await players.playbackStatus(player).catch(() => null) : null;
      const { sent, report } = await this.deps.keyReport(windowId, () => this.deps.sendKeys(pauseKey));
      if (report === 'paused') return { held: true, media: keyHold };
      if (report === 'idle') return { held: false, reason: 'not-playing' };
      if (sent) {
        if (player && before === 'Playing' && await players.playbackStatus(player).catch(() => null) === 'Paused') {
          this.log(`Hold: ${app.name} didn't answer the pause key, but its player went from Playing to Paused`);
          return { held: true, media: keyHold };
        }
        this.log(`Hold: ${app.name} didn't answer the pause key; trying its media player`);
      }
    }

    if (!player) return { held: false, reason: 'no-player' };
    if (await players.send(player, 'Pause', () => true) !== 'done') return { held: false, reason: 'not-playing' };
    return { held: true, media: { appId: app.id, windowId, route: 'mpris', player } };
  }

  private async resume(media: HeldMedia): Promise<ReleaseResult> {
    if (!this.mayResume(media.appId, media.route === 'mpris' ? media.player : undefined)) return { resumed: false, reason: 'stopped' };
    // Before the look at what is in front: the key goes to whatever that is.
    if (media.route === 'key' && await this.deps.locked().catch(() => true)) return { resumed: false, reason: 'locked' };
    const front = await this.deps.front();
    if (!front || front.app.id !== media.appId || front.windowId !== media.windowId) return { resumed: false, reason: 'app-changed' };
    if (media.route === 'key') {
      return await this.deps.sendKeys(media.resumeKey) ? { resumed: true, media } : { resumed: false, reason: 'key-not-sent' };
    }
    return this.resumePlayer(media);
  }

  /** Play a player the hold paused, only while it is still Paused (the viewer may have played or stopped it). */
  private async resumePlayer(media: HeldBehind): Promise<ReleaseResult> {
    // Asked again right before the Play: never a player the viewer stopped or another took over.
    const outcome = await this.deps.players.send(media.player, 'Play', () => this.mayResume(media.appId, media.player), this.deps.locked);
    switch (outcome) {
      case 'done': return { resumed: true, media };
      case 'unknown': return { resumed: false, reason: 'player-gone' };
      case 'not-paused': return { resumed: false, reason: 'no-longer-paused' };
      case 'locked': return { resumed: false, reason: 'locked' };
      case 'cancelled': return { resumed: false, reason: 'stopped' };
      default: return { resumed: false, reason: 'did-not-resume' };
    }
  }
}
