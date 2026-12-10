<script lang="ts">
  import { onMount, tick } from 'svelte';
  import type { PipState, TileState } from '@shared/types';
  import CloseButton from './CloseButton.svelte';
  import Tile from './Tile.svelte';
  import { BACK_KEYS, moveFocus, realMove } from './nav';
  import { VOLUME_ACTIONS, inRows, levelText, moveGridFocus, type AudioLevel, type GridFocus, type VolumeAction } from './pip-controls';

  /**
   * Screen-in-screen: the chooser (main app, then the inset), or a pair's controls. On Home it
   * fills the screen; `overlay` is the pop-up in the panel's window over the app, which keeps
   * playing behind it. `initialPip`: the pair as the opener knows it, so an active pair's
   * controls show at once rather than after main has been asked.
   */
  let { apps, initialBaseId, onclose, overlay = false, initialPip }: { apps: TileState[]; initialBaseId?: string; onclose: () => void; overlay?: boolean; initialPip?: PipState } = $props();
  let stage = $state<'base' | 'inset' | 'controls' | 'starting'>('base');
  let baseId = $state('');
  let focus = $state(0);
  $effect(() => { const selected = focus; void tick().then(() => document.querySelectorAll('.choices button')[selected]?.scrollIntoView({block:'nearest'})); });
  let error = $state('');
  let pipState = $state<PipState>({ active: false });
  // Games are not offered: their windows' classes are not reliably known yet.
  const choices = $derived(apps.filter((app) => app.installed && app.group !== 'games' && app.type !== 'containers' && app.type !== 'piggy' && (stage !== 'inset' || app.id !== baseId)));
  const base = $derived(apps.find((app) => app.id === (pipState.baseId ?? baseId)));
  const inset = $derived(apps.find((app) => app.id === pipState.insetId));

  // ---- the pair's controls: a volume row for each window, then the actions ----
  type Role = 'base' | 'inset';
  /** Each window's own sound: null until main has answered. */
  let levels = $state<Record<Role, AudioLevel | null>>({ base: null, inset: null });
  /** One change at a time per window; holding OK repeats as each finishes. */
  const busy: Record<Role, boolean> = { base: false, inset: false };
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
    });
    return window.sofa.onPip(pipChanged);
  });

  /** The pair changed: gone closes the controls; a different window reads the levels again. */
  function pipChanged(value: PipState) {
    const changed = value.baseId !== pipState.baseId || value.insetId !== pipState.insetId;
    pipState = value;
    if (!value.active && stage === 'controls') onclose();
    else if (value.active && stage === 'controls' && changed) readLevels();
  }

  function showControls() {
    stage = 'controls';
    grid = { row: 0, col: 0 };
    readLevels();
  }

  function readLevels() {
    levels = { base: null, inset: null };
    if (pipState.baseId) void adjust('base', 'get');
    void adjust('inset', 'get');
  }

  /** Main's existing per-app audio: an app's own streams, or the camera viewer's. */
  async function adjust(role: Role, action: 'get' | VolumeAction) {
    if (busy[role]) return;
    busy[role] = true;
    try { levels[role] = await window.sofa.pipAudio(role, action); }
    catch { levels[role] = { available: false, volume: 0, muted: false }; }
    finally { busy[role] = false; }
  }

  async function choose(id: string) {
    error = '';
    if (stage === 'base') { baseId = id; stage = 'inset'; focus = 0; return; }
    if (stage !== 'inset') return;
    stage = 'starting';
    try {
      const result = await window.sofa.pipStart(baseId, id);
      if (result.ok) onclose();
      else { error = result.message ?? 'Couldn’t start screen-in-screen'; stage = 'inset'; }
    } catch { error = 'Couldn’t start screen-in-screen'; stage = 'inset'; }
  }

  async function control(id: string) {
    if (id === 'choose') { stage = 'base'; focus = 0; error = ''; return; }
    try {
      if (id.startsWith('nodie-')) { await window.sofa.pipNodie(id.slice(6) as 'camera' | 'mic' | 'speaker'); onclose(); return; }
      await window.sofa.pipControl(id as 'base' | 'inset' | 'browse' | 'shrink' | 'close-inset' | 'corner' | 'size' | 'stop');
      if (['base', 'inset', 'browse', 'shrink', 'close-inset', 'stop'].includes(id)) onclose();
    } catch { error = 'The app window is no longer available'; }
  }

  function activate() {
    const item = focused;
    if (item.kind === 'volume') { if (levels[item.role]?.available) void adjust(item.role, item.action); }
    else if (item.id) void control(item.id);
  }

  function back() {
    if (stage === 'inset' && !initialBaseId) { stage = 'base'; focus = 0; return; }
    if (stage === 'starting') void window.sofa.pipControl('stop');
    onclose();
  }

  function controlsKey(event: KeyboardEvent) {
    // Holding OK on Down or Up keeps changing the volume; other buttons act once.
    const held = event.key === 'Enter' && focused.kind === 'volume' && focused.action !== 'mute';
    if (event.repeat && !event.key.startsWith('Arrow') && !held) return event.preventDefault();
    if (event.key.startsWith('Arrow')) grid = moveGridFocus(grid, event.key, rowLengths);
    else if (event.key === 'Enter') activate();
    else if (BACK_KEYS.has(event.key)) onclose();
    else return;
    event.preventDefault();
  }

  function onkeydown(event: KeyboardEvent) {
    if (stage === 'controls') return controlsKey(event);
    if (event.repeat && !event.key.startsWith('Arrow')) return event.preventDefault();
    if (event.key.startsWith('Arrow') && stage !== 'starting') focus = moveFocus(focus, event.key, choices.length, 3);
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
  <div class="dim" class:overlay role="dialog" aria-modal="true" aria-label="Screen-in-screen" tabindex="-1" onclick={(e) => { if (e.target === e.currentTarget) onclose(); }}>
    <div class="menu pip-controls">
      <CloseButton onclick={onclose} />
      <h3>{inset?.name ?? 'Inset'} over {base?.name ?? 'main app'}</h3>
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <section class="volume" aria-label="Volume">
        <h4>Volume</h4>
        {#each volumeRows as row, r (row.role)}
          {@const level = levels[row.role]}
          <div class="vol-row" data-role={row.role}>
            <span class="vol-name">{row.name}</span>
            <span class="vol-level" class:muted={level?.available && level.muted}>{levelText(level)}</span>
            {#each VOLUME_ACTIONS as action, c (action)}
              <button class="opt vol" data-action={action} class:f={grid.row === r && grid.col === c} disabled={!level?.available} tabindex="-1"
                      aria-label={`${row.name} ${action === 'mute' ? (level?.muted ? 'unmute' : 'mute') : `volume ${action}`}`}
                      onpointermove={(e) => { if (realMove(e)) grid = { row: r, col: c }; }}
                      onclick={() => { grid = { row: r, col: c }; activate(); }}>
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
                    onpointermove={(e) => { if (realMove(e)) grid = { row, col: c }; }}
                    onclick={() => { grid = { row, col: c }; activate(); }}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d={o.icon} /></svg>
              <span class="text">{o.label}{#if o.hint}<small>{o.hint}</small>{/if}</span>
            </button>
          {/each}
        {/each}
      </div>
      <p class="note">Arrows select · OK chooses · hold OK on Down or Up to keep going · Back closes</p>
    </div>
  </div>
{:else}
  <div class="pip-chooser" class:overlay role="dialog" aria-modal="true" aria-label="Screen-in-screen">
    <h2>Screen-in-screen</h2>
    <p>{stage === 'base' ? '1 · Choose the main app' : stage === 'inset' ? `${initialBaseId ? '' : '2 · '}Choose what to show over ${base?.name ?? 'the main app'}` : 'Opening both apps…'}</p>
    <div class="choices">
      {#each choices as app, index (app.id)}
        <button disabled={stage === 'starting'} class:focused={focus === index} onclick={() => { focus = index; void choose(app.id); }}>
          {#if app.type === 'camera'}
            {#if thumbs[app.id]}<img class="thumb" src={thumbs[app.id]} alt="" />{:else}<span class="thumb"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h12v11H3zM15 10l6-3v11l-6-3z" /></svg></span>{/if}
          {:else}
            <span class="art"><Tile {app} bare /></span>
          {/if}
          <span class="label">{app.name}<small>{app.running ? 'Already open' : app.type === 'camera' ? 'Open camera' : 'Open app'}</small></span>
        </button>
      {/each}
    </div>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <p class="help">Arrows select · OK chooses · Back {stage === 'inset' && !initialBaseId ? 'changes main app' : 'cancels'}<br />Both apps keep running. Menu opens app controls. Green switches the remote.</p>
  </div>
{/if}

<style>
  .pip-chooser { position:fixed; inset:0; z-index:10; background:var(--bg); padding:3rem 6rem; display:flex; flex-direction:column; }
  /* Over the app (the panel's window): the app shows dimly through, as under the panel. */
  .pip-chooser.overlay { background:rgba(5, 7, 10, 0.9); backdrop-filter:blur(0.3rem); }
  h2 { margin:0 0 .5rem; font-size:2.5rem; }
  p { font-size:1.5rem; margin:.8rem 0 1.8rem; }
  .choices { display:grid; grid-template-columns:repeat(3,1fr); gap:1.2rem; overflow-y:auto; min-height:0; padding:.5rem; }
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
  .dim { position:fixed; inset:0; background:rgba(3, 4, 6, 0.72); backdrop-filter:blur(0.3rem); display:flex; align-items:center; justify-content:center; z-index:10; }
  /* Over the app the box is the point: a lighter veil keeps the picture behind it in view. */
  .dim.overlay { background:rgba(3, 4, 6, 0.5); backdrop-filter:none; }
  .menu { position:relative; width:62rem; max-width:94vw; max-height:94vh; overflow-y:auto; border-radius:1.6rem; padding:2.2rem 2.4rem; background:#141922;
          box-shadow:0 0 0 1px #262e3c, 0 2rem 5rem rgba(0, 0, 0, 0.7); box-sizing:border-box; }
  h3 { margin:0 0 1.2rem; font-size:2rem; text-align:center; }
  .menu .error { margin:0 0 1rem; text-align:center; font-size:var(--text-min); }
  h4 { margin:0 0 .6rem; font-size:var(--text-min); font-weight:600; color:var(--muted); text-transform:uppercase; letter-spacing:.08em; }
  .volume { padding:0 0 1.2rem; margin:0 0 1.2rem; border-bottom:1px solid #262e3c; }
  .vol-row { display:grid; grid-template-columns:minmax(0, 1fr) 8.5rem repeat(3, 9.5rem); align-items:center; gap:.8rem; padding:.3rem 0; }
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
