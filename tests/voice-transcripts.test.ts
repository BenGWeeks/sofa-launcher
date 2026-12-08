import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_TRANSCRIPT_TEXT, VoiceTranscripts, voiceTranscriptsPath, type VoiceTranscriptEntry } from '../src/main/voice-transcripts';

const HOUR = 60 * 60_000;
const HEARD = 'what time does the bakery on the corner open';
const REPLY = 'It opens at seven tomorrow morning.';
const entry = (over: Partial<VoiceTranscriptEntry> = {}): VoiceTranscriptEntry => ({
  source: 'push', heard: HEARD, reply: REPLY, flags: { spoken: true, quiet: false, resume: true, screenChanged: false }, ...over,
});

let state: string;
beforeEach(() => { state = mkdtempSync(join(tmpdir(), 'sofa-transcripts-')); });
afterEach(() => { rmSync(state, { recursive: true, force: true }); });

function fixture(hours: number | null = 24) {
  const clock = { now: Date.parse('2026-12-01T12:00:00.000Z') };
  const setting = { hours };
  const log: string[] = [];
  const intervals: { fn: () => void; ms: number }[] = [];
  const store = new VoiceTranscripts({
    hours: () => setting.hours,
    env: { XDG_STATE_HOME: state },
    now: () => clock.now,
    log: (line) => { log.push(line); },
    setInterval: (fn, ms) => { const t = { fn, ms }; intervals.push(t); return t; },
    clearInterval: (t) => { intervals.splice(intervals.indexOf(t as typeof intervals[number]), 1); },
  });
  const file = join(state, 'sofa-launcher', 'voice-transcripts.jsonl');
  const lines = () => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  return { store, clock, setting, log, intervals, file, lines };
}

describe('voiceTranscriptsPath', () => {
  it('is under $XDG_STATE_HOME/sofa-launcher, or ~/.local/state when that is unset or not absolute', () => {
    expect(voiceTranscriptsPath({ XDG_STATE_HOME: '/s' }, '/home/u')).toBe('/s/sofa-launcher/voice-transcripts.jsonl');
    expect(voiceTranscriptsPath({}, '/home/u')).toBe('/home/u/.local/state/sofa-launcher/voice-transcripts.jsonl');
    expect(voiceTranscriptsPath({ XDG_STATE_HOME: 'relative' }, '/home/u')).toBe('/home/u/.local/state/sofa-launcher/voice-transcripts.jsonl');
  });
});

