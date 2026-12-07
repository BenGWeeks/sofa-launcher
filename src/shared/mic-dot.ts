/**
 * The "Hey Nodie" dot's window is the dot plus this much room on each side (a fraction of the
 * dot's diameter), so the glow that follows the microphone's loudness is never cut off.
 * micDotBounds sizes the window with it; MicDot.svelte draws the dot inside with it.
 */
export const MIC_DOT_GLOW = 0.4;

/**
 * Where the microphone dot sits: the top-left corner of Home's screen, a fiftieth of its width
 * across. Clear of Home's header, of the muted badge and of the voice bar. The window is larger
 * than the dot by MIC_DOT_GLOW on each side, centred on the same spot, for its glow.
 */
export function micDotBounds(screen: { x: number; y: number; width: number; height: number }): { x: number; y: number; width: number; height: number } {
  const dot = Math.max(16, Math.round(screen.width * 0.02));
  const margin = Math.round(screen.width * 0.008);
  const pad = Math.round(dot * MIC_DOT_GLOW);
  const size = dot + 2 * pad;
  // On a small screen the room can be more than the margin: kept on the screen.
  return { x: screen.x + Math.max(0, margin - pad), y: screen.y + Math.max(0, margin - pad), width: size, height: size };
}
