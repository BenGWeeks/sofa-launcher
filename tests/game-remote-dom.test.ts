import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

// The games remote helper (resources/game-remote/game-remote.js) in a jsdom page. jsdom has no
// layout: each element's box comes from its data-rect="left,top,width,height" (none: no box).
const script = readFileSync('resources/game-remote/game-remote.js', 'utf8');
// Only the browser makes trusted events (dispatchEvent always makes an untrusted one). jsdom
// keeps the flag on the event's implementation, and dispatches a trusted event internally.
const { implForWrapper } = createRequire(import.meta.url)('jsdom/lib/generated/idl/utils.js') as { implForWrapper: (wrapper: unknown) => any };
/** Dispatch as the browser does for a real key press: isTrusted true. */
function dispatchTrusted(target: EventTarget, event: Event): void {
  implForWrapper(event).isTrusted = true;
  implForWrapper(target)._dispatch(implForWrapper(event));
}

let dom: JSDOM | null = null;
afterEach(() => { dom?.window.close(); dom = null; });

// Shaped like Space Zappers' start screen (1024x768 here): header buttons along the top, the
// "INSERT BITCOIN" overlay in the middle with a big Pay button and a smaller Try free under it.
const ZAPPERS = `
  <header>
    <button id="login" data-rect="700,10,90,36">LOGIN</button>
    <button id="signup" data-rect="800,10,90,36">SIGNUP</button>
    <button id="leaderboard" data-rect="500,10,180,36">LEADERBOARD</button>
    <button id="how" data-rect="300,10,180,36">HOW TO PLAY</button>
    <button id="sound" data-rect="960,10,40,36">♪</button>
  </header>
  <main><canvas id="game" data-rect="112,60,800,660"></canvas>
    <div id="overlay">
      <div>INSERT BITCOIN</div>
      <button id="pay" data-rect="312,330,400,96">PAY 21 SATS TO PLAY</button>
      <button id="free" data-rect="312,440,400,44">TRY FREE (1-MIN LIMIT)</button>
    </div>
  </main>`;

function page(body: string, okKey?: 'Enter' | 'Space') {
  dom = new JSDOM(`<!doctype html><html><head></head><body>${body}</body></html>`, { runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  window.Element.prototype.getBoundingClientRect = function (this: Element) {
    const [left = 0, top = 0, width = 0, height = 0] = (this.getAttribute('data-rect') ?? '').split(',').map(Number);
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} } as DOMRect;
  };
  if (okKey) (window as unknown as { __sofaGameRemote: unknown }).__sofaGameRemote = { okKey };
  window.eval(script);
  // What the game sees: every key event that reaches the window's own (bubbling) listeners.
  const seen: { type: string; key: string; code: string; keyCode: number; which: number; repeat: boolean; trusted: boolean; target: string; prevented: boolean }[] = [];
  for (const type of ['keydown', 'keyup'] as const) {
    window.addEventListener(type, (e) => seen.push({ type, key: e.key, code: e.code, keyCode: e.keyCode, which: e.which, repeat: e.repeat, trusted: e.isTrusted, target: (e.target as Element).id || (e.target as Element).tagName, prevented: e.defaultPrevented }));
  }
  const press = (type: 'keydown' | 'keyup', key: string, opts: { code?: string; repeat?: boolean; trusted?: boolean; target?: Element } = {}) => {
    const event = new window.KeyboardEvent(type, { key, code: opts.code ?? (key === ' ' ? 'Space' : key), repeat: opts.repeat ?? false, bubbles: true, cancelable: true });
    const target = opts.target ?? window.document.activeElement ?? window.document.body;
    if (opts.trusted === false) target.dispatchEvent(event);
    else dispatchTrusted(target, event);
    return event;
  };
  const tick = () => new Promise<void>((resolve) => window.setTimeout(resolve, 5));
  const $ = (id: string) => window.document.getElementById(id)!;
  const active = () => window.document.activeElement?.id || window.document.activeElement?.tagName;
  return { window, document: window.document, seen, press, tick, $, active };
}

