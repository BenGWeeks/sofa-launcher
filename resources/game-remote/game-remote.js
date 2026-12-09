/*
 * Sofa game remote: makes browser games usable with the TV remote (arrows, OK = Return).
 * Loaded only into the browser profiles of web apps in the Games row (group = "games"), and
 * runs in the page's own world so the games see a Space key with keyCode 32.
 *
 * Rules (README "Games"):
 * - Nothing focused (the usual state while playing): arrows, OK and Space go straight to the
 *   game, untouched. The one exception is OK on a menu screen: if a visible button or link sits
 *   in the middle of the screen (not a corner or header button), OK focuses the most prominent
 *   one (the largest, nearest the centre) instead, so a start screen nobody focused can be used.
 * - A visible button or link focused: OK clicks it (the browser's own Enter). Arrows the page
 *   handles itself (it moves focus, or the game takes the key) are left to it; otherwise they
 *   move focus to the nearest visible button or link that way. A game that takes an arrow while
 *   a button keeps focus (it prevents the arrow's default and focus stays put) is playing: the
 *   button is blurred, so OK and Space reach the game again.
 * - A focused button or link that is hidden or removed (a start screen that went away) is
 *   blurred, so the game gets OK again.
 * - okKey = "Space" (per app): OK is turned into Space (key " ", code "Space", keyCode 32) for
 *   a game that fires on Space only, hold and release included, except in a text field or on a
 *   focused button or link (which OK clicks).
 */
