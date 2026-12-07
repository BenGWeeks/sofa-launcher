import { describe, expect, it } from 'vitest';
import {
  FIRST_RESTART_VERSION, RESTART_WAIT_MS, formatRunning, pickResident, runRestart, runningVersion, supportsRestart, type RestartDeps,
} from '../src/main/restart-cli';

describe('which launchers understand --restart', () => {
  it('needs 0.9.24 or later; unknown is treated as too old', () => {
    expect(FIRST_RESTART_VERSION).toBe('0.9.24');
    for (const v of ['0.9.24', '0.9.25', '0.9.100', '0.10.0', '1.0.0', '0.9.24-beta.1']) expect(supportsRestart(v)).toBe(true);
    for (const v of ['0.9.23', '0.9.9', '0.8.99', 'unknown', '', null, undefined, '0.9']) expect(supportsRestart(v)).toBe(false);
  });

  it('reads the version from running.json for the running process, else from now-playing.json', () => {
    expect(runningVersion({ running: formatRunning('0.9.24', 42) }, 42)).toBe('0.9.24');
    // running.json left by another process: not this launcher's word.
    expect(runningVersion({ running: formatRunning('0.9.24', 41), nowPlaying: '{"version":"0.9.23"}' }, 42)).toBe('0.9.23');
    expect(runningVersion({ nowPlaying: '{"source":"sofa-launcher","version":"0.9.23"}\n' }, 42)).toBe('0.9.23');
    expect(runningVersion({ running: 'not json', nowPlaying: '{"version":"unknown"}' }, 42)).toBeNull();
    expect(runningVersion({}, 42)).toBeNull();
  });

  it('finds the resident launcher, not its helpers, one-shot commands or itself', () => {
    const exec = '/opt/sofa-launcher/sofa-launcher';
    const procs = [
      { pid: 10, args: [exec, '--type=zygote'], startTicks: 1 },
      { pid: 20, args: [exec], startTicks: 5 },
      { pid: 30, args: [exec, '--restart'], startTicks: 9 },
      { pid: 31, args: [exec, '--quit'], startTicks: 9 },
      { pid: 32, args: [exec, 'open', 'netflix'], startTicks: 9 },
      { pid: 40, args: ['/usr/bin/other'], startTicks: 0 },
    ];
    expect(pickResident(procs, exec, 30)).toBe(20);
    expect(pickResident([{ pid: 21, args: [exec, '--ozone-platform=x11'], startTicks: 2 }, ...procs], exec, 30)).toBe(21);
    expect(pickResident(procs.filter((p) => p.pid !== 20), exec, 30)).toBeNull();
  });
});

/** A pretend TV: a resident launcher that may or may not obey, and systemd that may start a new one. */
function tv(opts: { version: string | null; obeys?: boolean; systemdRestarts?: boolean; quits?: boolean; startWorks?: boolean; running?: boolean }) {
  let clock = 0;
  let resident: number | null = opts.running === false ? null : 100;
  let nextPid = 200;
  let pendingStartAt: number | null = null;
  const calls: string[] = [];
  const lines: string[] = [];
  const deps: RestartDeps = {
    runningPid: () => {
      if (pendingStartAt !== null && clock >= pendingStartAt) { resident = nextPid++; pendingStartAt = null; }
      return resident;
    },
    versionOf: () => opts.version,
    alive: (pid) => pid === resident,
    sendRestart: () => {
      calls.push('restart');
      if (opts.obeys === false) return;
      resident = null;
      if (opts.systemdRestarts !== false) pendingStartAt = clock + 2000;
    },
    quit: async () => { calls.push('quit'); if (opts.quits !== false) resident = null; },
    resetFailed: async () => { calls.push('reset-failed'); },
    start: async () => { calls.push('start'); if (opts.startWorks !== false && resident === null) pendingStartAt = clock + 500; },
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
    log: (line) => lines.push(line),
  };
  return { deps, calls, lines, clock: () => clock };
}

describe('sofa-launcher --restart', () => {
  it('asks a new enough launcher to restart, with systemd counts reset, and confirms the new one', async () => {
    const t = tv({ version: '0.9.24' });
    expect(await runRestart(t.deps)).toBe(0);
    expect(t.calls).toEqual(['reset-failed', 'restart']);
    expect(t.lines.join('\n')).toMatch(/keeping its apps open[\s\S]*running again/);
  });

  it('never sends the request to 0.9.23 or older: quits it the ordinary way and starts the new version, saying apps close', async () => {
    for (const version of ['0.9.23', null]) {
      const t = tv({ version });
      expect(await runRestart(t.deps)).toBe(0);
      expect(t.calls).not.toContain('restart');
      expect(t.calls).toEqual(['quit', 'reset-failed', 'start']);
      expect(t.lines[0]).toMatch(/cannot restart keeping its apps.*0\.9\.24.*apps close this once/);
    }
  });

  it('falls back to quit and start when the running launcher does not go', async () => {
    const t = tv({ version: '0.9.24', obeys: false });
    expect(await runRestart(t.deps)).toBe(0);
    expect(t.calls).toEqual(['reset-failed', 'restart', 'quit', 'reset-failed', 'start']);
    expect(t.lines.join('\n')).toMatch(/didn't restart/);
    expect(t.clock()).toBeGreaterThanOrEqual(RESTART_WAIT_MS);
  });

  it('starts the unit itself when systemd does not start the new launcher (start limit hit)', async () => {
    const t = tv({ version: '0.9.24', systemdRestarts: false });
    expect(await runRestart(t.deps)).toBe(0);
    expect(t.calls).toEqual(['reset-failed', 'restart', 'reset-failed', 'start']);
  });

  it('starts Sofa when none is running', async () => {
    const t = tv({ version: null, running: false });
    expect(await runRestart(t.deps)).toBe(0);
    expect(t.calls).toEqual(['reset-failed', 'start']);
  });

  it('fails only when Sofa is not running at the end', async () => {
    const t = tv({ version: '0.9.24', systemdRestarts: false, startWorks: false });
    expect(await runRestart(t.deps)).toBe(1);
    expect(t.lines.at(-1)).toMatch(/not running/);
  });
});