describe('game remote: OK as Space (okKey = "Space")', () => {
  it('turns OK into Space for the game: key " ", code Space, keyCode and which 32', () => {
    const p = page('<canvas id="game" data-rect="0,0,1024,768"></canvas>', 'Space');
    const down = p.press('keydown', 'Enter');
    expect(down.defaultPrevented).toBe(true); // the Return itself never reaches the game
    p.press('keyup', 'Enter');
    expect(p.seen).toEqual([
      { type: 'keydown', key: ' ', code: 'Space', keyCode: 32, which: 32, repeat: false, trusted: false, target: 'BODY', prevented: false },
      { type: 'keyup', key: ' ', code: 'Space', keyCode: 32, which: 32, repeat: false, trusted: false, target: 'BODY', prevented: false },
    ]);
  });
  it('keeps a held OK held: repeats are Space repeats, and the release is the Space release', () => {
    const p = page('', 'Space');
    p.press('keydown', 'Enter');
    p.press('keydown', 'Enter', { repeat: true });
    p.press('keydown', 'Enter', { repeat: true });
    p.press('keyup', 'Enter');
    expect(p.seen.map((e) => `${e.type} ${e.code}${e.repeat ? ' repeat' : ''}`)).toEqual([
      'keydown Space', 'keydown Space repeat', 'keydown Space repeat', 'keyup Space',
    ]);
  });
  it('leaves OK alone in a text field (the high-score name) and on a focused button', () => {
    const p = page('<input id="name"><textarea id="note"></textarea><div id="edit" contenteditable="true"></div><button id="ok" data-rect="10,10,100,40">OK</button>', 'Space');
    for (const id of ['name', 'note', 'edit', 'ok']) {
      p.$(id).focus();
      p.press('keydown', 'Enter');
      p.press('keyup', 'Enter');
    }
    expect(p.seen.every((e) => e.key === 'Enter' && !e.prevented)).toBe(true);
    expect(p.seen.map((e) => e.target)).toEqual(['name', 'name', 'note', 'note', 'edit', 'edit', 'ok', 'ok']);
  });
  it('ignores keys the page made itself (not trusted), so its own Return is never turned into Space', () => {
    const p = page('', 'Space');
    p.press('keydown', 'Enter', { trusted: false });
    p.press('keyup', 'Enter', { trusted: false });
    expect(p.seen.map((e) => `${e.type} ${e.key}`)).toEqual(['keydown Enter', 'keyup Enter']);
  });
  it('does nothing to OK without okKey = "Space", nor to Sofa\'s own hotkeys', () => {
    const p = page('');
    p.press('keydown', 'Enter');
    p.press('keyup', 'Enter');
    expect(p.seen.map((e) => `${e.type} ${e.key} ${e.prevented}`)).toEqual(['keydown Enter false', 'keyup Enter false']);
    const q = page('', 'Space');
    const ctrl = new q.window.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true, cancelable: true });
    dispatchTrusted(q.document.body, ctrl);
    expect(q.seen.map((e) => e.key)).toEqual(['Enter']);
  });
});

