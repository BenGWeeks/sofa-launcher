/**
 * Which window has the keyboard, told the moment it changes: `xprop -spy` prints the X server's
 * _NET_ACTIVE_WINDOW now and at every change. Runs only while something needs it (a web app's
 * dictation), so a switch to another window and back is never missed between two looks.
 */
import { spawn } from 'node:child_process';
import type { MonitorProcess } from './lock-watch';

/** stdbuf: into a pipe xprop would otherwise keep its lines to itself until it has 4 KB of them. */
export const FOCUS_COMMAND = ['stdbuf', '-oL', 'xprop', '-spy', '-root', '_NET_ACTIVE_WINDOW'] as const;

/** The window in one line of it, as xdotool writes ids (decimal); null when no window has the keyboard. */
export function activeWindowIn(line: string): string | null {
  const id = Number.parseInt(/window id # (0x[0-9a-f]+)/i.exec(line)?.[1] ?? '0', 16);
  return id > 0 ? String(id) : null;
}

/**
 * Tell `changed` the active window now and whenever it changes; null when there is none, and when
 * it can no longer be known (the watch could not start, or ended by itself). Returns how to stop.
 */
export function watchActiveWindow(changed: (window: string | null) => void,
  run: () => MonitorProcess = () => spawn(FOCUS_COMMAND[0], FOCUS_COMMAND.slice(1), { stdio: ['ignore', 'pipe', 'ignore'] })): () => void {
  let over = false;
  const tell = (window: string | null) => { if (!over) changed(window); };
  let proc: MonitorProcess;
  try { proc = run(); } catch { tell(null); return () => undefined; }
  let pending = '';
  proc.stdout?.on('data', (chunk) => {
    const lines = (pending + chunk.toString()).split('\n');
    pending = lines.pop()!;
    for (const line of lines) tell(activeWindowIn(line));
  });
  proc.once('error', () => tell(null));
  proc.once('exit', () => tell(null));
  return () => {
    over = true;
    try { proc.kill(); } catch { /* already gone */ }
  };
}
