import { describe, expect, it } from 'vitest';
import { cleanOriginals, ExposureLoop, KINECT_KNOB, KINECT_SCAN_START, planTuning, squareStats, startTuning, stepExposure, UVC_SETTLE_MS, type CameraCapabilities, type CameraSettings, type ExposureKnob, type OriginalsStore, type TunerDeps } from '../src/renderer/src/lib/piggy/camera-tuning';

/** A typical UVC webcam as Chromium on Linux describes it. */
const UVC_CAPS: CameraCapabilities = {
  exposureMode: ['manual', 'continuous'],
  exposureTime: { min: 3, max: 2047, step: 1 },
  brightness: { min: -64, max: 64, step: 1 },
  zoom: { min: 100, max: 500, step: 1 },
  focusMode: ['manual', 'continuous'],
};
const UVC_SETTINGS: CameraSettings = { exposureMode: 'continuous', exposureTime: 156, brightness: 0, zoom: 100, focusMode: 'manual' };

describe('what a camera offers', () => {
  it('uses exposure compensation first, keeping the camera’s auto-exposure', () => {
    const plan = planTuning({ ...UVC_CAPS, exposureCompensation: { min: -3, max: 3, step: 0.1 } }, { exposureCompensation: 0 });
    expect(plan.exposure).toMatchObject({ setting: 'exposureCompensation', min: -3, max: 3, step: 0.5, start: 0, scale: 'linear' });
  });

  it('then a manual exposure time, starting from the current one', () => {
    const plan = planTuning(UVC_CAPS, UVC_SETTINGS);
    expect(plan.exposure).toMatchObject({ setting: 'exposureTime', start: 156, scale: 'ratio', settleMs: UVC_SETTLE_MS });
    expect(plan.focus).toBe(true);
  });

  it('then brightness (exposure time without a manual mode is no use)', () => {
    const plan = planTuning({ exposureMode: ['continuous'], exposureTime: { min: 3, max: 2047 }, brightness: { min: 0, max: 255 } }, { brightness: 128 });
    expect(plan.exposure).toMatchObject({ setting: 'brightness', min: 0, max: 255, start: 128 });
  });

  it('maps 1×, 2×, 3× onto hardware zoom: as a magnification when the units are one, else across the range', () => {
    const mag = planTuning(UVC_CAPS, UVC_SETTINGS).zoom!;
    expect([1, 2, 3].map(mag.value)).toEqual([100, 200, 300]);
    const range = planTuning({ zoom: { min: 0, max: 10 } }, {}).zoom!;
    expect([1, 2, 3].map(range.value)).toEqual([0, 5, 10]);
  });

  it('offers nothing for a camera without controls (the Kinect’s loopback feed)', () => {
    expect(planTuning({}, {})).toEqual({ exposure: null, zoom: null, focus: false });
    expect(planTuning({ brightness: { min: 5, max: 5 } }, {}).exposure).toBeNull(); // no range
  });
});

