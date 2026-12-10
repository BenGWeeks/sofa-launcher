import { describe, expect, it } from 'vitest';
import {
  busNameMatchesFlatpak, GdbusMediaController, isSameOrDescendant, parseBusNames, parseFlatpakPs, parentPidFromStat, parsePid, parsePlaybackStatus, parseStringProperty,
} from '../src/main/mpris';
import { FakeWindowManager } from '../src/main/windows';
import { mediaCommand } from '../src/main/media-command';
import { MediaHold, type HoldApp } from '../src/main/media-hold';

describe('gdbus output parsing', () => {
  it('reads bus names out of GVariant text', () => {
    const out = "(['org.freedesktop.DBus', 'org.mpris.MediaPlayer2.chromium.instance1234', ':1.42'],)\n";
    expect(parseBusNames(out)).toEqual(['org.freedesktop.DBus', 'org.mpris.MediaPlayer2.chromium.instance1234']); // unique names (:1.42) are dropped
  });
  it('reads a uint32 pid', () => {
    expect(parsePid('(uint32 4321,)\n')).toBe(4321);
    expect(parsePid('error')).toBeNull();
  });
  it('reads the parent pid from /proc/<pid>/stat even when the command name has spaces and parens', () => {
    expect(parentPidFromStat('4321 (msedge (renderer)) S 4000 4000 4000 0 -1 4194560 1 0')).toBe(4000);
    expect(parentPidFromStat('garbage')).toBeNull();
  });
});

describe('flatpak matching helpers', () => {
  it('matches bus names by flatpak id or its last segment', () => {
    expect(busNameMatchesFlatpak('org.mpris.MediaPlayer2.org.jellyfin.JellyfinDesktop', 'org.jellyfin.JellyfinDesktop')).toBe(true);
    expect(busNameMatchesFlatpak('org.mpris.MediaPlayer2.jellyfindesktop.instance12', 'org.jellyfin.JellyfinDesktop')).toBe(true);
    expect(busNameMatchesFlatpak('org.mpris.MediaPlayer2.chromium.instance1', 'org.jellyfin.JellyfinDesktop')).toBe(false);
    // Jellyfin Desktop 2.x: org.mpris.MediaPlayer2.JellyfinDesktop.profile_<profile id> (upstream src/mpris/MprisComponent.cpp).
    expect(busNameMatchesFlatpak('org.mpris.MediaPlayer2.JellyfinDesktop.profile_0123456789abcdef0123456789abcdef', 'org.jellyfin.JellyfinDesktop')).toBe(true);
  });
  it('reads host pids out of flatpak ps', () => {
    const out = 'org.jellyfin.JellyfinDesktop\t4000\t4001\norg.mozilla.firefox\t5000\t5001\n';
    expect(parseFlatpakPs(out, 'org.jellyfin.JellyfinDesktop')).toEqual([4000, 4001]);
    expect(parseFlatpakPs(out, 'org.other')).toEqual([]);
  });
  it('reads a string property', () => {
    expect(parseStringProperty("(<'org.jellyfin.JellyfinDesktop'>,)")).toBe('org.jellyfin.JellyfinDesktop');
    expect(parseStringProperty('error')).toBeNull();
  });
});

describe('isSameOrDescendant', () => {
  const tree: Record<number, number> = { 50: 40, 40: 30, 30: 1 };
  const ppid = (p: number) => tree[p] ?? null;
  it('matches the pid itself and its ancestors', () => {
    expect(isSameOrDescendant(30, 30, ppid)).toBe(true);
    expect(isSameOrDescendant(50, 30, ppid)).toBe(true);
    expect(isSameOrDescendant(30, 50, ppid)).toBe(false);
    expect(isSameOrDescendant(50, 99, ppid)).toBe(false);
  });
  it('gives up on a cyclic or very deep chain', () => {
    expect(isSameOrDescendant(5, 6, () => 5)).toBe(false);
  });
});

