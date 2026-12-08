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
import { decodeNwc, isNwcCode } from './qr-decode';

export { isNwcCode };

export interface CameraChoice { deviceId: string; label: string }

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

// ---- the remote on the scan screen ----

/** What a key does while scanning: ◀ ▶ (or − +) zoom, ▲ ▼ change camera. */
export type ScanKeyAction = { zoom: -1 | 1 } | { camera: -1 | 1 } | null;
export function scanKeyAction(key: string): ScanKeyAction {
  if (key === 'ArrowLeft' || key === '-' || key === 'Minus' || key === 'NumpadSubtract') return { zoom: -1 };
  if (key === 'ArrowRight' || key === '+' || key === '=' || key === 'NumpadAdd') return { zoom: 1 };
  if (key === 'ArrowUp') return { camera: -1 };
  if (key === 'ArrowDown') return { camera: 1 };
  return null;
}

// ---- watching the video ----

/** One square of pixels, as canvas ImageData has them. */
export interface Pixels { data: Uint8ClampedArray; width: number; height: number }

/** Reads squares somewhere other than the caller's thread; `close` stops it for good. */
export interface Decoder { decode(pixels: Pixels): Promise<string | null>; close(): void }

/** Takes one square out of the current video frame. */
export type Grab = (crop: Crop, index: number) => Pixels | null;

/** Time between looks: five a second. */
export const LOOK_EVERY_MS = 200;

/** Draws squares of the video onto canvases kept between looks (one per square size). */
export function canvasGrab(video: HTMLVideoElement): Grab {
  const canvases = CROP_SHARES.map(() => {
    const canvas = document.createElement('canvas');
    return { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true }) };
  });
  return (crop, index) => {
    const { canvas, ctx } = canvases[index]!;
    if (!ctx) return null;
    // Resizing a canvas clears and reallocates it, so only when the camera's size changes.
    if (canvas.width !== crop.out || canvas.height !== crop.out) { canvas.width = crop.out; canvas.height = crop.out; }
    ctx.imageSmoothingEnabled = false; // enlarging: keep the modules' edges sharp
    ctx.drawImage(video, crop.sx, crop.sy, crop.side, crop.side, 0, 0, crop.out, crop.out);
    return ctx.getImageData(0, 0, crop.out, crop.out);
  };
}

/** Same-thread decoding: only if the worker can't start (the screen may stutter while reading). */
export function inlineDecoder(): Decoder {
  return {
    // A throw inside jsQR becomes "nothing found", so the watcher is never left waiting.
    decode: (p) => new Promise<string | null>((resolve) => resolve(decodeNwc(p.data, p.width, p.height))).catch(() => null),
    close: () => undefined,
  };
}

