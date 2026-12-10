/**
 * The real ends of push-to-talk (voice-ask.ts has the rules): Nod.ie's voice socket and the
 * microphone. Sofa owns the microphone: `pw-record` runs only while an ask is listening and is
 * killed when it ends, so there is nothing recording (and no desktop mic indicator) otherwise.
 */
import { execFile, spawn } from 'node:child_process';
import { connect } from 'node:net';
import { FrameDecoder, jsonFrame, VOICE_RATE } from './voice-frames';
import type { VoiceLink, VoiceLinkHandlers, VoiceMic, VoicePong } from './voice-ask';
import type { MicrophoneState } from '@shared/types';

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

const ECHO_CANCEL = /echo[-_ ]?cancel|ec[-_]source/i;

/** The microphones in `pactl list short sources` (index, name, driver, format, state per line): never an output's monitor. */
function microphones(sources: string): string[] {
  return sources.split('\n').map((line) => line.split('\t')[1]?.trim() ?? '').filter((name) => name && !name.endsWith('.monitor'));
}

/**
 * The echo-cancelled microphone, when PipeWire has one: a source (not an output's monitor) whose
 * name says so. From `pactl list short sources`.
 */
export function echoCancelSource(sources: string): string | null {
  return microphones(sources).find((name) => ECHO_CANCEL.test(name)) ?? null;
}

export interface MicChoice {
  /** The source pw-record is pointed at; null: the default source. */
  target: string | null;
  /** Whether that microphone is the echo-cancelled one. */
  echoCancelled: boolean;
  /** Whether PipeWire has an echo-cancelled source at all. */
  available: boolean;
}

/** A real microphone's name: not the echo-cancelled source, nor an output's monitor. */
const plainMic = (name: string | undefined): string | null =>
  name && !name.endsWith('.monitor') && !ECHO_CANCEL.test(name) ? name : null;

/** A `key = "value"` property in one block of `pactl list …`. */
const pactlProperty = (block: string, key: string): string | undefined =>
  new RegExp(`^\\s*${key.replace(/\./g, '\\.')}\\s*=\\s*"(.*)"\\s*$`, 'm').exec(block)?.[1];

/**
 * The microphone PipeWire's echo canceller records from, from `pactl list source-outputs` and
 * `pactl list short sources` (index, name, …): the stream whose node.name says echo-cancel
 * (echo-cancel-capture), by its target.object (or the older node.target), else by its `Source:`
 * index. An idle stream may be unlinked (no index, or one no source has), so the target comes
 * first. Only a real microphone is taken; null when there is none.
 */
