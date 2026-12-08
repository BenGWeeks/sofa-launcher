import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseConfig, SEED_CONFIG } from '../src/main/config';
import { withLogTime } from '../src/main/log-time';
import {
  buildNowPlaying, cleanText, MAX_BYTES, MprisPlayers, NowPlayingReporter, nowPlayingPath, parseGVariant, parsePlayerProperties,
  parseSeasonEpisode, screenSnapshot, serialize, shareableText, writeReportFile,
  type NowPlayingInput, type PlayerReading, type ScreenSnapshot,
} from '../src/main/now-playing';
import { FakeWindowManager } from '../src/main/windows';

const reading = (over: Partial<PlayerReading> = {}): PlayerReading => ({
  appId: null, player: 'edge.instance3391', state: 'playing', title: 'A film', artist: null, album: null, positionSec: 12.4, durationSec: 5400, ...over,
});
const input = (over: Partial<NowPlayingInput> = {}): NowPlayingInput => ({
  version: '0.9.9', now: new Date('2026-12-07T20:15:04.120Z'), screen: 'app', foreground: { appId: 'netflix', name: 'Netflix' }, pip: null, media: [], ...over,
});

// As `gdbus call … Properties.GetAll org.mpris.MediaPlayer2.Player` prints them. The first is
// what Edge really answers with nothing playing; the others follow Chromium's and mpv's shapes.
const EDGE_IDLE = "({'CanControl': <true>, 'CanGoNext': <false>, 'CanGoPrevious': <false>, 'CanPause': <false>, 'CanPlay': <false>, 'CanSeek': <false>, 'MaximumRate': <1.0>, 'Metadata': <{'mpris:length': <int64 0>}>, 'MinimumRate': <1.0>, 'PlaybackStatus': <'Stopped'>, 'Position': <int64 0>, 'Rate': <1.0>, 'Volume': <1.0>},)\n";
const CHROMIUM_PLAYING = `({'CanControl': <true>, 'CanGoNext': <true>, 'CanPause': <true>, 'CanSeek': <true>, 'MaximumRate': <1.0>, 'Metadata': <{'mpris:trackid': <objectpath '/org/chromium/MediaPlayer2/TrackList/Track1'>, 'mpris:artUrl': <'file:///tmp/.org.chromium.Chromium.Ab12Cd'>, 'mpris:length': <int64 2710000000>, 'xesam:album': <'Don\\'t Look "Back"'>, 'xesam:artist': <['Ana Müller', "Sam O'Neil"]>, 'xesam:title': <"S2:E5 It's \\\\ a trap \\u2014 part 1">, 'xesam:url': <'https://example.com/watch/81234?token=abcdef0123456789'>}>, 'MinimumRate': <1.0>, 'PlaybackStatus': <'Playing'>, 'Position': <int64 754250000>, 'Rate': <1.0>, 'Volume': <1.0>},)\n`;
const MPV_PAUSED = "({'PlaybackStatus': <'Paused'>, 'LoopStatus': <'None'>, 'Rate': <1.0>, 'Shuffle': <false>, 'Metadata': <{'mpris:trackid': <objectpath '/0'>, 'mpris:length': <uint64 185000000>, 'xesam:title': <'Blue in Green'>, 'xesam:artist': <['Miles Davis']>, 'xesam:album': <'Kind of Blue'>, 'xesam:genre': <@as []>, 'xesam:trackNumber': <3>}>, 'Volume': <0.75>, 'Position': <int64 61500000>, 'CanSeek': <true>},)\n";

describe('parseGVariant', () => {
  it('reads tuples, dictionaries, variants, typed numbers and empty typed arrays', () => {
    const v = parseGVariant("({'a': <int64 -5>, 'b': <uint64 18446744073709551615>, 'c': <@as []>, 'd': <[byte 0x01, 0x02]>, 'e': <@mb nothing>, 'f': <true>},)");
    const map = (v as unknown[])[0] as Map<string, unknown>;
    expect(map.get('a')).toBe(-5);
    expect(map.get('b')).toBeGreaterThan(1e19);
    expect(map.get('c')).toEqual([]);
    expect(map.get('d')).toEqual([1, 2]);
    expect(map.get('e')).toBeNull();
    expect(map.get('f')).toBe(true);
  });
  it('reads quoted strings with either quote and with escapes', () => {
    expect(parseGVariant(`('it\\'s', "say \\"hi\\"", "it's", 'tab\\there', 'snow\\u2603', 'face\\U0001f600', 'back\\\\slash')`))
      .toEqual(["it's", 'say "hi"', "it's", 'tab\there', 'snow☃', 'face😀', 'back\\slash']);
  });
  it('gives null for anything that is not GVariant text', () => {
    for (const bad of ['', 'Error: GDBus.Error', "('unterminated", "({'a': 1", '(1,) trailing', "{'a' 1}", '<1', 'x'.repeat(600_000)]) expect(parseGVariant(bad)).toBeNull();
    expect(parseGVariant('['.repeat(100) + ']'.repeat(100))).toBeNull(); // too deep
  });
});

