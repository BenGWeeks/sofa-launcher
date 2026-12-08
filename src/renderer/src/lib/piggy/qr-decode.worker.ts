/**
 * The scanner's decoding, off the screen's main thread so the remote stays instant while a
 * square is being read. Gets one square's pixels at a time (the buffer is transferred, not
 * copied) and answers with the wallet connection found, or null.
 */
import { reusingDecoder } from './qr-decode';

export interface DecodeRequest { id: number; data: Uint8ClampedArray; width: number; height: number }
export interface DecodeReply { id: number; text: string | null }

const decode = reusingDecoder();

self.onmessage = (e: MessageEvent<DecodeRequest>) => {
  const { id, data, width, height } = e.data;
  let text: string | null = null;
  try { text = decode(data, width, height); } catch { text = null; }
  const reply: DecodeReply = { id, text };
  self.postMessage(reply);
};
