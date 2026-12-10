import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseConfig, SEED_CONFIG } from '../src/main/config';
import { createControlDispatcher, type ControlActions, type ControlApp } from '../src/main/control-dispatch';
import { handleLine, parseRequest, RateLimiter, type ControlRequest } from '../src/main/control-server';
import { buildNowPlaying, NowPlayingReporter, parsePlayerProperties, serialize, type PlayerReading } from '../src/main/now-playing';
import { MAX_ITEMS, WatchHistory, parseWatchHistory, watchHistoryPath, type WatchItem } from '../src/main/watch-history';
import { isYoutubeTv, youtubeTvWatchUrl, youtubeVideoId } from '../src/main/web-url';

const ID = 'dQw4w9WgXcQ';
const SECRET = 'A Very Private Title';

describe('youtubeVideoId', () => {
  it('takes the id from the addresses YouTube uses', () => {
    for (const url of [
      `https://www.youtube.com/watch?v=${ID}`, `https://www.youtube.com/watch?list=PL1&v=${ID}&t=42s`, `https://youtube.com/watch?v=${ID}`,
      `https://m.youtube.com/watch?v=${ID}`, `https://www.youtube.com/tv#/watch?v=${ID}`, `https://www.youtube.com/tv/#/watch?v=${ID}&list=PL1`,
      `https://youtu.be/${ID}`, `https://youtu.be/${ID}?t=10`, `https://www.youtube.com/shorts/${ID}`, `https://www.youtube.com:443/watch?v=${ID}`,
    ]) expect(youtubeVideoId(url), url).toBe(ID);
  });
  it('refuses anything that is not on YouTube’s own origins', () => {
    for (const url of [
      `https://www.youtube.com.evil.example/watch?v=${ID}`, `https://evil.example/www.youtube.com/watch?v=${ID}`, `https://youtube.com.evil.example/shorts/${ID}`,
      `https://www.youtube.com@evil.example/watch?v=${ID}`, `https://evil.example/watch?v=${ID}#https://www.youtube.com/watch?v=${ID}`,
      `http://www.youtube.com/watch?v=${ID}`, `https://www.youtube.com:8443/watch?v=${ID}`, `https://music.youtube.com/watch?v=${ID}`,
      `https://xn--yutube-wqf.com/watch?v=${ID}`, `https://user:pw@www.youtube.com/watch?v=${ID}`, `https://youtu.be.evil.example/${ID}`,
      `file:///home/tv/watch?v=${ID}`, `javascript:alert('${ID}')`, `//www.youtube.com/watch?v=${ID}`, ID, '', null, undefined, 7, { v: ID },
    ]) expect(youtubeVideoId(url), String(url)).toBeNull();
  });
  it('refuses ids that are not eleven id characters, and pages that are not a video', () => {
    for (const url of [
      'https://www.youtube.com/watch?v=short', `https://www.youtube.com/watch?v=${ID}x`, 'https://www.youtube.com/watch?v=dQw4w9WgXc%20', 'https://www.youtube.com/watch?v=../../etc/pw',
      'https://www.youtube.com/watch?v=dQw4w9WgXc<', 'https://www.youtube.com/watch', `https://www.youtube.com/tv#/browse?v=${ID}`, 'https://www.youtube.com/tv',
      `https://www.youtube.com/results?search_query=${ID}`, `https://youtu.be/${ID}/more`, `https://www.youtube.com/shorts/${ID}/x`, `https://www.youtube.com/watch?v=${ID}${'&a=b'.repeat(600)}`,
    ]) expect(youtubeVideoId(url), url).toBeNull();
  });
  it('makes the TV address itself, from a checked id only', () => {
    expect(youtubeTvWatchUrl(ID)).toBe(`https://www.youtube.com/tv#/watch?v=${ID}`);
    for (const bad of ['', 'short', `${ID}&x=1`, `${ID}#/x`, 'https://evil.example']) expect(youtubeTvWatchUrl(bad)).toBeNull();
    expect(isYoutubeTv('https://www.youtube.com/tv')).toBe(true);
    for (const other of ['https://www.youtube.com/', 'https://www.youtube.com.evil.example/tv', 'https://www.netflix.com/browse', 'nonsense', undefined]) expect(isYoutubeTv(other)).toBe(false);
  });
});

describe('the players’ xesam:url', () => {
  const props = (url: string) => `({'PlaybackStatus': <'Playing'>, 'Metadata': <{'xesam:title': <'A video'>, 'xesam:url': <'${url}'>}>, 'Position': <int64 5000000>},)`;
  it('gives a YouTube video id and nothing else', () => {
    expect(parsePlayerProperties(props(`https://www.youtube.com/tv#/watch?v=${ID}`))).toMatchObject({ title: 'A video', youtubeId: ID });
    expect(parsePlayerProperties(props('https://www.netflix.com/watch/81234?token=abc'))).not.toHaveProperty('youtubeId');
    expect(parsePlayerProperties(props(`https://www.youtube.com.evil.example/watch?v=${ID}`))).not.toHaveProperty('youtubeId');
    expect(JSON.stringify(parsePlayerProperties(props(`https://www.youtube.com/watch?v=${ID}&si=tracking`)))).not.toMatch(/https|tracking/);
  });
  it('never reaches now-playing.json, not even as an id', () => {
    const report = buildNowPlaying({
      version: '1', now: new Date(), screen: 'app', foreground: { appId: 'youtube', name: 'YouTube' }, pip: null,
      media: [{ appId: 'youtube', player: 'edge', state: 'playing', title: 'A video', artist: null, album: null, positionSec: 1, durationSec: 2, youtubeId: ID }],
    });
    expect(serialize(report)).not.toContain(ID);
    expect(report.media[0]).not.toHaveProperty('youtubeId');
  });
});

