<script lang="ts">
  import { onMount, tick } from 'svelte';
  import type { PipState, TileState } from '@shared/types';
  import CloseButton from './CloseButton.svelte';
  import Tile from './Tile.svelte';
  import { tileArt } from './tile-art.svelte';
  import { BACK_KEYS, moveFocus, realMove } from './nav';
  import { VOLUME_ACTIONS, boxRegion, inRows, levelText, moveGridFocus, volumeRowsStacked, type AudioLevel, type GridFocus, type Rect, type Size, type VolumeAction } from './pip-controls';

  /**
   * Screen-in-screen: the chooser (main app, then the inset), or a pair's controls. On Home it
   * fills the screen; `overlay` is the pop-up in the panel's window over the app, which keeps
   * playing behind it. `initialPip`: the pair as the opener knows it, so an active pair's
   * controls show at once rather than after main has been asked.
   */
  let { apps, initialBaseId, onclose, overlay = false, initialPip, inert = false, showing }: { apps: TileState[]; initialBaseId?: string; onclose: (showing?: number) => void; overlay?: boolean; initialPip?: PipState; inert?: boolean; showing?: number } = $props();
  let stage = $state<'base' | 'inset' | 'controls' | 'starting'>('base');
  let baseId = $state('');
  let focus = $state(0);
  $effect(() => { const selected = focus; void tick().then(() => document.querySelectorAll('.choices button')[selected]?.scrollIntoView({block:'nearest'})); });
  let error = $state('');
  let pipState = $state<PipState>({ active: false });
  // Games are not offered: their windows' classes are not reliably known yet.
  const choices = $derived(apps.filter((app) => app.installed && app.group !== 'games' && app.type !== 'containers' && app.type !== 'piggy' && (stage !== 'inset' || app.id !== baseId)));
  // Wait for the initial pair before requesting pictures. Cameras have their own live stills.
  let ready = $state(false);
  const art = tileArt(() => ready && (stage === 'base' || stage === 'inset') ? choices.filter(app => app.type !== 'camera') : []);
  const base = $derived(apps.find((app) => app.id === (stage === 'controls' ? pipState.baseId : baseId)));
  const inset = $derived(apps.find((app) => app.id === pipState.insetId));

  // ---- the pair's controls: a volume row for each window, then the actions ----
  type Role = 'base' | 'inset';
  /** Each window's own sound: null until main has answered. */
  let levels = $state<Record<Role, AudioLevel | null>>({ base: null, inset: null });
  /**
   * Which pair the levels belong to: a new pair (or main app) starts a new read, and an answer about
   * an earlier one is dropped. One read or change at a time per window and pair; holding OK
   * repeats as each finishes.
   */
  let audioEpoch = 0;
  const busy: Record<Role, number | null> = { base: null, inset: null };
  /** A control is being carried out: its own ending (main's) owns closing, not the pair's change or Back. */
  let acting = false;
  /**
   * This showing of the pop-up is still on screen. Main replaces it with a fresh one when asked
   * again (Red): a control or start still finishing from this one never closes that.
   */
  let mounted = true;
  /** Main's number for the showing this pop-up is in (taken once, as it appears): its dismissal names it. */
  let mine: number | undefined;
  onMount(() => { mine = showing; return () => { mounted = false; }; });
  /** Closes this pop-up (main returns to the app), if it is still the one on screen. */
  function done() { if (mounted) onclose(mine); }
  /** Back while a control was being carried out: it closes once that control has finished. */
  let leaving = $state(false);
  /** Closing (`inert`: main is returning to the app) or about to: keys, clicks and pointing do nothing. */
  const shut = $derived(inert || leaving);
  /** A pinned camera whose main app has closed has only its own row. */
  const volumeRows = $derived<{ role: Role; name: string }[]>([
    ...(pipState.baseId ? [{ role: 'base' as const, name: base?.name ?? 'Main app' }] : []),
    { role: 'inset' as const, name: inset?.name ?? 'Second screen' },
  ]);
  const actions = $derived([
    { id: 'close-inset', icon: 'M6 6l12 12M18 6L6 18', label: `Close second screen · ${inset?.name ?? 'inset app'}`, hint: `Keep ${base?.name ?? 'the main app'} playing` },
    ...(!pipState.pinned ? [{ id: pipState.expanded ? 'shrink' : 'browse', icon: 'M3 4h18v16H3z', label: pipState.expanded ? 'Return to small screen' : `Browse ${inset?.name ?? 'second screen'} full screen`, hint: 'Choose something to play, then return it to the corner' }] : []),
    { id: 'base', icon: 'M3 4h18v16H3z', label: `Control ${base?.name ?? 'main app'}`, hint: 'Arrows and OK go to the main app' },
    ...(!pipState.pinned ? [{ id: 'inset', icon: 'M3 4h18v16H3zM12 11h7v7h-7z', label: `Control ${inset?.name ?? 'inset app'}`, hint: 'Arrows and OK go to the small window' }] : []),
    ...([base, inset].some(a => a?.id === 'nodie') ? [
      {id:'nodie-camera', icon:'M3 7h18v12H3z', label:'Nodie camera on/off', hint: ''},
      {id:'nodie-mic', icon:'M12 4v16', label:'Nodie listening on/off', hint: ''},
      {id:'nodie-speaker', icon:'M4 9h4l5-5v16l-5-5H4z', label:'Nodie voice output on/off', hint: ''},
    ] : []),
    { id: 'corner', icon: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5', label: 'Move to next corner', hint: 'Yellow on the remote' },
    { id: 'size', icon: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5', label: 'Change inset size', hint: 'Blue: 30%, 40% or 50% of the screen width' },
    { id: 'choose', icon: 'M4 4h7v7H4zM13 13h7v7h-7z', label: 'Choose different apps', hint: '' },
    { id: 'stop', icon: 'M6 6l12 12M18 6L6 18', label: 'Stop screen-in-screen', hint: 'Restore both windows · Red on the remote' },
  ]);
  const actionRows = $derived(inRows(actions, 2));
  const rowLengths = $derived([...volumeRows.map(() => VOLUME_ACTIONS.length), ...actionRows.map(row => row.length)]);
  let grid = $state<GridFocus>({ row: 0, col: 0 });
  /** What the highlight is on: a volume button or an action. */
  const focused = $derived(grid.row < volumeRows.length
    ? { kind: 'volume' as const, role: volumeRows[grid.row]!.role, action: VOLUME_ACTIONS[grid.col] ?? 'down' }
    : { kind: 'action' as const, id: actionRows[grid.row - volumeRows.length]?.[grid.col]?.id });
  // ---- over the app: the inset stays in view, the box (and any veil) off its rectangle ----
  let screenSize = $state<Size>({ width: window.innerWidth, height: window.innerHeight });
  let box = $state<HTMLElement>();
  let boxHeight = $state(0);
  /**
   * The inset's rectangle, kept clear: only over the app, with a pair in its corner (not browsing
   * full screen). Main measures it (where the window really is, in this page's pixels).
   */
  const insetArea = $derived<Rect | null>(overlay && pipState.active && pipState.insetId && !pipState.expanded ? pipState.insetRect ?? null : null);
  /** The controls' box is 62% of the width (62rem); its height is measured. */
  const controlsRegion = $derived(boxRegion(screenSize, insetArea, { width: screenSize.width * 0.62, height: boxHeight }));
  /** The chooser fills what it may: always beside, above or below an inset, never under it. */
  const chooserRegion = $derived(boxRegion(screenSize, insetArea, screenSize));
  const chooserCols = $derived(overlay ? 2 : 3);
  /** A box squeezed beside the inset puts each window's name above its controls, so it never vanishes. */
  const stacked = $derived(volumeRowsStacked(screenSize, controlsRegion.width));
  $effect(() => {
    void stage; void volumeRows.length; void actions.length; void error;
    void tick().then(() => { boxHeight = box?.offsetHeight ?? 0; });
  });
  // The highlight stays in view when the box has to scroll (a small region, Nodie's extra controls).
  $effect(() => {
    void grid.row; void grid.col;
    if (stage !== 'controls') return;
    void tick().then(() => box?.querySelector('.opt.f')?.scrollIntoView({ block: 'nearest' }));
  });
  // A window with no sound yet (nothing playing) is asked again every few seconds while the
  // controls are up, so its buttons come alive when it starts playing.
  $effect(() => {
    if (stage !== 'controls') return;
    const timer = setInterval(() => {
      for (const { role } of volumeRows) if (!levels[role]?.available) void adjust(role, 'get');
    }, 2000);
    return () => clearInterval(timer);
  });
  const place = (r: Rect) => `left:${r.x}px;top:${r.y}px;width:${r.width}px;height:${r.height}px`;

  const VOLUME_BUTTONS: Record<VolumeAction, { icon: string; label: string }> = {
    down: { icon: 'M4 9h4l5-5v16l-5-5H4zM16 12h5', label: 'Down' },
    up: { icon: 'M4 9h4l5-5v16l-5-5H4zM16 12h5M18.5 9.5v5', label: 'Up' },
    mute: { icon: 'M4 9h4l5-5v16l-5-5H4zM16 9l5 6M21 9l-5 6', label: 'Mute' },
  };

  // Latest still per camera, so inputs are recognisable at a glance; the icon stays as the fallback.
  let thumbs = $state<Record<string, string>>({});
  onMount(() => {
    for (const app of apps) if (app.type === 'camera' && app.installed) void window.sofa.cameraThumbnail(app.id).then(value => { if (value) thumbs[app.id] = value; }).catch(() => undefined);
    if (initialBaseId && apps.some(app => app.id === initialBaseId && app.group !== 'games')) { baseId = initialBaseId; stage = 'inset'; }
    if (initialPip?.active) { pipState = initialPip; showControls(); }
    const startedAs = stage;
    void window.sofa.pipState().then((value) => {
      if (stage === 'controls') return pipChanged(value);
      pipState = value;
      if (value.active && stage === startedAs) showControls();
    }).finally(() => { ready = true; });
    const resized = () => { screenSize = { width: window.innerWidth, height: window.innerHeight }; };
    window.addEventListener('resize', resized);
    const offPip = window.sofa.onPip(pipChanged);
    return () => { offPip(); window.removeEventListener('resize', resized); };
  });

  /** The pair changed: gone closes the controls; a different window reads the levels again. */
  function pipChanged(value: PipState) {
    const changed = value.baseId !== pipState.baseId || value.insetId !== pipState.insetId;
    pipState = value;
    if (!value.active && stage === 'controls' && !acting) done();
    else if (value.active && stage === 'controls' && changed) readLevels();
  }

  function showControls() {
    stage = 'controls';
    grid = { row: 0, col: 0 };
    readLevels();
  }

  function readLevels() {
    audioEpoch++;
    levels = { base: null, inset: null };
    if (pipState.baseId) void adjust('base', 'get');
    void adjust('inset', 'get');
  }

  /** Main's existing per-app audio: an app's own streams, or the camera viewer's. */
  async function adjust(role: Role, action: 'get' | VolumeAction) {
    if (shut && action !== 'get') return;
    const epoch = audioEpoch;
    if (busy[role] === epoch) return;
    busy[role] = epoch;
    let answer: AudioLevel;
    try { answer = await window.sofa.pipAudio(role, action); }
    catch { answer = { available: false, volume: 0, muted: false }; }
    finally { if (busy[role] === epoch) busy[role] = null; }
    if (epoch === audioEpoch) levels[role] = answer;
  }

  async function choose(id: string) {
    if (shut) return;
    error = '';
    if (stage === 'base') { baseId = id; stage = 'inset'; focus = 0; return; }
    if (stage !== 'inset') return;
    stage = 'starting';
    try {
      const result = await window.sofa.pipStart(baseId, id);
      if (result.ok) done();
      else { error = result.message ?? 'Couldn’t start screen-in-screen'; stage = 'inset'; }
    } catch { error = 'Couldn’t start screen-in-screen'; stage = 'inset'; }
  }

  async function control(id: string) {
    // One control at a time: while one is being carried out (main may be handing the focus on),
    // even Choose different apps waits, so Back can't leave the chooser while it owns the ending.
    if (shut || acting) return;
    if (id === 'choose') { stage = 'base'; focus = 0; error = ''; return; }
    acting = true;
    let handedOff = false;
    try {
      if (id.startsWith('nodie-')) await window.sofa.pipNodie(id.slice(6) as 'camera' | 'mic' | 'speaker');
      else await window.sofa.pipControl(id as 'base' | 'inset' | 'browse' | 'shrink' | 'close-inset' | 'corner' | 'size' | 'stop');
      handedOff = id !== 'corner' && id !== 'size';
    } catch { error = 'The app window is no longer available'; }
    finally {
      acting = false;
      if (handedOff || leaving || !pipState.active) done();
    }
  }

  /**
   * Back, Close or a click outside: the pop-up goes, and main returns to the app. While a control
   * is still being carried out (main may be handing the focus on), that control owns the ending:
   * Back waits for it rather than racing it.
   */
  function close() {
    if (shut) return;
    if (acting) { leaving = true; return; }
    done();
  }

  function activate() {
    if (shut) return;
    const item = focused;
    if (item.kind === 'volume') {
      // No sound yet: OK asks again rather than doing nothing.
      void adjust(item.role, levels[item.role]?.available ? item.action : 'get');
    } else if (item.id) void control(item.id);
  }

  function back() {
    if (shut) return;
    if (stage === 'inset' && !initialBaseId) { stage = 'base'; focus = 0; return; }
    if (stage === 'starting') void window.sofa.pipControl('stop');
    done();
  }

  function controlsKey(event: KeyboardEvent) {
    // Holding OK on Down or Up keeps changing the volume; other buttons act once.
    const held = event.key === 'Enter' && focused.kind === 'volume' && focused.action !== 'mute';
    if (event.repeat && !event.key.startsWith('Arrow') && !held) return event.preventDefault();
    if (event.key.startsWith('Arrow')) grid = moveGridFocus(grid, event.key, rowLengths);
    else if (event.key === 'Enter') activate();
    else if (BACK_KEYS.has(event.key)) close();
    else return;
    event.preventDefault();
  }

  function onkeydown(event: KeyboardEvent) {
    if (shut) return event.preventDefault(); // closing: main is returning to the app
    if (stage === 'controls') return controlsKey(event);
    if (event.repeat && !event.key.startsWith('Arrow')) return event.preventDefault();
    if (event.key.startsWith('Arrow') && stage !== 'starting') focus = moveFocus(focus, event.key, choices.length, chooserCols);
    else if (event.key === 'Enter' && stage !== 'starting') { const app = choices[focus]; if (app) void choose(app.id); }
    else if (BACK_KEYS.has(event.key)) back();
    else return;
    event.preventDefault();
  }
</script>

<svelte:window {onkeydown} />

{#if stage === 'controls'}
  <!-- A click on the dimmed area around the box closes it, as Back does. -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="dim" class:overlay class:holed={!!insetArea} class:shut role="dialog" aria-modal="true" aria-label="Screen-in-screen" tabindex="-1" onclick={(e) => { if (e.target === e.currentTarget) close(); }}>
    {#if insetArea}
      <!-- The inset shows through, never veiled; a click on it does nothing (the camera takes no input). -->
      <div class="hole" role="presentation" style={place(insetArea)} onclick={(e) => e.stopPropagation()}></div>
    {/if}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div class="place" role="presentation" style={place(controlsRegion)} onclick={(e) => { if (e.target === e.currentTarget) close(); }}>
    <div class="menu pip-controls" bind:this={box}>
      <CloseButton onclick={close} />
      <h3>{inset?.name ?? 'Inset'} over {base?.name ?? 'main app'}</h3>
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <section class="volume" aria-label="Volume">
        <h4>Volume</h4>
        {#each volumeRows as row, r (row.role)}
          {@const level = levels[row.role]}
          <div class="vol-row" class:stacked data-role={row.role}>
            <span class="vol-name">{row.name}</span>
            <span class="vol-level" class:muted={level?.available && level.muted}>{levelText(level)}</span>
            {#each VOLUME_ACTIONS as action, c (action)}
              <button class="opt vol" data-action={action} class:f={grid.row === r && grid.col === c} disabled={!level?.available} tabindex="-1"
                      aria-label={`${row.name} ${action === 'mute' ? (level?.muted ? 'unmute' : 'mute') : `volume ${action}`}`}
                      onpointermove={(e) => { if (!shut && realMove(e)) grid = { row: r, col: c }; }}
                      onclick={() => { if (shut) return; grid = { row: r, col: c }; activate(); }}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d={VOLUME_BUTTONS[action].icon} /></svg>
                <span>{action === 'mute' && level?.muted ? 'Unmute' : VOLUME_BUTTONS[action].label}</span>
              </button>
            {/each}
          </div>
        {/each}
        {#if !pipState.baseId}<p class="note">Main app closed: open an app to hear and control it.</p>{/if}
      </section>
      <div class="options">
        {#each actionRows as items, r (r)}
          {#each items as o, c (o.id)}
            {@const row = volumeRows.length + r}
            <button class="opt" data-id={o.id} class:f={grid.row === row && grid.col === c} tabindex="-1"
                    onpointermove={(e) => { if (!shut && realMove(e)) grid = { row, col: c }; }}
                    onclick={() => { if (shut) return; grid = { row, col: c }; activate(); }}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d={o.icon} /></svg>
              <span class="text">{o.label}{#if o.hint}<small>{o.hint}</small>{/if}</span>
            </button>
          {/each}
        {/each}
      </div>
      <p class="note">Arrows select · OK chooses · hold OK on Down or Up to keep going · Back closes</p>
    </div>
    </div>
  </div>
{:else}
  <div class="pip-chooser" class:overlay class:shut class:starting={stage === 'starting'} class:holed={!!insetArea && stage !== 'starting'} role="dialog" aria-modal="true" aria-label="Screen-in-screen" style:--cols={chooserCols}>
    {#if insetArea && stage !== 'starting'}<div class="hole" role="presentation" style={place(insetArea)}></div>{/if}
    <div class="chooser-body" style={insetArea && stage !== 'starting' ? place(chooserRegion) : undefined}>
    <div class="chooser-card">
    {#if overlay}<CloseButton onclick={back} />{/if}
    <h2>Screen-in-screen</h2>
    <p>{stage === 'base' ? '1 · Choose the main app' : stage === 'inset' ? `${initialBaseId ? '' : '2 · '}Choose what to show over ${base?.name ?? 'the main app'}` : 'Opening both apps…'}</p>
    {#if stage !== 'starting'}
    <div class="choices">
      {#each choices as app, index (app.id)}
        <button class:focused={focus === index} onclick={() => { if (shut) return; focus = index; void choose(app.id); }}>
          {#if app.type === 'camera'}
            {#if thumbs[app.id]}<img class="thumb" src={thumbs[app.id]} alt="" />{:else}<span class="thumb"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h12v11H3zM15 10l6-3v11l-6-3z" /></svg></span>{/if}
          {:else}
            <span class="art"><Tile {app} art={art[app.id]} bare /></span>
          {/if}
          <span class="label">{app.name}<small>{app.running ? 'Already open' : app.type === 'camera' ? 'Open camera' : 'Open app'}</small></span>
        </button>
      {/each}
    </div>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <p class="help">Arrows select · OK chooses · Back {stage === 'inset' && !initialBaseId ? 'changes main app' : 'cancels'}{#if !overlay}<br />Both apps keep running. Menu opens app controls. Green switches the remote.{/if}</p>
    {/if}
    </div>
    </div>
  </div>
{/if}

<style>
  .pip-chooser { position:fixed; inset:0; z-index:10; background:var(--bg); }
  .chooser-body { position:absolute; inset:0; padding:3rem 6rem; display:flex; flex-direction:column; box-sizing:border-box; }
  .chooser-card { display:contents; }
  /* Leave the app visible around the card, including while the inset opens. */
  .pip-chooser.overlay { --veil:rgba(3, 4, 6, 0.32); background:var(--veil); }
  .overlay .chooser-body { align-items:center; justify-content:center; padding:1.5rem; }
  .overlay .chooser-card { position:relative; display:flex; flex-direction:column; width:56rem; max-width:100%; max-height:100%;
    background:#141922; border-radius:1.6rem; box-sizing:border-box; padding:2rem; box-shadow:0 0 0 1px #343d4b, 0 2rem 5rem #0008; }
  .overlay h2 { font-size:2rem; margin:0 4rem 0 0; }
  .overlay .choices { grid-template-columns:repeat(2,minmax(0,1fr)); gap:.8rem; }
  .overlay .choices button { padding:.9rem; min-height:5.6rem; gap:.9rem; font-size:1.45rem; }
  .overlay .label { overflow-wrap:anywhere; }
  .overlay .help, .starting p { margin:.8rem 0 0; }
  .overlay.starting .chooser-card { width:34rem; }
  /* With an inset in its corner the veil goes round it (.hole), and the chooser beside it. */
  .pip-chooser.holed { background:transparent; backdrop-filter:none; }
  h2 { margin:0 0 .5rem; font-size:2.5rem; }
  p { font-size:1.5rem; margin:.8rem 0 1.8rem; }
  .choices { display:grid; grid-template-columns:repeat(var(--cols, 3),1fr); gap:1.2rem; overflow-y:auto; min-height:0; padding:.5rem; }
  .choices button { all:unset; background:#1b212c; border-radius:.8rem; padding:1.4rem 1.6rem; font-size:1.6rem; border:.15rem solid transparent; }
  .choices button { display:flex; align-items:center; gap:1.2rem; box-sizing:border-box; min-height:6.4rem; }
  .thumb { width:7.2rem; aspect-ratio:16 / 9; flex-shrink:0; border-radius:.45rem; object-fit:cover; background:#142c39; color:#8cdef1; display:flex; align-items:center; justify-content:center; }
  .thumb svg { width:2.2rem; height:2.2rem; fill:none; stroke:currentColor; stroke-width:1.5; stroke-linejoin:round; }
  /* The app's home-screen artwork, scaled down, so apps are recognisable at a glance. */
  .art { width:7.2rem; flex-shrink:0; }
  .art :global(.slot) { --ts:.36; }
  .label { min-width:0; }
  .choices button small { display:block; font-size:var(--text-min); margin-top:.3rem; color:var(--muted); }
  .choices button.focused { background:var(--accent); border-color:var(--focus-ring); color:var(--accent-contrast); box-shadow:0 0 1.2rem var(--accent-glow); font-weight:700; }
  .choices button.focused small { color:var(--accent-contrast); }
  .choices button:disabled { opacity:.45; }
  .help { font-size:var(--text-min); color:var(--muted); line-height:1.7; }
  .error { color:#ffb1b1; }

  /* The pair's controls: the same box as Sofa's menus (Menu.svelte). */
  /* Closing: nothing under the pointer reacts (keys and clicks are refused as well). */
  .shut { pointer-events:none; }
  .dim { position:fixed; inset:0; background:rgba(3, 4, 6, 0.72); backdrop-filter:blur(0.3rem); display:flex; align-items:center; justify-content:center; z-index:10; }
  /* Over the app the box is the point: a lighter veil keeps the picture behind it in view. */
  .dim.overlay { --veil:rgba(3, 4, 6, 0.32); background:var(--veil); backdrop-filter:none; }
  .dim.holed { background:transparent; }
  /* A clear window onto the inset; its shadow is the veil everywhere else. Shadows take no clicks. */
  .hole { position:absolute; border-radius:.4rem; box-shadow:0 0 0 200vmax var(--veil); }
  /* Where the box may go (pip-controls boxRegion): centred in it, and shrunk to it if need be. */
  .place { position:absolute; display:flex; align-items:center; justify-content:center; padding:1.5vw; box-sizing:border-box; }
  .place .menu { max-width:100%; max-height:100%; }
  .menu { position:relative; width:62rem; max-width:94vw; max-height:94vh; overflow-y:auto; border-radius:1.6rem; padding:2.2rem 2.4rem; background:#141922;
          box-shadow:0 0 0 1px #262e3c, 0 2rem 5rem rgba(0, 0, 0, 0.7); box-sizing:border-box; }
  h3 { margin:0 0 1.2rem; font-size:2rem; text-align:center; }
  .menu .error { margin:0 0 1rem; text-align:center; font-size:var(--text-min); }
  h4 { margin:0 0 .6rem; font-size:var(--text-min); font-weight:600; color:var(--muted); text-transform:uppercase; letter-spacing:.08em; }
  .volume { padding:0 0 1.2rem; margin:0 0 1.2rem; border-bottom:1px solid #262e3c; }
  .vol-row { display:grid; grid-template-columns:minmax(0, 1fr) 8.5rem repeat(3, 9.5rem); align-items:center; gap:.8rem; padding:.3rem 0; }
  /* Squeezed beside a large inset: the name on its own line, the level and buttons sharing the one below. */
  .vol-row.stacked { grid-template-columns:8.5rem repeat(3, minmax(0, 1fr)); gap:.4rem .8rem; padding:.5rem 0; }
  .vol-row.stacked .vol-name { grid-column:1 / -1; }
  .vol-row.stacked .vol-level { text-align:left; }
  .vol-name { font-size:1.5rem; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .vol-level { font-size:1.5rem; font-variant-numeric:tabular-nums; text-align:right; color:var(--muted); }
  .vol-level.muted { color:#ffb1b1; font-weight:700; }
  .options { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:.8rem 1.2rem; }
  .opt { all:unset; display:flex; align-items:center; gap:1.2rem; padding:1.1rem 1.4rem; border-radius:1rem; font-size:1.5rem; background:#1b212c;
         width:100%; box-sizing:border-box; transition:transform 120ms, background 120ms; cursor:default; }
  .opt.vol { justify-content:center; gap:.7rem; padding:.9rem 1rem; }
  .opt:disabled { opacity:.45; }
  .opt svg { width:1.8rem; height:1.8rem; fill:none; stroke:currentColor; stroke-width:2.2; stroke-linecap:round; stroke-linejoin:round; flex:none; }
  .text { display:flex; flex-direction:column; }
  .text small { font-size:var(--text-min); font-weight:400; color:var(--muted); margin-top:.2rem; }
  .opt.f { background:var(--accent); color:var(--accent-contrast); box-shadow:0 0 0 .15rem var(--focus-ring), 0 0 1.8rem var(--accent-glow); font-weight:700; transform:scale(1.03); }
  .opt.f .text small { color:var(--accent-contrast); }
  /* The highlight resting on a button with nothing to control yet: a quiet outline, not the accent. */
  .opt.f:disabled { background:#1b212c; color:inherit; font-weight:400; transform:none; box-shadow:0 0 0 .15rem #3a4456; }
  .note { margin:1.2rem 0 0; font-size:var(--text-min); color:var(--muted); text-align:center; }
  .volume .note { margin:.6rem 0 0; text-align:left; }
</style>