describe('parsePlayerProperties', () => {
  it('reads a real idle Edge player', () => {
    expect(parsePlayerProperties(EDGE_IDLE)).toEqual({ state: 'stopped', title: null, artist: null, album: null, positionSec: 0, durationSec: null });
  });
  it('reads status, title, artists, album and times, and nothing else', () => {
    const p = parsePlayerProperties(CHROMIUM_PLAYING)!;
    expect(p).toEqual({
      state: 'playing', title: "S2:E5 It's \\ a trap — part 1", artist: "Ana Müller, Sam O'Neil", album: 'Don\'t Look "Back"',
      positionSec: 754.25, durationSec: 2710,
    });
    expect(JSON.stringify(p)).not.toMatch(/example\.com|token|file:|tmp/);
  });
  it('reads a uint64 length and a paused player', () => {
    expect(parsePlayerProperties(MPV_PAUSED)).toEqual({ state: 'paused', title: 'Blue in Green', artist: 'Miles Davis', album: 'Kind of Blue', positionSec: 61.5, durationSec: 185 });
  });
  it('takes an artist given as one string, and ignores values of the wrong kind', () => {
    const p = parsePlayerProperties("({'PlaybackStatus': <'Playing'>, 'Metadata': <{'xesam:artist': <'Solo'>, 'xesam:title': <42>, 'mpris:length': <'long'>}>, 'Position': <int64 -1>},)")!;
    expect(p).toMatchObject({ artist: 'Solo', title: null, durationSec: null, positionSec: null });
  });
  it('gives null for errors and replies that are not a player', () => {
    for (const bad of ['', 'Error: GDBus.Error:org.freedesktop.DBus.Error.ServiceUnknown: gone', '()', "({'Rate': <1.0>},)", "(<'x'>,)"]) expect(parsePlayerProperties(bad)).toBeNull();
  });
});

describe('text', () => {
  it('strips control characters and caps the length without splitting a character', () => {
    expect(cleanText('  a\u0000b\u001b[31m\tc\nd\u0085  ')).toBe('ab[31m c d');
    expect(cleanText('x'.repeat(500))).toHaveLength(200);
    expect([...cleanText('😀'.repeat(300))!]).toHaveLength(200);
    expect(cleanText('ab\ud83d')).toBe('ab'); // half a character
    expect(cleanText(' \u0007 ')).toBeNull();
    expect(cleanText(42)).toBeNull();
  });
  it('keeps addresses, file paths and tokens out of shared text', () => {
    expect(shareableText('[sofa:home] [sofa:idle-m3k9x2] Stranger Things')).toBe('Stranger Things');   // notes to Sofa in a window title
    expect(shareableText('[sofa:paused-m3k9x2] ')).toBeNull();
    expect(shareableText('https://example.com/watch?v=abc&token=1')).toBeNull();
    expect(shareableText('file:///home/someone/Videos/film.mkv')).toBeNull();
    expect(shareableText('/home/someone/Videos/film.mkv')).toBeNull();
    expect(shareableText('~/Videos/film.mkv')).toBeNull();
    expect(shareableText('Watch at https://example.com/x?y=1 now')).toBe('Watch at now');
    expect(shareableText('www.example.com/abc')).toBeNull();
    expect(shareableText('Clip eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0 end')).toBe('Clip end');
    expect(shareableText('Supercalifragilisticexpialidocious and more')).toBe('Supercalifragilisticexpialidocious and more');
    expect(shareableText('2001: A Space Odyssey')).toBe('2001: A Space Odyssey');
  });
});

