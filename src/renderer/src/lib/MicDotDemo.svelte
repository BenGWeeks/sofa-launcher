<script lang="ts">
  import { micDotBounds } from '@shared/mic-dot';
  import MicDot from './MicDot.svelte';

  /**
   * The "Hey Nodie" dot for the docs screenshots (`--demo-screen=mic-dot`), over Home where its
   * own window puts it, at a made-up loudness: `mic-dot` at rest, `mic-dot:0.9` loud. Nothing is
   * listened to.
   */
  let { demo }: { demo: string } = $props();

  const level = $derived(Number.parseFloat(demo.split(':')[1] ?? '0') || 0);
  const box = micDotBounds({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight });
</script>

<div class="mic-demo" style:left="{box.x}px" style:top="{box.y}px" style:width="{box.width}px" style:height="{box.height}px">
  <MicDot {level} />
</div>

<style>
  .mic-demo { position: fixed; z-index: 20; pointer-events: none; }
</style>
