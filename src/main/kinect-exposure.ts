/**
 * The Kinect webcam bridge's exposure control: a file holding a number from -2 to 2 (0 is
 * normal) that the bridge reads about once a second. While Lightning Piggy's scanner has the
 * camera on, Sofa turns the exposure down so a bright phone screen in a dark room doesn't
 * blow out; on every way out of scanning (and when Sofa quits or the screen crashes) it puts
 * it back to normal.
 *
 * Sofa only ever writes to a file the bridge has made: it never creates it. A missing file
 * (no Kinect bridge on this PC) or a failed write changes nothing, and is logged only once.
 */
import { closeSync, existsSync, ftruncateSync, openSync, writeSync } from 'node:fs';

export const KINECT_EXPOSURE_FILE = '/run/kinect-webcam/exposure';
/** Exposure while scanning a QR code: darker, so the phone screen's code keeps its contrast. */
export const SCAN_EXPOSURE = -1.5;
export const NORMAL_EXPOSURE = 0;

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
  /** What Sofa last wrote (null: nothing yet, so it hasn't touched the bridge). */
  private written: number | null = null;
  private logged = false;

  constructor(options: KinectExposureOptions = {}) {
    this.path = options.path ?? KINECT_EXPOSURE_FILE;
    this.fs = options.fs ?? realFs;
    this.log = options.log ?? ((line) => console.log(line));
    this.enabled = options.enabled ?? true;
  }

  /** The scanner's camera is on (darker) or off (normal). */
  setScanning(scanning: boolean): void {
    if (scanning) this.write(SCAN_EXPOSURE);
    else this.restore();
  }

  /** Back to normal, if Sofa changed it. Safe to call any number of times (quit, crash...). */
  restore(): void {
    if (this.written !== null && this.written !== NORMAL_EXPOSURE) this.write(NORMAL_EXPOSURE);
  }

  private write(value: number): void {
    if (!this.enabled || this.written === value) return;
    try {
      if (!this.fs.exists(this.path)) { this.once(`Kinect exposure: ${this.path} not found, leaving the camera's exposure alone`); return; }
      this.fs.write(this.path, `${value}\n`);
      this.written = value;
    } catch (e) {
      this.once(`Kinect exposure: could not write ${this.path} (${(e as Error)?.message ?? e})`);
    }
  }

  private once(line: string): void {
    if (this.logged) return;
    this.logged = true;
    this.log(line);
  }
}