/** The parts of a Worker the decoder uses (a test can stand in for it). */
export interface WorkerLike {
  postMessage(message: unknown, transfer: Transferable[]): void;
  terminate(): void;
  onmessage: ((e: MessageEvent<{ id: number; text: string | null }>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
}

/** A read the worker hasn't answered in this long means it's stuck. */
export const WORKER_READ_TIMEOUT_MS = 2000;
/** The first read after a worker starts also waits for it to load and compile: more time. */
export const WORKER_FIRST_READ_TIMEOUT_MS = 5000;
/** A stuck worker is replaced this many times per scan; after that, decoding stays in this thread. */
export const WORKER_RESTARTS = 2;

export interface WorkerDecoderOptions {
  create?: () => WorkerLike;
  fallback?: () => Decoder;
  timeoutMs?: number;
  firstReadTimeoutMs?: number;
  restarts?: number;
}

const startWorker = (): WorkerLike => new Worker(new URL('./qr-decode.worker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike;

/**
 * Decoding in a worker. Each square's buffer is handed over, not copied. A worker that takes
 * too long over a read is stopped and a fresh one started (up to `restarts` times). If a
 * worker can't start or fails, or keeps getting stuck, decoding carries on in this thread
 * rather than stopping.
 */
export function workerDecoder(options: WorkerDecoderOptions = {}): Decoder {
  const {
    create = startWorker, fallback: makeFallback = inlineDecoder,
    timeoutMs = WORKER_READ_TIMEOUT_MS, firstReadTimeoutMs = WORKER_FIRST_READ_TIMEOUT_MS, restarts = WORKER_RESTARTS,
  } = options;
  let worker: WorkerLike | null = null;
  let fresh = true; // no read sent to this worker yet
  let restarted = 0;
  let fallback: Decoder | null = null;
  let next = 0;
  const waiting = new Map<number, { resolve: (text: string | null) => void; timer: ReturnType<typeof setTimeout> }>();
  const settleAll = () => { for (const { resolve, timer } of waiting.values()) { clearTimeout(timer); resolve(null); } waiting.clear(); };
  const stopWorker = () => { worker?.terminate(); worker = null; settleAll(); };
  const giveUp = () => { stopWorker(); fallback ??= makeFallback(); };
  const start = () => {
    try {
      const w = create();
      w.onmessage = (e) => {
        const read = waiting.get(e.data.id);
        if (!read) return;
        clearTimeout(read.timer);
        waiting.delete(e.data.id);
        read.resolve(e.data.text);
      };
      w.onerror = () => giveUp();
      worker = w;
      fresh = true;
    } catch { giveUp(); }
  };
  const stuck = () => {
    stopWorker();
    if (restarted < restarts) { restarted++; start(); } else fallback ??= makeFallback();
  };
  start();
  return {
    decode(p) {
      const w = worker;
      if (!w) return (fallback ??= makeFallback()).decode(p);
      const id = ++next;
      const wait = fresh ? firstReadTimeoutMs : timeoutMs;
      fresh = false;
      return new Promise((resolve) => {
        waiting.set(id, { resolve, timer: setTimeout(stuck, wait) });
        try { w.postMessage({ id, data: p.data, width: p.width, height: p.height }, [p.data.buffer]); } catch { giveUp(); }
      });
    },
    close() { stopWorker(); },
  };
}

export interface WatchOptions {
  zoom?: () => Zoom;
  grab?: Grab;
  decoder?: Decoder;
  /**
   * Sees each square of the zoom's own size (the one matching the target on screen) before
   * it goes to the decoder, e.g. to judge exposure. Must not keep the pixels.
   */
  onLook?: (pixels: Pixels) => void;
}

/**
 * Look at the video five times a second until a wallet connection code shows up, one square
 * per look (see `cropOrder`), decoded off the main thread. Only one square is read at a time:
 * a look that comes while the last is still being read is skipped. `zoom` is read on every
 * look, so the preview's zoom can change while watching. Returns a stop function.
 */
export function watchForCode(video: HTMLVideoElement, onCode: (text: string) => void, options: WatchOptions = {}): () => void {
  const zoom = options.zoom ?? (() => DEFAULT_ZOOM);
  const grab = options.grab ?? canvasGrab(video);
  const decoder = options.decoder ?? workerDecoder();
  let stopped = false;
  let busy = false;
  let look = 0;
  const timer = setInterval(() => {
    if (stopped || busy || video.readyState < 2 || !video.videoWidth) return;
    const order = cropOrder(zoom());
    const index = order[look % order.length]!;
    const pixels = grab(centreCrops(video.videoWidth, video.videoHeight)[index]!, index);
    if (!pixels) return;
    if (index === order[0]) options.onLook?.(pixels); // before the buffer is handed over
    look++;
    busy = true;
    decoder.decode(pixels).then((text) => {
      busy = false;
      if (text && !stopped) onCode(text);
    }, () => { busy = false; });
  }, LOOK_EVERY_MS);
  return () => { stopped = true; clearInterval(timer); decoder.close(); };
}

