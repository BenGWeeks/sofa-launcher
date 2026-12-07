import { MIC_SAMPLE_RATE } from '../src/main/mic-level';

/** Made-up microphone audio for tests: a square wave at this loudness (its RMS is its amplitude), s16le mono at 16 kHz. */
export function tone(dbfs: number, ms: number): Buffer {
  const samples = Math.round((MIC_SAMPLE_RATE * ms) / 1000);
  const amplitude = Math.round(32768 * 10 ** (dbfs / 20));
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) pcm.writeInt16LE(Math.min(32767, i % 2 ? amplitude : -amplitude), i * 2);
  return pcm;
}
