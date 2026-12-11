import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VoiceBarView } from '../src/shared/types';
import { AppDictation, NO_BAR, type DictationResult } from '../src/main/app-dictation';
import { ASK_AGAIN_MS, BarWindow, type BarHost } from '../src/main/bar-window';
import { coverToastGate, launchCover } from '../src/main/launch-cover';
import { VOICE_ERROR_MS, VoiceAsk, type VoiceLinkHandlers, type VoicePong } from '../src/main/voice-ask';
import { VoiceWake } from '../src/main/voice-wake';

const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
const VIEW: VoiceBarView = { phase: 'listening', caption: '', app: 'Sofa Market' };

/** The toast window, as index.ts drives it: showing a bar shows the window, taking it down hides it. */
function host() {
  const state = { destroyed: false, visible: false };
  const page = new EventEmitter();
  const window = Object.assign(new EventEmitter(), {
    webContents: page, isDestroyed: () => state.destroyed,
    isVisible: () => { if (state.destroyed) throw new Error('Object has been destroyed'); return state.visible; },
  });
  const shown: (VoiceBarView | null)[] = [];
  const lost = vi.fn<(why: string) => void>();
  const ready = vi.fn();
  const show = (view: VoiceBarView | null) => {
    if (state.destroyed) return;
    bar.put(view);
    shown.push(view);
    if (view) state.visible = true;
    else if (state.visible) { state.visible = false; window.emit('hide'); }
  };
  /** The numbers the page was asked with, and the timer to ask again. */
  const asked: number[] = [];
  const timers: (() => void)[] = [];
  const bar: BarWindow = new BarWindow({
    show, ready, lost, ask: (id) => { asked.push(id); },
    setTimer: (fn, ms) => { expect(ms).toBe(ASK_AGAIN_MS); timers.push(fn); return fn; }, clearTimer: (fn) => { const at = timers.indexOf(fn as () => void); if (at >= 0) timers.splice(at, 1); },
  });
  const loaded = () => { page.emit('did-finish-load'); };
  const answers = () => bar.answered(asked.at(-1));
  bar.watch(window as unknown as BarHost);
  return {
    state, page, window, shown, lost, ready, show, bar, asked, timers, loaded, answers,
    /** Its page has loaded, and answers. */
    up: () => { loaded(); answers(); },
    /** Time to ask again. */
    again: () => { const [fn] = timers.splice(0); fn?.(); },
    loads: (sameDocument = false) => { page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: sameDocument }); },
    hide: () => { state.visible = false; window.emit('hide'); },
    close: () => { state.destroyed = true; window.emit('closed'); },
  };
}
type Host = ReturnType<typeof host>;
/** Everything that takes the bar off the screen. */
const LOSSES: [string, (h: Host) => void][] = [
  ['the window is hidden', (h) => h.hide()],
  ['the window is closed', (h) => h.close()],
  ['its page loads again', (h) => h.loads()],
  ['its page dies', (h) => { h.page.emit('render-process-gone'); }],
  ['its page hangs', (h) => { h.window.emit('unresponsive'); }],
  ['the launch cover goes over it', (h) => h.bar.cover(true)],
];

