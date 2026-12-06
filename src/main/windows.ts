import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Window operations, behind an interface so tests can use a fake. */
export interface WindowManager {
  /**
   * Top-level X11 windows whose WM_CLASS matches `wmClass`: the visible ones, or, when
   * there are none, the minimised ones (activating one brings it back).
   */
  findByClass(wmClass: string): Promise<string[]>;
  /**
   * Every window of a class, mapped or not, for diagnosis and for finding an app window that
   * is hidden without being minimised. `managed`: the window manager has state for it (a real
   * app window, not one of the browser's unmapped helper windows).
   */
  describeClass?(wmClass: string): Promise<WindowDescription[]>;
  activate(windowId: string): Promise<void>;
  /** The focused top-level window, or null if there is none / it can't be read. */
  activeWindow(): Promise<string | null>;
  /** The _NET_WM_PID of a window, or null. */
  pidOf(windowId: string): Promise<number | null>;
  /** WM_CLASS of a window as [instance, class]; empty if it can't be read. */
  classOf(windowId: string): Promise<string[]>;
  /** Set WM_CLASS (instance and class) on one of our own windows, e.g. "sofa-panel". */
  setClass(windowId: string, wmClass: string): Promise<void>;
  /** Utility overlays retain input; a notification-layer launch cover stays above the dock. */
  setType?(windowId: string, type: 'utility' | 'notification'): Promise<void>;
  /**
   * Mark one of our overlays as a child (WM_TRANSIENT_FOR) of the app it covers, or clear it.
   * KWin keeps a fullscreen window above the desktop panel only while it, or one of its
   * transients, is the active window; without this the taskbar flashes over the app
   * each time an overlay takes focus.
   */
  setTransientFor?(windowId: string, parentId: string | null): Promise<void>;
  /** Whether the window manager currently has this window in the full-screen state. */
  isFullscreen?(windowId: string): Promise<boolean>;
  /** Ask the window manager to put this window into the full-screen state. */
  setFullscreen?(windowId: string): Promise<void>;
  screenOff(): Promise<void>;
}

/** Stdlib ctypes + system libX11: xprop cannot write a WINDOW-typed property. */
const TRANSIENT_HELPER = String.raw`
import ctypes as C, ctypes.util, sys
x = C.CDLL(ctypes.util.find_library('X11') or 'libX11.so.6')
x.XOpenDisplay.argtypes = [C.c_char_p]; x.XOpenDisplay.restype = C.c_void_p
x.XSetTransientForHint.argtypes = [C.c_void_p, C.c_ulong, C.c_ulong]
x.XDeleteProperty.argtypes = [C.c_void_p, C.c_ulong, C.c_ulong]
x.XSync.argtypes = [C.c_void_p, C.c_int]; x.XCloseDisplay.argtypes = [C.c_void_p]
x.XSetErrorHandler.argtypes = [C.c_void_p]
@C.CFUNCTYPE(C.c_int, C.c_void_p, C.c_void_p)
def ignore(display, event): return 0
x.XSetErrorHandler(C.cast(ignore, C.c_void_p))
d = x.XOpenDisplay(None)
if not d: sys.exit(1)
w, parent = int(sys.argv[1]), int(sys.argv[2])
if parent: x.XSetTransientForHint(d, w, parent)
else: x.XDeleteProperty(d, w, 68)  # XA_WM_TRANSIENT_FOR
x.XSync(d, 0); x.XCloseDisplay(d)
`;

/** Stdlib ctypes + system libX11: xdotool 3.2016 has no windowstate, and wmctrl is not a dependency. */
const FULLSCREEN_HELPER = String.raw`
import ctypes as C, ctypes.util, sys
x = C.CDLL(ctypes.util.find_library('X11') or 'libX11.so.6')
x.XOpenDisplay.argtypes = [C.c_char_p]; x.XOpenDisplay.restype = C.c_void_p
x.XInternAtom.argtypes = [C.c_void_p, C.c_char_p, C.c_int]; x.XInternAtom.restype = C.c_ulong
x.XDefaultRootWindow.argtypes = [C.c_void_p]; x.XDefaultRootWindow.restype = C.c_ulong
x.XSendEvent.argtypes = [C.c_void_p, C.c_ulong, C.c_int, C.c_long, C.c_void_p]
x.XSync.argtypes = [C.c_void_p, C.c_int]; x.XCloseDisplay.argtypes = [C.c_void_p]
class Data(C.Union): _fields_ = [('b', C.c_char * 20), ('s', C.c_short * 10), ('l', C.c_long * 5)]
class Message(C.Structure):
    _fields_ = [('type', C.c_int), ('serial', C.c_ulong), ('send_event', C.c_int), ('display', C.c_void_p),
                ('window', C.c_ulong), ('message_type', C.c_ulong), ('format', C.c_int), ('data', Data)]
class Event(C.Union): _fields_ = [('message', Message), ('pad', C.c_long * 24)]
d = x.XOpenDisplay(None)
if not d: sys.exit(1)
e = Event(); m = e.message
m.type = 33; m.send_event = 1; m.display = d; m.window = int(sys.argv[1]); m.format = 32
m.message_type = x.XInternAtom(d, b'_NET_WM_STATE', 0)
# _NET_WM_STATE_ADD, from a pager (source 2) so KWin applies it to a window that is not ours.
for index, value in enumerate([1, x.XInternAtom(d, b'_NET_WM_STATE_FULLSCREEN', 0), 0, 2, 0]): m.data.l[index] = value
x.XSendEvent(d, x.XDefaultRootWindow(d), 0, (1 << 19) | (1 << 20), C.byref(e))
x.XSync(d, 0); x.XCloseDisplay(d)
`;

