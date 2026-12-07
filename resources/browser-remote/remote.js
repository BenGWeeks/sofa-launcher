/* Runs only in Sofa's separate browser profiles, with no extension API permissions. */
(() => {
  if (window !== window.top || document.getElementById('sofa-remote-focus')) return;
  const style = document.createElement('style');
  style.textContent = 'html[data-sofa-remote-keys],html[data-sofa-remote-keys] *{cursor:none!important}[data-sofa-menu-closed]{visibility:hidden!important;opacity:0!important;pointer-events:none!important}[data-sofa-menu-open]{visibility:visible!important;opacity:1!important;pointer-events:auto!important}';
  // TV users scroll with arrows/CH or the mouse; desktop scrollbars cover video.
  if (location.hostname.endsWith('netflix.com') || location.hostname.endsWith('primevideo.com')) {
    style.textContent += 'html,body{scrollbar-width:none!important}::-webkit-scrollbar{display:none!important}';
  }
  const ring = document.createElement('div');
  ring.id = 'sofa-remote-focus';
  ring.setAttribute('aria-hidden', 'true');
  Object.assign(ring.style, { position: 'fixed', pointerEvents: 'none', zIndex: '2147483647', border: '4px solid #9DFF0A', outline: '2px solid white', borderRadius: '8px', boxShadow: '0 0 16px #9DFF0A', boxSizing: 'border-box', display: 'none' });
  document.documentElement.append(style, ring);
  let selected = null;
  let frame = 0;
  const selector = 'a[href],button,input,textarea,select,[role="button"],[role="tab"],[role="menuitem"],[role="option"],[tabindex]';
  const prime = location.hostname.endsWith('primevideo.com');
  const fountain = location.hostname === 'fountain.fm';
  const tidal = ['tidal.com', 'listen.tidal.com'].includes(location.hostname);
  const netflix = location.hostname.endsWith('netflix.com');
  // Netflix: one target per profile tile / title card (ring drawn round the whole tile), never the logo.
  const nfProfiles = '.choose-profile li,.profile-gate-container li.profile,[data-uia="profile-choices"] li';
  const nfCards = nfProfiles + ',.slider-item,.title-card';
  const nfSkip = '.logo,.nfLogo,[data-uia="netflix-logo"],[aria-label="Netflix"]';
  const nfHero = '.billboard-row,.billboard,[data-uia*="billboard"]';
  const nfPlay = 'a.playLink,[data-uia*="play-button"],[data-uia*="resume"]';
  const nfClose = '[data-uia*="closebtn"],[data-uia*="close-button"],[aria-label^="close" i]';
  const nfControls = 'a[href],button,input,textarea,select,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="option"],[role="checkbox"],[role="radio"],[role="switch"]';
  const nfBadge = '[class*="maturity" i],[data-uia*="maturity"],[class*="badge" i]';
  // Title details: the episode / more-like-this cards, and the links that are not controls. The
  // maturity badge is a link (to "#about") wrapped round the graphic, as are the "more" links.
  const nfTitleCard = '[data-uia="titleCard--container"],.titleCard--container';
  const nfBadgeInside = '[data-uia*="maturity"],[data-maturity-graphic],[class*="maturity" i],[class*="feature-badge" i]';
  const nfTag = '[data-uia^="tag-"] a,[data-uia*="previewModal--tags"] a,.previewModal--tags a';
  // "Who's watching?": found by its heading, or by profile-ish hooks on a page with no browse rows.
  const nfWho = /^who['\u2019\u02bc`]?s watching\s*\??$/i;
  const nfGateHint = nfProfiles + ',[data-uia*="profile" i],.profile-icon,.profile-link,a[href*="ProfilesGate"],a[href*="/browse?profile"]';
  const nfBrowse = '.slider-item,.title-card,.lolomoRow,.billboard,[data-uia*="billboard"]';
  if (netflix) {
    // The parked (hidden) mouse must not keep Netflix's own hover box on a tile while the ring is elsewhere.
    style.textContent += ['.choose-profile a', '.profile-gate-container a', '.slider-item', '.slider-item *'].map(s => `html[data-sofa-remote-keys] ${s}`).join(',') + '{pointer-events:none!important}';
  }
  let subtitleBusy = false;
  let lastSubtitle = '';
  async function subtitles() {
    if (subtitleBusy || !location.hostname.endsWith('netflix.com') || !/\/watch\//.test(location.pathname)) return;
    const menu = document.querySelector('[data-uia="control-audio-subtitle"]');
    if (!menu) return;
    subtitleBusy = true;
    try {
      menu.click();
      for (let attempt = 0; attempt < 10; attempt++) {
        const items = [...document.querySelectorAll('[data-uia^="subtitle-item-"]')].filter(visible);
        if (items.length) {
          const off = items.find(item => item.textContent.trim().toLowerCase() === 'off' || /-off$/i.test(item.dataset.uia));
          const selected = items.find(item => item.getAttribute('aria-checked') === 'true' || item.getAttribute('aria-selected') === 'true' || item.querySelector('[data-uia="track-selected"],svg') || /(?:^|\s)selected(?:\s|$)/.test(item.className));
          const showing = selected ? selected !== off : Boolean(document.querySelector('.player-timedtext')?.textContent.trim());
          if (showing && selected) lastSubtitle = selected.dataset.uia;
          const target = showing ? off : items.find(item => item !== off && item.dataset.uia === lastSubtitle) || items.find(item => item !== off && /english/i.test(item.textContent)) || items.find(item => item !== off);
          if (target) target.click();
          if (items.some(visible)) menu.click();
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    } finally { subtitleBusy = false; }
  }
  function editable(el) { return el?.closest('input,textarea,select,[contenteditable="true"],video,audio'); }
  function player() { return /\/(watch|video\/watch)\//.test(location.pathname) || document.fullscreenElement?.querySelector('video'); }
  function visible(el) {
    if (el.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"]') || el.disabled) return false;
    const rect = el.getBoundingClientRect();
    const css = getComputedStyle(el);
    return rect.width > 6 && rect.height > 6 && css.visibility === 'visible' && css.display !== 'none' && Number(css.opacity) > 0;
  }
  function nfCard(el) {
    let item = el.closest(nfCards);
    for (let outer; item && (outer = item.parentElement?.closest(nfCards)); item = outer);
    return item;
  }
  function card(el) {
    if (netflix) return nfTiles.get(el) || nfCard(el);
    if (prime) return el.closest('article[data-testid="card"]');
    if (tidal && el.closest('main')) {
      const item = el.closest('[role="presentation"][data-test]');
      if (item && /-card-/.test(item.dataset.test)) return item;
      return el.closest('[data-test="shortcut-list"] > div');
    }
    return null;
  }
  function candidates() {
    const dialogs = Array.from(document.querySelectorAll('dialog,[role="dialog"],[aria-modal="true"],[role="menu"],[role="listbox"]')).filter(visible);
    if (netflix) {
      const modal = nfModal();
      const scope = modal || dialogs.filter(el => el.matches('[role="menu"],[role="listbox"]')).at(-1);
      nfTiles = new Map();
      return scope ? nfCandidates(scope, Boolean(modal)) : nfPage().items;
    }
    const scope = dialogs.at(-1) || document;
    const cards = prime ? Array.from(scope.querySelectorAll('article[data-testid="card"]')) : tidal ? Array.from(scope.querySelectorAll('main [role="presentation"][data-test],main [data-test="shortcut-list"] > div')).filter(el => /-card-/.test(el.dataset.test || '') || el.parentElement?.dataset.test === 'shortcut-list') : [];
    const targets = Array.from(scope.querySelectorAll(selector)).filter(el => {
      if (!visible(el) || (el.getAttribute('tabindex') === '-1' && !el.matches('[role="menuitem"],[role="option"]'))) return false;
      // Prime cards contain hover controls and duplicate links. Select one title
      // per card; OK opens its details instead of getting trapped inside a card.
      if (card(el)) return false;
      const r = el.getBoundingClientRect();
      if (r.width > innerWidth * .7 && r.height > innerHeight * .4) return false;
      const x = Math.min(innerWidth - 1, Math.max(1, r.x + r.width / 2));
      const y = r.y + r.height / 2;
      if (y > 0 && y < innerHeight && r.right > 0 && r.left < innerWidth) {
        const top = document.elementFromPoint(x, y);
        if (top && !el.contains(top) && !top.contains(el)) return false;
      }
      return true;
    });
    for (const item of cards) {
      const link = item.querySelector(prime ? 'a[href*="/detail/"]' : 'a[href]');
      if (link && visible(link)) targets.push(link);
    }
    return targets;
  }
  // ---- Netflix -------------------------------------------------------------------------------
  // Title details (and any other modal) own navigation while open. Menus are not modals here.
  // Netflix's live title details ("previewModal") may carry no dialog role on anything that has a
  // size, so a modal is also anything modal-named that is positioned, large and on top.
  const nfLoose = '[data-uia*="previewModal--container"],[class*="modal" i]';
  // The part of an element inside the window, and whether the element is what shows at its middle.
  function nfShown(el) {
    const r = el.getBoundingClientRect();
    const left = Math.max(0, r.left), top = Math.max(0, r.top);
    const width = Math.min(innerWidth, r.right) - left, height = Math.min(innerHeight, r.bottom) - top;
    if (width <= 0 || height <= 0) return null;
    const hit = document.elementFromPoint(left + width / 2, top + height / 2);
    return { area: width * height, onTop: Boolean(hit && el.contains(hit)) };
  }
  function nfOverlay(el) {
    if (el === document.body || el === document.documentElement || !visible(el) || !['fixed', 'absolute'].includes(getComputedStyle(el).position)) return false;
    const shown = nfShown(el);
    return Boolean(shown && shown.onTop && shown.area > innerWidth * innerHeight * .3);
  }
  function nfModal() {
    const strict = Array.from(document.querySelectorAll('dialog,[role="dialog"],[aria-modal="true"]')).filter(el => visible(el) && !el.matches('[role="menu"],[role="listbox"]')).at(-1) || null;
    let loose = Array.from(document.querySelectorAll(nfLoose)).filter(nfOverlay).at(-1) || null;
    // The outermost such container: an inner "modal-…" pane must not narrow the scope.
    for (let outer = loose?.parentElement; outer; outer = outer.parentElement) if (outer.matches(nfLoose) && nfOverlay(outer)) loose = outer;
    if (!strict || !loose || strict.contains(loose) || loose.contains(strict)) return strict || loose;
    return nfShown(strict)?.onTop ? strict : loose;
  }
  function nfLink(item) {
    for (const s of ['a.profile-link', 'a.slider-refocus', 'a[href*="/watch/"]', 'a[href*="/title/"]', 'a[href]', '[role="link"]', '[role="button"]', 'button']) {
      const link = Array.from(item.querySelectorAll(s)).find(visible);
      if (link) return link;
    }
    return null;
  }
  function nfCandidates(scope, modal = false) {
    // On screen horizontally (sliders keep off-screen pages in the DOM), not page-sized, not covered.
    const reachable = box => {
      const r = box.getBoundingClientRect();
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      if (x <= 0 || x >= innerWidth || (r.width > innerWidth * .7 && r.height > innerHeight * .4)) return false;
      if (y > 0 && y < innerHeight) {
        const top = document.elementFromPoint(x, y);
        // Inside a modal only what lies behind it is out of reach: its own overlays (gradients,
        // the preview video) sit over buttons that still take OK.
        if (top && (modal ? !scope.contains(top) : !box.contains(top) && !top.contains(box))) return false;
      }
      return true;
    };
    // In a modal only real controls count: a maturity badge, "HD" or an audio icon is not a target
    // even when Netflix makes it focusable.
    // A card is one target, and one Netflix has collapsed away (tabindex="-1") is none, buttons and all.
    const aside = el => !el.matches(nfTitleCard) && (el.closest(nfBadge) || el.closest(nfTitleCard) || (el.matches('a,[role="link"]') && (el.querySelector(nfBadgeInside) || /#about$/.test(el.getAttribute('href') || ''))));
    const control = el => !modal || (!aside(el) && (el.matches(nfControls) || Number(el.getAttribute('tabindex')) >= 0));
    // tabindex="-1" links count: if Netflix renames its card classes, title links must stay reachable.
    const eligible = el => visible(el) && !el.closest(nfSkip) && !nfLogo(el) && control(el) && (el.getAttribute('tabindex') !== '-1' || el.matches('a[href],[role="link"],[role="menuitem"],[role="option"]'));
    const targets = Array.from(scope.querySelectorAll(selector + ',[role="link"]')).filter(el => {
      if (!eligible(el) || nfCard(el)) return false;
      // Play is a button inside a link: one target, the outer one.
      const outer = el.parentElement?.closest('a[href],button,[role="button"],[role="link"]');
      if (outer && scope.contains(outer) && eligible(outer)) return false;
      return reachable(el);
    });
    for (const item of scope.querySelectorAll(nfCards)) {
      if (item.parentElement?.closest(nfCards)) continue;
      const link = nfLink(item);
      if (link && !link.closest(nfSkip) && reachable(item)) targets.push(link);
    }
    return targets;
  }
  // The logo is never a target, whatever it is called: a link at the top of the window that says
  // "logo"/"Netflix" on itself or its picture, or a picture-only link to the home page.
  function nfLogo(el) {
    if (!el.matches('a,[role="link"]') || el.getBoundingClientRect().top > innerHeight * .15) return false;
    const pic = el.querySelector('svg,img');
    const said = [el, pic].filter(Boolean).map(n => ['class', 'aria-label', 'data-uia', 'alt', 'title'].map(a => n.getAttribute(a) || '').join(' ')).join(' ') + ' ' + (pic?.querySelector('title')?.textContent || '');
    if (/logo|netflix/i.test(said)) return true;
    const path = (el.getAttribute('href') || '').replace(/^https?:\/\/[^/]+/, '').replace(/[?#].*$/, '');
    return Boolean(pic) && !el.textContent.replace(pic.textContent, '').trim() && ['/', '/browse'].includes(path);
  }
  // ---- "Who's watching?" ----
  // Netflix's class names there are not known to us, so the chooser is read from what shows: the
  // heading, then the large square tiles under it (the profiles), then whatever sits below those
  // (Manage Profiles, Done). Nothing above the tiles is a target.
  let nfTiles = new Map();   // profile target -> the tile the ring is drawn round
  function nfHeading() {
    const named = el => nfWho.test(el.textContent.trim()) && visible(el);
    const heading = Array.from(document.querySelectorAll('h1,h2,h3,[role="heading"]')).find(named);
    if (heading || !document.body || document.querySelector(nfBrowse)) return heading || null;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) if (nfWho.test(node.nodeValue.trim()) && visible(node.parentElement)) return node.parentElement;
    return null;
  }
  // Cheap: is this page worth measuring as a profile chooser? Returns the heading, true or null.
  function nfHinted() { return nfHeading() || (!document.querySelector(nfBrowse) && Boolean(document.querySelector(nfGateHint))) || null; }
  // The page's targets, and the profile chooser (an element that stands for it) when it is one.
  function nfPage() {
    nfTiles = new Map();
    const all = nfCandidates(document);
    const hint = nfHinted();
    if (!hint) return { items: all, gate: null };
    const heading = hint === true ? null : hint;
    const floor = heading ? heading.getBoundingClientRect().bottom - 4 : innerHeight * .15;
    const square = el => { const b = el.getBoundingClientRect(); return b.top >= floor && b.width >= 80 && b.height >= 80 && b.width <= innerWidth * .35 && b.height >= b.width * .75 && b.height <= b.width * 1.8; };
    const tiles = new Map();
    for (const el of all) {
      const own = el.closest(nfProfiles);
      if (!heading && !own && !el.matches(nfGateHint) && !el.querySelector(nfGateHint) && !el.closest(nfGateHint)) continue;
      // The tile is the largest square box that holds this target and no other (picture and name).
      let tile = own || (square(el) ? el : null);
      for (let outer = el.parentElement; !own && outer && outer !== document.body && !outer.contains(heading); outer = outer.parentElement) {
        if (all.some(other => other !== el && outer.contains(other))) break;
        if (square(outer)) tile = outer;
      }
      if (tile && tile.getBoundingClientRect().top >= floor) tiles.set(el, tile);
    }
    if (!tiles.size) return { items: all, gate: null };
    const top = Math.min(...Array.from(tiles.values(), tile => tile.getBoundingClientRect().top));
    nfTiles = tiles;
    return { items: all.filter(el => tiles.has(el) || el.getBoundingClientRect().top >= top), gate: heading || tiles.values().next().value.parentElement };
  }
  const nfIsPlay = el => el.matches(nfPlay) || Boolean(el.querySelector(nfPlay));
  const nfName = el => (el.getAttribute('aria-label') || el.textContent || '').trim();
  // A modal's main button: Resume (carry on where you left off) before Play, by hook or by name.
  function nfMain(items) {
    return items.find(el => /^(resume|continue)/i.test(nfName(el)) || el.matches('[data-uia*="resume"]') || el.querySelector('[data-uia*="resume"]'))
      || items.find(nfIsPlay)
      || items.find(el => /^(play|watch)/i.test(nfName(el)))
      || items.find(el => el.matches('button,[role="button"]') && !el.matches(nfClose))
      || null;
  }
  const nfIsProfile = el => nfTiles.has(el);
  // Where selection starts: a modal's Play/Resume, the profile last chosen (else the first), or
  // the first thing in view.
  function nfDefault(items) {
    if (nfModal()) { const main = nfMain(items); if (main) return main; }
    const profiles = items.filter(nfIsProfile);
    if (profiles.length) {
      let last = '';
      try { last = localStorage.getItem('sofa-remote-profile') || ''; } catch { /* storage blocked */ }
      return profiles.find(el => last && card(el).textContent.trim() === last) || profiles[0];
    }
    return items.find(el => { const r = el.getBoundingClientRect(); return r.bottom > 60 && r.top < innerHeight; }) || items[0];
  }
  let nfScope = null;    // the modal navigation was last scoped to
  let nfOrigin = null;   // what was selected when it opened: selection returns there when it closes
  let nfAuto = null;     // a selection we made ourselves (may be bettered while the page still renders)
  let nfGate = null;     // the profile chooser we already picked a profile on
  let nfBack = null;     // the last vertical move, so the opposite key retraces it
  let nfSeen = null;     // the profile chooser last seen, picked on or not
  let nfTimer = 0, nfTries = 0;   // retries are capped per dialog/chooser: no rescan on every mutation
  const nfKeys = () => document.documentElement.hasAttribute('data-sofa-remote-keys');
  function nfClear() { selected = null; ring.style.display = 'none'; }
  function nfSync() {
    if (player()) return;
    let pending = false;
    const modal = nfModal();
    // A focused text field (login, search, a PIN dialog) is the viewer's: never select over or blur it.
    const typing = Boolean(editable(document.activeElement));
    if (modal !== nfScope) nfTries = 0;
    if (modal) {
      if (!nfScope && selected && !modal.contains(selected)) nfOrigin = selected;
      if (selected && !modal.contains(selected)) { nfClear(); nfAuto = null; }
      if ((!selected || selected === nfAuto) && nfKeys() && !typing && nfTries < 20) {
        const items = candidates();
        const target = items.length ? nfDefault(items) : null;
        if (target && target !== selected) { nfAuto = target; nfBack = null; select(target, false); }
        pending = !target || !(nfIsPlay(target) || /^(resume|continue|play|watch)/i.test(nfName(target)));   // Play/Resume may render after the dialog does
        // The modal animates into place: measure the ring (and look for Play/Resume) again once it has.
        if (modal !== nfScope) for (const ms of [300, 600]) setTimeout(() => { nfSync(); schedule(); }, ms);
      }
    } else if (nfScope) {
      if (nfKeys() && !typing && nfOrigin?.isConnected && candidates().includes(nfOrigin)) select(nfOrigin, false);
      nfOrigin = null; nfAuto = null; nfBack = null;
    }
    nfScope = modal;
    const gate = modal || !nfHinted() ? null : nfPage().gate;
    if (gate !== nfSeen) { nfSeen = gate; nfTries = 0; }
    if (gate && gate !== nfGate) {
      // OK must work on "Who's watching?" straight away, before any arrow was pressed.
      const target = selected || typing ? null : nfDefault(candidates().filter(nfIsProfile));
      if (target) { document.documentElement.setAttribute('data-sofa-remote-keys', ''); nfAuto = target; select(target, false); }
      if (selected || nfTries >= 20) nfGate = gate; else pending = true;
    } else if (!gate) nfGate = null;
    if (pending) { nfTries++; nfQueue(); }
  }
  // A modal still scaling in is too small to be one when the mutation fires: look again once the page is quiet.
  let nfQuiet = 0;
  function nfSettle() { clearTimeout(nfQuiet); nfQuiet = setTimeout(() => { nfSync(); schedule(); }, 450); }
  function nfQueue() { if (!nfTimer) nfTimer = setTimeout(() => { nfTimer = 0; nfSync(); }, 150); }
  function nfMove(key) {
    nfSync();
    const items = candidates();
    if (!items.length) return;
    nfAuto = null;
    // A focused text field is not "selected" (focusin clears that); Up/Down still leave from it.
    const current = items.includes(selected) ? selected : editable(document.activeElement) && items.includes(document.activeElement) ? document.activeElement : null;
    if (!current) { nfBack = null; select(nfDefault(items)); return; }
    const box = el => (card(el) || el).getBoundingClientRect();
    const r = box(current);
    const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
    const forward = key === 'ArrowRight' || key === 'ArrowDown';
    const along = b => horizontal ? b.x + b.width / 2 - r.x - r.width / 2 : b.y + b.height / 2 - r.y - r.height / 2;
    const ahead = b => forward ? along(b) > 4 : along(b) < -4;
    // Any Left/Right, even one that goes nowhere, ends the trail a retrace follows.
    if (horizontal) nfBack = null;
    // Back the way we came: nav -> Play -> Up returns to that nav item, not the nearest one. Not on
    // the profile chooser: Up from Manage Profiles goes to the profile above it, not the last one.
    if (!horizontal && !nfTiles.size && nfBack && nfBack.to === current && nfBack.key !== key && items.includes(nfBack.from) && ahead(box(nfBack.from))) {
      const from = nfBack.from;
      nfBack = { from: current, to: from, key };
      select(from); return;
    }
    let best = null, bestScore = Infinity;
    // Same row/column first; otherwise the nearest inside a cone in that direction. Left/Right never
    // leave for a distant band; Up/Down fall back to anything ahead.
    // In title details the cast/genre links come last: reached only when no control or card lies
    // that way (Down from Play goes to the first episode or card, not to a name beside the synopsis).
    const tag = el => Boolean(nfScope) && el.matches(nfTag);
    const main = items.filter(el => !tag(el));
    const pools = main.length === items.length || (horizontal && !tag(current)) ? [main] : [main, items];
    for (const [pool, cone] of pools.flatMap(pool => (horizontal ? [true] : [true, false]).map(cone => [pool, cone]))) {
      for (const el of pool) {
        if (el === current) continue;
        const b = box(el);
        if (!ahead(b)) continue;
        const cross = horizontal ? Math.abs(b.y + b.height / 2 - r.y - r.height / 2) : Math.abs(b.x + b.width / 2 - r.x - r.width / 2);
        const overlap = horizontal ? Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top) : Math.min(r.right, b.right) - Math.max(r.left, b.left);
        // On the profile chooser Left/Right stay in their row: nothing is beside Manage Profiles.
        if (overlap <= 0 && cone && (cross > Math.abs(along(b)) * 2.5 || (horizontal && (nfTiles.size || cross > Math.max(r.height, b.height) * 2)))) continue;
        const score = Math.abs(along(b)) + cross * 2 + (overlap <= 0 ? 1000 : 0);
        if (score < bestScore) { bestScore = score; best = el; }
      }
      if (best) break;
    }
    if (!best) return;
    // Entering the hero from another band lands on Play, whichever button is nearer.
    if (!horizontal && best.closest(nfHero) && !current.closest(nfHero)) best = items.find(el => el.closest(nfHero) && nfIsPlay(el)) || best;
    nfBack = horizontal ? null : { from: current, to: best, key };
    select(best);
  }
  function nfEnter(e) {
    nfSync();
    const items = candidates();
    if (selected && items.includes(selected)) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.repeat) return;
      if (nfIsProfile(selected)) { try { localStorage.setItem('sofa-remote-profile', card(selected).textContent.trim()); } catch { /* storage blocked */ } }
      selected.click();
      nfQueue();
    } else if (nfScope && items.length) {
      // A dialog is open and nothing in it is selected: OK must not reach what is behind it.
      e.preventDefault(); e.stopImmediatePropagation();
      document.documentElement.setAttribute('data-sofa-remote-keys', '');
      select(nfDefault(items), false);
    }
  }
  function paint() {
    frame = 0;
    if (!selected?.isConnected || !visible(selected)) { ring.style.display = 'none'; return; }
    const r = (card(selected) || selected).getBoundingClientRect();
    Object.assign(ring.style, { display: 'block', left: `${r.left - 3}px`, top: `${r.top - 3}px`, width: `${r.width + 6}px`, height: `${r.height + 6}px` });
  }
  function schedule() { if (!frame) frame = requestAnimationFrame(paint); }
  function select(el, scroll = true) {
    selected = el;
    if (netflix) {
      // Selection is tracked, not focused: a focused link shows the browser's URL bubble and
      // Netflix's own focus box next to the ring. OK clicks the selection itself. Text fields are
      // the exception: they must take focus to be typed in (login, search, PIN).
      const active = document.activeElement;
      if (editable(el)) el.focus({ preventScroll: true });
      else if (active && active !== document.body) active.blur();
      const r = (card(el) || el).getBoundingClientRect();
      if (scroll && (r.top < 90 || r.bottom > innerHeight - 20)) (card(el) || el).scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      schedule(); return;
    }
    if (!el.hasAttribute('tabindex') && !el.matches('a,button,input,textarea,select')) el.setAttribute('tabindex', '-1');
    el.focus({ preventScroll: true });
    // TIDAL's fixed footer covers the bottom of its scroll viewport. Center
    // content cards so they stay visible and remain eligible on the next key.
    (card(el) || el).scrollIntoView({ block: tidal && el.closest('main') ? 'center' : 'nearest', inline: 'nearest', behavior: 'instant' });
    schedule();
  }
  function move(key) {
    const items = candidates();
    if (!items.length) return;
    const current = items.includes(selected) ? selected : editable(document.activeElement) && items.includes(document.activeElement) ? document.activeElement : null;
    if (!current) {
      const inView = items.filter(el => { const r = el.getBoundingClientRect(); return r.bottom > 60 && r.top < innerHeight && r.right > 0 && r.left < innerWidth; });
      const firstCard = key === 'ArrowDown' && inView.find(el => card(el) || (fountain && el.matches('a[href^="/episode/"],a[href^="/podcast/"]')));
      select(firstCard || inView[0] || items[0]); return;
    }
    const r = (card(current) || current).getBoundingClientRect();
    const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
    const forward = key === 'ArrowRight' || key === 'ArrowDown';
    let best = null, bestScore = Infinity;
    const mainItems = tidal && !horizontal && current.closest('main') ? items.filter(el => {
      if (!el.closest('main')) return false;
      const b = (card(el) || el).getBoundingClientRect();
      return forward ? b.y + b.height / 2 > r.y + r.height / 2 + 4 : b.y + b.height / 2 < r.y + r.height / 2 - 4;
    }) : [];
    for (const el of mainItems.length ? mainItems : items) {
      if (el === current) continue;
      const b = (card(el) || el).getBoundingClientRect();
      const along = horizontal ? b.x + b.width / 2 - r.x - r.width / 2 : b.y + b.height / 2 - r.y - r.height / 2;
      if (forward ? along <= 4 : along >= -4) continue;
      const cross = horizontal ? Math.abs(b.y + b.height / 2 - r.y - r.height / 2) : Math.abs(b.x + b.width / 2 - r.x - r.width / 2);
      const overlap = horizontal ? Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top) : Math.min(r.right, b.right) - Math.max(r.left, b.left);
      const score = Math.abs(along) + cross * 2 + (overlap <= 0 ? 1000 : 0);
      if (score < bestScore) { bestScore = score; best = el; }
    }
    if (best) select(best);
  }
  function collectionMenu() { return document.querySelector('[data-test="sidebar-collection-menu"]')?.parentElement.querySelector('[role="menu"]'); }
  function openCollection() {
    if (!tidal || selected?.dataset.test !== 'sidebar-collection-menu') return false;
    const menu = collectionMenu();
    if (!menu) return false;
    delete menu.dataset.sofaMenuClosed;
    menu.dataset.sofaMenuOpen = '';
    const first = [...menu.querySelectorAll(selector)].find(visible);
    if (first) select(first);
    return true;
  }
  function dismissTidalMenu() {
    if (!tidal) return false;
    const menu = [...document.querySelectorAll('[role="menu"],[role="listbox"]')].filter(visible).at(-1);
    if (!menu) return false;
    // Collection is a CSS hover menu: native Escape does not dismiss it while
    // the mouse is parked over its trigger. Own its open state for remote use.
    if (menu === collectionMenu()) {
      delete menu.dataset.sofaMenuOpen;
      menu.dataset.sofaMenuClosed = '';
      const trigger = document.querySelector('[data-test="sidebar-collection-menu"]');
      if (trigger) select(trigger);
    } else document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', code:'Escape', bubbles:true, cancelable:true }));
    return true;
  }
  // Sofa sends Ctrl+Shift+F7 just before Home covers the window, or to hold playback for a moment
  // (hotkeys.pause): pause whatever plays, never resume. The site's own pause button first, so its
  // controls stay in step; then the media elements directly, in case the button was missing or
  // ignored. What was stopped is remembered for Ctrl+Shift+F6, and the outcome goes in the window
  // title for a moment, which Sofa reads: "[sofa:paused-…]" or "[sofa:idle-…]" (nothing was playing).
  let held = null;
  // Every "[sofa:…]" title prefix goes through here, so requests that overlap (Back asks for Home,
  // then Home's pause key reports) each come off on their own and the page's title is left as the
  // page has it, even if the page changed it meanwhile.
  const flags = new Map();
  const unflagged = () => document.title.replace(/^(\[sofa:[a-z0-9-]+\]\s*)+/, '');
  function paintTitle() {
    // document.title reads back trimmed, so compare trimmed (an untitled page leaves a bare prefix).
    const title = ([...flags.keys()].map(name => `[sofa:${name}] `).join('') + unflagged()).trim();
    if (document.title !== title) document.title = title;
  }
  function unflag(name) { clearTimeout(flags.get(name)); flags.delete(name); }
  function flag(name) {
    unflag(name);
    flags.set(name, setTimeout(() => { flags.delete(name); paintTitle(); }, 1500));
    paintTitle();
  }
  // Each report carries a fresh token ("[sofa:paused-m3k9x2]"), so Sofa can tell it from the
  // answer to an earlier pause key that is still in the title.
  function report(state) {
    for (const name of [...flags.keys()]) if (/^(paused|idle)-/.test(name)) unflag(name);
    flag(`${state}-${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`);
  }
  function pauseMedia() {
    const playing = () => [...document.querySelectorAll('video,audio')].filter(m => !m.paused && !m.ended);
    const was = playing();
    if (!was.length) { report('idle'); return; }
    // Netflix's button (often absent: its controls hide during playback); the element pause below
    // is the usual path. Nothing generic like aria-label="Pause": it's English-only and could hit
    // a control outside the player.
    document.querySelector('[data-uia="control-play-pause-pause"]')?.click();
    setTimeout(() => {
      playing().forEach(m => m.pause());
      const stopped = was.filter(m => m.paused);
      if (stopped.length) held = { media: stopped, path: location.pathname };
      report(stopped.length ? 'paused' : 'idle');
    }, 150);
  }
  // Ctrl+Shift+F6 (hotkeys.resume): play again only what the pause above stopped, and only if it
  // is still the same paused video on the same page. Anything else (the viewer pressed Play, moved
  // on to another title, the video ended) and this does nothing.
  function resumeMedia() {
    const mine = held;
    held = null;
    if (!mine || mine.path !== location.pathname) return;
    const waiting = () => mine.media.filter(m => m.isConnected && m.paused && !m.ended);
    if (!waiting().length) return;
    document.querySelector('[data-uia="control-play-pause-play"]')?.click();
    setTimeout(() => waiting().forEach(m => { try { m.play()?.catch(() => {}); } catch { /* not playable now */ } }), 150);
  }
  // Media events don't bubble, but they are captured: any play (the viewer's, the site's or ours)
  // of a remembered element means it is no longer "paused by Sofa".
  document.addEventListener('play', e => { if (held?.media.includes(e.target)) held = null; }, true);
  // Sofa reads the window title just after sending Back: this prefix means "nothing
  // left to go back to here, show the launcher's home screen".
  function requestHome() {
    if (!flags.has('home')) flag('home');
  }
  window.addEventListener('keydown', e => {
    if (tidal && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && ['F9','F7','F10','F11'].includes(e.key)) {
      e.preventDefault(); e.stopImmediatePropagation();
      const selector = {F9:'[data-test="play"],[data-test="pause"]',F7:'[data-test="pause"]',F10:'[data-test="next"]',F11:'[data-test="previous"]'}[e.key];
      if (!e.repeat) document.querySelector('[data-test="play-controls"]')?.querySelector(selector)?.click();
      return;
    }
    if (tidal && ['ArrowRight','Enter'].includes(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey && openCollection()) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    if (tidal && ['ArrowLeft','ArrowRight'].includes(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey && dismissTidalMenu()) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.key === 'ArrowRight') requestAnimationFrame(() => move('ArrowRight'));
      return;
    }
    if (e.key === 'F7' && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey) {
      e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) pauseMedia(); return;
    }
    if (e.key === 'F6' && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey) {
      e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) resumeMedia(); return;
    }
    if (e.key === 'F9' && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey) {
      e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) void subtitles(); return;
    }
    if (e.key === 'F8' && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.repeat) return;
      if (dismissTidalMenu()) return;
      // Prefer the app's own navigation (Netflix's player uses an SPA route).
      const back = Array.from(document.querySelectorAll('[data-uia="previewModal-closebtn"],[data-uia="player-back-to-browse"],[data-uia="back-to-browse"],.button-nfplayerBack,button[aria-label="Back"],a[aria-label="Back"]')).find(visible);
      const close = !back && netflix && !player() ? Array.from(nfModal()?.querySelectorAll(nfClose) || []).find(visible) : null;
      if (back || close) (back || close).click();
      else if (window.navigation ? navigation.canGoBack : history.length > 1) history.back();
      else requestHome();
      return;
    }
    if (tidal && ['MediaFastForward','MediaRewind'].includes(e.key)) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (!e.repeat) document.querySelector(e.key === 'MediaFastForward' ? '[data-test="next"]' : '[data-test="previous"]')?.click();
      return;
    }
    if (e.ctrlKey || e.altKey || e.metaKey || player()) return;
    const field = editable(e.target);
    // Keep text editing native. Up/Down can leave a single-line field for the
    // next form control; ranges, select boxes and multiline editors own arrows.
    if (field && !(field.tagName === 'INPUT' && !['range', 'number', 'date', 'time'].includes(field.type) && ['ArrowUp', 'ArrowDown'].includes(e.key))) return;
    if (e.key.startsWith('Arrow')) {
      e.preventDefault(); e.stopImmediatePropagation();
      document.documentElement.setAttribute('data-sofa-remote-keys', '');
      if (tidal) { const menu = collectionMenu(); if (menu && !menu.hasAttribute('data-sofa-menu-open')) menu.dataset.sofaMenuClosed = ''; }
      if (netflix) nfMove(e.key); else move(e.key);
    } else if (netflix && e.key === 'Enter') {
      nfEnter(e);
    } else if (e.key === 'Enter' && selected?.isConnected && document.activeElement === selected) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (!e.repeat) selected.click();
    }
  }, true);
  window.addEventListener('mousemove', e => {
    // Chromium replays a motionless mouse move when the page shifts under the pointer: not the viewer.
    if (netflix && !e.movementX && !e.movementY) return;
    nfAuto = null; nfBack = null;
    document.documentElement.removeAttribute('data-sofa-remote-keys'); document.querySelectorAll('[data-sofa-menu-closed],[data-sofa-menu-open]').forEach(menu => { delete menu.dataset.sofaMenuClosed; delete menu.dataset.sofaMenuOpen; }); ring.style.display = 'none'; selected = null;
  }, { passive: true });
  window.addEventListener('scroll', schedule, true);
  window.addEventListener('resize', schedule);
  new MutationObserver(() => {
    if (selected && !selected.isConnected) { selected = null; ring.style.display = 'none'; }
    if (netflix) { nfQueue(); nfSettle(); }
  }).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('focusin', e => {
    if (editable(e.target)) { selected = null; ring.style.display = 'none'; }
  });
  if (netflix) {
    for (const type of ['transitionend', 'animationend']) document.addEventListener(type, () => { nfQueue(); schedule(); }, true);
    nfSync();
  }
})();
