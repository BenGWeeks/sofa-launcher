import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseConfig, SEED_CONFIG } from '../src/main/config';
import {
  NodiePresenceSender, lockProbeSaysAway, nodiePresence, nodieSocketPath, presenceCommand, presenceFrame, sendPresenceToSocket,
  type NodiePresence, type NodiePresenceDeps, type NodiePresenceState,
  nodieStillAway,
} from '../src/main/nodie-presence';

const state = (over: Partial<NodiePresenceState> = {}): NodiePresenceState => ({
  homeInFront: false, panelOpen: false, locked: false, foregroundId: null, lastAppId: null, pip: { active: false }, ...over,
});

describe('nodiePresence', () => {
  const rows: [string, Partial<NodiePresenceState>, NodiePresence][] = [
    ['Nod.ie in front', { foregroundId: 'nodie', lastAppId: 'nodie' }, 'here'],
    ['Nod.ie in front after the panel closed (foreground forgotten)', { lastAppId: 'nodie' }, 'here'],
    ['the main window of a pair', { pip: { active: true, baseId: 'nodie', insetId: 'netflix', focused: 'inset' }, lastAppId: 'netflix' }, 'here'],
    ['the inset of a pair', { pip: { active: true, baseId: 'netflix', insetId: 'nodie', focused: 'base' }, lastAppId: 'netflix' }, 'here'],
    ['under a pinned camera', { pip: { active: true, pinned: true, baseId: 'nodie', insetId: 'front-door' }, lastAppId: 'front-door' }, 'here'],
    ['Home over her', { homeInFront: true, lastAppId: 'nodie' }, 'away'],
    ['Home over a pair she is in', { homeInFront: true, pip: { active: true, baseId: 'netflix', insetId: 'nodie' } }, 'away'],
    ['the panel over her', { panelOpen: true, lastAppId: 'nodie' }, 'away'],
    ['the panel over a pair she is in', { panelOpen: true, pip: { active: true, baseId: 'nodie', insetId: 'netflix' } }, 'away'],
    ['another app in front', { foregroundId: 'netflix', lastAppId: 'netflix' }, 'away'],
    ['another app in front, opened after her', { foregroundId: 'netflix', lastAppId: 'nodie' }, 'away'],
    ['a pair without her, though she was the last app', { pip: { active: true, baseId: 'netflix', insetId: 'youtube' }, lastAppId: 'nodie' }, 'away'],
    ['a locked screen', { locked: true, foregroundId: 'nodie', lastAppId: 'nodie' }, 'away'],
    ['nothing open', {}, 'away'],
  ];
  it.each(rows)('%s', (_name, over, expected) => {
    expect(nodiePresence(state(over))).toBe(expected);
  });
});

describe('lockProbeSaysAway', () => {
  it('reads the session state', () => {
    expect(lockProbeSaysAway(null, 'LockedHint=no\nActive=yes\n')).toBe(false);
    expect(lockProbeSaysAway(null, 'LockedHint=yes\nActive=yes\n')).toBe(true);
    expect(lockProbeSaysAway(null, 'LockedHint=no\nActive=no\n')).toBe(true);
  });
  it('counts a probe that failed as locked, so a locked Nod.ie can never go on listening', () => {
    expect(lockProbeSaysAway(new Error('loginctl timed out'), '')).toBe(true);
    expect(lockProbeSaysAway(new Error('exit 1'), 'LockedHint=no\nActive=yes\n')).toBe(true);
    expect(nodiePresence(state({ foregroundId: 'nodie', locked: lockProbeSaysAway(new Error('gone'), '') }))).toBe('away');
  });
});

describe('presenceCommand', () => {
  it('adds the switch to the launch command, with ~ expanded and no shell', () => {
    expect(presenceCommand({ command: ['~/.local/bin/nodie-desktop', '--tv'] }, 'away', '/home/tv'))
      .toEqual(['/home/tv/.local/bin/nodie-desktop', ['--tv', '--presence=away']]);
    expect(presenceCommand({ command: ['electron', '/opt/nodie'] }, 'here')).toEqual(['electron', ['/opt/nodie', '--presence=here']]);
  });
  it('is null without a command', () => {
    expect(presenceCommand(undefined, 'away')).toBeNull();
    expect(presenceCommand({ command: [] }, 'away')).toBeNull();
    expect(presenceCommand({}, 'away')).toBeNull();
  });
});

