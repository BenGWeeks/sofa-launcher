import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, getPublicKey, verifyEvent, type Event } from 'nostr-tools/pure';
import * as nip04 from 'nostr-tools/nip04';
import * as nip44 from 'nostr-tools/nip44';
import { cleanName, defaultName, fillLevel, formatSats, msatsToSats, nextMilestone } from '../src/shared/piggy';
import { hexBytes, parseNwcUri, NwcUriError } from '../src/main/nwc-uri';
import { describeNwcError, getBalanceMsats, isReadOnlyMethod, nwcRequest, NwcError, READ_ONLY_METHODS, requestEvent, type SocketLike } from '../src/main/nwc-client';
import { PiggyStore, PiggyStoreError, type SecretBox } from '../src/main/piggy-store';
import { DEMO_PIGGY_WALLETS, PiggyService, PIGGY_REFRESH_MS } from '../src/main/piggy-service';

// Obviously fake keys, made for these tests: never a real wallet.
const CLIENT_SECRET = '11'.repeat(32);
const WALLET_SECRET = '22'.repeat(32);
const WALLET_PUBKEY = getPublicKey(hexBytes(WALLET_SECRET));
const RELAY = 'wss://relay.example.com';
const uri = (extra = '') => `nostr+walletconnect://${WALLET_PUBKEY}?relay=${encodeURIComponent(RELAY)}&secret=${CLIENT_SECRET}${extra}`;

