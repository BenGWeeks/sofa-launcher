<script lang="ts">
  import CloseButton from './CloseButton.svelte';
  import RemoteIcon from './RemoteIcon.svelte';
  import type { RemoteIconId } from '@shared/buttons';
  import { untrack } from 'svelte';
  import { realMove, isBack, isOk, moveFocus } from './nav';

  export interface MenuOption {
    id: string;
    /** SVG path (24×24 viewBox), stroked. */
    icon: string;
    remoteIcon?: RemoteIconId;
    label: string;
    hint?: string;
    disabled?: boolean;
    /** Something to read, not to choose: shown in full, and the highlight passes over it. */
    info?: boolean;
    selected?: boolean;
  }

  let { title, options, onchoose, onclose, initialFocus = 0, columns, note }: {
    title: string;
    options: readonly MenuOption[];
    onchoose: (id: string) => void;
    onclose: () => void;
    /** Which option starts highlighted (a confirm dialog puts Cancel first). */
    initialFocus?: number;
    /** Options per row. By default a long menu becomes two columns, and a longer one three, so it never needs to scroll. */
    columns?: number;
    /** One line under the options. */
    note?: string;
  } = $props();
  const cols = $derived(columns ?? (options.length > 10 ? 3 : options.length > 6 ? 2 : 1));
  let focus = $state(untrack(() => initialFocus)); // the starting highlight only; keys move it from there
  let menu: HTMLDivElement;
  // Set when the mouse gave the highlight: the option is under the pointer already, and scrolling
  // it into view would slide it away from the pointer.
  let byPointer = false;
  $effect(() => {
    focus;
    if (byPointer) { byPointer = false; return; }
    queueMicrotask(() => menu?.querySelector('.opt.f')?.scrollIntoView({ block: 'nearest' }));
  });

  function onkeydown(e: KeyboardEvent) {
    e.stopPropagation();
    e.preventDefault();
    if (e.repeat) return;
    if (e.key.startsWith('Arrow')) {
      // Step in the pressed direction, passing over disabled options; stay put if none is reachable.
      let at = focus;
      for (;;) {
        const next = moveFocus(at, e.key, options.length, cols);
        if (next === at) break;
        at = next;
        if (!options[at]!.disabled && !options[at]!.info) { focus = at; break; }
      }
    } else if (isOk(e) && options[focus] && !options[focus].disabled && !options[focus].info) onchoose(options[focus]!.id);
    else if (isBack(e)) onclose();
  }
</script>

<svelte:window {onkeydown} />

<!-- A click on the dimmed area around the box closes it, as Back does (Back and Esc are the keyboard way). -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div class="dim" role="dialog" aria-modal="true" aria-label={title} tabindex="-1" onclick={(e) => { if (e.target === e.currentTarget) onclose(); }}>
  <div class="menu" class:wide={cols === 2} class:wider={cols > 2} bind:this={menu}>
    <CloseButton onclick={onclose} />
    <h3>{title}</h3>
    <div class="options" style:--cols={cols}>
    {#each options as o, i (o.id)}
      <button disabled={o.disabled || o.info} aria-pressed={o.selected} class="opt" class:info={o.info} class:f={i === focus} tabindex="-1" onpointermove={(e) => { if (realMove(e) && !o.disabled && !o.info && focus !== i) { byPointer = true; focus = i; } }} onclick={() => onchoose(o.id)}>
        {#if o.remoteIcon}<RemoteIcon name={o.remoteIcon} />{:else}<svg viewBox="0 0 24 24" aria-hidden="true"><path d={o.icon} /></svg>{/if}
        <span class="text">{o.label}{#if o.hint}<small>{o.hint}</small>{/if}</span>
      </button>
    {/each}
    </div>
    {#if note}<p class="note">{note}</p>{/if}
  </div>
</div>

<style>
  .dim { position: fixed; inset: 0; background: rgba(3, 4, 6, 0.72); backdrop-filter: blur(0.3rem);
         display: flex; align-items: center; justify-content: center; z-index: 10; }
  .menu { position: relative; width: 34rem; max-height: 90vh; overflow-y: auto; border-radius: 1.6rem; padding: 2.4rem; background: #141922;
          box-shadow: 0 0 0 1px #262e3c, 0 2rem 5rem rgba(0, 0, 0, 0.7); }
  .menu.wide { width: 62rem; }
  .menu.wider { width: 91rem; max-width: 94vw; }
  .options { display: grid; grid-template-columns: repeat(var(--cols), minmax(0, 1fr)); gap: 0.8rem 1.2rem; }
  h3 { margin: 0 0 1.6rem; font-size: 2rem; text-align: center; }
  .opt { all: unset; display: flex; align-items: center; gap: 1.2rem; padding: 1.3rem 1.6rem; border-radius: 1rem;
         font-size: 1.5rem; background: #1b212c; width: 100%; box-sizing: border-box;
         transition: transform 120ms, background 120ms; }
  .opt:disabled { opacity: 0.45; }
  .opt.info:disabled { opacity: 1; background: none; box-shadow: inset 0 0 0 1px #262e3c; }
  .note { margin: 1.4rem 0 0; font-size: var(--text-min); color: var(--muted); text-align: center; }
  .opt.f { background: var(--accent); color: var(--accent-contrast); box-shadow: 0 0 0 0.15rem var(--focus-ring), 0 0 1.8rem var(--accent-glow); font-weight: 700; transform: scale(1.03); }
  .opt svg { width: 1.8rem; height: 1.8rem; fill: none; stroke: currentColor; stroke-width: 2.2;
             stroke-linecap: round; stroke-linejoin: round; flex: none; }
  .text { display: flex; flex-direction: column; }
  .text small { font-size: var(--text-min); font-weight: 400; color: var(--muted); margin-top: 0.2rem; }
  .opt.f .text small { color: var(--accent-contrast); }
  /* The highlight resting on something that cannot be chosen: a quiet outline, not the accent. */
  .opt.f:disabled { background: #1b212c; color: inherit; font-weight: 400; transform: none; box-shadow: 0 0 0 0.15rem #3a4456; }
  .opt.f:disabled .text small { color: var(--muted); }
</style>
