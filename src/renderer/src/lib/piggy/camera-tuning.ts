/**
 * Tuning the camera while Lightning Piggy scans a QR code, for any camera.
 *
 * A UVC webcam tells Chromium which of its controls it has (exposure compensation, exposure
 * time, brightness, zoom, focus). Those are used directly. The Kinect's v4l2loopback feed
 * has none, so for it the Kinect bridge's exposure file is used instead (main writes it). A
 * camera with neither is left alone.
 *
 * Exposure is adjusted automatically from the scanner's own look at the target square: too
 * much near-white (a bright phone screen blown out in a dark room) steps it down, too dark
 * steps it up, with a dead band between and time to settle after each step. Everything
 * changed is put back as it was when scanning stops.
 */

// ---- what the camera offers ----

/** The capability shapes Chromium reports (only the parts used here). */
export interface Range { min?: number; max?: number; step?: number }
export interface CameraCapabilities {
  exposureMode?: string[];
  exposureCompensation?: Range;
  exposureTime?: Range;
  brightness?: Range;
  zoom?: Range;
  focusMode?: string[];
}
export type CameraSettings = Partial<Record<'exposureMode' | 'focusMode', string> & Record<'exposureCompensation' | 'exposureTime' | 'brightness' | 'zoom', number>>;

export type ExposureSetting = 'exposureCompensation' | 'exposureTime' | 'brightness' | 'kinect';

/** One control the loop turns: its range, the size of a step, and where it starts. */
export interface ExposureKnob {
  setting: ExposureSetting;
  min: number;
  max: number;
  /** Linear: added or taken away. Ratio: multiplied or divided by (exposure time). */
  step: number;
  scale: 'linear' | 'ratio';
  start: number;
  /** Time to wait after a change before judging the picture again. */
  settleMs: number;
}

/** The Kinect bridge's exposure file: -2 to 2, polled about once a second (so 2.5 s to settle). */
export const KINECT_SCAN_START = -1.5;
export const KINECT_KNOB: ExposureKnob = { setting: 'kinect', min: -2, max: 2, step: 0.5, scale: 'linear', start: KINECT_SCAN_START, settleMs: 2500 };
/** A webcam applies a change within a frame or two; give auto-exposure a moment too. */
export const UVC_SETTLE_MS = 700;

export interface HardwareZoom { min: number; max: number; value(zoom: number): number }

export interface TuningPlan { exposure: ExposureKnob | null; zoom: HardwareZoom | null; focus: boolean }

const usable = (r: Range | undefined): r is Required<Pick<Range, 'min' | 'max'>> & Range =>
  !!r && Number.isFinite(r.min) && Number.isFinite(r.max) && r.max! > r.min!;
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/**
 * What can be tuned on this camera. Exposure: compensation first (it keeps the camera's own
 * auto-exposure and only biases it), then a manual exposure time, then brightness; null when
 * none (the caller then tries the Kinect file). Zoom: the hardware's own, mapped onto 1×, 2×,
 * 3×. Focus: continuous autofocus if offered.
 */