describe('parseSeasonEpisode', () => {
  it.each([
    ['S2:E5 The Bells', 2, 5],
    ['The Show - S02E05 - The Bells', 2, 5],
    ['s10e123', 10, 123],
    ['S1 E7', 1, 7],
    ['S3.E4 · Title', 3, 4],
    ['The Show: Season 2 Episode 5', 2, 5],
    ['Series 12: Episode 3', 12, 3],
    ['Season 1, Episode 10 – Finale', 1, 10],
    ['S02E05 (Season 2 Episode 5)', 2, 5],
  ])('%s', (title, season, episode) => {
    expect(parseSeasonEpisode(title)).toEqual({ season, episode });
  });
  it.each([
    'The Bells', 'Episode 5', 'Season 2', '2x05', '1920x1080 test', 'Top Gear 2 5', 'CS2 E5 map', 'S2:E5 and S2:E6', 'XS2E5', 'S2E5b', 'Guess E5', '',
  ])('nothing for %j', (title) => {
    expect(parseSeasonEpisode(title)).toBeNull();
  });
  it('nothing for no title', () => expect(parseSeasonEpisode(null)).toBeNull());
});

describe('buildNowPlaying', () => {
  it('has exactly the agreed shape', () => {
    const report = buildNowPlaying(input({ media: [reading({ appId: 'netflix', title: 'S2:E5 The Bells', album: 'Some Series' })] }));
    expect(report).toEqual({
      checkedAt: '2026-12-07T20:15:04.120Z',
      source: 'sofa-launcher',
      version: '0.9.9',
      screen: 'app',
      foreground: { appId: 'netflix', name: 'Netflix' },
      pip: null,
      media: [{
        appId: 'netflix', player: 'edge.instance3391', state: 'playing', title: 'S2:E5 The Bells', artist: null, album: 'Some Series',
        season: 2, episode: 5, positionSec: 12, durationSec: 5400,
      }],
    });
    expect(Object.keys(report)).toEqual(['checkedAt', 'source', 'version', 'screen', 'foreground', 'pip', 'media']);
  });
  it('has no app in front on Home, and keeps a screen-in-screen pair', () => {
    const pip = { base: { appId: 'netflix', name: 'Netflix' }, inset: { appId: 'youtube', name: 'YouTube' }, focused: 'inset' as const };
    const report = buildNowPlaying(input({ screen: 'home', pip }));
    expect(report).toMatchObject({ screen: 'home', foreground: null, pip, media: [] });
  });
  it('puts playing first, then paused, then the app in front; at most three', () => {
    const report = buildNowPlaying(input({
      media: [
        reading({ player: 'a', state: 'stopped', title: 'Stopped one' }),
        reading({ player: 'b', state: 'paused', title: 'Paused elsewhere', appId: 'tidal' }),
        reading({ player: 'c', state: 'paused', title: 'Paused in front', appId: 'netflix' }),
        reading({ player: 'd', state: 'playing', title: 'Playing' }),
        reading({ player: 'e', state: 'stopped', title: 'Another' }),
      ],
    }));
    expect(report.media.map((m) => m.player)).toEqual(['d', 'c', 'b']);
  });
  it('leaves out a stopped player with nothing to say and one repeating another', () => {
    const report = buildNowPlaying(input({
      media: [
        reading({ player: 'idle', state: 'stopped', title: null, positionSec: 0, durationSec: null }),
        reading({ player: 'plasma-browser-integration', title: 'Same', artist: 'X' }),
        reading({ player: 'edge.instance1', title: 'Same', artist: 'X', appId: 'netflix' }),
      ],
    }));
    expect(report.media.map((m) => m.player)).toEqual(['edge.instance1']);
  });
  it('caps strings at 200 characters, strips control characters and never passes an address on', () => {
    const report = buildNowPlaying(input({
      foreground: { appId: 'netflix', name: `Net\u0007flix${'x'.repeat(400)}` },
      media: [reading({
        title: `T\u0000itle ${'y'.repeat(400)}`, artist: 'https://example.com/a?token=1', album: '/home/someone/a.mkv',
        player: 'bad/player:name https://x', positionSec: -4, durationSec: 0,
      })],
    }));
    const m = report.media[0]!;
    expect(report.foreground!.name).toHaveLength(200);
    expect(report.foreground!.name.startsWith('Netflixx')).toBe(true);
    expect(m.title).toHaveLength(200);
    expect(m.title!.startsWith('Title yyy')).toBe(true);
    expect(m).toMatchObject({ artist: null, album: null, player: 'badplayernamehttpsx', positionSec: null, durationSec: null });
    expect(serialize(report)).not.toMatch(/:\/\/|\/home\//);
  });
  it('stays within 4 KB: entries are dropped, then shortened', () => {
    const wide = '\u{1F600}'.repeat(200); // four bytes each
    const three = buildNowPlaying(input({ media: ['a', 'b', 'c'].map((player) => reading({ player, title: `${player} ${wide}`, artist: wide, album: wide })) }));
    expect(Buffer.byteLength(serialize(three))).toBeLessThanOrEqual(MAX_BYTES);
    expect(three.media).toHaveLength(1);
    expect(three.media[0]!.player).toBe('a');
    expect([...three.media[0]!.title!]).toHaveLength(200);

    const escaped = '"\\'.repeat(100); // two bytes each once in JSON, as are the quotes around names
    const tight = buildNowPlaying(input({
      foreground: { appId: 'a', name: wide },
      pip: { base: { appId: 'a', name: wide }, inset: { appId: 'b', name: wide }, focused: 'base' },
      media: [reading({ title: wide, artist: wide, album: escaped, player: 'p'.repeat(200) })],
    }));
    expect(Buffer.byteLength(serialize(tight))).toBeLessThanOrEqual(MAX_BYTES);
    expect(tight.pip).not.toBeNull();
    expect(tight.media.length).toBeLessThanOrEqual(1);
    for (const m of tight.media) expect([...m.title!].length).toBeLessThanOrEqual(100);

    const small = buildNowPlaying(input({ media: [reading(), reading({ player: 'b', title: 'B' }), reading({ player: 'c', title: 'C' })] }));
    expect(small.media).toHaveLength(3);
  });
});

describe('screenSnapshot', () => {
  const app = (id: string) => ({ netflix: { id: 'netflix', name: 'Netflix' }, youtube: { id: 'youtube', name: 'YouTube' }, 'camera-door': { id: 'camera-door', name: 'Door' } })[id];
  it('is Home with no app in front while the launcher has the screen', () => {
    expect(screenSnapshot({ launcherInFront: true, foregroundId: null, lastAppId: 'netflix', pip: { active: false }, app }))
      .toEqual({ screen: 'home', foreground: null, pip: null, likely: ['netflix'] });
  });
  it('names the app in front, falling back to the last one opened (under the panel)', () => {
    expect(screenSnapshot({ launcherInFront: false, foregroundId: 'youtube', lastAppId: 'netflix', pip: { active: false }, app }).foreground).toEqual({ appId: 'youtube', name: 'YouTube' });
    expect(screenSnapshot({ launcherInFront: false, foregroundId: null, lastAppId: 'netflix', pip: { active: false }, app }).foreground).toEqual({ appId: 'netflix', name: 'Netflix' });
    expect(screenSnapshot({ launcherInFront: false, foregroundId: null, lastAppId: null, pip: { active: false }, app })).toMatchObject({ screen: 'app', foreground: null });
  });
  it('reports a screen-in-screen pair and gives the focused app as the one in front', () => {
    const snap = screenSnapshot({ launcherInFront: false, foregroundId: null, lastAppId: 'youtube', pip: { active: true, baseId: 'netflix', insetId: 'youtube', focused: 'inset' }, app });
    expect(snap.pip).toEqual({ base: { appId: 'netflix', name: 'Netflix' }, inset: { appId: 'youtube', name: 'YouTube' }, focused: 'inset' });
    expect(snap.foreground).toEqual({ appId: 'youtube', name: 'YouTube' });
    expect(snap.likely).toEqual(['youtube', 'netflix']);
  });
  it('keeps the app under a pinned camera in front, and has no pair without a base', () => {
    const pinned = screenSnapshot({ launcherInFront: false, foregroundId: null, lastAppId: 'camera-door', pip: { active: true, pinned: true, baseId: 'netflix', insetId: 'camera-door', focused: 'inset' }, app });
    expect(pinned.pip?.focused).toBe('base');
    expect(pinned.foreground?.appId).toBe('netflix');
    expect(screenSnapshot({ launcherInFront: false, foregroundId: null, lastAppId: null, pip: { active: true, pinned: true, insetId: 'camera-door' }, app }).pip).toBeNull();
  });
});

describe('MprisPlayers', () => {
  const PREFIX = 'org.mpris.MediaPlayer2.';
  function setup(players: Record<string, { pid: number; reply?: string; entry?: string }>, tree: Record<number, number> = {}, flatpakPs = '') {
    const wm = new FakeWindowManager();
    const calls: string[][] = [];
    const lookups: string[] = [];
    const findByClass = wm.findByClass.bind(wm);
    wm.findByClass = async (c: string) => { lookups.push(c); return findByClass(c); };
    const run = async (file: string, args: string[]) => {
      calls.push([file, ...args]);
      if (file === 'flatpak') return flatpakPs;
      const method = args[args.indexOf('--method') + 1];
      const dest = args[args.indexOf('--dest') + 1]!;
      if (method === 'org.freedesktop.DBus.ListNames') return `(['org.freedesktop.DBus', ':1.7', ${Object.keys(players).map((n) => `'${PREFIX}${n}'`).join(', ')}],)`;
      if (method === 'org.freedesktop.DBus.GetConnectionUnixProcessID') return `(uint32 ${players[args.at(-1)!.slice(PREFIX.length)]!.pid},)`;
      const player = players[dest.slice(PREFIX.length)];
      if (!player) throw new Error('no such name');
      if (method === 'org.freedesktop.DBus.Properties.GetAll') {
        expect(args.at(-1)).toBe('org.mpris.MediaPlayer2.Player');
        return player.reply ?? MPV_PAUSED;
      }
      if (method === 'org.freedesktop.DBus.Properties.Get') return player.entry ? `(<'${player.entry}'>,)` : '()';
      throw new Error(`unexpected ${method}`);
    };
    const apps = [
      { id: 'netflix', type: 'web' as const, wmClass: 'sofa-netflix' },
      { id: 'youtube', type: 'web' as const, wmClass: 'sofa-youtube' },
      { id: 'jellyfin', type: 'desktop' as const, wmClass: 'jellyfin-desktop', flatpak: 'org.jellyfin.JellyfinDesktop' },
      { id: 'door', type: 'camera' as const, wmClass: 'sofa-door' },
      { id: 'steam-1', type: 'desktop' as const, wmClass: 'steam_app_1', group: 'games' as const },
    ];
    let clock = 0;
    const source = new MprisPlayers(wm, () => apps, run, (p) => tree[p] ?? null, () => clock);
    return { wm, calls, lookups, source, advance: (ms: number) => { clock += ms; } };
  }

  it('maps a browser player to the app whose window owns its process', async () => {
    const { wm, source } = setup({ 'edge.instance110': { pid: 110, reply: CHROMIUM_PLAYING }, 'edge.instance300': { pid: 300 } }, { 110: 100, 100: 1, 300: 1 });
    wm.windows.set('sofa-netflix', ['7']); wm.pids.set('7', 50);
    wm.windows.set('sofa-youtube', ['8']); wm.pids.set('8', 100);
    const readings = await source.read(['netflix']);
    expect(readings.map((r) => [r.player, r.appId, r.state])).toEqual([['edge.instance110', 'youtube', 'playing'], ['edge.instance300', null, 'paused']]);
    expect(readings[0]).toMatchObject({ title: "S2:E5 It's \\ a trap — part 1", durationSec: 2710 });
  });
  it('maps a flatpak app by bus name, by DesktopEntry and by flatpak ps', async () => {
    const byName = setup({ 'org.jellyfin.JellyfinDesktop': { pid: 2 } });
    expect((await byName.source.read())[0]!.appId).toBe('jellyfin');
    expect(byName.calls.some((c) => c.includes('org.freedesktop.DBus.GetConnectionUnixProcessID'))).toBe(false);
    const byEntry = setup({ mpv: { pid: 2, entry: 'org.jellyfin.JellyfinDesktop' } });
    expect((await byEntry.source.read())[0]!.appId).toBe('jellyfin');
    const byPs = setup({ mpv: { pid: 4010 } }, { 4010: 4001, 4001: 4000, 4000: 1 }, 'org.jellyfin.JellyfinDesktop\t4000\t4001\n');
    expect((await byPs.source.read())[0]!.appId).toBe('jellyfin');
    // The name Jellyfin Desktop 2.x really registers (upstream src/mpris/MprisComponent.cpp).
    const real = setup({ 'JellyfinDesktop.profile_0123456789abcdef0123456789abcdef': { pid: 2 } });
    expect((await real.source.read())[0]!.appId).toBe('jellyfin');
  });
  it('remembers the owner: a steady state is ListNames and one GetAll per player, with no window lookups', async () => {
    const { wm, source, calls, lookups, advance } = setup({ 'edge.instance100': { pid: 100 } }, { 100: 1 });
    wm.windows.set('sofa-netflix', ['7']); wm.pids.set('7', 100);
    expect((await source.read(['netflix']))[0]!.appId).toBe('netflix');
    calls.length = 0; lookups.length = 0;
    advance(60_000);
    expect((await source.read(['netflix']))[0]!.appId).toBe('netflix');
    expect(calls.map((c) => c[c.indexOf('--method') + 1])).toEqual(['org.freedesktop.DBus.ListNames', 'org.freedesktop.DBus.Properties.GetAll']);
    expect(lookups).toEqual([]);
    advance(11 * 60_000); // looked up afresh now and then
    await source.read(['netflix']);
    expect(lookups).toContain('sofa-netflix');
  });
  it('tries an unowned player again when another app comes to the front, and games only when in front', async () => {
    const { wm, source, lookups } = setup({ 'edge.instance100': { pid: 100 } }, { 100: 1 });
    expect((await source.read(['netflix']))[0]!.appId).toBeNull();
    expect(lookups).not.toContain('steam_app_1');
    expect(lookups).not.toContain('sofa-door');
    lookups.length = 0;
    await source.read(['netflix']);
    expect(lookups).toEqual([]);
    wm.windows.set('steam_app_1', ['9']); wm.pids.set('9', 100);
    expect((await source.read(['steam-1']))[0]!.appId).toBe('steam-1');
    expect(lookups[0]).toBe('steam_app_1');
  });
  it('asks at most four players, skips proxies and players that do not answer', async () => {
    const { source, calls } = setup({
      playerctld: { pid: 1 }, a: { pid: 1, reply: 'Error: timed out' }, b: { pid: 1 }, c: { pid: 1 }, d: { pid: 1 }, e: { pid: 1 }, f: { pid: 1 },
    });
    expect((await source.read()).map((r) => r.player)).toEqual(['b', 'c', 'd']);
    expect(calls.filter((c) => c.includes('org.freedesktop.DBus.Properties.GetAll'))).toHaveLength(4);
  });
  it('rejects when the bus cannot be asked, and has no players on an empty bus', async () => {
    const wm = new FakeWindowManager();
    await expect(new MprisPlayers(wm, () => [], async () => { throw new Error('spawn gdbus ENOENT'); }).read()).rejects.toThrow('ENOENT');
    expect(await setup({}).source.read()).toEqual([]);
  });
});

describe('nowPlayingPath', () => {
  it('is under XDG_RUNTIME_DIR, and nowhere without an absolute one', () => {
    expect(nowPlayingPath({ XDG_RUNTIME_DIR: '/run/user/1000' })).toBe('/run/user/1000/sofa-launcher/now-playing.json');
    for (const bad of [undefined, '', 'run/user/1000', './run', '~/run']) expect(nowPlayingPath({ XDG_RUNTIME_DIR: bad })).toBeNull();
  });
});

describe('the file', () => {
  let runtime: string;
  let file: string;
  beforeEach(() => {
    runtime = mkdtempSync(join(tmpdir(), 'sofa-now-playing-'));
    file = join(runtime, 'sofa-launcher', 'now-playing.json');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-07T20:00:00.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(runtime, { recursive: true, force: true });
  });
  const mode = (p: string) => statSync(p).mode & 0o777;
  const read = () => JSON.parse(readFileSync(file, 'utf8'));

  function reporter(over: Partial<ConstructorParameters<typeof NowPlayingReporter>[0]> = {}) {
    const state = {
      enabled: true,
      snapshot: { screen: 'app', foreground: { appId: 'netflix', name: 'Netflix' }, pip: null, likely: ['netflix'] } as ScreenSnapshot,
      media: [reading({ appId: 'netflix' })] as PlayerReading[],
    };
    const logs: string[] = [];
    const readPlayers = vi.fn(async (_likely: string[]) => state.media);
    const r = new NowPlayingReporter({
      version: '0.9.9', enabled: () => state.enabled, snapshot: () => state.snapshot, readPlayers, env: { XDG_RUNTIME_DIR: runtime }, log: (l) => logs.push(l), ...over,
    });
    return { r, state, logs, readPlayers };
  }

  it('is written atomically with a private directory and file', () => {
    const old = process.umask(0);
    try {
      writeReportFile(file, '{"a":1}\n');
      writeReportFile(file, '{"a":2}\n');
    } finally {
      process.umask(old);
    }
    expect(readFileSync(file, 'utf8')).toBe('{"a":2}\n');
    expect(mode(join(runtime, 'sofa-launcher'))).toBe(0o700);
    expect(mode(file)).toBe(0o600);
    expect(readdirSync(join(runtime, 'sofa-launcher'))).toEqual(['now-playing.json']); // no temporary file left
  });
  it('tightens a directory that was left open, and refuses one that is a link or is missing its parent', () => {
    mkdirSync(join(runtime, 'sofa-launcher'), { mode: 0o755 });
    writeReportFile(file, '{}\n');
    expect(mode(join(runtime, 'sofa-launcher'))).toBe(0o700);
    const elsewhere = join(runtime, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(runtime, 'link'));
    expect(() => writeReportFile(join(runtime, 'link', 'now-playing.json'), '{}\n')).toThrow();
    expect(readdirSync(elsewhere)).toEqual([]);
    expect(() => writeReportFile(join(runtime, 'missing', 'sofa-launcher', 'now-playing.json'), '{}\n')).toThrow();
    expect(existsSync(join(runtime, 'missing'))).toBe(false);
  });

  it('writes the report once started, with what the players say', async () => {
    const { r, readPlayers } = reporter();
    r.start();
    await vi.advanceTimersByTimeAsync(250);
    expect(read()).toMatchObject({
      source: 'sofa-launcher', version: '0.9.9', screen: 'app', foreground: { appId: 'netflix', name: 'Netflix' }, pip: null,
      media: [{ appId: 'netflix', player: 'edge.instance3391', state: 'playing', title: 'A film' }],
    });
    expect(Date.parse(read().checkedAt)).toBe(Date.now());
    expect(readPlayers).toHaveBeenCalledWith(['netflix']);
    expect(mode(file)).toBe(0o600);
    expect(mode(join(runtime, 'sofa-launcher'))).toBe(0o700);
    r.dispose();
  });
  it('rewrites soon after the screen changes, once for a burst of changes', async () => {
    const { r, state } = reporter();
    r.start();
    await vi.advanceTimersByTimeAsync(2000);
    const before = read().checkedAt;
    state.snapshot = { screen: 'home', foreground: null, pip: null, likely: ['netflix'] };
    await vi.advanceTimersByTimeAsync(1300);
    expect(read()).toMatchObject({ screen: 'home', foreground: null });
    expect(read().checkedAt).not.toBe(before);
    r.dispose();
  });
  it('asks the players every five seconds and at once when the screen changes, never twice at a time', async () => {
    let release: (m: PlayerReading[]) => void = () => undefined;
    const readPlayers = vi.fn(() => new Promise<PlayerReading[]>((resolve) => { release = resolve; }));
    const { r, state } = reporter({ readPlayers });
    r.start();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(readPlayers).toHaveBeenCalledTimes(1); // still waiting for the first answer
    expect(read().media).toEqual([]);
    release([reading({ title: 'Late answer' })]);
    await vi.advanceTimersByTimeAsync(1300);
    expect(read().media[0].title).toBe('Late answer');
    expect(readPlayers).toHaveBeenCalledTimes(2);
    release([reading({ title: 'Late answer' })]);
    await vi.advanceTimersByTimeAsync(1000);
    state.snapshot = { ...state.snapshot, screen: 'home', foreground: null };
    await vi.advanceTimersByTimeAsync(1000);
    expect(readPlayers).toHaveBeenCalledTimes(3);
    r.dispose();
  });
  it('rewrites at least every 20 seconds when nothing changes', async () => {
    const { r, state } = reporter();
    state.media = [];
    r.start();
    await vi.advanceTimersByTimeAsync(1000);
    const first = read().checkedAt;
    await vi.advanceTimersByTimeAsync(18_000);
    expect(read().checkedAt).toBe(first);
    await vi.advanceTimersByTimeAsync(3000);
    const second = read().checkedAt;
    expect(Date.parse(second) - Date.parse(first)).toBeGreaterThanOrEqual(19_000);
    expect(Date.parse(second) - Date.parse(first)).toBeLessThanOrEqual(21_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(Date.now() - Date.parse(read().checkedAt)).toBeLessThanOrEqual(21_000);
    r.dispose();
  });
  it('writes nothing without an absolute XDG_RUNTIME_DIR, and says so once', async () => {
    const cwd = process.cwd();
    process.chdir(runtime);
    try {
      for (const env of [{}, { XDG_RUNTIME_DIR: '' }, { XDG_RUNTIME_DIR: 'relative' }]) {
        const { r, logs, readPlayers } = reporter({ env });
        r.start();
        await vi.advanceTimersByTimeAsync(30_000);
        expect(r.path).toBeNull();
        expect(readPlayers).not.toHaveBeenCalled();
        expect(logs).toEqual(['NowPlaying: not shared: XDG_RUNTIME_DIR is not set to an absolute path']);
        r.dispose();
      }
    } finally {
      process.chdir(cwd);
    }
    expect(readdirSync(runtime)).toEqual([]);
  });
  it('deletes the file when switched off, stops asking the players, and writes again when switched back on', async () => {
    const { r, state, readPlayers } = reporter();
    r.start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(existsSync(file)).toBe(true);
    state.enabled = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(existsSync(file)).toBe(false);
    const asked = readPlayers.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(existsSync(file)).toBe(false);
    expect(readPlayers).toHaveBeenCalledTimes(asked);
    state.enabled = true;
    await vi.advanceTimersByTimeAsync(1500);
    expect(read().media).toHaveLength(1);
    r.dispose();
  });
  it('deletes a file left by an earlier run when started switched off', async () => {
    mkdirSync(join(runtime, 'sofa-launcher'), { mode: 0o700 });
    writeFileSync(file, '{"stale":true}\n');
    const { r, state } = reporter();
    state.enabled = false;
    r.start();
    expect(existsSync(file)).toBe(false);
    r.dispose();
  });
  it('deletes the file on dispose and writes nothing afterwards', async () => {
    const { r, state } = reporter();
    r.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(existsSync(file)).toBe(true);
    state.snapshot = { ...state.snapshot, screen: 'home' }; // a write is pending
    await vi.advanceTimersByTimeAsync(1000);
    r.dispose();
    expect(existsSync(file)).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(existsSync(file)).toBe(false);
  });
  it('leaves another instance\'s file alone when it was never started', () => {
    mkdirSync(join(runtime, 'sofa-launcher'), { mode: 0o700 });
    writeFileSync(file, '{}\n');
    reporter().r.dispose();
    expect(existsSync(file)).toBe(true);
  });
  it('in demo mode asks no player and writes no file', async () => {
    const { r, readPlayers } = reporter({ demo: true });
    r.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.path).toBeNull();
    expect(readPlayers).not.toHaveBeenCalled();
    expect(readdirSync(runtime)).toEqual([]);
    r.dispose();
  });
  it('carries on with the app only when the players cannot be read, saying so once', async () => {
    const readPlayers = vi.fn(async (): Promise<PlayerReading[]> => { throw new Error('spawn gdbus ENOENT'); });
    const { r, logs } = reporter({ readPlayers });
    r.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(read()).toMatchObject({ foreground: { appId: 'netflix' }, media: [] });
    expect(readPlayers.mock.calls.length).toBeGreaterThan(3);
    expect(logs).toEqual(['NowPlaying: the media players could not be read (spawn gdbus ENOENT); sharing the app only']);
    r.dispose();
  });
  it('never throws into the launcher, and reports a failing write or snapshot once', async () => {
    writeFileSync(join(runtime, 'sofa-launcher'), 'in the way'); // a file where the directory should be
    const blocked = reporter();
    expect(() => blocked.r.start()).not.toThrow();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(blocked.logs).toHaveLength(1);
    expect(blocked.logs[0]).toMatch(/^NowPlaying: .*could not be written/);
    blocked.r.dispose();
    rmSync(join(runtime, 'sofa-launcher'));

    const broken = reporter({ snapshot: () => { throw new Error('boom'); } });
    expect(() => broken.r.start()).not.toThrow();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(broken.logs).toEqual(['NowPlaying: could not be updated: boom']);
    broken.r.dispose();
  });
});

describe('share_now_playing', () => {
  it('is on unless config.toml says otherwise', () => {
    expect(parseConfig('').shareNowPlaying).toBe(true);
    expect(parseConfig(SEED_CONFIG).shareNowPlaying).toBe(true);
    expect(parseConfig('share_now_playing = true').shareNowPlaying).toBe(true);
    expect(parseConfig('share_now_playing = false\n[ui]\ntheme = "nodie"').shareNowPlaying).toBe(false);
  });
  it('must be true or false', () => {
    expect(() => parseConfig('share_now_playing = "no"')).toThrow(/share_now_playing/);
    expect(() => parseConfig('share_now_playing = 0')).toThrow(/share_now_playing/);
  });
  it('works when the seed config\'s line is uncommented', () => {
    expect(parseConfig(SEED_CONFIG.replace('# share_now_playing = false', 'share_now_playing = false')).shareNowPlaying).toBe(false);
  });
});

describe('log lines', () => {
  it('carry the time', () => {
    expect(withLogTime('NowPlaying: not shared', new Date(2026, 0, 2, 9, 5, 7, 42))).toBe('09:05:07.042 NowPlaying: not shared');
  });
});
