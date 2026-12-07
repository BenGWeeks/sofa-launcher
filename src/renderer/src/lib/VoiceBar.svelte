<script lang="ts">
  import { onMount } from 'svelte';
  import type { VoiceBarView } from '@shared/types';
  import nodieImg from '../assets/nodie.jpg';
  import { voiceSpectrum, VOICE_BINS } from './voice-ring';

  /** `onLevel` subscribes to the loudness (0–1) the ring follows; it returns its own unsubscribe. */
  let { view, onLevel }: { view: VoiceBarView; onLevel: (cb: (level: number) => void) => () => void } = $props();
  let canvas: HTMLCanvasElement;

  const label = $derived(view.phase === 'listening' ? 'Listening' : view.phase === 'thinking' ? 'Thinking' : view.silent ? 'Nodie · not spoken' : 'Nodie');

  onMount(() => {
    let level = 0;
    const offLevel = onLevel((value) => { level = value; });
    // The ring moves only while there is a voice to follow: the room's, or hers.
    const stop = startWaveform(canvas, () => (view.phase === 'listening' || view.phase === 'speaking' ? level : 0));
    return () => { offLevel(); stop(); };
  });

  /**
   * Nod.ie's own voice ring: her renderer's startWaveform, with the sizes taken from the canvas
   * (hers are fixed at a 250 px avatar) and, because Sofa is told only how loud the voice is and
   * not its spectrum, a voice-shaped spectrum made from that loudness (voice-ring.ts). The rest
   * is hers unchanged: 120 points, the spectrum walked up and down four times round the loop,
   * two smoothing passes, the band from rim to wave filled, #f7931a, one turn in ten seconds,
   * fading out in silence.
   */
  function startWaveform(canvas: HTMLCanvasElement, loudness: () => number): () => void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return () => undefined;
    const size = Math.max(2, Math.round(canvas.getBoundingClientRect().width * (window.devicePixelRatio || 1)));
    canvas.width = size;
    canvas.height = size;

    const centerX = canvas.width / 2;
    const centerY = canvas.height / 2;
    // The avatar is two thirds of the canvas across; the wave has the rest to move in.
    const radius = size / 3;
    const scale = radius / 125; // her sizes are for a 125 px radius

    let animationId = 0;
    const POINTS = 120;
    const reach = radius * 0.46; // furthest the wave goes beyond the rim (the canvas edge is radius / 2 out)
    const reduceMotion = (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false) || document.documentElement.dataset.motion === 'reduce';
    const radii = new Float32Array(POINTS).fill(radius);
    const dataArray = new Uint8Array(VOICE_BINS);
    let alpha = 0;
    let lastFrame = performance.now();

    const rim = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      // The avatar's steady orange rim.
      ctx.shadowColor = 'rgba(247, 147, 26, 0.6)';
      ctx.shadowBlur = 8 * scale;
      ctx.strokeStyle = '#f7931a';
      ctx.lineWidth = Math.max(2, 6 * scale);
      ctx.beginPath();
      ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.shadowBlur = 0;
    };

    // Reduced motion: the rim alone, drawn once.
    if (reduceMotion) { rim(); return () => undefined; }

    const draw = () => {
      animationId = requestAnimationFrame(draw);
      const now = performance.now();
      // Frame-rate-independent easing, so the shape eases rather than jumps between frames.
      const easing = 1 - Math.exp(-Math.min(now - lastFrame, 100) / 60);
      lastFrame = now;
      voiceSpectrum(dataArray, loudness(), now);
      const bins = dataArray.length;
      let sum = 0;
      for (let i = 0; i < bins; i++) sum += dataArray[i]!;
      const level = bins ? sum / bins / 255 : 0;
      alpha += ((level > 0.02 ? 1 : 0) - alpha) * easing;

      // Radius per point, walking the spectrum up and down four times around the loop so the
      // ring stays symmetric (bass lobes at 0 and 180 degrees).
      const target = new Float32Array(POINTS);
      for (let i = 0; i < POINTS; i++) {
        const seg = Math.floor(i / 30) % 4, pos = (i % 30) / 30;
        const amp = dataArray[Math.floor((seg % 2 === 0 ? pos : 1 - pos) * (bins - 1))]! / 255;
        target[i] = radius + amp * reach * (0.4 + 0.6 * level);
      }
      // Smooth around the loop: two passes of a 5-point average.
      for (let pass = 0; pass < 2; pass++) {
        const src = target.slice();
        for (let i = 0; i < POINTS; i++) {
          let total = 0;
          for (let k = -2; k <= 2; k++) total += src[(i + k + POINTS) % POINTS]!;
          target[i] = total / 5;
        }
      }
      for (let i = 0; i < POINTS; i++) radii[i]! += (target[i]! - radii[i]!) * easing;

      rim();
      if (alpha < 0.01) return;

      const rotation = (now % 10000) / 10000 * Math.PI * 2;
      const pt = (i: number): [number, number] => {
        const angle = i / POINTS * Math.PI * 2 + rotation, r = radii[(i + POINTS) % POINTS]!;
        return [centerX + r * Math.cos(angle), centerY + r * Math.sin(angle)];
      };
      // Closed curve through the midpoints, so there are no corners.
      const loop = new Path2D();
      const [sx, sy] = pt(0), [nx, ny] = pt(1);
      loop.moveTo((sx + nx) / 2, (sy + ny) / 2);
      for (let i = 1; i <= POINTS; i++) {
        const [px, py] = pt(i), [qx, qy] = pt(i + 1);
        loop.quadraticCurveTo(px, py, (px + qx) / 2, (py + qy) / 2);
      }
      loop.closePath();
      // Fill rim to wave (the loop minus the circle), then edge the wave with a glow.
      const band = new Path2D(loop);
      band.arc(centerX, centerY, radius, 0, Math.PI * 2);
      ctx.shadowBlur = 0;
      ctx.fillStyle = `rgba(247, 147, 26, ${(0.55 * alpha).toFixed(3)})`;
      ctx.fill(band, 'evenodd');
      ctx.lineWidth = Math.max(1, 2 * scale);
      ctx.strokeStyle = `rgba(247, 147, 26, ${(0.95 * alpha).toFixed(3)})`;
      ctx.shadowColor = 'rgba(247, 147, 26, 0.9)';
      ctx.shadowBlur = 10 * scale;
      ctx.stroke(loop);
      ctx.shadowBlur = 0;
    };

    draw();

    return () => { if (animationId) cancelAnimationFrame(animationId); };
  }
