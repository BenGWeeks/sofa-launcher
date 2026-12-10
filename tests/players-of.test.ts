import { describe, expect, it } from 'vitest';
import { FakePlaybackController, GdbusMediaController, parseFlatpakInfo } from '../src/main/mpris';
import { FakeWindowManager } from '../src/main/windows';

/**
 * Close apps' "is it playing?" looks at every player of the app (PlayerFinder.playersOf), not
 * the first one a window matches: two Flatpak instances each have their own player, bound to
 * that instance, and a player whose owner can't be read is no telling.
 */
const JELLYFIN = 'org.jellyfin.JellyfinDesktop';
const P = (name: string) => `org.mpris.MediaPlayer2.${name}`;

function controller(players: Record<string, number | null>, tree: Record<number, number>, infos: Record<number, string> = {}, listFails = false) {
  const run = async (_file: string, args: string[]) => {
    const method = args[args.indexOf('--method') + 1];
    if (method === 'org.freedesktop.DBus.ListNames') {
      if (listFails) throw new Error('no bus');
      return `([${Object.keys(players).map((n) => `'${n}'`).join(', ')}],)`;
    }
    if (method === 'org.freedesktop.DBus.GetConnectionUnixProcessID') {
      const pid = players[args.at(-1)!];
      if (pid === null) throw new Error('owner gone');
      return `(uint32 ${pid},)`;
    }
    return '()';
  };
  return new GdbusMediaController(new FakeWindowManager(), run, (p) => tree[p] ?? null, async () => undefined, (pid) => infos[pid] ?? null);
}

const info = (app: string, instance: string) => `[Application]\nname=${app}\nruntime=runtime/org.freedesktop.Platform/x86_64/24.08\n\n[Instance]\ninstance-id=${instance}\napp-path=/app\n`;

describe('playersOf: every player of a Flatpak app, bound to its instance', () => {
  it('two instances with the same bus-name prefix: both players found, each with its instance (by .flatpak-info)', async () => {
    const ctl = controller(
      { [P('JellyfinDesktop.profile_a')]: 9101, [P('JellyfinDesktop.profile_b')]: 9201, [P('spotify')]: 7000 },
      {},
      { 9101: info(JELLYFIN, '111'), 9201: info(JELLYFIN, '222'), 7000: info('com.spotify.Client', '999') },
    );
    const found = await ctl.playersOf({ pids: [], flatpak: { id: JELLYFIN, instances: [{ instance: '111', pid: 4100 }, { instance: '222', pid: 4200 }] } });
    expect(found).toEqual([{ player: P('JellyfinDesktop.profile_a'), instance: '111' }, { player: P('JellyfinDesktop.profile_b'), instance: '222' }]);
  });

  it('by the instance’s process tree when the owner has no .flatpak-info to read; by bus name, with no instance, last', async () => {
    const ctl = controller(
      { [P('mpv.instance4105')]: 4105, [P('org.jellyfin.JellyfinDesktop')]: 8000, [P('vlc')]: 6000 },
      { 4105: 4102, 4102: 4100, 4100: 1, 8000: 1, 6000: 1 },
    );
    const found = await ctl.playersOf({ pids: [], flatpak: { id: JELLYFIN, instances: [{ instance: '111', pid: 4100, childPid: 4102 }] } });
    expect(found).toEqual([{ player: P('mpv.instance4105'), instance: '111' }, { player: P('org.jellyfin.JellyfinDesktop') }]);
  });

  it('an ordinary app: every player owned by one of its processes or below one, not only the first', async () => {
    const ctl = controller({ [P('chromium.instance110')]: 110, [P('chromium.instance120')]: 120, [P('other')]: 300 }, { 110: 100, 120: 100, 100: 1, 300: 1 });
    expect((await ctl.playersOf({ pids: [100] })).map((p) => p.player)).toEqual([P('chromium.instance110'), P('chromium.instance120')]);
  });

  it('no telling rejects: the bus can’t be listed, or any player’s owner can’t be read', async () => {
    await expect(controller({}, {}, {}, true).playersOf({ pids: [100] })).rejects.toThrow();
    await expect(controller({ [P('a')]: 110, [P('b')]: null }, { 110: 100 }).playersOf({ pids: [100] })).rejects.toThrow();
  });

  it('parseFlatpakInfo: the app id and the instance id', () => {
    expect(parseFlatpakInfo(info(JELLYFIN, '123'))).toEqual({ app: JELLYFIN, instance: '123' });
    expect(parseFlatpakInfo('[Application]\nname=x.y.Z\n')).toEqual({ app: 'x.y.Z', instance: null });
    expect(parseFlatpakInfo('')).toEqual({ app: null, instance: null });
  });

  it('the fake: per process and per instance, and it can fail', async () => {
    const fake = new FakePlaybackController();
    fake.ownedBy.set(100, ['p1']);
    fake.instancePlayers.set('111', ['p2']);
    expect(await fake.playersOf({ pids: [100], flatpak: { id: JELLYFIN, instances: [{ instance: '111', pid: 1 }] } })).toEqual([{ player: 'p1' }, { player: 'p2', instance: '111' }]);
    fake.scopeFails = true;
    await expect(fake.playersOf({ pids: [] })).rejects.toThrow();
  });
});