describe('game remote: menus', () => {
  it('first OK on a start screen nobody focused picks the big centre button, not the header', () => {
    const p = page(ZAPPERS);
    expect(p.active()).toBe('BODY');
    const ok = p.press('keydown', 'Enter');
    expect(p.active()).toBe('pay');
    expect(ok.defaultPrevented).toBe(true);
    // That press is used up: its repeats and release don't click Pay as well.
    p.press('keydown', 'Enter', { repeat: true });
    p.press('keyup', 'Enter');
    expect(p.seen).toEqual([]);
    expect(p.$('pay').hasAttribute('data-sofa-game-focus')).toBe(true);
    expect(p.document.getElementById('sofa-game-remote')!.textContent).toContain('outline:5px solid');
    // The next OK is the browser's own: Enter on the focused button (which clicks it).
    p.press('keydown', 'Enter');
    expect(p.seen.map((e) => `${e.key} ${e.target} ${e.prevented}`)).toEqual(['Enter pay false']);
  });
  it('moves between visible buttons with the arrows', async () => {
    const p = page(ZAPPERS);
    p.press('keydown', 'Enter'); p.press('keyup', 'Enter');
    p.press('keydown', 'ArrowDown'); await p.tick();
    expect(p.active()).toBe('free');
    p.press('keydown', 'ArrowUp'); await p.tick();
    expect(p.active()).toBe('pay');
    p.press('keydown', 'ArrowUp'); await p.tick();
    expect(p.active()).toBe('leaderboard'); // the header button above Pay
    p.press('keydown', 'ArrowRight'); await p.tick();
    expect(p.active()).toBe('login');
    expect(p.$('pay').hasAttribute('data-sofa-game-focus')).toBe(false);
  });
  it('leaves an arrow to a page that moves focus itself', async () => {
    const p = page(ZAPPERS);
    p.$('pay').focus();
    p.window.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); p.$('how').focus(); } });
    p.press('keydown', 'ArrowDown'); await p.tick();
    expect(p.active()).toBe('how');
  });
  it('blurs a focused button when the game takes an arrow, so OK fires again', async () => {
    const p = page(ZAPPERS);
    p.$('sound').focus();
    p.window.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') e.preventDefault(); }); // the ship moves
    p.press('keydown', 'ArrowLeft'); await p.tick();
    expect(p.active()).toBe('BODY');
  });
});

describe('game remote: gameplay is left alone', () => {
  it('never touches arrows, OK or Space when nothing is focused and no button is in the middle', async () => {
    const p = page(ZAPPERS.replace(/<div id="overlay">[\s\S]*?<\/div>\s*<\/main>/, '</main>'), 'Enter');
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', ' ']) {
      p.press('keydown', key, { repeat: false });
      p.press('keyup', key);
    }
    await p.tick();
    expect(p.active()).toBe('BODY'); // the header buttons are not "the" button to land on
    expect(p.seen.map((e) => `${e.type} ${e.key}`)).toEqual(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', ' '].flatMap((k) => [`keydown ${k}`, `keyup ${k}`]));
    expect(p.seen.some((e) => e.prevented)).toBe(false);
  });
  it('ignores buttons that are hidden or disabled', () => {
    const p = page(`<button id="gone" data-rect="312,330,400,96" style="display:none">A</button>
      <div style="visibility:hidden"><button id="invisible" data-rect="312,330,400,96">B</button></div>
      <button id="off" data-rect="312,330,400,96" disabled>C</button>
      <div hidden><button id="hid" data-rect="312,330,400,96">D</button></div>`);
    p.press('keydown', 'Enter');
    expect(p.active()).toBe('BODY');
    expect(p.seen.map((e) => e.key)).toEqual(['Enter']);
  });
  it('falls back to the game when the focused button is removed (Try free) or hidden', async () => {
    const p = page(ZAPPERS, 'Space');
    p.press('keydown', 'Enter'); p.press('keyup', 'Enter');
    p.press('keydown', 'ArrowDown'); await p.tick();
    expect(p.active()).toBe('free');
    p.$('overlay').remove(); // the game starts
    expect(p.active()).toBe('BODY');
    p.seen.length = 0;
    p.press('keydown', 'Enter'); p.press('keyup', 'Enter');
    expect(p.seen.map((e) => `${e.type} ${e.code}`)).toEqual(['keydown Space', 'keyup Space']);

    const q = page(ZAPPERS);
    q.$('pay').focus();
    q.$('overlay').style.display = 'none'; // hidden rather than removed: still focused
    expect(q.active()).toBe('pay');
    q.press('keydown', 'ArrowLeft', { target: q.$('pay') }); // the next key blurs it first
    expect(q.active()).toBe('BODY');
    expect(q.seen.map((e) => e.key)).toEqual(['ArrowLeft']); // and still reaches the game
    q.$('overlay').style.display = '';
    q.$('free').focus();
    q.$('overlay').style.display = 'none';
    await new Promise((resolve) => q.window.setTimeout(resolve, 300)); // or the regular check does
    expect(q.active()).toBe('BODY');
  });
});