describe('judging the picture', () => {
  const frame = (grey: number[]) => new Uint8ClampedArray(grey.flatMap((g) => [g, g, g, 255]));

  it('counts near-white pixels and the mean grey', () => {
    const stats = squareStats(frame([250, 250, 0, 100]), 2, 2, 1);
    expect(stats.saturated).toBe(0.5);
    expect(stats.mean).toBeCloseTo(150, 0);
  });

  const knob: ExposureKnob = { setting: 'brightness', min: -2, max: 2, step: 0.5, scale: 'linear', start: 0, settleMs: 1000 };
  const blown = { saturated: 0.23, mean: 140 };
  const dark = { saturated: 0, mean: 30 };
  const fine = { saturated: 0.05, mean: 120 };

  it('steps only after two readings in a row agree, and once settled', () => {
    const loop = new ExposureLoop(knob, 0);
    expect(loop.next(blown, 500)).toBeNull(); // still settling after starting
    expect(loop.next(blown, 1000)).toBeNull(); // first bad reading
    expect(loop.next(blown, 1200)).toEqual({ value: -0.5, reason: 'saturated 23%' });
    expect(loop.next(blown, 1700)).toBeNull(); // settling after that step
    expect(loop.next(blown, 2200)).toBeNull();
    expect(loop.next(fine, 2400)).toBeNull(); // a good reading breaks the run
    expect(loop.next(blown, 2600)).toBeNull();
    expect(loop.next(blown, 2800)).toEqual({ value: -1, reason: 'saturated 23%' });
  });

  it('steps up when dark, in a new scene', () => {
    const loop = new ExposureLoop(knob, 0);
    expect(loop.next(dark, 1000)).toBeNull();
    expect(loop.next(dark, 1200)).toEqual({ value: 0.5, reason: 'dark, mean 30' });
  });

  it('leaves it alone in the dead band: some glare, or dark but with a blown-out patch', () => {
    const loop = new ExposureLoop(knob, 0);
    for (const t of [5000, 5200, 5400]) {
      expect(loop.next(fine, t)).toBeNull();
      expect(loop.next({ saturated: 0.1, mean: 100 }, t + 50)).toBeNull(); // 10% is not more than 10%
      expect(loop.next({ saturated: 0.05, mean: 30 }, t + 100)).toBeNull(); // dark, but 5% blown out
    }
    expect(loop.value).toBe(0);
  });

  it('does not cycle on a small bright phone in a dark room', () => {
    // Too bright at -1.5 (the phone blows out); at -2 the phone is fine but the room is dark.
    const scene = (value: number) => (value > -1.75 ? { saturated: 0.12, mean: 55 } : { saturated: 0.02, mean: 40 });
    const loop = new ExposureLoop(KINECT_KNOB, 0);
    const changes: number[] = [];
    for (let t = 0; t <= 120_000; t += 500) {
      const change = loop.next(scene(loop.value), t);
      if (change) changes.push(change.value);
    }
    expect(changes).toEqual([-2]); // one step down, and it stays there
    expect(loop.ceiling).toBe(-1.5);
  });

  it('does not cycle when the phone looks right at the lower value (nothing blown out there), over a minute', () => {
    // At -1.5 the phone blows out; at -2 nothing is blown out but the room reads dark (mean 40).
    const scene = (value: number) => (value > -1.75 ? { saturated: 0.12, mean: 55 } : { saturated: 0, mean: 40 });
    const loop = new ExposureLoop(KINECT_KNOB, 0);
    const changes: number[] = [];
    for (let t = 0; t <= 60_000; t += 250) {
      const change = loop.next(scene(loop.value), t);
      if (change) changes.push(change.value);
    }
    expect(changes.length).toBeLessThanOrEqual(2);
    expect(changes).toEqual([-2]);
    expect(loop.value).toBe(-2);
  });

  it('keeps the ceiling for the whole scan, lifting it only on a clear, lasting change of scene', () => {
    const loop = new ExposureLoop({ ...knob, settleMs: 0 }, 0);
    loop.next(blown, 0); expect(loop.next(blown, 100)?.value).toBe(-0.5);
    const room = { saturated: 0, mean: 40 };
    loop.next(room, 200); // the first settled reading: the scene's mean at -0.5
    for (let t = 300; t < 60_000; t += 300) expect(loop.next(room, t)).toBeNull(); // dark, but 0 was too bright
    expect(loop.ceiling).toBe(0);
    // One odd frame (someone walks past) isn't a new scene.
    expect(loop.next({ saturated: 0, mean: 10 }, 60_100)).toBeNull();
    expect(loop.next(room, 60_200)).toBeNull();
    expect(loop.ceiling).toBe(0);
    // The lights go off: much darker on two readings in a row. A new scene, so it may brighten.
    expect(loop.next({ saturated: 0, mean: 12 }, 60_300)).toBeNull();
    expect(loop.next({ saturated: 0, mean: 12 }, 60_400)?.value).toBe(0);
    expect(loop.ceiling).toBeNull();
  });

  it('stays within the range', () => {
    const loop = new ExposureLoop({ ...knob, start: -1.5 }, 0);
    loop.next(blown, 1000);
    expect(loop.next(blown, 1100)?.value).toBe(-2);
    loop.next(blown, 3000);
    expect(loop.next(blown, 3100)).toBeNull(); // already at the bottom
    expect(stepExposure(knob, 2, 1)).toBe(2);
  });

  it('steps an exposure time by a ratio, in whole units', () => {
    const time: ExposureKnob = { setting: 'exposureTime', min: 3, max: 2047, step: 1.4, scale: 'ratio', start: 156, settleMs: 0 };
    expect(stepExposure(time, 156, -1)).toBe(111);
    expect(stepExposure(time, 156, 1)).toBe(218);
    expect(stepExposure(time, 4, -1)).toBe(3);
  });

  it('gives the Kinect file time for its once-a-second poll', () => {
    expect(KINECT_KNOB).toMatchObject({ min: -2, max: 2, start: -1.5 });
    expect(KINECT_KNOB.settleMs).toBeGreaterThanOrEqual(2500);
  });
});

