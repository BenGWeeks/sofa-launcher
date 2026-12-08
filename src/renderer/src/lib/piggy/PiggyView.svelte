<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { formatSats, nextMilestone, PIGGY_BRAND_GRADIENT, piggyTheme, type PiggyState, type PiggyThemeId, type PiggyWallet } from '@shared/piggy';
  import { BACK_KEYS } from '../nav';
  import RemoteIcon from '../RemoteIcon.svelte';
  import PiggyHero from './PiggyHero.svelte';
  import PiggyCard from './PiggyCard.svelte';
  import PiggyAdd from './PiggyAdd.svelte';
  import PiggyNamer from './PiggyNamer.svelte';
  import PiggyThemes from './PiggyThemes.svelte';
  import logo from '../../assets/piggy/logo.svg';
  import { pigArt } from './art';

  /**
   * Lightning Piggy: a child's Lightning wallets as piggies, read-only. Left/Right (or 1-9)
   * switches wallet, OK opens its options (rename, card, remove), the last card adds one.
   * `demo` (screenshots): piggy, piggy-empty, piggy-add or piggy-scan.
   */
  let { onclose, demo = null }: { onclose: () => void; demo?: string | null } = $props();

  let piggy = $state<PiggyState | null>(null);
  const wallets = $derived(piggy?.wallets ?? []);
  /** Which card has the highlight: a wallet, or (at wallets.length) Add a wallet. */
  let focus = $state(0);
  /** The wallet the piggy shows: the highlighted one, or the last one highlighted. */
  let shownId = $state<string | null>(null);
  const shown = $derived(wallets.find((w) => w.id === shownId) ?? wallets[0] ?? null);
  const theme = $derived(piggyTheme(shown?.theme ?? 'lightning-piggy'));
  let now = $state(Date.now());
  let toast = $state('');
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

  type Mode = 'main' | 'options' | 'confirm' | 'add' | 'name' | 'theme';
  let mode = $state<Mode>('main');
  /** A wallet just added goes on to naming and its card. */
  let adding = $state(false);
  let target = $state<PiggyWallet | null>(null);
  let option = $state(0);
  let confirmChoice = $state<'cancel' | 'remove'>('cancel');
  let child = $state<{ key(e: KeyboardEvent): boolean }>();
  const OPTIONS = ['Rename', 'Change card', 'Remove', 'Close'] as const;

  function say(text: string) {
    toast = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast = ''), 3500);
  }

  function select(i: number) {
    focus = Math.max(0, Math.min(i, wallets.length));
    const w = wallets[focus];
    if (w) shownId = w.id;
  }

  function choose() {
    const w = wallets[focus];
    if (!w) { mode = 'add'; return; }
    target = w; option = 0; mode = 'options';
  }

  async function act(which: (typeof OPTIONS)[number]) {
    if (!target) return;
    if (which === 'Rename') mode = 'name';
    else if (which === 'Change card') mode = 'theme';
    else if (which === 'Remove') { confirmChoice = 'cancel'; mode = 'confirm'; }
    else mode = 'main';
  }

  async function remove() {
    const w = target;
    if (!w) return;
    const result = await window.sofaPiggy.remove(w.id).catch(() => ({ ok: false as const, message: 'The wallet could not be removed' }));
    mode = 'main';
    if (!result.ok) { say(result.message); return; }
    say(`${w.name} removed from this TV`);
    await tick();
    select(Math.min(focus, Math.max(0, wallets.length - 1)));
  }

  async function rename(name: string) {
    const w = target;
    if (!w) return;
    const result = await window.sofaPiggy.update(w.id, { name });
    if (!result.ok) { say(result.message); return; }
    target = { ...w, name };
    if (adding) mode = 'theme'; else { mode = 'main'; say(`Renamed to ${name}`); }
  }

  async function retheme(id: PiggyThemeId) {
    const w = target;
    if (!w) return;
    const result = await window.sofaPiggy.update(w.id, { theme: id });
    if (!result.ok) { say(result.message); return; }
    mode = 'main';
    if (adding) say(`${w.name} is ready`);
    adding = false;
  }

  async function added(id: string) {
    // The state with the new wallet arrives from main; wait for it, then name it.
    piggy = await window.sofaPiggy.state();
    const i = wallets.findIndex((w) => w.id === id);
    select(i >= 0 ? i : wallets.length - 1);
    target = wallets[focus] ?? null;
    adding = true;
    mode = target ? 'name' : 'main';
  }

  function back() {
    if (mode === 'options') mode = 'main';
    else if (mode === 'confirm') mode = 'options';
    else if (mode === 'name' || mode === 'theme') { mode = adding ? 'main' : 'options'; adding = false; }
    else if (mode === 'add') mode = 'main';
    else onclose();
  }

  function onkeydown(e: KeyboardEvent) {
    e.stopPropagation();
    if (e.repeat && !e.key.startsWith('Arrow')) { e.preventDefault(); return; }
    if ((mode === 'add' || mode === 'name' || mode === 'theme') && child) {
      if (child.key(e)) e.preventDefault();
      return;
    }
    if (BACK_KEYS.has(e.key)) back();
    else if (mode === 'options') {
      if (e.key === 'ArrowUp') option = Math.max(0, option - 1);
      else if (e.key === 'ArrowDown') option = Math.min(OPTIONS.length - 1, option + 1);
      else if (e.key === 'Enter') void act(OPTIONS[option]!);
      else return;
    } else if (mode === 'confirm') {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') confirmChoice = confirmChoice === 'cancel' ? 'remove' : 'cancel';
      else if (e.key === 'Enter') { if (confirmChoice === 'remove') void remove(); else mode = 'options'; }
      else return;
    } else if (e.key === 'ArrowLeft') select(focus - 1);
    else if (e.key === 'ArrowRight') select(focus + 1);
    else if (e.key === 'Enter') choose();
    else if (/^[1-9]$/.test(e.key) && !e.ctrlKey && !e.altKey) { const i = Number(e.key) - 1; if (i < wallets.length) select(i); }
    else if (e.key === 'v' && e.ctrlKey) mode = 'add';
    else return;
    e.preventDefault();
  }

  function ago(t: number | null): string {
    if (!t) return '';
    const s = Math.max(0, Math.round((now - t) / 1000));
    if (s < 45) return 'just now';
    const m = Math.round(s / 60);
    return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
  }

  const goal = $derived(shown?.balanceSats != null ? nextMilestone(shown.balanceSats) : null);
  const goalPct = $derived(goal && shown?.balanceSats != null ? Math.max(2, Math.min(100, (shown.balanceSats / goal) * 100)) : 0);

  // Keep the highlight on a card that exists (a wallet removed elsewhere, the first state).
  $effect(() => {
    if (!piggy) return;
    if (focus > wallets.length) focus = wallets.length;
    if (!wallets.some((w) => w.id === shownId)) shownId = wallets[Math.min(focus, wallets.length - 1)]?.id ?? null;
  });

  onMount(() => {
    document.documentElement.classList.add('piggy-open');
    const off = window.sofaPiggy.onState((s) => (piggy = s));
    void window.sofaPiggy.state().then((s) => {
      piggy = s;
      if (demo === 'piggy-add' || demo === 'piggy-scan') mode = 'add';
    });
    void window.sofaPiggy.view(true);
    const ticker = setInterval(() => (now = Date.now()), 15_000);
    return () => {
      off(); clearInterval(ticker); clearTimeout(toastTimer);
      void window.sofaPiggy.view(false);
      document.documentElement.classList.remove('piggy-open');
    };
  });
