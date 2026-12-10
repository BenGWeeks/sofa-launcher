/**
 * Local control: a small socket other programs of the same login (the Nod.ie voice assistant)
 * use to open an app full screen or in screen-in-screen, to pause or play it, to show a banner,
 * to change the Home background, or (a web app of our own) to have Sofa listen once for some words.
 *
 * Socket: $XDG_RUNTIME_DIR/sofa-launcher/control.sock (directory 0700, socket 0600).
 * One newline-terminated JSON request per connection (4 KB at most), one JSON line back, then
 * the connection closes. Requests name apps by Sofa's own tile ids: never a URL or a command.
 *
 * This file is the transport only: the socket, framing, validation and the rate limit. What a
 * request does is the dispatcher's business (control-dispatch.ts). Nothing here throws into
 * the launcher.
 */
import { chmodSync, lstatSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { BACKGROUND_IDS, type Background } from '@shared/backgrounds';
import { MAX_SEARCH, sanitizeSearch } from './command';
import { MEDIA_ACTIONS, type MediaAction } from './media-command';
import { charCount, MAX_NOTIFY_CHARS, NOTIFY_ICONS, NOTIFY_SOURCES, NotifyLimiter, sanitizeNotifyText, type NotifyIcon, type NotifySource } from './notify';
import { ensurePrivateDir, runtimeDir } from './now-playing';
import { isWatchItemId } from './watch-history';

// ---- the protocol ----------------------------------------------------------

export const CONTROL_VERSION = 1;
export const CONTROL_SOCKET = 'control.sock';
export const MAX_REQUEST_BYTES = 4096;
export const CORNERS = ['bottom-right', 'bottom-left', 'top-left', 'top-right'] as const;
export type Corner = typeof CORNERS[number];
export type ControlError = 'unknown_app' | 'unknown_item' | 'busy' | 'locked' | 'no_base' | 'invalid' | 'rate_limited' | 'failed';

export type ControlRequest =
  | { cmd: 'list' }
  | { cmd: 'open'; appId: string }
  | { cmd: 'pip'; inset: string; base: string; corner: Corner }
  | { cmd: 'pip-close'; keep: 'base' | 'inset' }
  | { cmd: 'search'; appId: string; query: string }
  | { cmd: 'recent'; appId?: string; limit: number }
  | { cmd: 'resume'; id: string }
  | { cmd: 'home' }
  | { cmd: 'media'; action: MediaAction }
  /** With `value`: change the Home background. Without: ask which one is on and what there is. */
  | { cmd: 'background'; value?: Background }
  | { cmd: 'notify'; text: string; source: NotifySource; icon?: NotifyIcon }
  /** Listen once for the web app in front, and answer with the words (app-dictation.ts). */
  | { cmd: 'dictate'; appId: string };

export interface ControlAppRef { appId: string; name: string }
export interface ControlTile extends ControlAppRef {
  type: 'app' | 'camera';
  running: boolean;
  /** `search` works on this tile; left out when it does not. */
  searchable?: true;
}
export interface ControlList {
  ok: true;
  tiles: ControlTile[];
  screen: 'home' | 'app';
  pip: null | { base: ControlAppRef; inset: ControlAppRef; focused: 'base' | 'inset' };
}
export interface ControlFailure { ok: false; error: ControlError; message: string }
/** One thing from the watch history. `resume` says how it can be opened again: at the video itself, or by searching for its title. */
export interface ControlRecentItem { id: string; appId: string; appName: string; title: string; at: string; resume: 'exact' | 'search' | 'none' }
export interface ControlRecent { ok: true; items: ControlRecentItem[] }
export interface ControlBackgrounds { ok: true; value: Background; options: { id: Background; name: string }[] }
export interface ControlWords { ok: true; text: string }
export type ControlReply = { ok: true } | ControlWords | ControlList | ControlRecent | ControlBackgrounds | ControlFailure;
/** `gone` (`dictate` only) aborts when nobody waits for the answer any more: the caller has closed the connection, or the server has given up. */
export type ControlDispatch = (request: ControlRequest, gone?: AbortSignal) => Promise<ControlReply>;

export const failure = (error: ControlError, message: string): ControlFailure => ({ ok: false, error, message });
/** The answer to an action that has to wait for a dictation. Not the caller's doing, so this very answer costs it nothing. */
export const DICTATING: ControlFailure = failure('busy', 'An app is listening');

/** `base` when the caller means "whatever is in front". */
export const CURRENT = 'current';
/** Tile ids as Sofa makes them (config ids, `steam-<n>`, camera ids): never a path, URL or command. */
const APP_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const isAppId = (value: unknown): value is string => typeof value === 'string' && APP_ID.test(value);

const FIELDS: Record<ControlRequest['cmd'], string[]> = {
  list: [],
  open: ['appId'],
  pip: ['inset', 'base', 'corner'],
  'pip-close': ['keep'],
  search: ['appId', 'query'],
  recent: ['appId', 'limit'],
  resume: ['id'],
  home: [],
  media: ['action'],
  background: ['value'],
  notify: ['text', 'source', 'icon'],
  dictate: ['appId'],
};
export const MAX_RECENT = 20;
/** Requests that only read: not counted by the rate limit. (Only `list` is answered while the screen is locked.) */
const readOnly = (request: ControlRequest): boolean =>
  request.cmd === 'list' || request.cmd === 'recent' || (request.cmd === 'background' && request.value === undefined);

/** One request line → a checked request, or why it is refused. Nothing outside the contract passes. */
export function parseRequest(line: string): ControlRequest | ControlFailure {
  let raw: unknown;
  try { raw = JSON.parse(line); } catch { return failure('invalid', 'Not JSON'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return failure('invalid', 'Expected a JSON object');
  const body = raw as Record<string, unknown>;
  if (body.v !== CONTROL_VERSION) return failure('invalid', `Only "v": ${CONTROL_VERSION} is understood`);
  const cmd = body.cmd;
  if (typeof cmd !== 'string' || !Object.hasOwn(FIELDS, cmd)) return failure('invalid', 'Unknown command');
  const allowed = FIELDS[cmd as ControlRequest['cmd']];
  const extra = Object.keys(body).find((key) => key !== 'v' && key !== 'cmd' && !allowed.includes(key));
  if (extra !== undefined) return failure('invalid', 'Unknown field');
  switch (cmd as ControlRequest['cmd']) {
    case 'list': return { cmd: 'list' };
    case 'home': return { cmd: 'home' };
    case 'media':
      // "toggle" is reserved: only the two that say what the viewer wants.
      return (MEDIA_ACTIONS as readonly unknown[]).includes(body.action) ? { cmd: 'media', action: body.action as MediaAction } : failure('invalid', 'action must be "play" or "pause"');
    case 'background': {
      if (body.value === undefined) return { cmd: 'background' };
      // Only an id from Sofa's own list: never a path or a picture of the caller's.
      return typeof body.value === 'string' && (BACKGROUND_IDS as readonly string[]).includes(body.value)
        ? { cmd: 'background', value: body.value as Background }
        : failure('invalid', 'value must be a background id');
    }
    case 'notify': {
      if (typeof body.source !== 'string' || !(NOTIFY_SOURCES as readonly string[]).includes(body.source)) return failure('invalid', 'Unknown source');
      if (body.icon !== undefined && (typeof body.icon !== 'string' || !(NOTIFY_ICONS as readonly string[]).includes(body.icon))) return failure('invalid', 'Unknown icon');
      const text = sanitizeNotifyText(body.text);
      if (text === null) return failure('invalid', `text must be 1–${MAX_NOTIFY_CHARS} characters of plain text`);
      return { cmd: 'notify', text, source: body.source as NotifySource, ...(body.icon !== undefined ? { icon: body.icon as NotifyIcon } : {}) };
    }
    case 'dictate':
      return isAppId(body.appId) ? { cmd: 'dictate', appId: body.appId } : failure('invalid', 'appId must be a tile id');
    case 'open':
      return isAppId(body.appId) ? { cmd: 'open', appId: body.appId } : failure('invalid', 'appId must be a tile id');
    case 'search': {
      if (!isAppId(body.appId)) return failure('invalid', 'appId must be a tile id');
      // The same cleaning as `sofa-launcher open --search`: printable text only, 1–200 characters.
      const query = typeof body.query === 'string' ? sanitizeSearch(body.query) : null;
      return query === null ? failure('invalid', `query must be 1–${MAX_SEARCH} printable characters`) : { cmd: 'search', appId: body.appId, query };
    }
    case 'recent': {
      const limit = body.limit === undefined ? 10 : body.limit;
      if (body.appId !== undefined && !isAppId(body.appId)) return failure('invalid', 'appId must be a tile id');
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > MAX_RECENT) return failure('invalid', `limit must be a whole number from 1 to ${MAX_RECENT}`);
      return { cmd: 'recent', ...(body.appId !== undefined ? { appId: body.appId } : {}), limit };
    }
    case 'resume':
      return isWatchItemId(body.id) ? { cmd: 'resume', id: body.id } : failure('invalid', 'id must be an item id from "recent"');
    case 'pip': {
      const base = body.base ?? CURRENT;
      const corner = body.corner ?? CORNERS[0];
      if (!isAppId(body.inset) || body.inset === CURRENT) return failure('invalid', 'inset must be a tile id');
      if (!isAppId(base)) return failure('invalid', 'base must be a tile id or "current"');
      if (typeof corner !== 'string' || !(CORNERS as readonly string[]).includes(corner)) return failure('invalid', 'Unknown corner');
      if (base === body.inset) return failure('invalid', 'base and inset must be different apps');
      return { cmd: 'pip', inset: body.inset, base, corner: corner as Corner };
    }
    case 'pip-close': {
      const keep = body.keep ?? 'base';
      return keep === 'base' || keep === 'inset' ? { cmd: 'pip-close', keep } : failure('invalid', 'keep must be "base" or "inset"');
    }
  }
}

/** The app ids a request names, for the log (only ever checked ids). */
function describe(request: ControlRequest): string {
  switch (request.cmd) {
    case 'open': return `open ${request.appId}`;
    case 'search': return `search ${request.appId}`; // not the words: they are what someone said
    case 'pip': return `pip ${request.inset} over ${request.base} ${request.corner}`;
    case 'pip-close': return `pip-close keep ${request.keep}`;
    case 'recent': return request.appId ? `recent ${request.appId}` : 'recent';
    case 'background': return request.value ? `background ${request.value}` : 'background';
    case 'resume': return `resume ${request.id}`; // the item's id, never its title
    case 'media': return `media ${request.action}`;
    case 'dictate': return `dictate ${request.appId}`; // never the words it answers with
    case 'notify': return `notify from ${request.source} (${charCount(request.text)} chars)`; // never the words
    default: return request.cmd;
  }
}

/** At most `limit` requests in any `windowMs`. */
export class RateLimiter {
  private times: number[] = [];
  constructor(private limit = 10, private windowMs = 60_000, private now: () => number = Date.now) {}
  take(): boolean {
    const t = this.now();
    this.times = this.times.filter((at) => t - at < this.windowMs);
    if (this.times.length >= this.limit) return false;
    this.times.push(t);
    return true;
  }
  /** The last one let through doesn't count after all. */
  giveBack(): void { this.times.pop(); }
}

/**
 * `dictate` has a limit of its own and never touches the shared one: a button held down in the app
 * repeats its request many times a second, and that must not shut out the other callers. Only what
 * is let through counts, so the app can ask again within seconds of the button coming up.
 */
export class DictateLimiter extends RateLimiter {
  /** Refused in a row: only the first is logged, so that a flood does not fill the journal. */
  refused = 0;
  constructor(now?: () => number) { super(10, 5_000, now); }
  override take(): boolean {
    const allowed = super.take();
    this.refused = allowed ? 0 : this.refused + 1;
    return allowed;
  }
}

/** Whether a line that could not be used was meant as a `dictate`. */
function meantAsDictate(line: string): boolean {
  try { return (JSON.parse(line) as { cmd?: unknown } | null)?.cmd === 'dictate'; } catch { return false; }
}

/**
 * Never throws, always one reply: check, rate limit (requests that only read are exempt), dispatch, log.
 * A `notify` is counted like any other request and then against the banners' own, smaller budget;
 * a `dictate` only against its own.
 * `caller`: aborted here too when the action outlives its cap, so that whatever it holds (the
 * microphone) is let go of; `waiting` is told when the request is one that a caller's leaving ends.
 */
export async function handleLine(line: string, dispatch: ControlDispatch, limiter: RateLimiter, log: (line: string) => void = () => undefined, actionTimeoutMs = 30_000,
  notifyLimiter?: Pick<NotifyLimiter, 'take'>, caller: { gone: AbortController; waiting?(): void } = { gone: new AbortController() },
  dictateLimiter: DictateLimiter = new DictateLimiter()): Promise<ControlReply> {
  const request = parseRequest(line);
  const dictate = 'ok' in request ? meantAsDictate(line) : request.cmd === 'dictate';
  const budget = dictate ? dictateLimiter : limiter;
  const tooMany = failure('rate_limited', `Too many requests; try again in a ${dictate ? 'few seconds' : 'minute'}`);
  let label = 'request';
  let reply: ControlReply;
  if ('ok' in request) {
    // Refused requests count too: a caller sending nonsense is slowed down like any other.
    reply = budget.take() ? request : tooMany;
  } else {
    label = describe(request);
    if (!readOnly(request) && !budget.take()) reply = tooMany;
    else if (request.cmd === 'notify' && notifyLimiter && !notifyLimiter.take()) reply = failure('rate_limited', 'Too many banners; try again in a minute');
    else {
      let timer: NodeJS.Timeout | undefined;
      try {
        if (dictate) caller.waiting?.();
        reply = await Promise.race([
          dictate ? dispatch(request, caller.gone.signal) : dispatch(request),
          new Promise<ControlReply>((resolve) => { timer = setTimeout(() => { resolve(failure('failed', 'That took too long')); caller.gone.abort(); }, actionTimeoutMs); }),
        ]);
        if (reply === DICTATING) budget.giveBack();
        if (!reply || typeof reply !== 'object' || typeof reply.ok !== 'boolean') reply = failure('failed', 'No answer');
      } catch {
        reply = failure('failed', 'Something went wrong');
      } finally { clearTimeout(timer); }
    }
  }
  if (reply !== tooMany || !dictate || dictateLimiter.refused === 1) log(`Control: ${label} ${reply.ok ? 'ok' : `refused: ${reply.error} (${reply.message})`}`);
  return reply;
}

// ---- the socket ------------------------------------------------------------

/** Where the socket goes, or null without a usable XDG_RUNTIME_DIR (then Sofa does not listen). */
export function controlSocketPath(env: Record<string, string | undefined> = process.env): string | null {
  const dir = runtimeDir(env);
  return dir ? join(dir, CONTROL_SOCKET) : null;
}

const ownedByUs = (uid: number): boolean => typeof process.getuid !== 'function' || uid === process.getuid();

/**
 * Make the private folder and clear a socket left by an earlier run. Throws rather than
 * touch anything that is not ours: a linked or foreign folder, or a file that is not our socket.
 */
export function prepareSocketPath(path: string): void {
  // A unix socket address holds 107 bytes: a longer path cannot be listened on.
  if (Buffer.byteLength(path) > 107) throw new Error('the socket path is too long');
  ensurePrivateDir(dirname(path));
  let stat;
  try { stat = lstatSync(path); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw e; }
  if (!stat.isSocket() || !ownedByUs(stat.uid)) throw new Error(`${path} exists and is not our socket`);
  rmSync(path);
}

export interface ControlServerOptions {
  /** Demo, screenshot and self-check runs never listen. */
  demo: boolean;
  dispatch: ControlDispatch;
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
  /** Requests a minute, those that only read aside. */
  rateLimit?: number;
  /** Banners (`notify`) a minute, and in any 10 seconds. */
  notifyPerMinute?: number;
  notifyBurst?: number;
  idleTimeoutMs?: number;
  actionTimeoutMs?: number;
  maxConnections?: number;
  /** How often a caller that stopped sending is checked to be still there, during a dictation. */
  probeMs?: number;
  now?: () => number;
}

export class ControlServer {
  private server: Server | null = null;
  private sockets = new Set<Socket>();
  private file: string | null = null;
  private readonly limiter: RateLimiter;
  private readonly notifyLimiter: NotifyLimiter;
  private readonly dictateLimiter: DictateLimiter;
  /** Lines in the log about requests too long to be read: they count towards no limit. */
  private readonly tooLong: RateLimiter;
  private readonly log: (line: string) => void;

  constructor(private options: ControlServerOptions) {
    this.limiter = new RateLimiter(options.rateLimit ?? 10, 60_000, options.now);
    this.notifyLimiter = new NotifyLimiter(options.notifyPerMinute ?? 4, options.notifyBurst ?? 2, 10_000, options.now);
    this.dictateLimiter = new DictateLimiter(options.now);
    this.tooLong = new RateLimiter(3, 60_000, options.now);
    this.log = options.log ?? (() => undefined);
  }

  /** The socket being listened on, or null (demo mode, no XDG_RUNTIME_DIR, or it could not be made). */
  get path(): string | null { return this.file; }

  /** Start listening. Resolves with the socket path, or null when Sofa does not listen. Never rejects. */
  start(): Promise<string | null> {
    if (this.options.demo || this.server) return Promise.resolve(this.file);
    const path = controlSocketPath(this.options.env);
    if (!path) {
      this.log('Control: not listening: XDG_RUNTIME_DIR is not set to an absolute path');
      return Promise.resolve(null);
    }
    return new Promise<string | null>((resolve) => {
      const failed = (error: unknown) => {
        this.log(`Control: not listening: ${(error as Error)?.message ?? String(error)}`);
        this.server = null;
        resolve(null);
      };
      try {
        prepareSocketPath(path);
        const server = createServer({ allowHalfOpen: true }, (socket) => this.accept(socket));
        this.server = server;
        server.once('error', failed);
        // The folder is already private; the mask keeps the socket itself 0600 from the moment it exists.
        const mask = process.umask(0o177);
        try {
          server.listen(path, () => {
            try { chmodSync(path, 0o600); } catch (error) { server.close(); return failed(error); }
            server.off('error', failed);
            server.on('error', () => undefined);
            this.file = path;
            this.log('Control: listening');
            resolve(path);
          });
        } finally { process.umask(mask); }
      } catch (error) { failed(error); }
    });
  }

  private accept(socket: Socket): void {
    const idle = this.options.idleTimeoutMs ?? 5000;
    socket.on('error', () => undefined);
    if (this.sockets.size >= (this.options.maxConnections ?? 4)) {
      socket.end(`${JSON.stringify(failure('busy', 'Too many connections'))}\n`);
      socket.setTimeout(idle, () => socket.destroy());
      return;
    }
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    socket.setTimeout(idle, () => socket.destroy());
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const gone = new AbortController();
    socket.on('close', () => gone.abort()); // after an answer nobody listens to this
    /** A dictation is under way for this caller: its leaving must close the microphone. */
    let waiting = false;
    let sentAll = false;
    let probe: NodeJS.Timeout | undefined;
    /**
     * A caller that stopped sending may still be reading (`nc`), or be gone: a unix socket says
     * the same for both until something is written. So a space goes ahead of the answer now and
     * then (JSON allows it): a caller that has gone makes that fail, which closes the socket.
     */
    const look = () => {
      if (!waiting || !sentAll || probe || socket.destroyed) return;
      socket.write(' ');
      probe = setInterval(() => { if (!socket.destroyed) socket.write(' '); }, this.options.probeMs ?? 500);
    };
    socket.on('close', () => clearInterval(probe));
    const answer = (reply: ControlReply) => {
      waiting = false;
      clearInterval(probe);
      if (socket.destroyed) return;
      socket.setTimeout(idle, () => socket.destroy()); // a caller that never reads is dropped
      socket.end(`${JSON.stringify(reply)}\n`);
    };
    const run = (line: string) => {
      done = true;
      socket.setTimeout(0); // the request is in: the action may take longer than the idle limit
      void handleLine(line, this.options.dispatch, this.limiter, this.log, this.options.actionTimeoutMs, this.notifyLimiter, { gone, waiting: () => { waiting = true; look(); } }, this.dictateLimiter).then(answer, () => answer(failure('failed', 'Something went wrong')));
    };
    socket.on('data', (chunk: Buffer) => {
      if (done) return; // one request per connection: anything after the first line is ignored
      const newline = chunk.indexOf(0x0a);
      const take = newline < 0 ? chunk.length : newline + 1;
      size += take;
      if (size > MAX_REQUEST_BYTES) {
        done = true;
        if (this.tooLong.take()) this.log('Control: request refused: too long');
        return socket.destroy();
      }
      chunks.push(newline < 0 ? chunk : chunk.subarray(0, newline));
      if (newline >= 0) run(Buffer.concat(chunks).toString('utf8'));
    });
    // The caller stopped sending without finishing the line: nothing more can arrive.
    socket.on('end', () => { sentAll = true; look(); if (!done) { done = true; answer(failure('invalid', 'The request must end with a newline')); } });
  }

  /** Stop listening, drop open connections and remove the socket. */
  dispose(): void {
    const server = this.server;
    const path = this.file;
    this.server = null;
    this.file = null;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    try { server?.close(); } catch { /* already closed */ }
    if (!path) return;
    try {
      const stat = lstatSync(path);
      if (stat.isSocket() && ownedByUs(stat.uid)) rmSync(path, { force: true });
    } catch { /* already gone */ }
  }
}