describe('whether the page is there', () => {
  it('only once the page itself answers, and again after each load', () => {
    const h = host();
    h.loads();
    expect(h.bar.ready).toBe(false);
    expect(h.asked).toEqual([]); // nobody there yet to ask
    h.loaded(); // loaded is not answered
    expect(h.bar.ready).toBe(false);
    h.answers();
    expect(h.bar.ready).toBe(true);
    expect(h.ready).toHaveBeenCalledOnce();
    h.answers();
    expect(h.ready).toHaveBeenCalledOnce();
    expect(h.timers).toEqual([]); // and it is left alone
    h.loads(true); // within the page
    h.page.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    expect(h.bar.ready).toBe(true);
    h.loads();
    expect(h.bar.ready).toBe(false);
    h.up();
    expect(h.bar.ready).toBe(true);
  });
  it('is asked again until it answers, however many messages are lost', () => {
    const h = host();
    h.loads();
    h.loaded();
    for (let i = 0; i < 5; i++) h.again();
    expect(h.asked).toHaveLength(6);
    expect(h.bar.ready).toBe(false);
    h.answers();
    expect(h.bar.ready).toBe(true);
    h.again();
    expect(h.asked).toHaveLength(6);
  });
  it('an answer from before it loaded again, hung or died counts for nothing, and the next one does', () => {
    for (const doubt of [(h: Host) => h.loads(), (h: Host) => { h.window.emit('unresponsive'); }, (h: Host) => { h.page.emit('render-process-gone'); h.loads(); }]) {
      const h = host();
      h.loaded();
      const [old] = h.asked;
      doubt(h);
      h.bar.answered(old);
      expect(h.bar.ready).toBe(false);
      h.loaded();
      h.bar.answered(old);
      for (const other of [undefined, '1', 99]) h.bar.answered(other);
      expect(h.bar.ready).toBe(false);
      h.answers();
      expect(h.bar.ready).toBe(true);
    }
  });
  it('a page that hung is there again when it answers, without loading; one that died is not asked', () => {
    const h = host();
    h.up();
    h.ready.mockClear();
    h.window.emit('unresponsive');
    expect(h.bar.ready).toBe(false);
    h.window.emit('responsive');
    h.answers();
    expect(h.bar.ready).toBe(true);
    expect(h.ready).toHaveBeenCalledOnce(); // what was waiting to be shown is
    h.window.emit('unresponsive'); // and if nobody says that it answers again, its own answer does
    h.again();
    h.answers();
    expect(h.bar.ready).toBe(true);
    h.window.emit('unresponsive');
    h.page.emit('render-process-gone');
    const before = h.asked.length;
    h.window.emit('responsive');
    h.again();
    expect(h.asked).toHaveLength(before);
    h.close();
    h.loaded();
    expect(h.asked).toHaveLength(before);
  });
  it('a message that cannot be sent is sent again', () => {
    const bar: { timer?: () => void } = {};
    const page = new EventEmitter();
    const window = Object.assign(new EventEmitter(), { webContents: page, isDestroyed: () => false, isVisible: () => true });
    const ask = vi.fn<(id: number) => void>(() => { throw new Error('Render frame was disposed'); });
    const made = new BarWindow({ ask, show: () => undefined, ready: () => undefined, lost: () => undefined, setTimer: (fn) => { bar.timer = fn; return fn; }, clearTimer: () => undefined });
    made.watch(window as unknown as BarHost);
    page.emit('did-finish-load');
    ask.mockImplementation((id) => made.answered(id));
    bar.timer!();
    expect(made.ready).toBe(true);
  });
  it('the launch cover takes the bar out of sight, not the page away: Record and toasts are as before', () => {
    const h = host();
    h.up();
    h.bar.cover(true);
    expect([h.bar.ready, h.bar.clear]).toEqual([true, false]);
    h.bar.cover(false);
    expect(h.bar.clear).toBe(true);
  });
});

describe('a bar that must be seen', () => {
  const draw = async (h: Host) => {
    const seen: (() => boolean)[] = [];
    void h.bar.draw(VIEW).then((showing) => seen.push(showing));
    await settle();
    return seen;
  };
  it('takes the page’s word only for the latest bar', async () => {
    const h = host();
    h.up();
    const first = await draw(h);
    const second = await draw(h);
    expect(h.shown.map((v) => v?.confirm)).toEqual([1, 2]);
    for (const id of [1, '2', undefined, 3]) h.bar.drawn(id);
    await settle();
    expect([...first, ...second]).toEqual([]);
    h.bar.drawn(2);
    h.bar.drawn(2);
    await settle();
    expect(first).toEqual([]);
    expect(second).toHaveLength(1);
    expect(second[0]!()).toBe(true);
    h.show({ phase: 'listening', caption: '' }); // another bar (Record's) in its place
    expect(second[0]!()).toBe(false);
  });
  it.each(LOSSES)('%s: not confirmed any more, no longer seen, and whoever relies on it is told', async (_what, lose) => {
    const waiting = host();
    waiting.up();
    const none = await draw(waiting);
    lose(waiting);
    waiting.bar.drawn(1);
    await settle();
    expect(none).toEqual([]);
    const h = host();
    h.up();
    const seen = await draw(h);
    h.bar.drawn(1);
    await settle();
    const showing = seen[0]!;
    expect(showing()).toBe(true);
    expect(h.lost).not.toHaveBeenCalled();
    lose(h);
    expect(showing()).toBe(false);
    expect(h.lost).toHaveBeenCalledOnce();
    h.bar.cover(false);
    h.window.emit('responsive');
    if (!h.state.destroyed) h.state.visible = true;
    expect(showing()).toBe(false); // back on screen is not the same bar
  });
  it('is not believed for a window that never came up', async () => {
    const h = host();
    h.up();
    const seen = await draw(h);
    h.state.visible = false; // and no event says so: it never was
    h.bar.drawn(1);
    await settle();
    expect(seen).toEqual([]);
  });
  it('a hide followed at once by a show, and taking the bar down, lose nothing', async () => {
    const h = host();
    h.up();
    await draw(h);
    h.window.emit('hide'); // told late: it is up again
    h.show(null);
    h.show({ phase: 'thinking', caption: '' });
    h.show(null);
    expect(h.lost).not.toHaveBeenCalled();
  });
});

