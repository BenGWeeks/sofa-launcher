/**
 * Telling Nod.ie whether she is on screen. Hidden behind another app or Home she must not keep
 * listening: "away" turns her microphone and camera off, "here" restores what away turned off.
 * Sofa runs Nod.ie's own launch command with `--presence=away|here`, which hands the word to
 * the running copy and exits (it never starts or shows her).
 */
import { connect } from 'node:net';
import { join } from 'node:path';
import type { PipState } from '@shared/types';
import { expandHome } from './argv';
import { lockedOrAway } from './power';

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

/** The session-state probe (loginctl) as a presence: a probe that fails counts as locked, so she stops listening. */
export function lockProbeSaysAway(error: unknown, stdout: string): boolean {
  return !!error || lockedOrAway(stdout);
}

/**
 * Before the timer sends "away": is she really hidden? Not if hers is the window in front (shown by
 * her tray icon or hotkey, or started by hand, not by Sofa) — unless the session is locked or ending,
 * or Home or the panel is up, since then nobody can see her. Any failure counts as away.
 */
export async function nodieStillAway(look: {
  leaving: boolean; homeInFront: boolean; panelOpen: boolean;
  locked: () => Promise<boolean>; activeAppId: () => Promise<string | null>;
}): Promise<boolean> {
  if (look.leaving || look.homeInFront || look.panelOpen) return true;
  try {
    // The window first: while another is in front (nearly always) the lock need not be asked.
    if ((await look.activeAppId()) !== 'nodie') return true;
    return await look.locked();
  } catch {
    return true;
  }
}

/** Nod.ie's own socket, when this login has a runtime folder: the cheap way to tell her. */
export function nodieSocketPath(runtimeDir = process.env.XDG_RUNTIME_DIR): string | null {
  return runtimeDir && runtimeDir.startsWith('/') ? join(runtimeDir, 'nodie', 'voice.sock') : null;
}

/** One frame of Nod.ie's socket: [kind 'J'][length, u32 big-endian][JSON]. */
function jsonFrame(value: unknown): Buffer {
  const json = Buffer.from(JSON.stringify(value), 'utf8');
  const head = Buffer.alloc(5);
  head.writeUInt8(0x4a, 0);
  head.writeUInt32BE(json.length, 1);
  return Buffer.concat([head, json]);
}
export const presenceFrame = (presence: NodiePresence): Buffer => jsonFrame({ v: 1, type: 'presence', value: presence });

/** Her answer to a presence frame: true only for `{"type":"ok","presence":<the word sent>}`. */
export function presenceAccepted(reply: Buffer, presence: NodiePresence): boolean | null {
  if (reply.length < 5) return null; // not all here yet
  const length = reply.readUInt32BE(1);
  if (reply[0] !== 0x4a || length > 65_536) return false;
  if (reply.length < 5 + length) return null;
  try {
    const answer = JSON.parse(reply.subarray(5, 5 + length).toString('utf8')) as { type?: unknown; presence?: unknown } | null;
    return answer?.type === 'ok' && answer.presence === presence;
  } catch { return false; }
}

/**
 * Tell Nod.ie over her socket: connect, send the frame, read her answer. True only when she
 * answers ok with the same word. False when there is no socket (she isn't running, or is an
 * older Nod.ie), she answers an error or anything else, or nothing comes within `timeoutMs`:
 * the caller then falls back to her command. Never rejects.
 */
export function sendPresenceToSocket(path: string | null, presence: NodiePresence, timeoutMs = 2000): Promise<boolean> {
  if (!path) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let done = false;
    let reply = Buffer.alloc(0);
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const socket = connect(path);
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once('connect', () => socket.write(presenceFrame(presence)));
    socket.on('data', (chunk: Buffer) => {
      reply = Buffer.concat([reply, chunk]);
      const accepted = presenceAccepted(reply, presence);
      if (accepted !== null) finish(accepted);
    });
    socket.once('error', () => finish(false));
    socket.once('close', () => finish(false));
  });
}

