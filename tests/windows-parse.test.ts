import { describe, expect, it } from 'vitest';
import { isAppWindow, parseWindowProps } from '../src/main/windows';
import { withLogTime } from '../src/main/log-time';

// Output captured from the TV PC (KWin, X11) for a real Netflix window and an Edge helper window.
const APP_PROPS = 'WM_STATE(WM_STATE):\n\t\twindow state: Normal\n\t\ticon window: 0x0\n_NET_WM_STATE(ATOM) = _NET_WM_STATE_MAXIMIZED_VERT, _NET_WM_STATE_FULLSCREEN, _NET_WM_STATE_FOCUSED\n';
const HELPER_PROPS = 'WM_STATE:  not found.\n_NET_WM_STATE:  not found.\n';

describe('parseWindowProps', () => {
  it('reads a managed, mapped app window', () => {
    expect(parseWindowProps('9', '  Map State: IsViewable\n', APP_PROPS))
      .toEqual({ id: '9', mapped: true, managed: true, states: ['MAXIMIZED_VERT', 'FULLSCREEN', 'FOCUSED'] });
  });

  it('treats an unmapped helper window as not an app window', () => {
    const helper = parseWindowProps('1', '  Map State: IsUnMapped\n', HELPER_PROPS);
    expect(helper).toMatchObject({ mapped: false, managed: false, states: [] });
    expect(isAppWindow(helper)).toBe(false);
  });

  it('does not count a withdrawn window (empty state list) as managed', () => {
    const withdrawn = parseWindowProps('2', '', 'WM_STATE(WM_STATE):\n\t\twindow state: Withdrawn\n_NET_WM_STATE(ATOM) = \n');
    expect(withdrawn.managed).toBe(false);
    expect(isAppWindow(withdrawn)).toBe(false);
  });

  it('counts an iconic or minimised window', () => {
    expect(isAppWindow(parseWindowProps('3', '', 'WM_STATE(WM_STATE):\n\t\twindow state: Iconic\n'))).toBe(true);
    expect(isAppWindow({ managed: false, states: ['HIDDEN'] })).toBe(true);
  });
});

describe('withLogTime', () => {
  it('stamps tagged diagnostic lines with local time, and leaves everything else alone', () => {
    const at = new Date(2026, 11, 6, 9, 5, 7, 42);
    expect(withLogTime('Open: netflix requested by home tile', at)).toBe('09:05:07.042 Open: netflix requested by home tile');
    expect(withLogTime('{"ok": true}', at)).toBe('{"ok": true}');
    expect(withLogTime(42, at)).toBe(42);
  });
});