export function planTuning(caps: CameraCapabilities, settings: CameraSettings): TuningPlan {
  let exposure: ExposureKnob | null = null;
  const comp = caps.exposureCompensation, time = caps.exposureTime, bright = caps.brightness;
  if (usable(comp)) {
    exposure = { setting: 'exposureCompensation', min: comp.min, max: comp.max, step: Math.max(comp.step ?? 0, (comp.max - comp.min) / 12), scale: 'linear',
      start: clamp(settings.exposureCompensation ?? 0, comp.min, comp.max), settleMs: UVC_SETTLE_MS };
  } else if (usable(time) && time.min > 0 && caps.exposureMode?.includes('manual')) {
    exposure = { setting: 'exposureTime', min: time.min, max: time.max, step: 1.4, scale: 'ratio',
      start: clamp(settings.exposureTime ?? Math.sqrt(time.min * time.max), time.min, time.max), settleMs: UVC_SETTLE_MS };
  } else if (usable(bright)) {
    exposure = { setting: 'brightness', min: bright.min, max: bright.max, step: Math.max(bright.step ?? 0, (bright.max - bright.min) / 10), scale: 'linear',
      start: clamp(settings.brightness ?? (bright.min + bright.max) / 2, bright.min, bright.max), settleMs: UVC_SETTLE_MS };
  }
  const z = caps.zoom;
  const zoom: HardwareZoom | null = usable(z) ? {
    min: z.min, max: z.max,
    // Units that are a magnification (e.g. 100 = 1.0×, 500 = 5.0×): use them as such.
    // Otherwise spread 1×, 2×, 3× over the range.
    value: (level) => (z.min > 0 && z.max / z.min >= 3)
      ? clamp(z.min * level, z.min, z.max)
      : z.min + ((z.max - z.min) * (clamp(level, 1, 3) - 1)) / 2,
  } : null;
  return { exposure, zoom, focus: !!caps.focusMode?.includes('continuous') };
}

// ---- judging the picture ----

/** Grey levels above this count as blown out. */
export const SATURATED_LEVEL = 245;
/** More than this share blown out: step exposure down. */
export const TOO_SATURATED = 0.1;
/** Only step up for darkness when less than this share is blown out (the dead band between). */
export const CALM_SATURATED = 0.03;
/** A mean grey below this is too dark. */
export const TOO_DARK_MEAN = 50;

export interface SquareStats { saturated: number; mean: number }

/** Share of near-white pixels and mean grey of a square, from every `stride`th pixel each way. */
export function squareStats(data: Uint8ClampedArray, width: number, height: number, stride = 4): SquareStats {
  let n = 0, sum = 0, bright = 0;
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      const i = (y * width + x) * 4;
      const g = (data[i]! * 77 + data[i + 1]! * 150 + data[i + 2]! * 29) >> 8;
      sum += g; n++;
      if (g > SATURATED_LEVEL) bright++;
    }
  }
  return n ? { saturated: bright / n, mean: sum / n } : { saturated: 0, mean: 0 };
}

export interface ExposureChange { value: number; reason: string }

/** One step from `value` in direction `dir`, kept in range and rounded sensibly. */
export function stepExposure(knob: ExposureKnob, value: number, dir: -1 | 1): number {
  const next = knob.scale === 'ratio' ? (dir > 0 ? value * knob.step : value / knob.step) : value + dir * knob.step;
  const clamped = clamp(next, knob.min, knob.max);
  return knob.scale === 'ratio' ? Math.round(clamped) : Math.round(clamped * 100) / 100;
}

/** Readings in a row that must agree before a step: one odd frame doesn't move the camera. */
export const READINGS_TO_STEP = 2;
/** The picture's mean moving by more than this share means a different scene (lights on, camera moved). */
export const SCENE_CHANGE = 0.4;

/**
 * Decides exposure steps from what the scanner sees. Pure: give it the time.
 *
 * It doesn't cycle. A step needs two readings in a row that agree, after the last step has
 * settled. And once a value has proved too bright, the loop never steps back up to it for the
 * rest of the scan: a small bright phone in a dark room would otherwise be too bright at one
 * step and "too dark" (the room) at the next, for ever. Only a clear change of scene lifts
 * that: the mean grey moving by more than 40% from what it was once settled at the current
 * exposure, on two readings in a row.
 */
export class ExposureLoop {
  value: number;
  /** The lowest value seen to be too bright: never stepped up to again (until the scene changes). */
  ceiling: number | null = null;
  private changedAt: number;
  private pending: { dir: -1 | 1; count: number } | null = null;
  /** The scene's mean once settled at the current value (null: not measured yet). */
  private sceneMean: number | null = null;
  private sceneMoved = 0;
  constructor(readonly knob: ExposureKnob, now: number) {
    this.value = clamp(knob.start, knob.min, knob.max);
    this.changedAt = now;
  }

