import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import jsQR from 'jsqr';
import { centreCrops, cropOrder, DEFAULT_ZOOM, inlineDecoder, LOOK_EVERY_MS, scanKeyAction, SMALL_CROP_UPSCALE, stepZoom, watchForCode, workerDecoder, ZOOM_LEVELS, type Crop, type Decoder, type Pixels, type WorkerLike } from '../src/renderer/src/lib/piggy/qr-scan';
import { greyHistogram, isNwcCode, looksWashedOut, readNwc, reusingDecoder, stretchLut } from '../src/renderer/src/lib/piggy/qr-decode';
import { areaDownscale, cameraFrame, drawScaled, FAKE_NWC, qrModules, type Exposure, type Frame } from './qr-frame';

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
    expect(centreCrops(720, 1280)[0]).toMatchObject({ sx: 0, sy: 280, side: 720 });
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
    for (const z of ZOOM_LEVELS) expect(new Set(cropOrder(z))).toEqual(new Set([0, 1, 2]));
  });

  it('steps the zoom 1×, 2×, 3× and stops at the ends', () => {
    expect(DEFAULT_ZOOM).toBe(2);
    expect(stepZoom(2, 1)).toBe(3);
    expect(stepZoom(3, 1)).toBe(3);
    expect(stepZoom(2, -1)).toBe(1);
    expect(stepZoom(1, -1)).toBe(1);
  });

  it('passes on only wallet connection codes', () => {
    expect(isNwcCode(FAKE_NWC)).toBe(true);
    expect(isNwcCode('https://example.com')).toBe(false);
  });
});

describe('the remote while scanning', () => {
  it('zooms with ◀ ▶ (or − +) and changes camera with ▲ ▼', () => {
    for (const key of ['ArrowLeft', '-', 'Minus', 'NumpadSubtract']) expect(scanKeyAction(key)).toEqual({ zoom: -1 });
    for (const key of ['ArrowRight', '+', '=', 'NumpadAdd']) expect(scanKeyAction(key)).toEqual({ zoom: 1 });
    expect(scanKeyAction('ArrowUp')).toEqual({ camera: -1 });
    expect(scanKeyAction('ArrowDown')).toEqual({ camera: 1 });
    for (const key of ['Enter', 'a', 'PageUp']) expect(scanKeyAction(key)).toBeNull();
  });
});

