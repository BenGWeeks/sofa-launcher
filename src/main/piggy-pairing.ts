/**
 * Lightning Piggy: adding a wallet from a phone. The TV's camera can't read a dense Nostr Wallet
 * Connect QR code, so the TV shows a QR code instead: the phone's camera opens a page on this PC
 * (over the home network) where the connection string is pasted.
 *
 * A pairing session is a small HTTP server on the LAN address only (refusing anyone not on a
 * private or link-local network), made only while the add-wallet screen is on its
 * phone step, with a one-time 128-bit random token in its one path (`/pair/<token>`):
 *   GET  the page (self-contained: inline CSS, no scripts, nothing fetched)
 *   POST the pasted connection (4 KB at most), checked with parseNwcUri and then added exactly
 *        as a scanned code is (PiggyService.add)
 * Anything else, a wrong token included, is a bare 404. The session closes when a wallet is
 * added, when the screen is left, after 5 minutes, after 5 failed tries, when Sofa quits and when
 * the screen's process crashes. At most one is open at a time.
 *
 * Never logged: the token, the connection string, request bodies. Only open/added/closed/rejected.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import type { PiggyAddResult } from '@shared/piggy';
import { DEFAULT_PAIRING_PORT } from './config';
import { MAX_NWC_URI, NwcUriError, parseNwcUri } from './nwc-uri';

export const PAIRING_TTL_MS = 5 * 60_000;
export const MAX_PAIRING_BODY = 4096;
export const MAX_PAIRING_FAILURES = 5;
/** The form field the page posts. */
export const PAIRING_FIELD = 'nwc';

/** On every answer, the 404 included. */
export const PAIRING_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

export type PairingCloseReason = 'added' | 'left' | 'hidden' | 'expired' | 'too many tries' | 'quit' | 'screen crashed' | 'replaced';

/** What the TV says when a session ends without a wallet (null: the TV ended it itself, nothing to say). */
export function pairingClosedMessage(reason: PairingCloseReason): string | null {
  if (reason === 'expired') return 'That code has expired';
  if (reason === 'too many tries') return 'Too many tries from the phone, so that code was closed';
  return null;
}

export class PairingError extends Error {}

// ---- the LAN address ------------------------------------------------------

type Interfaces = NodeJS.Dict<NetworkInterfaceInfo[]>;

/** Virtual and VPN interfaces: a phone on the home network can't reach this PC on them. */
const VIRTUAL = /^(docker|br-|veth|virbr|vmnet|vboxnet|tun|tap|wg|tailscale|zt|lo)/;

const isPrivateIPv4 = (ip: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);

/**
 * Who may open the page: a device on a private (RFC 1918) or link-local IPv4 network, also
 * written IPv4-mapped (::ffff:192.168.1.20). Loopback only when the page itself is on loopback
 * (never in use: the LAN address is never loopback).
 */
export function peerAllowed(remote: string | undefined, host: string): boolean {
  const ip = (remote ?? '').toLowerCase().replace(/^::ffff:/, '');
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) || ip.split('.').some((n) => Number(n) > 255)) return false;
  if (isPrivateIPv4(ip) || ip.startsWith('169.254.')) return true;
  return ip.startsWith('127.') && host.startsWith('127.');
}

/** The interfaces of IPv4 default routes in /proc/net/route, lowest metric first. */
export function defaultRouteInterfaces(routeTable: string | null): string[] {
  if (!routeTable) return [];
  const routes: { iface: string; metric: number }[] = [];
  for (const line of routeTable.split('\n').slice(1)) {
    const [iface, destination, , flags, , , metric, mask] = line.trim().split(/\s+/);
    if (!iface || destination !== '00000000' || mask !== '00000000') continue;
    if (!(parseInt(flags ?? '0', 16) & 1)) continue; // RTF_UP
    routes.push({ iface, metric: Number(metric) || 0 });
  }
  return routes.sort((a, b) => a.metric - b.metric).map((r) => r.iface);
}

const usable = (a: NetworkInterfaceInfo) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.');

/**
 * The address a phone on the home network reaches this PC on: the primary non-internal IPv4,
 * on the default route's interface when there is one; otherwise the first real interface's
 * (private ranges first). Virtual and VPN interfaces never, even on the default route. null
 * when there is none.
 */
export function pickLanIPv4(ifaces: Interfaces, routeTable: string | null): string | null {
  for (const name of defaultRouteInterfaces(routeTable)) {
    if (VIRTUAL.test(name)) continue;
    const a = ifaces[name]?.find(usable);
    if (a) return a.address;
  }
  const candidates = Object.entries(ifaces)
    .filter(([name]) => !VIRTUAL.test(name))
    .flatMap(([, list]) => (list ?? []).filter(usable).map((a) => a.address));
  return candidates.find(isPrivateIPv4) ?? candidates[0] ?? null;
}