</script>

<svelte:window {onkeydown} />

<div class="piggy" role="dialog" aria-modal="true" aria-label="Lightning Piggy" style:--from={theme.from} style:--to={theme.to} style:--gold={theme.accent}
  style:--brand={PIGGY_BRAND_GRADIENT} style:--bg={theme.id === 'lightning-piggy' ? PIGGY_BRAND_GRADIENT : `linear-gradient(140deg, ${theme.from}, ${theme.to})`}>
  <div class="paint" aria-hidden="true"></div>
  <header>
    <img class="logo" src={logo} alt="Lightning Piggy" />
    <span class="tag">Read-only</span>
    {#if shown?.updatedAt && mode === 'main'}<p class="updated">{shown.refreshing ? 'Checking…' : `Updated ${ago(shown.updatedAt)}`}</p>{/if}
  </header>

  {#if !piggy}
    <p class="loading">Opening your piggies…</p>
  {:else if !wallets.length}
    <section class="empty">
      <img class="empty-pig" src={pigArt()} alt="" />
      <div class="empty-text">
        <h1>Hello! I’m your Lightning Piggy.</h1>
        <p>Add a wallet to see how many sats are inside.</p>
        <button class="big focused" tabindex="-1" onclick={() => (mode = 'add')}><span>＋</span> Add a wallet</button>
      </div>
    </section>
  {:else if shown}
    <section class="stage">
      <PiggyHero sats={shown.balanceSats} walletId={shown.id} dim={shown.status === 'error'} still={!!demo} />
      <div class="info">
        <h1>{shown.name}</h1>
        {#if shown.balanceSats !== null}
          <p class="amount"><b>{formatSats(shown.balanceSats)}</b> sats in the piggy</p>
        {:else}
          <p class="amount">{shown.status === 'error' ? 'Couldn’t read the balance yet' : 'Counting the sats…'}</p>
        {/if}
        {#if goal}
          <div class="goal">
            <div class="bar"><i style:width="{goalPct}%"></i></div>
            <p>Next goal <b>{formatSats(goal)}</b> sats</p>
          </div>
        {:else if shown.balanceSats !== null}
          <p class="goal-done">A whole bitcoin. Wow!</p>
        {/if}
        {#if shown.status === 'error'}<p class="problem" role="status"><i>!</i>{shown.error}{shown.balanceSats !== null ? ': showing the last balance' : ''}</p>{/if}
      </div>
    </section>
    <nav class="wallets" aria-label="Wallets">
      {#each wallets as w, i (w.id)}
        <PiggyCard wallet={w} index={i} focused={mode === 'main' && i === focus} onclick={() => { select(i); choose(); }} />
      {/each}
      {#if wallets.length < 9}
        <button class="add-card" class:focused={mode === 'main' && focus === wallets.length} tabindex="-1" onclick={() => { select(wallets.length); choose(); }}>
          <span class="plus">＋</span>Add a wallet
        </button>
      {/if}
    </nav>
  {/if}

  <footer class="hints">
    {#if wallets.length}
      <span><span class="k">◀ ▶</span>Switch piggy</span>
      <span><span class="k">1–{Math.min(9, wallets.length)}</span>Jump</span>
      <span><span class="k">OK</span>{focus < wallets.length ? 'Options' : 'Add'}</span>
    {:else}
      <span><span class="k">OK</span>Add a wallet</span>
    {/if}
    <button class="back" tabindex="-1" onclick={back}><span class="k"><RemoteIcon name="back" /></span>Home</button>
  </footer>

  {#if toast}<p class="toast" role="status">{toast}</p>{/if}

  {#if mode !== 'main'}
    <div class="sheet">
      <div class="panel" class:wide={mode !== 'options' && mode !== 'confirm'}>
        {#if mode === 'options' && target}
          <h2>{target.name}</h2>
          <div class="menu">
            {#each OPTIONS as o, i (o)}
              <button class="opt" class:focused={i === option} class:danger={o === 'Remove'} tabindex="-1" onclick={() => { option = i; void act(o); }}>{o}</button>
            {/each}
          </div>
        {:else if mode === 'confirm' && target}
          <h2>Remove {target.name}?</h2>
          <p class="confirm-text">Sofa forgets this wallet and deletes its saved connection from this PC. The wallet itself, and its sats, are not touched.</p>
          <div class="buttons">
            <button class="opt" class:focused={confirmChoice === 'cancel'} tabindex="-1" onclick={() => (mode = 'options')}>Cancel</button>
            <button class="opt danger" class:focused={confirmChoice === 'remove'} tabindex="-1" onclick={() => void remove()}>Remove</button>
          </div>
        {:else if mode === 'add' && piggy}
          <PiggyAdd bind:this={child} canAdd={piggy.canAdd} addBlocked={piggy.addBlocked} demo={!!demo} startScanning={demo === 'piggy-scan'} onadded={(id) => void added(id)} onclose={() => (mode = 'main')} />
        {:else if mode === 'name' && target}
          <PiggyNamer bind:this={child} title={adding ? 'Name this piggy' : `Rename ${target.name}`} initial={target.name} ondone={(n) => void rename(n)} oncancel={back} />
        {:else if mode === 'theme' && target}
          <PiggyThemes bind:this={child} title={adding ? `Pick a card for ${target.name}` : `A new card for ${target.name}`} current={target.theme} onpick={(id) => void retheme(id)} oncancel={back} />
        {/if}
      </div>
    </div>
  {/if}
</div>

<style>
  /* The home screen stays mounted underneath (Home dismisses this view): hide it. */
  :global(html.piggy-open #app > main) { visibility: hidden; }
  .piggy { position: fixed; inset: 0; z-index: 10; display: flex; flex-direction: column; padding: 2rem 4rem 0; overflow: hidden; color: #fff;
           /* The Piggy theme: the mobile app's pink-to-purple fade. Other themes: their own colours. */
           background: var(--bg); transition: background 0.4s ease; }
  /* Graffiti splashes in the brand's colours (hot pink, the gold, sky blue), behind everything. */
  .paint { position: absolute; inset: 0; pointer-events: none; opacity: 0.55;
           background:
             radial-gradient(18rem 14rem at 8% 92%, rgba(236, 0, 140, 0.55), transparent 70%),
             radial-gradient(12rem 10rem at 92% 12%, rgba(255, 215, 0, 0.45), transparent 70%),
             radial-gradient(16rem 12rem at 70% 98%, rgba(79, 195, 247, 0.4), transparent 70%),
             radial-gradient(3rem 3rem at 22% 14%, rgba(255, 255, 255, 0.35), transparent 70%),
             radial-gradient(2rem 2rem at 84% 60%, rgba(236, 0, 140, 0.6), transparent 70%); }
  header { position: relative; display: flex; align-items: center; gap: 1.4rem; height: 5rem; }
  .logo { height: 4.4rem; }
  .tag { font-size: var(--text-min); font-weight: 700; padding: 0.25rem 0.8rem; border-radius: 2rem; background: rgba(0, 0, 0, 0.25); border: 0.12rem solid rgba(255, 255, 255, 0.5); }
  .updated { margin: 0 0 0 auto; font-size: 1.4rem; opacity: 0.9; }
  .loading { position: relative; margin: auto; font-size: 2rem; }

  .stage { position: relative; flex: 1; display: flex; align-items: center; gap: 5rem; padding-left: 3rem; min-height: 0; }
  .info { display: flex; flex-direction: column; gap: 1.1rem; min-width: 0; }
  h1 { margin: 0; padding-bottom: 0.2em; font-size: 5.4rem; font-weight: 900; letter-spacing: -0.02em; line-height: 1.1; text-shadow: 0 0.3rem 0 rgba(0, 0, 0, 0.18); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .amount { margin: 0; font-size: 2.2rem; font-weight: 600; }
  .amount b { color: var(--gold); font-weight: 900; text-shadow: 0 0.15rem 0 rgba(0, 0, 0, 0.25); }
  .goal { display: flex; flex-direction: column; gap: 0.6rem; width: 36rem; }
  .bar { height: 1.6rem; border-radius: 1rem; background: rgba(0, 0, 0, 0.25); overflow: hidden; box-shadow: inset 0 0.15rem 0.3rem rgba(0, 0, 0, 0.3); }
  .bar i { display: block; height: 100%; border-radius: 1rem; background: linear-gradient(90deg, #ffb300, #ffd700, #fff1a0); transition: width 1.2s ease; }
  .goal p, .goal-done { margin: 0; font-size: 1.6rem; font-weight: 600; }
  .problem { margin: 0.4rem 0 0; display: inline-flex; align-items: center; gap: 0.7rem; align-self: flex-start; font-size: 1.5rem; font-weight: 600; padding: 0.5rem 1.1rem 0.5rem 0.6rem; border-radius: 2rem; background: rgba(0, 0, 0, 0.35); }
  .problem i { font-style: normal; display: inline-grid; place-items: center; width: 2rem; height: 2rem; border-radius: 50%; background: #ff5b5b; font-weight: 900; }

  .wallets { position: relative; display: flex; gap: 1.6rem; padding: 1.2rem 1.6rem 0.9rem; margin: 0 -1.6rem 0.2rem; overflow-x: auto; scrollbar-width: none; flex: none; }
  .add-card { all: unset; flex: none; width: 15rem; height: 9.5rem; box-sizing: border-box; border-radius: 1.2rem; border: 0.25rem dashed rgba(255, 255, 255, 0.7);
              display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.2rem; font-size: 1.6rem; font-weight: 700; cursor: pointer; transition: transform 0.15s ease; }
  .add-card .plus { font-size: 3rem; line-height: 1; }
  .add-card.focused { border-style: solid; border-color: #fff; background: rgba(255, 255, 255, 0.18); transform: scale(1.08); box-shadow: 0 0 0 0.3rem var(--focus-ring), 0 0 2rem var(--accent-glow); }

  .empty { position: relative; flex: 1; display: flex; align-items: center; justify-content: center; gap: 4rem; }
  .empty-pig { width: 30rem; height: 30rem; object-fit: contain; animation: bob 4s ease-in-out infinite; filter: drop-shadow(0 1.2rem 1.6rem rgba(40, 0, 80, 0.45)); }
  .empty-text { display: flex; flex-direction: column; gap: 1.4rem; align-items: flex-start; }
  .empty-text h1 { font-size: 4.2rem; white-space: normal; max-width: 44rem; }
  .empty-text p { margin: 0; font-size: 2rem; }
  .big { all: unset; margin-top: 0.8rem; padding: 1.1rem 2.4rem; border-radius: 3rem; font-size: 2.2rem; font-weight: 800; background: #fff; color: #2a1150; cursor: pointer; display: inline-flex; gap: 0.6rem; align-items: center; }
  .big.focused { box-shadow: 0 0 0 0.3rem var(--focus-ring), 0 0 2rem var(--accent-glow); transform: scale(1.04); }

  .hints { position: relative; display: flex; align-items: center; gap: 2.4rem; padding: 1rem 0 1.3rem; font-size: var(--text-min); flex: none; }
  .k { display: inline-flex; align-items: center; justify-content: center; min-width: 2.1rem; height: 2.1rem; padding: 0 0.5rem; margin-right: 0.5rem; border-radius: 0.5rem;
       background: rgba(0, 0, 0, 0.35); color: #fff; font-weight: 700; font-size: var(--text-min); }
  .back { all: unset; margin-left: auto; display: inline-flex; align-items: center; cursor: pointer; }
  .toast { position: absolute; left: 50%; bottom: 6rem; transform: translateX(-50%); margin: 0; z-index: 30; padding: 0.8rem 1.8rem; border-radius: 2rem; background: rgba(20, 8, 40, 0.92); font-size: 1.6rem; font-weight: 600; }

  .sheet { position: absolute; inset: 0; z-index: 20; display: grid; place-items: center; background: rgba(25, 6, 50, 0.72); backdrop-filter: blur(0.4rem); }
  .panel { min-width: 34rem; max-width: 60rem; padding: 2.4rem 2.8rem; border-radius: 2rem; display: flex; flex-direction: column; align-items: center; gap: 1.6rem;
           background: var(--brand); box-shadow: 0 1.6rem 4rem rgba(10, 0, 30, 0.6); }
  .panel.wide { max-width: 92rem; padding: 2.4rem 3.2rem 2.8rem; }
  .panel h2 { margin: 0; font-size: 2.8rem; font-weight: 800; }
  .menu { display: flex; flex-direction: column; gap: 0.8rem; width: 100%; }
  .buttons { display: flex; gap: 1.4rem; }
  .opt { all: unset; box-sizing: border-box; min-width: 14rem; padding: 0.9rem 1.6rem; border-radius: 1rem; text-align: center; font-size: 1.9rem; font-weight: 700; cursor: pointer; background: rgba(255, 255, 255, 0.14); }
  .opt.focused { background: #fff; color: #2a1150; box-shadow: 0 0 0 0.25rem var(--focus-ring), 0 0 1.6rem var(--accent-glow); }
  .opt.danger.focused { background: #ff5b5b; color: #fff; }
  .confirm-text { margin: 0; font-size: 1.6rem; line-height: 1.45; text-align: center; max-width: 46rem; }
  @keyframes bob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-0.7rem); } }
</style>
