import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FrameDecoder, jsonFrame, type VoiceFrame, type VoiceMessage } from '../src/main/voice-frames';
import { connectVoice, echoCancelSource, pingVoice, pwRecordArgs, startMic, helpOffersRaw } from '../src/main/voice-io';

describe('the microphone', () => {
  const sources = [
    '63\talsa_output.pci-0000_00_1f.3.HiFi__HDMI3__sink.monitor\tPipeWire\ts24-32le 2ch 48000Hz\tSUSPENDED',
    '67\talsa_input.pci-0000_00_1f.3.HiFi__Mic1__source\tPipeWire\ts32le 2ch 48000Hz\tSUSPENDED',
  ];
  it('prefers an echo-cancelled source, by name', () => {
    for (const name of ['echo-cancel-source', 'Echo_Cancel_Source', 'ec_source', 'effect_input.echo-cancel', 'echocancel.mic']) {
      expect(echoCancelSource([...sources, `70\t${name}\tPipeWire\ts16le 1ch 16000Hz\tRUNNING`].join('\n')), name).toBe(name);
    }
  });
  it('never takes an output’s monitor, and finds nothing where there is none', () => {
    expect(echoCancelSource(sources.join('\n'))).toBeNull();
    expect(echoCancelSource('70\techo-cancel-sink.monitor\tPipeWire\ts16le 1ch 16000Hz\tRUNNING')).toBeNull();
    expect(echoCancelSource('')).toBeNull();
    expect(echoCancelSource('garbage without tabs echo-cancel')).toBeNull();
  });
  it('records headerless 16 kHz mono s16le to stdout', () => {
    expect(pwRecordArgs(null)).toEqual(['--rate', '16000', '--channels', '1', '--format', 's16', '--latency', '20ms', '--raw', '-']);
    expect(pwRecordArgs('ec_source').slice(0, 2)).toEqual(['--target', 'ec_source']);
  });
  it('leaves out --raw for a PipeWire 1.0 pw-record, which refuses it', () => {
    expect(pwRecordArgs(null, false)).toEqual(['--rate', '16000', '--channels', '1', '--format', 's16', '--latency', '20ms', '-']);
    expect(helpOffersRaw('  -a, --raw                             RAW mode\n')).toBe(true);
    expect(helpOffersRaw('pw-record [options] [<file>|-]\n  -h, --help   Show this help\n      --list-targets\n')).toBe(false);
  });
  it('stopped before the sources are known: the recorder is never started', async () => {
    const lines: string[] = [];
    let stopped = 0;
    let answer: (list: string) => void = () => undefined;
    const mic = startMic(() => undefined, () => { stopped++; }, (line) => lines.push(line), () => new Promise<string>((resolve) => { answer = resolve; }), async () => true);
    mic.stop();
    answer('');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lines).toEqual([]); // the line that names the microphone comes with the recorder
    expect(stopped).toBe(0);
  });
});