export function lanIPv4(): string | null {
  let table: string | null = null;
  try { table = readFileSync('/proc/net/route', 'utf8'); } catch { /* not Linux: interfaces only */ }
  return pickLanIPv4(networkInterfaces(), table);
}

// ---- the page --------------------------------------------------------------

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const STYLE = `
*{box-sizing:border-box}
html{background:#7a30f3}
body{margin:0;min-height:100vh;font:17px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#fff;
  background:radial-gradient(120% 70% at 50% 0%,#b35cff 0%,#9b40ff 35%,#7a30f3 100%)}
main{max-width:30rem;margin:0 auto;padding:1.4rem 1.1rem 2rem;display:flex;flex-direction:column;gap:1rem}
.brand{display:flex;align-items:center;gap:.6rem;font-weight:900;font-size:1.35rem;letter-spacing:-.01em}
.brand svg{width:2.2rem;height:2.2rem;flex:none}
h1{margin:.2rem 0 0;font-size:1.7rem;line-height:1.2;font-weight:800}
.card{background:rgba(255,255,255,.14);border-radius:1.1rem;padding:1rem 1.1rem}
.help{margin:0;padding-left:1.3rem}
.help li+li{margin-top:.35rem}
b{color:#ffd700}
label{display:block;font-weight:700;margin-bottom:.5rem}
textarea{display:block;width:100%;min-height:9rem;padding:.8rem;border:0;border-radius:.8rem;font:15px/1.35 ui-monospace,Menlo,Consolas,monospace;
  color:#2a1150;background:#fff;resize:vertical;word-break:break-all}
textarea:focus{outline:.25rem solid #ffd700;outline-offset:.1rem}
button{display:block;width:100%;margin-top:1rem;padding:1rem;border:0;border-radius:2rem;font:800 1.35rem system-ui,sans-serif;
  color:#fff;background:#ec008c;box-shadow:0 .35rem 0 #a10061;cursor:pointer}
button:active{transform:translateY(.2rem);box-shadow:0 .15rem 0 #a10061}
.problem{background:#d81b60;border-radius:.8rem;padding:.8rem 1rem}
.problem p{margin:.2rem 0 0;font-size:.95rem}
.ok{text-align:center;padding:2rem 1rem}
.ok svg{width:5rem;height:5rem}
.small{margin:0;font-size:.9rem;opacity:.92}
.warn{background:#2a1150;border-left:.4rem solid #ffd700;border-radius:.8rem;padding:.8rem 1rem;font-size:.95rem}
.warn strong{color:#ffd700}
`;

const BOLT = '<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="23" fill="#ffd700"/><path d="M27 6 13 27h10l-3 15 15-22H25z" fill="#ec008c"/></svg>';
const TICK = '<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="23" fill="#ffd700"/><path d="m13 25 7 7 15-16" fill="none" stroke="#7a30f3" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main><div class="brand">${BOLT}Lightning Piggy</div>${body}</main></body></html>`;
}

/** The form: posts to this same address (no action: the token is never written into the page). */
export function pairingFormPage(problem?: { title: string; detail?: string; triesLeft?: number }): string {
  const warn = problem
    ? `<div class="problem" role="alert"><strong>${escapeHtml(problem.title)}</strong>${problem.detail ? `<p>${escapeHtml(problem.detail)}</p>` : ''}${problem.triesLeft !== undefined ? `<p>${problem.triesLeft} ${problem.triesLeft === 1 ? 'try' : 'tries'} left.</p>` : ''}</div>`
    : '';
  return page('Add a wallet to the TV', `<h1>Add a wallet to the TV</h1>${warn}
<div class="warn"><strong>Only on your own home Wi-Fi.</strong> The connection is sent from this phone to the TV over your home network without encryption. Never do this on guest or public Wi-Fi.</div>
<div class="card"><ol class="help"><li>In your wallet app, find <b>Nostr Wallet Connect</b> and create a connection with <b>only</b> the <b>get_balance</b> (read balance) permission, plus <b>get_info</b> if it asks. That is all the TV uses. Never give it permission to <b>send payments</b>, or anything else.</li><li>Copy it, paste it here and press <b>Add</b>.</li></ol></div>
<form method="post" autocomplete="off"><label for="${PAIRING_FIELD}">Paste your wallet connection (nostr+walletconnect://…)</label><textarea id="${PAIRING_FIELD}" name="${PAIRING_FIELD}" maxlength="${MAX_NWC_URI}" required autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="nostr+walletconnect://…"></textarea><button type="submit">Add</button></form>
<p class="small">The TV only ever asks for the balance. Once it arrives, the TV stores the connection encrypted with its keyring; on the way there it is not encrypted.</p>`);
}

