<script lang="ts">
  import RemoteIcon from './RemoteIcon.svelte';
  import { onMount, tick } from 'svelte';
  import type { KeepPlayingState, PanelState, RunningAppRow, TileState, PipState } from '@shared/types';
  import Tile from './Tile.svelte';
  import { tileArt } from './tile-art.svelte';
  import Keyboard from './Keyboard.svelte';
  import { BACK_KEYS, backKeyEvent, movePanelFocus, type PanelFocus } from './nav';
  import { keepPlayingLabel, keepPlayingShown } from './keep-playing';
  import { Visits, closeStep, confirmingAfterRefresh, focusAfterRefresh, moveCloseFocus, rowNote, CloseAppsList, type Confirming } from './close-apps';

  /**
   * The slide-up panel: lives in its own transparent window over the bottom third
   * of the screen while an app keeps playing. `demo` draws a fake video behind it.
   */
  let { demo = null }: { demo?: string | null } = $props();

  let allApps = $state<TileState[]>([]);
  /** Games stay on the home screen's Games row only (they would also take the 1-9 numbers here). */
  const apps = $derived(allApps.filter(app => app.group !== 'games'));
  /** Artwork of the tiles shown: the row's, and (only while Close apps… is up) a running game's. Cameras keep their icon here. */
  const art = tileArt(() => [
    ...apps.filter(app => app.type !== 'camera'),
    ...(closingApps && !keyboard ? allApps.filter(app => app.group === 'games' && runningRows.some(row => row.id === app.id)) : []),
  ]);
  let currentAppId = $state<string | null>(null);
  /** Menu → "Close apps…": the running apps, which one has the focus, and the playing one asking "Close X?". */
  let closingApps = $state(false);
  let runningRows = $state<RunningAppRow[]>([]);
  let closeFocus = $state(0);
  let confirming = $state<Confirming | null>(null);
  let closeBusy = false;
  /** Answers from an earlier opening of the list are dropped. */
  const visits = new Visits();
  function showRows(rows: RunningAppRow[]) {
    // "Close X?" goes with its row: dropped if that row has gone or changed, never moved to another.
    confirming = confirmingAfterRefresh(rows, confirming);
    closeFocus = focusAfterRefresh(rows, runningRows[closeFocus]?.id ?? null, closeFocus);
    runningRows = rows;
  }
  /** The list as main reads it: on opening, and with (and a little after) each close. */
  const closeList = new CloseAppsList(() => window.sofa.runningApps(), showRows);
  function openCloseApps() {
    closingApps = true;
    confirming = null;
    closeFocus = 0;
    runningRows = [];
    visits.start();
    closeList.start();
  }
  /** Close apps is over, however it ended (Back, Home, the panel hidden): nothing more is read or shown. */
  function endCloseApps() {
    visits.end();
    closeList.stop();
    closingApps = false;
    confirming = null;
  }
  function leaveCloseApps() {
    endCloseApps();
    const i = actions.findIndex(a => a.id === 'close-apps');
    focus = { row: 1, index: Math.max(0, i) };
  }
  function chooseRow() {
    const row = runningRows[closeFocus];
    if (!row || closeBusy) return;
    const step = closeStep(row, confirming);
    // The first OK only asks "Close X?", for the snapshot the row was listed with.
    if ('ask' in step) { confirming = step.ask; return; }
    const token = visits.token;
    closeBusy = true;
    confirming = null;
    // The second OK: main closes it only if it is still what the row showed ('changed' otherwise: the list is read again).
    // Its rows are shown if main read them after the list shown (main's stamp), whichever answers first.
    const visit = closeList.current;
    void window.sofa.closeRunningApp(row.id, step.close)
      .then(({ outcome, home, stamp, rows }) => {
        if (!visits.fresh(token)) return;
        if (home) { endCloseApps(); return; }
        closeList.apply(visit, { stamp, rows });
        if (outcome === 'closed') closeList.afterClosed(); // its window may linger after it was told to close
      })
      // Never left showing a row that may be gone: read the list again.
      .catch(() => { if (visits.fresh(token)) closeList.readNow(); })
      .finally(() => (closeBusy = false));
  }
  function closeAppsKey(e: KeyboardEvent) {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const next = moveCloseFocus(closeFocus, e.key, runningRows.length);
      if (next !== closeFocus) confirming = null;
      closeFocus = next;
    } else if (e.key === 'Enter') chooseRow();
    else if (BACK_KEYS.has(e.key)) leaveCloseApps();
    else if (!e.key.startsWith('Arrow')) return;
    e.preventDefault();
  }
  $effect(() => {
    if (!closingApps) return;
    const index = closeFocus;
    void tick().then(() => document.querySelectorAll('.running > .running-app')[index]?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  });
  /** "Keep playing when I leave" for the app under the panel: null where main doesn't offer it. */
  let keepPlaying = $state<KeepPlayingState | null>(null);
  let keepPlayingBusy = false;
  /** Write the other choice; main answers with the setting as it is now (unchanged, with a toast, if it couldn't save). */
  function toggleKeepPlaying() {
    const target = keepPlaying;
    if (!target || keepPlayingBusy) return;
    keepPlayingBusy = true;
    void window.sofa.setKeepPlaying(target.appId, !target.on)
      .then(({ appId, on }) => { if (keepPlaying?.appId === appId) keepPlaying = { appId, on }; })
      .catch(() => undefined)
      .finally(() => (keepPlayingBusy = false));
  }
  let keyboard = $state(false);
  let pip = $state<PipState>({ active: false });
  let selectingScreen = $state(false);
  let selectedScreen = $state<'base' | 'inset'>('base');
  /** The second screen's own volume, shown on its buttons so it can be changed over the video. */
  let insetAudio = $state<{ available: boolean; volume: number; muted: boolean }>({ available: false, volume: 0, muted: false });
  let audioBusy = false;
  function refreshInsetAudio() {
    if (!pip.active || audioBusy) return;   // a change in flight returns the newer level
    if (demo) { insetAudio = { available: true, volume: 40, muted: false }; return; }
    void window.sofa.pipAudio('inset', 'get').then(value => { if (!audioBusy) insetAudio = value; }).catch(() => (insetAudio = { available: false, volume: 0, muted: false }));
  }
  function insetVolume(action: 'up' | 'down' | 'mute') {
    if (audioBusy) return;   // one change at a time; holding OK repeats as each finishes
    audioBusy = true;
    void window.sofa.pipAudio('inset', action).then(value => (insetAudio = value)).catch(() => undefined).finally(() => (audioBusy = false));
  }
  const mainApp = $derived(apps.find(a => a.id === pip.baseId));
  const insetApp = $derived(apps.find(a => a.id === pip.insetId));
  const insetWidth = $derived([30, 40, 50][pip.size ?? 0] ?? 30);
  const insetRight = $derived([0, 3].includes(pip.corner ?? 0));
  const insetBottom = $derived((pip.corner ?? 0) < 2);
  let focus = $state<PanelFocus>({ row: 0, index: 0 });
  $effect(() => {
    const row = focus.row;
    const index = focus.index;
    void tick().then(() => {
      document.querySelectorAll(row === 0 ? '.tiles > .slot' : '.actions > button')[index]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  });
  const current = $derived(allApps.find((a) => a.id === currentAppId) ?? null);
  /** Shown on the quieter/louder buttons: the second screen's level, or that it's muted. */
  const level = $derived(!insetAudio.available ? '' : insetAudio.muted ? ' (muted)' : ` (${insetAudio.volume}%)`);
  const actions = $derived([
    { id: 'close', icon: 'M6 6l12 12M18 6L6 18', label: current ? `Close ${current.name}` : 'Close app', enabled: !!current },
    { id: 'close-apps', icon: 'M4 5h16M4 12h16M4 19h9M16 16l5 5M21 16l-5 5', label: 'Close apps…', enabled: true },
    { id: 'pointer', icon: 'M4 3l6 17 3-7 7-3z', label: 'Remote pointer', enabled: !!current },
    { id: 'keyboard', icon: 'M3 6h18v12H3zM7 10h1m3 0h1m3 0h1M7 14h10', label: 'Keyboard / mic', enabled: !!current },
    ...(keepPlayingShown(keepPlaying, currentAppId) ? [{ id: 'keep-playing', icon: 'M9 18V5l12-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM21 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z', label: keepPlayingLabel(keepPlaying), enabled: true }] : []),
    { id: 'pip', icon: 'M3 4h18v16H3zM12 11h7v7h-7z', label: 'Screen-in-screen', enabled: true },
    ...(pip.active ? [
      { id: 'inset-down', icon: 'M4 9h4l5-5v16l-5-5H4zM16 12h5', label: `${insetApp?.name ?? 'Second screen'} quieter${level}`, enabled: insetAudio.available },
      { id: 'inset-up', icon: 'M4 9h4l5-5v16l-5-5H4zM16 12h5M18.5 9.5v5', label: `${insetApp?.name ?? 'Second screen'} louder${level}`, enabled: insetAudio.available },
      { id: 'inset-mute', icon: 'M4 9h4l5-5v16l-5-5H4zM16 9l5 6M21 9l-5 6', label: `${insetAudio.muted ? 'Unmute' : 'Mute'} ${insetApp?.name ?? 'second screen'}`, enabled: insetAudio.available },
      { id: 'close-inset', icon: 'M6 6l12 12M18 6L6 18', label: 'Close second screen', enabled: true },
      // A pinned camera can't be browsed full screen (PipMenu hides this too).
      ...(!pip.pinned ? [{ id: pip.expanded ? 'shrink' : 'browse', icon: 'M3 4h18v16H3z', label: pip.expanded ? 'Return to small screen' : 'Browse second screen', enabled: true }] : []),
    ] : []),
    { id: 'nodie', icon: 'M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zM19 12a7 7 0 0 1-14 0M12 19v3', label: 'Talk to Nodie', enabled: true },
    { id: 'guide', icon: '', label: 'Remote guide', enabled: true },
  ]);

  function apply(state: PanelState) {
    allApps = state.apps;
    currentAppId = state.currentAppId;
    keepPlaying = state.keepPlaying ?? null;
    visits.end();
    closeList.stop();
    closingApps = false;
    confirming = null;
    pip = state.pip ?? (demo === 'pip' ? { active: true, baseId: 'netflix', insetId: 'jellyfin', focused: 'base', corner: 0, size: 0 } : { active: false });
    selectingScreen = false;
    selectedScreen = pip.focused ?? 'base';
    refreshInsetAudio();
    const i = state.apps.filter(app => app.group !== 'games').findIndex((a) => a.id === currentAppId);
    focus = { row: 0, index: i >= 0 ? i : 0 };
  }

  function choose() {
    if (focus.row === 0) {
      const a = apps[focus.index];
      if (a) void window.sofa.openApp(a.id);
    } else if (actions[focus.index]?.id === 'close' && current) {
      void window.sofa.closeApp(current.id);
    } else if (focus.row === 1 && actions[focus.index]?.id === 'nodie') {
      void window.sofa.panelTalk();
    } else if (focus.row === 1 && actions[focus.index]?.id === 'guide') {
      void window.sofa.panelGuide();
    } else if (focus.row === 1 && actions[focus.index]?.id === 'pointer' && current) {
      void window.sofa.panelPointer();
    } else if (focus.row === 1 && actions[focus.index]?.id === 'keyboard' && current) {
      void window.sofa.keyboardOpen();
    } else if (focus.row === 1 && actions[focus.index]?.id === 'close-apps') {
      openCloseApps();
    } else if (focus.row === 1 && actions[focus.index]?.id === 'keep-playing') {
      toggleKeepPlaying();
    } else if (focus.row === 1 && actions[focus.index]?.id === 'pip') {
      void window.sofa.pipShow();
    } else if (focus.row === 1 && ['inset-down', 'inset-up', 'inset-mute'].includes(actions[focus.index]?.id ?? '')) {
      if (insetAudio.available) insetVolume(({ 'inset-down': 'down', 'inset-up': 'up', 'inset-mute': 'mute' } as const)[actions[focus.index]!.id as 'inset-down' | 'inset-up' | 'inset-mute']);
    } else if (focus.row === 1 && ['close-inset', 'browse', 'shrink'].includes(actions[focus.index]?.id ?? '')) {
      void window.sofa.pipControl(actions[focus.index]!.id as 'close-inset' | 'browse' | 'shrink');
    }
  }

  function onkeydown(e: KeyboardEvent) {
    if (keyboard) return;
    if (closingApps) {
      if (e.repeat && !e.key.startsWith('Arrow')) return e.preventDefault();
      return closeAppsKey(e);
    }
    // Holding OK on quieter/louder keeps changing the volume; other buttons act once.
    const volumeHeld = e.key === 'Enter' && focus.row === 1 && ['inset-down', 'inset-up'].includes(actions[focus.index]?.id ?? '');
    if (e.repeat && !e.key.startsWith('Arrow') && !volumeHeld) return e.preventDefault();
    if (pip.active && selectingScreen) {
      if (e.key === 'Enter') void window.sofa.pipControl(selectedScreen);
      else if (e.key === 'ArrowDown' && selectedScreen === 'inset') selectingScreen = false;
      else if (e.key.startsWith('Arrow')) {
        const towardsInset = e.key === (insetRight ? 'ArrowRight' : 'ArrowLeft') || e.key === (insetBottom ? 'ArrowDown' : 'ArrowUp');
        selectedScreen = towardsInset ? 'inset' : 'base';
      } else if (BACK_KEYS.has(e.key)) void window.sofa.panelDismiss();
      else return;
      e.preventDefault(); return;
    }
    if (pip.active && e.key === 'ArrowUp' && focus.row === 0) { selectingScreen = true; e.preventDefault(); return; }
    // Up from the top row leaves the panel, back to what's playing above it.
    if (e.key === 'ArrowUp' && focus.row === 0) { if (!e.repeat) void window.sofa.panelDismiss(); e.preventDefault(); return; }
    if (e.key.startsWith('Arrow')) focus = movePanelFocus(focus, e.key, apps.length, actions.length);
    else if (e.key === 'Enter') choose();
    else if (/^[1-9]$/.test(e.key) && !e.ctrlKey && !e.altKey) {
      const a = apps[Number(e.key) - 1];
      if (a) void window.sofa.openApp(a.id);
    } else if (BACK_KEYS.has(e.key)) void window.sofa.panelDismiss();
    else return;
    e.preventDefault();
  }

  onMount(() => {
    if (demo === 'keyboard') keyboard = true;
    const offKeyboard = window.sofa.onKeyboard((visible) => keyboard = visible);
    const offPanel = window.sofa.onPanel(apply);
    const offPip = window.sofa.onPip(value => { pip = value; if (!value.active) selectingScreen = false; refreshInsetAudio(); });
    const offAction = window.sofa.onAction((e) => {
      if (e.action === 'back') onkeydown(backKeyEvent());
    });
    // Home's apps changing never reads the Close apps list: reading it pushes them again.
    const offApps = window.sofa.onApps((a) => (allApps = a));
    // Hidden however it went (main sends this on the window's hide): Close apps stops. A blur
    // alone doesn't: main keeps the panel up through some (just shown, a window handoff).
    const offHidden = window.sofa.onPanelHidden(endCloseApps);
    void window.sofa.listApps().then((a) => apply({ apps: a, currentAppId: demo ? 'netflix' : currentAppId, keepPlaying }));
    return () => { offKeyboard(); offPanel(); offApps(); offHidden(); offAction(); offPip(); };
  });
</script>

<svelte:window {onkeydown} />

{#if demo}<div class="video"></div>{/if}

{#if pip.active && selectingScreen && !keyboard}
  <div class="screen-selection" aria-label="Choose screen to control">
    <button class="main-screen" class:selected={selectedScreen === 'base'} onclick={() => void window.sofa.pipControl('base')}><span>Control {mainApp?.name ?? 'main app'}</span></button>
    <button class="inset-screen" class:selected={selectedScreen === 'inset'} style:width={pip.expanded ? 'calc(100vw - 1rem)' : `min(${insetWidth}vw, calc((100vh - 3vw) * 16 / 9))`} style:height={pip.expanded ? 'calc(100vh - 1rem)' : null} style:left={pip.expanded ? '.5rem' : insetRight ? 'auto' : '1.5vw'} style:right={pip.expanded ? 'auto' : insetRight ? '1.5vw' : 'auto'} style:top={pip.expanded ? '.5rem' : insetBottom ? 'auto' : '1.5vw'} style:bottom={pip.expanded ? 'auto' : insetBottom ? '1.5vw' : 'auto'} onclick={() => void window.sofa.pipControl('inset')}><span>Control {insetApp?.name ?? 'inset app'}</span></button>
    <p class="screen-help">Arrows choose a screen · OK controls it · Down from inset opens app controls · Back cancels</p>
  </div>
{/if}

{#if !keyboard && !(pip.active && selectingScreen)}
  <!-- For a mouse: the panel can be opened from the bottom edge, so a click above it goes back. -->
  <button class="backdrop" tabindex="-1" aria-label={`Return to ${current?.name ?? 'the app'}`} onclick={() => { endCloseApps(); void window.sofa.panelDismiss(); }}></button>
{/if}

<div class="panel" class:screen-selecting={pip.active && selectingScreen && !keyboard} class:demo class:keyboard-open={keyboard} role="dialog" aria-label="Launcher panel">
  {#if keyboard}
    <Keyboard demo={demo === 'keyboard'} />
  {:else}
  {#if closingApps}
  <div class="head">
    <span class="title">Close apps<small> · running now</small></span>
    <span class="hints"><span>OK, then OK again, closes · <span class="k"><RemoteIcon name="back" /></span>Back returns to the menu</span></span>
  </div>
  <div class="running" aria-label="Running apps">
    {#each runningRows as row, i (row.id)}
      {@const tile = allApps.find(a => a.id === row.id)}
      <button class="running-app" class:f={i === closeFocus} class:asking={confirming?.id === row.id} tabindex="-1"
              onclick={() => { if (closeFocus !== i) confirming = null; closeFocus = i; chooseRow(); }}>
        <span class="running-art">{#if tile}<Tile app={tile} art={art[tile.id]} bare />{/if}</span>
        <span class="running-name">{row.name}</span>
        {#if rowNote(row, confirming)}<span class="running-note" class:playing={row.playing && confirming?.id !== row.id}>{rowNote(row, confirming)}</span>{/if}
      </button>
    {:else}
      <p class="running-empty">No apps are running.</p>
    {/each}
  </div>
  {:else}
  <div class="head">
    <span class="title">Sofa Launcher{#if current}<small> · watching <b>{current.name}</b></small>{/if}</span>
    <span class="hints">
      <span>{#if pip.active}Up chooses a screen{:else}Up returns to {current?.name ?? 'the app'}{/if} · <span class="k"><RemoteIcon name="menu" />/<RemoteIcon name="back" /></span>Menu/Back close · <span class="k"><RemoteIcon name="home" /></span>Home</span>
    </span>
  </div>
  <div class="tiles">
    {#each apps as app, i (app.id)}
      <div class="slot" class:now={app.id === currentAppId}>
        <Tile {app} index={i} art={art[app.id]} compact focused={focus.row === 0 && i === focus.index} onclick={() => { focus = { row: 0, index: i }; choose(); }} />
        {#if app.id === currentAppId}<span class="badge"><RemoteIcon name="play" /> now</span>{/if}
      </div>
    {/each}
  </div>
  <div class="actions">
    {#each actions as a, i (a.id)}
      <button class="act" class:f={focus.row === 1 && i === focus.index} class:off={!a.enabled} tabindex="-1"
              onclick={() => { focus = { row: 1, index: i }; choose(); }}>
        {#if a.id === 'guide'}<RemoteIcon name="info" />{:else if a.id === 'nodie'}<RemoteIcon name="record" />{:else}<svg viewBox="0 0 24 24" aria-hidden="true"><path d={a.icon} /></svg>{/if}{a.label}
      </button>
    {/each}
  </div>
  {/if}
  {/if}
</div>

<style>
  .panel.screen-selecting { visibility:hidden; }
  .screen-selection { position:fixed; inset:0; z-index:5; pointer-events:none; }
  .screen-selection button { position:fixed; background:transparent; border:.2rem solid #667080; border-radius:1rem; pointer-events:auto; color:white; }
  .main-screen { inset:.5rem; }
  .inset-screen { aspect-ratio:16 / 9; }
  .screen-selection .selected { border:.3rem solid var(--accent); box-shadow:0 0 1.2rem var(--accent-glow), inset 0 0 1.2rem var(--accent-glow); }
  .screen-selection span { position:absolute; left:1rem; top:1rem; padding:.6rem 1rem; border-radius:.5rem; background:#141922; font-size:1.4rem; font-weight:700; }
  .screen-selection .selected span { background:var(--accent); color:var(--accent-contrast); }
  .screen-help { position:fixed; top:4rem; left:4rem; background:#141922; color:white; border-radius:.5rem; padding:.7rem 1rem; font-size:var(--text-min); }
  /* Demo backdrop: pretend video, so the screenshot shows the panel in context. */
  .video { position: fixed; inset: 0; background:
    radial-gradient(60% 80% at 70% 40%, rgba(255, 170, 80, 0.35), transparent 60%),
    radial-gradient(50% 70% at 20% 70%, rgba(30, 90, 160, 0.45), transparent 60%),
    linear-gradient(180deg, #1a1410, #2a1c14 50%, #0e0a08); }

  /* Everything above the panel: invisible, and only there to take a mouse click. */
  .backdrop { all: unset; position: fixed; inset: 0 0 35% 0; }

  /* A little over a third of the screen: room for tiles big enough to read from the sofa. */
  .panel { position: fixed; left: 0; right: 0; bottom: 0; height: 35%; padding: 1.2rem 4rem 1.1rem; display: flex; flex-direction: column; gap: 0.5rem;
           background: linear-gradient(rgba(5, 7, 10, 0) 0%, rgba(5, 7, 10, 0.94) 14%, #07090d 70%); }
  .panel.demo { height: 35%; }
  .panel.keyboard-open { height: 62%; }
  .head { display: flex; justify-content: space-between; align-items: baseline; }
  .title { font-size: 1.5rem; font-weight: 600; }
  .title small { font-size: var(--text-min); font-weight: 400; color: var(--muted); margin-left: 0.3rem; }
  .title b { color: #fff; font-weight: 600; }
  .title { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .hints { display: flex; gap: 2rem; font-size: var(--text-min); color: #9aa4b6; white-space: nowrap; flex: none; margin-left: 2rem; }
  .k { display: inline-flex; align-items: center; justify-content: center; min-width: 1.9rem; height: 1.9rem; padding: 0 0.45rem; margin-right: 0.5rem;
       border-radius: 0.45rem; background: #222a38; color: #fff; font-weight: 700; font-size: var(--text-min); vertical-align: middle; }
  /* Smaller tiles: the home tiles scaled down (--ts), so they look the same. Sized to fill the panel
     between the title and the buttons, with about seven and a half in view so the next one peeks in. */
  /* The row scrolls sideways and, like the Home rows, runs to both screen edges through the panel's
     4rem side padding, so a tile partly in view is cut by the screen itself. Its own side padding
     (kept clear by scroll-padding) puts the first tile under the title and keeps the focused tile's
     enlarged ring well inside the screen. */
  .tiles { --ts: 0.58; display: grid; grid-auto-flow: column; grid-auto-columns: 11.2rem; gap: 1.2rem; padding: 0.9rem 4.6rem .4rem; margin-inline: -4rem;
           overflow-x:auto; scrollbar-width:none; scroll-padding-inline: 4.6rem; flex-shrink: 0; }
  .tiles :global(.slot) { --ts: 0.58; }
  /* Names stay readable from the sofa rather than shrinking with the tile. */
  .tiles :global(.label) { margin-top: 0.55rem; font-size: var(--text-min); line-height: 1.25; }
  .slot { position: relative; }
  .badge { position: absolute; left: 50%; top: -0.8rem; transform: translateX(-50%); padding: 0.1rem 0.8rem; border-radius: 2rem; z-index: 2; line-height: 1.2;
           background: var(--accent); color: var(--accent-contrast); font-size: var(--text-min); font-weight: 800; letter-spacing: 0.03em; white-space: nowrap;
           box-shadow: 0 0.2rem 0.6rem rgba(0, 0, 0, 0.5); }
  .actions { display: flex; gap: 1rem; margin-top: auto; overflow-x:auto; padding:.4rem .8rem; margin-inline:-.4rem; scroll-padding-inline:.8rem; scrollbar-width:none; flex-shrink:0; }
  .act { all: unset; display: inline-flex; align-items: center; gap: 0.7rem; padding: 0.75rem 1.4rem; border-radius: 2rem; font-size: var(--text-min); font-weight: 600;
         background: #1b212c; box-shadow: 0 0 0 1px #2a3240 inset; transition: transform 120ms, background 120ms; white-space:nowrap; flex-shrink:0; }
  .act svg { width: 1.4rem; height: 1.4rem; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
  .act.off { color: #8b95a8; }
  /* Close apps: one row of cards, like the tiles, each with its picture, name and a short note. */
  .running { display:flex; gap:1.2rem; overflow-x:auto; scrollbar-width:none; padding:.9rem .4rem .4rem; flex:1; align-items:flex-start; scroll-padding-inline:.8rem; }
  .running-app { all:unset; flex:none; width:12rem; display:flex; flex-direction:column; gap:.45rem; padding:.7rem; border-radius:1rem; background:#141922; box-shadow:inset 0 0 0 1px #2a3240;
                 transition:transform 120ms, background 120ms; }
  .running-art :global(.slot) { --ts:.62; }
  .running-name { font-size:var(--text-min); font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .running-note { font-size:var(--text-min); color:var(--muted); line-height:1.2; }
  .running-note.playing { color:var(--accent); }
  .running-app.f { background:#1f2734; transform:scale(1.04); box-shadow:0 0 0 .25rem var(--focus-ring), 0 0 2rem var(--accent-glow); opacity:1; }
  .running-app.asking { background:#3a1418; box-shadow:0 0 0 .25rem #ff5c5c, 0 0 2rem rgba(255, 92, 92, .45); }
  .running-app.asking .running-note { color:#ffd2d2; font-weight:700; }
  .running-empty { font-size:var(--text-min); color:var(--muted); }
  .act.f { background: var(--accent); color: var(--accent-contrast); transform: scale(1.04); box-shadow: 0 0 0 0.25rem var(--focus-ring), 0 0 2rem var(--accent-glow); }
</style>
