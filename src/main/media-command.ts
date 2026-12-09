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
 * With Home, one of Sofa's own screens or Nod.ie in front, it is the music left playing behind
 * (an app with `pauseWhenLeft = false`, kept-music.ts), by its player only: "pause" the first
 * one that is playing; "play" the first one the voice bar is holding, else the first playing
 * (already playing), else the first paused. In config order.
 *
 * Answers: "ok" (it is now paused, or playing), "no_base" (Home, one of Sofa's own screens or
 * nothing is in front, and no music behind for it), "invalid" (an app that can't be paused or
 * played: a game, a camera, Nod.ie with no music behind, or one with no player).
 */
import { keptPlayers } from './kept-music';
import type { MediaHold, MediaHoldDeps, ReleaseOutcome } from './media-hold';

export const MEDIA_ACTIONS = ['play', 'pause'] as const;
export type MediaAction = typeof MEDIA_ACTIONS[number];
export type MediaCommandResult = 'ok' | 'no_base' | 'invalid';

export interface MediaCommandDeps extends Pick<MediaHoldDeps, 'front' | 'players' | 'sendKeys' | 'keyReport' | 'background'> {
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

/** The music behind for this action, when nothing in front can take it (see the top of this file). */
async function musicBehind(action: MediaAction, deps: MediaCommandDeps): Promise<Target | null> {
  const candidates = await deps.background?.().catch((): Target[] => []) ?? [];
  const kept = await keptPlayers(candidates, deps.players);
  const held = kept.find((k) => isHeld(deps, k.target));
  const playing = kept.find((k) => k.status === 'Playing');
  if (action === 'pause') return (playing ?? held)?.target ?? null;
  return (held ?? playing ?? kept.find((k) => k.status === 'Paused'))?.target ?? null;
}

export async function mediaCommand(action: MediaAction, deps: MediaCommandDeps): Promise<MediaCommandResult> {
  const done = (result: MediaCommandResult, how: string): MediaCommandResult => {
    deps.log?.(`Media: ${action} ${result === 'ok' ? 'done' : 'not done'} (${how})`);
    return result;
  };
  try {
    const front = await deps.front();
    let target: Target | null = front;
    // Home, Sofa's own screens or Nod.ie in front: the music left playing behind, if any.
    const behind = !front || front.app.id === 'nodie';
    if (behind) target = await musicBehind(action, deps);
    if (!target) return front ? done('invalid', `${front.app.id} has no player`) : done('no_base', 'nothing in front');
    const { app, windowId } = target;
    // Never a game, a camera or Nod.ie herself: the same rule as the remote's player buttons.
    if (app.id === 'nodie' || app.group === 'games' || app.type === 'camera') return done('invalid', `${app.id} has no player`);

    const { players } = deps;
    const holding = isHeld(deps, target);
    const player = await players.playerForWindow(windowId, { flatpakId: app.flatpak });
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

    if (holding && resumedHere(await deps.hold!.release({ resume: true }), target)) return done('ok', `${app.id} hold resumed`);
    if (player && await players.playbackStatus(player) === 'Playing') return done('ok', `${app.id} already playing`);
    // The extension plays again what its own pause key stopped; what the viewer paused is the player's.
    const sent = keys ? await deps.sendKeys(resumeKey!).catch(() => false) : false;
    if (!player) return sent ? done('ok', `${app.id} key`) : done('invalid', `${app.id} has no player`);
    if (await players.playPlayer(player)) return done('ok', `${app.id} player`);
    if (await players.playbackStatus(player) === 'Playing') return done('ok', `${app.id} key`);
    // The key went and the extension decides (as in MediaHold): a page whose player doesn't say.
    return sent ? done('ok', `${app.id} key, unconfirmed`) : done('invalid', `${app.id} did not play`);
  } catch {
    return done('invalid', 'failed');
  }
}
