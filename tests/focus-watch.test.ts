import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { activeWindowIn, FOCUS_COMMAND, watchActiveWindow } from '../src/main/focus-watch';
import type { MonitorProcess } from '../src/main/lock-watch';

function watched() {
  const proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill: vi.fn() });
  const told: (string | null)[] = [];
  const stop = watchActiveWindow((window) => told.push(window), () => proc as unknown as MonitorProcess);
  return { proc, told, stop, say: (text: string) => proc.stdout.emit('data', Buffer.from(text)) };
}

describe('watchActiveWindow', () => {
  it('reads the window as xdotool writes it, and none when there is none', () => {
    expect(activeWindowIn('_NET_ACTIVE_WINDOW(WINDOW): window id # 0x200000')).toBe('2097152');
    for (const line of ['_NET_ACTIVE_WINDOW(WINDOW): window id # 0x0', '_NET_ACTIVE_WINDOW:  not found.', '_NET_ACTIVE_WINDOW:  no such atom on any window.', '']) expect(activeWindowIn(line)).toBeNull();
  });
  it('tells every change, however the lines are cut, and nothing after it is stopped', () => {
    const { proc, told, stop, say } = watched();
    say('_NET_ACTIVE_WINDOW(WINDOW): window id # 0x2000');
    expect(told).toEqual([]); // not a whole line yet: 0x2000 is another window
    say('00\n_NET_ACTIVE_WINDOW(WINDOW): window id # 0x5\n_NET_ACTIVE_WINDOW(WINDOW): window id # 0x0\n');
    expect(told).toEqual(['2097152', '5', null]);
    stop();
    expect(proc.kill).toHaveBeenCalledOnce();
    say('_NET_ACTIVE_WINDOW(WINDOW): window id # 0x7\n');
    proc.emit('exit', null, 'SIGTERM');
    expect(told).toHaveLength(3);
  });
  it('says that it cannot be known when the watch ends, or cannot start', () => {
    for (const event of ['exit', 'error']) {
      const { proc, told } = watched();
      proc.emit(event, new Error('no xprop'));
      expect(told).toEqual([null]);
    }
    const told: (string | null)[] = [];
    watchActiveWindow((window) => told.push(window), () => { throw new Error('too many processes'); })();
    expect(told).toEqual([null]);
  });
  it('has xprop write each line at once: into a pipe it would keep them', () => {
    expect(FOCUS_COMMAND.slice(0, 2)).toEqual(['stdbuf', '-oL']);
  });
});