  /** The next exposure to set, or null to leave it. */
  next(stats: SquareStats, now: number): ExposureChange | null {
    if (now - this.changedAt < this.knob.settleMs) { this.pending = null; return null; }
    this.watchScene(stats.mean);
    let dir: -1 | 1 | 0 = 0, reason = '';
    if (stats.saturated > TOO_SATURATED) { dir = -1; reason = `saturated ${Math.round(stats.saturated * 100)}%`; }
    else if (stats.mean < TOO_DARK_MEAN && stats.saturated < CALM_SATURATED) { dir = 1; reason = `dark, mean ${Math.round(stats.mean)}`; }
    if (!dir) { this.pending = null; return null; }
    this.pending = this.pending?.dir === dir ? { dir, count: this.pending.count + 1 } : { dir, count: 1 };
    if (this.pending.count < READINGS_TO_STEP) return null;

    const value = stepExposure(this.knob, this.value, dir);
    if (value === this.value) return null; // at the end of the range
    if (dir > 0 && this.ceiling !== null && value >= this.ceiling) return null; // that was too bright
    if (dir < 0) this.ceiling = this.ceiling === null ? this.value : Math.min(this.ceiling, this.value);
    this.value = value;
    this.changedAt = now;
    this.pending = null;
    this.sceneMean = null; // measured again once settled at the new value
    this.sceneMoved = 0;
    return { value, reason };
  }

  /** Settled readings only: lifts the ceiling on a clear, lasting change of scene. */
  private watchScene(mean: number): void {
    if (this.sceneMean === null) { this.sceneMean = mean; return; }
    if (this.ceiling === null) return;
    const moved = Math.abs(mean - this.sceneMean) / Math.max(this.sceneMean, 1) > SCENE_CHANGE;
    this.sceneMoved = moved ? this.sceneMoved + 1 : 0;
    if (this.sceneMoved >= READINGS_TO_STEP) { this.ceiling = null; this.sceneMean = mean; this.sceneMoved = 0; }
  }
}

// ---- driving a camera ----

/** The parts of a MediaStreamTrack used here (a test can stand in for it). */
export interface TrackLike {
  getCapabilities?(): unknown;
  getSettings(): unknown;
  applyConstraints(constraints: unknown): Promise<void>;
}

export interface TunerDeps {
  /** Write the Kinect bridge's exposure (main does it); true if the bridge's file took it. */
  kinect(value: number, reason: string): Promise<boolean>;
  /** One line per change, for Sofa's log (main writes it). Never image data. */
  log(setting: string, value: number | string, reason: string): void;
  now?: () => number;
  /**
   * Somewhere that outlives the page (localStorage), for the camera's own values while they
   * are changed: if the page crashes mid-scan, the next scan puts them back first.
   */
  store?: OriginalsStore;
}

export interface OriginalsStore {
  load(): unknown;
  save(values: Record<string, number | string>): void;
  clear(): void;
}

/** The settings tuned here, each with the kind of value it takes. */
const NUMBER_KEYS = new Set<string>(['exposureCompensation', 'exposureTime', 'brightness', 'zoom']);
const MODES: Record<string, Set<string>> = {
  exposureMode: new Set(['none', 'manual', 'single-shot', 'continuous']),
  focusMode: new Set(['none', 'manual', 'single-shot', 'continuous']),
};

/** Kept values from storage, cleaned: only the settings tuned here, each its own kind (a number, or a known mode). */
export function cleanOriginals(raw: unknown): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (NUMBER_KEYS.has(k)) { if (typeof v === 'number' && Number.isFinite(v)) out[k] = v; }
    else if (k in MODES) { if (typeof v === 'string' && MODES[k]!.has(v)) out[k] = v; }
  }
  return out;
}

