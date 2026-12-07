/**
 * Lightning Piggy in the main process: the wallets, their balances, and what the renderer is
 * told about them. The renderer only ever gets `PiggyState` (ids, names, themes, balances,
 * plain-words status), built field by field in `view` so nothing secret can ride along.
 *
 * Balances are read when the view opens and every minute while it is on screen; nothing is
 * read while it is hidden. One read per wallet at a time.
 */
import { cleanName, defaultName, isPiggyTheme, msatsToSats, DEFAULT_PIGGY_THEME, type PiggyAddResult, type PiggyResult, type PiggyState, type PiggyThemeId, type PiggyWallet } from '@shared/piggy';
import { describeNwcError } from './nwc-client';
import { NwcUriError, type NwcConnection } from './nwc-uri';
import { PiggyStoreError, type StoredWallet } from './piggy-store';

export const PIGGY_REFRESH_MS = 60_000;

/** The parts of PiggyStore the service uses (a fake in tests). */
export interface WalletStore {
  list(): StoredWallet[];
  add(uri: unknown, name: string, theme: PiggyThemeId): string;
  update(id: string, patch: { name?: string; theme?: PiggyThemeId }): void;
  remove(id: string): void;
  connection(id: string): NwcConnection;
  readonly loadError: string | null;
}

export interface PiggyServiceOptions {
  /** null in demo mode: demo wallets only, nothing read or written. */
  store: WalletStore | null;
  /**
   * Whether a wallet can be kept (a secure keyring); the reason when not. Asked only when a
   * wallet is being added, and only once: on KDE, touching the keyring can open a KWallet
   * unlock dialog, which must never appear just because the view was opened.
   */
  canAdd: () => string | null;
  getBalanceMsats: (conn: NwcConnection) => Promise<number>;
  onChange: (state: PiggyState) => void;
  log?: (line: string) => void;
  now?: () => number;
  /** Demo mode's wallets. */
  demo?: { id: string; name: string; theme: PiggyThemeId; sats: number }[];
}

interface Live { balanceSats: number | null; updatedAt: number | null; error?: string; refreshing: boolean }

export class PiggyService {
  private live = new Map<string, Live>();
  private timer: NodeJS.Timeout | null = null;
  private visible = false;
  private demoWallets: StoredWallet[];
  private readonly now: () => number;
  /** canAdd's answer, once asked (undefined until then). */
  private keyringBlocked: string | null | undefined;

  constructor(private readonly opts: PiggyServiceOptions) {
    this.now = opts.now ?? Date.now;
    this.demoWallets = (opts.demo ?? []).map(({ id, name, theme }) => ({ id, name, theme }));
    for (const d of opts.demo ?? []) this.live.set(d.id, { balanceSats: d.sats, updatedAt: this.now(), refreshing: false });
  }

  private wallets(): StoredWallet[] {
    return this.opts.store ? this.opts.store.list() : this.demoWallets;
  }

  /** What the renderer may know: built field by field. */
  state(): PiggyState {
    const wallets = this.wallets().map((w): PiggyWallet => {
      const l = this.live.get(w.id);
      const balanceSats = l?.balanceSats ?? null;
      return {
        id: w.id, name: w.name, theme: w.theme,
        status: l?.error ? 'error' : balanceSats === null ? 'loading' : 'ok',
        balanceSats, updatedAt: l?.updatedAt ?? null,
        ...(l?.error ? { error: l.error } : {}),
        ...(l?.refreshing ? { refreshing: true } : {}),
      };
    });
    // Demo mode shows the add screens (for screenshots); adding itself is refused in `add`.
    // The keyring is not asked here: only what an earlier add found out is reported.
    const blocked = this.opts.store ? this.opts.store.loadError ?? this.keyringBlocked ?? null : null;
    return { wallets, canAdd: !blocked, ...(blocked ? { addBlocked: blocked } : {}) };
  }

  private changed(): void { this.opts.onChange(this.state()); }