export interface NodiePresenceDeps {
  /** Nod.ie's main process id; null when she isn't running (nothing is sent then). Cheap: no new process of hers. */
  pid: () => Promise<number | null>;
  /** The cheap way (her socket): true when she answered ok. Missing or false: the command is used. */
  socket?: (presence: NodiePresence) => Promise<boolean>;
  /** The command for a presence, or null when Nod.ie isn't set up. */
  command: (presence: NodiePresence) => [string, string[]] | null;
  /** Run the command to its end (execFile with a timeout); rejects when it fails. Starts a whole Nod.ie process. */
  run: (file: string, args: string[]) => Promise<void>;
  /**
   * Asked before the timer sends "away", and every tick while she was told "away" or is in front by
   * her own window: false when Nod.ie is in fact the window in front (shown or started by something
   * other than Sofa). She is then told "here" instead. Must be cheap (no Nod.ie process): a look that
   * finds nothing new sends nothing. Not asked after a real change (`changed`).
   */
  stillAway?: () => Promise<boolean>;
  log?: (line: string) => void;
  /** Wait before sending, so a state that flickers while windows change hands is sent once. */
  settleMs?: number;
  /** The least time between two sends: a burst of changes becomes one send of the newest state. */
  gapMs?: number;
  /** How often tick() looks at her process id. */
  pidEveryMs?: number;
  /** How often "away" is repeated, by the way it was last sent (the command is costly, the socket is not). */
  repeatMs?: { socket: number; command: number };
  /** After a failed send, wait this long before trying again unprompted (doubling, up to 5 minutes). */
  retryMs?: number;
  delay?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * Keeps Nod.ie told. A real change of what is on screen (`changed`) always sends, even the same
 * word again: she may have been shown or restarted by something else since. The timer (`tick`)
 * only looks: it sends when the word differs from what she was told, when her process id
 * changed (a new Nod.ie believes she is "here"), and now and then to repeat "away". Before the
 * timer sends "away", and every tick while she was told "away", it asks `stillAway`: her own window
 * in front makes it "here" (see `byWindow`). A failed send is tried again after 30 s, then 1, 2, 4
 * and 5 minutes, however the word was worked out; only a real change, or another window taking the
 * front from hers, sends sooner. One send at a time, at most one per `gapMs`, the newest state
 * winning. Never throws.
 */
export class NodiePresenceSender {
  private wanted: NodiePresence | null = null;
  /** What the Nod.ie with process id `pid` was last told; null when she hasn't been. */
  private told: NodiePresence | null = null;
  private pid: number | null = null;
  /** A real change (`changed`): send even though `wanted` is what she was told. */
  private dirty = false;
  /** The timer asks to look at the screen (`stillAway`): a send follows only if the look finds something new. */
  private look = false;
  /** The timer's "away" repeat is due: send it again (without a line) unless the look finds her in front. */
  private repeat = false;
  /**
   * She is in front by her own window, though Sofa works out "away" (she was shown or started by
   * something else), so she is to be told "here". Every tick looks again; a real change or "here" from Sofa ends it.
   */
  private byWindow = false;
  private busy = false;
  private probing = false;
  private sentAt = -Infinity;
  private sentBy: 'socket' | 'command' = 'command';
  private pidAt = -Infinity;
  private retryAt = -Infinity;
  private errorAt = -Infinity;
  private fails = 0;

  constructor(private deps: NodiePresenceDeps) {}

  private now(): number { return (this.deps.now ?? Date.now)(); }

  /** What is on screen changed (app in front, Home, panel, screen-in-screen): send, whatever was sent before. */
  changed(presence: NodiePresence): void {
    this.wanted = presence;
    this.dirty = true;
    this.look = false;
    this.repeat = false;
    this.byWindow = false;
    void this.pump();
  }

  /** The timer: cheap checks only. Call every few seconds with the presence now. */
  tick(presence: NodiePresence): void {
    this.wanted = presence;
    if (presence === 'here') this.byWindow = false;
    const now = this.now();
    const every = (this.deps.repeatMs ?? { socket: 30_000, command: 300_000 })[this.sentBy];
    if (presence === 'away' && !this.dirty) {
      if (this.told === 'away' && now - this.sentAt >= every) this.repeat = this.look = true;
      // Look every tick (cheap: no send, no Nod.ie process): shown from her tray or hotkey she is told
      // "here" within a tick or two, and another window taking the front from her sends "away" as soon.
      if (this.deps.stillAway && (this.byWindow || this.told === 'away')) this.look = true;
    }
    if (now - this.pidAt >= (this.deps.pidEveryMs ?? 15_000)) void this.probe();
    void this.pump();
  }

  /** Nod.ie's window appeared after an open through Sofa: if that is a new Nod.ie, tell her now. */
  opened(): void { void this.probe(); }

  /** Nod.ie was closed, or her window went: whatever runs next has been told nothing. */
  closed(): void {
    this.pid = null;
    this.told = null;
    this.byWindow = false;
  }

