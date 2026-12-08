/**
 * Lightning Piggy: the launcher's own read-only view of Nostr Wallet Connect (NIP-47) wallets.
 * Shared by the main process (which holds the connection strings and talks to the relays) and
 * the renderer (which only ever sees what is in `PiggyWallet`). No I/O here.
 */

/**
 * The Lightning Piggy mobile app's brand background: hot pink fading through magenta-violet
 * to purple, left to right (lightning-piggy-mobile src/components/BrandGradientBackground.tsx
 * lines 34-38, colours from src/styles/palettes.ts: brandPink, brandGradientMid at 0.55,
 * brandPurple). Used for the Piggy screens in the app's own colours.
 */
export const PIGGY_BRAND_GRADIENT = 'linear-gradient(90deg, #EC008C 0%, #C42BD6 55%, #9B40FF 100%)';

/** Card themes, from the Lightning Piggy mobile app (src/themes/cardThemes.ts). */
export const PIGGY_THEMES = [
  { id: 'lightning-piggy', name: 'Piggy', from: '#9B40FF', to: '#7A30F3', accent: '#FFD700', art: 'graffiti-pig' },
  { id: 'wise-owl', name: 'Owl', from: '#2B1D5E', to: '#120C2E', accent: '#FFD700', art: 'wise-owl' },
  { id: 'lightning-bee', name: 'Bee', from: '#FFCA28', to: '#F9A825', accent: '#FFFFFF', art: 'lightning-bee' },
  { id: 'lightning-cat', name: 'Cat', from: '#E65100', to: '#BF360C', accent: '#FFAB40', art: 'lightning-cat' },
  { id: 'lightning-whale', name: 'Whale', from: '#0277BD', to: '#01579B', accent: '#4FC3F7', art: 'lightning-whale' },
  { id: 'lightning-goat', name: 'Goat', from: '#1565C0', to: '#0D47A1', accent: '#64B5F6', art: 'lightning-goat' },
  { id: 'nostrich', name: 'Nostrich', from: '#9B30FF', to: '#6B1FA2', accent: '#E040FB', art: 'nostrich' },
  { id: 'ai-robot', name: 'Robot', from: '#00C853', to: '#00695C', accent: '#69F0AE', art: 'ai-robot' },
] as const;

export type PiggyThemeId = (typeof PIGGY_THEMES)[number]['id'];
export type PiggyTheme = (typeof PIGGY_THEMES)[number];
export const DEFAULT_PIGGY_THEME: PiggyThemeId = 'lightning-piggy';

export function isPiggyTheme(value: unknown): value is PiggyThemeId {
  return typeof value === 'string' && PIGGY_THEMES.some((t) => t.id === value);
}

export function piggyTheme(id: string): PiggyTheme {
  return PIGGY_THEMES.find((t) => t.id === id) ?? PIGGY_THEMES[0];
}

/** At most this many wallets: the 1-9 keys reach every one. */
export const MAX_PIGGY_WALLETS = 9;
export const MAX_PIGGY_NAME = 24;

/**
 * Everything the renderer ever learns about a wallet. Deliberately no connection string, no
 * keys and no relay: those stay in the main process.
 */
export interface PiggyWallet {
  id: string;
  name: string;
  theme: PiggyThemeId;
  /** loading: never read yet (or reading now, with no earlier balance); ok: the balance is current. */
  status: 'loading' | 'ok' | 'error';
  /** The last balance read, in whole sats; null before the first. Kept (shown dimmed) after an error. */
  balanceSats: number | null;
  /** When the balance was last read (epoch ms); null before the first. */
  updatedAt: number | null;
  /** What went wrong, in plain words ("Can't reach this wallet's relay"). */
  error?: string;
  /** A read is in progress. */
  refreshing?: boolean;
}

export interface PiggyState {
  wallets: PiggyWallet[];
  /** Adding is possible here (a secure keyring is available, not demo mode); otherwise why not. */
  canAdd: boolean;
  addBlocked?: string;
}

