import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NodieScreenSender, nodieScreen, sendScreenToSocket, type NodieScreen } from '../src/main/nodie-screen';
import { FrameDecoder, jsonFrame, type VoiceMessage } from '../src/main/voice-frames';

const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

describe('what is in front', () => {
  it('is "home" only for Sofa’s home screen in front of an unlocked session', () => {
    expect(nodieScreen({ homeInFront: true, locked: false })).toBe('home');
    expect(nodieScreen({ homeInFront: false, locked: false })).toBe('app');
    expect(nodieScreen({ homeInFront: true, locked: true })).toBe('app'); // the lock screen is "app"
    expect(nodieScreen({ homeInFront: false, locked: true })).toBe('app');
  });
});

function fixture(over: { caps?: string[] | null; answers?: boolean } = {}) {
  const state = { now: 0, caps: over.caps === undefined ? ['ask', 'screen'] : over.caps, answers: over.answers ?? true, pings: 0 };
  const sent: NodieScreen[] = [];
  const delays: number[] = [];
  const log: string[] = [];
  const sender = new NodieScreenSender({
    caps: async () => { state.pings++; return state.caps; },
    send: async (value) => { sent.push(value); return state.answers; },
    log: (line) => { log.push(line); },
    delay: async (ms) => { delays.push(ms); state.now += ms; },
    now: () => state.now,
  });
  return { sender, state, sent, delays, log };
}

describe('the screen reporter', () => {
  it('sends a change, forced: the same value again is still sent', async () => {
    const f = fixture();
    f.sender.changed('home');
    await settle();
    expect(f.sent).toEqual(['home']);
    f.state.now += 10_000;
    f.sender.changed('home');
    await settle();
    expect(f.sent).toEqual(['home', 'home']);
    expect(f.log).toEqual(['Nodie: screen home']); // said once
  });
  it('coalesces a burst to the newest value, at most one send per 2 s', async () => {
    const f = fixture();
    f.sender.changed('home');
    f.sender.changed('app');
    f.sender.changed('home');
    f.sender.changed('app');
    await settle();
    expect(f.sent).toEqual(['app']);
    f.sender.changed('home');
    await settle();
    expect(f.sent).toEqual(['app', 'home']);
    expect(f.delays).toEqual([300, 2000]); // settles first; then waits out the gap
  });
  it('picks up a change that arrives while a send is under way', async () => {
    const f = fixture();
    f.sender.changed('home');
    await Promise.resolve();
    f.sender.changed('app');
    await settle();
    expect(f.sent.at(-1)).toBe('app');
  });
  it('the timer repeats the value every 30 s, and not sooner', async () => {
    const f = fixture();
    f.sender.changed('home');
    await settle();
    for (let i = 0; i < 9; i++) { f.state.now += 3000; f.sender.tick('home'); await settle(); }
    expect(f.sent).toEqual(['home']);
    f.state.now += 3000;
    f.sender.tick('home');
    await settle();
    expect(f.sent).toEqual(['home', 'home']);
  });
  it('the timer sends a value that differs from what she was told (a lock found late)', async () => {
    const f = fixture();
    f.sender.changed('home');
    await settle();
    f.state.now += 3000;
    f.sender.tick('app');
    await settle();
    expect(f.sent).toEqual(['home', 'app']);
  });
  it('sends nothing to a Nod.ie whose ping has no "screen", or who is not there; asks again only every 30 s', async () => {
    for (const caps of [['ask', 'wake'], null]) {
      const f = fixture({ caps });
      f.sender.changed('home');
      await settle();
      expect(f.sent).toEqual([]);
      for (let i = 0; i < 5; i++) { f.state.now += 3000; f.sender.tick('home'); await settle(); }
      expect(f.state.pings).toBe(1);
      f.state.caps = ['screen'];
      f.state.now += 30_000;
      f.sender.tick('home');
      await settle();
      expect(f.sent).toEqual(['home']);
    }
  });
  it('a real change asks at once, whatever failed before', async () => {
    const f = fixture({ caps: null });
    f.sender.changed('home');
    await settle();
    f.state.caps = ['screen'];
    f.sender.changed('app');
    await settle();
    expect(f.sent).toEqual(['app']);
  });
  it('tries again after a send she did not answer', async () => {
    const f = fixture({ answers: false });
    f.sender.changed('home');
    await settle();
    f.state.answers = true;
    f.state.now += 3000;
    f.sender.tick('home');
    await settle();
    expect(f.sent).toEqual(['home']);
    f.state.now += 30_000;
    f.sender.tick('home');
    await settle();
    expect(f.sent).toEqual(['home', 'home']);
  });
  it('settled() waits for the report on its way, and is immediate when there is none', async () => {
    const f = fixture();
    let done = false;
    await f.sender.settled();
    f.sender.changed('home');
    void f.sender.settled().then(() => { done = true; });
    expect(done).toBe(false);
    expect(f.sent).toEqual([]);
    await settle();
    expect(done).toBe(true);
    expect(f.sent).toEqual(['home']);
  });
  it('never throws into the launcher', async () => {
    const sender = new NodieScreenSender({ caps: async () => { throw new Error('x'); }, send: async () => { throw new Error('y'); }, delay: async () => undefined, now: () => 0 });
    sender.changed('home');
    await settle();
    await sender.settled();
  });
});

describe('the screen frame on her socket', () => {
  let dir: string | undefined;
  let server: Server | undefined;
  afterEach(() => { server?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); server = undefined; dir = undefined; });
  const listen = (answer: (message: VoiceMessage) => VoiceMessage | null): Promise<{ path: string; got: VoiceMessage[] }> => new Promise((resolve) => {
    dir = mkdtempSync(join(tmpdir(), 'sofa-screen-'));
    const path = join(dir, 'voice.sock');
    const got: VoiceMessage[] = [];
    server = createServer((socket) => {
      const decoder = new FrameDecoder();
      socket.on('error', () => undefined);
      socket.on('data', (chunk: Buffer) => {
        for (const frame of decoder.push(chunk)) {
          if (frame.kind !== 'json') continue;
          got.push(frame.message);
          const reply = answer(frame.message);
          if (reply) socket.end(jsonFrame(reply));
        }
      });
    });
    server.listen(path, () => resolve({ path, got }));
  });

  it('sends {"v":1,"type":"screen","value"} and takes ok with the same word', async () => {
    const { path, got } = await listen((message) => ({ type: 'ok', screen: message.value }));
    expect(await sendScreenToSocket(path, 'home')).toBe(true);
    expect(await sendScreenToSocket(path, 'app')).toBe(true);
    expect(got).toEqual([{ v: 1, type: 'screen', value: 'home' }, { v: 1, type: 'screen', value: 'app' }]);
  });
  it('is false for another word, an error, silence or no socket', async () => {
    const wrong = await listen(() => ({ type: 'ok', screen: 'app' }));
    expect(await sendScreenToSocket(wrong.path, 'home')).toBe(false);
    server?.close();
    const refused = await listen(() => ({ type: 'error', code: 'unavailable' }));
    expect(await sendScreenToSocket(refused.path, 'home')).toBe(false);
    server?.close();
    const silent = await listen(() => null);
    expect(await sendScreenToSocket(silent.path, 'home', 50)).toBe(false);
    expect(await sendScreenToSocket(join(tmpdir(), 'no-such-dir', 'voice.sock'), 'home')).toBe(false);
    expect(await sendScreenToSocket(null, 'home')).toBe(false);
  });
});
