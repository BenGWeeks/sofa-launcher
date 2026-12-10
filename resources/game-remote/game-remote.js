/*
 * Sofa game remote: makes browser games usable with the TV remote (arrows, OK = Return).
 * Loaded only into the browser profiles of web apps in the Games row (group = "games"), and
 * runs in the page's own world so the games see a Space key with keyCode 32.
 *
 * Rules (README "Games"):
 * - Nothing focused (the usual state while playing): arrows, OK and Space go straight to the
 *   game, untouched. The one exception is a fresh OK press on a menu screen: if a visible button
 *   (or a link that stays in the game) sits in the middle of the screen, not a corner or header
 *   button, OK focuses the most prominent one (buttons first; the largest, nearest the centre)
 *   instead, so a start screen nobody focused can be used.
 * - A button or link focused: OK clicks it (the browser's own Enter). Arrows the page handles
 *   itself (it moves focus) are left to it; otherwise they move focus to the nearest visible
 *   button or link that way.
 * - Handing back to the game. Only focus this helper gave (never the page's own) is let go:
 *   - when the focused button is hidden or removed (a start screen that went away);
 *   - when the game takes an arrow while it stays focused (the game prevents the arrow's default
 *     and focus stays put): the game is playing. That button is then not picked by OK again until
 *     the set of buttons in the middle of the screen changes (a new screen), so OK is not taken
 *     from the game twice.
 * - menuHelper = false (per app): none of the above; only okKey.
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
  const menus = !(settings && settings.menuHelper === false);

  // Taken at document_start, before the page's own scripts normally run. A page can still patch
  // prototypes and globals; this only avoids the common cases, it is not a security boundary.
  const KeyboardEventCtor = window.KeyboardEvent;
  const defineProperty = Object.defineProperty;
  const timeout = window.setTimeout.bind(window);

  const BUTTONS = 'button,[role="button"],input[type="button"],input[type="submit"],input[type="reset"]';
  const NAVIGABLE = `${BUTTONS},a[href]`;
  // OK activates these itself (or types into them): never turned into Space there.
  const ACTIVATES = 'button,a[href],input,select,textarea,summary,[role="button"],[role="link"],[role="menuitem"],[role="option"],[role="tab"],[role="checkbox"],[role="radio"],[role="switch"],[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]';
  // Where the arrows and OK type or choose: never navigated away from. Button-type inputs are buttons.
  const TYPING = 'input:not([type="button"]):not([type="submit"]):not([type="reset"]),textarea,select,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]';
  const MARK = 'data-sofa-game-focus';
  const ARROWS = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  /** OK's first-press focus only looks at buttons whose centre is in this middle part of the screen. */
  const CENTRAL = 0.15;

  const isOk = (event) => event.key === 'Enter' || event.code === 'Enter' || event.code === 'NumpadEnter';
  const plain = (event) => !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && !event.isComposing;
  const nothingFocused = () => {
    const active = document.activeElement;
    return !active || active === document.body || active === document.documentElement;
  };
  const typing = (el) => !!el && el instanceof Element && !!el.closest(TYPING);

  /** The link opens in another window or tab: any named target but _self, _parent or _top (its own, or the page's <base target>). */
  function opensElsewhere(el) {
    const own = el.hasAttribute('target') ? el.getAttribute('target') : document.querySelector('base[target]')?.getAttribute('target');
    const target = (own || '').trim().toLowerCase();
    return target !== '' && target !== '_self' && target !== '_parent' && target !== '_top';
  }
  /**
   * A link that would take the game away: to another web site (http or https, another origin), or
   * into a new window. Never a destination for OK or the arrows. A javascript: or #fragment link
   * stays in the game.
   */
  function leaves(el) {
    if (el.localName !== 'a') return false;
    if (opensElsewhere(el)) return true;
    let url;
    try { url = new URL(el.getAttribute('href'), location.href); } catch { return false; }
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== location.origin;
  }
  /** A button or link to move on from with the arrows (whatever focused it, even a link that leaves). */
  const navigable = (el) => !!el && el instanceof Element && el.matches(NAVIGABLE);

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
  const choices = () => [...document.querySelectorAll(NAVIGABLE)].filter((el) => !leaves(el) && shown(el));

  /**
   * Buttons the game took the keys back from: not OK's first choice again until the screen
   * changes, that is until the set of buttons in the middle of the screen is no longer the one
   * there was then (one hidden, removed or added).
   */
  const takenBack = new Set();
  let takenBackScreen = new Set();

  function focusOn(el) {
    for (const old of document.querySelectorAll(`[${MARK}]`)) if (old !== el) old.removeAttribute(MARK);
    el.setAttribute(MARK, '');
    try { el.focus({ focusVisible: true }); } catch { el.focus(); }
  }
  /** Let go of focus this helper gave; a page's own focus is the page's business. */
  function handBack(el) {
    el.removeAttribute(MARK);
    el.blur();
  }
  const ours = (el) => el instanceof Element && el.hasAttribute(MARK);
  function blurStale() {
    const active = document.activeElement;
    if (ours(active) && !shown(active)) { handBack(active); return true; }
    return false;
  }

  /** The buttons and links whose centre is in the middle of the screen. */
  function central() {
    return choices().filter((el) => {
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      return x >= innerWidth * CENTRAL && x <= innerWidth * (1 - CENTRAL) && y >= innerHeight * CENTRAL && y <= innerHeight * (1 - CENTRAL);
    });
  }
  /** The game took the keys back from `el`: remember it, and the screen it was on. */
  function takeBack(el) {
    takenBack.add(el);
    takenBackScreen = new Set(central());
  }

  /** The button OK should land on when nothing is focused: in the middle of the screen, buttons before links, the largest nearest the centre. */
  function prominent() {
    const cx = innerWidth / 2, cy = innerHeight / 2;
    const reach = Math.hypot(cx, cy) || 1;
    const middle = central();
    if (takenBack.size && (middle.length !== takenBackScreen.size || middle.some((el) => !takenBackScreen.has(el)))) takenBack.clear(); // a new screen
    let best = null, bestScore = 0, bestButton = false;
    for (const el of middle) {
      if (takenBack.has(el)) continue;
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const button = el.matches(BUTTONS);
      const visibleArea = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
      const score = visibleArea / (1 + Math.hypot(x - cx, y - cy) / reach);
      if (bestButton && !button) continue;
      if ((button && !bestButton) || score > bestScore) { best = el; bestScore = score; bestButton = button; }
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

  function space(type, repeat) {
    const event = new KeyboardEventCtor(type, {
      key: ' ', code: 'Space', bubbles: true, cancelable: true, composed: true, repeat,
    });
    // Not in KeyboardEventInit everywhere: set on the event itself, so the game reads 32.
    for (const name of ['keyCode', 'which']) defineProperty(event, name, { get: () => 32, configurable: true });
    defineProperty(event, 'charCode', { get: () => (type === 'keypress' ? 32 : 0), configurable: true });
    return event;
  }
  /** Space down as a keyboard sends it: keydown, then keypress unless the keydown was cancelled. */
  function spaceDown(target, repeat) {
    const down = space('keydown', repeat);
    target.dispatchEvent(down);
    if (!down.defaultPrevented) target.dispatchEvent(space('keypress', repeat));
  }

  /** The press OK's first focus used: its repeats and its release go nowhere. */
  let swallowing = false;
  /** OK pressed as Space: its repeats and release are Space too, wherever focus went meanwhile. */
  let asSpace = false;
  function releaseSpace() {
    if (asSpace) document.dispatchEvent(space('keyup', false));
    asSpace = false;
    swallowing = false;
  }

  window.addEventListener('keydown', (event) => {
    if (!event.isTrusted) return;
    // A fresh press while one is still "held": its release was missed (focus left mid-press).
    if (isOk(event) && !event.repeat) releaseSpace();
    if (isOk(event) && (swallowing || asSpace)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (asSpace) spaceDown(event.target || document, event.repeat);
      return;
    }
    if (!plain(event)) return;
    const arrow = Object.hasOwn(ARROWS, event.key) ? ARROWS[event.key] : null;
    if (!isOk(event) && !arrow) return;
    if (menus) blurStale();
    const active = document.activeElement;

    if (isOk(event)) {
      if (menus && nothingFocused() && !event.repeat) {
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
        spaceDown(event.target || document, event.repeat);
      }
      return;
    }

    // An arrow. Nothing focused (playing): the game's, untouched.
    if (!menus || !navigable(active) || typing(active)) return;
    timeout(() => {
      if (document.activeElement !== active || !active.isConnected) return; // the page moved focus itself
      if (event.defaultPrevented) {
        // The game took the arrow while our button kept focus: it is playing. Hand OK and Space
        // back, and don't take OK for this button again while it stays on screen.
        if (ours(active)) { handBack(active); takeBack(active); }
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
      (event.target || document).dispatchEvent(space('keyup', false));
    }
  }, true);

  // Leaving the window mid-press (Home, another app) must not leave OK stuck as Space or swallowed.
  window.addEventListener('blur', releaseSpace);

  if (!menus) return;
  const style = document.createElement('style');
  style.id = 'sofa-game-remote';
  style.textContent = [
    `[${MARK}]:focus`,
    `:is(${NAVIGABLE}):focus-visible`,
  ].join(',') + '{outline:5px solid #9DFF0A!important;outline-offset:4px!important;box-shadow:0 0 0 9px rgba(0,0,0,.55),0 0 24px 6px #9DFF0A!important}';
  (document.head || document.documentElement).append(style);
  // Unmark only when focus really moved on. The browser also sends focusout when the whole window
  // loses the keyboard (Home in front), while the button stays the focused one: it is still ours.
  document.addEventListener('focusout', (event) => {
    const el = event.target;
    if (el instanceof Element) timeout(() => { if (document.activeElement !== el) el.removeAttribute(MARK); }, 0);
  }, true);
  // A start screen that hides or goes away takes its focused button with it: back to the game.
  setInterval(blurStale, 250);
})();
