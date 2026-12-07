/**
 * The voice bar's ring is Nod.ie's own, which draws a sound's spectrum. Sofa is told only how
 * loud the voice is (0–1, about 30 times a second), so this makes the spectrum her ring expects
 * from that one number: strongest in the low bins and falling away like a voice, with a ripple
 * that moves so the ring is alive while the loudness holds steady. Silence is all zeros, which
 * is what lets the ring fade out.
 */
export const VOICE_BINS = 64;
/** Below this the room is taken to be quiet. */
const QUIET = 0.004;

export function voiceSpectrum(out: Uint8Array, loudness: number, nowMs: number): Uint8Array {
  // Speech is quiet on a 0–1 scale: the square root lifts it so ordinary talking fills the ring.
  const drive = Number.isFinite(loudness) && loudness > QUIET ? Math.min(1, Math.sqrt(loudness) * 1.25) : 0;
  const phase = nowMs / 180;
  for (let i = 0; i < out.length; i++) {
    const f = i / out.length;
    const shape = 1.25 * Math.exp(-f * 1.3) * (0.75 + 0.25 * Math.sin(i * 1.7 + phase)) + 0.08 * Math.sin(i * 0.6 + phase * 0.7);
    out[i] = Math.round(255 * Math.max(0, Math.min(1, drive * shape)));
  }
  return out;
}
