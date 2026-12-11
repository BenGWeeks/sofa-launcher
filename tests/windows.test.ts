import { describe, expect, it, vi } from 'vitest';

vi.mock('node:child_process', () => ({
  execFile: vi.fn((_file, _args, cb) => cb(null, { stdout: '42\n', stderr: '' })),
}));
// Use a promisified-compatible fake to inspect the actual command, without X11.
vi.mock('node:util', () => ({ promisify: (fn: unknown) => fn }));
import { execFile } from 'node:child_process';
import { WINDOW_GONE, XdotoolWindowManager } from '../src/main/windows';

describe('window class search', () => {
  it('waits for X11 focus acknowledgment with a bounded timeout', async () => {
    vi.mocked(execFile).mockImplementation((async () => ({ stdout: '' })) as never);
    await new XdotoolWindowManager().activate('123');
    expect(execFile).toHaveBeenCalledWith('xdotool', ['windowactivate', '--sync', '123'], { timeout: 2000 });
  });
  it('stops a helper that gives no answer, with a plain error or an empty result', async () => {
    const wm = new XdotoolWindowManager();
    vi.mocked(execFile).mockClear();
    vi.mocked(execFile).mockImplementation((async () => { throw Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGTERM' }); }) as never);
    await expect(wm.setClass('123', 'sofa-panel')).rejects.toThrow('xdotool set_window gave no answer within 3000 ms');
    expect(await wm.activeWindow()).toBeNull();
    expect(await wm.pidOf('123')).toBeNull();
    expect(await wm.classOf('123')).toEqual([]);
    for (const call of vi.mocked(execFile).mock.calls) expect(call[2]).toEqual({ timeout: 3000 });
    // A helper that fails by itself keeps its own error.
    vi.mocked(execFile).mockImplementation((async () => { throw Object.assign(new Error('exit 1'), { code: 1 }); }) as never);
    await expect(wm.setClass('123', 'sofa-panel')).rejects.toThrow('exit 1');
  });
  it.each(['utility', 'notification'] as const)('sets the %s type only for a validated native window', async (type) => {
    vi.mocked(execFile).mockImplementation((async () => ({ stdout: '' })) as never);
    const wm = new XdotoolWindowManager();
    await wm.setType('123', type);
    expect(execFile).toHaveBeenCalledWith('xprop', ['-id', '123', '-f', '_NET_WM_WINDOW_TYPE', '32a', '-set', '_NET_WM_WINDOW_TYPE', type === 'utility' ? '_NET_WM_WINDOW_TYPE_UTILITY' : '_NET_WM_WINDOW_TYPE_NOTIFICATION'], { timeout: 2000 });
    await expect(wm.setType('invalid', type)).rejects.toThrow('Invalid');
  });
  it('parents an overlay to the app it covers, clears it, and rejects invalid or self targets', async () => {
    vi.mocked(execFile).mockClear();
    vi.mocked(execFile).mockImplementation((async () => ({ stdout: '' })) as never);
    const wm = new XdotoolWindowManager();
    await wm.setTransientFor('123', '456');
    await wm.setTransientFor('123', null);
    const calls = vi.mocked(execFile).mock.calls.map(call => [call[0], (call[1] as string[]).slice(-2)]);
    expect(calls).toEqual([['python3', ['123', '456']], ['python3', ['123', '0']]]);
    expect((vi.mocked(execFile).mock.calls[0]![1] as string[])[2]).toContain('XSetTransientForHint');
    await expect(wm.setTransientFor('123', '123')).rejects.toThrow('Invalid');
    await expect(wm.setTransientFor('123', '0x1; rm')).rejects.toThrow('Invalid');
    await expect(wm.setTransientFor('nope', '456')).rejects.toThrow('Invalid');
  });
  it('anchors and escapes dots so a class cannot match a different app', async () => {
    vi.mocked(execFile).mockImplementation((async () => ({ stdout: '42\n' })) as never);
    expect(await new XdotoolWindowManager().findByClass('org.example.App')).toEqual(['42']);
    expect(execFile).toHaveBeenCalledWith('xdotool', ['search', '--onlyvisible', '--class', '^org\\.example\\.App$'], { timeout: 2000 });
  });
  it('finds a minimised window when none is visible, ignoring unmapped helper windows', async () => {
    vi.mocked(execFile).mockClear();
    vi.mocked(execFile).mockImplementation((async (file: string, args: string[]) => {
      if (file === 'xdotool') return { stdout: args.includes('--onlyvisible') ? '' : '7\n8\n' };
      return { stdout: args[1] === '8' ? '_NET_WM_STATE(ATOM) = _NET_WM_STATE_MAXIMIZED_VERT, _NET_WM_STATE_HIDDEN' : '_NET_WM_STATE:  not found.' };
    }) as never);
    expect(await new XdotoolWindowManager().findByClass('sofa-youtube')).toEqual(['8']);
  });
  it('finds an app window that is unmapped without being minimised (WM_STATE Normal)', async () => {
    vi.mocked(execFile).mockClear();
    vi.mocked(execFile).mockImplementation((async (file: string, args: string[]) => {
      if (file === 'xdotool') return { stdout: args.includes('--onlyvisible') ? '' : '7\n8\n' };
      return { stdout: args[1] === '8' ? 'WM_STATE(WM_STATE):\n\t\twindow state: Normal\n_NET_WM_STATE(ATOM) = _NET_WM_STATE_FULLSCREEN' : 'WM_STATE:  not found.\n_NET_WM_STATE:  not found.' };
    }) as never);
    expect(await new XdotoolWindowManager().findByClass('sofa-netflix')).toEqual(['8']);
  });
  it('describeClass: a window whose xprop timed out is a failed read (it throws), not a window gone; one gone (BadWindow, exit 1) is left out', async () => {
    const answer = (fail: object) => (async (file: string) => {
      if (file === 'xdotool') return { stdout: '33\n' };
      if (file === 'xprop') throw Object.assign(new Error('xprop'), fail);
      return { stdout: 'Map State: IsViewable' };
    }) as never;
    vi.mocked(execFile).mockImplementation(answer({ killed: true, signal: 'SIGTERM' }));
    await expect(new XdotoolWindowManager().describeClass('sofa-netflix')).rejects.toThrow();
    vi.mocked(execFile).mockImplementation(answer({ code: 1, stderr: 'unable to open display' })); // exit 1, but not "gone"
    await expect(new XdotoolWindowManager().describeClass('sofa-netflix')).rejects.toThrow();
    vi.mocked(execFile).mockImplementation(answer({ code: 1, stderr: 'X Error of failed request:  BadWindow (invalid Window parameter)' }));
    expect(await new XdotoolWindowManager().describeClass('sofa-netflix')).toEqual([]);
  });

  it('a window gone as the TV’s tools say it (xwininfo “Bad Drawable”, xdotool BadWindow): left out, never a failed read', async () => {
    vi.mocked(execFile).mockImplementation((async (file: string) => {
      if (file === 'xdotool') return { stdout: '33\n' };
      if (file === 'xwininfo') throw Object.assign(new Error('exit 1'), { code: 1, stderr: 'X Error: 9: Bad Drawable\n' });
      return { stdout: '' };
    }) as never);
    expect(await new XdotoolWindowManager().describeClass('sofa-netflix')).toEqual([]);
    vi.mocked(execFile).mockImplementation((async () => { throw Object.assign(new Error('exit 1'), { code: 1, stderr: 'X Error of failed request:  BadWindow (invalid Window parameter)\n' }); }) as never);
    expect(await new XdotoolWindowManager().readPid('33')).toBe(WINDOW_GONE);
    expect(await new XdotoolWindowManager().pidOf('33')).toBeNull();
  });

  it('strict search: exit 1 saying nothing is no match; exit 1 with a diagnostic (“Can’t open display”) throws; lenient stays []', async () => {
    vi.mocked(execFile).mockImplementation((async () => { throw Object.assign(new Error('exit 1'), { code: 1, stdout: '', stderr: '' }); }) as never);
    expect(await new XdotoolWindowManager().describeClass('sofa-netflix')).toEqual([]);
    expect(await new XdotoolWindowManager().findByClass('sofa-netflix', { strict: true })).toEqual([]);
    vi.mocked(execFile).mockImplementation((async () => { throw Object.assign(new Error('exit 1'), { code: 1, stdout: '', stderr: 'Error: Can\'t open display: (null)\n' }); }) as never);
    await expect(new XdotoolWindowManager().describeClass('sofa-netflix')).rejects.toThrow();
    await expect(new XdotoolWindowManager().findByClass('sofa-netflix', { strict: true })).rejects.toThrow();
    expect(await new XdotoolWindowManager().findByClass('sofa-netflix')).toEqual([]); // the watchdog's, as before
  });

  it('findByClass strict: a minimised window whose xprop timed out throws; lenient (the watchdog’s) leaves it out as before', async () => {
    vi.mocked(execFile).mockImplementation((async (file: string, args: string[]) => {
      if (file === 'xdotool') return { stdout: args.includes('--onlyvisible') ? '' : '8\n' };
      throw Object.assign(new Error('xprop'), { killed: true, signal: 'SIGTERM' });
    }) as never);
    await expect(new XdotoolWindowManager().findByClass('sofa-netflix', { strict: true })).rejects.toThrow();
    expect(await new XdotoolWindowManager().findByClass('sofa-netflix')).toEqual([]);
  });

  it('readPid: null only when the window has no _NET_WM_PID; a timeout or other failure throws (pidOf stays lenient)', async () => {
    vi.mocked(execFile).mockImplementation((async () => { throw Object.assign(new Error('exit 1'), { code: 1, stderr: 'window 123 has no pid associated with it.' }); }) as never);
    expect(await new XdotoolWindowManager().readPid('123')).toBeNull();
    vi.mocked(execFile).mockImplementation((async () => { throw Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM' }); }) as never);
    await expect(new XdotoolWindowManager().readPid('123')).rejects.toThrow();
    expect(await new XdotoolWindowManager().pidOf('123')).toBeNull();
    vi.mocked(execFile).mockImplementation((async () => ({ stdout: '4242\n' })) as never);
    expect(await new XdotoolWindowManager().readPid('123')).toBe(4242);
  });
  it('prefers visible windows without probing the others', async () => {
    vi.mocked(execFile).mockClear();
    vi.mocked(execFile).mockImplementation((async () => ({ stdout: '42\n' })) as never);
    expect(await new XdotoolWindowManager().findByClass('sofa-youtube')).toEqual(['42']);
    expect(execFile).toHaveBeenCalledTimes(1);
  });
  it('asks for full screen only on a validated window id', async () => {
    vi.mocked(execFile).mockClear();
    vi.mocked(execFile).mockImplementation((async () => ({ stdout: '' })) as never);
    const wm = new XdotoolWindowManager();
    await wm.setFullscreen('123');
    const [file, args, options] = vi.mocked(execFile).mock.calls[0] as unknown as [string, string[], unknown];
    expect([file, args[0], args[1], args.at(-1), options]).toEqual(['python3', '-I', '-c', '123', { timeout: 2000 }]);
    expect(args[2]).toContain('_NET_WM_STATE_FULLSCREEN');
    await expect(wm.setFullscreen('12; rm')).rejects.toThrow('invalid window id');
  });
});
