/**
 * The Kinect webcam bridge's exposure control: a file holding a number from -2 to 2 (0 is
 * normal) that the bridge reads about once a second. While Lightning Piggy's scanner has the
 * camera on, the scan screen's tuning loop sets it (starting darker, so a bright phone screen
 * in a dark room doesn't blow out); on every way out of scanning, and when Sofa quits or the
 * screen crashes, it goes back to what it was before.
 *
 * Sofa only ever writes to a file the bridge has made: it never creates it. A missing file
 * (no Kinect bridge on this PC) or a failed write changes nothing, and is logged only once.
 *
 * Also here: checking the scan screen's camera-change messages, which main logs.
 */
import { closeSync, constants, existsSync, fstatSync, ftruncateSync, openSync, readSync, writeSync } from 'node:fs';

export const KINECT_EXPOSURE_FILE = '/run/kinect-webcam/exposure';
/** Where scanning starts: darker, so the phone screen's code keeps its contrast. */
export const SCAN_EXPOSURE = -1.5;
export const NORMAL_EXPOSURE = 0;
export const EXPOSURE_MIN = -2;
export const EXPOSURE_MAX = 2;

export interface ExposureFs {
  exists(path: string): boolean;
  read(path: string): string;
  write(path: string, text: string): void;
}

/**
 * Opens the bridge's file only as itself: never creating it (no O_CREAT), never through a
 * symlink (O_NOFOLLOW), never waiting on a pipe (O_NONBLOCK), and only if it is an ordinary
 * file. Closed again whatever happens.
 */
function withFile<T>(path: string, flags: number, use: (fd: number) => T): T {
  const fd = openSync(path, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error('not an ordinary file');
    return use(fd);
  } finally { closeSync(fd); }
}

const realFs: ExposureFs = {
  exists: (path) => existsSync(path),
  read: (path) => withFile(path, constants.O_RDONLY, (fd) => {
    const buf = Buffer.alloc(64);
    return buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, 0));
  }),
  // Emptied first: a shorter number must not leave the end of a longer one behind.
  write: (path, text) => withFile(path, constants.O_WRONLY, (fd) => { ftruncateSync(fd, 0); writeSync(fd, text, 0); }),
};

export interface KinectExposureOptions {
  path?: string;
  fs?: ExposureFs;
  log?: (line: string) => void;
  /** Off in demo mode: nothing is written. */
  enabled?: boolean;
}

const inRange = (v: number) => Number.isFinite(v) && v >= EXPOSURE_MIN && v <= EXPOSURE_MAX;

export class KinectExposure {
  private readonly path: string;
  private readonly fs: ExposureFs;
  private readonly log: (line: string) => void;
  private readonly enabled: boolean;
  private scanning = false;
  /** What Sofa last wrote (null: nothing yet). */
  private written: number | null = null;
  /** What the file held before this scan changed it (null: not changed it), put back after. */
  private before: number | null = null;
  private logged = false;

  constructor(options: KinectExposureOptions = {}) {
    this.path = options.path ?? KINECT_EXPOSURE_FILE;
    this.fs = options.fs ?? realFs;
    this.log = options.log ?? ((line) => console.log(line));
    this.enabled = options.enabled ?? true;
  }

  /** The scanner's camera is on (exposure may be set) or off (back as it was). */
  setScanning(scanning: boolean): void {
    this.scanning = scanning;
    if (!scanning) this.restore();
  }

  /**
   * Set the exposure while scanning: true if the bridge's file took it. Out-of-range or
   * non-numbers are refused; so is anything while not scanning. The first change of a scan
   * reads what the file held, to put it back afterwards.
   */
  set(value: number): boolean {
    if (!this.scanning || !inRange(value) || !this.enabled) return false;
    if (this.before === null) {
      try {
        if (!this.fs.exists(this.path)) { this.once(`Kinect exposure: ${this.path} not found, leaving the camera's exposure alone`); return false; }
        const held = Number.parseFloat(this.fs.read(this.path));
        this.before = inRange(held) ? held : NORMAL_EXPOSURE;
        this.written = this.before;
      } catch (e) {
        this.once(`Kinect exposure: could not read ${this.path} (${(e as Error)?.message ?? e})`);
        return false;
      }
    }
    return this.write(Math.round(value * 100) / 100);
  }

  /** Back to what the file held before the scan, if Sofa changed it. Safe to call again (quit, crash...). */
  restore(): void {
    if (this.before === null) return;
    if (this.written === this.before || this.write(this.before)) this.before = null;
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