describe('her voice socket', () => {
  let dir: string | undefined;
  let server: Server | undefined;
  const shut = async () => {
    await new Promise<void>((resolve) => { if (server) server.close(() => resolve()); else resolve(); });
    server = undefined;
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  };
  afterEach(shut);
  /** A stand-in for Nod.ie: `serve` gets every frame a connection sends. */
  async function nodie(serve: (socket: Socket, frame: VoiceFrame) => void, opened?: (socket: Socket) => void): Promise<string> {
    dir = mkdtempSync(join(tmpdir(), 'sofa-voice-'));
    const path = join(dir, 'voice.sock');
    server = createServer((socket) => {
      const decoder = new FrameDecoder();
      opened?.(socket);
      socket.on('error', () => undefined);
      socket.on('data', (chunk: Buffer) => { for (const frame of decoder.push(chunk)) serve(socket, frame); });
    });
    await new Promise<void>((resolve) => server!.listen(path, resolve));
    return path;
  }

  it('ping: busy and what she can do', async () => {
    const asked: VoiceMessage[] = [];
    const path = await nodie((socket, frame) => {
      if (frame.kind === 'json') asked.push(frame.message);
      socket.end(jsonFrame({ type: 'pong', v: 1, busy: false, presence: 'away', caps: ['ask', 'transcribe', 7, 'endpoint'] }));
    });
    expect(await pingVoice(path)).toEqual({ busy: false, caps: ['ask', 'transcribe', 'endpoint'] });
    expect(asked).toEqual([{ v: 1, type: 'ping' }]);
  });
  it('ping: null without a socket, without an answer, or with another answer', async () => {
    expect(await pingVoice(null)).toBeNull();
    expect(await pingVoice(join(tmpdir(), 'sofa-voice-nowhere', 'voice.sock'))).toBeNull();
    const silent = await nodie(() => undefined, (socket) => setTimeout(() => socket.destroy(), 200));
    expect(await pingVoice(silent, 60)).toBeNull();
    await shut();
    const wrong = await nodie((socket) => socket.end(jsonFrame({ type: 'error', code: 'invalid' })));
    expect(await pingVoice(wrong)).toBeNull();
  });
  it('an old Nod.ie without caps can do nothing new', async () => {
    const path = await nodie((socket) => socket.end(jsonFrame({ type: 'pong', busy: true })));
    expect(await pingVoice(path)).toEqual({ busy: true, caps: [] });
  });
  it('connect: frames go out, her messages come in, and her closing is reported once', async () => {
    const got: VoiceFrame[] = [];
    const path = await nodie((socket, frame) => {
      got.push(frame);
      if (frame.kind === 'json' && frame.message.type === 'end') socket.end(Buffer.concat([jsonFrame({ type: 'status', state: 'thinking' }), jsonFrame({ type: 'result', reply: 'ok', spoken: true })]));
    });
    const messages: VoiceMessage[] = [];
    let closed = 0;
    const link = await connectVoice(path, { message: (message) => messages.push(message), closed: () => { closed++; } });
    expect(link).not.toBeNull();
    link!.send(jsonFrame({ v: 1, type: 'ask' }));
    link!.send(jsonFrame({ type: 'end' }));
    await expect.poll(() => closed).toBe(1);
    expect(got.map((frame) => frame.kind === 'json' ? frame.message.type : 'audio')).toEqual(['ask', 'end']);
    expect(messages).toEqual([{ type: 'status', state: 'thinking' }, { type: 'result', reply: 'ok', spoken: true }]);
    link!.send(jsonFrame({ type: 'end' })); // after the end: dropped, no error
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closed).toBe(1);
  });
  it('connect: our own close is not reported, and she sees the connection go', async () => {
    let gone = false;
    const path = await nodie(() => undefined, (socket) => socket.on('close', () => { gone = true; }));
    let closed = 0;
    const link = await connectVoice(path, { message: () => undefined, closed: () => { closed++; } });
    link!.close();
    await expect.poll(() => gone).toBe(true);
    expect(closed).toBe(0);
  });
  it('connect: something that is not a frame ends the connection', async () => {
    const path = await nodie((socket) => socket.write(Buffer.from('HTTP/1.1 400 Bad Request\r\n\r\n')));
    let closed = 0;
    const messages: VoiceMessage[] = [];
    const link = await connectVoice(path, { message: (message) => messages.push(message), closed: () => { closed++; } });
    link!.send(jsonFrame({ v: 1, type: 'ask' }));
    await expect.poll(() => closed).toBe(1);
    expect(messages).toEqual([]);
  });
  it('connect: null when there is no socket', async () => {
    expect(await connectVoice(null, { message: () => undefined, closed: () => undefined })).toBeNull();
    let closed = 0;
    expect(await connectVoice(join(tmpdir(), 'sofa-voice-nowhere', 'voice.sock'), { message: () => undefined, closed: () => { closed++; } })).toBeNull();
    expect(closed).toBe(0);
  });
});
