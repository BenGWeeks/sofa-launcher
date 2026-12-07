<script lang="ts">
  import { onMount } from 'svelte';
  import { CameraPreview } from './camera-preview';
  import { CameraStream, type CameraStreamFailure } from './camera-stream';
  let { index, name, cameraState, volume = 100, muted = true, onretry }: { index: number; name: string; cameraState: string; volume?: number; muted?: boolean; onretry: () => void } = $props();
  let video: HTMLVideoElement;
  // What the video element actually plays at: Sofa's audio controls set it through the props, but
  // the native controls (a mouse) can change it directly, so the badge follows the element.
  let shownMuted = $state(true);
  let shownVolume = $state(100);
  $effect(() => { shownMuted = muted; shownVolume = volume; });
  let stream: CameraStream | null = null;
  const messages: Record<CameraStreamFailure, string> = {
    rtc: 'Camera live stream unavailable', hls: 'Live stream unavailable', play: 'Press play to watch',
    unsupported: 'Live video is not supported on this device', start: 'Camera could not start',
  };
  let snapshot = $state<string | null>(null);
  let live = $state(false);
  const preview = new CameraPreview((image, ready) => { if (!ready) snapshot = image; live = ready; });
  let frameCallback: number | undefined;
  function firstFrame() {
    if (!alive || paused || !stream?.connected || video.readyState < 2 || video.paused) return;
    preview.frame(); status = ''; failed = false; stream.settled();
  }
  let status = $state('Connecting…');
  let failed = $state(false);
  let paused = false;
  let alive = true;
  let generation = 0;
  async function start() {
    const current = ++generation;
    stream?.stop();
    if (frameCallback !== undefined) video.cancelVideoFrameCallback(frameCallback);
    failed = false; paused = false;
    preview.start(() => window.sofaCamera.snapshot(index));
    frameCallback = video.requestVideoFrameCallback(() => { if (alive && current === generation) firstFrame(); });
    if (cameraState === 'unavailable' || cameraState === 'unknown') { status = 'Camera offline'; failed = true; return; }
    status = 'Connecting…';
    await stream?.start();
  }
  onMount(() => {
    const camera = window.sofaCamera;
    // The shared player (also behind the home tiles); this window words its failures.
    stream = new CameraStream(video, {
      start: () => camera.start(index),
      rtcOffer: (id, offer) => camera.rtcOffer(index, id, offer),
      rtcCandidate: camera.rtcCandidate, rtcStop: camera.rtcStop, onRtc: camera.onRtc, media: camera.media,
    }, kind => { status = messages[kind]; failed = true; });
    void start();
    const off = camera.onPause(() => { generation++; preview.stop(); paused = true; stream?.stop(); video.pause(); status = 'Camera paused'; failed = true; });
    const resume = () => { if (paused) void start(); };
    window.addEventListener('focus', resume);
    return () => { alive = false; generation++; preview.stop(); if (frameCallback !== undefined) video.cancelVideoFrameCallback(frameCallback); off(); window.removeEventListener('focus', resume); stream?.destroy(); };
  });
</script>
<section class="camera-player" aria-label={name}>
  <video bind:this={video} autoplay {muted} volume={volume / 100} playsinline controls tabindex="0" aria-label={name} onplaying={firstFrame} onvolumechange={() => { shownMuted = video.muted; shownVolume = Math.round(video.volume * 100); }}></video>
  {#if snapshot}<img class="snapshot" class:live src={snapshot} alt="" ontransitionend={(event) => { if (live && event.propertyName === 'opacity') snapshot = null; }} />{/if}
  <!-- Top left, clear of the video's own controls along the bottom. Always visible: the remote has
       no other way to see a camera's sound state. -->
  <div class="labels">
    <span class="name">{name}</span>
    <span class="audio" class:muted={shownMuted} role="img" aria-label={shownMuted ? 'Sound muted' : `Sound on, volume ${shownVolume}%`}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-5v16l-5-5H4z" />{#if shownMuted}<path d="M16 9l6 6M22 9l-6 6" />{:else}<path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" />{/if}</svg>
      <span aria-hidden="true">{shownMuted ? 'Muted' : `${shownVolume}%`}</span>
    </span>
  </div>
  {#if status}<div class="status" class:with-snapshot={!!snapshot}><p>{status}</p>{#if failed}<button onclick={onretry}>Try again</button>{/if}</div>{/if}
</section>
<style>
  /* Labels scale with the tile (cqi), so a small inset stays readable and grid tiles stay modest. */
  .camera-player { position:relative; background:#050608; min-height:0; overflow:hidden; border-radius:.5rem; container-type:inline-size; }
  video { display:block; width:100%; height:100%; object-fit:contain; }
  .snapshot { position:absolute; inset:0; width:100%; height:100%; object-fit:contain; opacity:1; transition:opacity 250ms ease; pointer-events:none; }
  .snapshot.live { opacity:0; }
  .status.with-snapshot { background:transparent; justify-content:flex-end; text-shadow:0 1px 4px #000; }
  .labels { position:absolute; top:.6rem; left:.7rem; display:flex; flex-direction:column; align-items:flex-start; gap:.4rem; pointer-events:none; font-size:clamp(var(--text-min), 4.5cqi, 1.8rem); }
  .name, .audio { padding:.3rem .6rem; border-radius:.4rem; background:#10141cce; }
  .audio { display:flex; align-items:center; gap:.35em; }
  .audio.muted { color:#ffb6b6; }
  .audio svg { width:1.1em; height:1.1em; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
  .status { position:absolute; inset:0; display:flex; flex-direction:column; align-items:center; justify-content:center; background:#0b101b; color:#e5eaf3; text-align:center; padding:1rem; }
  p { margin:0 0 .8rem; }
  button { background:#f7931a; border:0; border-radius:.5rem; padding:.6rem 1rem; color:#101010; font:inherit; }
  video:focus-visible { outline:.2rem solid #9dff0a; outline-offset:-.25rem; }
  button:focus-visible { outline:.2rem solid white; outline-offset:.2rem; }
</style>
