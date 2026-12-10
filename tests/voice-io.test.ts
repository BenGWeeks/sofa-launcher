import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FrameDecoder, jsonFrame, type VoiceFrame, type VoiceMessage } from '../src/main/voice-frames';
import { chooseMic, connectVoice, echoCancelFeeder, echoCancelSource, micLogName, microphoneState, pingVoice, prepareMic, pwRecordArgs, record, recordersRunning, sourceDescription, startMic, helpOffersRaw, type MicSources } from '../src/main/voice-io';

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
    let answer: (list: MicSources) => void = () => undefined;
    const mic = startMic(() => undefined, () => { stopped++; }, (line) => lines.push(line), () => new Promise<MicSources>((resolve) => { answer = resolve; }), async () => true);
    mic.stop();
    answer({ short: '', defaultSource: '' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lines).toEqual([]); // the line that names the microphone comes with the recorder
    expect(stopped).toBe(0);
  });
  it('prepared first: nothing has opened yet, and what it gives opens at once', async () => {
    const lines: string[] = [];
    const open = await prepareMic((line) => lines.push(line), async () => { throw new Error('no pactl'); }, async () => { throw new Error('no pw-record'); });
    expect(lines).toEqual([]);
    expect(recordersRunning()).toBe(0);
    const path = process.env.PATH;
    process.env.PATH = '/nonexistent'; // no test opens a real microphone
    try {
      const stopped = vi.fn();
      const mic = open(() => undefined, stopped);
      expect(lines).toHaveLength(1); // before anything else could happen
      await mic.closed;
      expect(stopped).toHaveBeenCalledOnce();
      expect(recordersRunning()).toBe(0);
    } finally { process.env.PATH = path; }
  });
});

describe('a recorder (a stand-in program, never the microphone)', () => {
  const until = async (what: () => boolean) => { while (!what()) await new Promise((resolve) => setTimeout(resolve, 5)); };
  /** One that will not stop when asked, and says when it is ready not to. */
  const STUBBORN = ['-c', 'trap "" TERM; while :; do echo x; sleep 0.02; done'];
  it('is closed only once it has exited; nothing is delivered from the moment it is stopped', async () => {
    const heard: string[] = [];
    const stopped: string[] = [];
    const mic = record('sh', STUBBORN, (pcm) => heard.push(pcm.toString()), () => stopped.push('by itself'));
    await until(() => heard.length > 2);
    let closed = false;
    void mic.closed.then(() => { closed = true; });
    const asked = performance.now();
    mic.stop();
    const heardThen = heard.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(closed).toBe(false);
    expect(recordersRunning()).toBe(1); // it still has the microphone
    await mic.closed;
    expect(performance.now() - asked).toBeLessThan(900); // it was a second
    expect(recordersRunning()).toBe(0);
    expect(heard).toHaveLength(heardThen);
    expect(stopped).toEqual([]);
  });
  it('is killed at once when asked to stop now', async () => {
    let heard = 0;
    const mic = record('sh', STUBBORN, () => { heard++; }, () => undefined);
    await until(() => heard > 0);
    const asked = performance.now();
    mic.stop(true);
    await mic.closed;
    expect(performance.now() - asked).toBeLessThan(140);
    mic.stop(); // again does nothing
  });
  it('that ends by itself, or cannot start, says so and is closed', async () => {
    for (const program of ['true', '/nonexistent/pw-record']) {
      const stopped = vi.fn();
      const mic = record(program, [], () => undefined, stopped);
      await mic.closed;
      await until(() => stopped.mock.calls.length > 0);
      expect(stopped).toHaveBeenCalledOnce();
      expect(recordersRunning()).toBe(0);
      mic.stop(true);
    }
  });
});

