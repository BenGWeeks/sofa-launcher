<script lang="ts">
  import { cleanName, MAX_PIGGY_NAME } from '@shared/piggy';
  import { moveKeyboardFocus } from '../keyboard-layout';

  /**
   * Naming a wallet with the remote: a big letter grid (arrows, OK). A keyboard types straight
   * in. Words start with a capital ("Pocket Money"), the rest is lower case.
   */
  let { title, initial, ondone, oncancel }: { title: string; initial: string; ondone: (name: string) => void; oncancel: () => void } = $props();

  const ROWS: string[][] = [[...'ABCDEFGHIJ'], [...'KLMNOPQRST'], [...'UVWXYZ'], [...'1234567890'], ['Space', 'Delete', 'Done']];
  const KEYS = ROWS.flat();
  // svelte-ignore state_referenced_locally
  let text = $state(initial);
  /** Starts on Done: a suggested name is one OK away. */
  let focus = $state(KEYS.indexOf('Done'));
  let problem = $state('');

  function type(ch: string) {
    if ([...text].length >= MAX_PIGGY_NAME) return;
    const startOfWord = !text || text.endsWith(' ');
    text += startOfWord ? ch.toUpperCase() : ch.toLowerCase();
    problem = '';
  }

  function press(key: string) {
    if (key === 'Space') { if (text && !text.endsWith(' ')) text += ' '; }
    else if (key === 'Delete') text = [...text].slice(0, -1).join('');
    else if (key === 'Done') {
      const name = cleanName(text);
      if (name) ondone(name); else problem = 'Give the wallet a name first';
    } else type(key);
  }

  /** Keys while this is open (PiggyView passes them on). Returns true when handled. */
  export function key(e: KeyboardEvent): boolean {
    if (e.key === 'Escape' || e.key === 'BrowserBack' || e.key === 'GoBack') { oncancel(); return true; }
    if (e.key === 'Backspace') { press('Delete'); return true; }
    if (e.key.startsWith('Arrow')) { focus = Math.max(0, moveKeyboardFocus(ROWS, focus, e.key)); return true; }
    if (e.key === 'Enter') { press(KEYS[focus]!); return true; }
    if (e.key === ' ') { press('Space'); return true; }
    if (e.key.length === 1 && /[\p{L}\p{N}'’&.-]/u.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) { type(e.key); return true; }
    return false;
  }
</script>

<div class="namer">
  <h2>{title}</h2>
  <p class="field" aria-live="polite"><span>{text}</span><i class="caret"></i></p>
  {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
  <div class="keys">
    {#each ROWS as row, r (r)}
      <div class="row">
        {#each row as k (k)}
          {@const i = KEYS.indexOf(k)}
          <button class="key" class:wide={k.length > 1} class:done={k === 'Done'} class:focused={i === focus} tabindex="-1" onclick={() => { focus = i; press(k); }}>{k === 'Delete' ? '⌫ Delete' : k}</button>
        {/each}
      </div>
    {/each}
  </div>
</div>

<style>
  .namer { display: flex; flex-direction: column; align-items: center; gap: 1.2rem; }
  h2 { margin: 0; font-size: 2.6rem; font-weight: 800; }
  .field { margin: 0; min-width: 40rem; padding: 1rem 1.6rem; border-radius: 1rem; background: rgba(255, 255, 255, 0.95); color: #2a1150;
           font-size: 3rem; font-weight: 800; display: flex; align-items: center; min-height: 5.2rem; }
  .caret { display: inline-block; width: 0.25rem; height: 3rem; margin-left: 0.2rem; background: #ec008c; animation: blink 1s steps(1) infinite; }
  .problem { margin: 0; font-size: 1.5rem; color: #fff; background: #d81b60; padding: 0.4rem 1rem; border-radius: 0.6rem; }
  .keys { display: flex; flex-direction: column; gap: 0.7rem; align-items: center; }
  .row { display: flex; gap: 0.7rem; }
  .key { all: unset; min-width: 4.6rem; height: 4.2rem; display: grid; place-items: center; padding: 0 0.6rem; box-sizing: border-box; cursor: pointer;
         border-radius: 0.8rem; background: rgba(255, 255, 255, 0.16); color: #fff; font-size: 1.9rem; font-weight: 700; }
  .key.wide { min-width: 12rem; font-size: 1.6rem; }
  .key.done { background: #ec008c; }
  .key.focused { background: #fff; color: #2a1150; box-shadow: 0 0 0 0.25rem var(--focus-ring), 0 0 1.4rem var(--accent-glow); transform: scale(1.08); }
  @keyframes blink { 50% { opacity: 0; } }
</style>
