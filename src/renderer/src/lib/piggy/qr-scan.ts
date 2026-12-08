/**
 * Reading a Nostr Wallet Connect QR code from a camera on the TV PC, for Lightning Piggy's
 * scan screen. The camera is opened only while that screen is open, and every track is
 * stopped when it closes. A decoded code is handed on once and not kept here.
 *
 * The codes are dense (a long connection makes a QR code of version 10 to 20) and a TV
 * camera is often fixed-focus, so the phone can't come close: the code is small in a big
 * frame. So frames are never scaled down. Each look takes one square from the middle of the
 * frame at the camera's own resolution, a different size each time (whole height, two
 * thirds, four ninths), and the smallest is enlarged before decoding.
 */
import jsQR from 'jsqr';

export interface CameraChoice { deviceId: string; label: string }

/** Only this kind of code is passed on; anything else is ignored (a URL, a Wi-Fi code...). */
export const isNwcCode = (text: string): boolean => /^nostr\+walletconnect:\/\//i.test(text.trim());

/** The cameras on this PC, named as the system names them (numbered when it doesn't). */
export async function listCameras(): Promise<CameraChoice[]> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((d) => d.kind === 'videoinput').map((d, i) => ({ deviceId: d.deviceId, label: d.label.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '') || `Camera ${i + 1}` }));
}

export function stopStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((t) => t.stop());
}

/** Asks for full HD: every pixel counts for a small code. A camera that can't do it gives less. */
export async function openCamera(deviceId?: string): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), width: { ideal: 1920 }, height: { ideal: 1080 } },
  });
}

/** Plain words for a camera that would not open. */
export function cameraProblem(e: unknown): string {
  const name = (e as { name?: string })?.name;
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera found. Plug one in, or paste the connection instead.';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'The camera isn’t allowed here.';
  if (name === 'NotReadableError') return 'The camera is busy in another app.';
  return 'The camera couldn’t start.';
}

// ---- where to look in a frame ----

/** The preview's zoom steps (1×, 2×, 3×), chosen with the remote. */
export const ZOOM_LEVELS = [1, 2, 3] as const;
export type Zoom = (typeof ZOOM_LEVELS)[number];
export const DEFAULT_ZOOM: Zoom = 2;

/** One zoom step in or out, stopping at the ends. */
export function stepZoom(zoom: Zoom, delta: number): Zoom {
  const at = ZOOM_LEVELS.indexOf(zoom);
  return ZOOM_LEVELS[Math.max(0, Math.min(ZOOM_LEVELS.length - 1, at + delta))]!;
}

/** Square sizes to look in, as a share of the frame's height: 1080, 720 and 480 px of full HD. */
export const CROP_SHARES = [1, 2 / 3, 4 / 9] as const;
/** How much the smallest square is enlarged (pixel for pixel, no smoothing) before decoding. */
export const SMALL_CROP_UPSCALE = 2;

/** A square of the frame to decode: from (sx, sy), `side` px across, drawn at `out` px. */
export interface Crop { sx: number; sy: number; side: number; out: number }

/** The squares to look in for a frame of this size, biggest first, each centred in the frame. */
export function centreCrops(width: number, height: number): Crop[] {
  const full = Math.max(1, Math.min(width, height));
  return CROP_SHARES.map((share, i) => {
    const side = Math.max(1, Math.round(full * share));
    const out = i === CROP_SHARES.length - 1 ? side * SMALL_CROP_UPSCALE : side;
    return { sx: Math.floor((width - side) / 2), sy: Math.floor((height - side) / 2), side, out };
  });
}

/**
 * Which square to try on each look, round and round. The one that matches the preview's zoom
 * (1× the biggest, 3× the smallest) comes every other look; the rest take turns in between.
 */
export function cropOrder(zoom: Zoom, count: number = CROP_SHARES.length): number[] {
  const first = Math.max(0, Math.min(count - 1, ZOOM_LEVELS.indexOf(zoom)));
  const others = Array.from({ length: count }, (_, i) => i).filter((i) => i !== first);
  return others.length ? others.flatMap((i) => [first, i]) : [first];
}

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