const APPS = [
  { id: 'youtube', name: 'YouTube', type: 'web', url: 'https://www.youtube.com/tv' },
  { id: 'netflix', name: 'Netflix', type: 'web', url: 'https://www.netflix.com/browse' },
  { id: 'jellyfin', name: 'Jellyfin', type: 'desktop' },
  { id: 'nodie', name: 'Nodie', type: 'desktop' },
  { id: 'front-door', name: 'Front door', type: 'camera' },
];
const playing = (over: Partial<PlayerReading> = {}): PlayerReading => ({
  appId: 'netflix', player: 'edge.instance1', state: 'playing', title: 'A film', artist: null, album: null, positionSec: 1, durationSec: 5400, ...over,
});

describe('WatchHistory', () => {
  let home: string;
  let state: string;
  let file: string;
  let logs: string[];
  let on: boolean;
  let nextId: number;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'sofa-history-'));
    state = join(home, 'state');
    file = join(state, 'sofa-launcher', 'watch-history.json');
    logs = [];
    on = true;
    nextId = 0;
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-07T20:00:00.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(home, { recursive: true, force: true });
  });
  const mode = (p: string) => statSync(p).mode & 0o777;
  const stored = (): WatchItem[] => JSON.parse(readFileSync(file, 'utf8')).items;
  function history(over: Partial<ConstructorParameters<typeof WatchHistory>[0]> = {}) {
    return new WatchHistory({
      enabled: () => on, app: (id) => APPS.find((a) => a.id === id), isYoutube: (id) => id === 'youtube',
      env: { XDG_STATE_HOME: state }, home, log: (l) => logs.push(l), newId: () => (++nextId).toString(16).padStart(12, '0'), ...over,
    });
  }
  /** The same reading every five seconds, as the reporter's poll gives it. */
  function watch(h: WatchHistory, readings: PlayerReading[], seconds: number) {
    for (let t = 0; t <= seconds; t += 5) {
      if (t) vi.advanceTimersByTime(5000);
      h.observe(readings);
    }
  }
  const seed = (items: unknown, raw?: string) => {
    mkdirSync(join(state, 'sofa-launcher'), { recursive: true });
    writeFileSync(file, raw ?? JSON.stringify({ version: 1, items }));
  };
  const item = (n: number, over: Partial<WatchItem> = {}): WatchItem => ({
    id: n.toString(16).padStart(12, 'a'), appId: 'netflix', appName: 'Netflix', title: `Film ${n}`,
    startedAt: new Date(Date.UTC(2026, 10, 1, 0, n)).toISOString(), lastSeenAt: new Date(Date.UTC(2026, 10, 1, 0, n, 30)).toISOString(), ...over,
  });

  it('lives in XDG_STATE_HOME, or ~/.local/state when that is unset or not absolute', () => {
    expect(watchHistoryPath({ XDG_STATE_HOME: '/var/state' }, '/home/tv')).toBe('/var/state/sofa-launcher/watch-history.json');
    expect(watchHistoryPath({}, '/home/tv')).toBe('/home/tv/.local/state/sofa-launcher/watch-history.json');
    expect(watchHistoryPath({ XDG_STATE_HOME: 'relative/state' }, '/home/tv')).toBe('/home/tv/.local/state/sofa-launcher/watch-history.json');
    expect(watchHistoryPath({ XDG_STATE_HOME: '' }, '/home/tv')).toBe('/home/tv/.local/state/sofa-launcher/watch-history.json');
  });

  it('keeps an item only once it has been playing for thirty seconds', () => {
    const h = history();
    watch(h, [playing()], 25);
    expect(h.recent()).toEqual([]);
    vi.advanceTimersByTime(5000);
    h.observe([playing()]);
    expect(h.recent()).toEqual([{ id: '000000000001', appId: 'netflix', appName: 'Netflix', title: 'A film', startedAt: '2026-12-07T20:00:00.000Z', lastSeenAt: '2026-12-07T20:00:30.000Z' }]);
  });
  it('counts playing time in all: a pause in the middle neither counts nor starts it again', () => {
    const h = history();
    watch(h, [playing()], 15);
    vi.advanceTimersByTime(5000);
    watch(h, [playing({ state: 'paused' })], 120);
    vi.advanceTimersByTime(5000);
    watch(h, [playing()], 10); // the first reading after the pause counts nothing
    expect(h.recent()).toEqual([]);
    vi.advanceTimersByTime(5000);
    h.observe([playing()]);
    expect(h.recent()).toHaveLength(1);
  });
  it('does not count a gap in the readings (a suspended PC) as playing', () => {
    const h = history();
    h.observe([playing()]);
    vi.advanceTimersByTime(8 * 3600_000);
    h.observe([playing()]);
    expect(h.recent()).toEqual([]);
  });
  it('never keeps something that was only ever paused or stopped', () => {
    const h = history();
    watch(h, [playing({ state: 'paused' }), playing({ appId: 'jellyfin', state: 'stopped', title: 'Stopped film' })], 120);
    expect(h.recent()).toEqual([]);
  });
  it('moves "last seen" on while the same item keeps playing, and keeps its id', () => {
    const h = history();
    watch(h, [playing()], 300);
    expect(h.recent()).toHaveLength(1);
    expect(h.recent()[0]).toMatchObject({ id: '000000000001', startedAt: '2026-12-07T20:00:00.000Z', lastSeenAt: '2026-12-07T20:05:00.000Z' });
  });
  it('makes one item of the same thing played again straight after, and a new one after something else', () => {
    const h = history();
    watch(h, [playing()], 30);
    vi.advanceTimersByTime(3600_000); // long enough for the first run to be forgotten as "the same run"
    h.observe([]);
    watch(h, [playing()], 30);
    expect(h.recent()).toHaveLength(1);
    expect(h.recent()[0]!.id).toBe('000000000001');
    vi.advanceTimersByTime(3600_000);
    h.observe([]);
    watch(h, [playing({ title: 'Another film' })], 30);
    vi.advanceTimersByTime(3600_000);
    h.observe([]);
    watch(h, [playing()], 30);
    expect(h.recent().map((i) => i.title)).toEqual(['A film', 'Another film', 'A film']);
    expect(new Set(h.recent().map((i) => i.id)).size).toBe(3);
  });
  it('keeps two things playing at once (screen-in-screen) as two items, not a new one each reading', () => {
    const h = history();
    watch(h, [playing(), playing({ appId: 'jellyfin', player: 'jellyfin', title: 'A series' })], 120);
    expect(h.recent().map((i) => i.title).sort()).toEqual(['A film', 'A series']);
  });
  it('keeps the newest fifty', () => {
    const h = history();
    for (let n = 0; n < MAX_ITEMS + 5; n++) {
      watch(h, [playing({ title: `Film ${n}` })], 30);
      vi.advanceTimersByTime(5000);
    }
    expect(h.recent(100)).toHaveLength(MAX_ITEMS);
    expect(h.recent(1)[0]!.title).toBe(`Film ${MAX_ITEMS + 4}`);
    expect(h.recent(100).at(-1)!.title).toBe('Film 5');
    vi.advanceTimersByTime(2000);
    expect(stored()).toHaveLength(MAX_ITEMS);
  });
  it('leaves out Nodie, cameras, players no app owns, unknown apps and players without a title', () => {
    const h = history();
    watch(h, [
      playing({ appId: 'nodie', title: 'Nodie speaking' }), playing({ appId: 'front-door', title: 'Front door' }), playing({ appId: null, title: 'Somebody’s music' }),
      playing({ appId: 'gone', title: 'An app Sofa no longer has' }), playing({ title: null }), playing({ title: '   ' }), playing({ title: 'https://example.com/only-an-address' }),
    ], 120);
    expect(h.recent()).toEqual([]);
    vi.advanceTimersByTime(120_000);
    expect(existsSync(file)).toBe(false);
  });
  it('keeps a video id for the YouTube tile only, and never an address', () => {
    const h = history();
    watch(h, [
      playing({ appId: 'youtube', title: 'A video', youtubeId: ID }),
      playing({ appId: 'netflix', title: 'A film', youtubeId: ID }),
      playing({ appId: 'jellyfin', title: 'Bad id', youtubeId: 'not-an-id' }),
    ], 30);
    const byApp = Object.fromEntries(h.recent().map((i) => [i.appId, i]));
    expect(byApp.youtube).toMatchObject({ title: 'A video', youtubeId: ID });
    expect(byApp.netflix).not.toHaveProperty('youtubeId');
    expect(byApp.jellyfin).not.toHaveProperty('youtubeId');
    vi.advanceTimersByTime(2000);
    expect(readFileSync(file, 'utf8')).not.toMatch(/https?:|www\./);
  });
  it('treats the same title with and without its id as one item, and two ids as two videos', () => {
    const h = history();
    watch(h, [playing({ appId: 'youtube', title: 'A video' })], 30);
    vi.advanceTimersByTime(5000);
    watch(h, [playing({ appId: 'youtube', title: 'A video', youtubeId: ID })], 30);
    expect(h.recent()).toHaveLength(1);
    expect(h.recent()[0]).toMatchObject({ id: '000000000001', youtubeId: ID });
    vi.advanceTimersByTime(5000);
    watch(h, [playing({ appId: 'youtube', title: 'A video', youtubeId: 'AAAAAAAAAAA' })], 30);
    expect(h.recent().map((i) => i.youtubeId)).toEqual(['AAAAAAAAAAA', ID]);
  });
  it('answers newest first, by app and up to a limit, with copies', () => {
    const h = history();
    watch(h, [playing()], 30);
    vi.advanceTimersByTime(5000);
    watch(h, [playing({ appId: 'youtube', title: 'A video' })], 30);
    expect(h.recent().map((i) => i.appId)).toEqual(['youtube', 'netflix']);
    expect(h.recent(1).map((i) => i.appId)).toEqual(['youtube']);
    expect(h.recent(10, 'netflix').map((i) => i.title)).toEqual(['A film']);
    h.recent()[0]!.title = 'changed';
    expect(h.recent()[0]!.title).toBe('A video');
    expect(h.get(h.recent()[1]!.id)).toMatchObject({ title: 'A film' });
    expect(h.get('ffffffffffff')).toBeUndefined();
  });

  it('writes a private file in a private folder, atomically and not on every reading', () => {
    const old = process.umask(0);
    try {
      const h = history();
      watch(h, [playing()], 30);
      expect(existsSync(file)).toBe(false); // waits a moment for more
      vi.advanceTimersByTime(2000);
      expect(stored()).toHaveLength(1);
      expect(mode(join(state, 'sofa-launcher'))).toBe(0o700);
      expect(mode(file)).toBe(0o600);
      expect(readdirSync(join(state, 'sofa-launcher'))).toEqual(['watch-history.json']); // no temporary file left
      const first = readFileSync(file, 'utf8');
      watch(h, [playing()], 40);
      expect(readFileSync(file, 'utf8')).toBe(first); // "still playing" is written once a minute, not every 5 s
      vi.advanceTimersByTime(60_000);
      expect(stored()[0]!.lastSeenAt).toBe('2026-12-07T20:01:12.000Z');
      watch(h, [playing({ title: 'Another film' })], 30);
      h.dispose(); // quitting writes what was waiting
      expect(stored().map((i) => i.title)).toEqual(['Another film', 'A film']);
    } finally { process.umask(old); }
  });
  it('tightens a folder left open and reads the history back on the next start', () => {
    mkdirSync(join(state, 'sofa-launcher'), { recursive: true, mode: 0o755 });
    const h = history();
    watch(h, [playing({ appId: 'youtube', title: 'A video', youtubeId: ID })], 30);
    h.dispose();
    expect(mode(join(state, 'sofa-launcher'))).toBe(0o700);
    const again = history();
    expect(again.recent()).toEqual(h.recent());
    expect(again.recent()[0]).toMatchObject({ id: '000000000001', youtubeId: ID });
  });
  it('refuses a folder that is a link: nothing is written through it, or read from it', () => {
    const elsewhere = join(home, 'elsewhere');
    mkdirSync(elsewhere);
    mkdirSync(state);
    symlinkSync(elsewhere, join(state, 'sofa-launcher'));
    writeFileSync(join(elsewhere, 'watch-history.json'), JSON.stringify({ version: 1, items: [item(1)] }));
    const before = readFileSync(join(elsewhere, 'watch-history.json'), 'utf8');
    const h = history();
    expect(h.recent()).toEqual([]);
    watch(h, [playing()], 30);
    vi.advanceTimersByTime(2000);
    expect(readFileSync(join(elsewhere, 'watch-history.json'), 'utf8')).toBe(before);
    expect(readdirSync(elsewhere)).toEqual(['watch-history.json']);
    expect(logs.filter((l) => l.includes('could not be written'))).toHaveLength(1);
    expect(h.recent()).toHaveLength(1); // still remembered while Sofa runs
  });
  it('does not read a history file that is a link', () => {
    writeFileSync(join(home, 'other.json'), JSON.stringify({ version: 1, items: [item(1)] }));
    mkdirSync(join(state, 'sofa-launcher'), { recursive: true });
    symlinkSync(join(home, 'other.json'), file);
    expect(history().recent()).toEqual([]);
  });
  it('starts empty from a damaged file, says so once, and never quotes it', () => {
    for (const raw of [`{"version":1,"items":[{"title":"${SECRET}"`, `"${SECRET}"`, '[]', '{"items":{}}', 'null', '']) {
      logs = [];
      seed(null, raw);
      const h = history();
      expect(h.recent(), raw).toEqual([]);
      h.recent();
      h.observe([]);
      expect(logs, raw).toHaveLength(1);
      expect(logs[0]).toContain('could not be read as a watch history');
      expect(logs.join('\n')).not.toContain(SECRET);
    }
  });
  it('drops stored items that are not items, and anything past fifty', () => {
    seed([
      item(1), { ...item(2), id: 'nope' }, { ...item(3), appId: '../etc' }, { ...item(4), title: '' }, { ...item(5), lastSeenAt: 'yesterday' },
      { ...item(6), youtubeId: 'https://www.youtube.com/watch?v=x' }, { ...item(7), title: 'https://example.com/a' }, { ...item(8), youtubeId: ID }, item(1), 'text', null,
    ]);
    expect(history().recent().map((i) => i.title)).toEqual(['Film 8', 'Film 1']);
    expect(parseWatchHistory(JSON.stringify({ items: Array.from({ length: 80 }, (_, n) => item(n)) }))).toHaveLength(MAX_ITEMS);
    expect(() => parseWatchHistory('{}')).toThrow();
  });

  it('watch_history = false stops recording and deletes the file, and on again starts empty', () => {
    seed([item(1)]);
    const h = history();
    expect(h.recent()).toHaveLength(1);
    on = false;
    expect(h.active()).toBe(false);
    expect(existsSync(file)).toBe(false);
    watch(h, [playing()], 120);
    vi.advanceTimersByTime(120_000);
    expect(h.recent()).toEqual([]);
    expect(h.get(item(1).id)).toBeUndefined();
    expect(existsSync(file)).toBe(false);
    on = true;
    expect(h.recent()).toEqual([]);
    watch(h, [playing()], 30);
    vi.advanceTimersByTime(2000);
    expect(stored().map((i) => i.title)).toEqual(['A film']);
  });
  it('deletes a file left by an earlier run when it starts switched off, without reading it', () => {
    seed(null, `{"items":[{"title":"${SECRET}"`);
    on = false;
    const h = history();
    expect(h.active()).toBe(false);
    expect(existsSync(file)).toBe(false);
    expect(logs).toEqual([]);
  });
  it('drops a write that was waiting when it is switched off', () => {
    const h = history();
    watch(h, [playing()], 30);
    on = false;
    h.active();
    vi.advanceTimersByTime(120_000);
    h.dispose();
    expect(existsSync(file)).toBe(false);
  });
  it('Clear forgets everything and deletes the file; what is playing must play again to return', () => {
    const h = history();
    watch(h, [playing()], 30);
    vi.advanceTimersByTime(2000);
    expect(existsSync(file)).toBe(true);
    h.clear();
    expect(h.recent()).toEqual([]);
    expect(existsSync(file)).toBe(false);
    vi.advanceTimersByTime(5000);
    watch(h, [playing()], 25);
    expect(h.recent()).toEqual([]);
    vi.advanceTimersByTime(5000);
    h.observe([playing()]);
    expect(h.recent()).toHaveLength(1);
  });
  it('in demo mode never reads or writes', () => {
    seed([item(1)]);
    const before = readFileSync(file, 'utf8');
    const h = history({ demo: true });
    expect(h.path).toBeNull();
    expect(h.active()).toBe(false);
    watch(h, [playing()], 120);
    h.clear();
    h.dispose();
    vi.advanceTimersByTime(120_000);
    expect(h.recent()).toEqual([]);
    expect(readFileSync(file, 'utf8')).toBe(before);
    on = false;
    expect(h.active()).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe(before); // not even the setting deletes it in a demo
  });
  it('never puts a title in the log', () => {
    const h = history();
    watch(h, [playing({ title: SECRET })], 60);
    vi.advanceTimersByTime(2000);
    rmSync(join(state, 'sofa-launcher'), { recursive: true });
    writeFileSync(join(state, 'sofa-launcher'), 'in the way'); // now neither writing nor deleting works
    watch(h, [playing({ title: `${SECRET} 2` })], 60);
    vi.advanceTimersByTime(60_000);
    h.clear();
    on = false;
    h.active();
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join('\n')).not.toContain('Private');
  });

  describe('fed by the now-playing reporter', () => {
    const runtime = () => join(home, 'run');
    function reporter(h: WatchHistory, media: () => PlayerReading[], over: Partial<ConstructorParameters<typeof NowPlayingReporter>[0]> = {}) {
      mkdirSync(runtime(), { recursive: true });
      const readPlayers = vi.fn(async () => media());
      const r = new NowPlayingReporter({
        version: '1', enabled: () => true, snapshot: () => ({ screen: 'app', foreground: { appId: 'youtube', name: 'YouTube' }, pip: null, likely: ['youtube'] }),
        readPlayers, history: h, env: { XDG_RUNTIME_DIR: runtime() }, log: (l) => logs.push(l), ...over,
      });
      return { r, readPlayers };
    }
    const video = () => [playing({ appId: 'youtube', title: 'A video', youtubeId: ID })];

    it('records from the reporter’s own five-second readings, and the report stays free of ids', async () => {
      const h = history();
      const { r, readPlayers } = reporter(h, video);
      r.start();
      await vi.advanceTimersByTimeAsync(29_000);
      expect(h.recent()).toEqual([]);
      await vi.advanceTimersByTimeAsync(3000);
      expect(h.recent()).toMatchObject([{ appId: 'youtube', title: 'A video', youtubeId: ID }]);
      expect(readPlayers.mock.calls.length).toBeLessThanOrEqual(8); // one poller: every 5 s
      const report = readFileSync(join(runtime(), 'sofa-launcher', 'now-playing.json'), 'utf8');
      expect(report).toContain('A video');
      expect(report).not.toContain(ID);
      r.dispose();
    });
    it('keeps reading the players for the history when now playing is not shared', async () => {
      const h = history();
      for (const over of [{ enabled: () => false }, { env: {} }]) {
        const { r } = reporter(h, video, over);
        r.start();
        await vi.advanceTimersByTimeAsync(36_000);
        expect(h.recent()).toHaveLength(1);
        expect(existsSync(join(runtime(), 'sofa-launcher', 'now-playing.json'))).toBe(false);
        r.dispose();
        h.clear();
      }
    });
    it('stops asking the players when neither is wanted, and notices the setting by itself', async () => {
      const h = history();
      const { r, readPlayers } = reporter(h, video, { enabled: () => false });
      r.start();
      await vi.advanceTimersByTimeAsync(40_000);
      vi.advanceTimersByTime(2000);
      expect(existsSync(file)).toBe(true);
      on = false;
      await vi.advanceTimersByTimeAsync(1000);
      expect(existsSync(file)).toBe(false);
      const calls = readPlayers.mock.calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(readPlayers.mock.calls.length).toBe(calls);
      r.dispose();
    });
    it('still shares now playing when the history is off or missing', async () => {
      on = false;
      const { r } = reporter(history(), video);
      r.start();
      await vi.advanceTimersByTimeAsync(1000);
      expect(readFileSync(join(runtime(), 'sofa-launcher', 'now-playing.json'), 'utf8')).toContain('A video');
      r.dispose();
      expect(existsSync(file)).toBe(false);
    });
  });
});