export interface Tuner {
  /** What is being tuned: 'exposureTime', 'kinect'... or 'none'. */
  readonly exposure: ExposureSetting | 'none';
  /** The camera zooms itself: the preview then shows the picture as it is. */
  readonly hardwareZoom: boolean;
  setZoom(level: number): Promise<void>;
  observe(stats: SquareStats): void;
  /** Puts back everything changed. Safe to call more than once. */
  restore(): Promise<void>;
}

const apply = (track: TrackLike, set: Record<string, unknown>) => track.applyConstraints({ advanced: [set] });

/** Start tuning a camera that has just opened. Never throws: a camera that refuses is left alone. */
export async function startTuning(track: TrackLike, deps: TunerDeps): Promise<Tuner> {
  const now = deps.now ?? (() => performance.now());
  let caps: CameraCapabilities = {};
  try { caps = (track.getCapabilities?.() ?? {}) as CameraCapabilities; } catch { caps = {}; }
  let settings = (track.getSettings() ?? {}) as CameraSettings;
  // A scan that never put the camera back (the page crashed): do that first, and treat those
  // values as the camera's own.
  const leftover = cleanOriginals(deps.store?.load());
  if (Object.keys(leftover).length) {
    const ok = await apply(track, leftover).then(() => true, () => false);
    if (ok) { deps.log('settings', 'restored', 'previous scan'); settings = { ...settings, ...leftover } as CameraSettings; }
    deps.store?.clear();
  }
  const plan = planTuning(caps, settings);
  /** The camera's own values for everything about to be changed, captured first and kept safe. */
  const original: Record<string, number | string> = {};
  const remember = (...keys: (keyof CameraSettings)[]) => {
    let added = false;
    for (const k of keys) if (!(k in original) && settings[k] !== undefined) { original[k] = settings[k]!; added = true; }
    if (added) deps.store?.save({ ...original });
  };

  if (plan.focus && settings.focusMode !== 'continuous') {
    remember('focusMode');
    await apply(track, { focusMode: 'continuous' }).then(() => deps.log('focusMode', 'continuous', 'autofocus'), () => undefined);
  }

  let loop: ExposureLoop | null = null;
  let kinect = false;
  if (plan.exposure) loop = new ExposureLoop(plan.exposure, now());
  else if (await deps.kinect(KINECT_SCAN_START, 'scanning').catch(() => false)) { kinect = true; loop = new ExposureLoop(KINECT_KNOB, now()); }

  let applying = false;
  let restored = false;
  return {
    exposure: loop?.knob.setting ?? 'none',
    hardwareZoom: !!plan.zoom,
    async setZoom(level) {
      if (!plan.zoom || restored) return;
      remember('zoom');
      const value = plan.zoom.value(level);
      await apply(track, { zoom: value }).then(() => deps.log('zoom', value, `${level}×`), () => undefined);
    },
    observe(stats) {
      if (!loop || applying || restored) return;
      const change = loop.next(stats, now());
      if (!change) return;
      const knob = loop.knob;
      applying = true;
      const done = () => { applying = false; };
      if (kinect) { void deps.kinect(change.value, change.reason).catch(() => false).finally(done); return; }
      remember(knob.setting as keyof CameraSettings);
      const set: Record<string, unknown> = { [knob.setting]: change.value };
      if (knob.setting === 'exposureTime') { remember('exposureMode'); set.exposureMode = 'manual'; }
      void apply(track, set).then(
        () => deps.log(knob.setting, change.value, change.reason),
        () => { loop = null; }, // the camera refused: stop adjusting it
      ).finally(done);
    },
    async restore() {
      if (restored) return;
      restored = true;
      // The Kinect file is put back by main when scanning stops (to what it held before).
      if (Object.keys(original).length) {
        const ok = await apply(track, original).then(() => true, () => false);
        if (ok) { deps.log('settings', 'restored', 'scan ended'); deps.store?.clear(); }
      }
    },
  };
}