describe('tuning a camera', () => {
  /** A stand-in track that records what it is asked to apply. */
  function fakeTrack(caps: CameraCapabilities, settings: CameraSettings, refuse = false) {
    const applied: Record<string, unknown>[] = [];
    return {
      applied,
      track: {
        getCapabilities: () => caps,
        getSettings: () => settings,
        applyConstraints: (c: unknown) => { if (refuse) return Promise.reject(new Error('OverconstrainedError')); applied.push((c as { advanced: Record<string, unknown>[] }).advanced[0]!); return Promise.resolve(); },
      },
    };
  }
  /** Like localStorage for one camera. */
  function fakeStore(initial: unknown = null) {
    let kept: unknown = initial;
    const store: OriginalsStore & { kept(): unknown } = {
      load: () => kept, save: (v) => { kept = JSON.parse(JSON.stringify(v)); }, clear: () => { kept = null; }, kept: () => kept,
    };
    return store;
  }
  function deps(kinectThere: boolean, store?: OriginalsStore) {
    const kinect: [number, string][] = [];
    const log: string[] = [];
    let time = 0;
    const d: TunerDeps & { tick(ms: number): void } = {
      kinect: (value, reason) => { kinect.push([value, reason]); return Promise.resolve(kinectThere); },
      log: (setting, value, reason) => log.push(`${setting} ${value} (${reason})`),
      now: () => time,
      tick: (ms) => { time += ms; },
      ...(store ? { store } : {}),
    };
    return { d, kinect, log };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const twice = async (tuner: { observe(s: { saturated: number; mean: number }): void }, stats: { saturated: number; mean: number }) => {
    tuner.observe(stats); tuner.observe(stats); await flush();
  };

  it('a webcam: continuous focus, hardware zoom, exposure from what it sees, and all put back', async () => {
    const { track, applied } = fakeTrack(UVC_CAPS, UVC_SETTINGS);
    const store = fakeStore();
    const { d, kinect, log } = deps(true, store);
    const tuner = await startTuning(track, d);
    expect(tuner.exposure).toBe('exposureTime');
    expect(tuner.hardwareZoom).toBe(true);
    expect(kinect).toEqual([]); // the webcam's own controls: the Kinect file is not touched
    await tuner.setZoom(2);
    d.tick(UVC_SETTLE_MS);
    await twice(tuner, { saturated: 0.4, mean: 200 });
    expect(applied).toEqual([{ focusMode: 'continuous' }, { zoom: 200 }, { exposureTime: 111, exposureMode: 'manual' }]);
    expect(log).toEqual(['focusMode continuous (autofocus)', 'zoom 200 (2×)', 'exposureTime 111 (saturated 40%)']);
    // Kept safe while changed, in case the page crashes.
    expect(store.kept()).toEqual({ focusMode: 'manual', zoom: 100, exposureTime: 156, exposureMode: 'continuous' });
    await tuner.restore();
    await tuner.restore(); // only once
    expect(applied.at(-1)).toEqual({ focusMode: 'manual', zoom: 100, exposureTime: 156, exposureMode: 'continuous' });
    expect(applied).toHaveLength(4);
    expect(store.kept()).toBeNull(); // put back: nothing left to do next time
  });

  it('after a crashed scan, puts the camera back first and keeps those as its own values', async () => {
    // The page crashed mid-scan: the camera still has the tuned values, the store has its own.
    const { track, applied } = fakeTrack(UVC_CAPS, { ...UVC_SETTINGS, exposureTime: 40, exposureMode: 'manual', focusMode: 'continuous' });
    const store = fakeStore({ exposureTime: 156, exposureMode: 'continuous', focusMode: 'manual', junk: 'x', zoom: 'data:1' });
    const { d, log } = deps(false, store);
    const tuner = await startTuning(track, d);
    expect(applied[0]).toEqual({ exposureTime: 156, exposureMode: 'continuous', focusMode: 'manual' }); // cleaned: only known settings
    expect(log[0]).toBe('settings restored (previous scan)');
    await tuner.restore();
    // What it goes back to is the camera's own value, not the crashed scan's.
    expect(applied.at(-1)).toMatchObject({ focusMode: 'manual' });
  });

  it('a camera without controls: the Kinect bridge’s file, starting darker, adjusted slowly', async () => {
    const { track, applied } = fakeTrack({}, {});
    const { d, kinect } = deps(true);
    const tuner = await startTuning(track, d);
    expect(tuner.exposure).toBe('kinect');
    expect(tuner.hardwareZoom).toBe(false);
    expect(kinect).toEqual([[KINECT_SCAN_START, 'scanning']]);
    d.tick(2000);
    await twice(tuner, { saturated: 0.3, mean: 180 });
    expect(kinect).toHaveLength(1); // the bridge polls once a second: still settling
    d.tick(500);
    await twice(tuner, { saturated: 0.3, mean: 180 });
    expect(kinect.at(-1)).toEqual([-2, 'saturated 30%']);
    await tuner.restore();
    expect(kinect).toHaveLength(2); // main puts the file back when scanning stops
    expect(applied).toEqual([]);
  });

  it('neither controls nor a Kinect bridge: leaves the camera alone', async () => {
    const { track, applied } = fakeTrack({}, {});
    const { d, kinect, log } = deps(false);
    const tuner = await startTuning(track, d);
    expect(tuner.exposure).toBe('none');
    d.tick(10_000);
    await twice(tuner, { saturated: 0.9, mean: 250 });
    await tuner.setZoom(3);
    await tuner.restore();
    expect(kinect).toEqual([[KINECT_SCAN_START, 'scanning']]); // the one try that found no bridge
    expect(applied).toEqual([]);
    expect(log).toEqual([]);
  });

  it('a camera that refuses a change is left alone from then on', async () => {
    const { track } = fakeTrack(UVC_CAPS, UVC_SETTINGS, true);
    const { d, log } = deps(false);
    const tuner = await startTuning(track, d);
    d.tick(UVC_SETTLE_MS);
    await twice(tuner, { saturated: 0.4, mean: 200 });
    d.tick(UVC_SETTLE_MS * 2);
    expect(() => tuner.observe({ saturated: 0.4, mean: 200 })).not.toThrow();
    await tuner.restore();
    expect(log).toEqual([]);
  });

  it('never throws for a track without getCapabilities', async () => {
    const { d } = deps(false);
    const tuner = await startTuning({ getSettings: () => ({}), applyConstraints: () => Promise.resolve() }, d);
    expect(tuner.exposure).toBe('none');
  });

  it('keeps only known settings with plain values from storage', () => {
    expect(cleanOriginals({ zoom: 100, focusMode: 'manual', exposureTime: Number.NaN, other: 1, brightness: '<x>' })).toEqual({ zoom: 100, focusMode: 'manual' });
    // Each setting its own kind: numbers for zoom, exposure and brightness; known modes only.
    expect(cleanOriginals({ zoom: 'manual', exposureTime: 'continuous', focusMode: 7, exposureMode: 'sideways', brightness: 3 })).toEqual({ brightness: 3 });
    expect(cleanOriginals({ exposureMode: 'continuous', focusMode: 'single-shot' })).toEqual({ exposureMode: 'continuous', focusMode: 'single-shot' });
    expect(cleanOriginals('nope')).toEqual({});
    expect(cleanOriginals([1, 2])).toEqual({});
  });
});
