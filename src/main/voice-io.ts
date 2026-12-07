/**
 * The real ends of push-to-talk (voice-ask.ts has the rules): Nod.ie's voice socket and the
 * microphone. Sofa owns the microphone: `pw-record` runs only while an ask is listening and is
 * killed when it ends, so there is nothing recording (and no desktop mic indicator) otherwise.
 */
import { execFile, spawn } from 'node:child_process';
import { connect } from 'node:net';
import { FrameDecoder, jsonFrame, VOICE_RATE } from './voice-frames';
import type { VoiceLink, VoiceLinkHandlers, VoiceMic, VoicePong } from './voice-ask';

/** `ping`: her answer, or null when there is no socket, no answer within `timeoutMs`, or not a pong. Never rejects. */
export function pingVoice(path: string | null, timeoutMs = 800): Promise<VoicePong | null> {
  if (!path) return Promise.resolve(null);
  return new Promise<VoicePong | null>((resolve) => {
    let done = false;
    const decoder = new FrameDecoder();
    const finish = (pong: VoicePong | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(pong);
    };
    const socket = connect(path);
    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.once('connect', () => socket.write(jsonFrame({ v: 1, type: 'ping' })));
    socket.on('data', (chunk: Buffer) => {
      try {
        for (const frame of decoder.push(chunk)) {
          if (frame.kind !== 'json') continue;
          const { type, busy, caps } = frame.message;
          return finish(type === 'pong' ? { busy: busy === true, caps: Array.isArray(caps) ? caps.filter((cap): cap is string => typeof cap === 'string') : [] } : null);
        }
      } catch { finish(null); }
    });
    socket.once('error', () => finish(null));
    socket.once('close', () => finish(null));
  });
}

/** A connection for one ask, or null when she can't be reached within `timeoutMs`. Never rejects. */
export function connectVoice(path: string | null, handlers: VoiceLinkHandlers, timeoutMs = 1000): Promise<VoiceLink | null> {
  if (!path) return Promise.resolve(null);
  return new Promise<VoiceLink | null>((resolve) => {
    let open = false;
    let over = false;
    const decoder = new FrameDecoder();
    const socket = connect(path);
    /** The connection is finished, by her or by a fault: tell the ask once (never after our own close). */
    const ended = () => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      socket.destroy();
      if (open) handlers.closed(); else resolve(null);
    };
    const timer = setTimeout(ended, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      open = true;
      resolve({
        send: (frame) => { if (!over && !socket.destroyed) socket.write(frame); },
        close: () => { over = true; socket.destroy(); },
      });
    });
    socket.on('data', (chunk: Buffer) => {
      if (over) return;
      try {
        for (const frame of decoder.push(chunk)) {
          if (over) return;
          if (frame.kind === 'json') handlers.message(frame.message);
        }
      } catch { ended(); }
    });
    socket.once('error', ended);
    socket.once('close', ended);
  });
}

/**
 * The echo-cancelled microphone, when PipeWire has one: a source (not an output's monitor) whose
 * name says so. From `pactl list short sources` (index, name, driver, format, state per line).
 */
export function echoCancelSource(sources: string): string | null {
  for (const line of sources.split('\n')) {
    const name = line.split('\t')[1]?.trim();
    if (!name || name.endsWith('.monitor')) continue;
    if (/echo[-_ ]?cancel|ec[-_]source/i.test(name)) return name;
  }
  return null;
}

/**
 * pw-record's arguments: headerless 16 kHz mono s16le on stdout, from `target` or the default
 * microphone. Newer PipeWire needs `--raw` for that; PipeWire 1.0 (Ubuntu 24.04) has no such
 * option, refuses it, and already writes headerless audio to `-`.
 */
export function pwRecordArgs(target: string | null, raw = true): string[] {
  return [...(target ? ['--target', target] : []), '--rate', String(VOICE_RATE), '--channels', '1', '--format', 's16', '--latency', '20ms', ...(raw ? ['--raw'] : []), '-'];
}

/** Whether pw-record's help offers `--raw`. Asked once; a failure assumes a current PipeWire. */
export function helpOffersRaw(help: string): boolean {
  return /(^|\s)--raw\b/m.test(help);
}

let rawSupport: Promise<boolean> | null = null;
const pwRecordHasRaw = (): Promise<boolean> => {
  // Only a clean answer is kept: a probe that failed is asked again next time, and meanwhile a
  // current PipeWire (which needs --raw) is assumed.
  rawSupport ??= new Promise<boolean | null>((resolve) => {
    execFile('pw-record', ['--help'], { timeout: 1000, encoding: 'utf8' }, (error, stdout, stderr) => {
      const help = `${stdout ?? ''}${stderr ?? ''}`;
      resolve(error || !help.trim() ? null : helpOffersRaw(help));
    });
  }).then((answer) => {
    if (answer === null) rawSupport = null;
    return answer ?? true;
  });
  return rawSupport;
};

const listSources = (): Promise<string> => new Promise((resolve) => {
  execFile('pactl', ['list', 'short', 'sources'], { timeout: 1000, encoding: 'utf8' }, (error, stdout) => resolve(error ? '' : stdout));
});

/**
 * Open the microphone until stop(). `stopped` is called when the recorder ends by itself (it
 * could not start, or the device went). After stop() nothing more is delivered.
 */
export function startMic(audio: (pcm: Buffer) => void, stopped: () => void, log: (line: string) => void, sources: () => Promise<string> = listSources, hasRaw: () => Promise<boolean> = pwRecordHasRaw): VoiceMic {
  let over = false;
  let child: ReturnType<typeof spawn> | null = null;
  const died = () => {
    if (over) return;
    over = true;
    stopped();
  };
  void Promise.all([sources().catch(() => ''), hasRaw().catch(() => true)]).then(([list, raw]) => {
    if (over) return;
    const target = echoCancelSource(list);
    log(`Voice: microphone ${target ? `echo-cancel source ${target}` : 'default source (no echo-cancel source)'}`);
    child = spawn('pw-record', pwRecordArgs(target, raw), { stdio: ['ignore', 'pipe', 'ignore'] });
    child.stdout?.on('data', (chunk: Buffer) => { if (!over) audio(chunk); });
    child.once('error', died);
    child.once('exit', died);
  });
  return {
    stop: () => {
      over = true;
      const recorder = child;
      if (!recorder || recorder.exitCode !== null || recorder.signalCode !== null) return;
      recorder.kill('SIGTERM');
      // A recorder that ignores the request must not keep the microphone.
      setTimeout(() => { if (recorder.exitCode === null && recorder.signalCode === null) recorder.kill('SIGKILL'); }, 1000).unref();
    },
  };
}