export const CLASS_RE = /^[A-Za-z0-9._-]+$/;
export const WINDOW_ID_RE = /^\d+$/;

export interface WindowDescription {
  id: string;
  mapped: boolean;
  managed: boolean;
  states: string[];
  title: string;
}

export class XdotoolWindowManager implements WindowManager {
  async describeClass(wmClass: string): Promise<WindowDescription[]> {
    if (!CLASS_RE.test(wmClass)) throw new Error(`invalid wmClass: ${wmClass}`);
    const pattern = `^${wmClass.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
    let ids: string[] = [];
    try {
      const { stdout } = await run('xdotool', ['search', '--class', pattern], { timeout: 2000 });
      ids = stdout.split('\n').map((s) => s.trim()).filter((s) => WINDOW_ID_RE.test(s));
    } catch (e) {
      if ((e as { code?: unknown }).code !== 1) throw e;
    }
    const out: WindowDescription[] = [];
    for (const id of ids) {
      try {
        const [{ stdout: info }, { stdout: props }] = await Promise.all([
          run('xwininfo', ['-id', id], { timeout: 1000 }),
          run('xprop', ['-id', id, '_NET_WM_STATE', 'WM_NAME'], { timeout: 1000 }),
        ]);
        const stateLine = props.split('\n').find((l) => l.startsWith('_NET_WM_STATE')) ?? '';
        out.push({
          id,
          mapped: /Map State: IsViewable/.test(info),
          managed: stateLine.includes('='),
          states: [...stateLine.matchAll(/_NET_WM_STATE_(\w+)/g)].map((m) => m[1]!),
          title: /WM_NAME\([^)]*\) = "(.*)"/.exec(props)?.[1] ?? '',
        });
      } catch { /* gone while we looked */ }
    }
    return out;
  }

  async findByClass(wmClass: string): Promise<string[]> {
    if (!CLASS_RE.test(wmClass)) throw new Error(`invalid wmClass: ${wmClass}`);
    // xdotool treats the pattern as a regex; anchor it so "sofa-yt" can't match "sofa-ytmusic".
    const pattern = `^${wmClass.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
    const search = async (args: string[]): Promise<string[]> => {
      try {
        const { stdout } = await run('xdotool', ['search', ...args, '--class', pattern]);
        return stdout.split('\n').map((s) => s.trim()).filter((s) => WINDOW_ID_RE.test(s));
      } catch (e) {
        if ((e as { code?: unknown }).code === 1) return []; // xdotool exits 1 when nothing matches
        throw e; // xdotool missing, no DISPLAY, ...: the caller decides
      }
    };
    const visible = await search(['--onlyvisible']);
    if (visible.length) return visible;
    // A minimised window is unmapped, so --onlyvisible misses it and the app would look closed
    // (and be launched a second time). The browser's unmapped helper windows carry no such state.
    const minimised: string[] = [];
    for (const id of await search([])) if (await this.isMinimised(id)) minimised.push(id);
    return minimised;
  }

  private async isMinimised(windowId: string): Promise<boolean> {
    try {
      const { stdout } = await run('xprop', ['-id', windowId, '_NET_WM_STATE'], { timeout: 1000 });
      return stdout.includes('_NET_WM_STATE_HIDDEN');
    } catch {
      return false;
    }
  }

  async classOf(windowId: string): Promise<string[]> {
    if (!WINDOW_ID_RE.test(windowId)) throw new Error(`invalid window id: ${windowId}`);
    try {
      // xdotool 3.2016 (Ubuntu 24.04) has no getwindowclassname; xprop (x11-utils) does the job.
      const { stdout } = await run('xprop', ['-id', windowId, 'WM_CLASS']);
      return [...stdout.matchAll(/"([^"]*)"/g)].map((m) => m[1]!);
    } catch {
      return [];
    }
  }

  async activate(windowId: string): Promise<void> {
    if (!WINDOW_ID_RE.test(windowId)) throw new Error(`invalid window id: ${windowId}`);
    // windowactivate uses the pager source indication, which bypasses KWin focus-stealing prevention.
    // A ClientMessage send is not a completed handoff: wait for KWin's active
    // window acknowledgment before a caller removes its fullscreen cover.
    await run('xdotool', ['windowactivate', '--sync', windowId], { timeout: 2000 });
  }

  async isFullscreen(windowId: string): Promise<boolean> {
    if (!WINDOW_ID_RE.test(windowId)) return false;
    try {
      const { stdout } = await run('xprop', ['-id', windowId, '_NET_WM_STATE'], { timeout: 1000 });
      return stdout.includes('_NET_WM_STATE_FULLSCREEN');
    } catch {
      return false;
    }
  }

  async setFullscreen(windowId: string): Promise<void> {
    if (!WINDOW_ID_RE.test(windowId)) throw new Error(`invalid window id: ${windowId}`);
    await run('python3', ['-I', '-c', FULLSCREEN_HELPER, windowId], { timeout: 2000 });
  }

  async activeWindow(): Promise<string | null> {
    try {
      const { stdout } = await run('xdotool', ['getactivewindow']);
      const id = stdout.trim();
      return WINDOW_ID_RE.test(id) ? id : null;
    } catch {
      return null;
    }
  }

  async pidOf(windowId: string): Promise<number | null> {
    if (!WINDOW_ID_RE.test(windowId)) throw new Error(`invalid window id: ${windowId}`);
    try {
      const { stdout } = await run('xdotool', ['getwindowpid', windowId]);
      const pid = stdout.trim();
      return /^\d+$/.test(pid) && Number(pid) > 1 ? Number(pid) : null;
    } catch {
      return null;
    }
  }

  async setClass(windowId: string, wmClass: string): Promise<void> {
    if (!WINDOW_ID_RE.test(windowId)) throw new Error(`invalid window id: ${windowId}`);
    if (!CLASS_RE.test(wmClass)) throw new Error(`invalid wmClass: ${wmClass}`);
    await run('xdotool', ['set_window', '--classname', wmClass, '--class', wmClass, windowId]);
  }

  async setType(windowId: string, type: 'utility' | 'notification'): Promise<void> {
    if (!WINDOW_ID_RE.test(windowId) || !['utility', 'notification'].includes(type)) throw new Error('Invalid window type');
    await run('xprop', ['-id', windowId, '-f', '_NET_WM_WINDOW_TYPE', '32a', '-set', '_NET_WM_WINDOW_TYPE', type === 'utility' ? '_NET_WM_WINDOW_TYPE_UTILITY' : '_NET_WM_WINDOW_TYPE_NOTIFICATION'], { timeout: 2000 });
  }

  async setTransientFor(windowId: string, parentId: string | null): Promise<void> {
    if (!WINDOW_ID_RE.test(windowId) || (parentId !== null && !WINDOW_ID_RE.test(parentId)) || parentId === windowId) throw new Error('Invalid window id');
    await run('python3', ['-I', '-c', TRANSIENT_HELPER, windowId, parentId ?? '0'], { timeout: 2000 });
  }

  async screenOff(): Promise<void> {
    await run('xset', ['dpms', 'force', 'off']);
  }
}

/** In-memory fake for tests and for --demo mode. */
export class FakeWindowManager implements WindowManager {
  windows = new Map<string, string[]>();
  pids = new Map<string, number>();
  classes = new Map<string, string>();
  activated: string[] = [];
  transients = new Map<string, string | null>();
  fullscreen = new Set<string>();
  /** Windows that exist but findByClass doesn't return (unmapped), by class. */
  hidden = new Map<string, WindowDescription[]>();
  active: string | null = null;
  async describeClass(wmClass: string): Promise<WindowDescription[]> {
    const visible = (this.windows.get(wmClass) ?? []).map((id) => ({ id, mapped: true, managed: true, states: [], title: wmClass }));
    return [...visible, ...(this.hidden.get(wmClass) ?? [])];
  }
  screenOffCalls = 0;
  async findByClass(wmClass: string) {
    return this.windows.get(wmClass) ?? [];
  }
  async activate(windowId: string) {
    this.activated.push(windowId);
    this.active = windowId;
  }
  async activeWindow() {
    return this.active;
  }
  async pidOf(windowId: string) {
    return this.pids.get(windowId) ?? null;
  }
  async classOf(windowId: string) {
    const c = this.classes.get(windowId);
    return c ? [c, c] : [];
  }
  async setClass(windowId: string, wmClass: string) {
    this.classes.set(windowId, wmClass);
  }
  async setTransientFor(windowId: string, parentId: string | null) {
    this.transients.set(windowId, parentId);
  }
  async isFullscreen(windowId: string) {
    return this.fullscreen.has(windowId);
  }
  async setFullscreen(windowId: string) {
    this.fullscreen.add(windowId);
  }
  async screenOff() {
    this.screenOffCalls++;
  }
}
