/**
 * "Pause what's playing, later resume exactly what Sofa paused": for voice (pause while Nod.ie
 * listens, resume after her answer unless she changed the screen). Not wired to anything yet.
 *
 * `hold()` pauses the app in front and remembers how it did so; `release()` resumes only that.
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
 * Nod.ie are never paused. release() does nothing if another app, another window or Home is in
 * front by then. hold() while already holding keeps the first hold; release() with nothing held
 * is a no-op; calls run one at a time, in order.
 *
 * Wiring, when voice needs it (index.ts already has all the pieces):
 *
 *   const mediaHold = new MediaHold({
 *     front: async () => {
 *       const windowId = launcherInFront() ? null : await wm.activeWindow();
 *       const app = await apps.appForWindow(windowId);
 *       return app && windowId ? { app, windowId } : null;
 *     },
 *     players: new GdbusMediaController(wm),
 *     sendKeys: sendKeysToApp,
 *     keyReport: pauseReportWatcher({ title: windowTitle }),
 *   });
 *   await mediaHold.hold();                               // Nod.ie starts listening
 *   await mediaHold.release({ resume: !screenChanged });  // she has answered
 */
import type { PlaybackController } from './mpris';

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
}

export interface MediaHoldDeps {
  /** The app that has the keyboard and its window; null on Home, in Sofa's own screens, or when unknown. */
  front: () => Promise<{ app: HoldApp; windowId: string } | null>;
  players: PlaybackController;
  /** Send a key to the window in front; false when it was dropped. */
  sendKeys: (key: string) => Promise<boolean>;
  /** Send the pause key (by calling `send`) and return the extension's answer to it: pauseReportWatcher. */
  keyReport: (windowId: string, send: () => Promise<boolean>) => Promise<{ sent: boolean; report: PauseReport }>;
  log?: (line: string) => void;
}

/** Exactly what a hold paused. */
export type HeldMedia =
  | { appId: string; windowId: string; route: 'mpris'; player: string }
  | { appId: string; windowId: string; route: 'key'; resumeKey: string };

export type HoldResult =
  | { held: true; media: HeldMedia }
  | { held: false; reason: 'nothing-in-front' | 'not-in-front' | 'nodie' | 'game' | 'no-player' | 'not-playing' };

export type ReleaseResult =
  | { resumed: true; media: HeldMedia }
  | { resumed: false; reason: 'nothing-held' | 'not-asked' | 'app-changed' | 'key-not-sent' | 'player-gone' | 'no-longer-paused' | 'did-not-resume' };

export class MediaHold {
  private current: HeldMedia | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: MediaHoldDeps) {}

  /** What is held now, if anything. */
  get held(): HeldMedia | null {
    return this.current;
  }

  /**
   * Pause the app in front and remember what was paused. With an app id, only if that app is the
   * one in front. Never rejects.
   */
  hold(target: string | 'foreground' = 'foreground'): Promise<HoldResult> {
    return this.inTurn(async () => {
      if (this.current) return { held: true, media: this.current };
      const result = await this.pause(target).catch((): HoldResult => ({ held: false, reason: 'not-playing' }));
      if (result.held) this.current = result.media;
      this.log(`Hold: ${result.held ? `paused ${result.media.appId} (${result.media.route})` : `nothing paused (${result.reason})`}`);
      return result;
    });
  }

  /**
   * End the hold. With `resume` (the default) play again what hold() paused, if the same app and
   * window are still in front and it is still paused. Either way the hold is forgotten. Never rejects.
   * For the key route `resumed` means the resume key was delivered: the extension decides.
   */
  release(options: { resume?: boolean } = {}): Promise<ReleaseResult> {
    return this.inTurn(async () => {
      const media = this.current;
      this.current = null;
      if (!media) return { resumed: false, reason: 'nothing-held' };
      const result = options.resume === false
        ? { resumed: false as const, reason: 'not-asked' as const }
        : await this.resume(media).catch((): ReleaseResult => ({ resumed: false, reason: 'did-not-resume' }));
      this.log(`Hold: ${result.resumed ? `resumed ${media.appId} (${media.route})` : `${media.appId} left paused (${result.reason})`}`);
      return result;
    });
  }

  private inTurn<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private log(line: string): void {
    (this.deps.log ?? console.log)(line);
  }

  private async pause(target: string): Promise<HoldResult> {
    const front = await this.deps.front();
    if (!front) return { held: false, reason: 'nothing-in-front' };
    const { app, windowId } = front;
    if (target !== 'foreground' && app.id !== target) return { held: false, reason: 'not-in-front' };
    if (app.id === 'nodie') return { held: false, reason: 'nodie' };
    if (app.group === 'games') return { held: false, reason: 'game' };
    if (app.type === 'camera') return { held: false, reason: 'no-player' };

    const { players } = this.deps;
    const player = await players.playerForWindow(windowId, { flatpakId: app.flatpak });
    const { pause: pauseKey, resume: resumeKey } = app.hotkeys;
    if (pauseKey && resumeKey) {
      const keyHold: HeldMedia = { appId: app.id, windowId, route: 'key', resumeKey };
      // Read first: if the extension's answer is missed, the player's own status can still show
      // that the key stopped it.
      const before = player ? await players.playbackStatus(player) : null;
      const { sent, report } = await this.deps.keyReport(windowId, () => this.deps.sendKeys(pauseKey));
      if (report === 'paused') return { held: true, media: keyHold };
      if (report === 'idle') return { held: false, reason: 'not-playing' };
      if (sent) {
        if (player && before === 'Playing' && await players.playbackStatus(player) === 'Paused') {
          this.log(`Hold: ${app.name} didn't answer the pause key, but its player went from Playing to Paused`);
          return { held: true, media: keyHold };
        }
        this.log(`Hold: ${app.name} didn't answer the pause key; trying its media player`);
      }
    }

    if (!player) return { held: false, reason: 'no-player' };
    if (!await players.pausePlayer(player)) return { held: false, reason: 'not-playing' };
    return { held: true, media: { appId: app.id, windowId, route: 'mpris', player } };
  }

  private async resume(media: HeldMedia): Promise<ReleaseResult> {
    const front = await this.deps.front();
    if (!front || front.app.id !== media.appId || front.windowId !== media.windowId) return { resumed: false, reason: 'app-changed' };
    if (media.route === 'key') {
      return await this.deps.sendKeys(media.resumeKey) ? { resumed: true, media } : { resumed: false, reason: 'key-not-sent' };
    }
    const status = await this.deps.players.playbackStatus(media.player);
    if (status === null) return { resumed: false, reason: 'player-gone' };
    if (status !== 'Paused') return { resumed: false, reason: 'no-longer-paused' };
    return await this.deps.players.playPlayer(media.player) ? { resumed: true, media } : { resumed: false, reason: 'did-not-resume' };
  }
}
