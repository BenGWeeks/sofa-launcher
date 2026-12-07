import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import type { CameraSource } from '@shared/camera-types';
import { CAMERA_ENTITY, CameraMediaSession, type CameraService } from './camera-service';
import type { CameraWebRtcSession } from './camera-webrtc';
import { choosePreviewEntity, isBatteryCamera, chooseStillEntity } from './camera-preview-entity';

/**
 * Live pictures on the home screen's camera tiles, for mains-powered cameras only: a camera with a
 * battery sensor in Home Assistant keeps its refreshing still (a live tile would hold it awake),
 * unless `live_tile` in config.toml says otherwise. Until Home Assistant has answered, no tile is
 * live. The home window asks for a stream by tile id
 * only; this picks the entity (the camera's low-resolution stream where there is one), talks to
 * Home Assistant and hands back what a camera window gets: opaque HLS media handles or WebRTC
 * signalling, never the token or a Home Assistant address. Streams exist only while Home is
 * showing: hiding it closes every signalling session and forgets every media handle, and requests
 * are refused until it shows again.
 */
export interface TileCamera { id: string; entity: string; previewEntity?: string; liveTile?: boolean }
type Inventory = { cameras: Map<string, { state: string }>; batteries: Set<string> };
export interface CameraTilesOptions {
  /** The shared Home Assistant connection; null when cameras aren't set up. */
  service: () => CameraService | null;
  /** The configured cameras (the All cameras grid is not one: it has no stream of its own). */
  cameras: () => TileCamera[];
  /** The home window's page: the only sender these channels answer. */
  contents: () => WebContents | null;
  /** The bundled page's address, without its #hash. */
  page: string;
  log?: (message: string) => void;
  now?: () => number;
}
interface TileStream { entity: string; media: CameraMediaSession; rtc: Map<string, CameraWebRtcSession> }

const CHANNELS = ['camera-tile:ids', 'camera-tile:start', 'camera-tile:media', 'camera-tile:rtc-offer', 'camera-tile:rtc-candidate', 'camera-tile:rtc-stop', 'camera-tile:stop'] as const;
const UUID = /^[0-9a-f-]{36}$/;
/** How long the list of Home Assistant's cameras is trusted when looking for a low-resolution entity. */
export const PREVIEW_LOOKUP_MS = 10 * 60_000;
/** After a failed lookup, tiles use the configured entity for this long before asking again. */
export const PREVIEW_RETRY_MS = 30_000;
const address = (value: string | undefined): string | null => { try { return new URL(value!.split('#')[0]!).href; } catch { return null; } };

export class CameraTiles {
  private active = false;
  /** Bumped whenever every stream is stopped: a start still in flight then gives up. */
  private epoch = 0;
  private streams = new Map<string, TileStream>();
  private sent = '';
  /** Per tile: live or still, as last decided (and logged). Undecided tiles are not live. */
  private decisions = new Map<string, { live: boolean; note: string }>();
  /** Settles when the decision started by the latest setActive(true) is made. */
  decided: Promise<void> = Promise.resolve();
  private failing = new Set<string>();
  private lookup: { until: number; value: Promise<Inventory | null> } | null = null;

  constructor(private opts: CameraTilesOptions) {
    const on = (channel: typeof CHANNELS[number], fn: (...args: unknown[]) => unknown) =>
      ipcMain.handle(channel, (event, ...args) => { this.guard(event); return fn(...args); });
    on('camera-tile:ids', () => this.ids);
    on('camera-tile:start', (id) => this.start(id));
    on('camera-tile:stop', (id) => { if (typeof id === 'string') this.release(id); });
    on('camera-tile:media', (id, handle, range) => {
      if (typeof handle !== 'string') throw new Error('Invalid camera media handle');
      if (range !== undefined && (!range || typeof range !== 'object' || !('start' in range) || !('end' in range) || typeof range.start !== 'number' || typeof range.end !== 'number')) throw new Error('Invalid camera media range');
      return this.stream(id).media.load(handle, range as { start: number; end: number } | undefined);
    });
    on('camera-tile:rtc-offer', (id, rtcId, offer) => {
      const stream = this.stream(id);
      if (typeof rtcId !== 'string' || !UUID.test(rtcId) || typeof offer !== 'string' || stream.rtc.has(rtcId) || stream.rtc.size >= 4) throw new Error('Invalid camera negotiation');
      stream.rtc.set(rtcId, this.service().webRtc(stream.entity, offer, signal => {
        const contents = this.opts.contents();
        if (stream.rtc.has(rtcId) && contents && !contents.isDestroyed()) contents.send('camera-tile-rtc', { id: rtcId, ...signal });
      }));
    });
    on('camera-tile:rtc-candidate', (id, rtcId, candidate) => {
      if (typeof id !== 'string' || typeof rtcId !== 'string' || !UUID.test(rtcId)) throw new Error('Invalid camera negotiation');
      // As in camera windows: a late candidate for a stopped session is a harmless no-op.
      this.streams.get(id)?.rtc.get(rtcId)?.candidate(candidate as RTCIceCandidateInit);
    });
    on('camera-tile:rtc-stop', (id, rtcId) => {
      if (typeof id !== 'string' || typeof rtcId !== 'string') throw new Error('Invalid camera negotiation');
      const stream = this.streams.get(id);
      stream?.rtc.get(rtcId)?.close(); stream?.rtc.delete(rtcId);
    });
  }

