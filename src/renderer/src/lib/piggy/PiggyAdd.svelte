<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { cameraProblem, DEFAULT_ZOOM, listCameras, openCamera, scanKeyAction, stepZoom, stopStream, watchForCode, ZOOM_LEVELS, type CameraChoice, type Zoom } from './qr-scan';
  import { qrPath, shortUrl } from './qr-code';
  import { nwcIcon } from './art';

  /**
   * Adding a wallet. First (the usual way): this screen shows a QR code, the phone's own camera
   * opens a one-time page on this PC, and the connection string is pasted there; it goes from
   * the phone straight to main, never through this page. Or scan the wallet's own QR code with
   * a camera on this PC, or paste a connection copied on this PC (main reads the clipboard
   * itself). A scanned code goes to main once and is not kept here; main answers with the id.
   */
  let { canAdd, addBlocked, demo = false, startScanning = false, onadded, onclose }: {
    canAdd: boolean; addBlocked?: string; demo?: boolean; startScanning?: boolean;
    onadded: (id: string) => void; onclose: () => void;
  } = $props();

  // svelte-ignore state_referenced_locally
  let step = $state<'pair' | 'scan'>(startScanning ? 'scan' : 'pair');
  let message = $state('');
  let busy = $state(false);

  // ---- the phone page (pair step only) ----
  /** The page's address (for the QR code); '' while there is none. */
  let pairUrl = $state('');
  /** Why there is no page (no home network, the code expired…); '' while getting one. */
  let pairProblem = $state('');
  const qr = $derived(pairUrl ? qrPath(pairUrl) : null);
  let pairGeneration = 0;

  /** The buttons under the code: a new code when there is none, the TV camera, or paste. */
  type Alt = 'retry' | 'camera' | 'paste';
  const alts = $derived<Alt[]>(pairProblem ? ['retry', 'camera', 'paste'] : ['camera', 'paste']);
  const ALT_LABEL: Record<Alt, string> = { retry: 'Get a new code', camera: 'Use the TV camera instead', paste: 'Paste on this PC' };
  let choice = $state(0);

  async function startPairing() {
    const mine = ++pairGeneration;
    pairUrl = ''; pairProblem = ''; message = '';
    const result = await window.sofaPiggy.pairing(true).catch(() => ({ ok: false as const, message: 'The launcher could not make a code' }));
    if (mine !== pairGeneration || step !== 'pair') { if (result.ok && mine === pairGeneration) void window.sofaPiggy.pairing(false); return; }
    if (result.ok) pairUrl = result.url; else pairProblem = result.message;
    choice = 0;
  }

  function stopPairing() {
    pairGeneration++;
    pairUrl = '';
    void window.sofaPiggy.pairing(false);
  }

  // ---- the camera (scan step only) ----
  let video = $state<HTMLVideoElement>();
  let stream: MediaStream | null = null;
  let stopWatching: (() => void) | null = null;
  let cameras = $state<CameraChoice[]>([]);
  let camera = $state(0);
  let cameraStatus = $state('');
  /** Digital zoom of the preview; also which square of the frame the scanner tries most. */
  let zoom = $state<Zoom>(DEFAULT_ZOOM);
  const watch = (mine: number) => watchForCode(video!, (code) => void scanned(code, mine), { zoom: () => zoom });
  let generation = 0;

  function stopCamera() {
    generation++;
    stopWatching?.(); stopWatching = null;
    stopStream(stream); stream = null;
    if (video) video.srcObject = null;
  }

  async function startCamera() {
    const mine = ++generation;
    stopWatching?.(); stopWatching = null;
    stopStream(stream); stream = null;
    cameraStatus = 'Starting the camera…';
    if (demo) { cameraStatus = ''; cameras = [{ deviceId: 'demo', label: 'Living room camera' }]; return; }
    await window.sofaPiggy.scanning(true);
    try {
      const s = await openCamera(cameras[camera]?.deviceId);
      if (mine !== generation) { stopStream(s); return; }
      stream = s;
      // Device names are only given once a camera is allowed: list them now.
      const found = await listCameras().catch(() => []);
      if (mine !== generation) return;
      if (found.length) {
        const using = s.getVideoTracks()[0]?.getSettings().deviceId;
        cameras = found;
        const at = found.findIndex((c) => c.deviceId === using);
        if (at >= 0) camera = at;
      }
      await tick();
      if (!video || mine !== generation) return;
      video.srcObject = s;
      await video.play().catch(() => undefined);
      cameraStatus = '';
      stopWatching = watch(mine);
    } catch (e) {
      if (mine === generation) cameraStatus = cameraProblem(e);
    }
  }

  async function scanned(code: string, mine: number) {
    if (mine !== generation || busy) return;
    stopWatching?.(); stopWatching = null;
    busy = true;
    const result = await window.sofaPiggy.add(code).catch(() => ({ ok: false as const, message: 'The launcher could not take that code' }));
    busy = false;
    if (result.ok) { stopCamera(); void window.sofaPiggy.scanning(false); onadded(result.id); return; }
    message = result.message;
    // Look again after a moment (the same code held up would only be refused again at once).
    setTimeout(() => { if (mine === generation && video && stream) stopWatching = watch(mine); }, 3000);
  }

  async function paste() {
    if (busy) return;
    busy = true; message = '';
    const result = await window.sofaPiggy.addFromClipboard().catch(() => ({ ok: false as const, message: 'The launcher could not read the clipboard' }));
    busy = false;
    if (result.ok) { stopPairing(); onadded(result.id); } else message = result.message;
  }

  async function go(to: 'pair' | 'scan') {
    message = '';
    if (to === 'scan') { stopPairing(); step = 'scan'; await tick(); void startCamera(); }
    else { stopCamera(); void window.sofaPiggy.scanning(false); step = 'pair'; void startPairing(); }
  }

  function pick(alt: Alt) {
    if (alt === 'retry') void startPairing();
    else if (alt === 'camera') void go('scan');
    else void paste();
  }

  function switchCamera(delta: number) {
    if (cameras.length < 2 || demo) return;
    camera = (camera + delta + cameras.length) % cameras.length;
    message = '';
    void startCamera();
  }

  export function key(e: KeyboardEvent): boolean {
    if (e.key === 'v' && e.ctrlKey) { if (canAdd) void paste(); return true; }
    if (e.key === 'Escape' || e.key === 'BrowserBack' || e.key === 'GoBack' || e.key === 'Backspace') {
      if (step === 'scan' && !startScanning) void go('pair'); else onclose();
      return true;
    }
    if (!canAdd) { if (e.key === 'Enter') onclose(); return true; }
    if (step === 'pair') {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') choice = Math.max(0, choice - 1);
      else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') choice = Math.min(alts.length - 1, choice + 1);
      else if (e.key === 'Enter') pick(alts[Math.min(choice, alts.length - 1)]!);
      return true;
    }
    const action = scanKeyAction(e.key);
    if (action && 'zoom' in action) zoom = stepZoom(zoom, action.zoom);
    else if (action) switchCamera(action.camera);
    return true;
  }

  // Leaving Home (an app opened over it) stops the camera and the phone page: neither waits in
  // the background. Back on Home, the phone step gets a new code.
  $effect(() => {
    const away = () => {
      if (step === 'scan') { stopCamera(); void window.sofaPiggy.scanning(false); step = 'pair'; }
      if (step === 'pair') stopPairing();
    };
    const back = () => { if (canAdd && step === 'pair' && !pairUrl && !pairProblem) void startPairing(); };
    const visibility = () => { if (document.hidden) away(); else back(); };
    document.addEventListener('visibilitychange', visibility);
    const offFront = window.sofa.onHomeInFront((front) => { if (front) back(); else away(); });
    // The phone added a wallet (just as a scanned code would have), or its page closed.
    const offPairing = window.sofaPiggy.onPairing((event) => {
      if (step !== 'pair') return;
      pairGeneration++; pairUrl = '';
      if ('added' in event) onadded(event.added);
      else { pairProblem = event.closed; choice = 0; }
    });
    return () => { document.removeEventListener('visibilitychange', visibility); offFront(); offPairing(); };
  });
  $effect(() => { if (startScanning) void tick().then(startCamera); });
  // svelte-ignore state_referenced_locally
  if (canAdd && !startScanning) void startPairing();
  onDestroy(() => { stopCamera(); void window.sofaPiggy.scanning(false); stopPairing(); });

  /** A made-up pattern for the demo picture: looks like a QR code, encodes nothing. */
  const DEMO_CELLS = Array.from({ length: 21 * 21 }, (_, i) => {
    const x = i % 21, y = Math.floor(i / 21);
    const finder = (fx: number, fy: number) => x >= fx && x < fx + 7 && y >= fy && y < fy + 7 && (x === fx || x === fx + 6 || y === fy || y === fy + 6 || (x >= fx + 2 && x <= fx + 4 && y >= fy + 2 && y <= fy + 4));
    if (finder(0, 0) || finder(14, 0) || finder(0, 14)) return true;
    if ((x < 8 && y < 8) || (x > 12 && y < 8) || (x < 8 && y > 12)) return false;
    return ((x * 7 + y * 13 + x * y) % 5) < 2;
  });