describe('GdbusMediaController', () => {
  function setup(players: Record<string, number>, tree: Record<number, number>, extra: { desktopEntry?: Record<string, string>; flatpakPs?: string } = {}) {
    const wm = new FakeWindowManager();
    const calls: string[][] = [];
    const run = async (file: string, args: string[]) => {
      calls.push([file, ...args]);
      if (file === 'flatpak') return extra.flatpakPs ?? '';
      const method = args[args.indexOf('--method') + 1];
      if (method === 'org.freedesktop.DBus.ListNames') return `([${Object.keys(players).map((n) => `'${n}'`).join(', ')}],)`;
      if (method === 'org.freedesktop.DBus.GetConnectionUnixProcessID') return `(uint32 ${players[args.at(-1)!]},)`;
      if (method === 'org.freedesktop.DBus.Properties.Get') {
        const dest = args[args.indexOf('--dest') + 1]!;
        return extra.desktopEntry?.[dest] ? `(<'${extra.desktopEntry[dest]}'>,)` : '()';
      }
      return '()';
    };
    const ctl = new GdbusMediaController(wm, run, (p) => tree[p] ?? null);
    return { wm, ctl, calls };
  }

  it('pauses the player whose process is a child of the window process', async () => {
    const { wm, ctl, calls } = setup(
      { 'org.mpris.MediaPlayer2.chromium.instance100': 110, 'org.mpris.MediaPlayer2.jellyfin': 200, 'org.kde.Other': 1 },
      { 110: 100, 100: 1, 200: 1 },
    );
    wm.pids.set('7', 100);
    expect((await ctl.pauseWindow('7')).paused).toBe(true);
    const pause = calls.find((c) => c.includes('org.mpris.MediaPlayer2.Player.Pause'))!;
    expect(pause).toContain('org.mpris.MediaPlayer2.chromium.instance100');
    expect(calls.filter((c) => c.includes('org.mpris.MediaPlayer2.Player.Pause'))).toHaveLength(1);
  });

  it('routes transport only to the selected window, leaving other players untouched', async () => {
    const { wm, ctl, calls } = setup({ 'org.mpris.MediaPlayer2.youtube': 200, 'org.mpris.MediaPlayer2.tidal': 100 }, {100:1,200:1});
    wm.pids.set('7',100);
    for (const command of ['PlayPause','Stop','Next','Previous'] as const) expect(await ctl.controlWindow('7',command)).toBe(true);
    const transport = calls.filter(c => c.some(arg => /^org.mpris.MediaPlayer2.Player./.test(arg)));
    expect(transport).toHaveLength(4);
    expect(transport.every(c => c.includes('org.mpris.MediaPlayer2.tidal'))).toBe(true);
  });

  it('pauses nothing when no player matches, and swallows failures', async () => {
    const { wm, ctl, calls } = setup({ 'org.mpris.MediaPlayer2.jellyfin': 200 }, { 200: 1 });
    wm.pids.set('7', 100);
    expect((await ctl.pauseWindow('7')).paused).toBe(false);
    expect(calls.some((c) => c.includes('org.mpris.MediaPlayer2.Player.Pause'))).toBe(false);
    const failing = new GdbusMediaController(wm, async () => { throw new Error('no bus'); });
    expect((await failing.pauseWindow('7')).paused).toBe(false);
  });

  it('matches flatpak apps by DesktopEntry when the bus name gives nothing away', async () => {
    const { wm, ctl, calls } = setup(
      { 'org.mpris.MediaPlayer2.mpv': 7777, 'org.mpris.MediaPlayer2.chromium.instance1': 100 },
      {},
      { desktopEntry: { 'org.mpris.MediaPlayer2.mpv': 'org.jellyfin.JellyfinDesktop' } },
    );
    wm.pids.set('9', 1); // the window pid is useless for a flatpak app
    expect((await ctl.pauseWindow('9', { flatpakId: 'org.jellyfin.JellyfinDesktop' })).paused).toBe(true);
    expect(calls.find((c) => c.includes('org.mpris.MediaPlayer2.Player.Pause'))).toContain('org.mpris.MediaPlayer2.mpv');
  });

  it('falls back to flatpak ps host pids', async () => {
    const { ctl, calls } = setup(
      { 'org.mpris.MediaPlayer2.mpv': 4010 },
      { 4010: 4001, 4001: 4000, 4000: 1 },
      { flatpakPs: 'org.jellyfin.JellyfinDesktop\t4000\t4001\n' },
    );
    expect((await ctl.pauseWindow('9', { flatpakId: 'org.jellyfin.JellyfinDesktop' })).paused).toBe(true);
    expect(calls.some((c) => c[0] === 'flatpak' && c.includes('ps'))).toBe(true);
    expect((await ctl.pauseWindow('9', { flatpakId: 'org.other.App' })).paused).toBe(false);
  });

  it('does nothing for a window without a pid, and nothing at all when no player is on the bus', async () => {
    const { ctl, calls } = setup({ 'org.mpris.MediaPlayer2.x': 5 }, { 5: 1 });
    expect((await ctl.pauseWindow('404')).paused).toBe(false);
    expect(calls.some((c) => c.includes('org.mpris.MediaPlayer2.Player.Pause'))).toBe(false);
    const empty = setup({}, {});
    expect((await empty.ctl.pauseWindow('404')).paused).toBe(false);
    expect(empty.calls).toHaveLength(1); // just ListNames
  });
});