  /** The tiles that may play now: none while Home is hidden or Home Assistant isn't connected. */
  get ids(): string[] {
    return this.active && this.opts.service()?.connected ? this.opts.cameras().filter(camera => CAMERA_ENTITY.test(camera.entity) && this.decisions.get(camera.id)?.live).map(camera => camera.id) : [];
  }
  /** Tile ids with a stream open in the main process. */
  get open(): string[] { return [...this.streams.keys()]; }

  /** Home shown (true) or hidden (false). Hiding stops every stream at once; the page is told either way. */
  setActive(active: boolean): void {
    if (!active) this.stopAll();
    this.active = active;
    this.announce(this.ids);
    if (active) this.decided = this.decide().catch(() => undefined);
  }
  /**
   * Live or still, per camera: `live_tile` wins; otherwise live unless Home Assistant has a battery
   * sensor for it. Logged once per camera (again only if it changes).
   */
  private async decide(): Promise<void> {
    const service = this.opts.service();
    if (!service?.connected) return;
    const epoch = this.epoch;
    const cameras = this.opts.cameras().filter(camera => CAMERA_ENTITY.test(camera.entity));
    const ask = cameras.some(camera => camera.liveTile === undefined || (camera.liveTile && !camera.previewEntity));
    const inventory = ask ? await this.states(service) : null;
    for (const camera of cameras) {
      const live = camera.liveTile ?? (inventory ? !isBatteryCamera(camera.entity, inventory.batteries) : undefined);
      if (live === undefined) continue; // Home Assistant didn't answer: stills for now, decided later
      const note = live ? `live (${camera.previewEntity ?? (inventory ? choosePreviewEntity(camera.entity, inventory.cameras) : camera.entity)})`
        : camera.liveTile === false ? 'still (live_tile = false)' : 'still (battery)';
      if (this.decisions.get(camera.id)?.note !== note) this.log(`Camera ${camera.id.replace(/^camera-/, '')}: home tile ${note}`);
      this.decisions.set(camera.id, { live, note });
    }
    if (this.active && epoch === this.epoch) this.announce(this.ids);
  }
  private announce(ids: string[]): void {
    if (ids.join(' ') === this.sent) return;
    this.sent = ids.join(' ');
    const contents = this.opts.contents();
    if (contents && !contents.isDestroyed()) contents.send('camera-tiles', ids);
  }

  /** The cameras or the Home Assistant address changed: stop, and choose the entities afresh. */
  reset(): void {
    this.stopAll();
    this.decisions.clear(); this.failing.clear(); this.lookup = null;
    // The page's players hold streams that no longer exist: it drops them, and the next
    // setActive(true) lists the tiles again.
    this.announce([]);
  }

  dispose(): void {
    this.stopAll();
    for (const channel of CHANNELS) ipcMain.removeHandler(channel);
  }

  private stopAll(): void {
    this.epoch++;
    for (const id of [...this.streams.keys()]) this.release(id);
  }
  private release(id: string): void {
    const stream = this.streams.get(id);
    if (!stream) return;
    this.streams.delete(id);
    stream.media.clear();
    for (const connection of stream.rtc.values()) connection.close();
    stream.rtc.clear();
  }

