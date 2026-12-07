<script lang="ts">
  // "Hey Nodie" has the microphone open: a small dot in the corner, in its own window over Home
  // and over apps (never focused, clicks pass through). Sized from that window, not from the
  // screen: the window has MIC_DOT_GLOW of room round the dot for a soft orange glow, Nod.ie's
  // colour, that grows gently with how loud the microphone is (0–1, sent by main, at most 15
  // times a second). Only that one number comes here, never sound. Under reduced motion the dot
  // stays still. `level` set: a fixed loudness for the docs screenshots, with nothing listened to.
  import { onMount } from 'svelte';
  import type { ToastApi } from '@shared/types';
  import { MIC_DOT_GLOW } from '@shared/mic-dot';

  let { level: fixed }: { level?: number } = $props();

  const reduceMotion = (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false) || document.documentElement.dataset.motion === 'reduce';
  let heard = $state(0);
  const level = $derived(reduceMotion ? 0 : Math.max(0, Math.min(1, fixed ?? heard)));

  onMount(() => {
    if (fixed !== undefined) return;
    return (window.sofa as unknown as ToastApi).onMicLevel((value) => { heard = Number.isFinite(value) ? value : 0; });
  });
</script>

<div class="wrap" style:--dot="{100 / (1 + 2 * MIC_DOT_GLOW)}%" style:--level={level}>
  <div class="glow" aria-hidden="true"></div>
  <div class="mic" role="status" aria-label="Microphone listening for Hey Nodie">
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 4a2.6 2.6 0 0 0-2.6 2.6v4.8a2.6 2.6 0 0 0 5.2 0V6.6A2.6 2.6 0 0 0 12 4z" fill="currentColor" stroke="none" />
      <path d="M7 11.2a5 5 0 0 0 10 0M12 16.2V20" />
    </svg>
  </div>
</div>

<style>
  .wrap { position: absolute; inset: 0; display: grid; place-items: center; pointer-events: none; }
  /* Both the dot's size, centred; transforms only, so nothing is laid out again as it moves. */
  .glow, .mic { grid-area: 1 / 1; width: var(--dot); aspect-ratio: 1; border-radius: 50%; }
  /* At full loudness the glow reaches 1.75 × the dot's radius: inside the window's 1.8. */
  .glow { background: radial-gradient(circle closest-side, rgba(247, 147, 26, 0.6) 55%, rgba(247, 147, 26, 0.25) 78%, rgba(247, 147, 26, 0) 100%);
          opacity: calc(var(--level) * 0.9); transform: scale(calc(1 + var(--level) * 0.75));
          transition: transform 90ms linear, opacity 90ms linear; }
  .mic { display: grid; place-items: center; color: #f7931a; background: rgba(14, 18, 28, 0.82);
         box-shadow: inset 0 0 0 1px rgba(247, 147, 26, calc(0.6 + var(--level) * 0.4));
         transform: scale(calc(1 + var(--level) * 0.06)); transition: transform 90ms linear; }
  .mic svg { width: 68%; height: 68%; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; }
</style>