describe('VoiceTranscripts', () => {
  it('appends one JSON line per answer, in a 0600 file in a 0700 directory', () => {
    const f = fixture(24);
    f.store.record(entry());
    f.clock.now += 1000;
    f.store.record(entry({ source: 'wake', flags: { spoken: false, quiet: true, resume: false, screenChanged: true, action: 'sofa media done' } }));
    expect(f.lines()).toEqual([
      { at: '2026-12-01T12:00:00.000Z', source: 'push', heard: HEARD, reply: REPLY, flags: { spoken: true, quiet: false, resume: true, screenChanged: false } },
      { at: '2026-12-01T12:00:01.000Z', source: 'wake', heard: HEARD, reply: REPLY, flags: { spoken: false, quiet: true, resume: false, screenChanged: true, action: 'sofa media done' } },
    ]);
    expect(statSync(f.file).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(f.file)).mode & 0o777).toBe(0o700);
  });
  it('keeps a follow-up (answering her question) as such, and anything unknown as push', () => {
    const f = fixture(24);
    f.store.record(entry({ source: 'follow-up' }));
    f.store.record(entry({ source: 'SECRET' as never }));
    expect(f.lines().map((line) => line.source)).toEqual(['follow-up', 'push']);
  });
  it('keeps why she was interrupted (barge-in), "stop" or "wake" only', () => {
    const f = fixture(24);
    for (const interrupted of ['stop', 'wake', 'SECRET', undefined]) f.store.record(entry({ flags: { spoken: true, quiet: false, resume: true, screenChanged: false, interrupted: interrupted as never } }));
    expect(f.lines().map((line) => (line.flags as Record<string, unknown>).interrupted)).toEqual(['stop', 'wake', undefined, undefined]);
    expect(f.lines().slice(2).some((line) => 'interrupted' in (line.flags as object))).toBe(false);
  });
  it('makes an existing file and directory private', () => {
    const f = fixture(24);
    mkdirSync(dirname(f.file), { mode: 0o755 });
    chmodSync(dirname(f.file), 0o755);
    writeFileSync(f.file, '', { mode: 0o644 });
    chmodSync(f.file, 0o644);
    f.store.record(entry());
    expect(statSync(f.file).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(f.file)).mode & 0o777).toBe(0o700);
  });
  it('keeps text on one line, without control characters, and cut to length', () => {
    const f = fixture(24);
    f.store.record(entry({ heard: 'two\nlines\u0000‮ here', reply: 'x'.repeat(MAX_TRANSCRIPT_TEXT + 50) }));
    const [line] = f.lines();
    expect(line!.heard).toBe('two lines here');
    expect([...(line!.reply as string)].length).toBe(MAX_TRANSCRIPT_TEXT);
    expect(readFileSync(f.file, 'utf8').split('\n')).toHaveLength(2);
  });
  it('drops answers older than the retention on each write, replacing the file in one step', () => {
    const f = fixture(24);
    f.store.record(entry({ heard: 'first' }));
    f.clock.now += 23 * HOUR;
    f.store.record(entry({ heard: 'second' }));
    expect(f.lines().map((l) => l.heard)).toEqual(['first', 'second']);
    f.clock.now += 2 * HOUR; // first is now 25 hours old
    f.store.record(entry({ heard: 'third' }));
    expect(f.lines().map((l) => l.heard)).toEqual(['second', 'third']);
    expect(statSync(f.file).mode & 0o777).toBe(0o600);
    expect(readdirSync(dirname(f.file))).toEqual(['voice-transcripts.jsonl']); // no temp file left
  });
  it('prunes on startup and every hour, and drops lines that are not its own', () => {
    const f = fixture(1);
    mkdirSync(dirname(f.file), { recursive: true, mode: 0o700 });
    const at = (ms: number) => JSON.stringify({ ...entry(), at: new Date(ms).toISOString() });
    writeFileSync(f.file, `${at(f.clock.now - 2 * HOUR)}\nnot json\n{"at":"never"}\n${at(f.clock.now - 10 * 60_000)}\n`, { mode: 0o600 });
    f.store.start();
    expect(f.lines()).toHaveLength(1);
    expect(f.intervals).toHaveLength(1);
    expect(f.intervals[0]!.ms).toBe(HOUR);
    f.clock.now += HOUR;
    f.intervals[0]!.fn();
    expect(readFileSync(f.file, 'utf8')).toBe('');
    expect(statSync(f.file).mode & 0o777).toBe(0o600);
    f.store.dispose();
    expect(f.intervals).toHaveLength(0);
  });
  it('a shorter retention takes effect at the next prune', () => {
    const f = fixture(168);
    f.store.record(entry({ heard: 'old' }));
    f.clock.now += 48 * HOUR;
    f.store.record(entry({ heard: 'new' }));
    expect(f.lines()).toHaveLength(2);
    f.setting.hours = 24;
    f.store.apply();
    expect(f.lines().map((l) => l.heard)).toEqual(['new']);
  });
  it('off: nothing is written, and switching off deletes the file', () => {
    const off = fixture(null);
    off.store.record(entry());
    expect(existsSync(off.file)).toBe(false);
    const f = fixture(24);
    f.store.record(entry());
    expect(existsSync(f.file)).toBe(true);
    f.setting.hours = null;
    f.store.apply();
    expect(existsSync(f.file)).toBe(false);
    f.setting.hours = 24;
    f.store.record(entry());
    f.setting.hours = null;
    f.store.start(); // startup with it off deletes a file left from before
    expect(existsSync(f.file)).toBe(false);
  });
  it('demo runs never touch the file', () => {
    const f = fixture(24);
    const demo = new VoiceTranscripts({ demo: true, hours: () => 24, env: { XDG_STATE_HOME: state } });
    demo.record(entry());
    demo.start();
    expect(demo.path).toBeNull();
    expect(existsSync(f.file)).toBe(false);
  });
  it('never logs what was heard or replied, not even when writing fails', () => {
    const f = fixture(24);
    f.store.record(entry());
    f.store.apply();
    // A directory where the file should be: every write fails.
    rmSync(f.file);
    mkdirSync(f.file);
    f.store.record(entry());
    f.store.record(entry());
    expect(f.log.length).toBeGreaterThan(0);
    expect(f.log.filter((l) => l.includes('could not be written'))).toHaveLength(1); // once, not every time
    const logged = f.log.join('\n');
    for (const word of ['bakery', 'corner', 'seven', 'morning']) expect(logged).not.toContain(word);
  });
});