  /** Mirrors the camera windows' owner check: the home window's own top-level bundled page only. */
  private guard(event: IpcMainInvokeEvent): void {
    const contents = this.opts.contents();
    const expected = address(this.opts.page);
    if (!contents || contents.isDestroyed() || event.sender !== contents || event.senderFrame !== event.sender.mainFrame || !expected || address(event.senderFrame?.url) !== expected) throw new Error('Untrusted camera request');
  }
  private service(): CameraService {
    const service = this.opts.service();
    if (!service?.connected) throw new Error('Connect Home Assistant to view cameras');
    return service;
  }
  private camera(id: unknown): TileCamera {
    if (!this.active) throw new Error('Home is not showing');
    const camera = typeof id === 'string' ? this.opts.cameras().find(value => value.id === id && CAMERA_ENTITY.test(value.entity)) : undefined;
    if (!camera) throw new Error('Unknown camera');
    if (!this.decisions.get(camera.id)?.live) throw new Error('This camera shows stills on Home');
    return camera;
  }
  private stream(id: unknown): TileStream {
    const stream = this.streams.get(this.camera(id).id);
    if (!stream) throw new Error('Camera media is no longer available');
    return stream;
  }

  private async start(id: unknown): Promise<CameraSource> {
    const camera = this.camera(id);
    const service = this.service();
    const epoch = this.epoch;
    const current = () => { if (epoch !== this.epoch) throw new Error('Home is not showing'); };
    this.release(camera.id);
    let entity = camera.entity;
    try {
      entity = await this.entityFor(camera, service);
      current();
      const transport = await service.transport(entity);
      current();
      const stream: TileStream = { entity, media: new CameraMediaSession(service), rtc: new Map() };
      const source: CameraSource = transport.kind === 'hls' ? { kind: 'hls', source: await stream.media.start(entity) } : transport;
      current();
      this.release(camera.id); // a second start for the same tile, answered first
      this.streams.set(camera.id, stream);
      this.failing.delete(camera.id);
      return source;
    } catch (error) {
      // Once per camera until it works again; the HTTP status or error code is logged by the service.
      if (epoch === this.epoch && !this.failing.has(camera.id)) {
        this.failing.add(camera.id);
        this.log(`Camera tile stream unavailable for ${camera.id} (${entity}): ${error instanceof Error ? error.message : 'failed'}`);
      }
      throw error;
    }
  }

  private log(message: string): void { (this.opts.log ?? console.log)(message); }

  /** Cameras whose still source has been logged (once each). */
  private stillNoted = new Set<string>();
  /**
   * The entity a tile's still comes from: a Ring camera's "Last recording" entity when Home
   * Assistant has one (its "Live view" can't give stills), else the configured camera.
   */
  async stillEntity(id: string): Promise<string | null> {
    const camera = this.opts.cameras().find(value => value.id === id);
    const service = this.opts.service();
    if (!camera || !service) return null;
    const inventory = await this.states(service);
    if (!inventory) return camera.entity;
    const entity = chooseStillEntity(camera.entity, inventory.cameras);
    if (entity !== camera.entity && !this.stillNoted.has(id)) {
      this.stillNoted.add(id);
      this.log(`Camera ${id}: home tile still from ${entity}`);
    }
    return entity;
  }

  /** The entity a tile plays: `preview_entity`, else a low-resolution sibling, else the camera itself. */
  private async entityFor(camera: TileCamera, service: CameraService): Promise<string> {
    if (camera.previewEntity && CAMERA_ENTITY.test(camera.previewEntity)) return camera.previewEntity;
    const inventory = await this.states(service);
    // Home Assistant didn't answer: play the configured entity this time.
    return inventory ? choosePreviewEntity(camera.entity, inventory.cameras) : camera.entity;
  }
  /** One list of Home Assistant's cameras serves every tile for a while. */
  private states(service: CameraService): Promise<Inventory | null> {
    const now = (this.opts.now ?? Date.now)();
    if (this.lookup && now < this.lookup.until) return this.lookup.value;
    const lookup = { until: now + PREVIEW_LOOKUP_MS, value: service.inventory().catch(() => { lookup.until = now + PREVIEW_RETRY_MS; return null; }) };
    this.lookup = lookup;
    return lookup.value;
  }
}
