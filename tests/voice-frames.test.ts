import { describe, expect, it } from 'vitest';
import { AudioChunker, audioFrame, FrameDecoder, jsonFrame, KIND_AUDIO, KIND_JSON, MAX_AUDIO_BYTES, MAX_JSON_BYTES } from '../src/main/voice-frames';

const raw = (kind: number, payload: Buffer, length = payload.length) => {
  const head = Buffer.alloc(5);
  head.writeUInt8(kind, 0);
  head.writeUInt32BE(length, 1);
  return Buffer.concat([head, payload]);
};

describe('voice frames: writing', () => {
  it('frames JSON as J, length (big-endian), UTF-8', () => {
    const frame = jsonFrame({ v: 1, type: 'ask', source: 'push' });
    expect(frame[0]).toBe(0x4a);
    expect(frame.readUInt32BE(1)).toBe(frame.length - 5);
    expect(JSON.parse(frame.subarray(5).toString('utf8'))).toEqual({ v: 1, type: 'ask', source: 'push' });
    // Bytes, not characters.
    expect(jsonFrame({ type: 'é' }).readUInt32BE(1)).toBe(Buffer.byteLength('{"type":"é"}'));
  });
  it('refuses JSON over 4096 bytes', () => {
    expect(() => jsonFrame({ type: 'x'.repeat(MAX_JSON_BYTES) })).toThrow();
  });
  it('frames sound as A, and only whole samples of at most a second', () => {
    const frame = audioFrame(Buffer.from([1, 2, 3, 4]));
    expect([...frame]).toEqual([0x41, 0, 0, 0, 4, 1, 2, 3, 4]);
    expect(() => audioFrame(Buffer.alloc(0))).toThrow();
    expect(() => audioFrame(Buffer.alloc(3))).toThrow();
    expect(() => audioFrame(Buffer.alloc(MAX_AUDIO_BYTES + 2))).toThrow();
    expect(audioFrame(Buffer.alloc(MAX_AUDIO_BYTES))).toHaveLength(MAX_AUDIO_BYTES + 5);
  });
});

describe('AudioChunker', () => {
  const payloads = (frames: Buffer[]) => frames.map((frame) => [...frame.subarray(5)]);
  it('keeps half a sample for the next chunk', () => {
    const chunker = new AudioChunker();
    expect(payloads(chunker.push(Buffer.from([1, 2, 3])))).toEqual([[1, 2]]);
    expect(payloads(chunker.push(Buffer.from([4])))).toEqual([[3, 4]]);
    expect(chunker.push(Buffer.from([5]))).toEqual([]);
    expect(payloads(chunker.push(Buffer.from([6, 7, 8])))).toEqual([[5, 6, 7, 8]]);
  });
  it('cuts a long chunk into frames of at most a second', () => {
    const frames = new AudioChunker().push(Buffer.alloc(MAX_AUDIO_BYTES * 2 + 10, 7));
    expect(frames.map((frame) => frame.readUInt32BE(1))).toEqual([MAX_AUDIO_BYTES, MAX_AUDIO_BYTES, 10]);
    expect(frames.every((frame) => frame[0] === KIND_AUDIO)).toBe(true);
  });
});

describe('FrameDecoder', () => {
  it('reads frames however the bytes are split', () => {
    const stream = Buffer.concat([jsonFrame({ type: 'status', state: 'listening', level: 0.4 }), audioFrame(Buffer.from([9, 8])), jsonFrame({ type: 'result', spoken: true })]);
    for (const step of [1, 3, 7, stream.length]) {
      const decoder = new FrameDecoder();
      const frames = [];
      for (let at = 0; at < stream.length; at += step) frames.push(...decoder.push(stream.subarray(at, at + step)));
      expect(frames, `in steps of ${step}`).toEqual([
        { kind: 'json', message: { type: 'status', state: 'listening', level: 0.4 } },
        { kind: 'audio', pcm: Buffer.from([9, 8]) },
        { kind: 'json', message: { type: 'result', spoken: true } },
      ]);
    }
  });
  it('waits for the rest of a frame', () => {
    const decoder = new FrameDecoder();
    const frame = jsonFrame({ type: 'pong' });
    expect(decoder.push(frame.subarray(0, 4))).toEqual([]);
    expect(decoder.push(frame.subarray(4, 8))).toEqual([]);
    expect(decoder.push(frame.subarray(8))).toHaveLength(1);
  });
  it('refuses what is not a frame', () => {
    const bad: [string, Buffer][] = [
      ['an unknown kind', raw(0x58, Buffer.from('{}'))],
      ['JSON longer than 4096 bytes, before it has all arrived', raw(KIND_JSON, Buffer.alloc(0), MAX_JSON_BYTES + 1)],
      ['sound longer than a second', raw(KIND_AUDIO, Buffer.alloc(0), MAX_AUDIO_BYTES + 2)],
      ['half a sample', raw(KIND_AUDIO, Buffer.alloc(3))],
      ['not JSON', raw(KIND_JSON, Buffer.from('{nope'))],
      ['JSON that is not an object', raw(KIND_JSON, Buffer.from('[1]'))],
      ['null', raw(KIND_JSON, Buffer.from('null'))],
      ['no type', raw(KIND_JSON, Buffer.from('{"state":"listening"}'))],
      ['a type that is not a string', raw(KIND_JSON, Buffer.from('{"type":7}'))],
    ];
    for (const [what, bytes] of bad) expect(() => new FrameDecoder().push(bytes), what).toThrow();
  });
});
