<script lang="ts">
  import { FILTER_FOR_BUTTON } from '@shared/containers';
  import RemoteIcon from './lib/RemoteIcon.svelte';
  import { onMount, tick } from 'svelte';
  import type { ActionContext, ActionEvent, BackgroundControl, BackgroundView, TileState } from '@shared/types';
  import Tile from './lib/Tile.svelte';
  import PowerMenu from './lib/PowerMenu.svelte';
  import SettingsMenu from './lib/SettingsMenu.svelte';
  import RemoteGuide from './lib/RemoteGuide.svelte';
  import ButtonTest from './lib/ButtonTest.svelte';
  import About from './lib/About.svelte';
  import PipMenu from './lib/PipMenu.svelte';
  import ContainersView from './lib/ContainersView.svelte';
  import PiggyView from './lib/piggy/PiggyView.svelte';
  import VoiceBarDemo from './lib/VoiceBarDemo.svelte';
  import MicDotDemo from './lib/MicDotDemo.svelte';
  import MutedBadge from './lib/MutedBadge.svelte';
  import Snow from './lib/Snow.svelte';
  import { createClock } from './lib/clock.svelte';
  import { backKeyEvent, isBack, isOk, moveFocus, moveRowFocus, moveWrappedFocus, realMove } from './lib/nav';
  import { keepOrder, orderCameras } from './lib/camera-order';
  import { TilePictures } from './lib/tile-pictures';
  import { STRIP_BUTTONS, entersStrip, moveStripFocus, stripHeading, stripLabel, stripLine } from './lib/background-strip';

  /** `demo` (from the URL hash) opens a screen with fake data for the docs screenshots. */
  let { demo = null }: { demo?: string | null } = $props();

  type Screen = 'home' | 'guide' | 'button-test' | 'about' | 'pip' | 'containers' | 'piggy';
  interface Guide { context: ActionContext; appName?: string }

  const COLS = 6;
  const clock = createClock();
  let machineName = $state('');
  /** The system's sound is muted (the desktop's own volume display is hidden under Home). */
  let systemMuted = $state(false);
  let version = $state('');
  let apps = $state<TileState[]>([]);
  type RowId = 'apps' | 'games' | 'cameras';
  let focusRow = $state<RowId>('apps');
  const isLaunchApp = (app: TileState) => app.type !== 'camera' && app.group !== 'games';
  const launchApps = $derived(apps.filter(isLaunchApp));
  const gameApps = $derived(apps.filter(app => app.group === 'games'));
  /** Latest camera stills (data URLs) by tile id, kept fresh by main while Home is in front. */
  let cameraStills = $state<Record<string, string>>({});
  /** Camera tiles that may play live now: main lists them only while Home is in front. */
  let liveCameras = $state<string[]>([]);
  const cameraTiles = $derived(apps.filter(app => app.type === 'camera'));
  /** The Cameras row as last drawn: while focus is on (or returns to) that row its order holds still. */
  let shownCameraOrder: string[] = [];
  const cameraApps = $derived(focusRow === 'cameras'
    ? keepOrder(cameraTiles, shownCameraOrder)
    : orderCameras(cameraTiles, id => !!cameraStills[id]));
  $effect(() => { shownCameraOrder = cameraApps.map(app => app.id); });
  /** Apps always; Games and Cameras only when there are some. One row: the wrapped grid. */
  const rows = $derived([
    { id: 'apps' as RowId, label: 'Apps', cls: 'app-row', items: launchApps },
    ...(gameApps.length ? [{ id: 'games' as RowId, label: 'Games', cls: 'game-row', items: gameApps }] : []),
    ...(cameraApps.length ? [{ id: 'cameras' as RowId, label: 'Cameras', cls: 'camera-row', items: cameraApps }] : []),
  ]);
  const grid = $derived(rows.length === 1);
  /** Games but no cameras: the Apps grid still wraps (up to two rows of six), with the Games row below.
      More apps than that use the one-line rows instead, so nothing ever scrolls vertically. */
  const wrapped = $derived(!cameraApps.length && gameApps.length > 0 && launchApps.length <= COLS * 2);
  const rowIndex = $derived(Math.max(0, rows.findIndex(row => row.id === focusRow)));
  let focus = $state(0);
  let launchCovered = $state(false);
  let launchPending = $state(false);
  let footerFocus = $state<number | null>(null);
  /** The kept app playing behind Home (main/background-player.ts): the strip above the tiles, or null. */
  let background = $state<BackgroundView | null>(null);
  const backgroundTile = $derived(background ? apps.find(app => app.id === background!.appId) : undefined);
  /** Which of the strip's buttons has the focus; null: the focus is on the tiles or the footer. */
  let stripFocus = $state<number | null>(null);
  $effect(() => { if (!background) stripFocus = null; });
  /** A strip button, for the app the strip shows: main refuses it if that is no longer the one behind. */
  function control(action: BackgroundControl) {
    const appId = background?.appId;
    if (!appId) return;
    if (action === 'open') {
      if (launchCovered || launchPending) return;
      launchPending = true; // as for a tile: one open at a time
      void window.sofa.backgroundControl('open', appId).finally(() => { launchPending = false; });
    } else void window.sofa.backgroundControl(action, appId);
  }
  /** Tile artwork (data URLs) of games, and of apps that have their own `art`. */
  let gameArt = $state<Record<string, string | undefined>>({});
  const pictures = new TilePictures(id => window.sofa.gameArt(id), (id, picture) => { gameArt[id] = picture; });
  $effect(() => pictures.update(apps));
  const footerButtons = [
    { action: 'cameraToggle', icon: 'red', label: 'Screen-in-screen' },
    { action: 'nodieTalk', icon: 'record', label: 'Nodie' },
    { action: 'menu', icon: 'menu', label: 'Menu' },
    { action: 'info', icon: 'info', label: 'Help' },
    { action: 'power', icon: 'power', label: 'Power' },
  ] as const;
  let power = $state(false);
  /** The power menu opened straight at "Switch account?" (Input on Home). */
  let powerStart = $state<'switch' | null>(null);
  let menu = $state(false);
  let screen = $state<Screen>('home');
  let pipBaseId = $state<string | undefined>();
  let guide = $state<Guide>({ context: 'home' });
  const running = $derived(apps.filter((a) => a.running).length);
  const overlay = $derived(power || menu || screen !== 'home');
  // `power` too: the power menu and its confirmations must not be interrupted by local control.
  $effect(() => { void window.sofa.overlayChanged(overlay, power); });
  $effect(() => {
    const selector = `.${rows[rowIndex]?.cls ?? 'app-row'} > .app-slot`;
    const index = focus;
    if (footerFocus !== null || stripFocus !== null) { pointerTile = null; return; }
    // Still the tile the mouse highlighted (an app update can re-run this): leave it where it is.
    if (pointerTile === `${rows[rowIndex]?.id}:${index}`) return;
    pointerTile = null;
    void tick().then(() => document.querySelectorAll(selector)[index]?.scrollIntoView({block:'nearest',inline:'nearest'}));
  });

  // The tile the mouse gave the highlight to ("row:index"), until the highlight moves on. It is
  // under the pointer already: scrolling it into view would slide it away from the pointer (and the
  // next small movement would pick its neighbour).
  let pointerTile: string | null = null;
  /** The mouse moved over a tile: it takes the highlight, exactly as the remote's arrows would give it. */
  function hover(row: RowId, i: number) {
    if (footerFocus === null && stripFocus === null && focusRow === row && focus === i) return;
    pointerTile = `${row}:${i}`; footerFocus = stripFocus = null; focusRow = row; focus = i;
  }

  function open(i: number, row: RowId = 'apps') {
    const a = rows.find(r => r.id === row)?.items[i];
    if (a && !launchCovered && !launchPending) {
      // Lock immediately, before the round trip to main can report the cover.
      launchPending = true;
      void window.sofa.openApp(a.id).finally(() => { launchPending = false; });
    }
  }

  function openGuide(g: Guide) {
    power = menu = false;
    guide = g;
    screen = 'guide';
  }

  function closeGuide() {
    screen = 'home';
    void window.sofa.guideClosed(); // main returns to the app the guide was opened over, if any
  }

  function goHome() {
    launchPending = false;
    footerFocus = stripFocus = null;
    if (focusRow !== 'apps') { focusRow = 'apps'; focus = Math.min(focus, Math.max(0, launchApps.length - 1)); }
    power = menu = false;
    screen = 'home';
  }

  function onAction(e: ActionEvent) {
    // The Docker view filters by the coloured buttons (main sends them here only while it is open).
    if (screen === 'containers' && (e.action === 'cameraToggle' || e.action === 'cameraNext' || e.action === 'cameraCorner' || e.action === 'blue')) {
      window.dispatchEvent(new CustomEvent('sofa-containers-filter', { detail: FILTER_FOR_BUTTON[e.action] }));
      return;
    }
    switch (e.action) {
      case 'cameraToggle':
        power = menu = false;
        pipBaseId = e.appId;
        screen = 'pip';
        return;
      case 'back':
        if (screen === 'button-test') return;
        // Use the same window handlers as keyboard Back, including the active overlay.
        window.dispatchEvent(backKeyEvent());
        return;
      case 'home':
        return goHome();
      case 'power':
        menu = false;
        if (screen !== 'home') screen = 'home';
        powerStart = null;
        power = !power;
        return;
      case 'switchAccount':
        if (screen !== 'home' || menu) return;
        if (power) { power = false; return; }
        powerStart = 'switch';
        power = true;
        return;
      case 'menu':
        power = false;
        if (screen !== 'home') screen = 'home';
        menu = !menu;
        return;
      case 'info':
        if (screen === 'guide') closeGuide();
        else openGuide({ context: e.context, appName: e.appName });
        return;
    }
  }

  function onkeydown(e: KeyboardEvent) {
    if (launchCovered || launchPending) { e.preventDefault(); return; }
    if (overlay) return; // the open screen handles its own keys
    // A held OK / digit / Back must not fire repeatedly (arrows may repeat, for scrolling).
    if (e.repeat && !e.key.startsWith('Arrow')) return e.preventDefault();
    if (e.key.startsWith('Arrow') && stripFocus !== null) {
      // The strip: Left/Right between its buttons, Down back to the tile Up came from.
      stripFocus = moveStripFocus(stripFocus, e.key);
    } else if (e.key.startsWith('Arrow')) {
      const before = `${focusRow}:${focus}:${footerFocus}`;
      const onFooter = footerFocus !== null;
      if (wrapped) {
        const next = moveWrappedFocus({ row: rowIndex, index: focus, footer: footerFocus }, e.key, [launchApps.length, gameApps.length], COLS, footerButtons.length);
        focusRow = rows[next.row]?.id ?? 'apps';
        focus = next.index;
        footerFocus = next.footer;
      } else if (!grid) {
        // Single-line rows (Apps, Games, Cameras) above the footer.
        const next = moveRowFocus({ row: rowIndex, index: focus, footer: footerFocus }, e.key, rows.map(row => row.items.length), footerButtons.length);
        focusRow = rows[next.row]?.id ?? 'apps';
        focus = next.index;
        footerFocus = next.footer;
      } else if (footerFocus !== null) {
        if (e.key === 'ArrowLeft') footerFocus = Math.max(0, footerFocus - 1);
        else if (e.key === 'ArrowRight') footerFocus = Math.min(footerButtons.length - 1, footerFocus + 1);
        else if (e.key === 'ArrowUp') footerFocus = null;
      } else if (e.key === 'ArrowDown' && (launchApps.length === 0 || Math.floor(focus / COLS) === Math.floor((launchApps.length - 1) / COLS))) {
        footerFocus = Math.min(focus % COLS, footerButtons.length - 1);
      } else focus = moveFocus(focus, e.key, launchApps.length, COLS);
      // Up from the top line of tiles: the "Playing in the background" strip, when there is one.
      if (entersStrip(e.key, !!background, onFooter, before !== `${focusRow}:${focus}:${footerFocus}`)) stripFocus = 0;
    } else if (isOk(e)) {
      if (stripFocus !== null) control(STRIP_BUTTONS[stripFocus]!);
      else if (footerFocus !== null) {
        const action = footerButtons[footerFocus]!.action;
        if (action === 'cameraToggle') void window.sofa.pipShow();
        else void window.sofa.activateAction(action);
      }
      else open(focus, focusRow);
    } else if (/^[1-9]$/.test(e.key) && !e.ctrlKey && !e.altKey) {
      const i = Number(e.key) - 1;
      if (i < launchApps.length) { footerFocus = stripFocus = null; focusRow = 'apps'; focus = i; open(i); }
    } else if (isBack(e)) {
      void window.sofa.returnToLastApp();
    } else return;
    e.preventDefault();
  }

  onMount(() => {
    void window.sofa.appearance().then((state) => { version = state.version; machineName = state.hostname ?? ''; });
    void window.sofa.listApps().then((a) => (apps = a));
    const offApps = window.sofa.onApps((a) => {
      apps = a;
      // Keep focus on a tile that still exists (a row can empty, e.g. a game uninstalled).
      const inRow = (row: RowId) => a.filter(app => row === 'apps' ? isLaunchApp(app) : row === 'games' ? app.group === 'games' : app.type === 'camera').length;
      if (focusRow !== 'apps' && inRow(focusRow) === 0) focusRow = 'apps';
      const length = inRow(focusRow);
      if (focus >= length) focus = Math.max(0, length - 1);
    });
    const offCover = window.sofa.onLaunchCover(covered => {
      launchCovered = covered;
      if (!covered) launchPending = false;
    });
    const offAction = window.sofa.onAction(onAction);
    void window.sofa.background().then((view) => (background = view)).catch(() => undefined);
    const offBackground = window.sofa.onBackground((view) => (background = view));
    void window.sofa.systemMuted().then((muted) => (systemMuted = muted)).catch(() => undefined);
    const offMute = window.sofa.onSystemMute((muted) => (systemMuted = muted));
    // The Docker tile (opened here, from the panel or `sofa-launcher open`): main shows Home, then this.
    const offContainers = window.sofaContainers.onShow(() => { power = menu = false; screen = 'containers'; });
    // The Lightning Piggy tile, the same way.
    const offPiggy = window.sofaPiggy.onShow(() => { power = menu = false; screen = 'piggy'; });
    // Artwork downloaded after the tile was first drawn.
    const offArt = window.sofa.onGameArt(({ appId, value }) => { gameArt[appId] = value; });
    void window.sofa.cameraStills().then(stills => { cameraStills = { ...stills, ...cameraStills }; }).catch(() => undefined);
    const offStill = window.sofa.onCameraStill(({ appId, value }) => {
      if (value) cameraStills[appId] = value;
      else delete cameraStills[appId];
    });
    void window.sofa.cameraTiles.ids().then(ids => { liveCameras = ids; }).catch(() => undefined);
    const offLive = window.sofa.cameraTiles.onIds(ids => { liveCameras = ids; });
    if (demo === 'button-test') screen = 'button-test';
    else if (demo === 'guide') openGuide({ context: 'app', appName: 'Netflix' });
    else if (demo === 'menu' || demo === 'edit-home') menu = true;
    else if (demo === 'pip') screen = 'pip';
    else if (demo === 'containers') screen = 'containers';
    else if (demo?.startsWith('piggy')) screen = 'piggy';
    return () => { offApps(); offCover(); offAction(); offBackground(); offArt(); offStill(); offLive(); offContainers(); offPiggy(); offMute(); clock.stop(); };
  });