describe('watch_history', () => {
  it('is on unless switched off, and must be a boolean', () => {
    expect(parseConfig('').watchHistory).toBe(true);
    expect(parseConfig(SEED_CONFIG).watchHistory).toBe(true);
    expect(parseConfig('watch_history = false\n[ui]\ntheme = "nodie"').watchHistory).toBe(false);
    expect(parseConfig(SEED_CONFIG.replace('# watch_history = false', 'watch_history = false')).watchHistory).toBe(false);
    expect(() => parseConfig('watch_history = "no"')).toThrow(/watch_history/);
    expect(() => parseConfig('watch_history = 0')).toThrow(/watch_history/);
  });
});

describe('recent and resume: the requests', () => {
  const line = (body: unknown) => JSON.stringify(body);
  it('accepts them and fills in the limit', () => {
    expect(parseRequest(line({ v: 1, cmd: 'recent' }))).toEqual({ cmd: 'recent', limit: 10 });
    expect(parseRequest(line({ v: 1, cmd: 'recent', appId: 'youtube', limit: 20 }))).toEqual({ cmd: 'recent', appId: 'youtube', limit: 20 });
    expect(parseRequest(line({ v: 1, cmd: 'recent', limit: 1 }))).toEqual({ cmd: 'recent', limit: 1 });
    expect(parseRequest(line({ v: 1, cmd: 'resume', id: '0123456789ab' }))).toEqual({ cmd: 'resume', id: '0123456789ab' });
  });
  it('refuses anything outside the contract', () => {
    const bad: unknown[] = [
      { v: 1, cmd: 'recent', limit: 0 }, { v: 1, cmd: 'recent', limit: 21 }, { v: 1, cmd: 'recent', limit: 2.5 }, { v: 1, cmd: 'recent', limit: '5' }, { v: 1, cmd: 'recent', limit: null },
      { v: 1, cmd: 'recent', appId: 'https://evil.example' }, { v: 1, cmd: 'recent', appId: 7 }, { v: 1, cmd: 'recent', appId: null }, { v: 1, cmd: 'recent', since: 'yesterday' }, { v: 1, cmd: 'recent', id: '0123456789ab' },
      { v: 1, cmd: 'resume' }, { v: 1, cmd: 'resume', id: '0123456789AB' }, { v: 1, cmd: 'resume', id: '0123456789a' }, { v: 1, cmd: 'resume', id: '0123456789abc' }, { v: 1, cmd: 'resume', id: 7 },
      { v: 1, cmd: 'resume', id: ID }, { v: 1, cmd: 'resume', id: '0123456789ab', url: `https://www.youtube.com/watch?v=${ID}` }, { v: 1, cmd: 'resume', id: '0123456789ab', youtubeId: ID },
      { v: 1, cmd: 'resume', id: '0123456789ab', appId: 'youtube' }, { v: 1, cmd: 'resume', id: 'https://e.xy' },
    ];
    for (const body of bad) expect(parseRequest(line(body)), line(body)).toMatchObject({ ok: false, error: 'invalid' });
  });
  it('does not count recent against the rate limit, but does count resume; neither logs a title', async () => {
    const logs: string[] = [];
    const dispatch = vi.fn(async (request: ControlRequest) => request.cmd === 'recent'
      ? { ok: true as const, items: [{ id: '0123456789ab', appId: 'youtube', appName: 'YouTube', title: SECRET, at: '2026-12-07T20:00:00.000Z', resume: 'exact' as const }] }
      : { ok: true as const });
    const limiter = new RateLimiter(2, 60_000);
    for (let i = 0; i < 5; i++) expect(await handleLine(line({ v: 1, cmd: 'recent', appId: 'youtube' }), dispatch, limiter, (l) => logs.push(l))).toMatchObject({ ok: true });
    expect(await handleLine(line({ v: 1, cmd: 'resume', id: '0123456789ab' }), dispatch, limiter, (l) => logs.push(l))).toEqual({ ok: true });
    expect(await handleLine(line({ v: 1, cmd: 'resume', id: '0123456789ab' }), dispatch, limiter, (l) => logs.push(l))).toEqual({ ok: true });
    expect(await handleLine(line({ v: 1, cmd: 'resume', id: '0123456789ab' }), dispatch, limiter, (l) => logs.push(l))).toMatchObject({ ok: false, error: 'rate_limited' });
    expect(await handleLine(line({ v: 1, cmd: 'recent' }), dispatch, limiter, (l) => logs.push(l))).toMatchObject({ ok: true });
    expect(logs[0]).toBe('Control: recent youtube ok');
    expect(logs[5]).toBe('Control: resume 0123456789ab ok');
    expect(logs.join('\n')).not.toContain('Private');
  });
});

