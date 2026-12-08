import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KinectExposure, KINECT_EXPOSURE_FILE, NORMAL_EXPOSURE, SCAN_EXPOSURE, type ExposureFs } from '../src/main/kinect-exposure';

/** A stand-in file system: the bridge's file may be there or not, and writes may fail. */
function fakeFs(present = true, failing = false) {
  const writes: string[] = [];
  const fs: ExposureFs & { present: boolean; failing: boolean } = {
    present, failing,
    exists: () => fs.present,
    write: (_path, text) => { if (fs.failing) throw new Error('EACCES'); writes.push(text); },
  };
  return { fs, writes };
}

describe('Kinect exposure while scanning', () => {
  it('turns the exposure down while scanning and back to normal after', () => {
    expect(SCAN_EXPOSURE).toBe(-1.5);
    expect(NORMAL_EXPOSURE).toBe(0);
    expect(KINECT_EXPOSURE_FILE).toBe('/run/kinect-webcam/exposure');
    const { fs, writes } = fakeFs();
    const exposure = new KinectExposure({ fs, log: () => undefined });
    exposure.setScanning(true);
    exposure.setScanning(true); // already set: not written again
    exposure.setScanning(false);
    expect(writes).toEqual(['-1.5\n', '0\n']);
  });

  it('restores normal exposure on quit or a crash, once, and only if it changed it', () => {
    const { fs, writes } = fakeFs();
    const exposure = new KinectExposure({ fs, log: () => undefined });
    exposure.restore(); // never touched: leaves the bridge alone
    expect(writes).toEqual([]);
    exposure.setScanning(true);
    exposure.restore(); // e.g. Sofa quitting while the scanner is open
    exposure.restore();
    exposure.setScanning(false);
    expect(writes).toEqual(['-1.5\n', '0\n']);
  });

  it('does nothing when the bridge has no control file, and says so once', () => {
    const { fs, writes } = fakeFs(false);
    const log: string[] = [];
    const exposure = new KinectExposure({ fs, log: (l) => log.push(l) });
    exposure.setScanning(true);
    exposure.setScanning(false);
    exposure.setScanning(true);
    exposure.restore();
    expect(writes).toEqual([]);
    expect(log).toHaveLength(1);
    expect(log[0]).toContain('not found');
  });

  it('carries on when a write fails, logs it once, and retries the restore later', () => {
    const { fs, writes } = fakeFs();
    const log: string[] = [];
    const exposure = new KinectExposure({ fs, log: (l) => log.push(l) });
    exposure.setScanning(true);
    fs.failing = true;
    expect(() => exposure.setScanning(false)).not.toThrow();
    expect(() => exposure.restore()).not.toThrow();
    expect(log).toHaveLength(1);
    expect(log[0]).toContain('could not write');
    fs.failing = false;
    exposure.restore(); // on quit: the earlier failed restore is tried again
    expect(writes).toEqual(['-1.5\n', '0\n']);
  });

  it('writes nothing in demo mode', () => {
    const { fs, writes } = fakeFs();
    const exposure = new KinectExposure({ fs, enabled: false, log: () => undefined });
    exposure.setScanning(true);
    exposure.restore();
    expect(writes).toEqual([]);
  });
});

describe('Kinect exposure on a real file', () => {
  let dir = '';
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  it('writes into the bridge’s file and never creates one', () => {
    dir = mkdtempSync(join(tmpdir(), 'sofa-exposure-'));
    const missing = join(dir, 'missing');
    new KinectExposure({ path: missing, log: () => undefined }).setScanning(true);
    expect(existsSync(missing)).toBe(false);

    const file = join(dir, 'exposure');
    writeFileSync(file, '0.25\n');
    const exposure = new KinectExposure({ path: file, log: () => undefined });
    exposure.setScanning(true);
    expect(readFileSync(file, 'utf8')).toBe('-1.5\n');
    exposure.setScanning(false);
    expect(readFileSync(file, 'utf8')).toBe('0\n');
  });
});