</script>

<svelte:window {onkeydown} />

<!-- Behind everything on Home: it must stay ahead of <main> in the page. -->
<Snow />
<main class:rows={!grid && !wrapped} class:wrapped class:has-games={gameApps.length > 0 && !wrapped} class:compact={rows.length > 2}>
  <header>
    <div class="greet">{clock.greeting}<small>{machineName ? `${machineName} · ` : ''}{running} {running === 1 ? 'app' : 'apps'} running</small></div>
    <div class="status">{#if systemMuted}<MutedBadge />{/if}<div class="clock">{clock.time}<small>{clock.date}</small></div></div>
  </header>

  {#if background}
    <!-- The one kept app playing behind Home: Up from the top tiles reaches it. -->
    <section class="background" class:active={stripFocus !== null} class:paused={background.state !== 'playing'} aria-label={stripHeading(background)}>
      {#if backgroundTile}<span class="background-art"><Tile app={backgroundTile} bare art={gameArt[backgroundTile.id]} /></span>{/if}
      <span class="background-text">
        <small><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>{stripHeading(background)}</small>
        <b>{background.name}</b>
        {#if stripLine(background)}<span class="background-title">{stripLine(background)}</span>{/if}
      </span>
      {#each STRIP_BUTTONS as button, index (button)}
        <button class="background-button" class:focused={stripFocus === index} tabindex="-1"
                onpointermove={(e) => { if (realMove(e) && stripFocus !== index) { footerFocus = null; stripFocus = index; } }}
                onclick={() => { footerFocus = null; stripFocus = index; control(button); }}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            {#if button === 'toggle'}<path d={background.state === 'playing' ? 'M8 5v14M16 5v14' : 'M7 4l13 8-13 8z'} />
            {:else if button === 'stop'}<path d="M6 6h12v12H6z" />
            {:else}<path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6" />{/if}
          </svg>{stripLabel(background, button)}
        </button>
      {/each}
    </section>
  {/if}

  {#each rows as row (row.id)}
    {#if row.id !== 'apps'}<h2>{row.label}</h2>{/if}
    <section class="row {row.cls}" aria-label={row.label}>
      {#each row.items as app, i (app.id)}
        <!-- Only apps take the 1-9 numbers. -->
        <div class="app-slot"><Tile {app} index={row.id === 'apps' ? i : 99} art={row.id === 'cameras' ? cameraStills[app.id] : gameArt[app.id]} live={row.id === 'cameras' && screen === 'home' && liveCameras.includes(app.id)} focused={footerFocus === null && stripFocus === null && focusRow === row.id && i === focus} onhover={() => hover(row.id, i)} onclick={() => { footerFocus = stripFocus = null; focusRow = row.id; focus = i; open(i, row.id); }} /></div>
      {:else}
        <p class="empty">No apps yet. Add some to <code>~/.config/sofa-launcher/config.toml</code>.</p>
      {/each}
    </section>
  {/each}

  <footer class="hints">
    <span><span class="k">1–9</span>Apps</span>
    {#each footerButtons as button, index}
      <button class="footer-button" class:right={button.action === 'power'} class:focused={footerFocus === index} onpointermove={(e) => { if (realMove(e) && footerFocus !== index) { stripFocus = null; footerFocus = index; } }} onclick={() => { footerFocus = index; if (button.action === 'cameraToggle') void window.sofa.pipShow(); else void window.sofa.activateAction(button.action); }}><span class="k"><RemoteIcon name={button.icon} /></span>{button.label}</button>
    {/each}
    <!-- For a mouse: the brand opens About (the remote reaches it through Settings). -->
    <button class="brand" tabindex="-1" aria-label="About Sofa Launcher" onclick={() => (screen = 'about')}>
      <!-- Cropped to the artwork (strokes included), so its height is exactly the height set in the styles. -->
      <svg class="brand-mark" viewBox="74 114 364 300" aria-hidden="true">
        <rect x="88" y="128" width="336" height="228" rx="36" fill="none" stroke="currentColor" stroke-width="28"/>
        <path d="M220 196 L312 242 L220 288 Z" fill="currentColor" stroke="currentColor" stroke-width="16" stroke-linejoin="round"/>
        <path d="M176 400 H336" stroke="currentColor" stroke-width="28" stroke-linecap="round"/>
      </svg>
      <span class="brand-text">
        <span class="brand-name">Sofa Launcher</span>
        <span class="version">v{version}</span>
      </span>
    </button>
  </footer>
</main>

{#if power}<PowerMenu start={powerStart} onclose={() => (power = false)} />{/if}
{#if menu}
  <SettingsMenu
    onclose={() => (menu = false)}
    initial={demo === 'edit-home' ? 'edit-home' : undefined}
    onchoose={(id) => { if (id === 'guide') openGuide({ context: 'home' }); else screen = id; }}
  />
{/if}
{#if screen === 'guide'}<RemoteGuide context={guide.context} appName={guide.appName} onclose={closeGuide} />{/if}
{#if screen === 'button-test'}<ButtonTest demo={demo === 'button-test'} onclose={() => (screen = 'home')} />{/if}
{#if screen === 'about'}<About onclose={() => (screen = 'home')} />{/if}
{#if screen === 'containers'}<ContainersView onclose={() => (screen = 'home')} />{/if}
{#if screen === 'piggy'}<PiggyView {demo} onclose={() => (screen = 'home')} />{/if}
{#if demo?.startsWith('voice')}<VoiceBarDemo {demo} />{/if}
{#if demo?.startsWith('mic-dot')}<MicDotDemo {demo} />{/if}
{#if screen === 'pip'}<PipMenu {apps} initialBaseId={pipBaseId} onclose={() => (screen = 'home')} />{/if}

<style>
  /* --edge is the side margin; the sideways-scrolling rows bleed through it to the screen edges. */
  main { position: relative; --edge: 4rem; height: 100%; padding: 3.2rem var(--edge); }
  header { display: flex; justify-content: space-between; align-items: baseline; }
  .greet { font-size: 2.6rem; font-weight: 600; letter-spacing: -0.02em; }
  .greet small { display: block; font-size: 1.25rem; font-weight: 400; color: var(--muted); margin-top: 0.3rem; }
  /* Time over date, both against the right edge, mirroring the greeting and its line on the left. */
  .clock { font-size: 3.2rem; font-weight: 300; letter-spacing: -0.03em; text-align: right; line-height: 1.1; font-variant-numeric: tabular-nums; }
  .status { display: flex; align-items: flex-start; gap: 1.8rem; }
  .status :global(.muted) { margin-top: 0.75rem; }
  .clock small { display: block; font-size: var(--text-min); font-weight: 400; letter-spacing: 0; color: var(--muted); margin-top: 0.3rem; }
  .row { margin-top: 7rem; display: grid; grid-template-columns: repeat(6, 1fr); gap: 3rem 1.6rem; }
  /* Two or three rows (Apps plus Games and/or Cameras): each is one line that scrolls sideways,
     and the focus ring sits inside the tile so the scrolling row can never clip it. The row runs
     to both screen edges (negative margin through main's --edge), so a tile partly in view is cut
     by the screen itself; side padding of --edge plus --inset keeps the first tile in line with the
     greeting, and the same scroll-padding brings the focused tile back inside that line. */
  .rows .row { --inset:.7rem; grid-template-columns:none; grid-auto-flow:column; grid-auto-columns:calc((100% - 7.6rem) / 5); gap:1.6rem; overflow-x:auto; scrollbar-width:none;
               padding:1rem calc(var(--edge) + var(--inset)); margin-inline:calc(-1 * var(--edge)); scroll-padding-inline:calc(var(--edge) + var(--inset)); margin-top:2rem; }
  .rows h2 + .row { margin-top:0; }
  /* The highlighted tile still grows a little (8%, not the grid's 12%), well inside the --edge
     that scroll-padding keeps clear, so the ring never reaches the screen edge. */
  .rows .row :global(.focused .tile) { transform:scale(1.08); box-shadow:none; --inner-ring:block; }
  .has-games .row { --inset:.6rem; }
  /* Three rows: smaller tiles so everything fits on a 16:9 screen above the footer. */
  .compact .row { grid-auto-columns:calc((100% - 5 * 1.2rem - 1rem) / 6); gap:1.2rem; padding-block:.7rem .5rem; margin-top:1.2rem; }
  .compact .row :global(.slot) { --ts:.8; }
  .compact .row :global(.camera) { width:2.9rem; height:2.9rem; }
  .compact h2 { margin-top:.5rem; font-size:1.25rem; }
  /* Games, no cameras: the plain home's six-column Apps grid, closer to the header, then the
     Games row lined up with it and scrolling sideways. Both use the inner focus ring and a small growth (8%),
     which the scrolling row has room for and the two rows look alike. */
  .wrapped .row { margin-top:1rem; gap:1rem 1.6rem; padding:.5rem 1rem; margin-inline:-1rem; }
  /* The Games row runs to the screen edges like the rows above, its first tile under the first app. */
  .wrapped .game-row { grid-template-columns:none; grid-auto-flow:column; grid-auto-columns:calc((100% - 5 * 1.6rem) / 6);
                       overflow-x:auto; scrollbar-width:none; margin-top:.2rem;
                       padding-inline:var(--edge); margin-inline:calc(-1 * var(--edge)); scroll-padding-inline:var(--edge); }
  .wrapped h2 { margin-top:.4rem; }
  .wrapped .row :global(.focused .tile) { transform:scale(1.08); box-shadow:none; --inner-ring:block; }
  .camera-row :global(.focused .tile) { background:var(--accent); color:var(--accent-contrast); }
  h2 { margin:1.2rem 0 0 .6rem; font-size:1.5rem; color:var(--muted); }
  .empty { grid-column: 1 / -1; font-size: 1.6rem; color: var(--muted); }
  .hints { position: absolute; left: 0; right: 0; bottom: 0; padding: 1.3rem 4rem; display: flex; align-items: center; gap: 2.4rem;
           font-size: var(--text-min); color: #9aa4b6; background: linear-gradient(transparent, rgba(0, 0, 0, 0.55)); }
  /* The app's own mark, quiet enough not to compete with the tiles or the footer hints. */
  .brand { align-self: center; display: inline-flex; align-items: center; gap: 0.6rem; white-space: nowrap;
           border: 0; padding: 0; background: none; font: inherit; color: inherit; text-align: left; cursor: pointer; }
  .brand:hover .brand-name { color: #fff; } .brand:hover .version { color: #c3cad8; }
  /* One line, name then version, both at the smallest readable size; the mark is as tall as the hint keys. */
  .brand-mark { height: 1.9rem; width: calc(1.9rem * 364 / 300); flex: none; color: var(--accent); }
  .brand-text { display: flex; align-items: baseline; gap: 0.5rem; }
  .brand-name { font-size: var(--text-min); font-weight: 600; letter-spacing: 0.01em; color: #c3cad8; }
  .version { font-size: var(--text-min); color: var(--muted); font-variant-numeric: tabular-nums; }
  .right { margin-left: auto; }
  .footer-button { all:unset; display:inline-flex; align-items:center; border-radius:0.6rem; padding:0.4rem 0.6rem; margin:-0.4rem -0.6rem; }
  .footer-button.right { margin-left:auto; }
  .footer-button.focused { background:var(--accent); color:var(--accent-contrast); box-shadow:0 0 0 0.16rem var(--focus-ring),0 0 1.2rem var(--accent-glow); font-weight:700; }
  /* "Playing in the background": a quiet pill at the top centre, between the greeting and the clock.
     Absolutely placed, so the rows below never move when it comes or goes. */
  .background { position:absolute; top:3rem; left:50%; transform:translateX(-50%); max-width:44rem; display:flex; align-items:center; gap:1rem;
                padding:.55rem .7rem .55rem .55rem; border-radius:1.1rem; background:rgba(13, 17, 24, .82); box-shadow:inset 0 0 0 1px #2a3240, 0 .6rem 1.6rem rgba(0, 0, 0, .4); }
  .background.active { box-shadow:inset 0 0 0 1px color-mix(in srgb, var(--accent) 45%, #2a3240), 0 .6rem 1.6rem rgba(0, 0, 0, .4); }
  .background-art { width:6rem; flex:none; }
  .background-art :global(.slot) { --ts:.32; }
  .background-text { display:flex; flex-direction:column; min-width:0; line-height:1.2; }
  .background-text small { display:inline-flex; align-items:center; gap:.45rem; font-size:var(--text-min); color:var(--muted); white-space:nowrap; }
  .background-text b { font-size:1.45rem; font-weight:700; color:#fff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .background-title { font-size:var(--text-min); color:#c3cad8; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:20rem; }
  /* Three bars that move while it plays and lie still while it is paused. */
  .eq { display:inline-flex; align-items:flex-end; gap:.12rem; height:.9rem; }
  .eq i { width:.2rem; height:100%; background:var(--accent); border-radius:.1rem; animation:eq 900ms ease-in-out infinite alternate; transform-origin:bottom; }
  .eq i:nth-child(2) { animation-delay:-300ms; } .eq i:nth-child(3) { animation-delay:-600ms; }
  .paused .eq i { animation:none; transform:scaleY(.35); background:var(--muted); }
  @keyframes eq { from { transform:scaleY(.3); } to { transform:scaleY(1); } }
  @media (prefers-reduced-motion: reduce) { .eq i { animation:none; transform:scaleY(.6); } }
  .background-button { all:unset; display:inline-flex; align-items:center; gap:.45rem; flex:none; padding:.5rem .85rem; border-radius:.7rem; font-size:var(--text-min); font-weight:600;
                       color:#d7dde8; background:#1b212c; box-shadow:inset 0 0 0 1px #2a3240; white-space:nowrap; }
  .background-text + .background-button { margin-left:.4rem; }
  .background-button svg { width:1.15rem; height:1.15rem; fill:none; stroke:currentColor; stroke-width:2.4; stroke-linecap:round; stroke-linejoin:round; }
  .background-button.focused { background:var(--accent); color:var(--accent-contrast); box-shadow:0 0 0 .16rem var(--focus-ring), 0 0 1.2rem var(--accent-glow); font-weight:700; }
  .k { display: inline-flex; align-items: center; justify-content: center; min-width: 2.1rem; height: 2.1rem; padding: 0 0.5rem;
       margin-right: 0.5rem; border-radius: 0.5rem; background: #222a38; color: #fff; font-weight: 700; font-size: var(--text-min); }
</style>
