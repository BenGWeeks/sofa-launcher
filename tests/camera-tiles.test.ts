import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
vi.mock('electron', () => {
  const handlers = new Map();
  return { ipcMain: { handle: (name: string, callback: unknown) => handlers.set(name, callback), removeHandler: (name: string) => handlers.delete(name), handlers } };
});
import { ipcMain } from 'electron';
import { CameraService, type CameraWs } from '../src/main/camera-service';
import { CameraTiles, PREVIEW_LOOKUP_MS, type TileCamera } from '../src/main/camera-tiles';

const token = 'test-only-camera-access-token';
const page = 'file:///bundle/index.html';
const folders: string[] = [];
const made: CameraTiles[] = [];
afterEach(() => { for (const tiles of made.splice(0)) tiles.dispose(); for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

/** A Home Assistant websocket: answers each command from `answers`, and records what was asked. */
class Socket implements CameraWs {
  listeners = new Map<string, ((event: any) => void)[]>();
  sent: any[] = [];
  close = vi.fn();
  constructor(private answers: (message: any) => unknown) {}
  addEventListener(type: string, listener: (event: any) => void) {
    this.listeners.set(type, [...this.listeners.get(type) ?? [], listener]);
    if (type === 'message') queueMicrotask(() => this.emit({ type: 'auth_required' }));
  }
  emit(message: unknown) { for (const listener of this.listeners.get('message') ?? []) listener({ data: JSON.stringify(message) }); }
  send(text: string) {
    const message = JSON.parse(text); this.sent.push(message);
    if (message.type === 'auth') queueMicrotask(() => this.emit({ type: 'auth_ok' }));
    else if (message.type !== 'camera/webrtc/offer' && message.id === 1) queueMicrotask(() => this.emit({ type: 'result', id: 1, success: true, result: this.answers(message) }));
  }
}

async function fixture(options: { cameras?: TileCamera[]; states?: { entity_id: string; state: string; attributes?: unknown }[] | 'fail'; webrtc?: string[]; connect?: boolean } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'sofa-camera-tiles-')); folders.push(folder);
  const sockets: Socket[] = [];
  const requests: string[] = [];
  const request = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input)); requests.push(url.pathname);
    if (url.pathname === '/api/') return Response.json({ message: 'API running.' });
    if (url.pathname === '/api/states') return options.states === 'fail' ? new Response('', { status: 500 }) : Response.json(options.states ?? []);
    if (url.pathname.endsWith('.m3u8')) return new Response('#EXTM3U\nsegment.m4s\n', { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    return new Response(new Uint8Array([1, 2, 3]));
  });
  const service = new CameraService({
    origin: 'https://ha.example', credentialPath: join(folder, 'token.json'), fetch: request, log: () => undefined,
    socket: () => {
      const socket = new Socket(message => message.type === 'camera/capabilities'
        ? { frontend_stream_types: options.webrtc?.includes(message.entity_id) ? ['web_rtc'] : ['hls'] }
        : message.type === 'camera/stream' ? { url: `/api/hls/secret-${message.entity_id}/playlist.m3u8` }
          : { configuration: { iceServers: [] } });
      sockets.push(socket); return socket;
    },
  });
  if (options.connect !== false) await service.connect(token);
  const contents = { mainFrame: { url: `${page}#home` }, isDestroyed: () => false, send: vi.fn() };
  const log = vi.fn();
  let now = 0;
  const cameras = options.cameras ?? [{ id: 'camera-barn', entity: 'camera.barn_live_view' }, { id: 'camera-door', entity: 'camera.door' }];
  const tiles = new CameraTiles({ service: () => service, cameras: () => cameras, contents: () => contents as any, page, log, now: () => now });
  made.push(tiles);
  const handlers = (ipcMain as unknown as { handlers: Map<string, (...args: any[]) => any> }).handlers;
  const event = { sender: contents, senderFrame: contents.mainFrame };
  const call = async (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args);
  const show = async () => { tiles.setActive(true); await tiles.decided; };
  return { show, tiles, service, contents, log, sockets, requests, handlers, event, call, cameras, advance: (ms: number) => { now += ms; } };
}
const handleOf = (source: any) => String(source.source).replace('https://sofa-camera.invalid/', '');

