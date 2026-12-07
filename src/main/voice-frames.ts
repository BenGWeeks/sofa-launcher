/**
 * The frames of Nod.ie's voice socket (`$XDG_RUNTIME_DIR/nodie/voice.sock`), both ways:
 * [kind, 1 byte][payload length, u32 big-endian][payload]. Kind 'J' is a JSON object with a
 * string `type`, at most 4096 bytes; kind 'A' is raw sound (16 kHz, mono, signed 16-bit
 * little-endian), an even number of bytes, at most one second (32000 bytes).
 */
export const KIND_JSON = 0x4a;
export const KIND_AUDIO = 0x41;
export const MAX_JSON_BYTES = 4096;
export const MAX_AUDIO_BYTES = 32_000;
export const VOICE_RATE = 16_000;

export type VoiceMessage = { type: string } & Record<string, unknown>;
export type VoiceFrame = { kind: 'json'; message: VoiceMessage } | { kind: 'audio'; pcm: Buffer };

function frame(kind: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(5);
  head.writeUInt8(kind, 0);
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, payload]);
}

export function jsonFrame(message: VoiceMessage): Buffer {
  const payload = Buffer.from(JSON.stringify(message), 'utf8');
  if (payload.length > MAX_JSON_BYTES) throw new Error('Voice message too long');
  return frame(KIND_JSON, payload);
}

/** One audio frame. The sound must already be whole samples and no more than a second: see AudioChunker. */
export function audioFrame(pcm: Buffer): Buffer {
  if (pcm.length === 0 || pcm.length % 2 !== 0 || pcm.length > MAX_AUDIO_BYTES) throw new Error('Not a whole audio frame');
  return frame(KIND_AUDIO, pcm);
}

/**
 * Cuts the microphone's stream into audio frames: whole samples only (a chunk may end half-way
 * through one; that byte waits for the next chunk) and never more than a second each.
 */
export class AudioChunker {
  private odd: Buffer | null = null;

  push(chunk: Buffer): Buffer[] {
    let pcm = this.odd ? Buffer.concat([this.odd, chunk]) : chunk;
    this.odd = null;
    if (pcm.length % 2) {
      this.odd = Buffer.from(pcm.subarray(pcm.length - 1));
      pcm = pcm.subarray(0, pcm.length - 1);
    }
    const frames: Buffer[] = [];
    for (let at = 0; at < pcm.length; at += MAX_AUDIO_BYTES) frames.push(audioFrame(pcm.subarray(at, Math.min(pcm.length, at + MAX_AUDIO_BYTES))));
    return frames;
  }
}

/**
 * Reads frames out of the socket's bytes, however they are split. A frame that breaks the rules
 * (unknown kind, too long, JSON that is not an object with a string `type`, half a sample)
 * throws: the connection is of no more use and the caller closes it.
 */
export class FrameDecoder {
  private pending: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): VoiceFrame[] {
    this.pending = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    const frames: VoiceFrame[] = [];
    for (;;) {
      if (this.pending.length < 5) break;
      const kind = this.pending.readUInt8(0);
      const length = this.pending.readUInt32BE(1);
      if (kind !== KIND_JSON && kind !== KIND_AUDIO) throw new Error('Unknown voice frame');
      if (length > (kind === KIND_JSON ? MAX_JSON_BYTES : MAX_AUDIO_BYTES)) throw new Error('Voice frame too long');
      if (this.pending.length < 5 + length) break;
      const payload = this.pending.subarray(5, 5 + length);
      this.pending = this.pending.subarray(5 + length);
      if (kind === KIND_AUDIO) {
        if (length % 2) throw new Error('Half an audio sample');
        frames.push({ kind: 'audio', pcm: Buffer.from(payload) });
        continue;
      }
      let message: unknown;
      try { message = JSON.parse(payload.toString('utf8')); } catch { throw new Error('Voice message is not JSON'); }
      if (!message || typeof message !== 'object' || Array.isArray(message) || typeof (message as { type?: unknown }).type !== 'string') throw new Error('Voice message has no type');
      frames.push({ kind: 'json', message: message as VoiceMessage });
    }
    return frames;
  }
}
