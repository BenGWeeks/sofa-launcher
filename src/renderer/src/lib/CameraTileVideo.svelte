<script lang="ts">
  import { onMount } from 'svelte';
  import { CameraStream, type CameraStreamApi } from './camera-stream';
  import { TILE_START_TIMEOUT_MS, retryDelay, tileStarts, type Turn } from './camera-tile-queue';
  /**
   * A home-screen camera tile's live picture, laid over its still (or icon) once the first frame
   * arrives. Mounted only while the tile may play: unmounting stops the stream. Always silent.
   */
  let { id }: { id: string } = $props();
  let video: HTMLVideoElement;
  let live = $state(false);

  onMount(() => {
    const appId = id;
    const tiles = window.sofa.cameraTiles;
    const api: CameraStreamApi = {
      start: () => tiles.start(appId),
      rtcOffer: (rtc, offer) => tiles.rtcOffer(appId, rtc, offer),
      rtcCandidate: (rtc, candidate) => tiles.rtcCandidate(appId, rtc, candidate),
      rtcStop: (rtc) => tiles.rtcStop(appId, rtc),
      onRtc: tiles.onRtc,
      media: (handle, range) => tiles.media(appId, handle, range),
    };
    let ended = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setInterval> | undefined;
    let frame: number | undefined;
    let turn: Turn | null = null;
    video.muted = true; video.volume = 0;
    // A small buffer: eight tiles each holding fifteen seconds of video would be wasted memory.
    const stream = new CameraStream(video, api, () => retry(), { audio: false, hls: { backBufferLength: 0, maxBufferLength: 6 } });
    /** Back to the still: nothing connected, nothing pending. */
    const idle = () => {
      clearTimeout(timer); clearInterval(watchdog);
      turn?.release(); turn = null;
      if (frame !== undefined) video.cancelVideoFrameCallback(frame);
      frame = undefined;
      stream.stop();
      live = false;
    };
    /** Failed, never started or stalled: show the still and try again after a growing wait. */
    const retry = () => {
      if (ended) return;
      idle();
      void tiles.stop(appId).catch(() => undefined);
      timer = setTimeout(attempt, retryDelay(++failures));
    };
    /** Once playing: a picture that stops moving for 15 s is restarted; a steady minute forgives earlier failures. */
    const watch = () => {
      let last = video.currentTime, still = 0, steady = 0;
      watchdog = setInterval(() => {
        if (video.currentTime !== last) { last = video.currentTime; still = 0; if (++steady >= 12) failures = 0; }
        else if (++still >= 3) retry();
      }, 5_000);
    };
    const attempt = () => {
      const mine = tileStarts.acquire(); turn = mine;
      void mine.ready.then(() => {
        if (ended || turn !== mine) return;
        timer = setTimeout(retry, TILE_START_TIMEOUT_MS);
        frame = video.requestVideoFrameCallback(() => {
          frame = undefined;
          if (ended || turn !== mine) return;
          clearTimeout(timer); mine.release(); stream.settled();
          live = true; watch();
        });
        void stream.start();
      });
    };
    // A moment's grace: Home flickering to the front and away again must not open eight streams.
    timer = setTimeout(attempt, 400);
    return () => { ended = true; idle(); stream.destroy(); void tiles.stop(appId).catch(() => undefined); };
  });
</script>

<video bind:this={video} class:live muted playsinline disablepictureinpicture tabindex="-1" aria-hidden="true"></video>

<style>
  /* Fills the tile exactly as the still does, and stays invisible until there is a frame to show. */
  video { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; object-position:50% 50%; opacity:0; transition:opacity 250ms ease; pointer-events:none; }
  video.live { opacity:1; }
</style>
