/**
 * "Pause" and "play" asked for over local control (`{"cmd":"media","action":"play"|"pause"}`):
 * the app in front, by the same two routes MediaHold uses (media-hold.ts) — the pause and resume
 * keys of Sofa's browser extension where an app has them (Netflix, Prime Video), its media
 * player (MPRIS) otherwise. In screen-in-screen "in front" is the window with the remote.
 *
 * Unlike a hold, nothing is remembered: this is what the viewer asked for, and it stands. If the
 * voice bar is holding what it paused when "play" arrives, that hold is let go with a resume,
 * so the bar has nothing left to undo.
 *
 * It is the music left playing behind instead (an app with `pauseWhenLeft = false`,
 * kept-music.ts), by its player only, when there is such music for the action and:
 * - Home, one of Sofa's own screens or Nod.ie is in front, or a game, a camera or an app with
 *   no player and no pause keys;
 * - "pause": the app in front says it is Paused or Stopped, and the music is playing;
 * - "play": the app in front says it is Stopped (nothing to play again), is not held by the
 *   voice bar, and the music is paused or held. An app in front that is playing keeps "play"
 *   ("already playing"): music started under it would be two soundtracks at once.
 * Which music: kept-music.ts pickMusic (in config order).
 *
 * Answers: "ok" (it is now paused, or playing), "no_base" (Home, one of Sofa's own screens or
 * nothing is in front, and no music behind), "invalid" (an app that can't be paused or played,
 * a game, a camera, Nod.ie or one with no player, with no music behind to take it instead),
 * "locked" (the screen was locked before "play" could be sent: nothing plays behind a lock).
 */
import { keptPlayers, pickMusic, type KeptPlayer } from './kept-music';
import type { MediaHold, MediaHoldDeps, ReleaseOutcome } from './media-hold';

export const MEDIA_ACTIONS = ['play', 'pause'] as const;
export type MediaAction = typeof MEDIA_ACTIONS[number];
export type MediaCommandResult = 'ok' | 'no_base' | 'invalid' | 'locked';

export interface MediaCommandDeps extends Pick<MediaHoldDeps, 'front' | 'players' | 'sendKeys' | 'keyReport' | 'background' | 'locked'> {
  /** What the voice bar is holding paused, if anything. */
  hold?: Pick<MediaHold, 'held' | 'release'> & Partial<Pick<MediaHold, 'heldBehind'>>;
  log?: (line: string) => void;
}

type Target = NonNullable<Awaited<ReturnType<MediaCommandDeps['front']>>>;

/** Is this app's window one the voice bar is holding paused (in front or behind)? */
function isHeld(deps: MediaCommandDeps, { app, windowId }: Target): boolean {
  return [deps.hold?.held ?? null, ...(deps.hold?.heldBehind ?? [])].some((m) => !!m && m.appId === app.id && m.windowId === windowId);
}

/** Did letting the hold go play this app again? */
function resumedHere(outcome: ReleaseOutcome, { app, windowId }: Target): boolean {
  return [outcome, ...(outcome.behind ?? [])].some((r) => r.resumed && r.media.appId === app.id && r.media.windowId === windowId);
}

/** The music behind this action would go to, if any (not the app in front). */
async function musicBehind(action: MediaAction, deps: MediaCommandDeps, frontId: string | undefined): Promise<KeptPlayer<Target['app']> | null> {
  const candidates = (await deps.background?.().catch((): Target[] => []) ?? []).filter((c) => c.app.id !== frontId);
  return pickMusic(action, await keptPlayers(candidates, deps.players), (t) => isHeld(deps, t));
}

/** Whether the music behind takes this action from the app in front (see the top of this file). */
async function musicTakesOver(action: MediaAction, deps: MediaCommandDeps, front: Target, music: KeptPlayer<Target['app']>): Promise<boolean> {
  const { app, windowId } = front;
  if (app.id === 'nodie' || app.group === 'games' || app.type === 'camera') return true;
  const player = await deps.players.playerForWindow(windowId, { flatpakId: app.flatpak }).catch(() => null);
  if (!player && !(app.hotkeys.pause && app.hotkeys.resume)) return true;
  if (isHeld(deps, front)) return false;
  const status = player ? await deps.players.playbackStatus(player).catch(() => null) : null;
  if (action === 'pause') return (status === 'Paused' || status === 'Stopped') && music.status === 'Playing';
  return status === 'Stopped' && (music.status === 'Paused' || isHeld(deps, music.target));
}