export function echoCancelFeeder(outputs: string, sources: string): string | null {
  const rows = sources.split('\n').map((line) => line.split('\t')).filter((cells) => cells.length > 1)
    .map((cells) => ({ index: cells[0]!.trim(), name: cells[1]!.trim() }));
  const byIndex = (index: string | undefined) => plainMic(index === undefined ? undefined : rows.find((row) => row.index === index)?.name);
  // target.object may name the source by its number instead of its name.
  const byTarget = (target: string) => plainMic(rows.find((row) => row.name === target)?.name) ?? (/^\d+$/.test(target) ? byIndex(target) : null);
  for (const block of outputs.split(/^(?=Source Output #)/m)) {
    const node = pactlProperty(block, 'node.name');
    if (!node || !ECHO_CANCEL.test(node)) continue;
    const target = pactlProperty(block, 'target.object') ?? pactlProperty(block, 'node.target');
    const found = (target ? byTarget(target) : null) ?? byIndex(/^\s*Source:\s*(\d+)\s*$/m.exec(block)?.[1]);
    if (found) return found;
  }
  return null;
}

/**
 * Which microphone to record from. `echoCancel` (voice_echo_cancel) on: the echo-cancelled source
 * when there is one, else the default. Off: the default source unless that is the echo-cancelled
 * one (or unknown), then the microphone that feeds the echo canceller (`outputs`: `pactl list
 * source-outputs`), else the first real microphone that is not echo-cancelled; with no other,
 * the default.
 */
export function chooseMic(sources: string, defaultSource: string, echoCancel: boolean, outputs = ''): MicChoice {
  const names = microphones(sources);
  const cancelled = names.find((name) => ECHO_CANCEL.test(name)) ?? null;
  if (!cancelled) return { target: null, echoCancelled: false, available: false };
  if (echoCancel) return { target: cancelled, echoCancelled: true, available: true };
  const usual = defaultSource.trim();
  if (usual && !usual.endsWith('.monitor') && !ECHO_CANCEL.test(usual)) return { target: null, echoCancelled: false, available: true };
  const plain = echoCancelFeeder(outputs, sources) ?? names.find((name) => !ECHO_CANCEL.test(name)) ?? null;
  return { target: plain, echoCancelled: !plain, available: true };
}

/** A source's Description in `pactl list sources`, or null when it is not listed. */
export function sourceDescription(list: string, name: string): string | null {
  let current = '';
  for (const line of list.split('\n')) {
    const named = /^\s*Name:\s*(.+?)\s*$/.exec(line);
    if (named) { current = named[1]!; continue; }
    const described = /^\s*Description:\s*(.+?)\s*$/.exec(line);
    if (described && current === name) return described[1]!;
  }
  return null;
}

/** What `pactl` says about the microphones; every part is '' when it could not be asked. */
export interface MicSources {
  /** `pactl list short sources` */
  short: string;
  /** `pactl get-default-source` */
  defaultSource: string;
  /** `pactl list sources` (for descriptions); only asked for Settings. */
  long?: string;
  /** `pactl list source-outputs` (what the echo canceller records from); only asked with echo cancelling off. */
  outputs?: string;
}

/** Settings → Microphone: the microphone Record would use now, by its description. */
export function microphoneState(sources: MicSources, echoCancel: boolean): MicrophoneState {
  const choice = chooseMic(sources.short, sources.defaultSource, echoCancel, sources.outputs);
  const name = choice.target ?? sources.defaultSource.trim();
  const description = (name && (sourceDescription(sources.long ?? '', name) ?? name)) || 'Default microphone';
  return { echoCancel, available: choice.available, description: description.slice(0, 120) };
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

const pactl = (...args: string[]): Promise<string> => new Promise((resolve) => {
  // LC_ALL=C: the "Name:" and "Description:" labels are read, and pactl translates them.
  execFile('pactl', args, { timeout: 1000, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }, (error, stdout) => resolve(error ? '' : stdout));
});

/**
 * Ask PipeWire for its microphones (`descriptions`: with their descriptions too; `outputs`: with
 * the streams recording from them, for echo cancelling off). Never rejects.
 */
export async function micSources(descriptions = false, outputs = false): Promise<MicSources> {
  const [short, defaultSource, long, streams] = await Promise.all([
    pactl('list', 'short', 'sources'), pactl('get-default-source'),
    descriptions ? pactl('list', 'sources') : '', outputs ? pactl('list', 'source-outputs') : '',
  ]);
  return { short, defaultSource, long, outputs: streams };
}

/** The journal's name for the chosen microphone. */
export function micLogName(target: string | null, echoCancelled: boolean, available: boolean): string {
  if (echoCancelled && target) return `echo-cancel source ${target}`;
  return `${target ? `source ${target}` : 'default source'} (${available ? 'echo cancelling off' : 'no echo-cancel source'})`;
}

/** Recorders running now, for killMicsNow. */
const recorders = new Set<ReturnType<typeof spawn>>();
/** How many have the microphone, or may have. */
export const recordersRunning = (): number => recorders.size;
let micsClosed = false;
/** A recorder asked to stop has this long before it is killed: until it has gone it still has the microphone. */
const STOP_GRACE_MS = 150;

/**
 * The launcher is exiting (app.exit: no event loop left for stop()'s SIGTERM-then-SIGKILL): end
 * every recorder at once with SIGKILL, and open no more. Synchronous; safe to call twice.
 */
export function killMicsNow(): void {
  micsClosed = true;
  for (const recorder of recorders) {
    try { if (recorder.exitCode === null && recorder.signalCode === null) recorder.kill('SIGKILL'); } catch { /* already gone */ }
  }
  recorders.clear();
}

/**
 * Open the microphone (chooseMic says which) until stop(). `stopped` is called when the recorder ends by itself (it
 * could not start, or the device went). After stop() nothing more is delivered.
 */
export function startMic(audio: (pcm: Buffer) => void, stopped: () => void, log: (line: string) => void, sources: () => Promise<MicSources> = micSources, hasRaw: () => Promise<boolean> = pwRecordHasRaw, echoCancel = true): VoiceMic {
  let over = false;
  let mic: VoiceMic | null = null;
  void prepareMic(log, sources, hasRaw, echoCancel).then((open) => { if (!over) mic = open(audio, stopped); });
  return { stop: () => { over = true; mic?.stop(); } };
}

/** An open microphone that says when it has really let go of the device. */
export interface Recorder extends VoiceMic {
  /** Nothing more is delivered from here on. `now`: without giving it time to stop by itself. */
  stop(now?: boolean): void;
  /** The recorder has exited (or never started). */
  closed: Promise<void>;
}
/** Opens the microphone at once: nothing is waited for between the call and the recorder starting. */
export type OpenMic = (audio: (pcm: Buffer) => void, stopped: () => void) => Recorder;

/** Everything that has to be asked before the microphone can open (which one, and how): what it gives then opens it. Never rejects. */
export async function prepareMic(log: (line: string) => void, sources: () => Promise<MicSources> = micSources, hasRaw: () => Promise<boolean> = pwRecordHasRaw, echoCancel = true): Promise<OpenMic> {
  const [list, raw] = await Promise.all([sources().catch((): MicSources => ({ short: '', defaultSource: '' })), hasRaw().catch(() => true)]);
  const { target, echoCancelled, available } = chooseMic(list.short, list.defaultSource, echoCancel, list.outputs);
  return (audio, stopped) => {
    log(`Voice: microphone ${micLogName(target, echoCancelled, available)}`);
    return record('pw-record', pwRecordArgs(target, raw), audio, stopped);
  };
}

/** Run a recorder: its output is the audio. `stopped` when it ends by itself, or could not start. Exported for tests. */
export function record(program: string, args: string[], audio: (pcm: Buffer) => void, stopped: () => void): Recorder {
  let over = false;
  const died = () => {
    if (over) return;
    over = true;
    stopped();
  };
  if (micsClosed) {
    queueMicrotask(died);
    return { stop: () => { over = true; }, closed: Promise.resolve() };
  }
  const recorder = spawn(program, args, { stdio: ['ignore', 'pipe', 'ignore'] });
  recorders.add(recorder);
  const running = () => recorder.pid !== undefined && recorder.exitCode === null && recorder.signalCode === null;
  const closed = new Promise<void>((resolve) => {
    const gone = () => { recorders.delete(recorder); resolve(); };
    recorder.once('exit', gone);
    // One that could not start never exits. Any other error (a signal that failed) leaves it running.
    recorder.on('error', () => { if (!running()) gone(); died(); });
  });
  recorder.once('exit', died);
  recorder.stdout.on('data', (chunk: Buffer) => { if (!over) audio(chunk); });
  return {
    closed,
    stop: (now = false) => {
      over = true;
      if (!running()) return;
      recorder.kill(now ? 'SIGKILL' : 'SIGTERM');
      if (!now) setTimeout(() => { if (running()) recorder.kill('SIGKILL'); }, STOP_GRACE_MS).unref();
    },
  };
}
