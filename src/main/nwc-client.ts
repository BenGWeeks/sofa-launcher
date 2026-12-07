/**
 * A read-only Nostr Wallet Connect (NIP-47) client, for the main process only.
 *
 * It can ask a wallet for its balance and its details, and nothing else: every request goes
 * through `requestEvent`, which refuses any method not in READ_ONLY_METHODS. There is no code
 * path that builds a payment, an invoice or any other request.
 *
 * One request is one short visit to a relay: connect, read the wallet's info event (kind 13194:
 * what it supports, and which encryption), send the request (kind 23194), wait for the answer
 * (kind 23195), close. Signing and encryption (NIP-44 v2, or NIP-04 for wallets that only
 * offer that) come from nostr-tools. Every step is bounded by a timeout; relays are tried in
 * turn, once each.
 */
import { finalizeEvent, getPublicKey, verifyEvent, type Event } from 'nostr-tools/pure';
import * as nip04 from 'nostr-tools/nip04';
import * as nip44 from 'nostr-tools/nip44';
import { hexBytes, type NwcConnection } from './nwc-uri';

/** The only NIP-47 methods this launcher will ever send: reading, never spending or invoicing. */
export const READ_ONLY_METHODS = Object.freeze(['get_balance', 'get_info'] as const);
export type ReadMethod = (typeof READ_ONLY_METHODS)[number];

export function isReadOnlyMethod(method: unknown): method is ReadMethod {
  return typeof method === 'string' && (READ_ONLY_METHODS as readonly string[]).includes(method);
}

export type NwcErrorKind = 'relay' | 'timeout' | 'wallet' | 'unsupported' | 'refused';

export class NwcError extends Error {
  constructor(readonly kind: NwcErrorKind, message: string, readonly code?: string) { super(message); }
}

/** The bit of a WebSocket this needs (Node's global WebSocket, or a fake in tests). */
export interface SocketLike {
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
}
export type SocketFactory = (url: string) => SocketLike;

export interface NwcOptions {
  socket?: SocketFactory;
  /** One relay visit, start to answer. */
  timeoutMs?: number;
  /** Seconds since the epoch, for the request's created_at (tests). */
  now?: () => number;
}

type Encryption = 'nip44_v2' | 'nip04';
/** Answers bigger than this are not a balance: not decrypted. */
const MAX_CONTENT = 64 * 1024;

/**
 * Build the signed, encrypted request event. The single choke point for what gets sent:
 * anything but a read-only method throws before any key is used.
 */
export function requestEvent(conn: NwcConnection, method: string, encryption: Encryption, createdAt: number): Event {
  if (!isReadOnlyMethod(method)) throw new NwcError('refused', `Refusing to send "${String(method).slice(0, 32)}": this launcher is read-only`);
  const sk = hexBytes(conn.secret);
  const payload = JSON.stringify({ method, params: {} });
  const content = encryption === 'nip44_v2'
    ? nip44.encrypt(payload, nip44.getConversationKey(sk, conn.walletPubkey))
    : nip04.encrypt(sk, conn.walletPubkey, payload);
  const tags = [['p', conn.walletPubkey], ...(encryption === 'nip44_v2' ? [['encryption', 'nip44_v2']] : [])];
  return finalizeEvent({ kind: 23194, created_at: createdAt, tags, content }, sk);
}

/** Which encryption to use, from the info event: NIP-44 when offered, else NIP-04 (the default when none is named). */
export function chooseEncryption(info: Event | null): Encryption {
  const named = info?.tags.find((t) => t[0] === 'encryption')?.[1]?.split(/\s+/) ?? [];
  return named.includes('nip44_v2') ? 'nip44_v2' : 'nip04';
}

/** The methods an info event says the wallet supports (its content is a space-separated list). */
export function supportedMethods(info: Event | null): string[] | null {
  return info ? info.content.split(/\s+/).filter(Boolean) : null;
}

function decrypt(conn: NwcConnection, content: string): string {
  if (content.length > MAX_CONTENT) throw new NwcError('wallet', 'The wallet sent an answer that is too large');
  const sk = hexBytes(conn.secret);
  // NIP-04 payloads carry "?iv="; NIP-44 v2 ones are plain base64.
  return content.includes('?iv=') ? nip04.decrypt(sk, conn.walletPubkey, content) : nip44.decrypt(content, nip44.getConversationKey(sk, conn.walletPubkey));
}

