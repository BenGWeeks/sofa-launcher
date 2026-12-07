import { expect, it } from 'vitest';
import { voiceSpectrum, VOICE_BINS } from '../src/renderer/src/lib/voice-ring';

const mean = (data: Uint8Array) => data.reduce((sum, value) => sum + value, 0) / data.length / 255;

it('is silent in silence, so the ring fades out', () => {
  for (const quiet of [0, 0.003, -1, NaN, Infinity]) expect(mean(voiceSpectrum(new Uint8Array(VOICE_BINS), quiet, 1234)), String(quiet)).toBe(0);
});

it('grows with the voice, strongest in the low bins, and stays in range', () => {
  const soft = voiceSpectrum(new Uint8Array(VOICE_BINS), 0.05, 500);
  const loud = voiceSpectrum(new Uint8Array(VOICE_BINS), 0.5, 500);
  expect(mean(soft)).toBeGreaterThan(0.02); // enough for the ring to show
  expect(mean(loud)).toBeGreaterThan(mean(soft));
  expect(mean(loud.subarray(0, 16))).toBeGreaterThan(mean(loud.subarray(48)));
  expect(Math.max(...voiceSpectrum(new Uint8Array(VOICE_BINS), 5, 500))).toBeLessThanOrEqual(255);
});

it('moves while the loudness holds steady', () => {
  expect([...voiceSpectrum(new Uint8Array(VOICE_BINS), 0.3, 0)]).not.toEqual([...voiceSpectrum(new Uint8Array(VOICE_BINS), 0.3, 400)]);
});
