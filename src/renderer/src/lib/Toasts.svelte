<script lang="ts">
  import { onMount, tick } from 'svelte';
  import type { BannerNote, ToastApi, VoiceBarView } from '@shared/types';
  import VoiceBar from './VoiceBar.svelte';
  import nodieImg from '../assets/nodie.jpg';
  import sofaImg from '../../../../build/icon.svg';
  let items = $state<{ id: number; text: string }[]>([]);
  /** A banner from another program (Nod.ie off screen): one at a time, queued by the main process. */
  let banner = $state<(BannerNote & { id: number }) | null>(null);
  /** Push-to-talk with Nod.ie: while it is up it has the top of the screen, and banners wait (the main process holds them). */
  let voice = $state<VoiceBarView | null>(null);
  // This window has the toast preload (preload/toast.ts), not the home screen's.
  const sofa = window.sofa as unknown as ToastApi;
  let box: HTMLDivElement;
  let next = 0;
  /** Tell the main process once this bar has been painted (two frames on), if it is still the one up. */
  async function confirmDrawn(confirm: number): Promise<void> {
    await tick();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (voice?.confirm === confirm && box.querySelector('.voice')?.getBoundingClientRect().height) await sofa.voiceDrawn(confirm);
  }
  let bannerTimer: ReturnType<typeof setTimeout> | undefined;
  onMount(() => {
    const offToast = sofa.onToast(({ text }) => {
      const id = next++;
      items = [...items.slice(-2), { id, text }];
      setTimeout(() => (items = items.filter((t) => t.id !== id)), 3500);
    });
    const offBanner = sofa.onBanner((note) => {
      clearTimeout(bannerTimer);
      banner = note ? { ...note, id: next++ } : null;
      if (note) bannerTimer = setTimeout(() => (banner = null), note.ms);
    });
    const offVoice = sofa.onVoice((view) => {
      voice = view;
      if (view?.confirm !== undefined) void confirmDrawn(view.confirm).catch(() => undefined);
    });
    // Last: an answer says that all of the above is in place.
    const offAsked = sofa.onAsked((id) => void sofa.here(id));
    return () => { offToast(); offBanner(); offVoice(); offAsked(); clearTimeout(bannerTimer); };
  });
</script>

<div class="toasts" bind:this={box} class:with-voice={voice !== null} aria-live="polite">
  {#if voice}<VoiceBar view={voice} onLevel={sofa.onVoiceLevel} />{/if}
  {#if banner && !voice}
    {#key banner.id}
      <div class="toast banner"><img src={banner.icon === 'nodie' ? nodieImg : sofaImg} alt={banner.icon === 'nodie' ? 'Nodie' : 'Sofa'} /><span>{banner.text}</span></div>
    {/key}
  {/if}
  {#each items as t (t.id)}<div class="toast">{t.text}</div>{/each}
</div>

<style>
  .toasts { position: fixed; left: 50%; top: 3rem; transform: translateX(-50%); display: flex;
            flex-direction: column; align-items: center; gap: 0.8rem; z-index: 20; }
  /* The voice bar sits closer to the top edge, with room above for her voice ring (half her
     avatar's height past the pill, VoiceBar.svelte) so the wave isn't cut off by the window's
     top edge; toasts stack under it, clear of the ring. */
  .toasts.with-voice { top: 3.4rem; }
  /* Only the bar needs the extra room below it (0.8rem gap + 2.6rem = clear of the ring); toasts under it keep their usual spacing. */
  .toasts.with-voice > :global(.voice) { margin-bottom: 2.6rem; }
  .toast { padding: 1rem 2rem; border-radius: 3rem; font-size: 1.5rem; font-weight: 600; max-width: 70rem;
           background: rgba(18, 22, 30, 0.92); box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.08), 0 0.8rem 2rem rgba(0, 0, 0, 0.5);
           animation: in 180ms ease-out; }
  /* The same pill with a picture of who is speaking; long text wraps rather than being cut. */
  .banner { display: flex; align-items: center; gap: 1rem; padding: 0.8rem 2rem 0.8rem 0.9rem; width: max-content; max-width: min(70rem, 92vw);
            line-height: 1.3; overflow-wrap: anywhere; }
  .banner img { flex: none; width: 3.2rem; height: 3.2rem; border-radius: 50%; object-fit: cover;
                box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.16); }
  @keyframes in { from { opacity: 0; transform: translateY(-0.6rem); } }
  @media (prefers-reduced-motion: reduce) { .toast { animation: none; } }
</style>