export type PiggyAddResult = { ok: true; id: string } | { ok: false; message: string };
export type PiggyResult = { ok: true } | { ok: false; message: string };
/** The add-from-phone page: its address (for the QR code), or why there is none. */
export type PiggyPairingResult = { ok: true; url: string } | { ok: false; message: string };
/** The add-from-phone page ended: a wallet was added (its id), or it closed (why, in plain words). */
export type PiggyPairingEvent = { added: string } | { closed: string };

/** The preload's `window.sofaPiggy`. */
export interface PiggyApi {
  state(): Promise<PiggyState>;
  onState(cb: (state: PiggyState) => void): () => void;
  onShow(cb: () => void): () => void;
  /** The view is on screen (refresh now and every minute) or not (stop). */
  view(open: boolean): Promise<void>;
  /** The scan screen is open: only then may the main window use a camera. */
  scanning(open: boolean): Promise<void>;
  /**
   * A camera change while scanning: `kinect` sets the Kinect bridge's exposure (true if it
   * took it); anything else is a change the page made to a webcam, logged by main.
   */
  camera(change: { setting: string; value: number | string; reason: string }): Promise<boolean>;
  /** Sofa is quitting: put the camera's settings back and stop scanning. */
  onRelease(cb: () => void): () => void;
  /** A scanned connection string, sent once; main validates and stores it, and answers with the id only. */
  add(uri: string): Promise<PiggyAddResult>;
  /** Main reads the clipboard itself: the connection string never reaches the page. */
  addFromClipboard(): Promise<PiggyAddResult>;
  /**
   * Open the add-from-phone page (a new one-time address each time; any earlier one closes) or
   * close it. The phone sends the connection string straight to main: it never reaches the page.
   */
  pairing(open: true): Promise<PiggyPairingResult>;
  pairing(open: false): Promise<void>;
  onPairing(cb: (event: PiggyPairingEvent) => void): () => void;
  update(id: string, patch: { name?: string; theme?: PiggyThemeId }): Promise<PiggyResult>;
  remove(id: string): Promise<PiggyResult>;
  refresh(): Promise<void>;
}

/** Balances arrive in millisatoshis; the view shows whole sats (rounded down: never more than is there). */
export function msatsToSats(msats: number): number {
  if (!Number.isFinite(msats) || msats < 0) throw new RangeError('Invalid balance');
  return Math.floor(msats / 1000);
}

/** "21,000": grouped with commas, whatever the system locale. */
export function formatSats(sats: number): string {
  const whole = Math.max(0, Math.floor(Number.isFinite(sats) ? sats : 0));
  return whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** The milestones the piggy fills towards: 1,000 sats, then every power of ten up to 1 BTC. */
const MILESTONES = [1_000, 10_000, 100_000, 1_000_000, 10_000_000, 100_000_000];

/** The next round number to save up to ("100,000 sats"); null past 1 BTC. */
export function nextMilestone(sats: number): number | null {
  return MILESTONES.find((m) => m > sats) ?? null;
}

/**
 * How full the piggy looks, 0-1. Steps of ten feel alike to a child (1,000 → 10,000 is as big a
 * jump as 10,000 → 100,000), so the level is logarithmic: 1,000,000 sats is a full piggy, and
 * any balance at all shows a little gold.
 */
export function fillLevel(sats: number | null): number {
  if (!sats || sats <= 0) return 0;
  return Math.min(1, Math.max(0.06, Math.log10(sats) / 6));
}

/** A wallet name as typed: trimmed, inner spaces collapsed, no control characters; null if empty or too long. */
export function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const name = value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
  return name && [...name].length <= MAX_PIGGY_NAME ? name : null;
}

/** The first free "Piggy N" name, for a wallet just added. */
export function defaultName(taken: readonly string[]): string {
  for (let n = 1; ; n++) if (!taken.includes(`Piggy ${n}`)) return `Piggy ${n}`;
}
