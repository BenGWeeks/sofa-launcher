import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { JSDOM } from 'jsdom';
import { pageDom } from './support/page-dom';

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

function page(body: string, okKey?: 'Enter' | 'Space', menuHelper?: boolean) {
  dom = pageDom(`<!doctype html><html><head></head><body>${body}</body></html>`, { url: 'https://game.example/play/' }).dom;
  const { window } = dom;
  window.Element.prototype.getBoundingClientRect = function (this: Element) {
    const [left = 0, top = 0, width = 0, height = 0] = (this.getAttribute('data-rect') ?? '').split(',').map(Number);
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} } as DOMRect;
  };
  if (okKey || menuHelper !== undefined) (window as unknown as { __sofaGameRemote: unknown }).__sofaGameRemote = { okKey, menuHelper };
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
  const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
  return { window, document: window.document, seen, press, tick, wait, $, active };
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
  it('moves between button-type inputs too (they are buttons, not text fields)', async () => {
    const p = page('<input type="button" id="a" value="A" data-rect="312,300,400,60"><input type="submit" id="b" data-rect="312,400,400,60"><input type="reset" id="c" data-rect="312,500,400,60">');
    p.press('keydown', 'Enter'); p.press('keyup', 'Enter');
    expect(p.active()).toBe('b'); // nearest the centre
    p.press('keydown', 'ArrowUp'); await p.tick();
    expect(p.active()).toBe('a');
    p.press('keydown', 'ArrowDown'); await p.tick();
    p.press('keydown', 'ArrowDown'); await p.tick();
    expect(p.active()).toBe('c');
  });
  it('hands a button it focused back to the game when the game takes an arrow, so OK fires again', async () => {
    const p = page(ZAPPERS);
    p.press('keydown', 'Enter'); p.press('keyup', 'Enter');
    expect(p.active()).toBe('pay');
    p.window.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') e.preventDefault(); }); // the ship moves
    p.press('keydown', 'ArrowLeft'); await p.tick();
    expect(p.active()).toBe('BODY');
  });
  it('never lets go of the page\'s own focus', async () => {
    const p = page(ZAPPERS);
    p.$('sound').focus(); // the page focused it itself
    p.window.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') e.preventDefault(); });
    p.press('keydown', 'ArrowLeft'); await p.tick();
    expect(p.active()).toBe('sound');
    p.$('sound').parentElement!.setAttribute('style', 'opacity:0'); // nor when it is hidden
    await p.wait(300);
    expect(p.active()).toBe('sound');
  });
  it('prefers buttons to links, and never picks a link that leaves the game', () => {
    const p = page(`<a id="ad" href="https://ads.example/" data-rect="212,234,600,300">BIG AD</a>
      <a id="popup" href="/next" target="_blank" data-rect="312,300,400,150">NEW WINDOW</a>
      <a id="local" href="#play" data-rect="312,300,400,150">PLAY (link)</a>
      <button id="small" data-rect="462,600,100,40">Start</button>`);
    p.press('keydown', 'Enter'); p.press('keyup', 'Enter');
    expect(p.active()).toBe('small');
    const q = page(`<a id="ad" href="https://ads.example/" data-rect="212,234,600,300">BIG AD</a>
      <a id="local" href="#play" data-rect="412,500,200,50">PLAY (link)</a>`);
    q.press('keydown', 'Enter'); q.press('keyup', 'Enter');
    expect(q.active()).toBe('local'); // a link that stays on the page, when there is no button
    const r = page('<a id="ad" href="https://ads.example/" data-rect="212,234,600,300">BIG AD</a>');
    r.press('keydown', 'Enter');
    expect(r.active()).toBe('BODY'); // a centred ad: OK goes to the game
    expect(r.seen.map((e) => e.key)).toEqual(['Enter']);
  });
});

describe('game remote: links', () => {
  it('picks a link that runs the game (javascript:) or stays on its site', () => {
    for (const href of ['javascript:start()', '#play', '/play/start', 'https://game.example/start']) {
      const p = page(`<a id="play" href="${href}" data-rect="312,330,400,96">PLAY</a>`);
      p.press('keydown', 'Enter');
      expect(p.active(), href).toBe('play');
      p.window.close();
    }
  });
  it('never picks a link to another site or into another window (target, or the page\'s <base target>)', () => {
    for (const html of [
      '<a id="x" href="https://ads.example/" data-rect="312,330,400,96">AD</a>',
      '<a id="x" href="http://ads.example/" data-rect="312,330,400,96">AD</a>',
      '<a id="x" href="/next" target="_blank" data-rect="312,330,400,96">NEW</a>',
      '<a id="x" href="/next" target="scores" data-rect="312,330,400,96">NAMED</a>',
      '<base target="_blank"><a id="x" href="/next" data-rect="312,330,400,96">BASE</a>',
    ]) {
      const p = page(html);
      p.press('keydown', 'Enter');
      expect(p.active(), html).toBe('BODY');
      p.window.close();
    }
    for (const target of ['_self', '_top', '_parent']) {
      const p = page(`<a id="x" href="/next" target="${target}" data-rect="312,330,400,96">SAME</a>`);
      p.press('keydown', 'Enter');
      expect(p.active(), target).toBe('x');
      p.window.close();
    }
  });
  it('moves on with the arrows from a link that leaves, when the page focused it itself', async () => {
    const p = page(`<a id="shop" href="https://shop.example/" target="_blank" data-rect="312,200,400,60">SHOP</a>
      <button id="start" data-rect="312,400,400,60">START</button>`);
    p.$('shop').focus();
    p.press('keydown', 'ArrowDown'); await p.tick();
    expect(p.active()).toBe('start');
    p.press('keydown', 'ArrowUp'); await p.tick();
    expect(p.active()).toBe('start'); // but never moves onto it
  });
});