/**
 * The cleaned-up copy: grey values smoothed over 3x3 pixels (a high camera gain adds grain that
 * breaks the code's edges into specks), then stretched with `lut`.
 */
export function washedOutCopy(data: Uint8ClampedArray, width: number, height: number, lut: Uint8ClampedArray): Uint8ClampedArray {
  const g = new Uint8ClampedArray(width * height), rows = new Uint16Array(width * height);
  for (let p = 0, i = 0; p < g.length; p++, i += 4) g[p] = grey(data, i);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = y * width + x;
    rows[p] = g[p - (x > 0 ? 1 : 0)]! + g[p]! + g[p + (x < width - 1 ? 1 : 0)]!;
  }
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = y * width + x;
    const sum = rows[p - (y > 0 ? width : 0)]! + rows[p]! + rows[p + (y < height - 1 ? width : 0)]!;
    out[p * 4] = out[p * 4 + 1] = out[p * 4 + 2] = lut[Math.round(sum / 9)]!;
    out[p * 4 + 3] = 255;
  }
  return out;
}

/** One plain jsQR attempt (no extra pass for washed-out pictures). */
export function readNwc(data: Uint8ClampedArray, width: number, height: number): string | null {
  const code = jsQR(data, width, height, { inversionAttempts: 'attemptBoth' });
  return code?.data && isNwcCode(code.data) ? code.data.trim() : null;
}

/**
 * Read a wallet connection code from RGBA pixels, or null when there isn't one. When the
 * picture is mostly near-white (a bright phone screen in a dark room, the camera's exposure
 * turned up), a smoothed, contrast-stretched copy is tried as well; otherwise that pass is skipped.
 */
export function decodeNwc(data: Uint8ClampedArray, width: number, height: number): string | null {
  const text = readNwc(data, width, height);
  if (text) return text;
  const hist = greyHistogram(data);
  if (!looksWashedOut(hist)) return null;
  return readNwc(washedOutCopy(data, width, height, stretchLut(hist)), width, height);
}

/** Time between looks: five a second, but never busy more than a third of the time on a slow PC. */
export const LOOK_EVERY_MS = 200;
export function nextLookIn(tookMs: number): number {
  return Math.max(LOOK_EVERY_MS - tookMs, 2 * tookMs);
}

/**
 * Look at the video about five times a second until a wallet connection code shows up, one
 * square per look (see `cropOrder`). `zoom` is read on every look, so the preview's zoom can
 * change while watching. Returns a stop function.
 */
export function watchForCode(video: HTMLVideoElement, onCode: (text: string) => void, zoom: () => Zoom = () => DEFAULT_ZOOM): () => void {
  // One canvas per square size, kept between looks: resizing a canvas clears and reallocates it.
  const canvases = CROP_SHARES.map(() => {
    const canvas = document.createElement('canvas');
    return { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true }) };
  });
  let stopped = false;
  let look = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lookOnce = (): string | null => {
    if (video.readyState < 2 || !video.videoWidth) return null;
    const order = cropOrder(zoom());
    const index = order[look++ % order.length]!;
    const crop = centreCrops(video.videoWidth, video.videoHeight)[index]!;
    const { canvas, ctx } = canvases[index]!;
    if (!ctx) return null;
    if (canvas.width !== crop.out || canvas.height !== crop.out) { canvas.width = crop.out; canvas.height = crop.out; }
    ctx.imageSmoothingEnabled = false; // enlarging: keep the modules' edges sharp
    ctx.drawImage(video, crop.sx, crop.sy, crop.side, crop.side, 0, 0, crop.out, crop.out);
    const frame = ctx.getImageData(0, 0, crop.out, crop.out);
    return decodeNwc(frame.data, frame.width, frame.height);
  };
  const tick = () => {
    if (stopped) return;
    const started = performance.now();
    const text = lookOnce();
    if (stopped) return;
    if (text) onCode(text);
    if (!stopped) timer = setTimeout(tick, nextLookIn(performance.now() - started));
  };
  timer = setTimeout(tick, LOOK_EVERY_MS);
  return () => { stopped = true; clearTimeout(timer); };
}