describe('an app’s dictation behind that bar', () => {
  async function listening(confirm = true) {
    const h = host();
    h.up();
    const mic = { opened: 0, stops: 0 };
    h.lost.mockImplementation((why) => { dictation.cancel(why, { message: NO_BAR }); });
    const dictation = new AppDictation({
      barReady: () => h.bar.clear, busy: () => false, locked: async () => false, activeWindow: async () => '7', owner: async () => 'sofa-market', offered: () => true, watch: (tell) => { queueMicrotask(() => tell('7')); return () => undefined; },
      clear: async () => undefined, idle: () => undefined, hold: async () => undefined, release: async () => undefined,
      prepareMic: async () => () => { mic.opened++; return { stop: () => { mic.stops++; }, closed: Promise.resolve() }; },
      draw: (view) => h.bar.draw(view), show: h.show, level: () => undefined, ok: { take: () => undefined, letGo: () => undefined }, transcribe: () => new Promise(() => undefined), log: () => undefined,
    });
    const answer: { result?: DictationResult } = {};
    const listen = async () => {
      void dictation.listen({ id: 'sofa-market', name: 'Sofa Market' }).then((r) => { answer.result = r; });
      await settle();
      if (confirm) h.bar.drawn(1);
      await settle();
    };
    return { h, mic, dictation, answer, listen };
  }
  it.each(LOSSES)('%s: ends it while it listens, and the microphone never opens when that is before', async (_what, lose) => {
    const f = await listening();
    await f.listen();
    expect(f.mic.opened).toBe(1);
    lose(f.h);
    await settle();
    expect(f.mic.stops).toBe(1);
    expect(f.answer.result).toEqual({ ok: false, error: 'failed', message: NO_BAR });
    expect(f.dictation.active).toBe(false);
    const before = await listening(false);
    await before.listen();
    lose(before.h);
    before.h.bar.drawn(1);
    await settle();
    expect(before.answer.result).toMatchObject({ message: NO_BAR });
    expect(before.mic.opened).toBe(0);
  });
  it('does not start under the launch cover, and does once it is gone', async () => {
    const f = await listening();
    const cover = coverToastGate((above) => f.h.bar.cover(above), () => undefined);
    cover.setAbove(true);
    await f.listen();
    expect(f.answer.result).toMatchObject({ ok: false, message: NO_BAR });
    expect(f.h.shown).toEqual([]);
    cover.setAbove(false);
    await f.listen();
    expect(f.mic.opened).toBe(1);
    f.dictation.cancel('done');
  });
});

// ---- index.ts: the same answer is what Record and "Hey Nodie" go by ---------------

