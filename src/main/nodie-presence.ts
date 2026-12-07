/**
 * Telling Nod.ie whether she is on screen. Hidden behind another app or Home she must not keep
 * listening: "away" turns her microphone and camera off, "here" restores what away turned off.
 * Sofa runs Nod.ie's own launch command with `--presence=away|here`, which hands the word to
 * the running copy and exits (it never starts or shows her).
 */
import type { PipState } from '@shared/types';
import { expandHome } from './argv';

export type NodiePresence = 'here' | 'away';
export const NODIE_ID = 'nodie';

export interface NodiePresenceState {
  /** Home has the screen (shown and focused), with or without one of its menus. */
  homeInFront: boolean;
  /** The slide-up panel (or its keyboard) is over the app. */
  panelOpen: boolean;
  /** The session is locked, at the login screen, or on its way out. */
  locked: boolean;
  /** AppManager.foreground: null on Home, while switching, and after the panel or a guide. */
  foregroundId: string | null;
  lastAppId: string | null;
  pip: PipState;
}

/**
 * On screen ("here"): Nod.ie is the app in front, or either window of a screen-in-screen pair.
 * Anything else is "away": Home or the panel over her, another app in front, a locked screen.
 */
export function nodiePresence(state: NodiePresenceState, nodieId = NODIE_ID): NodiePresence {
  if (state.locked || state.homeInFront || state.panelOpen) return 'away';
  // A pair fills the screen: both of its windows are visible, whichever has the remote.
  if (state.pip.active) return state.pip.baseId === nodieId || state.pip.insetId === nodieId ? 'here' : 'away';
  // The panel and guides forget the foreground app without changing what is in front.
  return (state.foregroundId ?? state.lastAppId) === nodieId ? 'here' : 'away';
}

/** Nod.ie's launch command with the presence switch added: [file, args] for execFile (no shell). */
export function presenceCommand(app: { command?: string[] } | undefined, presence: NodiePresence, home?: string): [string, string[]] | null {
  if (!app?.command?.length) return null;
  const [file, ...args] = app.command.map((part) => expandHome(part, home));
  return [file!, [...args, `--presence=${presence}`]];
}

export interface NodiePresenceDeps {
  /** The command for a presence, or null when Nod.ie isn't set up. */
  command: (presence: NodiePresence) => [string, string[]] | null;
  /** Has Nod.ie a window? Nothing is sent to a Nod.ie that isn't running. */
  isRunning: () => Promise<boolean>;
  /** Run the command to its end (execFile with a timeout); rejects when it fails. */
  run: (file: string, args: string[]) => Promise<void>;
  log?: (line: string) => void;
  /** Wait before sending, so a state that flickers while windows change hands is sent once. */
  settleMs?: number;
  /** After a failed send, wait this long before trying the same thing again. */
  retryMs?: number;
  delay?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * Sends the presence when it changes: one command at a time, the newest state winning, and
 * once more after every start of Nod.ie (a fresh Nod.ie believes she is "here"). Never throws.
 */
export class NodiePresenceSender {
  private wanted: NodiePresence | null = null;
  /** What the running Nod.ie was last told; null when she hasn't been told since she started. */
  private told: NodiePresence | null = null;
  /** The last send found no Nod.ie running: nothing more is tried until she opens or the state changes. */
  private absent = false;
  /** Goes up whenever Nod.ie (re)starts or goes: a send begun before then proves nothing. */
  private epoch = 0;
  private busy = false;
  private failed: NodiePresence | null = null;
  private retryAt = 0;

  constructor(private deps: NodiePresenceDeps) {}

  /** The presence now. Call as often as you like: nothing is sent unless it changed. */
  set(presence: NodiePresence): void {
    // A Nod.ie started by something else is found again when the state next changes.
    if (presence !== this.wanted) this.absent = false;
    this.wanted = presence;
    void this.pump();
  }

  /** Nod.ie's window appeared after an open (`spawned`: Sofa started her just now). */
  opened(spawned: boolean): void {
    if (!spawned && !this.absent) return; // the copy that has been told already
    this.forget();
    void this.pump();
  }

  /** Nod.ie was closed, or her window went. */
  closed(): void { this.forget(); }

  private forget(): void {
    this.epoch++;
    this.told = null;
    this.absent = false;
    this.failed = null;
  }

  private pending(): boolean {
    if (this.wanted === null || this.wanted === this.told || this.absent) return false;
    return this.wanted !== this.failed || (this.deps.now ?? Date.now)() >= this.retryAt;
  }

  private async pump(): Promise<void> {
    if (this.busy) return; // the loop already running picks the newest state up
    this.busy = true;
    const { log = () => undefined, delay = wait, now = Date.now } = this.deps;
    try {
      while (this.pending()) {
        await delay(this.deps.settleMs ?? 300);
        if (!this.pending()) continue;
        const presence = this.wanted!;
        const epoch = this.epoch;
        const command = this.deps.command(presence);
        if (!command) break;
        if (!await this.deps.isRunning()) {
          if (epoch === this.epoch) this.absent = true;
          continue;
        }
        try {
          await this.deps.run(...command);
          log(`Nodie: presence ${presence}`);
          if (epoch === this.epoch) { this.told = presence; this.failed = null; }
        } catch (error) {
          log(`Nodie: presence ${presence} failed: ${brief(error)}`);
          this.failed = presence;
          this.retryAt = now() + (this.deps.retryMs ?? 30_000);
        }
      }
    } catch (error) {
      log(`Nodie: presence failed: ${brief(error)}`);
    } finally {
      this.busy = false;
    }
  }
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const brief = (error: unknown): string => String((error as { message?: unknown } | null)?.message ?? error).split('\n')[0]!.slice(0, 160);
