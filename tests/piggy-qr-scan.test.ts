import { describe, expect, it } from 'vitest';
import { centreCrops, cropOrder, decodeNwc, DEFAULT_ZOOM, greyHistogram, isNwcCode, looksWashedOut, nextLookIn, readNwc, SMALL_CROP_UPSCALE, stepZoom, stretchLut, ZOOM_LEVELS } from '../src/renderer/src/lib/piggy/qr-scan';
import { areaDownscale, cameraFrame, drawScaled, FAKE_NWC, qrModules, type Frame } from './qr-frame';

describe('where the scanner looks', () => {
  it('takes three centred squares of a full HD frame: 1080, 720 and 480 px, the smallest enlarged', () => {
    expect(centreCrops(1920, 1080)).toEqual([
      { sx: 420, sy: 0, side: 1080, out: 1080 },
      { sx: 600, sy: 180, side: 720, out: 720 },
      { sx: 720, sy: 300, side: 480, out: 480 * SMALL_CROP_UPSCALE },
    ]);
  });

  it('keeps working when the camera gives less than full HD, or a portrait frame', () => {
    const hd = centreCrops(1280, 720);
    expect(hd.map((c) => c.side)).toEqual([720, 480, 320]);
    expect(hd[0]).toMatchObject({ sx: 280, sy: 0 });
    const portrait = centreCrops(720, 1280);
    expect(portrait[0]).toMatchObject({ sx: 0, sy: 280, side: 720 });
    for (const [w, h] of [[1920, 1080], [640, 480], [720, 1280], [1, 1]] as const) {
      for (const c of centreCrops(w, h)) {
        expect(c.sx).toBeGreaterThanOrEqual(0);
        expect(c.sy).toBeGreaterThanOrEqual(0);
        expect(c.sx + c.side).toBeLessThanOrEqual(w);
        expect(c.sy + c.side).toBeLessThanOrEqual(h);
      }
    }
  });

  it('tries the square matching the zoom every other look, and the others in turn', () => {
    expect(cropOrder(1)).toEqual([0, 1, 0, 2]);
    expect(cropOrder(2)).toEqual([1, 0, 1, 2]);
    expect(cropOrder(3)).toEqual([2, 0, 2, 1]);
    expect(cropOrder(2, 1)).toEqual([0]);
    // Over one round every square is tried at least once.
    for (const z of ZOOM_LEVELS) expect(new Set(cropOrder(z))).toEqual(new Set([0, 1, 2]));
  });

  it('steps the zoom 1×, 2×, 3× and stops at the ends', () => {
    expect(DEFAULT_ZOOM).toBe(2);
    expect(stepZoom(2, 1)).toBe(3);
    expect(stepZoom(3, 1)).toBe(3);
    expect(stepZoom(2, -1)).toBe(1);
    expect(stepZoom(1, -1)).toBe(1);
  });

  it('looks five times a second, but never keeps the PC busy more than a third of the time', () => {
    expect(nextLookIn(20)).toBe(180);
    expect(nextLookIn(60)).toBe(140);
    expect(nextLookIn(100)).toBe(200);
    expect(nextLookIn(150)).toBe(300);
  });

  it('passes on only wallet connection codes', () => {
    expect(isNwcCode(FAKE_NWC)).toBe(true);
    expect(isNwcCode('https://example.com')).toBe(false);
  });
});

describe('reading a small, dense code from a full HD camera frame', () => {
  const { modules, version } = qrModules(FAKE_NWC);

  /** What the scanner did before: the whole frame scaled down to 800 px wide. */
  const oldPath = (f: Frame, smooth: 'bilinear' | 'area') => {
    const small = smooth === 'bilinear' ? drawScaled(f, 0, 0, f.width, f.height, 800, 450, true) : areaDownscale(f, 800, 450);
    return readNwc(small.data, small.width, small.height);
  };
  /** What it does now: each centred square at the camera's own resolution (canvas smoothing off). */
  const newPath = (f: Frame, decode = decodeNwc) => centreCrops(f.width, f.height).map((c) => {
    const crop = drawScaled(f, c.sx, c.sy, c.side, c.side, c.out, c.out, false);
    return decode(crop.data, crop.width, crop.height);
  });

  it('uses a code as dense as a real connection makes', () => {
    expect(FAKE_NWC.length).toBeGreaterThan(250);
    expect(version).toBeGreaterThanOrEqual(10);
  });

  // A phone held where a fixed-focus camera is sharp: the code is only 200 to 240 px of 1920,
  // and a little blurred.
  for (const size of [200, 240]) {
    it(`decodes a ${size} px code that the old 800 px downscale could not`, () => {
      const frame = cameraFrame(modules, size, 1);
      expect(oldPath(frame, 'bilinear')).toBeNull();
      expect(oldPath(frame, 'area')).toBeNull();
      const found = newPath(frame);
      expect(found).toContain(FAKE_NWC);
      // The smallest square, enlarged, is the one made for codes this small.
      expect(found[2]).toBe(FAKE_NWC);
    }, 30_000);
  }

  it('still decodes a code that fills the frame (the biggest squares)', () => {
    const found = newPath(cameraFrame(modules, 800, 1));
    expect(found.slice(0, 2)).toContain(FAKE_NWC);
  }, 30_000);

  // A dark room: the camera turns its gain up, the phone screen blows out to near-white, the
  // modules fade to light grey (about 200 on 255) and sensor grain sits on top.
  const blownOut = { room: 35, dark: 200, light: 320, noise: 10 };
  for (const size of [330, 400]) {
    it(`decodes a blown-out, grainy ${size} px code from a dark room, with the extra pass only`, () => {
      const frame = cameraFrame(modules, size, 1.2, blownOut);
      expect(oldPath(frame, 'bilinear')).toBeNull();
      expect(oldPath(frame, 'area')).toBeNull();
      // The squares as they are can't be read...
      expect(newPath(frame, readNwc).filter(Boolean)).toEqual([]);
      // ...but with the washed-out pass they can.
      expect(newPath(frame)).toContain(FAKE_NWC);
    }, 30_000);
  }
});

describe('spotting a washed-out phone screen', () => {
  const { modules } = qrModules(FAKE_NWC);
  const square = (exposure: Parameters<typeof cameraFrame>[3]) => {
    const f = cameraFrame(modules, 400, 1, exposure);
    const c = centreCrops(f.width, f.height)[1]!;
    return greyHistogram(drawScaled(f, c.sx, c.sy, c.side, c.side, c.out, c.out, false).data);
  };

  it('runs the extra pass only for a blown-out screen, not a normal one or an empty dark room', () => {
    expect(looksWashedOut(square({ room: 35, dark: 200, light: 320, noise: 10 }))).toBe(true);
    expect(looksWashedOut(square({}))).toBe(false);
    expect(looksWashedOut(square({ room: 35 }))).toBe(false);
    const darkRoom = new Uint32Array(256); darkRoom[30] = 1000;
    expect(looksWashedOut(darkRoom)).toBe(false);
  });

  it('stretches the screen so faded modules go black and white stays white', () => {
    const hist = new Uint32Array(256);
    hist[30] = 5000; // the room
    hist[205] = 400; // faded modules
    hist[255] = 600; // blown-out white
    const lut = stretchLut(hist);
    expect(lut[30]).toBe(0);
    expect(lut[205]).toBe(0);
    expect(lut[255]).toBe(255);
    for (let v = 1; v < 256; v++) expect(lut[v]).toBeGreaterThanOrEqual(lut[v - 1]!);
  });
});
