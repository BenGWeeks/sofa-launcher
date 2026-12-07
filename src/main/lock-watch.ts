/**
 * Hears the screen lock the moment it happens, so "Hey Nodie" closes the microphone at once
 * rather than at the next look (the 3 s timer stays as the fallback). Two `gdbus monitor`
 * processes print the desktop's own signals, a line each:
 *
 * - the system bus, org.freedesktop.login1: a session's `Lock`, and its `LockedHint` or
 *   `Active` property changing (Switch account makes this session inactive), and going to sleep;
 * - the session bus, org.freedesktop.ScreenSaver: `ActiveChanged` (the desktop's locker).
 *
 * Only this login's session counts, once its id is known (`session`); until then any session's
 * lock does: stopping to listen for nothing is harmless, the reverse is not. A line that may
 * mean "unlocked" only says "look again". Nothing is read but these lines.
 */
import { spawn } from 'node:child_process';

/** locked: stop listening now. changed: the lock may have gone, look again. */
export type LockEvent = 'locked' | 'changed';

export const LOCK_MONITORS: readonly (readonly string[])[] = [
  ['monitor', '--system', '--dest', 'org.freedesktop.login1'],
  ['monitor', '--session', '--dest', 'org.freedesktop.ScreenSaver'],
];

/** logind's object path for a session id ("2" is /org/freedesktop/login1/session/_32), as sd_bus escapes it. */
export function sessionObjectPath(id: string): string {
  const label = [...Buffer.from(id, 'utf8')].map((byte, i) => {
    const c = String.fromCharCode(byte);
    return /[A-Za-z]/.test(c) || (/[0-9]/.test(c) && i > 0) ? c : `_${byte.toString(16).padStart(2, '0')}`;
  }).join('');
  return `/org/freedesktop/login1/session/${label || '_'}`;
}

/**
 * What one line of `gdbus monitor` says about the lock; null for everything else. With
 * `sessionPath`, a logind session line from any other session is ignored.
 */
export function lockEvent(line: string, sessionPath?: string): LockEvent | null {
  const from = /^(\/org\/freedesktop\/login1\/session\/[A-Za-z0-9_]+):/.exec(line);
  if (from && sessionPath && from[1] !== sessionPath) return null;
  if (/org\.freedesktop\.login1\.Session\.Lock\b/.test(line)) return 'locked';
  if (/org\.freedesktop\.login1\.Manager\.PrepareForSleep \(true/.test(line)) return 'locked';
  if (/\.ScreenSaver\.ActiveChanged \(true/.test(line)) return 'locked';
  if (/PropertiesChanged/.test(line) && /org\.freedesktop\.login1\.Session/.test(line)) {
    if (/'LockedHint': <true>|'Active': <false>/.test(line)) return 'locked';
    if (/'LockedHint'|'Active'/.test(line)) return 'changed';
    return null;
  }
  if (/org\.freedesktop\.login1\.Session\.Unlock\b|\.ScreenSaver\.ActiveChanged \(false|PrepareForSleep \(false/.test(line)) return 'changed';
  return null;
}

/** As much of a child process as the watch uses. */
export interface MonitorProcess {
  stdout: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown } | null;
  once(event: 'error' | 'exit', listener: () => void): unknown;
  kill(): unknown;
}

export interface LockWatchDeps {
  onEvent: (event: LockEvent) => void;
  /** This login's session object path (sessionObjectPath), when known: other sessions are ignored. */
  session?: () => string | undefined;
  /** Start `gdbus` with these arguments. */
  run?: (args: readonly string[]) => MonitorProcess;
  /** A monitor that ends is started again after this long, doubling up to 5 minutes. */
  restartMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  log?: (line: string) => void;
}

export class LockWatch {
  private running = false;
  private readonly procs = new Map<number, MonitorProcess>();
  private readonly timers = new Map<number, unknown>();
  private readonly fails = new Map<number, number>();

  constructor(private readonly deps: LockWatchDeps) {}

  get active(): boolean { return this.running; }

  /** Start both monitors; again does nothing. Never throws. */
  start(): void {
    if (this.running) return;
    this.running = true;
    LOCK_MONITORS.forEach((_args, index) => this.spawn(index));
  }

  stop(): void {
    this.running = false;
    for (const timer of this.timers.values()) (this.deps.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout)))(timer);
    this.timers.clear();
    for (const proc of this.procs.values()) { try { proc.kill(); } catch { /* already gone */ } }
    this.procs.clear();
  }

  private spawn(index: number): void {
    if (!this.running) return;
    const args = LOCK_MONITORS[index]!;
    let proc: MonitorProcess;
    try {
      proc = (this.deps.run ?? ((a) => spawn('gdbus', [...a], { stdio: ['ignore', 'pipe', 'ignore'] })))(args);
    } catch {
      return this.again(index);
    }
    this.procs.set(index, proc);
    let pending = '';
    let lines = 0;
    proc.stdout?.on('data', (chunk) => {
      if (this.procs.get(index) !== proc) return;
      pending += chunk.toString();
      const parts = pending.split('\n');
      pending = parts.pop() ?? '';
      if (pending.length > 65_536) pending = ''; // never a line of ours
      for (const line of parts) {
        if (++lines > 2) this.fails.set(index, 0); // past its two opening lines: it works
        const event = lockEvent(line, this.deps.session?.());
        if (event) { try { this.deps.onEvent(event); } catch { /* the listener's business */ } }
      }
    });
    const ended = () => {
      if (this.procs.get(index) !== proc) return;
      this.procs.delete(index);
      this.again(index);
    };
    proc.once('error', ended);
    proc.once('exit', ended);
  }

  private again(index: number): void {
    if (!this.running || this.timers.has(index)) return;
    const fails = this.fails.get(index) ?? 0;
    this.fails.set(index, fails + 1);
    if (fails === 0) this.deps.log?.(`Lock: the ${index === 0 ? 'login' : 'screen saver'} monitor ended; the 3 s look still finds a lock`);
    const ms = Math.min(300_000, (this.deps.restartMs ?? 5000) * 2 ** Math.min(fails, 10));
    const timer = (this.deps.setTimer ?? ((fn, wait) => { const t = setTimeout(fn, wait); t.unref?.(); return t; }))(() => {
      this.timers.delete(index);
      this.spawn(index);
    }, ms);
    this.timers.set(index, timer);
  }
}
