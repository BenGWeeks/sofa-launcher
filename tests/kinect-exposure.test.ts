import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cameraChangeLine, KinectExposure, KINECT_EXPOSURE_FILE, NORMAL_EXPOSURE, parseCameraChange, SCAN_EXPOSURE, type ExposureFs } from '../src/main/kinect-exposure';

/** A stand-in file system: the bridge's file may be there or not, and writes may fail. */
function fakeFs(present = true, failing = false, held = '0\n') {
  const writes: string[] = [];
  const fs: ExposureFs & { present: boolean; failing: boolean } = {
    present, failing,
    exists: () => fs.present,
    read: () => held,
    write: (_path, text) => { if (fs.failing) throw new Error('EACCES'); writes.push(text); },
  };
  return { fs, writes };
}

describe('Kinect exposure while scanning', () => {
  it('sets the exposure only while scanning, and back to normal after', () => {
    expect(SCAN_EXPOSURE).toBe(-1.5);
    expect(NORMAL_EXPOSURE).toBe(0);
    expect(KINECT_EXPOSURE_FILE).toBe('/run/kinect-webcam/exposure');
    const { fs, writes } = fakeFs();
    const exposure = new KinectExposure({ fs, log: () => undefined });
    expect(exposure.set(-1.5)).toBe(false); // not scanning: refused
    exposure.setScanning(true);
    expect(exposure.set(-1.5)).toBe(true);
    expect(exposure.set(-1.5)).toBe(true); // already set: not written again
    expect(exposure.set(-1)).toBe(true);
    exposure.setScanning(false);
    expect(exposure.set(-1)).toBe(false);
    expect(writes).toEqual(['-1.5\n', '-1\n', '0\n']);
  });

  it('puts back what the file held before the scan, not just 0', () => {
    const { fs, writes } = fakeFs(true, false, '0.5\n');
    const exposure = new KinectExposure({ fs, log: () => undefined });
    exposure.setScanning(true);
    exposure.set(-1.5);
    exposure.set(-2);
    exposure.setScanning(false);
    expect(writes).toEqual(['-1.5\n', '-2\n', '0.5\n']);
    const junk = fakeFs(true, false, 'garbage');
    const other = new KinectExposure({ fs: junk.fs, log: () => undefined });
    other.setScanning(true);
    other.set(-1);
    other.setScanning(false);
    expect(junk.writes).toEqual(['-1\n', '0\n']); // unreadable: back to normal
  });

  it('refuses values out of range or not numbers', () => {
    const { fs, writes } = fakeFs();
    const exposure = new KinectExposure({ fs, log: () => undefined });
    exposure.setScanning(true);
    for (const v of [-2.5, 3, Number.NaN, Number.POSITIVE_INFINITY]) expect(exposure.set(v)).toBe(false);
    expect(writes).toEqual([]);
  });

  it('restores normal exposure on quit or a crash, once, and only if it changed it', () => {
    const { fs, writes } = fakeFs();
    const exposure = new KinectExposure({ fs, log: () => undefined });
    exposure.restore(); // never touched: leaves the bridge alone
    expect(writes).toEqual([]);
    exposure.setScanning(true);
    exposure.set(-1.5);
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
    expect(exposure.set(-1.5)).toBe(false);
    expect(exposure.set(-1)).toBe(false);
    exposure.setScanning(false);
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
    exposure.set(-1.5);
    fs.failing = true;
    expect(exposure.set(-1)).toBe(false);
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
    expect(exposure.set(-1.5)).toBe(false);
    exposure.restore();
    expect(writes).toEqual([]);
  });
});

describe('camera changes from the scan screen', () => {
  it('accepts a known setting, a number or short words, and a short reason', () => {
    expect(parseCameraChange({ setting: 'kinect', value: -1, reason: 'saturated 23%' })).toEqual({ setting: 'kinect', value: -1, reason: 'saturated 23%' });
    expect(parseCameraChange({ setting: 'focusMode', value: 'continuous', reason: 'autofocus' })).not.toBeNull();
    expect(parseCameraChange({ setting: 'zoom', value: 200, reason: '2×' })).not.toBeNull();
  });

  it('refuses anything else', () => {
    for (const bad of [null, 'kinect', {}, { setting: 'rm', value: 1, reason: 'x' }, { setting: 'kinect', value: 'dark', reason: 'x' },
      { setting: 'zoom', value: Number.NaN, reason: 'x' }, { setting: 'zoom', value: 1, reason: 'x'.repeat(41) },
      { setting: 'zoom', value: 1, reason: 'line\nbreak' }, { setting: 'zoom', value: 'data:image/png;base64,AAAA', reason: 'x' }]) {
      expect(parseCameraChange(bad)).toBeNull();
    }
  });

  it('logs one plain line per change', () => {
    expect(cameraChangeLine({ setting: 'kinect', value: -1, reason: 'saturated 23%' })).toBe('Piggy camera: exposure -1 (saturated 23%)');
    expect(cameraChangeLine({ setting: 'exposureTime', value: 120, reason: 'dark, mean 41' })).toBe('Piggy camera: exposureTime 120 (dark, mean 41)');
  });
});

describe('Kinect exposure on a real file', () => {
  let dir = '';
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  it('writes into the bridge’s file and never creates one', () => {
    dir = mkdtempSync(join(tmpdir(), 'sofa-exposure-'));
    const missing = join(dir, 'missing');
    const none = new KinectExposure({ path: missing, log: () => undefined });
    none.setScanning(true);
    none.set(-1.5);
    expect(existsSync(missing)).toBe(false);

    const file = join(dir, 'exposure');
    writeFileSync(file, '0.25\n');
    const exposure = new KinectExposure({ path: file, log: () => undefined });
    exposure.setScanning(true);
    exposure.set(-1.5);
    expect(readFileSync(file, 'utf8')).toBe('-1.5\n');
    exposure.setScanning(false);
    expect(readFileSync(file, 'utf8')).toBe('0.25\n'); // what it held before
  });

  it('does not follow a symlink, so nothing else is read, emptied or written', () => {
    dir = mkdtempSync(join(tmpdir(), 'sofa-exposure-'));
    const victim = join(dir, 'victim');
    writeFileSync(victim, 'precious\n');
    const link = join(dir, 'exposure');
    symlinkSync(victim, link);
    const log: string[] = [];
    const exposure = new KinectExposure({ path: link, log: (l) => log.push(l) });
    exposure.setScanning(true);
    expect(exposure.set(-1.5)).toBe(false);
    exposure.setScanning(false);
    expect(readFileSync(victim, 'utf8')).toBe('precious\n');
    expect(log).toHaveLength(1);
  });

  it('refuses something that is not an ordinary file', () => {
    dir = mkdtempSync(join(tmpdir(), 'sofa-exposure-'));
    const exposure = new KinectExposure({ path: dir, log: () => undefined }); // a directory
    exposure.setScanning(true);
    expect(exposure.set(-1.5)).toBe(false);
  });
});
