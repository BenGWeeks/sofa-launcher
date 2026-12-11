import { join } from 'node:path';
import { pageDom } from './support/page-dom';
import { CLOSE_LIMIT_MS } from '../src/renderer/src/lib/close-apps';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { build } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CloseAppResult, PanelState, RunningAppRow, TileState } from '../src/shared/types';

/**
 * The slide-up panel's real page (Panel.svelte), built as for the app and run in a page without a
 * screen, with `window.sofa` answered here: Close apps… reads its list only when it opens and
 * with each close, never because Home's apps changed, and stops however the panel goes.
 */
const root = join(__dirname, '..');
let script = '';
beforeAll(async () => {
  const entry = 'virtual:panel-page';
  const made = await build({
    root, configFile: false, logLevel: 'silent', resolve: { alias: { '@shared': join(root, 'src/shared') } },
    plugins: [svelte(), {
      name: 'page', enforce: 'pre', resolveId: (id: string) => (id.endsWith(entry) ? `\0${entry}` : undefined),
      load: (id: string) => (id === `\0${entry}`
        ? `import { mount } from 'svelte'; import Panel from '${join(root, 'src/renderer/src/lib/Panel.svelte')}'; mount(Panel, { target: document.body });` : undefined),
    }],
    build: { write: false, minify: false, assetsInlineLimit: Number.MAX_SAFE_INTEGER, lib: { entry, formats: ['iife'], name: 'page' } },
  });
  const outputs = (Array.isArray(made) ? made : [made]) as { output: { type: string; code?: string }[] }[];
  script = outputs[0]!.output.find((o) => o.type === 'chunk')!.code!;
}, 60_000);

const tile = (id: string, name: string): TileState => ({ id, name, type: 'web', running: true, installed: true });
const FILM: RunningAppRow = { id: 'film', name: 'Film', playing: false, token: 'f'.repeat(64) };
const MUSIC: RunningAppRow = { id: 'music', name: 'Music', playing: false, token: 'a'.repeat(64) };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One load of the page over Film. `rows`: what each list read answers; `closed`: each close's answer. */
function page(options: { rows?: () => RunningAppRow[]; reply?: () => Promise<CloseAppResult>; closeLimitMs?: number } = {}) {
  const { dom } = pageDom();
  if (options.closeLimitMs) {
    // The page's 10 s wait for a close, shortened here.
    const later = dom.window.setTimeout.bind(dom.window);
    (dom.window as unknown as { setTimeout: unknown }).setTimeout = (fn: () => void, ms?: number) => later(fn, ms === CLOSE_LIMIT_MS ? options.closeLimitMs : ms);
  }
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const calls: { name: string; args: unknown[] }[] = [];
  let stamp = 0;
  const answers: Record<string, (...args: unknown[]) => unknown> = {
    runningApps: () => {
      // As main does: reading the list pushes Home's apps to every window, this panel too.
      emit('onApps', [tile('film', 'Film'), tile('music', 'Music')]);
      return Promise.resolve({ stamp: ++stamp, rows: (options.rows ?? (() => [FILM, MUSIC]))() });
    },
    closeRunningApp: () => (options.reply ?? (async () => ({ outcome: 'closed', home: false, stamp: ++stamp, rows: [MUSIC] }) as CloseAppResult))(),
    listApps: () => Promise.resolve([tile('film', 'Film'), tile('music', 'Music')]),
    pipAudio: () => Promise.resolve({ available: false, muted: false, volume: 0 }),
  };
  const sofa = new Proxy({}, {
    get: (_t, name: string) => (...args: unknown[]) => {
      calls.push({ name, args });
      if (name.startsWith('on')) {
        listeners.set(name, [...(listeners.get(name) ?? []), args[0] as (...a: unknown[]) => void]);
        return () => undefined;
      }
      return answers[name] ? answers[name]!(...args) : Promise.resolve(undefined);
    },
  });
  function emit(name: string, ...args: unknown[]) { for (const cb of listeners.get(name) ?? []) cb(...args); }
  Object.assign(dom.window, { sofa, matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }) });
  dom.window.HTMLElement.prototype.scrollIntoView = () => undefined;
  dom.window.eval(script);
  const frames = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((resolve) => dom.window.requestAnimationFrame(resolve)); };
  const key = async (k: string) => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true })); await frames(2); };
  const count = (name: string) => calls.filter((c) => c.name === name).length;
  const rows = () => [...dom.window.document.querySelectorAll('.running-app')].map((b) => b.textContent?.trim() ?? '');
  const note = () => dom.window.document.querySelector('.running-note')?.textContent?.trim() ?? '';
  /** Menu over Film, then Close apps… */
  async function openCloseApps() {
    emit('onPanel', { apps: [tile('film', 'Film'), tile('music', 'Music')], currentAppId: 'film', pip: { active: false } } satisfies PanelState);
    await frames();
    await key('ArrowDown');
    await key('ArrowRight');
    await key('Enter');
    await frames();
  }
  return { dom, emit, key, frames, count, calls, rows, note, openCloseApps, close: () => dom.window.close() };
}