describe('recent and resume: the dispatcher', () => {
  const TILES: ControlApp[] = [
    { id: 'youtube', name: 'YouTube', type: 'web' }, { id: 'netflix', name: 'Netflix', type: 'web' }, { id: 'jellyfin', name: 'Jellyfin', type: 'desktop' },
    { id: 'secret', name: 'Hidden', type: 'web' },
  ];
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 7, 20, minute)).toISOString();
  const ITEMS: WatchItem[] = [
    { id: '000000000005', appId: 'youtube', appName: 'YouTube', title: 'A video without an id', startedAt: at(40), lastSeenAt: at(50) },
    { id: '000000000004', appId: 'secret', appName: 'Hidden', title: 'On a hidden tile', startedAt: at(30), lastSeenAt: at(40) },
    { id: '000000000003', appId: 'jellyfin', appName: 'Jellyfin', title: 'S2:E5 The Bells', startedAt: at(20), lastSeenAt: at(30) },
    { id: '000000000002', appId: 'netflix', appName: 'Netflix', title: 'A film', startedAt: at(10), lastSeenAt: at(20), youtubeId: ID },
    { id: '000000000001', appId: 'youtube', appName: 'YouTube', title: `A long video title ${'x'.repeat(80)}`, startedAt: at(0), lastSeenAt: at(10), youtubeId: ID },
  ];
  function dispatcher(over: Partial<ControlActions> = {}) {
    const toasts: string[] = [];
    let enabled = true;
    const actions = {
      visible: (id: string) => TILES.find((a) => a.id === id && a.id !== 'secret'),
      app: (id: string) => TILES.find((a) => a.id === id),
      tiles: async () => [],
      screen: () => ({ screen: 'home' as const, pip: null }),
      locked: vi.fn(async () => false),
      busy: vi.fn(() => false),
      current: async () => null,
      open: vi.fn(async () => ({ ok: true })),
      startPip: vi.fn(async () => ({ ok: true })),
      pair: () => null,
      placeInset: vi.fn(async () => undefined),
      insetShown: () => true,
      closePip: vi.fn(async () => undefined),
      canSearch: (id: string) => id === 'netflix' || id === 'youtube',
      search: vi.fn(async () => ({ ok: true })),
      history: {
        enabled: () => enabled,
        recent: (limit: number, appId?: string) => ITEMS.filter((i) => !appId || i.appId === appId).slice(0, limit),
        get: (id: string) => ITEMS.find((i) => i.id === id),
      },
      canWatch: (id: string) => id === 'youtube',
      watch: vi.fn(async () => ({ ok: true })),
      home: vi.fn(async () => undefined),
      media: vi.fn(async () => 'ok' as const),
      background: vi.fn(() => 'midnight' as const),
      setBackground: vi.fn(async () => ({ ok: true })),
      toast: (text: string) => { toasts.push(text); },
      notify: vi.fn(() => undefined),
      dictation: { giveWay: <T>(_cmd: string, go: () => Promise<T>) => go(), listen: async () => ({ ok: true as const, text: '' }) },
      ...over,
    } satisfies ControlActions;
    return { actions, toasts, dispatch: createControlDispatcher(actions), off: () => { enabled = false; } };
  }

  it('lists what was watched, newest first, saying how each can be opened again', async () => {
    const { dispatch, toasts } = dispatcher();
    expect(await dispatch({ cmd: 'recent', limit: 10 })).toEqual({
      ok: true,
      items: [
        { id: '000000000005', appId: 'youtube', appName: 'YouTube', title: 'A video without an id', at: at(50), resume: 'search' },
        { id: '000000000003', appId: 'jellyfin', appName: 'Jellyfin', title: 'S2:E5 The Bells', at: at(30), resume: 'none' },
        { id: '000000000002', appId: 'netflix', appName: 'Netflix', title: 'A film', at: at(20), resume: 'search' }, // an id is only used on the YouTube tile
        { id: '000000000001', appId: 'youtube', appName: 'YouTube', title: ITEMS[4]!.title, at: at(10), resume: 'exact' },
      ],
    });
    expect(toasts).toEqual([]);
  });
  it('never gives out a video id, an address or a start time', async () => {
    const reply = JSON.stringify(await dispatcher().dispatch({ cmd: 'recent', limit: 20 }));
    expect(reply).not.toContain(ID);
    expect(reply).not.toMatch(/https?:|youtubeId|startedAt|lastSeenAt/);
  });
  it('keeps to one app and to the limit, counting only tiles on the home screen', async () => {
    const { dispatch } = dispatcher();
    expect(await dispatch({ cmd: 'recent', appId: 'youtube', limit: 10 })).toMatchObject({ items: [{ id: '000000000005' }, { id: '000000000001' }] });
    expect(await dispatch({ cmd: 'recent', limit: 2 })).toMatchObject({ items: [{ id: '000000000005' }, { id: '000000000003' }] });
    expect(await dispatch({ cmd: 'recent', appId: 'secret', limit: 10 })).toMatchObject({ ok: false, error: 'unknown_app' });
    expect(await dispatch({ cmd: 'recent', appId: 'nowhere', limit: 10 })).toMatchObject({ ok: false, error: 'unknown_app' });
  });
  it('answers recent while busy, but nothing of the history while locked', async () => {
    expect(await dispatcher({ busy: () => true }).dispatch({ cmd: 'recent', limit: 10 })).toMatchObject({ ok: true });
    const { dispatch, actions } = dispatcher({ locked: async () => true, busy: () => true });
    expect(await dispatch({ cmd: 'recent', limit: 10 })).toEqual({ ok: false, error: 'locked', message: 'The screen is locked' });
    expect(await dispatch({ cmd: 'resume', id: '000000000001' })).toMatchObject({ ok: false, error: 'locked' });
    expect(actions.watch).not.toHaveBeenCalled();
  });
  it('says so when the history is switched off', async () => {
    const { dispatch, off, actions } = dispatcher();
    off();
    expect(await dispatch({ cmd: 'recent', limit: 10 })).toEqual({ ok: false, error: 'invalid', message: 'Watch history is off' });
    expect(await dispatch({ cmd: 'resume', id: '000000000001' })).toEqual({ ok: false, error: 'invalid', message: 'Watch history is off' });
    expect(actions.watch).not.toHaveBeenCalled();
  });

  it('resumes a YouTube video at the video itself, from the stored id', async () => {
    const { dispatch, actions, toasts } = dispatcher();
    expect(await dispatch({ cmd: 'resume', id: '000000000001' })).toEqual({ ok: true });
    expect(actions.watch).toHaveBeenCalledWith('youtube', ID);
    expect(actions.search).not.toHaveBeenCalled();
    expect(toasts).toEqual([`Nodie: opening “A long video title ${'x'.repeat(40)}…” on YouTube`]);
    expect([...toasts[0]!.match(/“(.*)”/)![1]!]).toHaveLength(60);
  });
  it('searches for the title when there is no id, or the app is not the YouTube tile', async () => {
    const { dispatch, actions, toasts } = dispatcher();
    expect(await dispatch({ cmd: 'resume', id: '000000000005' })).toEqual({ ok: true });
    expect(actions.search).toHaveBeenLastCalledWith('youtube', 'A video without an id');
    expect(await dispatch({ cmd: 'resume', id: '000000000002' })).toEqual({ ok: true });
    expect(actions.search).toHaveBeenLastCalledWith('netflix', 'A film');
    expect(actions.watch).not.toHaveBeenCalled();
    expect(toasts.at(-1)).toBe('Nodie: opening “A film” on Netflix');
  });
  it('refuses an app that can do neither, an unknown id and a tile no longer on Home', async () => {
    const { dispatch, actions, toasts } = dispatcher();
    expect(await dispatch({ cmd: 'resume', id: '000000000003' })).toEqual({ ok: false, error: 'invalid', message: 'Can’t reopen that' });
    expect(await dispatch({ cmd: 'resume', id: 'ffffffffffff' })).toMatchObject({ ok: false, error: 'unknown_item' });
    expect(await dispatch({ cmd: 'resume', id: '000000000004' })).toMatchObject({ ok: false, error: 'unknown_app' });
    expect(actions.watch).not.toHaveBeenCalled();
    expect(actions.search).not.toHaveBeenCalled();
    expect(toasts).toEqual([]);
  });
  it('reports an app that would not open', async () => {
    const { dispatch } = dispatcher({ watch: vi.fn(async () => ({ ok: false, message: 'Couldn’t restart YouTube' })) });
    expect(await dispatch({ cmd: 'resume', id: '000000000001' })).toEqual({ ok: false, error: 'failed', message: 'Couldn’t restart YouTube' });
  });
});
