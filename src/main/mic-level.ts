/**
 * How loud the "Hey Nodie" microphone is, for the dot's glow: one number, 0–1, from the PCM that
 * is already on its way to her (16 kHz mono s16le, echo-cancelled). Nothing else leaves here:
 * no samples are kept between chunks (bar one odd byte of a split sample), stored or logged.
 *
 * - Per chunk: RMS in dBFS. Below the gate (hum, what is left of the TV after echo cancelling)
 *   is 0; from the gate up to FULL it rises evenly in dB to 1.
 * - Smoothed like a meter: quick to rise (attack), slower to fall (release), timed by the audio
 *   itself (samples / 16 kHz), so it reads the same however the chunks arrive.
 * - Sent on at most LEVEL_SEND_HZ a second, and only when it moved by LEVEL_STEP (or reached 0).
 */
export const MIC_SAMPLE_RATE = 16_000;
/** Quieter than this is silence to the dot. */
export const NOISE_GATE_DBFS = -50;
/** This loud or louder is a full glow: a raised voice across the room. */
export const FULL_DBFS = -20;
export const ATTACK_MS = 80;
export const RELEASE_MS = 300;
/** At most this many levels a second to the dot's window. */
export const LEVEL_SEND_HZ = 15;
/** A change smaller than this is not worth a message. */
export const LEVEL_STEP = 0.02;

/** RMS of s16le samples, in dBFS (full scale 32768). Silence is -Infinity. */
export function rmsDbfs(pcm: Buffer | Uint8Array, start = 0): number {
  const samples = Math.floor((pcm.length - start) / 2);
  if (samples <= 0) return -Infinity;
  const view = new DataView(pcm.buffer, pcm.byteOffset + start, samples * 2);
  let sum = 0;
  for (let i = 0; i < samples; i++) {
    const s = view.getInt16(i * 2, true) / 32768;
    sum += s * s;
  }
  const rms = Math.sqrt(sum / samples);
  return rms > 0 ? 20 * Math.log10(rms) : -Infinity;
}

/** dBFS to 0–1: 0 at or under the gate, rising evenly in dB to 1 at FULL_DBFS. */
export function levelFromDbfs(db: number): number {
  if (!Number.isFinite(db) || db <= NOISE_GATE_DBFS) return 0;
  return Math.min(1, (db - NOISE_GATE_DBFS) / (FULL_DBFS - NOISE_GATE_DBFS));
}

/** The smoothed level of a stream of chunks. One per microphone opening. */
export class MicLevel {
  private value = 0;
  /** The first byte of a sample split between two chunks. */
  private carry: number | null = null;

  get level(): number { return this.value; }

  /** One chunk in: the level after it. */
  push(pcm: Buffer): number {
    let bytes = pcm;
    if (this.carry !== null && pcm.length > 0) {
      bytes = Buffer.concat([Buffer.of(this.carry), pcm]);
      this.carry = null;
    }
    const samples = Math.floor(bytes.length / 2);
    if (bytes.length % 2) this.carry = bytes[bytes.length - 1]!;
    if (!samples) return this.value;
    const target = levelFromDbfs(rmsDbfs(bytes.subarray(0, samples * 2)));
    const ms = (samples / MIC_SAMPLE_RATE) * 1000;
    const tau = target > this.value ? ATTACK_MS : RELEASE_MS;
    this.value += (target - this.value) * (1 - Math.exp(-ms / tau));
    if (this.value < 1e-3) this.value = 0;
    return this.value;
  }
}

/** Lets a level through at most LEVEL_SEND_HZ a second, and only when it changed enough. */
export class LevelThrottle {
  /** The dot is shown at rest (index.ts), so silence needs no message. */
  private sent = 0;
  private at = -Infinity;

  /** The level to send now, or null to send nothing. `now` in ms. */
  offer(level: number, now: number): number | null {
    if (now - this.at < 1000 / LEVEL_SEND_HZ) return null;
    const last = this.sent;
    // Settling back to rest always goes, however small the last step.
    if (Math.abs(level - last) < LEVEL_STEP && !(level === 0 && last !== 0)) return null;
    const rounded = Math.round(level * 100) / 100;
    this.sent = level;
    this.at = now;
    return rounded;
  }
}
