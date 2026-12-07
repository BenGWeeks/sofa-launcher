import { describe, expect, it, vi } from 'vitest';
import { parseConfig, SEED_CONFIG } from '../src/main/config';
import { NodiePresenceSender, nodiePresence, presenceCommand, type NodiePresence, type NodiePresenceState } from '../src/main/nodie-presence';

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

function fixture(over: Partial<ConstructorParameters<typeof NodiePresenceSender>[0]> = {}) {
  const sent: string[] = [];
  const lines: string[] = [];
  let clock = 0;
  const deps = {
    command: (presence: NodiePresence): [string, string[]] | null => ['nodie', [`--presence=${presence}`]],
    isRunning: vi.fn(async () => true),
    run: vi.fn(async (_file: string, args: string[]) => { sent.push(args[0]!.slice('--presence='.length)); }),
    log: (line: string) => { lines.push(line); },
    delay: async () => undefined,
    now: () => clock,
    ...over,
  };
  return { sender: new NodiePresenceSender(deps), deps, sent, lines, advance: (ms: number) => { clock += ms; } };
}
/** Let every pending promise of the sender run. */
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((resolve) => setTimeout(resolve, 0)); };

describe('NodiePresenceSender', () => {
  it('sends a change once and logs it', async () => {
    const f = fixture();
    f.sender.set('away');
    f.sender.set('away');
    await settle();
    f.sender.set('away');
    await settle();
    expect(f.sent).toEqual(['away']);
    expect(f.lines).toEqual(['Nodie: presence away']);
    f.sender.set('here');
    await settle();
    expect(f.sent).toEqual(['away', 'here']);
  });

  it('sends again after Nod.ie restarts, even when nothing changed', async () => {
    const f = fixture();
    f.sender.set('away');
    await settle();
    f.sender.opened(true);
    await settle();
    expect(f.sent).toEqual(['away', 'away']);
    // Brought forward, not started: the same copy, already told.
    f.sender.opened(false);
    await settle();
    expect(f.sent).toEqual(['away', 'away']);
  });

  it('sends again after she was closed and opened', async () => {
    const f = fixture();
    f.sender.set('here');
    await settle();
    f.sender.closed();
    f.sender.opened(true);
    f.sender.set('here');
    await settle();
    expect(f.sent).toEqual(['here', 'here']);
  });

  it('sends nothing while Nod.ie is not running, and tells her once her window appears', async () => {
    let running = false;
    const f = fixture({ isRunning: vi.fn(async () => running) });
    f.sender.set('away');
    await settle();
    f.sender.set('away'); // the timer's repeats don't look for her again
    await settle();
    expect(f.sent).toEqual([]);
    expect(f.deps.isRunning).toHaveBeenCalledTimes(1);
    running = true;
    f.sender.opened(false); // a window Sofa found rather than started
    await settle();
    expect(f.sent).toEqual(['away']);
  });

  it('never runs two commands at once, and the newest state wins', async () => {
    let active = 0;
    let most = 0;
    const releases: (() => void)[] = [];
    const sent: string[] = [];
    const f = fixture({
      run: vi.fn(async (_file: string, args: string[]) => {
        most = Math.max(most, ++active);
        await new Promise<void>((resolve) => releases.push(resolve));
        active--;
        sent.push(args[0]!);
      }),
    });
    f.sender.set('away');
    await settle();
    f.sender.set('here');
    f.sender.set('away');
    f.sender.set('here');
    await settle();
    expect(releases).toHaveLength(1); // the first is still running; nothing else started
    releases.shift()!();
    await settle();
    expect(releases).toHaveLength(1); // only the newest state follows
    releases.shift()!();
    await settle();
    expect(sent).toEqual(['--presence=away', '--presence=here']);
    expect(most).toBe(1);
    expect(releases).toHaveLength(0);
  });

  it('a restart during a send is not mistaken for told', async () => {
    let release: () => void = () => undefined;
    const f = fixture({ run: vi.fn(async () => { await new Promise<void>((resolve) => { release = resolve; }); }) });
    f.sender.set('away');
    await settle();
    f.sender.opened(true); // the command reached the old copy
    release();
    await settle();
    expect(f.deps.run).toHaveBeenCalledTimes(2);
  });

  it('survives a failing command: logs briefly, retries later, and still sends changes', async () => {
    let fail = true;
    const f = fixture({
      run: vi.fn(async (_file: string, args: string[]) => {
        if (fail) throw new Error('Command failed: nodie --presence=away\nstderr noise');
        f.sent.push(args[0]!.slice('--presence='.length));
      }),
    });
    expect(() => f.sender.set('away')).not.toThrow();
    await settle();
    f.sender.set('away'); // not hammered every few seconds
    await settle();
    expect(f.deps.run).toHaveBeenCalledTimes(1);
    expect(f.lines).toEqual(['Nodie: presence away failed: Command failed: nodie --presence=away']);
    fail = false;
    f.advance(30_000);
    f.sender.set('away');
    await settle();
    expect(f.sent).toEqual(['away']);
    f.sender.set('here');
    await settle();
    expect(f.sent).toEqual(['away', 'here']);
  });

  it('never throws when a dependency does', async () => {
    const f = fixture({ isRunning: vi.fn(async () => { throw new Error('xdotool gone'); }) });
    f.sender.set('away');
    await settle();
    expect(f.sent).toEqual([]);
    expect(f.lines).toEqual(['Nodie: presence failed: xdotool gone']);
    const g = fixture({ command: () => null });
    g.sender.set('away');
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