describe('NWC connection strings', () => {
  it('parses a valid string, keeping only what the client needs', () => {
    const c = parseNwcUri(`  ${uri('&lud16=piggy%40example.com')}  `);
    expect(c).toEqual({ walletPubkey: WALLET_PUBKEY, relays: [`${RELAY}/`], secret: CLIENT_SECRET });
  });

  it('accepts upper-case hex and several relays (duplicates once)', () => {
    const c = parseNwcUri(`NOSTR+WALLETCONNECT://${WALLET_PUBKEY.toUpperCase()}?relay=wss://a.example.com&relay=wss://b.example.com&relay=wss://a.example.com&secret=${CLIENT_SECRET.toUpperCase()}`);
    expect(c.walletPubkey).toBe(WALLET_PUBKEY);
    expect(c.secret).toBe(CLIENT_SECRET);
    expect(c.relays).toEqual(['wss://a.example.com/', 'wss://b.example.com/']);
  });

  it('allows plain ws:// only to this machine', () => {
    expect(parseNwcUri(uri().replace(encodeURIComponent(RELAY), 'ws://localhost:7000')).relays).toEqual(['ws://localhost:7000/']);
    expect(() => parseNwcUri(uri().replace(encodeURIComponent(RELAY), 'ws://relay.example.com'))).toThrow(/secure/);
  });

  it.each([
    ['not a string', 42],
    ['another scheme', uri().replace('nostr+walletconnect', 'https')],
    ['the old scheme', uri().replace('nostr+walletconnect', 'nostrwalletconnect')],
    ['no query', `nostr+walletconnect://${WALLET_PUBKEY}`],
    ['a short pubkey', uri().replace(WALLET_PUBKEY, 'ab'.repeat(31))],
    ['a non-hex pubkey', uri().replace(WALLET_PUBKEY, 'zz'.repeat(32))],
    ['no secret', uri().replace(`&secret=${CLIENT_SECRET}`, '')],
    ['two secrets', uri(`&secret=${CLIENT_SECRET}`)],
    ['a short secret', uri().replace(CLIENT_SECRET, '11'.repeat(31))],
    ['a zero secret', uri().replace(CLIENT_SECRET, '00'.repeat(32))],
    ['a secret above the curve order', uri().replace(CLIENT_SECRET, 'ff'.repeat(32))],
    ['no relay', `nostr+walletconnect://${WALLET_PUBKEY}?secret=${CLIENT_SECRET}`],
    ['an http relay', uri().replace(encodeURIComponent(RELAY), 'https://relay.example.com')],
    ['a relay with credentials', uri().replace(encodeURIComponent(RELAY), encodeURIComponent('wss://user:pw@relay.example.com'))],
    ['a relay that is not a URL', uri().replace(encodeURIComponent(RELAY), 'not%20a%20url')],
    ['too many relays', `nostr+walletconnect://${WALLET_PUBKEY}?${Array.from({ length: 6 }, (_, i) => `relay=wss://r${i}.example.com`).join('&')}&secret=${CLIENT_SECRET}`],
    ['something far too long', uri(`&x=${'a'.repeat(3000)}`)],
  ])('rejects %s', (_label, input) => {
    expect(() => parseNwcUri(input)).toThrow(NwcUriError);
  });

  it('never echoes the string in its error', () => {
    try { parseNwcUri(uri().replace(WALLET_PUBKEY, 'zz'.repeat(32))); } catch (e) {
      expect((e as Error).message).not.toContain(CLIENT_SECRET);
      expect((e as Error).message).not.toContain('relay.example.com');
    }
  });
});

describe('read-only allow-list', () => {
  const conn = parseNwcUri(uri());

  it('allows exactly get_balance and get_info, and cannot be changed', () => {
    expect([...READ_ONLY_METHODS]).toEqual(['get_balance', 'get_info']);
    expect(Object.isFrozen(READ_ONLY_METHODS)).toBe(true);
    expect(() => (READ_ONLY_METHODS as unknown as string[]).push('pay_invoice')).toThrow();
  });

  it.each(['pay_invoice', 'multi_pay_invoice', 'pay_keysend', 'multi_pay_keysend', 'make_invoice', 'lookup_invoice', 'list_transactions', 'sign_message', '', 'GET_BALANCE'])('refuses to build a %s request', (method) => {
    expect(isReadOnlyMethod(method)).toBe(false);
    expect(() => requestEvent(conn, method, 'nip44_v2', 1)).toThrow(NwcError);
    expect(() => requestEvent(conn, method, 'nip04', 1)).toThrow(/read-only/);
  });

  it('refuses before opening any connection', async () => {
    const socket = vi.fn();
    await expect(nwcRequest(conn, 'pay_invoice' as never, { socket })).rejects.toThrow(/read-only/);
    expect(socket).not.toHaveBeenCalled();
  });

  it('builds a signed, encrypted get_balance request to the wallet', () => {
    const e = requestEvent(conn, 'get_balance', 'nip44_v2', 1_700_000_000);
    expect(verifyEvent(e)).toBe(true);
    expect(e.kind).toBe(23194);
    expect(e.tags).toEqual([['p', WALLET_PUBKEY], ['encryption', 'nip44_v2']]);
    expect(e.content).not.toContain('get_balance');
    const plain = nip44.decrypt(e.content, nip44.getConversationKey(hexBytes(WALLET_SECRET), getPublicKey(hexBytes(CLIENT_SECRET))));
    expect(JSON.parse(plain)).toEqual({ method: 'get_balance', params: {} });
  });

  it('has no spending or invoicing method name anywhere in the app source', () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((d) => d.isDirectory() ? files(join(dir, d.name)) : [join(dir, d.name)]);
    const source = files(join(__dirname, '../src')).filter((f) => /\.(ts|svelte)$/.test(f));
    for (const f of source) expect(readFileSync(f, 'utf8'), f).not.toMatch(/pay_invoice|pay_keysend|make_invoice|multi_pay/);
  });
});

