<script lang="ts">
  import { onMount } from 'svelte';
  import { DEFAULT_BACKGROUND } from '@shared/backgrounds';
  import type { Background } from '@shared/types';
  import { followAppearanceState } from './appearance';
  import { advance, flakeX, frameDue, makeFlakes, quiet, snowMode } from './snow';

  // Falling snow for the Snowy night background: one canvas behind everything else on Home.
  // It moves only while Home is in front and visible; otherwise the last frame stays, and
  // nothing is scheduled (no frame callback, no timer).
  let background = $state<Background>(DEFAULT_BACKGROUND);
  let enabled = $state(true);
  let reducedMotion = $state(false);
  let inFront = $state(true);
  let visible = $state(true);
  const mode = $derived(snowMode({ background, enabled, reducedMotion, inFront, visible }));
  let canvas = $state<HTMLCanvasElement>();

  /** Half of 4K is plenty for soft flakes, and a quarter of the pixels to fill. */
  const MAX_WIDTH = 1920;
  const flakes = makeFlakes();
  let sprite: HTMLCanvasElement | undefined;

  /** One soft white dot, drawn once and stamped for every flake. */
  function softDot(): HTMLCanvasElement {
    const dot = document.createElement('canvas');
    dot.width = dot.height = 64;
    const ctx = dot.getContext('2d')!;
    const glow = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    glow.addColorStop(0, 'rgba(255, 255, 255, 1)');
    glow.addColorStop(0.35, 'rgba(240, 246, 255, 0.55)');
    glow.addColorStop(1, 'rgba(230, 240, 255, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 64, 64);
    return dot;
  }

  function draw(el: HTMLCanvasElement): void {
    const width = Math.min(MAX_WIDTH, Math.max(1, Math.round(el.clientWidth)));
    const height = Math.max(1, Math.round(width * el.clientHeight / Math.max(1, el.clientWidth)));
    if (el.width !== width || el.height !== height) { el.width = width; el.height = height; }
    const ctx = el.getContext('2d');
    if (!ctx) return;
    sprite ??= softDot();
    ctx.clearRect(0, 0, width, height);
    for (const f of flakes) {
      const x = flakeX(f);
      // The dot fades to nothing at its edge, so it is drawn at 2.5× the flake's radius.
      const size = f.r * width * 5;
      ctx.globalAlpha = f.alpha * quiet(x, f.y);
      ctx.drawImage(sprite, x * width - size / 2, f.y * height - size / 2, size, size);
    }
    ctx.globalAlpha = 1;
  }

  // Draw whenever the layer appears; animate only in 'falling'. Leaving 'falling' cancels the
  // one pending frame, which is all that was scheduled.
  $effect(() => {
    const el = canvas;
    if (!el || mode === 'off') return;
    draw(el);
    if (mode !== 'falling') return;
    let last = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      frame = requestAnimationFrame(tick);
      if (!frameDue(now, last)) return;
      advance(flakes, (now - last) / 1000);
      last = now;
      draw(el);
    });
    return () => cancelAnimationFrame(frame);
  });

  onMount(() => {
    const offAppearance = followAppearanceState(window.sofa, (state) => {
      background = state.background;
      enabled = state.backgroundMotion !== false;
    });
    void window.sofa.homeInFront().then((front) => { inFront = front; }).catch(() => undefined);
    const offFront = window.sofa.onHomeInFront((front) => { inFront = front; });
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const readMotion = () => { reducedMotion = motion.matches || document.documentElement.dataset.motion === 'reduce'; };
    const readVisible = () => { visible = document.visibilityState === 'visible'; };
    const redraw = () => { if (canvas && mode !== 'off') draw(canvas); };
    readMotion();
    readVisible();
    motion.addEventListener('change', readMotion);
    document.addEventListener('visibilitychange', readVisible);
    window.addEventListener('resize', redraw);
    return () => {
      offAppearance();
      offFront();
      motion.removeEventListener('change', readMotion);
      document.removeEventListener('visibilitychange', readVisible);
      window.removeEventListener('resize', redraw);
    };
  });
</script>

{#if mode !== 'off'}<canvas bind:this={canvas} class="snow" data-snow={mode} aria-hidden="true"></canvas>{/if}

<style>
  /* First in the page and without a z-index: Home (positioned, later in the page) and every menu
     paint over it. It never takes a click. */
  .snow { position: fixed; inset: 0; width: 100%; height: 100%; pointer-events: none; }
</style>
