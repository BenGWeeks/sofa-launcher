/**
 * Lightning Piggy's wallets on disk: a name, a theme and the connection string, which is
 * encrypted with the OS keyring (Electron safeStorage) before it is written. The file is the
 * launcher's own (0600, in its data directory), never config.toml.
 *
 * A connection string can spend from the wallet: it is never written in plain text, logged,
 * or returned from here other than to the NWC client (`connection`).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { cleanName, isPiggyTheme, MAX_PIGGY_WALLETS, type PiggyThemeId } from '@shared/piggy';
import { parseNwcUri, type NwcConnection } from './nwc-uri';

/** The OS keyring (safeStorage in the app; a fake in tests). */
export interface SecretBox {
  /** Encryption that is worth the name is available (not safeStorage's plain-text fallback). */
  available(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(cipher: Buffer): string;
}

export interface StoredWallet {
  id: string;
  name: string;
  theme: PiggyThemeId;
}

const FileSchema = z.object({
  version: z.literal(1),
  wallets: z.array(z.object({
    id: z.string().regex(/^[a-f0-9]{16}$/),
    name: z.string().min(1).max(64),
    theme: z.string(),
    /** Base64 of the safeStorage ciphertext of the connection string. */
    secret: z.string().min(1).max(8192),
  })).max(MAX_PIGGY_WALLETS),
});
type FileData = z.infer<typeof FileSchema>;

export class PiggyStoreError extends Error {}

export class PiggyStore {
  private data: FileData = { version: 1, wallets: [] };
  /** Why the file could not be read, if it couldn't (the wallets are then not overwritten). */
  readonly loadError: string | null = null;

  constructor(private readonly path: string, private readonly box: SecretBox) {
    if (!existsSync(path)) return;
    try {
      this.data = FileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
    } catch {
      this.loadError = 'The saved wallets could not be read';
    }
  }

  list(): StoredWallet[] {
    return this.data.wallets.map((w) => ({ id: w.id, name: cleanName(w.name) ?? 'Piggy', theme: isPiggyTheme(w.theme) ? w.theme : 'lightning-piggy' }));
  }

  /** Validate, encrypt and save a connection string. Answers with the new wallet's id. */
  add(uri: unknown, name: string, theme: PiggyThemeId): string {
    if (this.loadError) throw new PiggyStoreError(this.loadError);
    if (!this.box.available()) throw new PiggyStoreError('This PC has no secure keyring to keep a wallet in');
    if (this.data.wallets.length >= MAX_PIGGY_WALLETS) throw new PiggyStoreError(`Up to ${MAX_PIGGY_WALLETS} wallets`);
    const conn = parseNwcUri(uri);
    const canonical = canonicalUri(conn);
    if (this.data.wallets.some((w) => sameWallet(this.open(w.secret), conn))) throw new PiggyStoreError('That wallet is already added');
    const id = randomBytes(8).toString('hex');
    this.data.wallets.push({ id, name, theme, secret: this.box.encrypt(canonical).toString('base64') });
    this.save();
    return id;
  }

  update(id: string, patch: { name?: string; theme?: PiggyThemeId }): void {
    const w = this.data.wallets.find((x) => x.id === id);
    if (!w) throw new PiggyStoreError('That wallet is not here any more');
    if (patch.name !== undefined) w.name = patch.name;
    if (patch.theme !== undefined) w.theme = patch.theme;
    this.save();
  }

  /** Forget a wallet: its encrypted connection string is removed from the file. */
  remove(id: string): void {
    const before = this.data.wallets.length;
    this.data.wallets = this.data.wallets.filter((w) => w.id !== id);
    if (this.data.wallets.length === before) throw new PiggyStoreError('That wallet is not here any more');
    this.save();
  }

  /** The decrypted connection, for the NWC client only. */
  connection(id: string): NwcConnection {
    const w = this.data.wallets.find((x) => x.id === id);
    if (!w) throw new PiggyStoreError('That wallet is not here any more');
    const conn = this.open(w.secret);
    if (!conn) throw new PiggyStoreError('This wallet’s connection could not be unlocked');
    return conn;
  }

  private open(secret: string): NwcConnection | null {
    try { return parseNwcUri(this.box.decrypt(Buffer.from(secret, 'base64'))); } catch { return null; }
  }

  /** Atomic, owner-only: a temporary file (0600) renamed over the old one. No wallets, no file. */
  private save(): void {
    if (!this.data.wallets.length) { rmSync(this.path, { force: true }); return; }
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.data, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.path);
  }
}

/** Only what the client needs, so nothing else from the scanned string (a lud16, say) is kept. */
function canonicalUri(c: NwcConnection): string {
  return `nostr+walletconnect://${c.walletPubkey}?${c.relays.map((r) => `relay=${encodeURIComponent(r)}`).join('&')}&secret=${c.secret}`;
}

function sameWallet(a: NwcConnection | null, b: NwcConnection): boolean {
  return !!a && a.walletPubkey === b.walletPubkey && a.secret === b.secret;
}