describe('which microphone (voice_echo_cancel)', () => {
  const MONITOR = '63\talsa_output.pci-0000_00_1f.3.HiFi__HDMI3__sink.monitor\tPipeWire\ts24-32le 2ch 48000Hz\tSUSPENDED';
  const KINECT = 'alsa_input.usb-Microsoft_Xbox_NUI_Sensor_A00361A01234567A-01.analog-surround-40';
  const WEBCAM = 'alsa_input.usb-Webcam.mono-fallback';
  const EC = 'echo-cancel-source';
  const row = (index: number, name: string) => `${index}\t${name}\tPipeWire\ts16le 1ch 16000Hz\tSUSPENDED`;
  const plain = [MONITOR, row(67, KINECT), row(68, WEBCAM)].join('\n');
  // The monitor and the echo-cancelled source come first, so "the first source" would be wrong.
  const withEc = [MONITOR, row(70, EC), row(71, 'echo-cancel-sink.monitor'), row(67, KINECT), row(68, WEBCAM)].join('\n');

  it('on, with an echo-cancelled source: that source, whatever the default is', () => {
    for (const usual of [EC, KINECT, '']) {
      expect(chooseMic(withEc, usual, true), usual).toEqual({ target: EC, echoCancelled: true, available: true });
    }
  });
  it('on, with none: the default source', () => {
    expect(chooseMic(plain, KINECT, true)).toEqual({ target: null, echoCancelled: false, available: false });
    expect(chooseMic('', '', true)).toEqual({ target: null, echoCancelled: false, available: false });
  });
  it('off, with none: the default source', () => {
    expect(chooseMic(plain, KINECT, false)).toEqual({ target: null, echoCancelled: false, available: false });
  });
  it('off, and the default is a plain microphone: the default source', () => {
    expect(chooseMic(withEc, WEBCAM, false)).toEqual({ target: null, echoCancelled: false, available: true });
    expect(chooseMic(withEc, `${WEBCAM}\n`, false).target).toBeNull();
  });
  it('off, and the default is the echo-cancelled source: the first real microphone that is not', () => {
    expect(chooseMic(withEc, EC, false)).toEqual({ target: KINECT, echoCancelled: false, available: true });
    expect(chooseMic(withEc, `${EC}\n`, false).target).toBe(KINECT);
  });
  it('off, and the default is unknown or a monitor: the first real microphone, never a monitor', () => {
    expect(chooseMic(withEc, '', false).target).toBe(KINECT);
    expect(chooseMic(withEc, 'echo-cancel-sink.monitor', false).target).toBe(KINECT);
    expect(chooseMic(withEc, 'alsa_output.pci-0000_00_1f.3.HiFi__HDMI3__sink.monitor', false).target).toBe(KINECT);
  });
  it('off, and the echo-cancelled source is the only microphone: the default, which is it', () => {
    expect(chooseMic([MONITOR, row(70, EC)].join('\n'), EC, false)).toEqual({ target: null, echoCancelled: true, available: true });
  });

  // The TV: the motherboard's empty jacks are listed before the Kinect, and PipeWire's echo
  // canceller (echo-cancel-capture, target.object = the Kinect) records from the Kinect.
  const JACK2 = 'alsa_input.usb-Generic_USB_Audio-00.HiFi__hw_Audio_2__source';
  const JACK1 = 'alsa_input.usb-Generic_USB_Audio-00.HiFi__hw_Audio_1__source';
  const KINECT2 = 'alsa_input.usb-Microsoft_Xbox_NUI_Sensor_SERIAL0000000000-02.analog-surround-40';
  const tv = [row(80, EC), MONITOR, row(81, 'echo-cancel-sink.monitor'), row(84, JACK2), row(85, JACK1), row(86, KINECT2)].join('\n');
  const capture = (source: string, target: string | null, node = 'echo-cancel-capture') => [
    'Source Output #120', '\tDriver: PipeWire', '\tOwner Module: n/a', '\tClient: 41', `\tSource: ${source}`,
    '\tSample Specification: float32le 4ch 48000Hz', '\tChannel Map: front-left,front-right,rear-left,rear-right',
    '\tCorked: no', '\tMute: no', '\tBuffer Latency: 0 usec', '\tSource Latency: 0 usec', '\tResample method: PipeWire', '\tProperties:',
    '\t\tmedia.name = "Echo-Cancel Capture"', `\t\tnode.name = "${node}"`, '\t\tnode.description = "Echo-Cancel Capture"',
    ...(target === null ? [] : [`\t\ttarget.object = "${target}"`]),
    '\t\tmedia.class = "Stream/Input/Audio"', '\t\tobject.serial = "120"', '',
  ].join('\n');
  // Another app recording (a browser's mic stream), from a jack: never taken for the canceller's.
  const browser = ['Source Output #130', '\tDriver: PipeWire', '\tSource: 84', '\tCorked: no', '\tProperties:',
    '\t\tapplication.name = "Chromium"', '\t\tnode.name = "Chromium input"', '\t\ttarget.object = "' + JACK2 + '"', ''].join('\n');

  it('off, on the TV: the microphone that feeds the echo canceller, not the first (an empty jack)', () => {
    expect(chooseMic(tv, EC, false)).toEqual({ target: JACK2, echoCancelled: false, available: true }); // the old order
    expect(chooseMic(tv, EC, false, capture('86', KINECT2))).toEqual({ target: KINECT2, echoCancelled: false, available: true });
    expect(chooseMic(tv, EC, false, [browser, capture('86', KINECT2)].join('\n'))).toEqual({ target: KINECT2, echoCancelled: false, available: true });
  });
  it('finds the feeder by target.object first, else by its Source index', () => {
    expect(echoCancelFeeder(capture('86', KINECT2), tv)).toBe(KINECT2);
    expect(echoCancelFeeder(capture('86', null), tv)).toBe(KINECT2);
    expect(echoCancelFeeder(capture('85', KINECT2), tv)).toBe(KINECT2); // the target wins
    expect(echoCancelFeeder(capture('4294967295', '86'), tv)).toBe(KINECT2); // a target by number
    expect(echoCancelFeeder(capture('86', 'alsa_input.gone'), tv)).toBe(KINECT2); // a target that is not there
  });
  it('suspended or unlinked (no Source index, or one no source has): the target alone', () => {
    expect(echoCancelFeeder(capture('4294967295', KINECT2), tv)).toBe(KINECT2);
    expect(echoCancelFeeder(capture('n/a', KINECT2), tv)).toBe(KINECT2);
    expect(chooseMic(tv, EC, false, capture('4294967295', KINECT2)).target).toBe(KINECT2);
  });
  it('no feeder to be found: the old order', () => {
    expect(echoCancelFeeder('', tv)).toBeNull(); // no source-outputs, or pactl did not answer
    expect(echoCancelFeeder(browser, tv)).toBeNull(); // only other apps' streams
    expect(echoCancelFeeder(capture('4294967295', null), tv)).toBeNull(); // unlinked, no target
    expect(echoCancelFeeder(capture('80', EC), tv)).toBeNull(); // never the echo-cancelled source itself
    expect(echoCancelFeeder(capture('63', null), tv)).toBeNull(); // never a monitor
    expect(chooseMic(tv, EC, false, capture('4294967295', null)).target).toBe(JACK2);
  });
  it('the feeder only matters with echo cancelling off and the default echo-cancelled', () => {
    expect(chooseMic(tv, EC, true, capture('86', KINECT2)).target).toBe(EC);
    expect(chooseMic(tv, JACK1, false, capture('86', KINECT2)).target).toBeNull();
  });
  it('Settings names the feeder too', () => {
    const tvLong = ['Source #86', '\tState: SUSPENDED', `\tName: ${KINECT2}`, '\tDescription: Xbox NUI Sensor Analog Surround 4.0', '',
      'Source #84', '\tState: SUSPENDED', `\tName: ${JACK2}`, '\tDescription: USB Audio Line In', ''].join('\n');
    expect(microphoneState({ short: tv, defaultSource: EC, long: tvLong, outputs: capture('86', KINECT2) }, false))
      .toEqual({ echoCancel: false, available: true, description: 'Xbox NUI Sensor Analog Surround 4.0' });
    expect(microphoneState({ short: tv, defaultSource: EC, long: tvLong }, false).description).toBe('USB Audio Line In');
  });
  it('says in the journal which it took, and why', () => {
    expect(micLogName(EC, true, true)).toBe(`echo-cancel source ${EC}`);
    expect(micLogName(null, false, false)).toBe('default source (no echo-cancel source)');
    expect(micLogName(KINECT, false, true)).toBe(`source ${KINECT} (echo cancelling off)`);
    expect(micLogName(null, false, true)).toBe('default source (echo cancelling off)');
  });

  const long = [
    'Source #63', '\tState: SUSPENDED', '\tName: alsa_output.pci-0000_00_1f.3.HiFi__HDMI3__sink.monitor', '\tDescription: Monitor of Built-in Audio', '',
    'Source #67', '\tState: SUSPENDED', `\tName: ${KINECT}`, '\tDescription: Xbox NUI Sensor Analog Surround 4.0', '\tProperties:', '\t\tdevice.description = "Xbox NUI Sensor"', '',
    'Source #70', '\tState: RUNNING', `\tName: ${EC}`, '\tDescription: Echo-cancelled microphone (Kinect)', '',
  ].join('\n');
  it('reads a source’s description', () => {
    expect(sourceDescription(long, EC)).toBe('Echo-cancelled microphone (Kinect)');
    expect(sourceDescription(long, KINECT)).toBe('Xbox NUI Sensor Analog Surround 4.0');
    expect(sourceDescription(long, 'missing')).toBeNull();
    expect(sourceDescription('', EC)).toBeNull();
  });
  it('tells Settings the microphone in use and whether echo cancelling can be had', () => {
    expect(microphoneState({ short: withEc, defaultSource: EC, long }, true)).toEqual({ echoCancel: true, available: true, description: 'Echo-cancelled microphone (Kinect)' });
    expect(microphoneState({ short: withEc, defaultSource: EC, long }, false)).toEqual({ echoCancel: false, available: true, description: 'Xbox NUI Sensor Analog Surround 4.0' });
    expect(microphoneState({ short: plain, defaultSource: KINECT, long }, true)).toEqual({ echoCancel: true, available: false, description: 'Xbox NUI Sensor Analog Surround 4.0' });
    // No description: the name. pactl not answering: a plain word.
    expect(microphoneState({ short: plain, defaultSource: WEBCAM, long }, true).description).toBe(WEBCAM);
    expect(microphoneState({ short: '', defaultSource: '' }, true)).toEqual({ echoCancel: true, available: false, description: 'Default microphone' });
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