describe('watching the video', () => {
  afterEach(() => { vi.useRealTimers(); });

  const video = { readyState: 4, videoWidth: 1920, videoHeight: 1080 } as unknown as HTMLVideoElement;
  /** A decoder whose answers the test gives, one pending read at a time. */
  function fakeDecoder() {
    const pending: ((text: string | null) => void)[] = [];
    const decoder: Decoder & { reads: number; closed: boolean } = {
      reads: 0, closed: false,
      decode: () => { decoder.reads++; return new Promise((resolve) => pending.push(resolve)); },
      close: () => { decoder.closed = true; },
    };
    return { decoder, answer: async (text: string | null) => { pending.shift()?.(text); await Promise.resolve(); } };
  }
  const grabbing = () => {
    const squares: number[] = [];
    const grab = (_crop: Crop, index: number): Pixels => { squares.push(index); return { data: new Uint8ClampedArray(4), width: 1, height: 1 }; };
    return { grab, squares };
  };

  it('looks five times a second, one square at a time, skipping looks while a read is in progress', async () => {
    vi.useFakeTimers();
    const { decoder, answer } = fakeDecoder();
    const { grab, squares } = grabbing();
    const stop = watchForCode(video, () => undefined, { grab, decoder, zoom: () => 2 });
    vi.advanceTimersByTime(LOOK_EVERY_MS);
    expect(decoder.reads).toBe(1);
    vi.advanceTimersByTime(LOOK_EVERY_MS * 3); // still reading: these looks are skipped
    expect(decoder.reads).toBe(1);
    await answer(null);
    vi.advanceTimersByTime(LOOK_EVERY_MS);
    expect(decoder.reads).toBe(2);
    await answer(null);
    vi.advanceTimersByTime(LOOK_EVERY_MS); await answer(null);
    vi.advanceTimersByTime(LOOK_EVERY_MS); await answer(null);
    expect(squares).toEqual(cropOrder(2));
    stop();
  });

  it('follows a zoom change on the next look', async () => {
    vi.useFakeTimers();
    const { decoder, answer } = fakeDecoder();
    const { grab, squares } = grabbing();
    let zoom: 1 | 2 | 3 = 2;
    const stop = watchForCode(video, () => undefined, { grab, decoder, zoom: () => zoom });
    vi.advanceTimersByTime(LOOK_EVERY_MS); await answer(null);
    zoom = 3;
    vi.advanceTimersByTime(LOOK_EVERY_MS); await answer(null);
    expect(squares).toEqual([cropOrder(2)[0], cropOrder(3)[1]]);
    stop();
  });

  it('hands on a code it finds, and after stopping looks no more and drops a late answer', async () => {
    vi.useFakeTimers();
    const { decoder, answer } = fakeDecoder();
    const { grab } = grabbing();
    const found: string[] = [];
    const stop = watchForCode(video, (t) => found.push(t), { grab, decoder });
    vi.advanceTimersByTime(LOOK_EVERY_MS);
    await answer(FAKE_NWC);
    expect(found).toEqual([FAKE_NWC]);
    vi.advanceTimersByTime(LOOK_EVERY_MS);
    expect(decoder.reads).toBe(2);
    stop();
    expect(decoder.closed).toBe(true);
    await answer(FAKE_NWC); // the read that was in progress when it stopped
    vi.advanceTimersByTime(LOOK_EVERY_MS * 10);
    expect(found).toEqual([FAKE_NWC]);
    expect(decoder.reads).toBe(2);
  });

  it('waits for the video to have a picture', () => {
    vi.useFakeTimers();
    const { decoder } = fakeDecoder();
    const { grab } = grabbing();
    const stop = watchForCode({ readyState: 1, videoWidth: 0, videoHeight: 0 } as unknown as HTMLVideoElement, () => undefined, { grab, decoder });
    vi.advanceTimersByTime(LOOK_EVERY_MS * 5);
    expect(decoder.reads).toBe(0);
    stop();
  });
});

