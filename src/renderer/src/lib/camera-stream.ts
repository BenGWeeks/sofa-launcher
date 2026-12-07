import type Hls from 'hls.js';
import type { HlsConfig } from 'hls.js';
import { cameraLoader } from './camera-loader';
import type { CameraApi, CameraSource } from '@shared/camera-types';

/** What a player needs from main for one camera: camera windows and home tiles each supply their own. */
export type CameraStreamApi = Pick<CameraApi, 'rtcCandidate' | 'rtcStop' | 'onRtc' | 'media'> & {
  start(): Promise<CameraSource>;
  rtcOffer(id: string, offer: string): Promise<void>;
};
/** Why playback stopped: the caller words it (camera windows) or just retries (home tiles). */
export type CameraStreamFailure = 'rtc' | 'hls' | 'play' | 'unsupported' | 'start';
export interface CameraStreamOptions {
  /** false: never attach a camera's sound to the video (home tiles). */
  audio?: boolean;
  hls?: Partial<HlsConfig>;
}

/**
 * Plays one camera's live stream in a video element: WebRTC when main answers with a peer
 * configuration, otherwise HLS through main's media handles. Used by camera windows and home tiles.
 */
export class CameraStream {
  private hls: Hls | null = null;
  private peer: RTCPeerConnection | null = null;
  private rtcId: string | null = null;
  private offRtc: (() => void) | null = null;
  private rtcTimer: ReturnType<typeof setTimeout> | undefined;
  private alive = true;
  private failed = false;
  private generation = 0;
  constructor(private video: HTMLVideoElement, private api: CameraStreamApi, private onFail: (kind: CameraStreamFailure) => void, private options: CameraStreamOptions = {}) {}

  /** A stream is attached (it may not have shown a frame yet). */
  get connected(): boolean { return !!(this.peer || this.hls); }
  /** The first frame is on screen: the WebRTC start deadline no longer applies. */
  settled(): void { clearTimeout(this.rtcTimer); this.failed = false; }
  stop(): void { this.generation++; this.hls?.destroy(); this.hls = null; this.stopRtc(); }
  destroy(): void { this.alive = false; this.stop(); }

  private fail(kind: CameraStreamFailure): void { this.failed = true; this.onFail(kind); }
  private stopRtc(): void {
    clearTimeout(this.rtcTimer); this.offRtc?.(); this.offRtc = null; this.peer?.close(); this.peer = null;
    if (this.rtcId) void this.api.rtcStop(this.rtcId).catch(() => undefined);
    this.rtcId = null;
    if (this.video) this.video.srcObject = null;
  }

  async start(): Promise<void> {
    const current = ++this.generation;
    this.hls?.destroy(); this.hls = null; this.stopRtc();
    this.failed = false;
    try {
      const source = await this.api.start();
      if (!this.alive || current !== this.generation) return;
      if (source.kind === 'webrtc') { await this.startRtc(source, current); return; }
      // hls.js is large: loaded only when a camera really plays over HLS (never for WebRTC cameras).
      const { default: Hls } = await import('hls.js');
      if (!this.alive || current !== this.generation) return;
      if (!Hls.isSupported()) { this.fail('unsupported'); return; }
      const hls = new Hls({ loader: cameraLoader(this.api), enableWorker: false, lowLatencyMode: true, backBufferLength: 10, maxBufferLength: 15, ...this.options.hls });
      this.hls = hls;
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal || this.hls !== hls) return;
        hls.destroy(); this.hls = null; this.fail('hls');
      });
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        void this.video.play().catch(() => { if (this.hls === hls) this.fail('play'); });
      });
      hls.attachMedia(this.video);
      hls.loadSource(source.source);
    } catch { if (this.alive && current === this.generation && !this.failed) { this.stopRtc(); this.fail('start'); } }
  }

  private async startRtc(source: Extract<CameraSource, { kind: 'webrtc' }>, current: number): Promise<void> {
    const id = crypto.randomUUID(); this.rtcId = id;
    const connection = new RTCPeerConnection(source.configuration); this.peer = connection;
    const remoteCandidates: RTCIceCandidateInit[] = [];
    const localCandidates: RTCIceCandidateInit[] = [];
    let offered = false;
    let stopped = false;
    const stale = () => stopped || !this.alive || this.rtcId !== id || current !== this.generation;
    const fail = () => { if (!stopped && this.alive && current === this.generation) { stopped = true; this.stopRtc(); this.fail('rtc'); } };
    this.rtcTimer = setTimeout(fail, 30_000);
    this.offRtc = this.api.onRtc(signal => {
      if (signal.id !== id || stale()) return;
      void (async () => {
        if (signal.type === 'error') { fail(); return; }
        if (signal.type === 'answer') {
          await connection.setRemoteDescription({ type: 'answer', sdp: signal.answer });
          for (const candidate of remoteCandidates.splice(0)) await connection.addIceCandidate(candidate);
        } else if (!connection.remoteDescription) {
          if (remoteCandidates.length >= 128) { fail(); return; }
          remoteCandidates.push(signal.candidate);
        }
        else await connection.addIceCandidate(signal.candidate);
      })().catch(fail);
    });
    connection.onicecandidate = event => {
      if (!event.candidate || stale()) return;
      const candidate = event.candidate.toJSON();
      if (offered) void this.api.rtcCandidate(id, candidate).catch(fail);
      else if (localCandidates.length < 128) localCandidates.push(candidate);
      else fail();
    };
    connection.onconnectionstatechange = () => {
      if (stale()) return;
      if (connection.connectionState === 'failed') fail();
    };
    connection.ontrack = event => {
      if (stale()) return;
      const silent = this.options.audio === false;
      // The offer is the same either way (cameras expect both kinds); a silent player never plays the sound.
      if (silent && event.track.kind === 'audio') { event.track.enabled = false; return; }
      const stream = (silent ? undefined : event.streams[0]) ?? (this.video.srcObject instanceof MediaStream ? this.video.srcObject : new MediaStream());
      if (!stream.getTracks().includes(event.track)) stream.addTrack(event.track);
      this.video.srcObject = stream;
      void this.video.play().catch(fail);
    };
    if (source.dataChannel) connection.createDataChannel(source.dataChannel);
    connection.addTransceiver('video', { direction: 'recvonly' });
    connection.addTransceiver('audio', { direction: 'recvonly' });
    const offer = await connection.createOffer(); await connection.setLocalDescription(offer);
    if (stale()) { connection.close(); return; }
    await this.api.rtcOffer(id, connection.localDescription!.sdp);
    if (stopped || this.rtcId !== id || current !== this.generation) return;
    offered = true;
    for (const candidate of localCandidates.splice(0)) {
      if (stopped || this.rtcId !== id || current !== this.generation) break;
      await this.api.rtcCandidate(id, candidate);
    }
  }
}
