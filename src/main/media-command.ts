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
 * Answers: "ok" (it is now paused, or playing), "no_base" (Home, one of Sofa's own screens or
 * nothing is in front), "invalid" (an app that can't be paused or played: a game, a camera,
 * Nod.ie, or one with no player).
 */
import type { MediaHold, MediaHoldDeps } from './media-hold';

export const MEDIA_ACTIONS = ['play', 'pause'] as const;
export type MediaAction = typeof MEDIA_ACTIONS[number];
export type MediaCommandResult = 'ok' | 'no_base' | 'invalid';

export interface MediaCommandDeps extends Pick<MediaHoldDeps, 'front' | 'players' | 'sendKeys' | 'keyReport'> {
  /** What the voice bar is holding paused, if anything. */
  hold?: Pick<MediaHold, 'held' | 'release'>;
  log?: (line: string) => void;
}

export async function mediaCommand(action: MediaAction, deps: MediaCommandDeps): Promise<MediaCommandResult> {
  const done = (result: MediaCommandResult, how: string): MediaCommandResult => {
    deps.log?.(`Media: ${action} ${result === 'ok' ? 'done' : 'not done'} (${how})`);
    return result;
  };
  try {
    const front = await deps.front();
    if (!front) return done('no_base', 'nothing in front');
    const { app, windowId } = front;
    // Never a game, a camera or Nod.ie herself: the same rule as the remote's player buttons.
    if (app.id === 'nodie' || app.group === 'games' || app.type === 'camera') return done('invalid', `${app.id} has no player`);

    const { players } = deps;
    const held = deps.hold?.held ?? null;
    const holding = !!held && held.appId === app.id && held.windowId === windowId;
    const player = await players.playerForWindow(windowId, { flatpakId: app.flatpak });
    const { pause: pauseKey, resume: resumeKey } = app.hotkeys;
    const keys = !!pauseKey && !!resumeKey;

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

    if (holding && (await deps.hold!.release({ resume: true })).resumed) return done('ok', `${app.id} hold resumed`);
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
