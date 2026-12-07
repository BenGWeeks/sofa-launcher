<script lang="ts">
  import { PIGGY_THEMES, type PiggyThemeId } from '@shared/piggy';
  import { moveFocus } from '../nav';
  import { themeArt } from './art';

  /** Choosing a wallet's card theme: the mobile app's designs, four to a row. */
  let { title, current, onpick, oncancel }: { title: string; current: PiggyThemeId; onpick: (id: PiggyThemeId) => void; oncancel: () => void } = $props();

  const COLS = 4;
  // svelte-ignore state_referenced_locally
  let focus = $state(Math.max(0, PIGGY_THEMES.findIndex((t) => t.id === current)));

  export function key(e: KeyboardEvent): boolean {
    if (e.key === 'Escape' || e.key === 'BrowserBack' || e.key === 'GoBack' || e.key === 'Backspace') { oncancel(); return true; }
    if (e.key.startsWith('Arrow')) { focus = moveFocus(focus, e.key, PIGGY_THEMES.length, COLS); return true; }
    if (e.key === 'Enter') { onpick(PIGGY_THEMES[focus]!.id); return true; }
    return false;
  }
</script>

<div class="themes">
  <h2>{title}</h2>
  <div class="grid">
    {#each PIGGY_THEMES as t, i (t.id)}
      <button class="theme" class:focused={i === focus} class:current={t.id === current} tabindex="-1" style:--from={t.from} style:--to={t.to}
        onclick={() => { focus = i; onpick(t.id); }}>
        <img src={themeArt(t.id)} alt="" />
        {#if t.id === current}<small class="now">Now</small>{/if}
        <span>{t.name}</span>
      </button>
    {/each}
  </div>
</div>

<style>
  .themes { display: flex; flex-direction: column; align-items: center; gap: 1.6rem; }
  h2 { margin: 0; font-size: 2.6rem; font-weight: 800; }
  .grid { display: grid; grid-template-columns: repeat(4, 16rem); gap: 1.4rem; }
  .theme { all: unset; position: relative; height: 11rem; border-radius: 1.2rem; overflow: hidden; cursor: pointer; display: flex; align-items: flex-end;
           padding: 0.9rem 1.1rem; box-sizing: border-box; background: linear-gradient(135deg, var(--from), var(--to)); color: #fff;
           box-shadow: 0 0.5rem 1.2rem rgba(20, 0, 40, 0.35); transition: transform 0.15s ease; }
  .theme img { position: absolute; right: -0.8rem; top: -0.6rem; width: 9.5rem; height: 9.5rem; object-fit: contain; }
  .theme span { position: relative; font-size: 1.7rem; font-weight: 800; text-shadow: 0 0.1rem 0.4rem rgba(0, 0, 0, 0.6); }
  .now { position: absolute; left: 0.8rem; top: 0.7rem; font-size: var(--text-min); font-weight: 800; padding: 0.1rem 0.6rem; border-radius: 1rem; background: rgba(0, 0, 0, 0.4); }
  .theme.focused { transform: scale(1.08); box-shadow: 0 0 0 0.3rem var(--focus-ring), 0 0 2rem var(--accent-glow); }
</style>