describe('the decoding worker', () => {
  afterEach(() => { vi.useRealTimers(); });

  /** A stand-in worker that records what it is sent and answers when the test says. */
  function fakeWorker() {
    const sent: number[] = [];
    const worker: WorkerLike & { terminated: boolean } = {
      terminated: false, onmessage: null, onerror: null,
      postMessage: (message) => { sent.push((message as { id: number }).id); },
      terminate: () => { worker.terminated = true; },
    };
    const reply = (id: number, text: string | null) => worker.onmessage?.({ data: { id, text } } as MessageEvent<{ id: number; text: string | null }>);
    return { worker, sent, reply };
  }
  /** A fallback that counts the squares it was given. */
  function fallbackSpy() {
    const reads: Pixels[] = [];
    return { reads, make: (): Decoder => ({ decode: (p) => { reads.push(p); return Promise.resolve('fallback'); }, close: () => undefined }) };
  }
  const pixels = (): Pixels => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 });

  it('matches each answer to its read by id, whatever order they come in', async () => {
    const { worker, sent, reply } = fakeWorker();
    const decoder = workerDecoder({ create: () => worker });
    const first = decoder.decode(pixels());
    const second = decoder.decode(pixels());
    expect(sent).toEqual([1, 2]);
    reply(2, 'two');
    reply(1, 'one');
    reply(99, 'stray'); // an id nobody is waiting for is ignored
    await expect(first).resolves.toBe('one');
    await expect(second).resolves.toBe('two');
    decoder.close();
  });

  it('on a worker error, ends the reads in progress and decodes in this thread from then on', async () => {
    const { worker } = fakeWorker();
    const spy = fallbackSpy();
    const decoder = workerDecoder({ create: () => worker, fallback: spy.make });
    const pending = decoder.decode(pixels());
    worker.onerror?.({} as ErrorEvent);
    await expect(pending).resolves.toBeNull();
    expect(worker.terminated).toBe(true);
    await expect(decoder.decode(pixels())).resolves.toBe('fallback');
    expect(spy.reads).toHaveLength(1);
  });

  it('decodes in this thread when the worker cannot start', async () => {
    const spy = fallbackSpy();
    const decoder = workerDecoder({ create: () => { throw new Error('blocked'); }, fallback: spy.make });
    await expect(decoder.decode(pixels())).resolves.toBe('fallback');
  });

  /** Every worker the decoder starts, in order. */
  function workerPool() {
    const made: ReturnType<typeof fakeWorker>[] = [];
    return { made, create: () => { const w = fakeWorker(); made.push(w); return w.worker; } };
  }

  it('gives the first read after a worker starts 5 s (cold start), and later reads 2 s', async () => {
    vi.useFakeTimers();
    const pool = workerPool();
    const decoder = workerDecoder({ create: pool.create, fallback: fallbackSpy().make, timeoutMs: 2000, firstReadTimeoutMs: 5000 });
    const first = decoder.decode(pixels());
    vi.advanceTimersByTime(4999);
    expect(pool.made[0]!.worker.terminated).toBe(false); // still loading: not stuck yet
    pool.made[0]!.reply(1, null);
    await expect(first).resolves.toBeNull();
    vi.advanceTimersByTime(10_000); // an answered read never times out
    expect(pool.made[0]!.worker.terminated).toBe(false);
    const second = decoder.decode(pixels());
    vi.advanceTimersByTime(1999);
    expect(pool.made[0]!.worker.terminated).toBe(false);
    vi.advanceTimersByTime(1);
    await expect(second).resolves.toBeNull();
    expect(pool.made[0]!.worker.terminated).toBe(true);
    decoder.close();
  });

  it('replaces a stuck worker with a fresh one, twice, then decodes in this thread', async () => {
    vi.useFakeTimers();
    const pool = workerPool();
    const spy = fallbackSpy();
    const decoder = workerDecoder({ create: pool.create, fallback: spy.make, timeoutMs: 2000, firstReadTimeoutMs: 5000, restarts: 2 });
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(pool.made).toHaveLength(attempt + 1);
      const read = decoder.decode(pixels());
      expect(pool.made[attempt]!.sent).toHaveLength(1); // sent to the newest worker
      vi.advanceTimersByTime(5000); // each fresh worker's first read gets the cold-start time
      await expect(read).resolves.toBeNull();
      expect(pool.made[attempt]!.worker.terminated).toBe(true);
    }
    expect(pool.made).toHaveLength(3); // the original and two restarts, no more
    await expect(decoder.decode(pixels())).resolves.toBe('fallback');
    expect(spy.reads).toHaveLength(1);
  });

  it('keeps using a restarted worker that answers', async () => {
    vi.useFakeTimers();
    const pool = workerPool();
    const spy = fallbackSpy();
    const decoder = workerDecoder({ create: pool.create, fallback: spy.make, timeoutMs: 2000, firstReadTimeoutMs: 5000 });
    const stuck = decoder.decode(pixels());
    vi.advanceTimersByTime(5000);
    await expect(stuck).resolves.toBeNull();
    const next = decoder.decode(pixels());
    pool.made[1]!.reply(2, 'found');
    await expect(next).resolves.toBe('found');
    expect(spy.reads).toHaveLength(0);
    decoder.close();
  });

  it('closing ends the reads in progress and stops the worker', async () => {
    const { worker, reply } = fakeWorker();
    const decoder = workerDecoder({ create: () => worker });
    const pending = decoder.decode(pixels());
    decoder.close();
    await expect(pending).resolves.toBeNull();
    expect(worker.terminated).toBe(true);
    reply(1, 'too late'); // already settled
    await expect(pending).resolves.toBeNull();
  });

  it('turns a decoding error in this thread into "nothing found"', async () => {
    const broken = { get data(): Uint8ClampedArray { throw new Error('bad pixels'); }, width: 1, height: 1 } as Pixels;
    await expect(inlineDecoder().decode(broken)).resolves.toBeNull();
  });
});