describe('pause navigation guard', () => {
  it('rechecks permission after asynchronous player discovery, immediately before Pause', async () => {
    const wm = new FakeWindowManager();
    wm.pids.set('7', 100);
    let allowed = true;
    const calls: string[][] = [];
    const ctl = new GdbusMediaController(wm, async (_file, args) => {
      calls.push(args);
      if (args.includes('org.freedesktop.DBus.ListNames')) return "(['org.mpris.MediaPlayer2.test'],)";
      if (args.includes('org.freedesktop.DBus.GetConnectionUnixProcessID')) {
        allowed = false; // user returned to this player during the D-Bus lookup
        return '(uint32 100,)';
      }
      return '()';
    });
    expect((await ctl.pauseWindow('7', { shouldPause: () => allowed })).paused).toBe(false);
    expect(calls.some((args) => args.includes('org.mpris.MediaPlayer2.Player.Pause'))).toBe(false);
  });
});

describe('verified pause and play of one player', () => {
  const PLAYER = 'org.mpris.MediaPlayer2.chromium.instance100';
  /** A gdbus stand-in with one player whose status changes `lag` status reads after a command (never, if it ignores them). */
  function setup(initial: string | null, { lag = 0, ignores = false } = {}) {
    const wm = new FakeWindowManager();
    wm.pids.set('7', 100);
    const state = { status: initial, pending: null as { status: string; reads: number } | null, commands: [] as string[], sleeps: 0 };
    const run = async (_file: string, args: string[]) => {
      const method = args[args.indexOf('--method') + 1]!;
      if (method === 'org.freedesktop.DBus.ListNames') return `(['${PLAYER}'],)`;
      if (method === 'org.freedesktop.DBus.GetConnectionUnixProcessID') return '(uint32 110,)';
      if (method === 'org.freedesktop.DBus.Properties.Get' && args.at(-1) === 'PlaybackStatus') {
        if (state.pending && state.pending.reads-- <= 0) { state.status = state.pending.status; state.pending = null; }
        if (state.status === null) throw new Error('no such name');
        return `(<'${state.status}'>,)`;
      }
      const command = method.replace('org.mpris.MediaPlayer2.Player.', '');
      state.commands.push(command);
      if (!ignores) state.pending = { status: command === 'Pause' ? 'Paused' : 'Playing', reads: lag };
      return '()';
    };
    const ctl = new GdbusMediaController(wm, run, (p) => ({ 110: 100, 100: 1 } as Record<number, number>)[p] ?? null, async () => { state.sleeps++; });
    return { ctl, state };
  }

  it('parses PlaybackStatus', () => {
    expect(parsePlaybackStatus("(<'Playing'>,)")).toBe('Playing');
    expect(parsePlaybackStatus("(<'Paused'>,)")).toBe('Paused');
    expect(parsePlaybackStatus("(<'Buffering'>,)")).toBeNull();
    expect(parsePlaybackStatus('')).toBeNull();
  });

  it('finds the window\'s player and reads its status', async () => {
    const { ctl } = setup('Playing');
    expect(await ctl.playerForWindow('7')).toBe(PLAYER);
    // A window whose process can't be read: no telling (never "no player").
    await expect(ctl.playerForWindow('8')).rejects.toThrow();
    expect(await ctl.playbackStatus(PLAYER)).toBe('Playing');
    expect(await ctl.playbackStatus('org.example.NotAPlayer')).toBeNull();
  });

  it('a player whose owner process can’t be read is no telling, never "no matching player"', async () => {
    const wm = new FakeWindowManager();
    wm.pids.set('7', 100);
    const run = async (_file: string, args: string[]) => {
      const method = args[args.indexOf('--method') + 1]!;
      if (method === 'org.freedesktop.DBus.ListNames') return `(['${PLAYER}'],)`;
      if (method === 'org.freedesktop.DBus.GetConnectionUnixProcessID') throw new Error('name has no owner');
      return '()';
    };
    const ctl = new GdbusMediaController(wm, run, () => null, async () => undefined);
    await expect(ctl.playerForWindow('7')).rejects.toThrow();
  });

  it('send asks the guard before anything else: stale changes nothing, whatever the status', async () => {
    const { ctl, state } = setup('Paused');
    expect(await ctl.send(PLAYER, 'Pause', () => false)).toBe('cancelled');
    let asked = 0;
    expect(await ctl.send(PLAYER, 'Pause', () => { asked++; return true; })).toBe('not-playing');
    expect(asked).toBe(1);
    // Play: the guard is asked again after the lock, right before the call.
    let calls = 0;
    expect(await ctl.send(PLAYER, 'Play', () => ++calls < 2, async () => false)).toBe('cancelled');
    expect(state.commands).toEqual([]);
    expect(await ctl.send(PLAYER, 'Play', () => true, async () => false)).toBe('done');
    expect(state.commands).toEqual(['Play']);
  });

  it('pausePlayer is true only for Playing → Paused, re-reading the status until it changes', async () => {
    const slow = setup('Playing', { lag: 2 });
    expect(await slow.ctl.pausePlayer(PLAYER)).toBe(true);
    expect(slow.state.commands).toEqual(['Pause']);
    expect(slow.state.sleeps).toBe(3);
    const already = setup('Paused');
    expect(await already.ctl.pausePlayer(PLAYER)).toBe(false);
    expect(already.state.commands).toEqual([]);   // nothing was playing: nothing is sent
    const deaf = setup('Playing', { ignores: true });
    expect(await deaf.ctl.pausePlayer(PLAYER)).toBe(false);   // sent, but it kept playing
    expect(deaf.state.commands).toEqual(['Pause']);
  });

  it('playPlayer sends Play only to a paused player, and confirms it', async () => {
    const paused = setup('Paused');
    expect(await paused.ctl.playPlayer(PLAYER, async () => false)).toBe('playing');
    expect(paused.state.commands).toEqual(['Play']);
    for (const status of ['Stopped', 'Playing', null]) {
      const other = setup(status);
      expect(await other.ctl.playPlayer(PLAYER, async () => false)).toBe('failed');
      expect(other.state.commands).toEqual([]);
    }
    const deaf = setup('Paused', { ignores: true });
    expect(await deaf.ctl.playPlayer(PLAYER, async () => false)).toBe('failed');
  });

  it('playPlayer sends nothing behind a lock, or when that cannot be told', async () => {
    for (const locked of [async () => true, async () => { throw new Error('no logind'); }]) {
      const { ctl, state } = setup('Paused');
      expect(await ctl.playPlayer(PLAYER, locked)).toBe('locked');
      expect(state.commands).toEqual([]);
    }
  });

  /** The real controller with one player in front, and all that is sent to it. */
  function player(status: string) {
    const screen = { locked: false };
    const commands: string[] = [];
    /** The screen locks while the player takes its time over this many-th PlaybackStatus from now. */
    let lockAt = 0;
    const run = async (_file: string, args: string[]) => {
      const method = args[args.indexOf('--method') + 1]!;
      if (method === 'org.freedesktop.DBus.ListNames') return `(['${PLAYER}'],)`;
      if (method === 'org.freedesktop.DBus.GetConnectionUnixProcessID') return '(uint32 100,)';
      if (method === 'org.freedesktop.DBus.Properties.Get') {
        if (args.at(-1) !== 'PlaybackStatus') return '()';
        const answer = `(<'${status}'>,)`;
        if (lockAt > 0 && --lockAt === 0) { await new Promise((resolve) => setTimeout(resolve, 5)); screen.locked = true; }
        return answer;
      }
      commands.push(method.split('.').at(-1)!);
      status = commands.at(-1) === 'Pause' ? 'Paused' : 'Playing';
      return '()';
    };
    const players = new GdbusMediaController({ pidOf: async () => 100 }, run, () => null, async () => undefined);
    const app: HoldApp = { id: 'youtube', name: 'YouTube', type: 'web', hotkeys: {} };
    const routes = {
      players, locked: async () => screen.locked, front: async () => ({ app, windowId: '7' }), sendKeys: async () => false, keyReport: async () => ({ sent: false, report: null }), log: () => undefined,
    };
    return { commands, routes, lockDuring: (read: number) => { lockAt = read; } };
  }
  it('a lock during the very last look at the player counts, for a hold and for "play" from Nod.ie alike', async () => {
    // "play" looks at the player for itself first (1), and playPlayer looks once more (2). The
    // hold's release looks once (1: send), then asks the lock right before Play; a lock during the
    // re-read after Play (2) comes too late to count. Never: 0.
    for (const read of [0, 1, 2]) {
      const held = player('Playing');
      const hold = new MediaHold(held.routes);
      expect(await hold.hold()).toMatchObject({ held: true });
      held.lockDuring(read);
      expect(await hold.release()).toMatchObject(read === 1 ? { resumed: false, reason: 'locked' } : { resumed: true });
      expect(held.commands).toEqual(read === 1 ? ['Pause'] : ['Pause', 'Play']);
      const asked = player('Paused');
      asked.lockDuring(read);
      expect(await mediaCommand('play', asked.routes)).toBe(read ? 'locked' : 'ok');
      expect(asked.commands).toEqual(read ? [] : ['Play']);
    }
  });
});

