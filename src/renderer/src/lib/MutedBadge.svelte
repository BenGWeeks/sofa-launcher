<script lang="ts">
  import RemoteIcon from './RemoteIcon.svelte';
  /** `overlay`: fill the small badge window shown over apps (sized from that window, not the screen). */
  let { overlay = false }: { overlay?: boolean } = $props();
</script>

<!-- The system's sound is muted: shown on Home's header and, over apps, in its own small window. -->
<div class="muted" class:overlay role="status"><RemoteIcon name="mute" /><span>Muted</span></div>

<style>
  .muted { display: inline-flex; align-items: center; gap: 0.45em; padding: 0.4em 0.9em 0.4em 0.7em; border-radius: 3em;
           font-size: 1.3rem; font-weight: 600; letter-spacing: 0; line-height: 1; white-space: nowrap; color: #ffb4b6;
           background: rgba(229, 72, 77, 0.2); box-shadow: inset 0 0 0 1px rgba(229, 72, 77, 0.55); }
  /* Over an app there is no backdrop to rely on: a dark pill that reads on any picture. */
  .muted.overlay { position: fixed; inset: 6vh 2vw; justify-content: center; padding: 0; font-size: 34vh; color: #ffd9da;
                   background: rgba(18, 22, 30, 0.88); box-shadow: inset 0 0 0 1px rgba(229, 72, 77, 0.7); }
</style>
