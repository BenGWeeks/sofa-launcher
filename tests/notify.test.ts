import { mkdtempSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createControlDispatcher, type ControlActions } from '../src/main/control-dispatch';
import { ControlServer, handleLine, parseRequest, RateLimiter, type ControlDispatch } from '../src/main/control-server';
import { MAX_NOTIFY_CHARS, NotifyLimiter, NotifyQueue, sanitizeNotifyText, type Banner } from '../src/main/notify';

const line = (body: unknown) => JSON.stringify(body);
const notify = (over: Record<string, unknown> = {}) => line({ v: 1, cmd: 'notify', text: 'Dinner is ready', source: 'nodie', ...over });

describe('sanitizeNotifyText', () => {
  it('keeps plain text, trimmed, with white space collapsed', () => {
    expect(sanitizeNotifyText('  Dinner is ready  ')).toBe('Dinner is ready');
    expect(sanitizeNotifyText('one\n\ntwo\t three\r\nfour five six')).toBe('one two three four five six');
    expect(sanitizeNotifyText('Café ☕ at 7 — “now” 🎬')).toBe('Café ☕ at 7 — “now” 🎬');
  });
  it('strips control characters, direction overrides and zero-width characters', () => {
    expect(sanitizeNotifyText('a\u0000b\u0007c\u001bd\u007fe\u009bf')).toBe('abcdef');
    expect(sanitizeNotifyText('safe‮gnp.exe‬ ⁦x⁩ ‏y‎ ؜z')).toBe('safegnp.exe x y z');
    expect(sanitizeNotifyText('ze​ro‌ wi‍dth⁠ ﻿bom so­ft')).toBe('zero width bom soft');
  });
  it('refuses text that is empty once cleaned, too long, or not text', () => {
    for (const bad of ['', '   ', '\n\t', '​‮\u0000', 7, null, undefined, ['hi'], { text: 'hi' }, 'half \uD83D', '\uDE00 half']) {
      expect(sanitizeNotifyText(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(sanitizeNotifyText('x'.repeat(MAX_NOTIFY_CHARS))).toHaveLength(MAX_NOTIFY_CHARS);
    expect(sanitizeNotifyText('x'.repeat(MAX_NOTIFY_CHARS + 1))).toBeNull();
    // Counted after cleaning, and by character: 140 emoji are 280 UTF-16 units.
    expect(sanitizeNotifyText(` ${'x'.repeat(MAX_NOTIFY_CHARS)}​ `)).toHaveLength(MAX_NOTIFY_CHARS);
    expect(sanitizeNotifyText('🎬'.repeat(MAX_NOTIFY_CHARS))).not.toBeNull();
    expect(sanitizeNotifyText('🎬'.repeat(MAX_NOTIFY_CHARS + 1))).toBeNull();
  });
});

describe('notify: the request', () => {
  it('accepts text and source, with or without the icon', () => {
    expect(parseRequest(notify())).toEqual({ cmd: 'notify', text: 'Dinner is ready', source: 'nodie' });
    expect(parseRequest(notify({ icon: 'nodie' }))).toEqual({ cmd: 'notify', text: 'Dinner is ready', source: 'nodie', icon: 'nodie' });
    expect(parseRequest(notify({ text: ' two\nlines‮ ' }))).toEqual({ cmd: 'notify', text: 'two lines', source: 'nodie' });
  });
  it('refuses anything else as "invalid"', () => {
    const bad = [
      { text: '' }, { text: '  \n ' }, { text: 'x'.repeat(141) }, { text: 7 }, { text: ['a'] }, { text: undefined },
      { source: 'someone' }, { source: undefined }, { source: 7 }, { source: 'Nodie' },
      { icon: 'sofa' }, { icon: '/usr/share/icons/x.png' }, { icon: 'https://example.com/x.png' }, { icon: null }, { icon: 7 },
      { title: 'Hello' }, { ms: 60000 }, { sound: true }, { html: '<b>x</b>' }, { appId: 'netflix' },
    ];
    for (const over of bad) expect(parseRequest(notify(over)), line(over)).toMatchObject({ ok: false, error: 'invalid' });
    expect(parseRequest(line({ v: 2, cmd: 'notify', text: 'hi', source: 'nodie' }))).toMatchObject({ ok: false, error: 'invalid' });
  });
});

describe('NotifyLimiter', () => {
  it('allows 2 in any 10 seconds and 4 in any minute', () => {
    let now = 0;
    const limiter = new NotifyLimiter(4, 2, 10_000, () => now);
    expect([limiter.take(), limiter.take(), limiter.take()]).toEqual([true, true, false]); // the burst
    now = 9_999; expect(limiter.take()).toBe(false);
    now = 10_000; expect([limiter.take(), limiter.take(), limiter.take()]).toEqual([true, true, false]);
    now = 30_000; expect(limiter.take()).toBe(false); // four this minute
    now = 59_999; expect(limiter.take()).toBe(false);
    now = 60_000; expect([limiter.take(), limiter.take(), limiter.take()]).toEqual([true, true, false]); // the first two have aged out
    // A refusal is not counted: it never pushes the next allowed banner further away.
    now = 70_000; expect(limiter.take()).toBe(true);
  });
});

describe('notify: handleLine', () => {
  it('logs who sent it and how long it was, never the words', async () => {
    const logs: string[] = [];
    const dispatch = vi.fn<ControlDispatch>(async () => ({ ok: true }));
    expect(await handleLine(notify({ text: 'The secret plan 🎬', icon: 'nodie' }), dispatch, new RateLimiter(), (l) => logs.push(l), 30_000, new NotifyLimiter())).toEqual({ ok: true });
    expect(dispatch).toHaveBeenCalledWith({ cmd: 'notify', text: 'The secret plan 🎬', source: 'nodie', icon: 'nodie' });
    expect(logs).toEqual(['Control: notify from nodie (17 chars) ok']);
    await handleLine(notify({ text: `The secret plan ${'x'.repeat(200)}` }), dispatch, new RateLimiter(), (l) => logs.push(l));
    expect(logs.join('\n')).not.toContain('secret');
  });
  it('has its own budget on top of the global one', async () => {
    let now = 0;
    const dispatch = vi.fn<ControlDispatch>(async () => ({ ok: true }));
    const all = new RateLimiter(10, 60_000, () => now);
    const banners = new NotifyLimiter(4, 2, 10_000, () => now);
    const send = (body = notify()) => handleLine(body, dispatch, all, undefined, 30_000, banners);
    const home = line({ v: 1, cmd: 'home' });
    expect(await send()).toEqual({ ok: true });
    expect(await send()).toEqual({ ok: true });
    expect(await send()).toMatchObject({ ok: false, error: 'rate_limited' }); // the burst
    expect(dispatch).toHaveBeenCalledTimes(2);
    // Other commands are not held back by the banners' budget.
    expect(await send(home)).toEqual({ ok: true });
    now = 20_000;
    expect(await send()).toEqual({ ok: true });
    expect(await send()).toEqual({ ok: true });
    now = 40_000;
    expect(await send()).toMatchObject({ ok: false, error: 'rate_limited' }); // four this minute
    // A banner, allowed or not, counts against the global limit too: that was 7 of 10.
    for (let i = 0; i < 3; i++) expect(await send(home)).toEqual({ ok: true });
    expect(await send(home)).toMatchObject({ ok: false, error: 'rate_limited' });
    now = 100_001; // both minutes have passed
    expect(await send()).toEqual({ ok: true });
  });
});

describe('notify: the dispatcher', () => {
  function dispatcher(over: Partial<ControlActions> = {}) {
    const notes: Banner[] = [];
    const never = () => { throw new Error('not for a banner'); };
    const actions = {
      visible: never, app: never, tiles: never, screen: never, current: never, open: never, startPip: never, pair: never,
      placeInset: never, insetShown: never, closePip: never, search: never, canSearch: never, canWatch: never, watch: never, home: never,
      history: { enabled: never, recent: never, get: never },
      locked: async () => false,
      busy: () => false,
      dictation: { giveWay: <T>(_cmd: string, go: () => Promise<T>) => go(), listen: never },
      toast: vi.fn(),
      notify: (banner: Banner) => { notes.push(banner); },
      ...over,
    } as ControlActions;
    return { notes, actions, dispatch: createControlDispatcher(actions) };
  }
  it('hands the banner over and says nothing itself', async () => {
    const { dispatch, notes, actions } = dispatcher();
    expect(await dispatch({ cmd: 'notify', text: 'Dinner is ready', source: 'nodie', icon: 'nodie' })).toEqual({ ok: true });
    expect(await dispatch({ cmd: 'notify', text: 'Plain', source: 'nodie' })).toEqual({ ok: true });
    expect(notes).toEqual([{ text: 'Dinner is ready', icon: 'nodie' }, { text: 'Plain' }]);
    expect(actions.toast).not.toHaveBeenCalled();
  });
  it('shows nothing while locked, or when the lock cannot be read', async () => {
    for (const locked of [async () => true, async () => { throw new Error('no session'); }]) {
      const { dispatch, notes } = dispatcher({ locked });
      expect(await dispatch({ cmd: 'notify', text: 'Dinner is ready', source: 'nodie' })).toMatchObject({ ok: false, error: 'locked' });
      expect(notes).toEqual([]);
    }
  });
  it('is not held up by a menu on screen or by another request', async () => {
    const { dispatch, notes } = dispatcher({ busy: () => true });
    expect(await dispatch({ cmd: 'notify', text: 'one', source: 'nodie' })).toEqual({ ok: true });
    let finish: () => void = () => undefined;
    const slow = dispatcher({ home: () => new Promise<void>((resolve) => { finish = resolve; }) });
    const going = slow.dispatch({ cmd: 'home' });
    await new Promise((resolve) => setTimeout(resolve, 0)); // let it take the "one at a time" lock
    expect(await slow.dispatch({ cmd: 'home' })).toMatchObject({ ok: false, error: 'busy' });
    expect(await slow.dispatch({ cmd: 'notify', text: 'two', source: 'nodie' })).toEqual({ ok: true });
    finish();
    expect(await going).toEqual({ ok: true });
    expect([...notes, ...slow.notes]).toEqual([{ text: 'one' }, { text: 'two' }]);
  });
});

describe('NotifyQueue', () => {
  function queue() {
    const shown: string[] = [];
    let cleared = 0;
    const timers: { fn: () => void; ms: number }[] = [];
    const q = new NotifyQueue({
      show: (banner, ms) => { shown.push(`${banner.text}:${banner.icon ?? 'sofa'}:${ms}`); },
      clear: () => { cleared++; },
      setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
      clearTimer: (t) => { const at = timers.indexOf(t as typeof timers[number]); if (at >= 0) timers.splice(at, 1); },
    });
    /** The banner's time is up. */
    const elapse = () => timers.shift()!.fn();
    return { q, shown, timers, elapse, cleared: () => cleared };
  }
  it('shows one at a time for 8 seconds each, in order, then clears', () => {
    const { q, shown, timers, elapse, cleared } = queue();
    q.push({ text: 'a', icon: 'nodie' });
    q.push({ text: 'b' });
    expect(shown).toEqual(['a:nodie:8000']);
    expect(timers.map((t) => t.ms)).toEqual([8000]);
    expect(q.pending).toBe(1);
    elapse();
    expect(shown).toEqual(['a:nodie:8000', 'b:sofa:8000']);
    expect(cleared()).toBe(0);
    elapse();
    expect(cleared()).toBe(1);
    expect(q.active).toBe(false);
    expect(timers).toEqual([]);
    q.push({ text: 'c' });
    expect(shown.at(-1)).toBe('c:sofa:8000');
  });
  it('keeps three waiting and drops the oldest of them', () => {
    const { q, shown, elapse } = queue();
    for (const text of ['a', 'b', 'c', 'd', 'e', 'f']) q.push({ text });
    expect(q.pending).toBe(3);
    for (let i = 0; i < 4; i++) elapse();
    expect(shown.map((s) => s[0])).toEqual(['a', 'd', 'e', 'f']); // b and c were pushed out
    expect(q.active).toBe(false);
  });
  it('cancel takes the banner down and forgets the rest', () => {
    const { q, shown, timers, cleared } = queue();
    q.cancel();
    expect(cleared()).toBe(0); // nothing was up
    q.push({ text: 'a' });
    q.push({ text: 'b' });
    q.cancel();
    expect(cleared()).toBe(1);
    expect(timers).toEqual([]);
    expect([q.active, q.pending]).toEqual([false, 0]);
    expect(shown).toEqual(['a:sofa:8000']);
  });
});

describe('NotifyQueue: waiting behind the voice bar', () => {
  function queue() {
    const events: string[] = [];
    const timers: { fn: () => void; ms: number }[] = [];
    const q = new NotifyQueue({
      show: (banner) => { events.push(banner.text); },
      clear: () => { events.push('clear'); },
      setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
      clearTimer: (t) => { const at = timers.indexOf(t as typeof timers[number]); if (at >= 0) timers.splice(at, 1); },
    });
    return { q, events, timers };
  }
  it('takes the banner down, shows nothing while paused, and shows it again in full afterwards', () => {
    const { q, events, timers } = queue();
    q.push({ text: 'a' });
    q.push({ text: 'b' });
    q.pause();
    expect(events).toEqual(['a', 'clear']);
    expect(timers).toEqual([]);
    q.push({ text: 'c' });
    expect(events).toEqual(['a', 'clear']); // nothing new while the bar is up
    expect(q.active).toBe(true); // still something to drop if the screen locks
    q.resume();
    expect(events).toEqual(['a', 'clear', 'a']);
    expect(timers.map((t) => t.ms)).toEqual([8000]);
    timers.shift()!.fn();
    timers.shift()!.fn();
    expect(events).toEqual(['a', 'clear', 'a', 'b', 'c']);
  });
  it('a banner asked for while paused waits; pausing or resuming twice changes nothing', () => {
    const { q, events } = queue();
    q.pause();
    q.pause();
    q.push({ text: 'a' });
    expect(events).toEqual([]);
    q.resume();
    q.resume();
    expect(events).toEqual(['a']);
  });
  it('cancel while paused forgets what was waiting', () => {
    const { q, events } = queue();
    q.push({ text: 'a' });
    q.pause();
    q.cancel();
    q.resume();
    expect(events).toEqual(['a', 'clear']);
    expect(q.active).toBe(false);
  });
});

describe('notify: over the socket', () => {
  let runtime: string | undefined;
  let server: ControlServer | undefined;
  afterEach(() => { server?.dispose(); if (runtime) rmSync(runtime, { recursive: true, force: true }); });
  const ask = (path: string, body: string) => new Promise<unknown>((resolve, reject) => {
    const socket = connect(path);
    let text = '';
    socket.on('data', (chunk) => { text += chunk; });
    socket.on('end', () => resolve(JSON.parse(text)));
    socket.on('error', reject);
    socket.write(`${body}\n`);
  });
  it('answers ok twice, then rate_limited, and logs no words', async () => {
    runtime = mkdtempSync(join(tmpdir(), 'sofa-notify-'));
    const logs: string[] = [];
    const dispatch = vi.fn<ControlDispatch>(async () => ({ ok: true }));
    server = new ControlServer({ demo: false, env: { XDG_RUNTIME_DIR: runtime }, dispatch, log: (l) => logs.push(l) });
    const path = (await server.start())!;
    expect(await ask(path, notify({ text: 'Secret words' }))).toEqual({ ok: true });
    expect(await ask(path, notify({ icon: 'nodie' }))).toEqual({ ok: true });
    expect(await ask(path, notify())).toMatchObject({ ok: false, error: 'rate_limited' });
    expect(await ask(path, notify({ text: '' }))).toMatchObject({ ok: false, error: 'invalid' });
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(logs.slice(1, 3)).toEqual(['Control: notify from nodie (12 chars) ok', 'Control: notify from nodie (15 chars) ok']);
    expect(logs.join('\n')).not.toMatch(/Secret|Dinner/);
  });
});
