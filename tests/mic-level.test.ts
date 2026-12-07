import { describe, expect, it } from 'vitest';
import {
  ATTACK_MS, FULL_DBFS, LEVEL_SEND_HZ, LEVEL_STEP, LevelThrottle, levelFromDbfs, MIC_SAMPLE_RATE, MicLevel, NOISE_GATE_DBFS, RELEASE_MS, rmsDbfs,
} from '../src/main/mic-level';
import { tone } from './pcm-tone';

describe('loudness of a chunk', () => {
  it('is RMS in dBFS', () => {
    expect(rmsDbfs(tone(-20, 20))).toBeCloseTo(-20, 1);
    expect(rmsDbfs(tone(-40, 20))).toBeCloseTo(-40, 1);
    expect(rmsDbfs(Buffer.alloc(640))).toBe(-Infinity);
    expect(rmsDbfs(Buffer.alloc(1))).toBe(-Infinity);
  });
  it('is 0 at or under the noise gate, rises evenly in dB, and is 1 from FULL up', () => {
    expect(NOISE_GATE_DBFS).toBe(-50);
    expect(levelFromDbfs(-Infinity)).toBe(0);
    expect(levelFromDbfs(-70)).toBe(0);
    expect(levelFromDbfs(NOISE_GATE_DBFS)).toBe(0);
    expect(levelFromDbfs((NOISE_GATE_DBFS + FULL_DBFS) / 2)).toBeCloseTo(0.5);
    expect(levelFromDbfs(FULL_DBFS)).toBe(1);
    expect(levelFromDbfs(0)).toBe(1);
    expect(levelFromDbfs(Number.NaN)).toBe(0);
  });
});

describe('the smoothed level', () => {
  it('hum and residual echo under the gate never move it', () => {
    const meter = new MicLevel();
    for (let i = 0; i < 50; i++) expect(meter.push(tone(NOISE_GATE_DBFS - 3, 20))).toBe(0);
  });
  it('rises quickly (attack ~80 ms) and falls slowly (release ~300 ms), timed by the audio', () => {
    const meter = new MicLevel();
    expect(meter.push(tone(FULL_DBFS, ATTACK_MS))).toBeCloseTo(1 - Math.exp(-1), 3);
    for (let i = 0; i < 40; i++) meter.push(tone(FULL_DBFS, 20));
    expect(meter.level).toBeCloseTo(1, 3);
    expect(meter.push(Buffer.alloc(((MIC_SAMPLE_RATE * RELEASE_MS) / 1000) * 2))).toBeCloseTo(Math.exp(-1), 3);
    // The same audio in small chunks comes to the same.
    const chunked = new MicLevel();
    for (let i = 0; i < 4; i++) chunked.push(tone(FULL_DBFS, ATTACK_MS / 4));
    expect(chunked.level).toBeCloseTo(1 - Math.exp(-1), 3);
  });
  it('falls back to exactly 0 in silence', () => {
    const meter = new MicLevel();
    meter.push(tone(-25, 200));
    for (let i = 0; i < 200; i++) meter.push(Buffer.alloc(640));
    expect(meter.level).toBe(0);
  });
  it('a sample split between chunks is put back together', () => {
    const whole = tone(-30, 20);
    const meter = new MicLevel();
    meter.push(whole.subarray(0, 301));
    meter.push(whole.subarray(301));
    const reference = new MicLevel();
    reference.push(whole.subarray(0, 300));
    reference.push(whole.subarray(300));
    expect(meter.level).toBeCloseTo(reference.level, 6);
  });
});

describe('throttling', () => {
  const gap = 1000 / LEVEL_SEND_HZ;
  it('at most 15 a second', () => {
    const throttle = new LevelThrottle();
    expect(throttle.offer(0.5, 0)).toBe(0.5);
    expect(throttle.offer(0.9, gap - 1)).toBeNull();
    expect(throttle.offer(0.9, gap)).toBe(0.9);
    let sent = 0;
    for (let t = 1000; t < 2000; t += 10) if (throttle.offer((t % 200) / 200, t) !== null) sent++;
    expect(sent).toBeLessThanOrEqual(LEVEL_SEND_HZ);
    expect(sent).toBeGreaterThan(10);
  });
  it('only when it moved meaningfully, and always back to rest', () => {
    const throttle = new LevelThrottle();
    expect(throttle.offer(0, 0)).toBeNull(); // the dot is shown at rest
    expect(throttle.offer(LEVEL_STEP / 2, 100)).toBeNull();
    expect(throttle.offer(0.3, 200)).toBe(0.3);
    expect(throttle.offer(0.3 + LEVEL_STEP / 2, 300)).toBeNull();
    expect(throttle.offer(0.01, 400)).toBe(0.01);
    expect(throttle.offer(0, 500)).toBe(0);
    expect(throttle.offer(0, 600)).toBeNull();
  });
  it('sends a rounded number, nothing else', () => {
    expect(new LevelThrottle().offer(0.123456, 0)).toBe(0.12);
  });
});