describe('pauseWindow outcome (what Home logs)', () => {
  const JELLYFIN = 'org.mpris.MediaPlayer2.JellyfinDesktop.profile_0123456789abcdef0123456789abcdef';
  /** One Jellyfin-like flatpak player; `status` null: it doesn't answer PlaybackStatus. */
  function setup(status: string | null, { ignores = false, names = [JELLYFIN, 'org.mpris.MediaPlayer2.chromium.instance9'], failBus = false } = {}) {
    const wm = new FakeWindowManager();
    const state = { status, commands: [] as string[] };
    const run = async (file: string, args: string[]) => {
      if (failBus) throw new Error('Error connecting: Could not connect: No such file or directory');
      if (file === 'flatpak') return '';
      const method = args[args.indexOf('--method') + 1]!;
      if (method === 'org.freedesktop.DBus.ListNames') return `([${names.map((n) => `'${n}'`).join(', ')}],)`;
      if (method === 'org.freedesktop.DBus.Properties.Get') {
        if (args.at(-1) === 'PlaybackStatus' && state.status !== null) return `(<'${state.status}'>,)`;
        return '()';
      }
      if (method.startsWith('org.mpris.MediaPlayer2.Player.')) {
        state.commands.push(`${method.replace('org.mpris.MediaPlayer2.Player.', '')} ${args[args.indexOf('--dest') + 1]}`);
        if (!ignores && method.endsWith('.Pause')) state.status = 'Paused';
      }
      return '()';
    };
    const ctl = new GdbusMediaController(wm, run, () => null, async () => {});
    return { ctl, state };
  }
  const jellyfin = { flatpakId: 'org.jellyfin.JellyfinDesktop' };

  it('pauses a playing Jellyfin 2.x by its real bus name, and confirms it', async () => {
    const { ctl, state } = setup('Playing');
    expect(await ctl.pauseWindow('9', jellyfin)).toEqual({ paused: true, player: JELLYFIN, confirmed: true });
    expect(state.commands).toEqual([`Pause ${JELLYFIN}`]);
  });
  it('never sends anything to a film that is already paused (so it can never be resumed)', async () => {
    const { ctl, state } = setup('Paused');
    expect(await ctl.pauseWindow('9', jellyfin)).toEqual({ paused: false, reason: 'JellyfinDesktop.profile_0123456789abcdef0123456789abcdef was not playing (Paused)', already: 'Paused' });
    expect(state.commands).toEqual([]);
  });
  it('only ever sends Pause, never PlayPause', async () => {
    for (const status of ['Playing', 'Paused', 'Stopped', null]) {
      const { ctl, state } = setup(status);
      await ctl.pauseWindow('9', jellyfin);
      expect(state.commands.every((c) => c.startsWith('Pause '))).toBe(true);
    }
  });
  it('trusts Pause when the player does not say what it is doing', async () => {
    const { ctl, state } = setup(null);
    expect(await ctl.pauseWindow('9', jellyfin)).toEqual({ paused: true, player: JELLYFIN, confirmed: false });
    expect(state.commands).toEqual([`Pause ${JELLYFIN}`]);
  });
  it('says so when the player ignores Pause', async () => {
    const { ctl } = setup('Playing', { ignores: true });
    expect(await ctl.pauseWindow('9', jellyfin)).toEqual({ paused: false, reason: 'sent Pause to JellyfinDesktop.profile_0123456789abcdef0123456789abcdef, but it still says Playing' });
  });
  it('names the players it saw when none is the app\'s, and says when there are none or the bus is unreachable', async () => {
    const other = setup('Playing', { names: ['org.mpris.MediaPlayer2.chromium.instance9'] });
    expect(await other.ctl.pauseWindow('9', jellyfin)).toEqual({ paused: false, reason: 'no media player matched org.jellyfin.JellyfinDesktop; players: chromium.instance9' });
    expect(other.state.commands).toEqual([]);
    const none = setup('Playing', { names: [] });
    expect(await none.ctl.pauseWindow('9', jellyfin)).toEqual({ paused: false, reason: 'no media player (MPRIS) is on the session bus' });
    const down = setup('Playing', { failBus: true });
    expect(await down.ctl.pauseWindow('9', jellyfin)).toEqual({ paused: false, reason: "couldn't list the session bus: Error connecting: Could not connect: No such file or directory" });
  });
  it('sends no Pause when the user returns while the status is being read', async () => {
    const wm = new FakeWindowManager();
    let allowed = true;
    const commands: string[] = [];
    const ctl = new GdbusMediaController(wm, async (file, args) => {
      if (file === 'flatpak') return '';
      const method = args[args.indexOf('--method') + 1]!;
      if (method === 'org.freedesktop.DBus.ListNames') return `(['${JELLYFIN}'],)`;
      if (method === 'org.freedesktop.DBus.Properties.Get' && args.at(-1) === 'PlaybackStatus') {
        allowed = false; // back in Jellyfin before the status read returns
        return "(<'Playing'>,)";
      }
      if (method.startsWith('org.mpris.MediaPlayer2.Player.')) commands.push(method);
      return '()';
    }, () => null, async () => {});
    expect(await ctl.pauseWindow('9', { ...jellyfin, shouldPause: () => allowed })).toEqual({ paused: false, reason: 'cancelled' });
    expect(commands).toEqual([]);
  });
  it('reports a cancelled pause, sending nothing', async () => {
    const { ctl, state } = setup('Playing');
    expect(await ctl.pauseWindow('9', { ...jellyfin, shouldPause: () => false })).toEqual({ paused: false, reason: 'cancelled' });
    expect(state.commands).toEqual([]);
  });
});