/** A relay and wallet service in one: answers kind 23194 requests like a real NWC wallet. */
function fakeRelay(options: { encryption?: string; methods?: string; balance?: number; error?: { code: string; message: string }; silent?: boolean; noInfo?: boolean; tamper?: 'author' | 'e-tag' | 'signature' } = {}) {
  const seen: { requests: unknown[]; sent: Event[] } = { requests: [], sent: [] };
  const walletSk = hexBytes(WALLET_SECRET);
  const factory = (_url: string): SocketLike => {
    const s: SocketLike = {
      onopen: null, onmessage: null, onerror: null, onclose: null,
      close: () => undefined,
      send: (data: string) => {
        const msg = JSON.parse(data) as unknown[];
        const reply = (m: unknown[]) => queueMicrotask(() => s.onmessage?.({ data: JSON.stringify(m) }));
        if (msg[0] === 'REQ' && msg[1] === 'info') {
          if (!options.noInfo) {
            const tags = options.encryption ? [['encryption', options.encryption]] : [];
            reply(['EVENT', 'info', finalizeEvent({ kind: 13194, created_at: 1, tags, content: options.methods ?? 'get_balance get_info' }, walletSk)]);
          }
          reply(['EOSE', 'info']);
        }
        if (msg[0] === 'EVENT') {
          const req = msg[1] as Event;
          seen.sent.push(req);
          if (options.silent) return;
          const client = req.pubkey;
          const nip44Req = !req.content.includes('?iv=');
          const plain = nip44Req ? nip44.decrypt(req.content, nip44.getConversationKey(walletSk, client)) : nip04.decrypt(walletSk, client, req.content);
          const parsed = JSON.parse(plain) as { method: string };
          seen.requests.push(parsed);
          const answer = JSON.stringify(options.error ? { result_type: parsed.method, error: options.error } : { result_type: parsed.method, result: { balance: options.balance ?? 21_000_000 } });
          const content = nip44Req ? nip44.encrypt(answer, nip44.getConversationKey(walletSk, client)) : nip04.encrypt(walletSk, client, answer);
          reply(['OK', req.id, true, '']);
          const tags = [['p', client], ['e', options.tamper === 'e-tag' ? 'ff'.repeat(32) : req.id]];
          // 'author': a well-signed answer, but from some other key than the wallet's.
          const answerEvent = finalizeEvent({ kind: 23195, created_at: 2, tags, content }, options.tamper === 'author' ? hexBytes('44'.repeat(32)) : walletSk);
          if (options.tamper === 'author') answerEvent.pubkey = getPublicKey(hexBytes('44'.repeat(32)));
          if (options.tamper === 'signature') answerEvent.sig = `${answerEvent.sig.slice(0, -2)}${answerEvent.sig.endsWith('00') ? '01' : '00'}`;
          reply(['EVENT', 'answer', { ...answerEvent }]);
        }
      },
    };
    queueMicrotask(() => s.onopen?.({}));
    return s;
  };
  return { factory, seen };
}