  /** The view opened (read now, then every minute) or closed (stop). */
  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (!visible) return;
    void this.refreshAll();
    this.timer = setInterval(() => void this.refreshAll(), PIGGY_REFRESH_MS);
    this.timer.unref?.();
  }

  async refreshAll(): Promise<void> {
    await Promise.all(this.wallets().map((w) => this.refresh(w.id)));
  }

  async refresh(id: string): Promise<void> {
    const store = this.opts.store;
    if (!store) return; // demo balances stay as they are
    const l = this.live.get(id) ?? { balanceSats: null, updatedAt: null, refreshing: false };
    if (l.refreshing) return;
    l.refreshing = true;
    this.live.set(id, l);
    this.changed();
    try {
      const sats = msatsToSats(await this.opts.getBalanceMsats(store.connection(id)));
      Object.assign(l, { balanceSats: sats, updatedAt: this.now(), error: undefined });
    } catch (e) {
      l.error = e instanceof PiggyStoreError ? e.message : describeNwcError(e);
      // The kind of failure only: never the connection, the relay or the wallet's own words.
      this.opts.log?.(`Lightning Piggy: wallet ${id} not read (${l.error})`);
    } finally {
      l.refreshing = false;
    }
    if (this.wallets().some((w) => w.id === id)) this.changed(); else this.live.delete(id);
  }

  /** A scanned or pasted connection string: validated and stored; the answer carries the id only. */
  add(uri: unknown): PiggyAddResult {
    const store = this.opts.store;
    if (!store) return { ok: false, message: 'Adding wallets is off in demo mode' };
    if (store.loadError) return { ok: false, message: store.loadError };
    if (this.keyringBlocked === undefined) this.keyringBlocked = this.opts.canAdd();
    if (this.keyringBlocked) { this.changed(); return { ok: false, message: this.keyringBlocked }; }
    try {
      const id = store.add(uri, defaultName(store.list().map((w) => w.name)), DEFAULT_PIGGY_THEME);
      this.opts.log?.(`Lightning Piggy: wallet ${id} added`);
      this.changed();
      void this.refresh(id);
      return { ok: true, id };
    } catch (e) {
      if (e instanceof NwcUriError || e instanceof PiggyStoreError) return { ok: false, message: e.message };
      return { ok: false, message: 'The wallet could not be saved' };
    }
  }

  update(id: unknown, patch: unknown): PiggyResult {
    if (typeof id !== 'string' || !patch || typeof patch !== 'object') return { ok: false, message: 'Invalid change' };
    const p = patch as { name?: unknown; theme?: unknown };
    const out: { name?: string; theme?: PiggyThemeId } = {};
    if (p.name !== undefined) { const name = cleanName(p.name); if (!name) return { ok: false, message: 'Give the wallet a name' }; out.name = name; }
    if (p.theme !== undefined) { if (!isPiggyTheme(p.theme)) return { ok: false, message: 'Unknown theme' }; out.theme = p.theme; }
    try {
      if (this.opts.store) this.opts.store.update(id, out);
      else {
        const w = this.demoWallets.find((x) => x.id === id);
        if (!w) return { ok: false, message: 'That wallet is not here any more' };
        Object.assign(w, out); // demo mode: in memory only
      }
    } catch (e) {
      return { ok: false, message: e instanceof PiggyStoreError ? e.message : 'The change could not be saved' };
    }
    this.changed();
    return { ok: true };
  }

  remove(id: unknown): PiggyResult {
    if (typeof id !== 'string') return { ok: false, message: 'Invalid wallet' };
    try {
      if (this.opts.store) this.opts.store.remove(id);
      else {
        const before = this.demoWallets.length;
        this.demoWallets = this.demoWallets.filter((w) => w.id !== id);
        if (this.demoWallets.length === before) return { ok: false, message: 'That wallet is not here any more' };
      }
    } catch (e) {
      return { ok: false, message: e instanceof PiggyStoreError ? e.message : 'The wallet could not be removed' };
    }
    this.live.delete(id);
    this.opts.log?.(`Lightning Piggy: wallet ${id} removed`);
    this.changed();
    return { ok: true };
  }

  dispose(): void { this.setVisible(false); }
}

/** Demo mode (screenshots): made-up wallets and balances, never a real connection. */
export const DEMO_PIGGY_WALLETS: { id: string; name: string; theme: PiggyThemeId; sats: number }[] = [
  { id: 'demo000000000001', name: 'Piggy 1', theme: 'lightning-piggy', sats: 21_000 },
  { id: 'demo000000000002', name: 'Savings', theme: 'lightning-whale', sats: 150_000 },
  { id: 'demo000000000003', name: 'Holiday', theme: 'lightning-bee', sats: 4_200 },
];
