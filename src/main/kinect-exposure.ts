/**
 * The Kinect webcam bridge's exposure control: a file holding a number from -2 to 2 (0 is
 * normal) that the bridge reads about once a second. While Lightning Piggy's scanner has the
 * camera on, the scan screen's tuning loop sets it (starting darker, so a bright phone screen
 * in a dark room doesn't blow out); on every way out of scanning, and when Sofa quits or the
 * screen crashes, it goes back to normal.
 *
 * Sofa only ever writes to a file the bridge has made: it never creates it. A missing file
 * (no Kinect bridge on this PC) or a failed write changes nothing, and is logged only once.
 *
 * Also here: checking the scan screen's camera-change messages, which main logs.
 */
import { closeSync, existsSync, ftruncateSync, openSync, writeSync } from 'node:fs';

export const KINECT_EXPOSURE_FILE = '/run/kinect-webcam/exposure';
/** Where scanning starts: darker, so the phone screen's code keeps its contrast. */
export const SCAN_EXPOSURE = -1.5;
export const NORMAL_EXPOSURE = 0;
export const EXPOSURE_MIN = -2;
export const EXPOSURE_MAX = 2;

export interface ExposureFs {
  exists(path: string): boolean;
  write(path: string, text: string): void;
}

const realFs: ExposureFs = {
  exists: (path) => existsSync(path),
  // 'r+' opens an existing file only: never creates one, even if it vanishes after the check.
  // It doesn't empty the file, so that is done here (a shorter number must not leave a tail).
  write: (path, text) => {
    const fd = openSync(path, 'r+');
    try { ftruncateSync(fd, 0); writeSync(fd, text, 0); } finally { closeSync(fd); }
  },
};

export interface KinectExposureOptions {
  path?: string;
  fs?: ExposureFs;
  log?: (line: string) => void;
  /** Off in demo mode: nothing is written. */
  enabled?: boolean;
}

export class KinectExposure {
  private readonly path: string;
  private readonly fs: ExposureFs;
  private readonly log: (line: string) => void;
  private readonly enabled: boolean;
  private scanning = false;
  /** What Sofa last wrote (null: nothing yet, so it hasn't touched the bridge). */
  private written: number | null = null;
  private logged = false;

  constructor(options: KinectExposureOptions = {}) {
    this.path = options.path ?? KINECT_EXPOSURE_FILE;
    this.fs = options.fs ?? realFs;
    this.log = options.log ?? ((line) => console.log(line));
    this.enabled = options.enabled ?? true;
  }

  /** The scanner's camera is on (exposure may be set) or off (back to normal). */
  setScanning(scanning: boolean): void {
    this.scanning = scanning;
    if (!scanning) this.restore();
  }

  /**
   * Set the exposure while scanning: true if the bridge's file took it. Out-of-range or
   * non-numbers are refused; so is anything while not scanning.
   */
  set(value: number): boolean {
    if (!this.scanning || !Number.isFinite(value) || value < EXPOSURE_MIN || value > EXPOSURE_MAX) return false;
    return this.write(Math.round(value * 100) / 100);
  }

  /** Back to normal, if Sofa changed it. Safe to call any number of times (quit, crash...). */
  restore(): void {
    if (this.written !== null && this.written !== NORMAL_EXPOSURE) this.write(NORMAL_EXPOSURE);
  }

  private write(value: number): boolean {
    if (!this.enabled) return false;
    if (this.written === value) return true;
    try {
      if (!this.fs.exists(this.path)) { this.once(`Kinect exposure: ${this.path} not found, leaving the camera's exposure alone`); return false; }
      this.fs.write(this.path, `${value}\n`);
      this.written = value;
      return true;
    } catch (e) {
      this.once(`Kinect exposure: could not write ${this.path} (${(e as Error)?.message ?? e})`);
      return false;
    }
  }

  private once(line: string): void {
    if (this.logged) return;
    this.logged = true;
    this.log(line);
  }
}

/** A camera change the scan screen reports: what, to what, and why. */
export interface CameraChange { setting: string; value: number | string; reason: string }

const SETTINGS = new Set(['kinect', 'exposureCompensation', 'exposureTime', 'brightness', 'zoom', 'focusMode', 'settings']);
const WORDS = /^[a-z0-9 ,.%×()-]{1,40}$/i;

/** Checks a change from the page before it is acted on or logged; null if it isn't one. */
export function parseCameraChange(raw: unknown): CameraChange | null {
  if (!raw || typeof raw !== 'object') return null;
  const { setting, value, reason } = raw as Record<string, unknown>;
  if (typeof setting !== 'string' || !SETTINGS.has(setting)) return null;
  if (typeof reason !== 'string' || !WORDS.test(reason)) return null;
  if (typeof value === 'number' ? !Number.isFinite(value) : typeof value !== 'string' || !WORDS.test(value)) return null;
  if (setting === 'kinect' && typeof value !== 'number') return null;
  return { setting, value: value as number | string, reason };
}

/** The log line for a change, e.g. `Piggy camera: exposure -1 (saturated 23%)`. */
export function cameraChangeLine(c: CameraChange): string {
  const name = c.setting === 'kinect' ? 'exposure' : c.setting;
  return `Piggy camera: ${name} ${c.value} (${c.reason})`;
}