describe('reading a small, dense code from a full HD camera frame', () => {
  const { modules, version } = qrModules(FAKE_NWC);
  const decode = reusingDecoder();
  const frames = new Map<string, Frame>();
  /** Each frame is drawn once for the whole suite. */
  const frame = (size: number, blur: number, exposure: Exposure = {}) => {
    const key = JSON.stringify([size, blur, exposure]);
    if (!frames.has(key)) frames.set(key, cameraFrame(modules, size, blur, exposure));
    return frames.get(key)!;
  };
  /** What the scanner did before: the whole frame scaled down to 800 px wide (800x450). */
  const oldPath = (f: Frame, smooth: 'bilinear' | 'area') => {
    const small = smooth === 'bilinear' ? drawScaled(f, 0, 0, f.width, f.height, 800, 450, true) : areaDownscale(f, 800, 450);
    // Exactly as before: jsQR on the 800 px frame, trying the inverted reading too.
    const code = jsQR(small.data, small.width, small.height, { inversionAttempts: 'attemptBoth' });
    return code?.data && isNwcCode(code.data) ? code.data : null;
  };
  /** One of the new path's squares, as the canvas draws it (smoothing off). */
  const square = (f: Frame, index: number) => {
    const c = centreCrops(f.width, f.height)[index]!;
    return drawScaled(f, c.sx, c.sy, c.side, c.side, c.out, c.out, false);
  };

  it('uses a code as dense as a real connection makes', () => {
    expect(FAKE_NWC.length).toBeGreaterThan(250);
    expect(version).toBeGreaterThanOrEqual(10);
  });

  // A phone held where a fixed-focus camera is sharp: the code is only 200 to 240 px of 1920,
  // and a little blurred. The smallest square, enlarged, is the one made for codes this small.
  for (const size of [200, 240]) {
    it(`decodes a ${size} px code that the old 800 px downscale could not`, () => {
      const f = frame(size, 1);
      expect(oldPath(f, 'bilinear')).toBeNull();
      expect(oldPath(f, 'area')).toBeNull();
      const s = square(f, 2);
      expect(decode(s.data, s.width, s.height)).toBe(FAKE_NWC);
    });
  }

  it('still decodes a code that fills the frame (the biggest square)', () => {
    const s = square(frame(800, 1), 0);
    expect(decode(s.data, s.width, s.height)).toBe(FAKE_NWC);
  });

  // A dark room: the camera turns its gain up, the phone screen blows out to near-white, the
  // modules fade to light grey (about 200 on 255) and sensor grain sits on top.
  const blownOut: Exposure = { room: 35, dark: 200, light: 320, noise: 10 };
  for (const size of [330, 400]) {
    it(`decodes a blown-out, grainy ${size} px code from a dark room, with the extra pass only`, () => {
      const f = frame(size, 1.2, blownOut);
      expect(oldPath(f, 'bilinear')).toBeNull();
      expect(oldPath(f, 'area')).toBeNull();
      const s = square(f, 1);
      expect(readNwc(s.data, s.width, s.height)).toBeNull(); // as it is: unreadable
      expect(decode(s.data, s.width, s.height)).toBe(FAKE_NWC); // with the washed-out pass
    });
  }
});

describe('spotting a washed-out phone screen', () => {
  const { modules } = qrModules(FAKE_NWC);
  let blown: Uint32Array, normal: Uint32Array, darkNormal: Uint32Array;
  /** Just the 720 px square around a 400 px code: no need for a whole full HD frame. */
  const hist = (exposure: Exposure) => {
    const f = cameraFrame(modules, 400, 1, exposure, 720, 720);
    return greyHistogram(f.data);
  };
  beforeAll(() => {
    blown = hist({ room: 35, dark: 200, light: 320, noise: 10 });
    normal = hist({});
    darkNormal = hist({ room: 35 });
  });

  it('runs the extra pass only for a blown-out screen, not a normal one or an empty dark room', () => {
    expect(looksWashedOut(blown)).toBe(true);
    expect(looksWashedOut(normal)).toBe(false);
    expect(looksWashedOut(darkNormal)).toBe(false);
    const darkRoom = new Uint32Array(256); darkRoom[30] = 1000;
    expect(looksWashedOut(darkRoom)).toBe(false);
  });

  it('stretches the screen so faded modules go black and white stays white', () => {
    const h = new Uint32Array(256);
    h[30] = 5000; // the room
    h[205] = 400; // faded modules
    h[255] = 600; // blown-out white
    const lut = stretchLut(h);
    expect(lut[30]).toBe(0);
    expect(lut[205]).toBe(0);
    expect(lut[255]).toBe(255);
    for (let v = 1; v < 256; v++) expect(lut[v]).toBeGreaterThanOrEqual(lut[v - 1]!);
  });
});