describe('NWC client against a fake wallet', () => {
  const conn = parseNwcUri(uri());

  it('reads the balance over NIP-44 when the wallet offers it', async () => {
    const relay = fakeRelay({ encryption: 'nip44_v2 nip04', balance: 150_000_999 });
    expect(await getBalanceMsats(conn, { socket: relay.factory })).toBe(150_000_999);
    expect(relay.seen.requests).toEqual([{ method: 'get_balance', params: {} }]);
    expect(relay.seen.sent[0]!.tags).toContainEqual(['encryption', 'nip44_v2']);
  });

  it('falls back to NIP-04 when the wallet names no encryption', async () => {
    const relay = fakeRelay({ balance: 4_200_000 });
    expect(await getBalanceMsats(conn, { socket: relay.factory })).toBe(4_200_000);
    expect(relay.seen.sent[0]!.content).toContain('?iv=');
  });

  it('does not ask a wallet that does not offer get_balance', async () => {
    const relay = fakeRelay({ methods: 'get_info' });
    await expect(getBalanceMsats(conn, { socket: relay.factory })).rejects.toMatchObject({ kind: 'unsupported' });
    expect(relay.seen.sent).toEqual([]);
  });

  it.each(['author', 'e-tag', 'signature'] as const)('ignores an answer with the wrong %s', async (tamper) => {
    const relay = fakeRelay({ tamper, balance: 999_000 });
    const err = await getBalanceMsats(conn, { socket: relay.factory, timeoutMs: 300 }).catch((e: unknown) => e);
    expect(relay.seen.requests).toHaveLength(1); // the request went out and was answered...
    expect(err).toMatchObject({ kind: 'timeout' }); // ...but that answer was not taken
  });

  it('passes on a wallet error as plain words', async () => {
    const relay = fakeRelay({ error: { code: 'RESTRICTED', message: 'nope' } });
    const err = await getBalanceMsats(conn, { socket: relay.factory }).catch((e: unknown) => e);
    expect(describeNwcError(err)).toBe('This connection isn’t allowed to read the balance');
  });

  it('gives up after its timeout on a silent wallet, and says so plainly', async () => {
    const relay = fakeRelay({ silent: true });
    const err = await getBalanceMsats(conn, { socket: relay.factory, timeoutMs: 50 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NwcError);
    expect(describeNwcError(err)).toBe('This wallet didn’t answer in time');
  });

  it('says it cannot reach the relay when the connection fails', async () => {
    const failing = (): SocketLike => { const s: SocketLike = { onopen: null, onmessage: null, onerror: null, onclose: null, close: () => undefined, send: () => undefined }; queueMicrotask(() => s.onerror?.({})); return s; };
    const err = await getBalanceMsats(conn, { socket: failing }).catch((e: unknown) => e);
    expect(describeNwcError(err)).toBe('Can’t reach this wallet’s relay');
  });
});

describe('sats', () => {
  it('turns millisatoshis into whole sats, rounding down', () => {
    expect(msatsToSats(21_000_000)).toBe(21_000);
    expect(msatsToSats(21_000_999)).toBe(21_000);
    expect(msatsToSats(999)).toBe(0);
    expect(() => msatsToSats(-1)).toThrow();
    expect(() => msatsToSats(Number.NaN)).toThrow();
  });

  it('groups thousands with commas', () => {
    expect(formatSats(0)).toBe('0');
    expect(formatSats(999)).toBe('999');
    expect(formatSats(21_000)).toBe('21,000');
    expect(formatSats(150_000)).toBe('150,000');
    expect(formatSats(2_100_000_000_000_000)).toBe('2,100,000,000,000,000');
  });

  it('fills the piggy by powers of ten, and names the next goal', () => {
    expect(fillLevel(null)).toBe(0);
    expect(fillLevel(0)).toBe(0);
    expect(fillLevel(1)).toBeGreaterThan(0);
    expect(fillLevel(10_000)).toBeCloseTo(4 / 6);
    expect(fillLevel(5_000_000)).toBe(1);
    expect(nextMilestone(21_000)).toBe(100_000);
    expect(nextMilestone(100_000)).toBe(1_000_000);
    expect(nextMilestone(200_000_000)).toBeNull();
  });

  it('cleans names', () => {
    expect(cleanName('  Pocket   money ')).toBe('Pocket money');
    expect(cleanName('a\u0000b‮c')).toBe('abc');
    expect(cleanName('')).toBeNull();
    expect(cleanName('x'.repeat(25))).toBeNull();
    expect(defaultName(['Piggy 1', 'Savings'])).toBe('Piggy 2');
  });
});

/** A stand-in for safeStorage: reversible, and never the plain text. */
const box = (available = true): SecretBox => ({
  available: () => available,
  encrypt: (plain) => Buffer.from(`ENC:${Buffer.from(plain).reverse().toString('base64')}`),
  decrypt: (cipher) => { const s = cipher.toString(); if (!s.startsWith('ENC:')) throw new Error('bad'); return Buffer.from(Buffer.from(s.slice(4), 'base64')).reverse().toString(); },
});

describe('wallet storage', () => {
  let dir: string;
  let path: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sofa-piggy-')); path = join(dir, 'lightning-piggy.json'); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('never writes the connection string, secret, wallet key or relay in plain text', () => {
    const store = new PiggyStore(path, box());
    const id = store.add(uri('&lud16=piggy%40example.com'), 'Piggy 1', 'lightning-piggy');
    const file = readFileSync(path, 'utf8');
    for (const secret of [CLIENT_SECRET, WALLET_PUBKEY, 'relay.example.com', 'nostr+walletconnect', 'walletconnect', 'piggy@example.com']) expect(file).not.toContain(secret);
    expect(file).toContain('Piggy 1');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    // It reads back, decrypted, for the client only.
    expect(new PiggyStore(path, box()).connection(id)).toEqual(parseNwcUri(uri()));
  });

  it('refuses to store anything without a secure keyring', () => {
    const store = new PiggyStore(path, box(false));
    expect(() => store.add(uri(), 'Piggy 1', 'lightning-piggy')).toThrow(PiggyStoreError);
    expect(existsSync(path)).toBe(false);
  });

  it('refuses the same wallet twice, and invalid strings', () => {
    const store = new PiggyStore(path, box());
    store.add(uri(), 'Piggy 1', 'lightning-piggy');
    expect(() => store.add(uri(), 'Again', 'lightning-piggy')).toThrow(/already/);
    expect(() => store.add('nostr+walletconnect://nope', 'Bad', 'lightning-piggy')).toThrow(NwcUriError);
  });

  it('removing a wallet deletes its encrypted connection from the file', () => {
    const store = new PiggyStore(path, box());
    const keep = store.add(uri(), 'Piggy 1', 'lightning-piggy');
    const other = `nostr+walletconnect://${WALLET_PUBKEY}?relay=wss%3A%2F%2Fother.example.com&secret=${'33'.repeat(32)}`;
    const gone = store.add(other, 'Savings', 'lightning-whale');
    const cipher = (JSON.parse(readFileSync(path, 'utf8')) as { wallets: { id: string; secret: string }[] }).wallets.find((w) => w.id === gone)!.secret;
    store.remove(gone);
    const file = readFileSync(path, 'utf8');
    expect(file).not.toContain(gone);
    expect(file).not.toContain(cipher);
    expect(() => store.connection(gone)).toThrow(PiggyStoreError);
    store.remove(keep);
    expect(existsSync(path)).toBe(false); // the last one: no file at all
  });

  it('does not overwrite a file it could not read', () => {
    const store = new PiggyStore(path, box());
    store.add(uri(), 'Piggy 1', 'lightning-piggy');
    const broken = new PiggyStore(path, { ...box(), decrypt: () => { throw new Error('locked'); } });
    expect(() => broken.connection(broken.list()[0]!.id)).toThrow(/unlocked/);
    rmSync(path);
    writeFileSync(path, '{not json');
    const corrupt = new PiggyStore(path, box());
    expect(corrupt.loadError).toBeTruthy();
    expect(() => corrupt.add(uri(), 'x', 'lightning-piggy')).toThrow(PiggyStoreError);
    expect(readFileSync(path, 'utf8')).toBe('{not json');
  });
});

