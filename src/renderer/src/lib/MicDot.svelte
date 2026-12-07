<script lang="ts">
  // "Hey Nodie" has the microphone open: a small dot in the corner, in its own window over Home
  // and over apps (never focused, clicks pass through). Sized from that window, not from the
  // screen. Still on purpose: it sits over films.
</script>

<div class="mic" role="status" aria-label="Microphone listening for Hey Nodie">
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 4a2.6 2.6 0 0 0-2.6 2.6v4.8a2.6 2.6 0 0 0 5.2 0V6.6A2.6 2.6 0 0 0 12 4z" fill="currentColor" stroke="none" />
    <path d="M7 11.2a5 5 0 0 0 10 0M12 16.2V20" />
  </svg>
</div>

<style>
  .mic { position: fixed; inset: 0; display: grid; place-items: center; border-radius: 50%; color: #f7931a;
         background: rgba(14, 18, 28, 0.82); box-shadow: inset 0 0 0 1px rgba(247, 147, 26, 0.6); }
  .mic svg { width: 68%; height: 68%; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; }
</style>