describe('game remote: the window losing the keyboard', () => {
  // Home in front: the browser blurs the window and sends focusout to the focused button, which
  // stays document.activeElement. It is still the helper's, so it is still let go when it should be.
  const homeRoundTrip = (p: ReturnType<typeof page>) => {
    p.$('pay').dispatchEvent(new p.window.FocusEvent('focusout', { bubbles: true }));
    p.window.dispatchEvent(new p.window.FocusEvent('blur'));
  };
  it('still lets go of its button when that is hidden after a trip Home', async () => {
    const p = page(ZAPPERS);
    p.press('keydown', 'Enter'); p.press('keyup', 'Enter');
    homeRoundTrip(p);
    await p.tick();
    expect(p.active()).toBe('pay');
    p.$('overlay').setAttribute('style', 'opacity:0');
    await p.wait(300);
    expect(p.active()).toBe('BODY');
  });
  it('still hands its button back when the game takes an arrow after a trip Home', async () => {
    const p = page(ZAPPERS);
    p.press('keydown', 'Enter'); p.press('keyup', 'Enter');
    homeRoundTrip(p);
    await p.tick();
    p.window.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') e.preventDefault(); });
    p.press('keydown', 'ArrowLeft'); await p.tick();
    expect(p.active()).toBe('BODY');
  });
  it('unmarks a button once focus really moves off it', async () => {
    const p = page(ZAPPERS);
    p.press('keydown', 'Enter'); p.press('keyup', 'Enter');
    p.$('how').focus(); // the page moved focus
    await p.tick();
    expect(p.document.querySelectorAll('[data-sofa-game-focus]')).toHaveLength(0);
  });
});