export async function mediaCommand(action: MediaAction, deps: MediaCommandDeps): Promise<MediaCommandResult> {
  const done = (result: MediaCommandResult, how: string): MediaCommandResult => {
    deps.log?.(`Media: ${action} ${result === 'ok' ? 'done' : 'not done'} (${how})`);
    return result;
  };
  try {
    const front = await deps.front();
    const music = await musicBehind(action, deps, front?.app.id);
    const behind = !!music && (!front || await musicTakesOver(action, deps, front, music));
    const target: Target | null = behind ? music!.target : front;
    if (!target) return done('no_base', 'nothing in front');
    const { app, windowId } = target;
    // Never a game, a camera or Nod.ie herself: the same rule as the remote's player buttons.
    if (app.id === 'nodie' || app.group === 'games' || app.type === 'camera') return done('invalid', `${app.id} has no player`);

    const { players } = deps;
    const holding = isHeld(deps, target);
    const player = await players.playerForWindow(windowId, { flatpakId: app.flatpak }).catch(() => null);
    const { pause: pauseKey, resume: resumeKey } = app.hotkeys;
    // Keys go to the window in front: never for music behind.
    const keys = !behind && !!pauseKey && !!resumeKey;

    if (action === 'pause') {
      // The voice bar paused it to listen: it is paused, and stays so (the caller tells the bar).
      if (holding) return done('ok', `${app.id} already held`);
      if (keys) {
        const before = player ? await players.playbackStatus(player) : null;
        const { sent, report } = await deps.keyReport(windowId, () => deps.sendKeys(pauseKey!));
        if (report) return done('ok', `${app.id} key, ${report}`);
        if (sent && player && before === 'Playing' && await players.playbackStatus(player) === 'Paused') return done('ok', `${app.id} key`);
      }
      if (!player) return done('invalid', `${app.id} has no player`);
      if (await players.pausePlayer(player)) return done('ok', `${app.id} player`);
      // Not playing to begin with is paused enough; a player that ignores Pause is not.
      const status = await players.playbackStatus(player);
      return status === 'Paused' || status === 'Stopped' ? done('ok', `${app.id} was not playing`) : done('invalid', `${app.id} did not pause`);
    }

    // Everything below takes a while, and the screen may be locked meanwhile: asked right before the
    // resume key here, and right before each Play by the player itself.
    if (holding) {
      const outcome = await deps.hold!.release({ resume: true });
      if ([outcome, ...(outcome.behind ?? [])].some((r) => !r.resumed && r.reason === 'locked')) return done('locked', 'hold not resumed');
      if (resumedHere(outcome, target)) return done('ok', `${app.id} hold resumed`);
    }
    if (player && await players.playbackStatus(player) === 'Playing') return done('ok', `${app.id} already playing`);
    // The extension plays again what its own pause key stopped; what the viewer paused is the player's.
    if (keys && await deps.locked().catch(() => true)) return done('locked', 'no key sent');
    const sent = keys ? await deps.sendKeys(resumeKey!).catch(() => false) : false;
    if (!player) return sent ? done('ok', `${app.id} key`) : done('invalid', `${app.id} has no player`);
    const played = await players.playPlayer(player, deps.locked);
    if (played === 'locked') return done('locked', 'no Play sent');
    if (played === 'playing') return done('ok', `${app.id} player`);
    if (await players.playbackStatus(player) === 'Playing') return done('ok', `${app.id} key`);
    // The key went and the extension decides (as in MediaHold): a page whose player doesn't say.
    return sent ? done('ok', `${app.id} key, unconfirmed`) : done('invalid', `${app.id} did not play`);
  } catch {
    return done('invalid', 'failed');
  }
}
