<script lang="ts">
  import type { VoiceBarView } from '@shared/types';
  import VoiceBar from './VoiceBar.svelte';

  /**
   * The Nod.ie voice bar for the docs screenshots (`--demo-screen=voice`), stacked over Home.
   * `voice` pictures her hearing words and then speaking; `voice:<phase>,<phase>` picks others
   * (listening, live, thinking, speaking, question, follow-up, silent, error, dictation, dictation-working). The ring follows a made-up voice.
   */
  let { demo }: { demo: string } = $props();

  const VIEWS: Record<string, VoiceBarView> = {
    listening: { phase: 'listening', caption: '', live: true },
    live: { phase: 'listening', caption: 'Hey Nodie, what’s the weather going to be like in Brighton this weekend, and will it rain on Saturday?', live: true },
    thinking: { phase: 'thinking', caption: 'What’s the weather going to be like in Brighton this weekend?' },
    speaking: { phase: 'speaking', caption: 'Mostly sunny on Saturday with a light breeze and highs of fourteen. Showers are likely on Sunday afternoon.' },
    question: { phase: 'speaking', caption: 'There are 412 films in Jellyfin. Want me to check what’s been added this week?' },
    'follow-up': { phase: 'listening', caption: '', live: true, followUp: 'answer' },
    silent: { phase: 'reply', caption: 'Saturday looks dry and bright. Sunday brings showers after lunch.', silent: true },
    dictation: { phase: 'listening', caption: '', app: 'Sofa Market' },
    'dictation-working': { phase: 'thinking', caption: '', app: 'Sofa Market' },
    error: { phase: 'error', caption: 'I couldn’t reach the weather service. Try again in a moment.' },
  };
  const names = $derived((demo.split(':')[1] ?? 'live,speaking').split(',').filter((name) => name in VIEWS));

  /** A lively, raised-voice loudness, sent about 30 times a second like the real one. */
  function onLevel(cb: (level: number) => void): () => void {
    const timer = setInterval(() => cb(0.5 + 0.15 * Math.sin(performance.now() / 160)), 33);
    return () => clearInterval(timer);
  }
</script>

<div class="voice-demo">
  {#each names as name (name)}<VoiceBar view={VIEWS[name]!} {onLevel} />{/each}
</div>

<style>
  /* Where the toast window puts the bar (Toasts.svelte), with room between bars for the ring. */
  .voice-demo { position: fixed; left: 50%; top: 1.8rem; transform: translateX(-50%); display: flex;
                flex-direction: column; align-items: center; gap: 3.6rem; z-index: 20; }
</style>