describe('game remote: menuHelper = false', () => {
  it('leaves menus alone entirely (no focus, no ring, no arrows), and still applies okKey', async () => {
    const p = page(ZAPPERS, 'Space', false);
    expect(p.document.getElementById('sofa-game-remote')).toBeNull();
    p.press('keydown', 'Enter'); p.press('keyup', 'Enter');
    expect(p.active()).toBe('BODY');
    expect(p.seen.map((e) => `${e.type} ${e.code}`)).toEqual(['keydown Space', 'keyup Space']);
    p.$('pay').focus();
    p.press('keydown', 'ArrowDown'); await p.tick();
    expect(p.active()).toBe('pay');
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
  it('a restart button under the game takes OK at most once, then OK fires until the screen changes', async () => {
    const p = page(`<canvas id="game" data-rect="112,0,800,600"></canvas>
      <div id="bar"><button id="restart" data-rect="437,610,150,40">Restart</button></div>`);
    // The game takes its keys as Space Zappers does in play: the arrows always, Enter unless a button has focus.
    p.window.addEventListener('keydown', (e) => { if (['ArrowLeft', 'ArrowRight', ' '].includes(e.key) || (e.key === 'Enter' && (e.target as Element).localName !== 'button')) e.preventDefault(); });
    p.press('keydown', 'Enter'); p.press('keyup', 'Enter');
    expect(p.active()).toBe('restart'); // the first OK can't tell play from a menu
    p.press('keydown', 'ArrowLeft'); await p.tick(); // the game takes the arrow: it is playing
    expect(p.active()).toBe('BODY');
    p.seen.length = 0;
    for (let shot = 0; shot < 3; shot++) { p.press('keydown', 'Enter'); p.press('keyup', 'Enter'); }
    expect(p.active()).toBe('BODY');
    expect(p.seen.map((e) => `${e.type} ${e.key} ${e.target}`)).toEqual(Array(3).fill(['keydown Enter BODY', 'keyup Enter BODY']).flat());
    // A new screen (game over: Play again appears): OK finds a button again.
    p.$('bar').insertAdjacentHTML('beforeend', '<button id="again" data-rect="312,300,400,96">PLAY AGAIN</button>');
    p.press('keydown', 'Enter'); p.press('keyup', 'Enter');
    expect(p.active()).toBe('again');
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
  it('ignores buttons under something else (a dialog backdrop) or that the browser says are not visible', () => {
    const p = page(ZAPPERS + '<div id="backdrop" data-rect="0,0,1024,768"></div>');
    // Everything is under the backdrop except Try free.
    (p.document as unknown as { elementFromPoint: unknown }).elementFromPoint = (_x: number, y: number) => (y > 440 && y < 484 ? p.$('free') : p.$('backdrop'));
    p.press('keydown', 'Enter'); p.press('keyup', 'Enter');
    expect(p.active()).toBe('free');
    const q = page(ZAPPERS);
    (q.window.HTMLElement.prototype as unknown as { checkVisibility?: unknown }).checkVisibility = function (this: Element) { return this.id !== 'pay'; };
    q.press('keydown', 'Enter'); q.press('keyup', 'Enter');
    expect(q.active()).toBe('free');
  });
  it('a held OK that was already down (a repeat) never moves focus', () => {
    const p = page(ZAPPERS);
    p.press('keydown', 'Enter', { repeat: true });
    expect(p.active()).toBe('BODY');
    expect(p.seen.map((e) => `${e.key} ${e.repeat}`)).toEqual(['Enter true']);
  });
  it('falls back to the game when the focused button is removed (Try free)', async () => {
    const p = page(ZAPPERS, 'Space');
    p.press('keydown', 'Enter'); p.press('keyup', 'Enter');
    p.press('keydown', 'ArrowDown'); await p.tick();
    expect(p.active()).toBe('free');
    p.$('overlay').remove(); // the game starts
    expect(p.active()).toBe('BODY');
    p.seen.length = 0;
    p.press('keydown', 'Enter'); p.press('keyup', 'Enter');
    expect(p.seen.map((e) => `${e.type} ${e.code}`)).toEqual(['keydown Space', 'keyup Space']);
  });
  it('lets go of a button it focused that becomes hidden, within a quarter of a second, with no key pressed', async () => {
    type Page = ReturnType<typeof page>;
    const hides: ((p: Page) => void)[] = [
      (p) => p.$('overlay').setAttribute('style', 'opacity:0'),
      (p) => p.$('overlay').setAttribute('aria-hidden', 'true'),
      (p) => p.$('pay').setAttribute('data-rect', '312,-200,400,96'), // moved off screen
    ];
    for (const hide of hides) {
      const p = page(ZAPPERS);
      p.press('keydown', 'Enter'); p.press('keyup', 'Enter');
      expect(p.active()).toBe('pay');
      hide(p);
      expect(p.active()).toBe('pay');
      await p.wait(300);
      expect(p.active()).toBe('BODY');
      p.window.close();
    }
  });
  it('lets go of a hidden button it focused on the next key, which still reaches the game', () => {
    const q = page(ZAPPERS);
    q.press('keydown', 'Enter'); q.press('keyup', 'Enter');
    q.$('overlay').setAttribute('style', 'opacity:0');
    q.press('keydown', 'ArrowLeft', { target: q.$('pay') });
    expect(q.active()).toBe('BODY');
    expect(q.seen.map((e) => e.key)).toEqual(['ArrowLeft']);
  });
});

describe('game remote: a press cut short', () => {
  it('leaving the window mid-press releases Space, and the next OK is not still taken for Space', () => {
    const p = page('<input id="name">', 'Space');
    p.press('keydown', 'Enter');
    p.window.dispatchEvent(new p.window.FocusEvent('blur')); // Home took the keyboard
    expect(p.seen.map((e) => `${e.type} ${e.code}`)).toEqual(['keydown Space', 'keyup Space']);
    p.$('name').focus();
    p.seen.length = 0;
    p.press('keydown', 'Enter', { repeat: true }); // the key still down when the window is back
    expect(p.seen.map((e) => `${e.type} ${e.key} ${e.target}`)).toEqual(['keydown Enter name']);
  });
  it('leaving the window after a first OK stops swallowing: the next OK presses the button', () => {
    const p = page(ZAPPERS);
    p.press('keydown', 'Enter');
    expect(p.active()).toBe('pay');
    p.window.dispatchEvent(new p.window.FocusEvent('blur'));
    p.press('keydown', 'Enter', { repeat: true });
    expect(p.seen.map((e) => `${e.key} ${e.target}`)).toEqual(['Enter pay']);
  });
  it('a fresh OK while Space is still "held" (its release was missed) releases it first', () => {
    const p = page('', 'Space');
    p.press('keydown', 'Enter');
    p.press('keydown', 'Enter'); // not a repeat: a new press, so the first one's release never came
    expect(p.seen.map((e) => `${e.type} ${e.code}`)).toEqual(['keydown Space', 'keyup Space', 'keydown Space']);
  });
  it('sends a keypress after the Space keydown, as a keyboard does, unless the game cancels the keydown', () => {
    const p = page('', 'Space');
    const presses: string[] = [];
    p.window.addEventListener('keypress', (e) => presses.push(`${e.key}|${e.charCode}|${e.keyCode}`));
    p.press('keydown', 'Enter'); p.press('keyup', 'Enter');
    expect(presses).toEqual([' |32|32']);
    p.window.addEventListener('keydown', (e) => e.preventDefault());
    p.press('keydown', 'Enter'); p.press('keyup', 'Enter');
    expect(presses).toHaveLength(1);
  });
});