/** One visit to one relay. */
function viaRelay(url: string, conn: NwcConnection, method: ReadMethod, opts: Required<NwcOptions>): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let socket: SocketLike | null = null;
    let info: Event | null = null;
    let requestId = '';
    let opened = false;
    const done = (error: Error | null, value?: Record<string, unknown>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(noEose);
      try { socket?.close(); } catch { /* already closed */ }
      if (error) reject(error); else resolve(value!);
    };
    const timer = setTimeout(() => done(new NwcError('timeout', 'The wallet did not answer in time')), opts.timeoutMs);
    let noEose: ReturnType<typeof setTimeout> | undefined;
    const send = (msg: unknown[]) => { try { socket?.send(JSON.stringify(msg)); } catch { done(new NwcError('relay', 'The relay connection failed')); } };
    const ask = () => {
      send(['CLOSE', 'info']);
      const supported = supportedMethods(info);
      if (supported && !supported.includes(method)) return done(new NwcError('unsupported', `The wallet does not support ${method}`));
      let event: Event;
      try { event = requestEvent(conn, method, chooseEncryption(info), opts.now()); } catch (e) { return done(e as Error); }
      requestId = event.id;
      // Subscribe to the answer before sending the request, so it cannot be missed.
      send(['REQ', 'answer', { kinds: [23195], authors: [conn.walletPubkey], '#e': [requestId] }]);
      send(['EVENT', event]);
    };
    try { socket = opts.socket(url); } catch { done(new NwcError('relay', 'The relay connection failed')); return; }
    socket.onopen = () => { opened = true; send(['REQ', 'info', { kinds: [13194], authors: [conn.walletPubkey], limit: 1 }]); };
    socket.onerror = () => done(new NwcError('relay', 'The relay connection failed'));
    socket.onclose = () => done(new NwcError('relay', 'The relay closed the connection'));
    socket.onmessage = (ev) => {
      if (typeof ev.data !== 'string' || ev.data.length > MAX_CONTENT * 2) return;
      let msg: unknown;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (!Array.isArray(msg)) return;
      const [type, sub, payload] = msg as [unknown, unknown, unknown];
      if (type === 'EVENT' && sub === 'info' && !requestId) {
        const e = payload as Event;
        if (e && e.kind === 13194 && e.pubkey === conn.walletPubkey && verifyEvent(e)) info = e;
      } else if (type === 'EOSE' && sub === 'info' && !requestId) {
        ask();
      } else if (type === 'OK' && sub === requestId && requestId && msg[2] === false) {
        done(new NwcError('relay', 'The relay would not pass the request on'));
      } else if (type === 'CLOSED' && (sub === 'answer' || sub === 'info')) {
        done(new NwcError('relay', 'The relay refused the request'));
      } else if (type === 'EVENT' && sub === 'answer' && requestId) {
        const e = payload as Event;
        if (!e || e.kind !== 23195 || e.pubkey !== conn.walletPubkey || !e.tags?.some((t) => t[0] === 'e' && t[1] === requestId) || !verifyEvent(e)) return;
        let answer: { result_type?: unknown; error?: { code?: unknown; message?: unknown } | null; result?: unknown };
        try { answer = JSON.parse(decrypt(conn, e.content)); } catch (err) { return done(err instanceof NwcError ? err : new NwcError('wallet', 'The wallet sent an answer that could not be read')); }
        if (answer.error) {
          const code = typeof answer.error.code === 'string' ? answer.error.code.slice(0, 32) : undefined;
          return done(new NwcError('wallet', typeof answer.error.message === 'string' ? answer.error.message.slice(0, 200) : 'The wallet sent an error', code));
        }
        if (answer.result_type !== method || !answer.result || typeof answer.result !== 'object') return done(new NwcError('wallet', 'The wallet sent an unexpected answer'));
        done(null, answer.result as Record<string, unknown>);
      }
    };
    // Relays that send no EOSE for the info query: ask anyway after a moment.
    noEose = setTimeout(() => { if (!settled && !requestId && opened) ask(); }, Math.min(3000, opts.timeoutMs / 3));
  });
}

/** Send one read-only request, trying each relay once, in order. */
export async function nwcRequest(conn: NwcConnection, method: ReadMethod, options: NwcOptions = {}): Promise<Record<string, unknown>> {
  if (!isReadOnlyMethod(method)) throw new NwcError('refused', 'This launcher is read-only');
  const opts: Required<NwcOptions> = {
    socket: options.socket ?? ((url) => new WebSocket(url) as unknown as SocketLike),
    timeoutMs: options.timeoutMs ?? 12_000,
    now: options.now ?? (() => Math.floor(Date.now() / 1000)),
  };
  let last: Error = new NwcError('relay', 'No relay to try');
  for (const url of conn.relays) {
    try { return await viaRelay(url, conn, method, opts); } catch (e) {
      last = e as Error;
      // The wallet itself answered: another relay would get the same answer.
      if (e instanceof NwcError && (e.kind === 'wallet' || e.kind === 'unsupported' || e.kind === 'refused')) throw e;
    }
  }
  throw last;
}

/** The wallet's balance, in millisatoshis. */
export async function getBalanceMsats(conn: NwcConnection, options?: NwcOptions): Promise<number> {
  const result = await nwcRequest(conn, 'get_balance', options);
  const balance = result.balance;
  if (typeof balance !== 'number' || !Number.isFinite(balance) || balance < 0) throw new NwcError('wallet', 'The wallet sent an unexpected balance');
  return balance;
}

/** Plain words for the view; never includes anything from the connection string. */
export function describeNwcError(e: unknown): string {
  if (!(e instanceof NwcError)) return 'Something went wrong reading this wallet';
  switch (e.kind) {
    case 'relay': return 'Can’t reach this wallet’s relay';
    case 'timeout': return 'This wallet didn’t answer in time';
    case 'unsupported': return 'This wallet doesn’t share its balance';
    case 'refused': return 'Lightning Piggy only reads balances';
    case 'wallet':
      if (e.code === 'UNAUTHORIZED' || e.code === 'NOT_FOUND') return 'This wallet no longer accepts this connection';
      if (e.code === 'RESTRICTED') return 'This connection isn’t allowed to read the balance';
      if (e.code === 'RATE_LIMITED') return 'The wallet is busy: trying again soon';
      return 'The wallet sent an error';
  }
}

/** For tests: the client public key a connection signs with. */
export function clientPubkey(conn: NwcConnection): string {
  return getPublicKey(hexBytes(conn.secret));
}