export function pairingDonePage(): string {
  return page('Wallet added', `<div class="card ok">${TICK}<h1>Added: you can close this page</h1><p class="small">Now give your piggy a name on the TV.</p></div>`);
}

export function pairingLockedPage(): string {
  return page('Too many tries', `<div class="problem" role="alert"><strong>Too many tries</strong><p>This page is closed. Start again on the TV for a new code.</p></div>`);
}

// ---- a session -------------------------------------------------------------

export interface PairingOptions {
  /** The address the phone uses (in the URL). */
  host: string;
  /** 0 in tests: any free port. */
  port: number;
  /** PiggyService.add: the very path a scanned code takes. */
  add: (uri: string) => PiggyAddResult;
  onAdded: (id: string) => void;
  onClosed: (reason: PairingCloseReason) => void;
  log: (line: string) => void;
  ttlMs?: number;
}

const notFound = (res: ServerResponse) => { res.writeHead(404, { ...PAIRING_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found'); };

function sendHtml(res: ServerResponse, status: number, html: string, close = false): Promise<void> {
  return new Promise((done) => {
    res.writeHead(status, { ...PAIRING_HEADERS, 'Content-Type': 'text/html; charset=utf-8', ...(close ? { Connection: 'close' } : {}) });
    res.end(html, done);
  });
}

export class PairingSession {
  readonly token = randomBytes(16).toString('hex');
  private readonly tokenBytes = Buffer.from(this.token);
  private server: Server | null = null;
  private timer: NodeJS.Timeout | null = null;
  private failures = 0;
  /** No more tries are taken (added, locked or closed); the server may still be finishing an answer. */
  private done = false;
  private closed = false;
  port = 0;

  private constructor(private readonly opts: PairingOptions) {}

  /** Listen; rejects with a PairingError in plain words (never the token). */
  static async open(opts: PairingOptions): Promise<PairingSession> {
    const session = new PairingSession(opts);
    await session.listen();
    return session;
  }

  get url(): string { return `http://${this.opts.host}:${this.port}/pair/${this.token}`; }
  get isOpen(): boolean { return !this.closed; }

  private listen(): Promise<void> {
    const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000, connectionsCheckingInterval: 2_000, maxHeaderSize: 8192 }, (req, res) => this.handle(req, res));
    server.maxConnections = 16;
    server.on('clientError', (_e, socket) => socket.destroy());
    this.server = server;
    return new Promise((ok, fail) => {
      server.once('error', (e: NodeJS.ErrnoException) => {
        this.server = null; this.closed = true;
        fail(new PairingError(e.code === 'EADDRINUSE'
          ? `Port ${this.opts.port} is in use by another program (piggy_pairing_port in config.toml changes it)`
          : 'The TV could not open its pairing page'));
      });
      // Only the advertised LAN address: not loopback, a VPN or any other interface.
      server.listen(this.opts.port, this.opts.host, () => {
        const at = server.address();
        this.port = typeof at === 'object' && at ? at.port : this.opts.port;
        this.timer = setTimeout(() => this.close('expired'), this.opts.ttlMs ?? PAIRING_TTL_MS);
        this.timer.unref?.();
        this.opts.log(`Piggy pairing: open on ${this.opts.host}:${this.port}`);
        ok();
      });
    });
  }

  /** Constant-time: the path must be exactly /pair/<token>. */
  private tokenMatches(url: string | undefined): boolean {
    const path = (url ?? '').split('?')[0]!;
    if (!path.startsWith('/pair/')) return false;
    const given = Buffer.from(path.slice('/pair/'.length));
    if (given.length !== this.tokenBytes.length) {
      timingSafeEqual(this.tokenBytes, this.tokenBytes); // the same work either way
      return false;
    }
    return timingSafeEqual(given, this.tokenBytes);
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    if (this.done || !peerAllowed(req.socket.remoteAddress, this.opts.host) || !this.tokenMatches(req.url)) { req.resume(); notFound(res); return; }
    if (req.method === 'GET') { req.resume(); void sendHtml(res, 200, pairingFormPage()); return; }
    if (req.method === 'POST') { this.post(req, res); return; }
    req.resume();
    notFound(res);
  }

  private post(req: IncomingMessage, res: ServerResponse): void {
    const declared = Number(req.headers['content-length']);
    if (declared > MAX_PAIRING_BODY) { this.tooBig(req, res); return; }
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on('data', (chunk: Buffer) => {
      if (over) return;
      size += chunk.length;
      if (size > MAX_PAIRING_BODY) { over = true; chunks.length = 0; this.tooBig(req, res); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (over) return;
      const body = Buffer.concat(chunks).toString('utf8');
      chunks.length = 0;
      this.submit(new URLSearchParams(body).get(PAIRING_FIELD) ?? '', res);
    });
    req.on('error', () => undefined);
  }

  private tooBig(req: IncomingMessage, res: ServerResponse): void {
    // Stop reading; answer, then drop the connection (the rest of the body is never read).
    req.pause();
    void this.fail(res, 413, { title: 'That is too long to be a wallet connection' }, true).then(() => req.destroy());
  }

  private submit(text: string, res: ServerResponse): void {
    if (this.done) { notFound(res); return; }
    const uri = text.trim();
    try {
      if (uri.length > MAX_NWC_URI) throw new NwcUriError('That is too long to be a wallet connection');
      parseNwcUri(uri);
    } catch (e) {
      void this.fail(res, 400, { title: 'That doesn’t look like a wallet connection', detail: e instanceof NwcUriError ? e.message : undefined });
      return;
    }
    const result = this.opts.add(uri);
    if (!result.ok) { void this.fail(res, 400, { title: 'The TV couldn’t add that wallet', detail: result.message }); return; }
    this.done = true;
    this.opts.log('Piggy pairing: added');
    this.opts.onAdded(result.id);
    void sendHtml(res, 200, pairingDonePage(), true).then(() => this.close('added'));
  }

  private async fail(res: ServerResponse, status: number, problem: { title: string; detail?: string }, close = false): Promise<void> {
    if (this.done) { notFound(res); return; }
    this.failures++;
    this.opts.log('Piggy pairing: rejected');
    if (this.failures >= MAX_PAIRING_FAILURES) {
      this.done = true;
      await sendHtml(res, 429, pairingLockedPage(), true);
      this.close('too many tries');
      return;
    }
    await sendHtml(res, status, pairingFormPage({ ...problem, triesLeft: MAX_PAIRING_FAILURES - this.failures }), close);
  }

  /** Stop listening and drop every connection. Once only; tells onClosed why. */
  close(reason: PairingCloseReason): void {
    if (this.closed) return;
    this.closed = true;
    this.done = true;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const server = this.server;
    this.server = null;
    if (server) { server.close(); server.closeAllConnections(); }
    this.opts.log(`Piggy pairing: closed (${reason})`);
    this.opts.onClosed(reason);
  }
}

// ---- one session at a time -------------------------------------------------

export type PairingOpenResult = { ok: true; url: string } | { ok: false; message: string };

export interface PiggyPairingOptions extends Omit<PairingOptions, 'host' | 'port'> {
  port: () => number;
  /** The LAN address (lanIPv4); null when there is none. */
  address: () => string | null;
}

/** Holds the one pairing session there may be. Opening another closes the first. */
export class PiggyPairing {
  private session: PairingSession | null = null;
  private generation = 0;

  constructor(private readonly opts: PiggyPairingOptions) {}

  async open(): Promise<PairingOpenResult> {
    this.close('replaced');
    const mine = ++this.generation;
    const host = this.opts.address();
    if (!host) return { ok: false, message: 'This TV has no home-network address, so a phone can’t reach it' };
    let session: PairingSession;
    try {
      session = await PairingSession.open({
        ...this.opts, host, port: this.opts.port(),
        onClosed: (reason) => { if (this.session === session) this.session = null; this.opts.onClosed(reason); },
      });
    } catch (e) {
      return { ok: false, message: e instanceof PairingError ? e.message : 'The TV could not open its pairing page' };
    }
    // Closed (or opened again) while it was starting: this one is not wanted any more.
    if (mine !== this.generation) { session.close('replaced'); return { ok: false, message: 'Pairing was cancelled' }; }
    this.session = session;
    return { ok: true, url: session.url };
  }

  close(reason: PairingCloseReason): void {
    this.generation++;
    const s = this.session;
    this.session = null;
    s?.close(reason);
  }
}

/** Demo mode (screenshots): a documentation address and an obviously made-up token; nothing listens. */
export const DEMO_PAIRING_URL = `http://192.0.2.10:${DEFAULT_PAIRING_PORT}/pair/${'0123456789abcdef'.repeat(2)}`;