</script>

<div class="voice" data-phase={view.phase} role="status">
  <div class="avatar">
    <img src={nodieImg} alt="" />
    <canvas bind:this={canvas} aria-hidden="true"></canvas>
  </div>
  <div class="words">
    <div class="state"><span class="dot" aria-hidden="true"></span>{label}</div>
    {#if view.caption && view.phase === 'listening'}
      <!-- The words so far, replaced as she hears more: the last two lines. -->
      <div class="caption live"><span>{view.caption}</span></div>
    {:else if view.caption}
      <div class="caption" class:heard={view.phase === 'thinking'}>{view.caption}</div>
    {:else if view.phase === 'listening'}
      <div class="caption hint">{view.live ? 'Say something…' : 'Listening…'}</div>
    {/if}
  </div>
</div>

<style>
  /* 1rem is 1% of the screen width: the avatar is 112 px and the ring's canvas 168 px at 1080p. */
  .voice { --avatar: 5.84rem; --ring: 8.76rem; display: flex; align-items: center; gap: 1.1rem; box-sizing: border-box;
           padding: 0.7rem 2rem 0.7rem 0.8rem; border-radius: 99rem; min-width: 27rem; width: max-content; max-width: min(62rem, 94vw);
           background: rgba(14, 18, 28, 0.94); color: #e9edf5;
           box-shadow: 0 0 0 1px rgba(247, 147, 26, 0.35), inset 0 0 0 1px rgba(255, 255, 255, 0.05), 0 0.6rem 2.2rem rgba(0, 0, 0, 0.66);
           animation: voice-in 180ms ease-out; }
  .avatar { position: relative; flex: none; width: var(--ring); height: var(--ring); margin: calc((var(--avatar) - var(--ring)) / 2 + 0.5rem) 0; }
  .avatar img { position: absolute; inset: calc((var(--ring) - var(--avatar)) / 2); width: var(--avatar); height: var(--avatar);
                border-radius: 50%; object-fit: cover; }
  .avatar canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
  .words { display: flex; flex-direction: column; gap: 0.2rem; min-width: 0; }
  .state { display: flex; align-items: center; gap: 0.55rem; font-size: 1.25rem; font-weight: 700; letter-spacing: 0.14em;
           text-transform: uppercase; color: #f7931a; white-space: nowrap; }
  .dot { flex: none; width: 0.6rem; height: 0.6rem; border-radius: 50%; background: #f7931a; box-shadow: 0 0 0.7rem #f7931a; }
  .voice[data-phase="thinking"] .dot { animation: voice-think 1.1s ease-in-out infinite; }
  .voice[data-phase="reply"] .dot, .voice[data-phase="error"] .dot { box-shadow: none; opacity: 0.6; }
  .caption { font-size: 1.6rem; font-weight: 500; line-height: 1.25; overflow-wrap: anywhere;
             display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow: hidden; }
  /* Bottom-aligned in a two-line window, so the newest words are the ones in view. */
  .caption.live { display: flex; flex-direction: column; justify-content: flex-end; max-height: 2.5em; }
  .caption.heard { color: rgba(233, 237, 245, 0.72); }
  .caption.hint { color: rgba(233, 237, 245, 0.5); }
  @keyframes voice-in { from { opacity: 0; transform: translateY(-0.6rem); } }
  @keyframes voice-think { 50% { opacity: 0.25; } }
  @media (prefers-reduced-motion: reduce) { .voice, .voice .dot { animation: none !important; } }
</style>