(() => {
  const settings = window.__sofaGameRemote;
  try { delete window.__sofaGameRemote; } catch { /* a non-configurable leftover: harmless */ }
  if (window.__sofaGameRemoteLoaded) return;
  Object.defineProperty(window, '__sofaGameRemoteLoaded', { value: true });
  const okKey = settings && settings.okKey === 'Space' ? 'Space' : 'Enter';

  // Captured before any page script runs (document_start), so a page can't swap them out.
  const KeyboardEventCtor = window.KeyboardEvent;
  const defineProperty = Object.defineProperty;
  const timeout = window.setTimeout.bind(window);

  const NAVIGABLE = 'button,a[href],[role="button"],input[type="button"],input[type="submit"],input[type="reset"]';
  // OK activates these itself (or types into them): never turned into Space there.
  const ACTIVATES = 'button,a[href],input,select,textarea,summary,[role="button"],[role="link"],[role="menuitem"],[role="option"],[role="tab"],[role="checkbox"],[role="radio"],[role="switch"],[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]';
  const MARK = 'data-sofa-game-focus';
  const ARROWS = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  /** OK's first-press focus only looks at buttons whose centre is in this middle part of the screen. */
  const CENTRAL = 0.15;

  const style = document.createElement('style');
  style.id = 'sofa-game-remote';
  style.textContent = [
    `[${MARK}]:focus`,
    `:is(${NAVIGABLE}):focus-visible`,
  ].join(',') + '{outline:5px solid #9DFF0A!important;outline-offset:4px!important;box-shadow:0 0 0 9px rgba(0,0,0,.55),0 0 24px 6px #9DFF0A!important}';
  (document.head || document.documentElement).append(style);

  const isOk = (event) => event.key === 'Enter' || event.code === 'Enter' || event.code === 'NumpadEnter';
  const plain = (event) => !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && !event.isComposing;
  const nothingFocused = () => {
    const active = document.activeElement;
    return !active || active === document.body || active === document.documentElement;
  };
  const navigable = (el) => !!el && el instanceof Element && el.matches(NAVIGABLE);
  const typing = (el) => !!el && el instanceof Element && !!el.closest('input,textarea,select,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]');

  function shown(el) {
    if (!el.isConnected || el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
    if (el.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
      const css = getComputedStyle(node);
      if (css.display === 'none' || (css.opacity !== '' && Number(css.opacity) === 0)) return false;
    }
    const css = getComputedStyle(el);
    if (css.visibility === 'hidden' || css.visibility === 'collapse') return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    if (r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) return false;
    // Under a dialog's backdrop (or anything else on top): not reachable, so not a choice.
    if (typeof document.elementFromPoint === 'function') {
      const x = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1);
      const y = Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1);
      const top = document.elementFromPoint(x, y);
      if (top && top !== el && !el.contains(top) && !top.contains(el)) return false;
    }
    return true;
  }
  const choices = () => [...document.querySelectorAll(NAVIGABLE)].filter(shown);

  function focusOn(el) {
    for (const old of document.querySelectorAll(`[${MARK}]`)) if (old !== el) old.removeAttribute(MARK);
    el.setAttribute(MARK, '');
    try { el.focus({ focusVisible: true }); } catch { el.focus(); }
  }
  function blurStale() {
    const active = document.activeElement;
    if (navigable(active) && !shown(active)) { active.removeAttribute(MARK); active.blur(); return true; }
    return false;
  }
  document.addEventListener('focusout', (event) => { if (event.target instanceof Element) event.target.removeAttribute(MARK); }, true);

  /** The button OK should land on when nothing is focused: the largest in the middle of the screen, nearest the centre. */
  function prominent() {
    const cx = innerWidth / 2, cy = innerHeight / 2;
    const reach = Math.hypot(cx, cy) || 1;
    let best = null, bestScore = 0;
    for (const el of choices()) {
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (x < innerWidth * CENTRAL || x > innerWidth * (1 - CENTRAL) || y < innerHeight * CENTRAL || y > innerHeight * (1 - CENTRAL)) continue;
      const visibleArea = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
      const score = visibleArea / (1 + Math.hypot(x - cx, y - cy) / reach);
      if (score > bestScore) { best = el; bestScore = score; }
    }
    return best;
  }

  /** The nearest visible button or link from `from` in direction [dx, dy]; null if none. */
  function neighbour(from, [dx, dy]) {
    const a = from.getBoundingClientRect();
    const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    let best = null, bestScore = Infinity;
    for (const el of choices()) {
      if (el === from) continue;
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const along = (x - ax) * dx + (y - ay) * dy;
      const across = Math.abs(dx ? y - ay : x - ax);
      // It must lie that way: past the current button's edge, not merely beside it.
      const edge = dx ? a.width / 4 : a.height / 4;
      if (along <= Math.max(1, edge)) continue;
      const score = along + across * 2;
      if (score < bestScore) { best = el; bestScore = score; }
    }
    return best;
  }

  function space(type, original) {
    const event = new KeyboardEventCtor(type, {
      key: ' ', code: 'Space', bubbles: true, cancelable: true, composed: true, repeat: original.repeat,
    });
    // Not in KeyboardEventInit everywhere: set on the event itself, so the game reads 32.
    for (const name of ['keyCode', 'which']) defineProperty(event, name, { get: () => 32, configurable: true });
    defineProperty(event, 'charCode', { get: () => 0, configurable: true });
    return event;
  }

  /** The press OK's first focus used: its repeats and its release go nowhere. */
  let swallowing = false;
  /** OK pressed as Space: its repeats and release are Space too, wherever focus went meanwhile. */
  let asSpace = false;

  window.addEventListener('keydown', (event) => {
    if (!event.isTrusted) return;
    if (isOk(event) && (swallowing || asSpace)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (asSpace) (event.target || document).dispatchEvent(space('keydown', event));
      return;
    }
    if (!plain(event)) return;
    const arrow = Object.hasOwn(ARROWS, event.key) ? ARROWS[event.key] : null;
    if (!isOk(event) && !arrow) return;
    blurStale();
    const active = document.activeElement;

    if (isOk(event)) {
      if (nothingFocused() && !event.repeat) {
        const target = prominent();
        if (target) {
          event.preventDefault();
          event.stopImmediatePropagation();
          swallowing = true;
          focusOn(target);
          return;
        }
      }
      if (okKey === 'Space' && !typing(active) && !(active instanceof Element && active.closest(ACTIVATES))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        asSpace = true;
        (event.target || document).dispatchEvent(space('keydown', event));
      }
      return;
    }

    // An arrow. Nothing focused (playing): the game's, untouched.
    if (!navigable(active) || typing(active)) return;
    timeout(() => {
      if (document.activeElement !== active || !active.isConnected) return; // the page moved focus itself
      if (event.defaultPrevented) {
        // The game took the arrow while the button kept focus: it is playing. Let OK and Space through.
        active.removeAttribute(MARK);
        active.blur();
        return;
      }
      const next = neighbour(active, arrow);
      if (next) focusOn(next);
    }, 0);
  }, true);

  window.addEventListener('keyup', (event) => {
    if (!event.isTrusted || !isOk(event)) return;
    if (swallowing) {
      swallowing = false;
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (asSpace) {
      asSpace = false;
      event.preventDefault();
      event.stopImmediatePropagation();
      (event.target || document).dispatchEvent(space('keyup', event));
    }
  }, true);

  // Leaving the window mid-press (Home, another app) must not leave OK stuck as Space or swallowed.
  window.addEventListener('blur', () => {
    if (asSpace) document.dispatchEvent(space('keyup', { repeat: false }));
    asSpace = false;
    swallowing = false;
  });

  // A start screen that hides or goes away takes its focused button with it: back to the game.
  setInterval(blurStale, 250);
})();