</script>

<div class="add">
  {#if !canAdd}
    <h2>Adding a wallet isn’t possible here</h2>
    <p class="lead">{addBlocked ?? 'Adding wallets is off'}.</p>
    <p class="hint-line"><span class="k">OK</span> Close</p>
  {:else if step === 'pair'}
    <h2>Add a wallet from your phone</h2>
    <div class="pair">
      <div class="code" class:empty={!qr}>
        {#if qr}
          <svg viewBox="-4 -4 {qr.size + 8} {qr.size + 8}" shape-rendering="crispEdges" role="img" aria-label="QR code of the pairing page"><rect x="-4" y="-4" width={qr.size + 8} height={qr.size + 8} fill="#fff" /><path d={qr.path} fill="#1a1030" /></svg>
        {:else if pairProblem}
          <svg class="no-code" viewBox="0 0 48 48" aria-hidden="true"><rect x="8" y="8" width="32" height="32" rx="5" fill="none" stroke="currentColor" stroke-width="3.5" stroke-dasharray="6 5" /><path d="M18 18l12 12M30 18L18 30" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" /></svg>
        {:else}
          <p class="getting">Getting a code…</p>
        {/if}
      </div>
      <div class="side">
        {#if pairProblem}
          <p class="problem" role="alert">{pairProblem}.</p>
          <p class="tip">Get a new code, or add the wallet another way below.</p>
        {:else}
          <p class="scan-it"><b>Scan with your phone’s camera</b></p>
          <ol class="steps">
            <li>A page opens on your phone. Use your own home Wi-Fi only, never guest or public Wi-Fi.</li>
            <li>In your wallet app, find <b>Nostr Wallet Connect</b> and create a connection with only the <b>get_balance</b> permission (plus get_info if it asks). Never allow paying. Copy it.</li>
            <li>Paste it on the page and press <b>Add</b>.</li>
          </ol>
          {#if pairUrl}<p class="url" aria-label="The page’s address">{shortUrl(pairUrl)}</p>{/if}
          <p class="tip">The code works once, for 5 minutes.</p>
        {/if}
      </div>
    </div>
    <div class="alts">
      {#each alts as alt, i (alt)}
        <button class="alt" class:focused={choice === i} tabindex="-1" onclick={() => { choice = i; pick(alt); }}>{ALT_LABEL[alt]}</button>
      {/each}
    </div>
    {#if busy}<p class="status">Checking…</p>{/if}
    {#if message}<p class="problem" role="alert">{message}</p>{/if}
    <p class="safety"><img src={nwcIcon()} alt="" />Sofa only ever reads the balance. The phone sends the connection to this TV over your home network without encryption; once here, it is stored encrypted.</p>
  {:else}
    <h2>Scan the wallet’s QR code</h2>
    <div class="scan">
      <div class="viewfinder" style:--zoom={zoom}>
        {#if demo}
          <!-- Screenshots: a drawing, never a camera. -->
          <div class="demo-cam" aria-label="Camera preview (demo)">
            <div class="phone"><div class="qr">{#each DEMO_CELLS as on, i (i)}<i class:on></i>{/each}</div></div>
          </div>
        {:else}
          <video bind:this={video} muted playsinline></video>
        {/if}
        <div class="target">
          <span class="corner a"></span><span class="corner b"></span><span class="corner c"></span><span class="corner d"></span>
          {#if !cameraStatus}<span class="beam"></span>{/if}
        </div>
        {#if cameraStatus}<p class="cam-status">{cameraStatus}</p>{/if}
      </div>
      <div class="side">
        <p class="lead">Show the <b>nostr+walletconnect</b> QR code from your wallet app to the camera.</p>
        <p class="tip">Hold your phone about an arm’s length away, with the code inside the square. In a dark room, turn the phone’s brightness down a little.</p>
        <p class="zoom-pick" aria-label="Zoom {zoom}×">
          <span class="k">◀</span>
          {#each ZOOM_LEVELS as z (z)}<span class="zoom" class:on={z === zoom}>{z}×</span>{/each}
          <span class="k">▶</span><small>Zoom</small>
        </p>
        {#if cameras.length}
          <p class="camera-pick">
            {#if cameras.length > 1}<span class="k">▲</span>{/if}
            <span class="cam-name">{cameras[camera]?.label}</span>
            {#if cameras.length > 1}<span class="k">▼</span><small>{camera + 1} of {cameras.length}</small>{/if}
          </p>
        {/if}
        {#if busy}<p class="status">Checking the code…</p>{/if}
        {#if message}<p class="problem" role="alert">{message}</p>{/if}
      </div>
    </div>
  {/if}
</div>

<style>
  .add { display: flex; flex-direction: column; align-items: center; gap: 1.4rem; max-width: 86rem; }
  h2 { margin: 0; font-size: 2.8rem; font-weight: 800; }
  .lead { margin: 0; font-size: 1.6rem; line-height: 1.4; text-align: center; max-width: 60rem; }
  .problem { margin: 0; font-size: 1.5rem; color: #fff; background: #d81b60; padding: 0.5rem 1.1rem; border-radius: 0.7rem; }
  .status { margin: 0; font-size: 1.5rem; }
  .safety { margin: 0.6rem 0 0; display: flex; align-items: center; gap: 0.8rem; font-size: var(--text-min); opacity: 0.92; max-width: 60rem; }
  .safety img { width: 2.4rem; height: 2.4rem; border-radius: 0.5rem; }
  .hint-line { margin: 0; font-size: 1.5rem; }
  .k { display: inline-flex; align-items: center; justify-content: center; min-width: 2.1rem; height: 2.1rem; padding: 0 0.5rem; border-radius: 0.5rem;
       background: rgba(0, 0, 0, 0.35); color: #fff; font-weight: 700; font-size: var(--text-min); }

  /* The phone step: the code big on the left, what to do on the right. */
  .pair { display: flex; gap: 3rem; align-items: center; }
  .code { width: 24rem; aspect-ratio: 1; flex: none; border-radius: 1.4rem; overflow: hidden; background: #fff; box-shadow: 0 1rem 2.4rem rgba(20, 0, 40, 0.5); display: grid; place-items: center; }
  .code svg { width: 100%; height: 100%; display: block; }
  .code.empty { background: rgba(255, 255, 255, 0.12); color: #fff; }
  .code .no-code { width: 9rem; height: 9rem; opacity: 0.85; }
  .getting { margin: 0; font-size: 1.6rem; }
  .pair .side { width: 38rem; display: flex; flex-direction: column; gap: 1rem; }
  .scan-it { margin: 0; font-size: 2.1rem; }
  .scan-it b { color: #ffd700; }
  .steps { margin: 0; padding-left: 2.2rem; font-size: 1.5rem; line-height: 1.4; display: flex; flex-direction: column; gap: 0.5rem; }
  .steps b { color: #ffd700; }
  .url { margin: 0; align-self: flex-start; max-width: 100%; font: 600 var(--text-min) / 1.3 ui-monospace, monospace; overflow-wrap: anywhere;
         background: rgba(0, 0, 0, 0.3); padding: 0.4rem 0.8rem; border-radius: 0.6rem; }
  .pair .problem { align-self: flex-start; }
  .alts { display: flex; gap: 1.6rem; }
  .alt { all: unset; box-sizing: border-box; padding: 0.9rem 1.8rem; border-radius: 1rem; text-align: center; font-size: 1.7rem; font-weight: 700; cursor: pointer;
         background: rgba(255, 255, 255, 0.14); color: #fff; transition: transform 0.15s ease; }
  .alt.focused { background: #fff; color: #2a1150; transform: scale(1.06); box-shadow: 0 0 0 0.3rem var(--focus-ring), 0 0 2rem var(--accent-glow); }

  .scan { display: flex; gap: 2.4rem; align-items: center; }
  .viewfinder { position: relative; width: 48rem; aspect-ratio: 16 / 9; border-radius: 1.4rem; overflow: hidden; background: #160a2b; box-shadow: 0 1rem 2.4rem rgba(20, 0, 40, 0.5); }
  /* Digital zoom on the middle of the picture (mirrored, like a mirror). */
  video { width: 100%; height: 100%; object-fit: cover; transform: scale(calc(-1 * var(--zoom)), var(--zoom)); transition: transform 0.2s ease; }
  /* The square the code should sit in, darkening the rest of the picture. */
  .target { position: absolute; top: 12%; bottom: 12%; left: 50%; aspect-ratio: 1; transform: translateX(-50%); border-radius: 1rem; box-shadow: 0 0 0 100rem rgba(10, 0, 25, 0.45); }
  .corner { position: absolute; width: 4rem; height: 4rem; border: 0.5rem solid #ffd700; }
  .corner.a { left: 0; top: 0; border-right: 0; border-bottom: 0; border-radius: 1rem 0 0 0; }
  .corner.b { right: 0; top: 0; border-left: 0; border-bottom: 0; border-radius: 0 1rem 0 0; }
  .corner.c { left: 0; bottom: 0; border-right: 0; border-top: 0; border-radius: 0 0 0 1rem; }
  .corner.d { right: 0; bottom: 0; border-left: 0; border-top: 0; border-radius: 0 0 1rem 0; }
  .beam { position: absolute; left: 4%; right: 4%; top: 3%; height: 0.35rem; border-radius: 0.2rem; background: #ec008c; box-shadow: 0 0 1.2rem #ec008c; animation: beam 2.2s ease-in-out infinite alternate; }
  .cam-status { position: absolute; inset: auto 0 0; margin: 0; padding: 1rem; text-align: center; font-size: 1.5rem; background: rgba(0, 0, 0, 0.6); }
  .side { width: 30rem; display: flex; flex-direction: column; gap: 1.2rem; }
  .side .lead { text-align: left; }
  .tip { margin: 0; font-size: var(--text-min); line-height: 1.4; opacity: 0.92; }
  .zoom-pick { margin: 0; display: flex; align-items: center; gap: 0.5rem; font-size: 1.5rem; }
  .zoom { min-width: 3rem; text-align: center; padding: 0.3rem 0.6rem; border-radius: 0.6rem; font-weight: 700; opacity: 0.7; }
  /* The chosen step: gold, like the target's corners. Not the white-and-ring look of focus. */
  .zoom.on { color: #ffd700; opacity: 1; background: rgba(0, 0, 0, 0.3); box-shadow: inset 0 -0.25rem 0 #ffd700; }
  .zoom-pick small { font-size: var(--text-min); opacity: 0.85; margin-left: 0.3rem; }
  .camera-pick { margin: 0; display: flex; align-items: center; gap: 0.7rem; font-size: 1.5rem; }
  .cam-name { font-weight: 700; background: rgba(255, 255, 255, 0.16); padding: 0.4rem 0.9rem; border-radius: 0.6rem; }
  .camera-pick small { font-size: var(--text-min); opacity: 0.85; }
  .demo-cam { position: absolute; inset: 0; display: grid; place-items: center; background: radial-gradient(80% 90% at 50% 40%, #3b2a5c, #140b25); transform: scale(var(--zoom)); transition: transform 0.2s ease; }
  /* Small at 1×: held at arm's length, the phone is a small part of the camera's picture. */
  .phone { width: 7rem; height: 10.5rem; border-radius: 1rem; background: #1d1d24; padding: 1.2rem 0.6rem; box-sizing: border-box; box-shadow: 0 0 0 0.18rem #3a3a46; display: grid; place-items: center; transform: rotate(-4deg); }
  .qr { width: 5.8rem; height: 5.8rem; padding: 0.35rem; background: #fff; border-radius: 0.25rem; display: grid; grid-template-columns: repeat(21, 1fr); }
  .qr i.on { background: #1a1030; }
  @keyframes beam { to { top: calc(97% - 0.35rem); } }
  @media (prefers-reduced-motion: reduce) { .beam { animation: none; top: 50%; } }
</style>