  /** Has her process changed? A different one has been told nothing. */
  private async probe(): Promise<void> {
    if (this.probing || this.busy) return; // a send reads the process id itself
    this.probing = true;
    try {
      this.notePid(await this.readPid());
      void this.pump();
    } catch (error) {
      this.problem(`Nodie: presence failed: ${brief(error)}`);
    } finally {
      this.probing = false;
    }
  }

  private async readPid(): Promise<number | null> {
    this.pidAt = this.now();
    return this.deps.pid();
  }

  private notePid(pid: number | null): void {
    if (pid !== this.pid) this.told = null;
    this.pid = pid;
  }

  /** Something to send, to a Nod.ie that is (as far as is known) running. */
  private pending(): boolean {
    if (this.wanted === null) return false;
    if (this.dirty) return true;
    if (this.pid === null) return false;
    if (this.look && this.wanted === 'away') return true;
    // Owed a word: wait out the backoff after a failed send, whichever way the word was worked out.
    const word = this.byWindow && this.wanted === 'away' ? 'here' : this.wanted;
    return word !== this.told && this.now() >= this.retryAt;
  }

  /** At most one line per `retryMs` for a fault that would otherwise repeat with the timer. */
  private problem(line: string): void {
    const now = this.now();
    this.retryAt = now + (this.deps.retryMs ?? 30_000);
    if (now - this.errorAt < (this.deps.retryMs ?? 30_000)) return;
    this.errorAt = now;
    this.deps.log?.(line);
  }

  private async pump(): Promise<void> {
    if (this.busy) return; // the loop already running picks the newest state up
    this.busy = true;
    const { log = () => undefined, delay = wait } = this.deps;
    try {
      while (this.pending()) {
        await delay(Math.max(this.deps.settleMs ?? 300, this.sentAt + (this.deps.gapMs ?? 2000) - this.now()));
        if (!this.pending()) continue;
        let presence = this.wanted!;
        const fromChange = this.dirty;
        const repeat = this.repeat;
        this.dirty = false;
        this.look = false;
        this.repeat = false;
        let quiet = false;
        // The timer's "away", its repeat or only its look (a real change is never held back, nor looked at).
        if (presence === 'away' && !fromChange) {
          const wasInFront = this.byWindow;
          let inFront = false;
          if (this.deps.stillAway) {
            inFront = !await this.deps.stillAway().catch(() => true); // a failed look is away
            if (this.dirty) continue; // a real change came meanwhile: it wins
            this.byWindow = inFront;
          }
          if (inFront) {
            // Her own window is in front: "here", unless she was told so, or is waiting out a failure.
            if (this.told === 'here' || this.now() < this.retryAt) continue;
            presence = 'here';
          } else if (!wasInFront) {
            if (repeat) quiet = true; // the usual repeat of "away"
            else if (this.told === 'away' || this.now() < this.retryAt) continue; // a look that found nothing new
          } // else another window took the front from hers: "away" now, logged
        }
        this.notePid(await this.readPid());
        if (this.dirty) continue; // a real change came during the lookup: send that instead
        if (this.pid === null) continue; // not running: tick() finds her when she starts
        const pid = this.pid;
        try {
          const by = await this.send(presence);
          if (!by) break; // not set up: nothing to send with
          this.sentAt = this.now();
          this.sentBy = by;
          if (!quiet) log(`Nodie: presence ${presence}`);
          if (this.pid === pid) this.told = presence;
          this.retryAt = -Infinity;
          this.fails = 0;
        } catch (error) {
          this.told = null;
          this.sentAt = this.now();
          log(`Nodie: presence ${presence} failed: ${brief(error)}`);
          // Each try starts a whole Nod.ie process: wait twice as long after every failure in a row.
          this.retryAt = this.now() + Math.min((this.deps.retryMs ?? 30_000) * 2 ** this.fails++, 300_000);
        }
      }
    } catch (error) {
      this.dirty = false;
      this.told = null;
      this.problem(`Nodie: presence failed: ${brief(error)}`);
    } finally {
      this.busy = false;
    }
  }

  private async send(presence: NodiePresence): Promise<'socket' | 'command' | null> {
    if (this.deps.socket && await this.deps.socket(presence).catch(() => false)) return 'socket';
    const command = this.deps.command(presence);
    if (!command) return null;
    await this.deps.run(...command);
    return 'command';
  }
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const brief = (error: unknown): string => String((error as { message?: unknown } | null)?.message ?? error).split('\n')[0]!.slice(0, 160);
