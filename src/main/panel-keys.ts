/**
 * A TV player can stop when the panel takes focus. While that player still has
 * focus, route just the panel's navigation shortcuts to the transparent overlay.
 * As in pointer mode, release everything on a focus change or registration failure.
 */
const navigation = [
  ['Up', 'ArrowUp'], ['Down', 'ArrowDown'], ['Left', 'ArrowLeft'], ['Right', 'ArrowRight'],
  ['Return', 'Enter'], ['Escape', 'Escape'], ['Backspace', 'Backspace'],
  ...Array.from('123456789', n => [n, n] as const),
] as const;

export class PanelKeys {
  private keys: string[] = [];
  private timer?: ReturnType<typeof setInterval>;
  private session?: { window: string; lastKey: string; at: number; check?: Promise<boolean> };

  constructor(private port: {
    register(key: string, press: () => void): boolean;
    unregister(key: string): void;
    activeWindow(): Promise<string | null>;
    released(): Promise<void>;
    send(key: string, repeat: boolean): void;
    lostFocus(): void;
  }) {}

  get active(): boolean { return !!this.session; }

  start(window: string): boolean {
    this.stop();
    let okHeld = false;
    const session = this.session = { window, lastKey: '', at: 0 };
    try {
      for (const [accelerator, key] of navigation) {
        if (!this.port.register(accelerator, () => {
          if (session !== this.session) return;
          const now = Date.now();
          // An OK that opens a confirmation must not also accept it. X11's
          // first auto-repeat can arrive much later than subsequent ones.
          const repeat = key === 'Enter' ? okHeld : session.lastKey === key && now - session.at < 350;
          if (key === 'Enter' && !okHeld) {
            okHeld = true;
            void this.port.released().then(() => { okHeld = false; });
          }
          session.lastKey = key;
          session.at = now;
          void this.check().then(ok => {
            if (ok && session === this.session) this.port.send(key, repeat);
          });
        })) {
          this.stop();
          return false;
        }
        this.keys.push(accelerator);
      }
    } catch { this.stop(); return false; }
    this.timer = setInterval(() => void this.check(), 200);
    this.timer.unref?.();
    return true;
  }

  private async check(): Promise<boolean> {
    const session = this.session;
    if (!session) return false;
    return session.check ??= this.port.activeWindow().catch(() => null).then(active => {
      session.check = undefined;
      if (session !== this.session) return false;
      if (active === session.window) return true;
      this.stop();
      this.port.lostFocus();
      return false;
    });
  }

  stop(): void {
    this.session = undefined;
    clearInterval(this.timer);
    for (const key of this.keys.splice(0)) this.port.unregister(key);
  }
}