const source = ts.createSourceFile('index.ts', readFileSync(join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8'), ts.ScriptTarget.Latest, true);
const compiled = (code: string) => ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
/** `const name = …`, anywhere in index.ts. */
function declared(name: string): string {
  let text = '';
  const look = (node: ts.Node): void => { if (ts.isVariableDeclaration(node) && node.name.getText(source) === name) text = `const ${node.getText(source)};`; else ts.forEachChild(node, look); };
  look(source);
  if (!text) throw new Error(`${name} is not in index.ts`);
  return text;
}
const functionText = (name: string): string => source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name)!.getText(source);

describe('the real gates of Record and "Hey Nodie"', () => {
  const PONG: VoicePong = { busy: false, caps: ['ask', 'wake'] };
  function launcher() {
    const h = host();
    const ports = { DEMO: false, SELF_CHECK: false, quitting: false, barWindow: h.bar, config: { voiceBar: true, wakeWord: 'always' }, leavingSession: false, micWin: { isDestroyed: () => false } };
    const gates = new Function(...Object.keys(ports), `${compiled(['barReady', 'voiceBarUsable', 'wakeOn'].map(declared).join('\n'))}; return { voiceBarUsable, wakeOn };`)(...Object.values(ports)) as { voiceBarUsable(): boolean; wakeOn(): boolean };
    const common = { locked: async () => false, ping: async () => PONG, connect: async () => ({ send: () => undefined, close: () => undefined }), mic: () => ({ stop: () => undefined }), log: () => undefined };
    const fallback = vi.fn();
    const voice = new VoiceAsk({ ...common, enabled: gates.voiceBarUsable, hold: async () => undefined, release: async () => undefined, fallback, show: h.show, level: () => undefined });
    const wake = new VoiceWake({ ...common, mode: () => 'always', screen: () => 'app', enabled: gates.wakeOn, busy: () => voice.active, adopt: () => null, indicator: () => undefined });
    /** What Record does now, and whether the wake word asks to listen for her name. */
    const now = async () => {
      fallback.mockClear();
      await wake.tick();
      await settle();
      const listens = wake.phase !== 'idle';
      wake.dispose();
      void voice.record();
      await settle();
      const record = fallback.mock.calls.length ? 'her talk key' : 'the bar';
      voice.cancel('test');
      await settle();
      return { record, listens };
    };
    return { h, now };
  }
  const ON = { record: 'the bar', listens: true };
  const OFF = { record: 'her talk key', listens: false };

  it.each<[string, (h: Host) => void, object]>([
    ['cold start: the window is there, its page is not', () => undefined, OFF],
    ['its page is loading', (h) => h.loads(), OFF],
    ['its page is up', (h) => { h.loads(); h.up(); }, ON],
    ['loading again', (h) => { h.up(); h.loads(); }, OFF],
    ['loaded again', (h) => { h.up(); h.loads(); h.up(); }, ON],
    ['hung', (h) => { h.up(); h.window.emit('unresponsive'); }, OFF],
    ['answering again, without a reload', (h) => { h.up(); h.window.emit('unresponsive'); h.window.emit('responsive'); h.answers(); }, ON],
    ['up, but the first message was lost', (h) => { h.loads(); h.loaded(); }, OFF],
    ['up, asked again after the first message was lost', (h) => { h.loads(); h.loaded(); h.again(); h.answers(); }, ON],
    ['loading again, with an old answer arriving late', (h) => { h.loaded(); const [old] = h.asked; h.loads(); h.loaded(); h.bar.answered(old); }, OFF],
    ['dead', (h) => { h.up(); h.page.emit('render-process-gone'); }, OFF],
    ['recovered from dead', (h) => { h.up(); h.page.emit('render-process-gone'); h.loads(); h.up(); }, ON],
    ['under the launch cover: not refused, and the cover makes way (below)', (h) => { h.up(); h.bar.cover(true); }, ON],
  ])('%s', async (_what, world, expected) => {
    const { h, now } = launcher();
    world(h);
    expect(await now()).toEqual(expected);
  });
});

describe('an ask and the launch cover', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  /** Home opening a slow app, Record and "Hey Nodie", with index.ts's own cover, bar and opening. */
  async function launcher() {
    const h = host();
    const events: string[] = [];
    const cover = { visible: false, isDestroyed: () => false, isVisible: () => cover.visible, setMinimumSize: () => undefined, setBounds: () => undefined,
      showInactive: () => { cover.visible = true; events.push('cover up'); }, hide: () => { if (cover.visible) events.push('cover down'); cover.visible = false; } };
    const toastWin = { isDestroyed: () => false, showInactive: () => { h.state.visible = true; }, webContents: { send: (channel: string, view: VoiceBarView | null) => { if (channel === 'voice' && view) events.push(`bar ${view.phase}`); } } };
    let opened: (result: { ok: boolean }) => void = () => undefined;
    const apps = { get: () => ({ id: 'netflix', name: 'Netflix', type: 'web', wmClass: 'sofa-netflix' }), open: vi.fn(() => new Promise<{ ok: boolean }>((resolve) => { opened = resolve; })), foreground: null };
    const home: boolean[] = [];
    const ports = {
      DEMO: false, SELF_CHECK: false, quitting: false, leavingSession: false, config: { voiceBar: true, wakeWord: 'always' },
      barWindow: h.bar, toastWin, launchCoverWin: cover, micWin: { isDestroyed: () => false }, win: null, panelWin: null, badgeWin: null,
      banners: { pause: () => undefined, resume: () => undefined }, holdToastWindow: () => undefined, showToast: () => undefined, homeScreen: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
      send: (channel: string, above: boolean) => { if (channel === 'launch-cover') home.push(above); }, coverToastGate, launchCover, launchCoverTimeout: () => 8000, requiresFullscreen: () => true,
      wm: { activeWindow: async () => null, isFullscreen: async () => false, findByClass: async () => [] }, pip: { pinned: false, state: { active: false, pinned: false }, opening: async () => undefined }, apps,
      launcherInFront: () => true, userActed: () => 0, latestOpenId: null, openRequestedAt: new Map(), panelQueue: { settle: () => undefined }, panelOpen: () => false, refocusApp: async () => undefined, fullscreenHolds: new Set(), bringToHomeScreen: async () => undefined, restoreFullscreen: async () => undefined, holdFullscreen: async () => undefined, console: { log: () => undefined },
    };
    const code = compiled(`let voiceBarUp = false; let voiceBarOf = null; let voice;
      ${['setLaunchCover', 'showVoiceBar', 'openAppNow'].map(functionText).join('\n')}
      ${['coverToasts', 'coverLaunch', 'barReady', 'voiceBarUsable', 'wakeOn'].map(declared).join('\n')}`);
    const main = new Function(...Object.keys(ports), `${code}; return { showVoiceBar, openAppNow, voiceBarUsable, wakeOn, wire: (ask) => { voice = ask; } };`)(...Object.values(ports)) as {
      showVoiceBar(view: VoiceBarView | null, by: 'voice'): void; openAppNow(id: string, options: object, source: string): Promise<{ ok: boolean }>; voiceBarUsable(): boolean; wakeOn(): boolean; wire(ask: VoiceAsk): void;
    };
    let handlers: VoiceLinkHandlers | undefined;
    let pong: Promise<VoicePong> = Promise.resolve({ busy: false, caps: ['ask', 'wake', 'partials'] });
    const mic = { open: 0 };
    const common = {
      locked: async () => false, ping: () => pong, connect: async (on: VoiceLinkHandlers) => { handlers = on; return { send: () => undefined, close: () => undefined }; },
      mic: () => { mic.open++; return { stop: () => { mic.open--; } }; }, log: () => undefined,
    };
    const fallback = vi.fn();
    const voice: VoiceAsk = new VoiceAsk({ ...common, enabled: main.voiceBarUsable, hold: async () => undefined, release: async () => undefined, fallback, show: (view) => main.showVoiceBar(view, 'voice'), level: () => undefined, clear: () => wake.release('Record') });
    const wake: VoiceWake = new VoiceWake({ ...common, mode: () => 'always', screen: () => 'home', enabled: main.wakeOn, busy: () => voice.active, adopt: (session) => voice.adopt(session), indicator: () => undefined });
    main.wire(voice);
    h.up();
    const says = (state: string) => { handlers!.message({ type: 'status', state }); };
    const ask = {
      Record: async () => { await voice.record(); await settle(); },
      '"Hey Nodie"': async () => { await wake.tick(); await settle(); says('armed'); await settle(); says('wake'); await settle(); },
    };
    return {
      events, cover, apps, mic, voice, fallback, home, ask, says, fails: () => { handlers!.message({ type: 'error', code: 'no-speech' }); }, ping: (answer: Promise<VoicePong>) => { pong = answer; },
      /** The app is asked for; nothing is waited for. */
      launch: () => { void main.openAppNow('netflix', {}, 'home tile'); return settle(); }, opened: async () => { opened({ ok: true }); await settle(); },
      listening: () => { expect(voice.phase).toBe('listening'); expect(mic.open).toBe(1); expect(fallback).not.toHaveBeenCalled(); expect(cover.visible).toBe(false); },
      done: () => { voice.cancel('test'); wake.dispose(); },
    };
  }

  it.each(['Record', '"Hey Nodie"'] as const)('%s while the cover is up: the cover goes, then the bar is there, and the app still opens', async (how) => {
    const f = await launcher();
    await f.launch();
    expect(f.events).toEqual(['cover up']);
    await f.ask[how](); // and no time has passed
    expect(f.events).toEqual(['cover up', 'cover down', 'bar listening']);
    f.listening();
    expect(f.apps.open).toHaveBeenCalledOnce();
    await f.opened();
    await vi.advanceTimersByTimeAsync(500);
    expect(f.events).toHaveLength(3);
    f.listening(); // the launch carries on, and the cover doesn't come back
    f.done();
  });
  it.each(['Record', '"Hey Nodie"'] as const)('a launch during an ask from %s has no cover', async (how) => {
    const f = await launcher();
    await f.ask[how]();
    await f.launch();
    expect(f.apps.open).toHaveBeenCalledOnce();
    expect(f.events).toEqual(['bar listening']);
    f.listening();
    f.done();
    await f.opened();
    f.events.length = 0;
    await f.launch(); // and the next one has it again
    expect(f.events).toEqual(['cover up']);
  });
  it('a launch between Record and her answer that she is there has none either', async () => {
    const f = await launcher();
    let there: (pong: VoicePong) => void = () => undefined;
    f.ping(new Promise((resolve) => { there = resolve; }));
    void f.ask.Record();
    await settle();
    expect(f.voice.phase).toBe('starting');
    await f.launch();
    expect(f.events).toEqual([]);
    there({ busy: false, caps: ['ask'] });
    await settle();
    f.listening();
    f.done();
  });
  it('a message left on the bar, its microphone closed, is covered, and going away it leaves the cover alone', async () => {
    const f = await launcher();
    await f.ask.Record();
    f.fails();
    expect(f.voice.active).toBe(false);
    expect(f.voice.visible).toBe(true);
    expect(f.mic.open).toBe(0);
    await f.launch();
    expect(f.cover.visible).toBe(true);
    await vi.advanceTimersByTimeAsync(VOICE_ERROR_MS);
    expect(f.voice.visible).toBe(false);
    expect(f.cover.visible).toBe(true);
    f.done();
  });
  it('tells Home about the cover once, not with every word', async () => {
    const f = await launcher();
    await f.launch();
    await f.ask.Record();
    expect(f.home).toEqual([true, false]);
    f.says('thinking');
    expect(f.events.at(-1)).toBe('bar thinking');
    expect(f.home).toEqual([true, false]);
    f.done();
  });
});