describe('the panel’s Close apps… list', () => {
  it('opened: read once; Home’s apps pushed by that very read never read it again (no loop, nothing in 2 s)', async () => {
    const p = page();
    await p.openCloseApps();
    expect(p.count('runningApps')).toBe(1);
    expect(p.rows().map((r) => r.split(/\s/)[0])).toEqual(['Film', 'Music']);
    for (let i = 0; i < 5; i++) p.emit('onApps', [tile('film', 'Film'), tile('music', 'Music')]);
    await wait(2000);
    expect(p.count('runningApps')).toBe(1);
    p.close();
  }, 10_000);

  it('a close: its reply’s rows, then one read about 1.5 s later, then nothing', async () => {
    const p = page();
    await p.openCloseApps();
    await p.key('Enter'); // Close Film? OK again
    await p.key('Enter');
    await p.frames();
    expect(p.count('closeRunningApp')).toBe(1);
    expect(p.rows().map((r) => r.split(/\s/)[0])).toEqual(['Music']);
    await wait(1700);
    expect(p.count('runningApps')).toBe(2);
    await wait(600);
    expect(p.count('runningApps')).toBe(2);
    p.close();
  }, 10_000);

  for (const [how, hide] of [
    ['its backdrop clicked', async (p: ReturnType<typeof page>) => { (p.dom.window.document.querySelector('.backdrop') as HTMLElement).click(); }],
    ['main hiding it (any other way)', async (p: ReturnType<typeof page>) => { p.emit('onPanelHidden'); }],
  ] as const) {
    it(`stops on ${how}: the list goes, the read after a close never happens, a late reply is dropped`, async () => {
      let answer: (r: CloseAppResult) => void = () => undefined;
      const p = page({ reply: () => new Promise<CloseAppResult>((resolve) => { answer = resolve; }) });
      await p.openCloseApps();
      await p.key('Enter');
      await p.key('Enter'); // the close is on its way
      await hide(p);
      await p.frames();
      expect(p.rows()).toEqual([]);
      answer({ outcome: 'closed', home: false, stamp: 99, rows: [MUSIC] });
      await wait(1700);
      expect(p.rows()).toEqual([]);
      expect(p.count('runningApps')).toBe(1); // only the opening read
      p.close();
    }, 10_000);
  }

  it('Back and Close apps… again while a close is still being answered: no second close until it is', async () => {
    let answer: (r: CloseAppResult) => void = () => undefined;
    const p = page({ reply: () => new Promise<CloseAppResult>((resolve) => { answer = resolve; }) });
    await p.openCloseApps();
    await p.key('Enter');
    await p.key('Enter'); // Close Film: main is still closing it
    expect(p.count('closeRunningApp')).toBe(1);
    await p.key('Escape'); // back to the slide-up menu
    expect(p.rows()).toEqual([]);
    await p.openCloseApps(); // a new opening of the list, Film still listed
    expect(p.rows().map((r) => r.split(/\s/)[0])).toEqual(['Film', 'Music']);
    await p.key('Enter');
    await p.key('Enter');
    await p.frames();
    expect(p.count('closeRunningApp')).toBe(1);
    answer({ outcome: 'closed', home: false, stamp: 99, rows: [MUSIC] });
    await p.frames();
    // That answer was the earlier opening's: this one reads the list again for it, and once more
    // a little later (a window that lingers), as after its own close.
    expect(p.count('runningApps')).toBe(3);
    await wait(1700);
    expect(p.count('runningApps')).toBe(4);
    // Answered: the next close goes.
    await p.key('Enter');
    await p.key('Enter');
    expect(p.count('closeRunningApp')).toBe(2);
    p.close();
  });

  it('while a close is answered: its row says “Closing…”; another row’s second OK waits for it, then goes', async () => {
    const answers: ((r: CloseAppResult) => void)[] = [];
    const p = page({ reply: () => new Promise<CloseAppResult>((resolve) => { answers.push(resolve); }) });
    await p.openCloseApps();
    expect(p.dom.window.document.querySelector('.hints')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('OK, then OK again, closes · Back returns to the menu');
    await p.key('Enter');
    await p.key('Enter'); // Close Film
    const notes = () => [...p.dom.window.document.querySelectorAll('.running-app')].map((b) => b.querySelector('.running-note')?.textContent?.trim() ?? '');
    expect(notes()).toEqual(['Closing…', '']);
    await p.key('Enter'); // on the closing row: nothing more
    expect(notes()).toEqual(['Closing…', '']);
    await p.key('ArrowRight');
    await p.key('Enter'); // "Close Music?" while Film closes
    expect(notes()).toEqual(['Closing…', 'Close Music? OK again']);
    await p.key('Enter'); // one close at a time: this one waits for Film's
    expect(p.count('closeRunningApp')).toBe(1);
    expect(notes()).toEqual(['Closing…', 'Close Music? after Film closes']);
    answers[0]!({ outcome: 'closed', home: false, stamp: 99, rows: [MUSIC] });
    await p.frames();
    // Film answered: Music's close goes by itself, for the row confirmed.
    expect(p.count('closeRunningApp')).toBe(2);
    expect(p.calls.filter((c) => c.name === 'closeRunningApp').at(-1)!.args).toEqual(['music', MUSIC.token]);
    expect(notes()).toEqual(['Closing…']);
    answers[1]!({ outcome: 'closed', home: false, stamp: 100, rows: [] });
    await p.frames();
    expect(notes()).toEqual([]);
    p.close();
  });

  /** Film's close held; Music's second OK given while it is on its way (it waits). */
  async function queueMusic(p: ReturnType<typeof page>) {
    await p.openCloseApps();
    await p.key('Enter');
    await p.key('Enter'); // Close Film
    await p.key('ArrowRight');
    await p.key('Enter');
    await p.key('Enter'); // Music waits
  }

  it('a waiting second OK is dropped when its row’s token changes (the list read again shows another app under that id)', async () => {
    const answers: ((r: CloseAppResult) => void)[] = [];
    let changed = false;
    const p = page({ rows: () => changed ? [{ ...MUSIC, token: 'b'.repeat(64) }] : [FILM, MUSIC], reply: () => new Promise<CloseAppResult>((resolve) => { answers.push(resolve); }) });
    await queueMusic(p);
    expect(p.note()).toBe('Closing…');
    changed = true;
    answers[0]!({ outcome: 'closed', home: false, stamp: 0, rows: [MUSIC] }); // a reply main read before the list shown (stale)…
    await p.frames();
    await p.frames();
    expect(p.count('closeRunningApp')).toBe(1); // …but the read after it shows another app: not sent
    p.close();
  });

  it('a waiting second OK is dropped when you move off it', async () => {
    const answers: ((r: CloseAppResult) => void)[] = [];
    const p = page({ reply: () => new Promise<CloseAppResult>((resolve) => { answers.push(resolve); }) });
    await queueMusic(p);
    await p.key('ArrowLeft');
    answers[0]!({ outcome: 'closed', home: false, stamp: 99, rows: [MUSIC] });
    await p.frames();
    expect(p.count('closeRunningApp')).toBe(1);
    p.close();
  });

  it('Back while a second OK waits: nothing is sent, then or later', async () => {
    const answers: ((r: CloseAppResult) => void)[] = [];
    const p = page({ reply: () => new Promise<CloseAppResult>((resolve) => { answers.push(resolve); }) });
    await queueMusic(p);
    await p.key('Escape');
    answers[0]!({ outcome: 'closed', home: false, stamp: 99, rows: [MUSIC] });
    await p.frames();
    await wait(1700);
    expect(p.count('closeRunningApp')).toBe(1);
    p.close();
  });

  it('a list reopened while Film closes: Music’s waiting OK goes only after the list read after Film’s answer, and not if Music has gone', async () => {
    for (const musicAfter of [false, true]) {
      const answers: ((r: CloseAppResult) => void)[] = [];
      const reads: ((rows: RunningAppRow[]) => void)[] = [];
      let held = false;
      const p = page({ reply: () => new Promise<CloseAppResult>((resolve) => { answers.push(resolve); }) });
      const sofa = (p.dom.window as unknown as { sofa: Record<string, (...args: unknown[]) => unknown> }).sofa;
      (p.dom.window as unknown as { sofa: unknown }).sofa = new Proxy({}, {
        get: (_t, name: string) => name === 'runningApps' && held
          ? () => new Promise((resolve) => reads.push((rows) => resolve({ stamp: 1000 + reads.length, rows })))
          : sofa[name],
      });
      await p.openCloseApps();
      await p.key('Enter');
      await p.key('Enter'); // Close Film
      await p.key('Escape');
      await p.openCloseApps(); // reopened: Film still listed, "Closing…"
      await p.key('ArrowRight');
      await p.key('Enter');
      await p.key('Enter'); // Music waits
      held = true; // reads from now on answer when told
      answers[0]!({ outcome: 'closed', home: false, stamp: 99, rows: [] }); // the earlier opening's answer
      await p.frames();
      expect(p.count('closeRunningApp')).toBe(1); // not before the list has been read again
      for (const read of reads) read(musicAfter ? [MUSIC] : []);
      await p.frames();
      await p.frames();
      expect(p.count('closeRunningApp')).toBe(musicAfter ? 2 : 1);
      if (musicAfter) expect(p.calls.filter((c) => c.name === 'closeRunningApp').at(-1)!.args).toEqual(['music', MUSIC.token]);
      p.close();
    }
  });

  /** The page with each list read from `held` on answering only when told (resolve or reject). */
  function heldReads(p: ReturnType<typeof page>) {
    const reads: { resolve: (rows: RunningAppRow[]) => void; reject: () => void }[] = [];
    const state = { held: false };
    const sofa = (p.dom.window as unknown as { sofa: Record<string, (...args: unknown[]) => unknown> }).sofa;
    (p.dom.window as unknown as { sofa: unknown }).sofa = new Proxy({}, {
      get: (_t, name: string) => name === 'runningApps' && state.held
        ? () => new Promise((resolve, reject) => reads.push({ resolve: (rows) => resolve({ stamp: 1000 + reads.length, rows }), reject: () => reject(new Error('no')) }))
        : sofa[name],
    });
    return { reads, hold: () => { state.held = true; } };
  }

  it('the list read after the answer fails: the waiting close is dropped with its ask, and one more OK only asks again', async () => {
    const answers: ((r: CloseAppResult) => void)[] = [];
    const p = page({ reply: () => new Promise<CloseAppResult>((resolve) => { answers.push(resolve); }) });
    const r = heldReads(p);
    await queueMusic(p);
    r.hold();
    answers[0]!({ outcome: 'not-running', home: false, stamp: 0, rows: [] });
    await p.frames();
    for (const read of r.reads) read.reject();
    await p.frames();
    await p.frames();
    expect(p.count('closeRunningApp')).toBe(1);
    const notes = () => [...p.dom.window.document.querySelectorAll('.running-app')].map((b) => b.querySelector('.running-note')?.textContent?.trim() ?? '');
    expect(notes()).not.toContain('Close Music? OK again');
    await p.key('Enter'); // OK on Music: asks again, sends nothing
    expect(p.count('closeRunningApp')).toBe(1);
    expect(notes()).toContain('Close Music? OK again');
    p.close();
  });

  it('OK again while the list is read after the answer: nothing is sent until that read confirms the row; the note keeps Film’s name', async () => {
    const answers: ((r: CloseAppResult) => void)[] = [];
    const p = page({ reply: () => new Promise<CloseAppResult>((resolve) => { answers.push(resolve); }) });
    const r = heldReads(p);
    await queueMusic(p);
    r.hold();
    answers[0]!({ outcome: 'closed', home: false, stamp: 0, rows: [] });
    await p.frames();
    const notes = () => [...p.dom.window.document.querySelectorAll('.running-app')].map((b) => b.querySelector('.running-note')?.textContent?.trim() ?? '');
    expect(notes()).toContain('Close Music? after Film closes');
    await p.key('Enter'); // OK again on Music, the read still pending
    await p.key('Enter');
    expect(p.count('closeRunningApp')).toBe(1);
    for (const read of r.reads) read.resolve([MUSIC]);
    await p.frames();
    await p.frames();
    expect(p.count('closeRunningApp')).toBe(2); // once, after the read
    p.close();
  });

  it('“Closing…” shows again when the list is reopened during the close, and goes once it is answered', async () => {
    let answer: (r: CloseAppResult) => void = () => undefined;
    const p = page({ reply: () => new Promise<CloseAppResult>((resolve) => { answer = resolve; }) });
    await p.openCloseApps();
    await p.key('Enter');
    await p.key('Enter'); // Close Film
    await p.key('Escape');
    await p.openCloseApps();
    const notes = () => [...p.dom.window.document.querySelectorAll('.running-app')].map((b) => b.querySelector('.running-note')?.textContent?.trim() ?? '');
    expect(notes()).toEqual(['Closing…', '']);
    answer({ outcome: 'closed', home: false, stamp: 99, rows: [MUSIC] });
    await p.frames();
    expect(notes().filter((n) => n === 'Closing…')).toEqual([]);
    p.close();
  });

  it('“Closing…” goes when the close is given up on (no answer in time)', async () => {
    const p = page({ closeLimitMs: 80, reply: () => new Promise<CloseAppResult>(() => undefined) });
    await p.openCloseApps();
    await p.key('Enter');
    await p.key('Enter');
    expect(p.note()).toBe('Closing…');
    await wait(150);
    await p.frames();
    expect(p.note()).toBe('');
    p.close();
  });

  it('“Closing…” is for that row only: an id a reload has given to another app is asked about as usual', async () => {
    let answer: (r: CloseAppResult) => void = () => undefined;
    const reloaded = { ...FILM, name: 'Concert', token: 'c'.repeat(64) };
    let listed = [FILM, MUSIC];
    const p = page({ rows: () => listed, reply: () => new Promise<CloseAppResult>((resolve) => { answer = resolve; }) });
    await p.openCloseApps();
    await p.key('Enter');
    await p.key('Enter'); // Close Film
    await p.key('Escape');
    listed = [reloaded, MUSIC]; // the config reloaded: "film" is Concert now
    await p.openCloseApps();
    expect(p.note()).toBe('');
    await p.key('Enter');
    expect(p.note()).toBe('Close Concert? OK again');
    answer({ outcome: 'closed', home: false, stamp: 99, rows: [reloaded, MUSIC] });
    await p.frames();
    p.close();
  });

  it('a first read that fails says so, rather than a blank list', async () => {
    const p = page();
    const original = (p.dom.window as unknown as { sofa: Record<string, unknown> }).sofa;
    (p.dom.window as unknown as { sofa: unknown }).sofa = new Proxy({}, {
      get: (_t, name: string) => name === 'runningApps' ? () => Promise.reject(new Error('no')) : (original as Record<string, unknown>)[name],
    });
    await p.openCloseApps();
    await p.frames();
    expect(p.dom.window.document.querySelector('.running-empty')?.textContent).toBe('Couldn’t read the running apps.');
    p.close();
  });

  it('nothing is shown until the list is first read: never “No apps are running” before then', async () => {
    let read: (r: { stamp: number; rows: RunningAppRow[] }) => void = () => undefined;
    const p = page();
    const original = (p.dom.window as unknown as { sofa: Record<string, unknown> }).sofa;
    (p.dom.window as unknown as { sofa: unknown }).sofa = new Proxy({}, {
      get: (_t, name: string) => name === 'runningApps'
        ? () => new Promise((resolve) => { read = resolve; })
        : (original as Record<string, unknown>)[name],
    });
    await p.openCloseApps();
    expect(p.dom.window.document.querySelector('.running')).not.toBeNull();
    expect(p.dom.window.document.querySelector('.running-empty')).toBeNull();
    read({ stamp: 1, rows: [] });
    await p.frames();
    expect(p.dom.window.document.querySelector('.running-empty')?.textContent).toBe('No apps are running.');
    p.close();
  });

  it('a close main never answers: given up on after the limit, the list read again, the next close sent, the late answer unused', async () => {
    const answers: ((r: CloseAppResult) => void)[] = [];
    const p = page({ closeLimitMs: 80, reply: () => new Promise<CloseAppResult>((resolve) => { answers.push(resolve); }) });
    await p.openCloseApps();
    await p.key('Enter');
    await p.key('Enter');
    await p.key('Enter');
    await p.key('Enter'); // still waiting: refused
    expect(p.count('closeRunningApp')).toBe(1);
    await wait(150);
    await p.frames();
    expect(p.count('runningApps')).toBe(2); // read again
    await p.key('Enter');
    await p.key('Enter');
    expect(p.count('closeRunningApp')).toBe(2); // free again
    answers[0]!({ outcome: 'closed', home: false, stamp: 99, rows: [] }); // the first, late
    await p.frames();
    expect(p.rows().map((r) => r.split(/\s/)[0])).toEqual(['Film', 'Music']);
    p.close();
  }, 10_000);

  it('a close given up on that succeeds later: the open list reads again then, and once more a little later, the old rows unused', async () => {
    const answers: ((r: CloseAppResult) => void)[] = [];
    let listed = [FILM, MUSIC];
    const p = page({ closeLimitMs: 80, rows: () => listed, reply: () => new Promise<CloseAppResult>((resolve) => { answers.push(resolve); }) });
    await p.openCloseApps();
    await p.key('Enter');
    await p.key('Enter');
    await wait(150);
    await p.frames();
    expect(p.count('runningApps')).toBe(2); // read again at the limit: Film still there
    expect(p.rows().map((r) => r.split(/\s/)[0])).toEqual(['Film', 'Music']);
    listed = [MUSIC]; // Film closes after all
    answers[0]!({ outcome: 'closed', home: false, stamp: 1, rows: [FILM, MUSIC] }); // stale rows: not shown
    await p.frames();
    expect(p.count('runningApps')).toBe(3);
    expect(p.rows().map((r) => r.split(/\s/)[0])).toEqual(['Music']);
    await wait(1700);
    expect(p.count('runningApps')).toBe(4);
    p.close();
  }, 10_000);

  it('a blur that main doesn’t hide the panel for (just shown, a window handoff) keeps the visit and its “Close X?”', async () => {
    const p = page();
    await p.openCloseApps();
    await p.key('Enter'); // Close Film?
    expect(p.note()).toBe('Close Film? OK again');
    p.dom.window.dispatchEvent(new p.dom.window.Event('blur'));
    await p.frames();
    expect(p.rows().map((r) => r.split(/\s/)[0])).toEqual(['Film', 'Music']);
    expect(p.note()).toBe('Close Film? OK again');
    await p.key('Enter'); // still armed: the second OK closes it
    expect(p.count('closeRunningApp')).toBe(1);
    p.close();
  });
});