describe('Nod.ie socket', () => {
  let dir: string | undefined;
  let server: Server | undefined;
  afterEach(async () => {
    await new Promise<void>((resolve) => server ? server.close(() => resolve()) : resolve());
    server = undefined;
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('is under the runtime folder, when there is one', () => {
    expect(nodieSocketPath('/run/user/1000')).toBe('/run/user/1000/nodie/voice.sock');
    expect(nodieSocketPath('')).toBeNull();
    expect(nodieSocketPath('run/user/1000')).toBeNull();
  });

  it('frames the header as kind J, length (u32 big-endian), JSON', () => {
    const frame = presenceFrame('away');
    const json = '{"v":1,"type":"presence","value":"away"}';
    expect(frame[0]).toBe(0x4a);
    expect(frame.readUInt32BE(1)).toBe(Buffer.byteLength(json));
    expect(frame.subarray(5).toString('utf8')).toBe(json);
    expect(JSON.parse(presenceFrame('here').subarray(5).toString('utf8'))).toEqual({ v: 1, type: 'presence', value: 'here' });
  });

  /** A stand-in for Nod.ie's socket: answers each frame with `answer(request)`, then closes. */
  async function nodie(answer: (request: { value?: string }) => Buffer | null): Promise<{ path: string; received: Buffer[] }> {
    dir = mkdtempSync(join(tmpdir(), 'sofa-nodie-'));
    const path = join(dir, 'voice.sock');
    const received: Buffer[] = [];
    server = createServer((socket) => {
      socket.on('error', () => undefined);
      socket.on('data', (chunk) => {
        received.push(chunk);
        const reply = answer(JSON.parse(chunk.subarray(5).toString('utf8')) as { value?: string });
        if (reply) socket.end(reply);
      });
    });
    await new Promise<void>((resolve) => server!.listen(path, () => resolve()));
    return { path, received };
  }
  const frame = (value: unknown): Buffer => {
    const json = Buffer.from(JSON.stringify(value));
    const head = Buffer.alloc(5);
    head[0] = 0x4a;
    head.writeUInt32BE(json.length, 1);
    return Buffer.concat([head, json]);
  };

  it('sends the frame and succeeds when Nod.ie answers ok with the same word', async () => {
    const { path, received } = await nodie((request) => frame({ type: 'ok', presence: request.value }));
    expect(await sendPresenceToSocket(path, 'away')).toBe(true);
    expect(Buffer.concat(received)).toEqual(presenceFrame('away'));
    expect(await sendPresenceToSocket(path, 'here')).toBe(true);
  });

  it('reads an answer that arrives in pieces', async () => {
    dir = mkdtempSync(join(tmpdir(), 'sofa-nodie-'));
    const path = join(dir, 'voice.sock');
    const reply = frame({ type: 'ok', presence: 'away' });
    server = createServer((socket) => {
      socket.once('data', () => { socket.write(reply.subarray(0, 3)); setTimeout(() => socket.end(reply.subarray(3)), 20); });
    });
    await new Promise<void>((resolve) => server!.listen(path, () => resolve()));
    expect(await sendPresenceToSocket(path, 'away')).toBe(true);
  });

  it.each([
    ['an error', () => frame({ type: 'error', code: 'invalid' })],
    ['ok for the other word', () => frame({ type: 'ok', presence: 'here' })],
    ['a pong', () => frame({ type: 'pong', v: 1, busy: false, presence: 'away' })],
    ['not a J frame', () => Buffer.from('HTTP/1.1 400 Bad Request\r\n\r\n')],
    ['broken JSON', () => Buffer.concat([Buffer.from([0x4a, 0, 0, 0, 2]), Buffer.from('{x')])],
    ['a close without an answer', () => Buffer.alloc(0)],
  ])('is false when Nod.ie answers %s, so her command is used', async (_name, reply) => {
    const { path } = await nodie(reply);
    expect(await sendPresenceToSocket(path, 'away')).toBe(false);
  });

  it('is false when no answer comes in time', async () => {
    const { path } = await nodie(() => null);
    expect(await sendPresenceToSocket(path, 'away', 50)).toBe(false);
  });

  it('is false without a socket (Nod.ie is not running, or is an older one)', async () => {
    dir = mkdtempSync(join(tmpdir(), 'sofa-nodie-'));
    expect(await sendPresenceToSocket(join(dir, 'voice.sock'), 'away')).toBe(false);
    expect(await sendPresenceToSocket(null, 'away')).toBe(false);
  });
});

function fixture(over: Partial<NodiePresenceDeps> = {}) {
  /** Each send through her command: the word and when. */
  const sent: { presence: string; at: number }[] = [];
  const lines: string[] = [];
  const world = { clock: 0, pid: 100 as number | null };
  const deps = {
    pid: vi.fn(async () => world.pid),
    command: (presence: NodiePresence): [string, string[]] | null => ['nodie', [`--presence=${presence}`]],
    run: vi.fn(async (_file: string, args: string[]) => { sent.push({ presence: args[0]!.slice('--presence='.length), at: world.clock }); }),
    log: (line: string) => { lines.push(line); },
    delay: async (ms: number) => { world.clock += ms; },
    now: () => world.clock,
    ...over,
  };
  const words = () => sent.map((s) => s.presence);
  return { sender: new NodiePresenceSender(deps), deps, sent, words, lines, world, advance: (ms: number) => { world.clock += ms; } };
}
/** Let every pending promise of the sender run. */
const settle = async () => { for (let n = 0; n < 3; n++) { for (let i = 0; i < 30; i++) await Promise.resolve(); await new Promise((resolve) => setTimeout(resolve, 0)); } };

describe('NodiePresenceSender', () => {
  it('the timer sends only when the word differs from what she was told', async () => {
    const f = fixture();
    f.sender.tick('away');
    await settle();
    for (let i = 0; i < 20; i++) { f.advance(3000); f.sender.tick('away'); await settle(); }
    expect(f.words()).toEqual(['away']);
    expect(f.lines).toEqual(['Nodie: presence away']);
    f.sender.tick('here');
    await settle();
    for (let i = 0; i < 200; i++) { f.advance(3000); f.sender.tick('here'); await settle(); }
    expect(f.words()).toEqual(['away', 'here']); // "here" is never repeated
  });

  it('a real change sends the same word again: shown from her tray icon over a film, then Home', async () => {
    const f = fixture();
    f.sender.changed('away'); // a film in front
    await settle();
    // Her tray icon shows her: Sofa still works out "away", but she now believes "here".
    f.advance(10_000);
    f.sender.changed('away'); // Home
    await settle();
    expect(f.words()).toEqual(['away', 'away']);
  });

  it('a burst of changes is one send of the newest word, at most one every 2 s', async () => {
    const f = fixture();
    f.sender.changed('away');
    await settle();
    expect(f.sent).toHaveLength(1);
    // Home blurs, hides, the app comes forward, the pair starts: one after the other.
    f.sender.changed('here');
    f.sender.changed('away');
    f.sender.changed('away');
    f.sender.changed('here');
    await settle();
    f.sender.changed('here');
    await settle();
    expect(f.words()).toEqual(['away', 'here', 'here']);
    for (let i = 1; i < f.sent.length; i++) expect(f.sent[i]!.at - f.sent[i - 1]!.at).toBeGreaterThanOrEqual(2000);
  });

  it('never runs two commands at once: changes during a send wait for it, and the newest wins', async () => {
    let active = 0;
    let most = 0;
    const releases: (() => void)[] = [];
    const finished: string[] = [];
    const f = fixture({
      run: vi.fn(async (_file: string, args: string[]) => {
        most = Math.max(most, ++active);
        await new Promise<void>((resolve) => releases.push(resolve));
        active--;
        finished.push(args[0]!);
      }),
    });
    f.sender.changed('away');
    await settle();
    f.sender.changed('here');
    f.sender.changed('away');
    f.sender.changed('here');
    await settle();
    expect(releases).toHaveLength(1); // the first is still running; nothing else started
    releases.shift()!();
    await settle();
    expect(releases).toHaveLength(1); // only the newest state follows
    releases.shift()!();
    await settle();
    expect(finished).toEqual(['--presence=away', '--presence=here']);
    expect(most).toBe(1);
    expect(releases).toHaveLength(0);
  });

  it('a Nod.ie restarted by something else (a new process id) is told the current word again', async () => {
    const f = fixture();
    f.sender.tick('away');
    await settle();
    expect(f.words()).toEqual(['away']);
    f.world.pid = 200; // crashed and restarted, or started again at login
    f.advance(3000);
    f.sender.tick('away'); // too soon to look at her process again
    await settle();
    expect(f.words()).toEqual(['away']);
    f.advance(12_000);
    f.sender.tick('away');
    await settle();
    expect(f.words()).toEqual(['away', 'away']);
    // The same for "here", which is otherwise never repeated.
    f.sender.changed('here');
    await settle();
    f.world.pid = 300;
    f.advance(15_000);
    f.sender.tick('here');
    await settle();
    expect(f.words()).toEqual(['away', 'away', 'here', 'here']);
  });

  it('the timer looks at her process id every 15 s, not every tick', async () => {
    const f = fixture();
    f.sender.tick('here');
    await settle();
    const before = vi.mocked(f.deps.pid).mock.calls.length;
    for (let i = 0; i < 20; i++) { f.advance(3000); f.sender.tick('here'); await settle(); } // a minute
    expect(vi.mocked(f.deps.pid).mock.calls.length - before).toBe(4);
    expect(f.words()).toEqual(['here']);
  });

  it('sends nothing while Nod.ie is not running, and tells her when she appears', async () => {
    const f = fixture();
    f.world.pid = null;
    f.sender.changed('away');
    await settle();
    for (let i = 0; i < 10; i++) { f.advance(3000); f.sender.tick('away'); await settle(); }
    expect(f.sent).toEqual([]);
    f.world.pid = 100; // started outside Sofa
    f.advance(15_000);
    f.sender.tick('away');
    await settle();
    expect(f.words()).toEqual(['away']);
  });

  it('a Nod.ie opened through Sofa is told at once, a window merely brought forward is not', async () => {
    const f = fixture();
    f.sender.tick('away');
    await settle();
    f.sender.opened(); // the same process
    await settle();
    expect(f.words()).toEqual(['away']);
    f.sender.closed();
    f.world.pid = 200;
    f.sender.opened(); // no tick in between
    await settle();
    expect(f.words()).toEqual(['away', 'away']);
  });

  it('repeats "away" every 5 minutes through her command, without a line each time', async () => {
    const f = fixture();
    f.sender.changed('away');
    await settle();
    for (let i = 0; i < 99; i++) { f.advance(3000); f.sender.tick('away'); await settle(); } // 297 s
    expect(f.sent).toHaveLength(1);
    for (let i = 0; i < 100; i++) { f.advance(3000); f.sender.tick('away'); await settle(); } // 10 minutes in all
    expect(f.words()).toEqual(['away', 'away']);
    expect(f.lines).toEqual(['Nodie: presence away']);
  });

  it('prefers her socket, repeats "away" over it every 30 s, and falls back to her command', async () => {
    let socketUp = true;
    const socket = vi.fn(async () => socketUp);
    const f = fixture({ socket });
    f.sender.changed('away');
    await settle();
    expect(socket).toHaveBeenCalledExactlyOnceWith('away');
    expect(f.deps.run).not.toHaveBeenCalled();
    expect(f.lines).toEqual(['Nodie: presence away']);
    for (let i = 0; i < 20; i++) { f.advance(3000); f.sender.tick('away'); await settle(); } // a minute
    expect(socket).toHaveBeenCalledTimes(3);
    expect(f.deps.run).not.toHaveBeenCalled();
    socketUp = false; // an older Nod.ie, or the socket is gone
    f.sender.changed('here');
    await settle();
    expect(f.words()).toEqual(['here']);
    const g = fixture({ socket: vi.fn(async () => { throw new Error('EPIPE'); }) });
    g.sender.changed('away');
    await settle();
    expect(g.words()).toEqual(['away']);
  });

  /** A sender whose look before "away" is the real nodieStillAway over a pretend screen. */
  function onScreen(over: Partial<NodiePresenceDeps> = {}) {
    const screen = { active: 'netflix' as string | null, locked: false, home: false, panel: false };
    const stillAway = vi.fn(() => nodieStillAway({
      leaving: false, homeInFront: screen.home, panelOpen: screen.panel,
      locked: async () => screen.locked, activeAppId: async () => screen.active,
    }));
    return { screen, stillAway, ...fixture({ socket: vi.fn(async () => true), stillAway, ...over }) };
  }
  const socketWords = (f: ReturnType<typeof onScreen>) => vi.mocked(f.deps.socket!).mock.calls.map(([word]) => word);
  const ticks = async (f: ReturnType<typeof onScreen>, n: number) => { for (let i = 0; i < n; i++) { f.advance(3000); f.sender.tick('away'); await settle(); } };

  it('Nod.ie started by hand over a film is told "here" while her window is in front', async () => {
    const f = onScreen();
    f.sender.changed('away'); // Netflix in front
    await settle();
    // Restarted by hand: her window comes to the front, Sofa still believes Netflix.
    f.world.pid = 200;
    f.screen.active = 'nodie';
    await ticks(f, 5);
    expect(socketWords(f)).toEqual(['away', 'here']);
    expect(f.lines).toEqual(['Nodie: presence away', 'Nodie: presence here']);
    // She stays "here", looked at every tick, never flipped back.
    const looks = f.stillAway.mock.calls.length;
    await ticks(f, 20);
    expect(socketWords(f)).toEqual(['away', 'here']);
    expect(f.stillAway.mock.calls.length - looks).toBe(20);
  });

  it('shown from her tray icon (same process) she is told "here" at the next tick, over her socket', async () => {
    const f = onScreen();
    f.sender.changed('away');
    await settle();
    await ticks(f, 7); // 21 s behind the film: looked at every tick, nothing sent
    expect(f.stillAway).toHaveBeenCalledTimes(7);
    expect(socketWords(f)).toEqual(['away']);
    f.screen.active = 'nodie'; // her tray icon or hotkey, long before the 30 s repeat
    await ticks(f, 1);
    expect(socketWords(f)).toEqual(['away', 'here']);
    expect(f.lines).toEqual(['Nodie: presence away', 'Nodie: presence here']);
  });

  it('shown from her tray icon she is told "here" at the next tick through her command, which looking never starts', async () => {
    const f = onScreen({ socket: undefined });
    f.sender.changed('away');
    await settle();
    expect(f.words()).toEqual(['away']);
    await ticks(f, 40); // two minutes behind the film: a look every tick, not one Nod.ie process
    expect(f.stillAway).toHaveBeenCalledTimes(40);
    expect(f.deps.run).toHaveBeenCalledTimes(1);
    expect(vi.mocked(f.deps.pid).mock.calls.length).toBeLessThanOrEqual(10); // her process id still only every 15 s
    f.screen.active = 'nodie';
    await ticks(f, 1);
    expect(f.words()).toEqual(['away', 'here']);
    await ticks(f, 20); // still in front: looked at, never told again
    expect(f.words()).toEqual(['away', 'here']);
    f.screen.active = 'netflix';
    await ticks(f, 1);
    expect(f.words()).toEqual(['away', 'here', 'away']);
  });

  it('another window taking the front sends "away" at the next tick, then repeats as usual', async () => {
    const f = onScreen();
    f.sender.changed('away');
    await settle();
    f.world.pid = 200;
    f.screen.active = 'nodie';
    await ticks(f, 5);
    expect(socketWords(f)).toEqual(['away', 'here']);
    f.screen.active = 'netflix';
    await ticks(f, 1);
    expect(socketWords(f)).toEqual(['away', 'here', 'away']);
    expect(f.lines.at(-1)).toBe('Nodie: presence away');
    // Looked at every tick, but "away" is sent again only at the repeat's pace: twice a minute.
    const looks = f.stillAway.mock.calls.length;
    await ticks(f, 20);
    expect(f.stillAway.mock.calls.length - looks).toBe(20);
    expect(socketWords(f)).toEqual(['away', 'here', 'away', 'away', 'away']);
  });

  it('never "here" while locked, on Home or with the panel open, even with her window in front', async () => {
    for (const cover of ['locked', 'home', 'panel'] as const) {
      const f = onScreen();
      f.sender.changed('away');
      await settle();
      f.world.pid = 200;
      f.screen.active = 'nodie';
      await ticks(f, 5);
      expect(socketWords(f)).toEqual(['away', 'here']);
      f.screen[cover] = true;
      await ticks(f, 1);
      expect(socketWords(f), cover).toEqual(['away', 'here', 'away']);
      await ticks(f, 40); // two minutes covered
      expect(socketWords(f).slice(2).every((word) => word === 'away'), cover).toBe(true);
      // Covered from the start: a new Nod.ie is told "away", not "here".
      const g = onScreen();
      g.screen.active = 'nodie';
      g.screen[cover] = true;
      await ticks(g, 40);
      expect(socketWords(g), cover).not.toContain('here');
    }
  });

  it('a real change is never held back, and ends "in front by her window"', async () => {
    const f = onScreen();
    f.sender.changed('away');
    await settle();
    f.world.pid = 200;
    f.screen.active = 'nodie';
    await ticks(f, 5);
    expect(socketWords(f)).toEqual(['away', 'here']);
    const looks = f.stillAway.mock.calls.length;
    f.sender.changed('away'); // e.g. Home, sent at once without a look
    await settle();
    expect(socketWords(f)).toEqual(['away', 'here', 'away']);
    expect(f.stillAway.mock.calls.length).toBe(looks);
  });

  it('a "here" for her own window that keeps failing is tried again on the backoff, not every tick', async () => {
    const tries: { presence: string; at: number }[] = [];
    const f = onScreen({
      socket: undefined,
      run: vi.fn(async (_file: string, args: string[]) => {
        const presence = args[0]!.slice('--presence='.length);
        tries.push({ presence, at: f.world.clock });
        if (presence === 'here') throw new Error('Command failed: nodie --presence=here');
      }),
    });
    f.sender.changed('away');
    await settle();
    f.screen.active = 'nodie'; // shown from her tray icon; telling her keeps failing
    await ticks(f, 300); // 300 ticks (over 15 minutes), a look every tick
    const here = tries.filter((t) => t.presence === 'here');
    expect(tries.map((t) => t.presence)).toEqual(['away', ...here.map(() => 'here')]);
    expect(here).toHaveLength(6); // 0, 30 s, 1:30, 3:30, 7:30, 12:30
    const gaps = here.slice(1).map((t, i) => t.at - here[i]!.at);
    [30_000, 60_000, 120_000, 240_000, 300_000].forEach((least, i) => {
      expect(gaps[i]).toBeGreaterThanOrEqual(least);
      expect(gaps[i]).toBeLessThanOrEqual(least + 3300); // the first tick after the wait (each look's settle moves this clock 0.3 s)
    });
    expect(f.stillAway.mock.calls.length).toBeGreaterThanOrEqual(299);
    // Another window taking the front still sends "away" at the next tick.
    f.screen.active = 'netflix';
    await ticks(f, 1);
    expect(tries.at(-1)!.presence).toBe('away');
  });

  it('a "here" for her window is dropped when a real change comes while her process id is read', async () => {
    let onLookup: (() => void) | null = null;
    const f = onScreen({ pid: vi.fn(async () => { const fn = onLookup; onLookup = null; fn?.(); return 100; }) });
    f.sender.changed('away');
    await settle();
    f.screen.active = 'nodie';
    onLookup = () => { f.screen.home = true; f.sender.changed('away'); }; // Home comes up meanwhile
    await ticks(f, 1);
    expect(socketWords(f)).toEqual(['away', 'away']); // never "here" over Home
  });

  it('a look that fails counts as away', async () => {
    const f = fixture({ socket: vi.fn(async () => true), stillAway: vi.fn(async () => { throw new Error('xdotool gone'); }) });
    f.sender.changed('away');
    await settle();
    for (let i = 0; i < 20; i++) { f.advance(3000); f.sender.tick('away'); await settle(); }
    expect(vi.mocked(f.deps.socket!).mock.calls.map(([word]) => word)).toEqual(['away', 'away', 'away']);
  });

  it('survives a failing command: logs briefly, waits longer each time, and a real change still sends', async () => {
    let fail = true;
    const f = fixture({
      run: vi.fn(async (_file: string, args: string[]) => {
        if (fail) throw new Error('Command failed: nodie --presence=away\nstderr noise');
        f.sent.push({ presence: args[0]!.slice('--presence='.length), at: f.world.clock });
      }),
    });
    expect(() => f.sender.changed('away')).not.toThrow();
    await settle();
    expect(f.lines).toEqual(['Nodie: presence away failed: Command failed: nodie --presence=away']);
    for (let i = 0; i < 9; i++) { f.advance(3000); f.sender.tick('away'); await settle(); } // 27 s
    expect(f.deps.run).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 2; i++) { f.advance(3000); f.sender.tick('away'); await settle(); }
    expect(f.deps.run).toHaveBeenCalledTimes(2); // after 30 s
    for (let i = 0; i < 15; i++) { f.advance(3000); f.sender.tick('away'); await settle(); } // 45 s more: not yet
    expect(f.deps.run).toHaveBeenCalledTimes(2);
    fail = false;
    f.sender.changed('away');
    await settle();
    expect(f.words()).toEqual(['away']);
    f.sender.changed('here');
    await settle();
    expect(f.words()).toEqual(['away', 'here']);
  });

  it('never throws when her process cannot be looked up, and says so once, not every tick', async () => {
    const f = fixture({ pid: vi.fn(async () => { throw new Error('xdotool gone'); }) });
    f.sender.changed('away');
    await settle();
    for (let i = 0; i < 9; i++) { f.advance(3000); f.sender.tick('away'); await settle(); }
    expect(f.sent).toEqual([]);
    expect(f.lines).toEqual(['Nodie: presence failed: xdotool gone']);
    const g = fixture({ command: () => null });
    g.sender.changed('away');
    await settle();
    expect(g.sent).toEqual([]);
  });
});

describe('nodie_presence', () => {
  it('is on unless switched off', () => {
    expect(parseConfig('').nodiePresence).toBe(true);
    expect(parseConfig(SEED_CONFIG).nodiePresence).toBe(true);
    expect(parseConfig('nodie_presence = false').nodiePresence).toBe(false);
    expect(parseConfig(SEED_CONFIG.replace('# nodie_presence = false', 'nodie_presence = false')).nodiePresence).toBe(false);
    expect(() => parseConfig('nodie_presence = "no"')).toThrow(/nodie_presence/);
  });
});

describe('nodieStillAway (before the timer sends away)', () => {
  const look = (over: Partial<Parameters<typeof nodieStillAway>[0]> = {}) => nodieStillAway({
    leaving: false, homeInFront: false, panelOpen: false,
    locked: async () => false, activeAppId: async () => 'netflix', ...over,
  });
  it('is away while another app is in front', async () => { expect(await look()).toBe(true); });
  it('is not away when her own window is in front (tray or hotkey)', async () => {
    expect(await look({ activeAppId: async () => 'nodie' })).toBe(false);
  });
  it('is away behind a lock even with her window active', async () => {
    expect(await look({ activeAppId: async () => 'nodie', locked: async () => true })).toBe(true);
  });
  it('is away while the session is ending, Home or the panel is in front', async () => {
    for (const over of [{ leaving: true }, { homeInFront: true }, { panelOpen: true }]) {
      expect(await look({ activeAppId: async () => 'nodie', ...over })).toBe(true);
    }
  });
  it('asks about the lock only when her window is in front, so the look every tick stays cheap', async () => {
    const locked = vi.fn(async () => false);
    expect(await look({ locked })).toBe(true);
    expect(locked).not.toHaveBeenCalled();
    expect(await look({ locked, activeAppId: async () => 'nodie' })).toBe(false);
    expect(locked).toHaveBeenCalledOnce();
  });
  it('fails safe: a probe that throws counts as away', async () => {
    expect(await look({ activeAppId: async () => 'nodie', locked: async () => { throw new Error('x'); } })).toBe(true);
    expect(await look({ activeAppId: async () => { throw new Error('x'); } })).toBe(true);
  });
});