describe('home tile camera streams', () => {
  it('answers only the home window’s own top-level bundled page', async () => {
    const f = await fixture(); await f.show();
    const start = f.handlers.get('camera-tile:start')!;
    const other = { mainFrame: { url: `${page}#camera` }, isDestroyed: () => false, send: vi.fn() };
    // A camera window, the panel or any other page of the app.
    expect(() => start({ sender: other, senderFrame: other.mainFrame }, 'camera-door')).toThrow('Untrusted camera request');
    // A sub-frame of the home window.
    expect(() => start({ sender: f.contents, senderFrame: { url: `${page}#home` } }, 'camera-door')).toThrow('Untrusted camera request');
    // The home window showing something that is not the bundle.
    f.contents.mainFrame.url = 'https://elsewhere.example/index.html#home';
    expect(() => start(f.event, 'camera-door')).toThrow('Untrusted camera request');
    f.contents.mainFrame.url = `${page}#home`;
    for (const channel of ['camera-tile:ids', 'camera-tile:stop', 'camera-tile:media', 'camera-tile:rtc-offer', 'camera-tile:rtc-candidate', 'camera-tile:rtc-stop']) {
      expect(() => f.handlers.get(channel)!({ sender: other, senderFrame: other.mainFrame }, 'camera-door')).toThrow('Untrusted camera request');
    }
    expect(f.sockets).toHaveLength(0);
    await expect(f.call('camera-tile:start', 'camera-door')).resolves.toMatchObject({ kind: 'hls' });
  });

  it('accepts configured camera ids only, never entities, the grid or anything else', async () => {
    const f = await fixture({ cameras: [{ id: 'camera-door', entity: 'camera.door' }, { id: 'all-cameras', entity: 'all' }] });
    await f.show();
    for (const id of ['camera.door', 'camera-other', 'all-cameras', '', 7, null, undefined, { id: 'camera-door' }, ['camera-door']]) {
      await expect(f.call('camera-tile:start', id)).rejects.toThrow('Unknown camera');
      await expect(f.call('camera-tile:media', id, '0'.repeat(36))).rejects.toThrow('Unknown camera');
      await expect(f.call('camera-tile:rtc-offer', id, crypto.randomUUID(), 'v=0\r\n')).rejects.toThrow('Unknown camera');
    }
    expect(f.sockets).toHaveLength(0);
    expect(f.tiles.ids).toEqual(['camera-door']);
  });

  it('hands out opaque media handles, never Home Assistant addresses or the token', async () => {
    const f = await fixture(); await f.show();
    const source = await f.call('camera-tile:start', 'camera-door');
    expect(JSON.stringify(source)).not.toMatch(/ha\.example|secret|api\/hls/);
    expect(source.source).toMatch(/^https:\/\/sofa-camera\.invalid\/[0-9a-f-]{36}$/);
    const playlist = new TextDecoder().decode(await f.call('camera-tile:media', 'camera-door', handleOf(source)));
    expect(playlist).toMatch(/^#EXTM3U\nhttps:\/\/sofa-camera\.invalid\/[0-9a-f-]{36}\n/);
    expect(playlist).not.toMatch(/ha\.example|secret/);
    // A handle belongs to its own tile, and ranges are checked as in camera windows.
    await f.call('camera-tile:start', 'camera-barn');
    await expect(f.call('camera-tile:media', 'camera-barn', handleOf(source))).rejects.toThrow('no longer available');
    await expect(f.call('camera-tile:media', 'camera-door', handleOf(source), { start: 'a', end: 2 })).rejects.toThrow('Invalid camera media range');
    await expect(f.call('camera-tile:media', 'camera-door', 7)).rejects.toThrow('Invalid camera media handle');
    expect(f.contents.send.mock.calls.flat().join(' ')).not.toContain(token);
  });

  it('refuses everything until Home shows, and stops every stream the moment it is hidden', async () => {
    const f = await fixture({ webrtc: ['camera.barn_live_view'] });
    await expect(f.call('camera-tile:start', 'camera-door')).rejects.toThrow('Home is not showing');
    expect(await f.call('camera-tile:ids')).toEqual([]);

    await f.show();
    expect(f.contents.send).toHaveBeenLastCalledWith('camera-tiles', ['camera-barn', 'camera-door']);
    const hls = await f.call('camera-tile:start', 'camera-door');
    await f.call('camera-tile:media', 'camera-door', handleOf(hls));
    await expect(f.call('camera-tile:start', 'camera-barn')).resolves.toMatchObject({ kind: 'webrtc' });
    const rtcId = crypto.randomUUID();
    await f.call('camera-tile:rtc-offer', 'camera-barn', rtcId, 'v=0\r\n');
    const signalling = f.sockets.at(-1)!;
    await Promise.resolve();
    signalling.emit({ type: 'event', id: 1, event: { type: 'answer', answer: 'v=0\r\nanswer' } });
    expect(f.contents.send).toHaveBeenLastCalledWith('camera-tile-rtc', { id: rtcId, type: 'answer', answer: 'v=0\r\nanswer' });
    expect(f.tiles.open.sort()).toEqual(['camera-barn', 'camera-door']);

    f.tiles.setActive(false);
    expect(f.tiles.open).toEqual([]);
    expect(signalling.close).toHaveBeenCalled();
    expect(signalling.sent.at(-1)).toMatchObject({ type: 'unsubscribe_events' });
    expect(f.contents.send).toHaveBeenLastCalledWith('camera-tiles', []);
    const sends = f.contents.send.mock.calls.length;
    const fetches = f.requests.length;
    await expect(f.call('camera-tile:media', 'camera-door', handleOf(hls))).rejects.toThrow('Home is not showing');
    await expect(f.call('camera-tile:rtc-offer', 'camera-barn', crypto.randomUUID(), 'v=0\r\n')).rejects.toThrow('Home is not showing');
    // Late signalling for a stopped session never reaches the page; late candidates are a no-op.
    signalling.emit({ type: 'event', id: 1, event: { type: 'candidate', candidate: { candidate: 'late' } } });
    await f.call('camera-tile:rtc-candidate', 'camera-barn', rtcId, { candidate: 'late' });
    expect(f.contents.send.mock.calls.length).toBe(sends);
    expect(f.requests.length).toBe(fetches);

    // Shown again: tiles may start afresh, but the old handles stay dead.
    await f.show();
    expect(f.contents.send).toHaveBeenLastCalledWith('camera-tiles', ['camera-barn', 'camera-door']);
    await expect(f.call('camera-tile:media', 'camera-door', handleOf(hls))).rejects.toThrow('no longer available');
    await expect(f.call('camera-tile:start', 'camera-door')).resolves.toMatchObject({ kind: 'hls' });
  });

  it('abandons a stream that was still starting when Home was hidden', async () => {
    const f = await fixture(); await f.show();
    const starting = f.call('camera-tile:start', 'camera-door');
    f.tiles.setActive(false);
    await expect(starting).rejects.toThrow('Home is not showing');
    await f.show();
    expect(f.tiles.open).toEqual([]);
    expect(f.log.mock.calls.flat().join('\n')).not.toContain('unavailable');
  });

  it('lets go of one tile’s stream when the page stops it', async () => {
    const f = await fixture({ webrtc: ['camera.door'] }); await f.show();
    await f.call('camera-tile:start', 'camera-door');
    const rtcId = crypto.randomUUID();
    await f.call('camera-tile:rtc-offer', 'camera-door', rtcId, 'v=0\r\n');
    await expect(f.call('camera-tile:rtc-offer', 'camera-door', rtcId, 'v=0\r\n')).rejects.toThrow('Invalid camera negotiation');
    await expect(f.call('camera-tile:rtc-offer', 'camera-door', 'not-a-uuid', 'v=0\r\n')).rejects.toThrow('Invalid camera negotiation');
    await f.call('camera-tile:stop', 'camera-door');
    expect(f.sockets.at(-1)!.close).toHaveBeenCalled();
    expect(f.tiles.open).toEqual([]);
  });

  it('stops and re-lists the tiles when the cameras change', async () => {
    const f = await fixture(); await f.show();
    await f.call('camera-tile:start', 'camera-door');
    f.tiles.reset();
    expect(f.tiles.open).toEqual([]);
    expect(f.contents.send).toHaveBeenLastCalledWith('camera-tiles', []);
    await f.show();
    expect(f.contents.send).toHaveBeenLastCalledWith('camera-tiles', ['camera-barn', 'camera-door']);
  });

  it('lists no tiles without a Home Assistant connection', async () => {
    const f = await fixture({ connect: false }); await f.show();
    expect(f.tiles.ids).toEqual([]);
    expect(f.contents.send).not.toHaveBeenCalled();
    await expect(f.call('camera-tile:start', 'camera-door')).rejects.toThrow('shows stills on Home'); // nothing decided, nothing live
    expect(f.requests).toEqual([]);
  });

  it('plays the low-resolution entity, logging the decision once per camera', async () => {
    const f = await fixture({ states: [
      { entity_id: 'camera.barn_live_view', state: 'idle' }, { entity_id: 'camera.barn_fluent', state: 'idle' }, { entity_id: 'camera.door', state: 'idle' },
    ] });
    await f.show();
    await f.call('camera-tile:start', 'camera-barn');
    await f.call('camera-tile:start', 'camera-door');
    await f.call('camera-tile:start', 'camera-barn');
    await f.show();
    expect(f.log.mock.calls.map(call => call[0])).toEqual(['Camera barn: home tile live (camera.barn_fluent)', 'Camera door: home tile live (camera.door)']);
    expect(f.sockets.filter(socket => socket.sent.some(message => message.type === 'camera/stream')).map(socket => socket.sent.at(-1).entity_id)).toEqual(['camera.barn_fluent', 'camera.door', 'camera.barn_fluent']);
    // One camera list serves every tile, until it is old.
    expect(f.requests.filter(path => path === '/api/states')).toHaveLength(1);
    f.advance(PREVIEW_LOOKUP_MS + 1);
    await f.call('camera-tile:start', 'camera-door');
    expect(f.requests.filter(path => path === '/api/states')).toHaveLength(2);
    expect(f.log).toHaveBeenCalledTimes(2);
  });

  it('keeps battery cameras on stills: only mains-powered cameras are listed or may start', async () => {
    const f = await fixture({ states: [
      { entity_id: 'camera.barn_live_view', state: 'idle' }, { entity_id: 'sensor.barn_battery', state: '81', attributes: { secret: 'ignored' } },
      { entity_id: 'camera.door', state: 'idle' }, { entity_id: 'sensor.door_battery_voltage', state: '4' },
    ] });
    await f.show();
    expect(f.tiles.ids).toEqual(['camera-door']);
    expect(f.contents.send).toHaveBeenLastCalledWith('camera-tiles', ['camera-door']);
    expect(f.log.mock.calls.map(call => call[0])).toEqual(['Camera barn: home tile still (battery)', 'Camera door: home tile live (camera.door)']);
    await expect(f.call('camera-tile:start', 'camera-barn')).rejects.toThrow('shows stills on Home');
    await expect(f.call('camera-tile:start', 'camera-door')).resolves.toMatchObject({ kind: 'hls' });
    expect(f.sockets.some(socket => socket.sent.some(message => message.entity_id === 'camera.barn_live_view'))).toBe(false);
  });

  it('lets live_tile override the detection either way', async () => {
    const f = await fixture({
      states: [{ entity_id: 'sensor.barn_battery', state: '81' }],
      cameras: [{ id: 'camera-barn', entity: 'camera.barn_live_view', liveTile: true }, { id: 'camera-door', entity: 'camera.door', liveTile: false }],
    });
    await f.show();
    expect(f.tiles.ids).toEqual(['camera-barn']);
    expect(f.log.mock.calls.map(call => call[0])).toEqual(['Camera barn: home tile live (camera.barn_live_view)', 'Camera door: home tile still (live_tile = false)']);
    await expect(f.call('camera-tile:start', 'camera-door')).rejects.toThrow('shows stills on Home');
  });

  it('shows stills until Home Assistant has said which cameras have batteries', async () => {
    const f = await fixture({ states: 'fail', cameras: [{ id: 'camera-barn', entity: 'camera.barn', previewEntity: 'camera.barn_sub', liveTile: true }, { id: 'camera-door', entity: 'camera.door' }] });
    await f.show();
    // Only the camera config.toml says is live: it needs no answer from Home Assistant at all.
    expect(f.tiles.ids).toEqual(['camera-barn']);
    expect(f.log.mock.calls.map(call => call[0])).toEqual(['Camera barn: home tile live (camera.barn_sub)']);
    await f.call('camera-tile:start', 'camera-barn');
    expect(f.sockets.at(-1)!.sent.at(-1)).toMatchObject({ type: 'camera/stream', entity_id: 'camera.barn_sub' });
    await expect(f.call('camera-tile:start', 'camera-door')).rejects.toThrow('shows stills on Home');
    expect(f.log).toHaveBeenCalledTimes(1); // the door is not decided yet
  });

  it('logs a failing tile once until it works again', async () => {
    const f = await fixture(); await f.show();
    const transport = vi.spyOn(f.service, 'transport').mockRejectedValue(new Error('This camera is offline or its live stream is unavailable'));
    await expect(f.call('camera-tile:start', 'camera-door')).rejects.toThrow('offline');
    await expect(f.call('camera-tile:start', 'camera-door')).rejects.toThrow('offline');
    const failures = () => f.log.mock.calls.map(call => String(call[0])).filter(line => line.startsWith('Camera tile stream unavailable'));
    expect(failures()).toEqual(['Camera tile stream unavailable for camera-door (camera.door): This camera is offline or its live stream is unavailable']);
    transport.mockRestore();
    await f.call('camera-tile:start', 'camera-door');
    vi.spyOn(f.service, 'transport').mockRejectedValue(new Error('again'));
    await expect(f.call('camera-tile:start', 'camera-door')).rejects.toThrow('again');
    expect(failures()).toHaveLength(2);
  });
});

describe('home tile still source', () => {
  it('asks a Ring camera\'s Last recording entity for stills, logged once', async () => {
    const f = await fixture({ states: [{ entity_id: 'camera.barn_live_view', state: 'idle' }, { entity_id: 'camera.barn_last_recording', state: 'idle' }] });
    expect(await f.tiles.stillEntity('camera-barn')).toBe('camera.barn_last_recording');
    expect(await f.tiles.stillEntity('camera-barn')).toBe('camera.barn_last_recording');
    expect(f.log.mock.calls.filter(([m]) => String(m).includes('home tile still from'))).toHaveLength(1);
    expect(await f.tiles.stillEntity('camera-door')).toBe('camera.door');
    expect(await f.tiles.stillEntity('camera-nope')).toBeNull();
  });
  it('falls back to the camera itself when Home Assistant does not answer', async () => {
    const f = await fixture({ states: 'fail' });
    expect(await f.tiles.stillEntity('camera-barn')).toBe('camera.barn_live_view');
  });
});
