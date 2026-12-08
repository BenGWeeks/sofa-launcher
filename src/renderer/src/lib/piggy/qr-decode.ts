/**
 * Decoding a wallet connection QR code from a square of camera pixels. Pure (no DOM), so it
 * runs in the scanner's worker (`qr-decode.worker.ts`) and in tests.
 */
import jsQR from 'jsqr';

/** Only this kind of code is passed on; anything else is ignored (a URL, a Wi-Fi code...). */
export const isNwcCode = (text: string): boolean => /^nostr\+walletconnect:\/\//i.test(text.trim());

// ---- a phone screen blown out in a dark room ----

/** A grey value this bright counts as near-white (washed out). */
export const SATURATED_ABOVE = 235;
/** Grey values from here up count as the lit phone screen rather than the (dark) room. */
export const SCREEN_FROM = 128;
/** When more than this share of the screen is near-white, a cleaned-up copy is tried too. */
export const SATURATED_SHARE = 0.4;
/** ...as long as the screen is at least this share of the square (not a stray lamp). */
const SCREEN_MIN_SHARE = 0.05;

const grey = (d: Uint8ClampedArray, i: number) => (d[i]! * 77 + d[i + 1]! * 150 + d[i + 2]! * 29) >> 8;

/** How many pixels have each grey value (0-255). */
export function greyHistogram(data: Uint8ClampedArray): Uint32Array {
  const hist = new Uint32Array(256);
  for (let i = 0; i < data.length; i += 4) { const v = grey(data, i); hist[v] = hist[v]! + 1; }
  return hist;
}

/**
 * Whether the phone screen looks blown out: enough of the square is screen-bright, and most of
 * that is near-white. Measured on the screen, not the whole square, because in a dark room the
 * room itself is dark however washed out the phone is.
 */
export function looksWashedOut(hist: Uint32Array): boolean {
  let total = 0, screen = 0, white = 0;
  for (let v = 0; v < 256; v++) { const n = hist[v]!; total += n; if (v >= SCREEN_FROM) screen += n; if (v > SATURATED_ABOVE) white += n; }
  return total > 0 && screen >= total * SCREEN_MIN_SHARE && white > screen * SATURATED_SHARE;
}

/**
 * A grey-value lookup for a washed-out screen: everything up to the screen's 30th percentile
 * (the modules, gone light grey) becomes black, its brightest 2% white, and a gamma of 2
 * darkens the greys between, so the code has strong contrast again. The room, darker still,
 * goes black. (Tuned on simulated blown-out frames: a 5% black point, or no gamma, read fewer.)
 */
export function stretchLut(hist: Uint32Array): Uint8ClampedArray {
  let screen = 0;
  for (let v = SCREEN_FROM; v < 256; v++) screen += hist[v]!;
  const at = (share: number) => { let seen = 0; for (let v = SCREEN_FROM; v < 256; v++) { seen += hist[v]!; if (seen > screen * share) return v; } return 255; };
  const lo = at(0.3), hi = Math.max(lo + 8, at(0.98));
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = 255 * Math.max(0, Math.min(1, (v - lo) / (hi - lo))) ** 2;
  return lut;
}

/** Working buffers for the cleaned-up copy, kept between looks (one set per square size). */
export interface Scratch { g: Uint8ClampedArray; rows: Uint16Array; out: Uint8ClampedArray }
const newScratch = (pixels: number): Scratch => ({ g: new Uint8ClampedArray(pixels), rows: new Uint16Array(pixels), out: new Uint8ClampedArray(pixels * 4) });

/**
 * The cleaned-up copy: grey values smoothed over 3x3 pixels (a high camera gain adds grain that
 * breaks the code's edges into specks), then stretched with `lut`.
 */
export function washedOutCopy(data: Uint8ClampedArray, width: number, height: number, lut: Uint8ClampedArray, scratch: Scratch = newScratch(width * height)): Uint8ClampedArray {
  const { g, rows, out } = scratch;
  for (let p = 0, i = 0; p < g.length; p++, i += 4) g[p] = grey(data, i);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = y * width + x;
    rows[p] = g[p - (x > 0 ? 1 : 0)]! + g[p]! + g[p + (x < width - 1 ? 1 : 0)]!;
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = y * width + x;
    const sum = rows[p - (y > 0 ? width : 0)]! + rows[p]! + rows[p + (y < height - 1 ? width : 0)]!;
    out[p * 4] = out[p * 4 + 1] = out[p * 4 + 2] = lut[Math.round(sum / 9)]!;
    out[p * 4 + 3] = 255;
  }
  return out;
}

/**
 * One plain jsQR attempt (no extra pass for washed-out pictures). Phone screens show the code
 * dark on light, so the inverted reading (which doubles the work on every miss) isn't tried.
 */
export function readNwc(data: Uint8ClampedArray, width: number, height: number): string | null {
  const code = jsQR(data, width, height, { inversionAttempts: 'dontInvert' });
  return code?.data && isNwcCode(code.data) ? code.data.trim() : null;
}

/**
 * Read a wallet connection code from RGBA pixels, or null when there isn't one. When the
 * picture is mostly near-white (a bright phone screen in a dark room, the camera's exposure
 * turned up), a smoothed, contrast-stretched copy is tried as well; otherwise that pass is skipped.
 */
export function decodeNwc(data: Uint8ClampedArray, width: number, height: number, scratch?: Scratch): string | null {
  const text = readNwc(data, width, height);
  if (text) return text;
  const hist = greyHistogram(data);
  if (!looksWashedOut(hist)) return null;
  return readNwc(washedOutCopy(data, width, height, stretchLut(hist), scratch), width, height);
}

/** `decodeNwc` with its working buffers kept and reused, one set per picture size. */
export function reusingDecoder(): (data: Uint8ClampedArray, width: number, height: number) => string | null {
  const kept = new Map<number, Scratch>();
  return (data, width, height) => {
    const pixels = width * height;
    let scratch = kept.get(pixels);
    if (!scratch) { scratch = newScratch(pixels); kept.set(pixels, scratch); }
    return decodeNwc(data, width, height, scratch);
  };
}
