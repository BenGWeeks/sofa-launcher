/**
 * Test helpers for the Piggy QR scanner: draws a QR code into a fake camera frame (RGBA, like
 * canvas ImageData), and the pixel operations the browser would do with a canvas.
 */
import qrcode from 'qrcode-generator';

export interface Frame { data: Uint8ClampedArray; width: number; height: number }

/** A made-up wallet connection: no real keys, relays or addresses. */
export const FAKE_NWC = 'nostr+walletconnect://' + 'f00dfeed'.repeat(8)
  + '?relay=wss%3A%2F%2Frelay.example.com%2Fv1&relay=wss%3A%2F%2Fnwc.example.org'
  + '&secret=' + 'c0ffee00'.repeat(8) + '&lud16=piggy%40example.com';

/** The code's modules, true = dark, with no quiet zone. */
export function qrModules(text: string, level: 'L' | 'M' | 'Q' | 'H' = 'M'): { modules: boolean[][]; version: number } {
  const qr = qrcode(0, level);
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  return { modules: Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c))), version: (n - 17) / 4 };
}

/**
 * A camera frame: a mid-grey room with the code (plus a white 4-module margin, the phone's
 * screen) `size` px across in the middle, each pixel area-sampled so edges are soft like a lens
 * would make them, then a Gaussian blur of `blur` px (the out-of-focus part).
 *
 * `light` mimics exposure: above 255 the phone screen blows out (a dark room, the camera's
 * gain turned up), and with `dark` raised the modules wash out to light grey. `noise` adds
 * sensor noise on and around the phone (standard deviation in grey levels, from a fixed seed
 * so tests repeat).
 */
export interface Exposure { room?: number; dark?: number; light?: number; noise?: number }
export function cameraFrame(modules: boolean[][], size: number, blur: number, exposure: Exposure = {}, width = 1920, height = 1080): Frame {
  const { room = 110, dark: darkLevel = 25, light = 235, noise = 0 } = exposure;
  const n = modules.length + 8;
  const gray = new Float32Array(width * height).fill(room);
  const x0 = (width - size) / 2, y0 = (height - size) / 2, cell = size / n;
  const dark = (mx: number, my: number) => mx >= 4 && my >= 4 && mx < n - 4 && my < n - 4 && modules[my - 4]![mx - 4]!;
  const S = 4; // sub-samples per pixel side
  for (let y = Math.floor(y0); y < Math.ceil(y0 + size); y++) {
    for (let x = Math.floor(x0); x < Math.ceil(x0 + size); x++) {
      let sum = 0;
      for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
        const px = x + (sx + 0.5) / S - x0, py = y + (sy + 0.5) / S - y0;
        if (px < 0 || py < 0 || px >= size || py >= size) sum += room;
        else sum += dark(Math.floor(px / cell), Math.floor(py / cell)) ? darkLevel : light;
      }
      gray[y * width + x] = sum / (S * S);
    }
  }
  // Blur only around the code: the rest of the room is flat, and stays the same blurred.
  const blurred = gray;
  const m = Math.ceil(blur * 3) + 2;
  const bx = Math.max(0, Math.floor(x0) - m), by = Math.max(0, Math.floor(y0) - m);
  const bw = Math.min(width, Math.ceil(x0 + size) + m) - bx, bh = Math.min(height, Math.ceil(y0 + size) + m) - by;
  if (blur > 0) {
    const region = new Float32Array(bw * bh);
    for (let y = 0; y < bh; y++) region.set(gray.subarray((by + y) * width + bx, (by + y) * width + bx + bw), y * bw);
    const done = gaussian(region, bw, bh, blur);
    for (let y = 0; y < bh; y++) blurred.set(done.subarray(y * bw, (y + 1) * bw), (by + y) * width + bx);
  }
  const data = new Uint8ClampedArray(width * height * 4);
  const random = mulberry32(42);
  // Roughly normal noise (the sum of three uniform draws, scaled to the asked-for deviation),
  // on the lit phone and just around it: the room's dark grain only slows the tests down.
  const grain = () => noise ? (random() + random() + random() - 1.5) * 2 * noise : 0;
  for (let i = 0; i < width * height; i++) { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = blurred[i]!; data[i * 4 + 3] = 255; }
  if (noise) for (let y = by; y < by + bh; y++) for (let x = bx; x < bx + bw; x++) { const i = (y * width + x) * 4; data[i] = data[i + 1] = data[i + 2] = blurred[y * width + x]! + grain(); }
  return { data, width, height };
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const r = Math.ceil(sigma * 3);
  const k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
  const total = k.reduce((a, b) => a + b, 0);
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let i = -r; i <= r; i++) s += src[y * w + Math.min(w - 1, Math.max(0, x + i))]! * k[i + r]!;
    tmp[y * w + x] = s / total;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let i = -r; i <= r; i++) s += tmp[Math.min(h - 1, Math.max(0, y + i)) * w + x]! * k[i + r]!;
    out[y * w + x] = s / total;
  }
  return out;
}

/**
 * Like canvas drawImage(frame, sx, sy, sw, sh, 0, 0, dw, dh): bilinear when `smooth`
 * (a canvas's default), nearest-neighbour when not.
 */
export function drawScaled(f: Frame, sx: number, sy: number, sw: number, sh: number, dw: number, dh: number, smooth: boolean): Frame {
  const data = new Uint8ClampedArray(dw * dh * 4);
  const at = (x: number, y: number) => f.data[(Math.min(f.height - 1, Math.max(0, y)) * f.width + Math.min(f.width - 1, Math.max(0, x))) * 4]!;
  for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
    const fx = sx + (x + 0.5) * (sw / dw) - 0.5, fy = sy + (y + 0.5) * (sh / dh) - 0.5;
    let v: number;
    if (smooth) {
      const x1 = Math.floor(fx), y1 = Math.floor(fy), ax = fx - x1, ay = fy - y1;
      v = (at(x1, y1) * (1 - ax) + at(x1 + 1, y1) * ax) * (1 - ay) + (at(x1, y1 + 1) * (1 - ax) + at(x1 + 1, y1 + 1) * ax) * ay;
    } else v = at(Math.round(fx), Math.round(fy));
    const i = (y * dw + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255;
  }
  return { data, width: dw, height: dh };
}

/** Like the box-filtered (area-averaged) downscale a high-quality canvas would do. */
export function areaDownscale(f: Frame, dw: number, dh: number): Frame {
  const data = new Uint8ClampedArray(dw * dh * 4);
  const kx = f.width / dw, ky = f.height / dh;
  for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
    let s = 0, c = 0;
    for (let yy = Math.floor(y * ky); yy < Math.floor((y + 1) * ky); yy++) for (let xx = Math.floor(x * kx); xx < Math.floor((x + 1) * kx); xx++) { s += f.data[(yy * f.width + xx) * 4]!; c++; }
    const i = (y * dw + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = s / c; data[i + 3] = 255;
  }
  return { data, width: dw, height: dh };
}
