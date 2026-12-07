/**
 * Nostr Wallet Connect (NIP-47) connection strings:
 *   nostr+walletconnect://<wallet pubkey>?relay=wss://...&secret=<hex>[&lud16=...]
 * Parsed strictly, in the main process only. The parsed connection (it holds a key that can
 * spend from the wallet) never leaves the main process.
 */
import { getPublicKey } from 'nostr-tools/pure';

export interface NwcConnection {
  /** The wallet service's public key (64 lowercase hex). */
  walletPubkey: string;
  /** Relays to reach it on (wss://, or ws:// to this machine only), in the order given. */
  relays: string[];
  /** The client secret key (64 lowercase hex): signs requests and decrypts answers. */
  secret: string;
}

export class NwcUriError extends Error {}

const SCHEME = 'nostr+walletconnect://';
const HEX64 = /^[0-9a-f]{64}$/;
/** A connection string is short; anything longer is not one (and is not worth parsing). */
export const MAX_NWC_URI = 2048;
const MAX_RELAYS = 5;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Plain words for whoever scanned or pasted it; never echoes the string itself. */
const fail = (why: string): never => { throw new NwcUriError(why); };

function relayUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { return fail('A relay address in it is not valid'); }
  const loopback = LOOPBACK.has(url.hostname);
  if (url.protocol !== 'wss:' && !(url.protocol === 'ws:' && loopback)) fail('Its relay must use a secure (wss://) address');
  if (!url.hostname || url.username || url.password) fail('A relay address in it is not valid');
  url.hash = '';
  return url.href;
}

/** Parse and check a connection string. Throws NwcUriError, in plain words, if it is not usable. */
export function parseNwcUri(input: unknown): NwcConnection {
  if (typeof input !== 'string') return fail('That is not a wallet connection');
  const text = input.trim();
  if (text.length > MAX_NWC_URI) fail('That is too long to be a wallet connection');
  if (!text.toLowerCase().startsWith(SCHEME)) fail('That is not a Nostr Wallet Connect code (it should start nostr+walletconnect://)');
  const rest = text.slice(SCHEME.length);
  const q = rest.indexOf('?');
  if (q < 0) fail('That wallet connection has no relay or secret');
  const walletPubkey = rest.slice(0, q).replace(/\/$/, '').toLowerCase();
  if (!HEX64.test(walletPubkey)) fail('That wallet connection has an invalid wallet key');
  const params = new URLSearchParams(rest.slice(q + 1));
  const secrets = params.getAll('secret');
  if (secrets.length !== 1) fail('That wallet connection needs exactly one secret');
  const secret = secrets[0]!.toLowerCase();
  if (!HEX64.test(secret)) fail('That wallet connection has an invalid secret');
  // A valid secp256k1 key (not zero, below the curve order): getPublicKey refuses anything else.
  try { getPublicKey(hexBytes(secret)); } catch { fail('That wallet connection has an invalid secret'); }
  const relays = [...new Set(params.getAll('relay').map(relayUrl))];
  if (!relays.length) fail('That wallet connection has no relay');
  if (relays.length > MAX_RELAYS) fail('That wallet connection lists too many relays');
  return { walletPubkey, relays, secret };
}

export function hexBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