describe('what the renderer is told', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sofa-piggy-')); vi.spyOn(console, 'log').mockImplementation(() => undefined); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.useRealTimers(); vi.restoreAllMocks(); });

  const service = (getBalanceMsats: () => Promise<number>, onChange = vi.fn(), log = vi.fn()) => new PiggyService({
    store: new PiggyStore(join(dir, 'w.json'), box()), canAdd: () => null, getBalanceMsats, onChange, log,
  });

  it('holds ids, names, themes and balances only: never the connection', async () => {
    const onChange = vi.fn();
    const log = vi.fn();
    const s = service(async () => 21_000_999, onChange, log);
    const added = s.add(uri());
    expect(Object.keys(added).sort()).toEqual(['id', 'ok']);
    await vi.waitFor(() => expect(s.state().wallets[0]?.balanceSats).toBe(21_000));
    const everything = JSON.stringify([s.state(), added, onChange.mock.calls, log.mock.calls]);
    for (const secret of [CLIENT_SECRET, WALLET_PUBKEY, 'relay.example.com', 'walletconnect']) expect(everything).not.toContain(secret);
    expect(Object.keys(s.state().wallets[0]!).sort()).toEqual(['balanceSats', 'id', 'name', 'status', 'theme', 'updatedAt']);
  });

  it('reports a failed read in plain words, not the relay or the wallet’s own text', async () => {
    const s = service(async () => { throw new NwcError('relay', `could not connect to ${RELAY} with ${CLIENT_SECRET}`); });
    const { id } = s.add(uri()) as { id: string };
    await vi.waitFor(() => expect(s.state().wallets[0]?.status).toBe('error'));
    const w = s.state().wallets.find((x) => x.id === id)!;
    expect(w.error).toBe('Can’t reach this wallet’s relay');
    expect(JSON.stringify(s.state())).not.toContain('relay.example.com');
  });

  it('renames, changes the card, and removes (deleting the saved connection)', async () => {
    const s = service(async () => 1000);
    const { id } = s.add(uri()) as { id: string };
    expect(s.update(id, { name: '  Pocket  money ', theme: 'lightning-bee' })).toEqual({ ok: true });
    expect(s.state().wallets[0]).toMatchObject({ name: 'Pocket money', theme: 'lightning-bee' });
    expect(s.update(id, { theme: 'not-a-theme' })).toMatchObject({ ok: false });
    expect(s.update(id, { name: '' })).toMatchObject({ ok: false });
    expect(s.remove(id)).toEqual({ ok: true });
    expect(s.state().wallets).toEqual([]);
    expect(existsSync(join(dir, 'w.json'))).toBe(false);
  });

  it('never touches the keyring when the view opens with no wallets', async () => {
    const canAdd = vi.fn(() => null);
    const read = vi.fn(async () => 1);
    const s = new PiggyService({ store: new PiggyStore(join(dir, 'w.json'), { available: canAdd as unknown as () => boolean, encrypt: () => { throw new Error('keyring'); }, decrypt: () => { throw new Error('keyring'); } }), canAdd, getBalanceMsats: read, onChange: vi.fn() });
    expect(s.state()).toEqual({ wallets: [], canAdd: true });
    s.setVisible(true);
    await s.refreshAll();
    s.setVisible(false);
    expect(canAdd).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('asks about the keyring once, when adding, and reports a missing one', () => {
    const canAdd = vi.fn(() => 'This PC has no secure keyring to keep a wallet in');
    const s = new PiggyService({ store: new PiggyStore(join(dir, 'w.json'), box()), canAdd, getBalanceMsats: async () => 1, onChange: vi.fn() });
    expect(s.add(uri())).toEqual({ ok: false, message: 'This PC has no secure keyring to keep a wallet in' });
    expect(s.add(uri())).toMatchObject({ ok: false });
    expect(canAdd).toHaveBeenCalledTimes(1);
    expect(s.state()).toMatchObject({ canAdd: false, addBlocked: 'This PC has no secure keyring to keep a wallet in' });
    expect(existsSync(join(dir, 'w.json'))).toBe(false);
  });

  it('reads only while the view is showing, once a minute', async () => {
    vi.useFakeTimers();
    const read = vi.fn(async () => 5000);
    const s = service(read);
    s.add(uri());
    await vi.advanceTimersByTimeAsync(0);
    read.mockClear();
    s.setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(PIGGY_REFRESH_MS);
    expect(read).toHaveBeenCalledTimes(2);
    s.setVisible(false);
    await vi.advanceTimersByTimeAsync(PIGGY_REFRESH_MS * 5);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('demo mode: made-up wallets, nothing added or read', () => {
    const read = vi.fn(async () => 1);
    const s = new PiggyService({ store: null, canAdd: () => null, getBalanceMsats: read, onChange: vi.fn(), demo: DEMO_PIGGY_WALLETS });
    expect(s.state().wallets.map((w) => [w.name, w.balanceSats])).toEqual([['Piggy 1', 21_000], ['Savings', 150_000], ['Holiday', 4_200]]);
    expect(s.add(uri())).toMatchObject({ ok: false });
    s.setVisible(true);
    s.setVisible(false);
    expect(read).not.toHaveBeenCalled();
  });
});
