import { afterEach, describe, expect, it, vi } from 'vitest';
import { PanelKeys } from '../src/main/panel-keys';

function setup(unavailable = '') {
  const held = new Map<string, () => void>();
  const port = {
    register: (key: string, press: () => void) => {
      if (key === unavailable) return false;
      held.set(key, press);
      return true;
    },
    unregister: (key: string) => held.delete(key),
    send: vi.fn(), activeWindow: vi.fn(async () => '22'), lostFocus: vi.fn(),
  };
  return { keys: new PanelKeys(port), held, port };
}

describe('panel shortcuts over a player', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('forwards navigation and suppresses stale presses when the panel goes away', async () => {
    vi.useFakeTimers();
    const { keys, held, port } = setup();
    expect(keys.start('22')).toBe(true);
    held.get('Down')!();
    held.get('Return')!();
    held.get('Return')!();
    await vi.advanceTimersByTimeAsync(1);
    expect(port.send.mock.calls).toEqual([['ArrowDown', false], ['Enter', false], ['Enter', true]]);
    held.get('Up')!();
    keys.stop();
    await vi.advanceTimersByTimeAsync(500);
    expect(port.send).toHaveBeenCalledTimes(3);
    expect(held.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('releases every shortcut on a conflict', () => {
    const { keys, held } = setup('Return');
    expect(keys.start('22')).toBe(false);
    expect(held.size).toBe(0);
    expect(keys.active).toBe(false);
  });

  it.each([true, false])('releases on focus loss, including before the next poll (press %s)', async press => {
    vi.useFakeTimers();
    const { keys, held, port } = setup();
    keys.start('22');
    port.activeWindow.mockResolvedValue('33');
    if (press) held.get('Return')!();
    await vi.advanceTimersByTimeAsync(press ? 1 : 210);
    expect(held.size).toBe(0);
    expect(port.send).not.toHaveBeenCalled();
    expect(port.lostFocus).toHaveBeenCalledOnce();
  });
});
