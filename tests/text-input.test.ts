import { afterEach, describe, expect, it, vi } from 'vitest';

const input = vi.hoisted(() => ({ end: vi.fn(), on: vi.fn() }));
vi.mock('node:child_process', () => ({
  execFile: vi.fn((_file, _args, _options, callback) => {
    queueMicrotask(() => callback(null));
    return { stdin: input };
  }),
}));
import { execFile } from 'node:child_process';
import { DICTATION_UNTRUSTED, pressEnter, tidyDictation, transcribe, typeText } from '../src/main/text-input';
import type { ServiceTrust } from '../src/main/dictation-trust';

/** The speech port belongs to a trusted account. */
const trusted = { trust: async (): Promise<ServiceTrust> => ({ ok: true }) };

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('TV text input', () => {
  it('passes literal text on stdin rather than exposing it in process arguments', async () => {
    const text = 'secret $(echo unsafe) @ sign';
    await typeText(text);
    expect(execFile).toHaveBeenCalledWith('xdotool', ['type', '--clearmodifiers', '--delay', '5', '--file', '-'], { timeout: 15000 }, expect.any(Function));
    expect(input.end).toHaveBeenCalledWith(text);
  });
  it.each(['\x00', 'x'.repeat(2001), 42])('rejects invalid input before spawning a process', async (text) => {
    await expect(typeText(text)).rejects.toThrow('Invalid text');
    expect(execFile).not.toHaveBeenCalled();
  });
  it('sends recordings only to the local speech endpoint and returns text for review', async () => {
    const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ text: ' A film title ' }) }));
    vi.stubGlobal('fetch', fetch);
    expect(await transcribe(new Uint8Array(120), trusted)).toBe('A film title');
    expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:8100/v1/audio/transcriptions', expect.objectContaining({ method: 'POST', body: expect.any(FormData) }));
  });
  it('gives the recording its own name, and gives up when the caller does', async () => {
    const fetch = vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    vi.stubGlobal('fetch', fetch);
    const stop = new AbortController();
    const words = transcribe(new Uint8Array(120), { ...trusted, filename: 'speech.wav', signal: stop.signal });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const form = fetch.mock.calls[0]![1].body as FormData;
    expect((form.get('file') as File).name).toBe('speech.wav');
    stop.abort();
    await expect(words).rejects.toThrow('aborted');
  });
  it('presses Enter for Search as a fixed key, with no text in the arguments', async () => {
    await pressEnter();
    expect(execFile).toHaveBeenCalledWith('xdotool', ['key', '--clearmodifiers', 'Return'], { timeout: 2000 }, expect.any(Function));
  });
  it.each([
    ['Snowden, NSA, encryption, pull.', 'Snowden NSA encryption pull'],
    ["What's up?", "What's up"],
    ['AC/DC', 'AC/DC'],
    ['Spider-Man 2.', 'Spider-Man 2'],
    ['Fast & Furious...', 'Fast & Furious'],
    ['Version 3.5, with 1,000 extras!', 'Version 3.5 with 1,000 extras'],
    ['  Dr. No…  ', 'Dr No'],
    ['.', ''],
  ])('turns dictated %j into search words %j', (spoken, words) => {
    expect(tidyDictation(spoken)).toBe(words);
  });
  it('tidies what the speech service returns', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ text: ' Snowden, NSA, encryption, pull. ' }) })));
    expect(await transcribe(new Uint8Array(120), trusted)).toBe('Snowden NSA encryption pull');
  });
  it('sends nothing when the speech port belongs to another person’s account', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    const log = vi.fn(); const toast = vi.fn();
    await expect(transcribe(new Uint8Array(120), { trust: async () => ({ ok: false, reason: 'untrusted', uid: 1001 }), log, toast })).rejects.toThrow(DICTATION_UNTRUSTED);
    expect(fetch).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledExactlyOnceWith('Dictation service isn’t trusted');
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^Dictation: refused \(before sending\): 127\.0\.0\.1:8100 belongs to uid 1001/));
  });
  it.each([
    ['cannot be read', async (): Promise<ServiceTrust> => ({ ok: false, reason: 'unreadable' })],
    ['throws', async (): Promise<ServiceTrust> => { throw new Error('no /proc'); }],
  ])('sends nothing when the listener %s', async (_what, trust) => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    const toast = vi.fn();
    await expect(transcribe(new Uint8Array(120), { trust, toast })).rejects.toThrow(DICTATION_UNTRUSTED);
    expect(fetch).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledOnce();
  });
  it('says the service is unavailable, without a warning, when nothing listens', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    const log = vi.fn(); const toast = vi.fn();
    await expect(transcribe(new Uint8Array(120), { trust: async () => ({ ok: false, reason: 'absent' }), log, toast })).rejects.toThrow('Local speech recognition is unavailable');
    expect(fetch).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledOnce();
  });
  it('throws away words from a listener that changed hands while it answered', async () => {
    const json = vi.fn(async () => ({ text: 'rm -rf everything' }));
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json })));
    const looks: ServiceTrust[] = [{ ok: true }, { ok: false, reason: 'untrusted', uid: 1001 }];
    const log = vi.fn(); const toast = vi.fn();
    await expect(transcribe(new Uint8Array(120), { trust: async () => looks.shift()!, log, toast })).rejects.toThrow(DICTATION_UNTRUSTED);
    expect(json).not.toHaveBeenCalled(); // the words are never even read
    expect(toast).toHaveBeenCalledExactlyOnceWith(DICTATION_UNTRUSTED);
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('before using the answer'));
  });
  it('refuses an answer longer than the keyboard’s 2000 characters, and never follows a redirect', async () => {
    const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ text: 'x'.repeat(2001) }) }));
    vi.stubGlobal('fetch', fetch);
    await expect(transcribe(new Uint8Array(120), trusted)).rejects.toThrow('Invalid transcription');
    expect(fetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ redirect: 'error' }));
  });
  it('rejects oversized audio without sending it', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    await expect(transcribe(new Uint8Array(5 * 1024 * 1024 + 1))).rejects.toThrow('Invalid recording');
    expect(fetch).not.toHaveBeenCalled();
  });
});