describe('the toast window in index.ts', () => {
  const calls: string[] = [];
  const collect = (node: ts.Node): void => { if (ts.isCallExpression(node)) calls.push(node.getText(source)); ts.forEachChild(node, collect); };
  collect(source);
  it('is watched from the moment it is made', () => {
    expect(source.getFullText()).toMatch(/toastWin = createOverlay\('toast'\);\s*barWindow\.watch\(toastWin\);/);
  });
  it('believes only its own page', () => {
    const toastWin = { isDestroyed: () => false, webContents: {} };
    const fromToasts = (toasts: unknown) => new Function('toastWin', `${compiled(functionText('fromToasts'))}; return fromToasts;`)(toasts) as (e: unknown) => boolean;
    for (const channel of ['toast:here', 'toast:voiceDrawn']) {
      const call = calls.find((text) => text.startsWith(`handle('${channel}'`))!;
      const barWindow = { answered: vi.fn(), drawn: vi.fn() };
      let handler: (e: unknown, id?: unknown) => void = () => undefined;
      new Function('handle', 'fromToasts', 'barWindow', call)((_channel: string, h: typeof handler) => { handler = h; }, fromToasts(toastWin), barWindow);
      const told = channel === 'toast:here' ? barWindow.answered : barWindow.drawn;
      handler({ sender: {} }, 5);
      expect(told).not.toHaveBeenCalled();
      handler({ sender: toastWin.webContents }, 5);
      expect(told).toHaveBeenCalledExactlyOnceWith(5);
    }
    expect(fromToasts(null)({ sender: undefined })).toBe(false);
  });
  it('tells the bar of the launch cover and of what is on it, and a dictation asks the bar', () => {
    expect(functionText('setLaunchCover')).toContain('barWindow.cover(above);');
    expect(functionText('showVoiceBar')).toContain('barWindow.put(view);');
    const dictation = declared('dictation');
    expect(dictation).toContain('barReady: () => barReady() && barWindow.clear');
    expect(dictation).toContain('draw: (view) => barWindow.draw(view)');
    expect(declared('barWindow')).toContain("ask: (id) => toastWin?.webContents.send('toast:ask', id)");
    expect(declared('barWindow')).toMatch(/lost: \(why\) => \{ dictation\.cancel\(.*\{ message: NO_BAR \}\); \}/);
  });
});
