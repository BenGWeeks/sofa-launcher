// Real Chromium DOM/geometry regression checks; no service accounts or network.
// electron --no-sandbox --ozone-platform=headless --ozone-override-screen-size=1280,720 tests/browser-remote.electron.cjs
const { app, BrowserWindow } = require('electron');
const { readFileSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const profile = mkdtempSync(join(tmpdir(), 'sofa-remote-test-'));
app.setPath('userData', profile);
process.on('exit', () => rmSync(profile, { recursive: true, force: true }));
const script = readFileSync(join(__dirname, '../resources/browser-remote/remote.js'), 'utf8');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: true, width: 1280, height: 720, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: true } });
  const wc = win.webContents;
  const evaluate = source => wc.executeJavaScript(source);
  const key = async (name, modifiers = []) => { wc.sendInputEvent({ type: 'keyDown', keyCode: name, modifiers }); wc.sendInputEvent({ type: 'keyUp', keyCode: name, modifiers }); await new Promise(r => setTimeout(r, 35)); };
  async function fixture(hostname, body, pathname = '/') {
    await win.loadURL('data:text/html,' + encodeURIComponent(`<style>body{margin:40px}button,a,input{display:inline-block;width:160px;height:40px;margin:10px}article{display:inline-block;width:220px;height:130px;margin:10px}article a{width:200px;height:110px}article button{position:absolute;width:20px;height:20px}#cards{width:750px}#field,#submit{display:block}dialog{display:block;position:fixed;inset:0;background:white;z-index:5}</style>${body}`));
    await evaluate(`new Function('location', ${JSON.stringify(script)})(${JSON.stringify({ hostname, pathname })})`);
  }
  try {
    await fixture('www.primevideo.com', `<button id="hero">Hero</button><div id="cards">${Array.from({ length: 6 }, (_, i) => `<article data-testid="card"><a id="card${i}" href="/detail/${i}" tabindex="-1" onclick="event.preventDefault();document.body.dataset.opened='${i}'">Title ${i}</a><button>Hover</button></article>`).join('')}</div><input id="field"><button id="submit">Continue</button>`);
    for (const [name, expected] of [['Down','card0'],['Right','card1'],['Right','card2'],['Down','card5']]) {
      await key(name); assert.equal(await evaluate('document.activeElement.id'), expected);
    }
    await key('Return'); assert.equal(await evaluate('document.body.dataset.opened'), '5');
    await evaluate("document.activeElement.remove()");
    await new Promise(r => setTimeout(r, 30));
    assert.equal(await evaluate("document.getElementById('sofa-remote-focus').style.display"), 'none');
    await evaluate("document.getElementById('field').focus(); document.getElementById('field').value='abc'; document.getElementById('field').setSelectionRange(1,1)");
    await key('Left'); assert.equal(await evaluate("document.getElementById('field').selectionStart"), 0);
    await key('Down'); assert.equal(await evaluate('document.activeElement.id'), 'submit');
    await evaluate("document.body.insertAdjacentHTML('beforeend','<dialog role=dialog><button id=modal1>One</button><button id=modal2>Two</button></dialog>')");
    await key('Down'); assert.equal(await evaluate('document.activeElement.id'), 'modal1');
    await key('Right'); assert.equal(await evaluate('document.activeElement.id'), 'modal2');
    const manifest = JSON.parse(readFileSync(join(__dirname, '../resources/browser-remote/manifest.json'), 'utf8'));
    assert.ok(manifest.content_scripts.some(entry => entry.js?.includes('remote.js') && entry.matches.includes('https://tidal.com/*')), 'TIDAL redirects its listener host to tidal.com; navigation must follow it');
    await fixture('tidal.com', '<nav><a href="/">Music</a></nav><main><a id="album1" href="/album/1" onclick="event.preventDefault();document.body.dataset.opened=1">Album one</a><a id="album2" href="/album/2" onclick="event.preventDefault();document.body.dataset.opened=2">Album two</a></main><footer><button id="play" onclick="document.body.dataset.played=1">Play</button></footer>');
    await key('Down');
    await key('Down'); assert.equal(await evaluate('document.activeElement.id'), 'album1');
    await key('Right'); assert.equal(await evaluate('document.activeElement.id'), 'album2');
    await key('Return'); assert.equal(await evaluate('document.body.dataset.opened'), '2');
    await key('Down'); assert.equal(await evaluate('document.activeElement.id'), 'play');
    await key('Return'); assert.equal(await evaluate('document.body.dataset.played'), '1');
    await fixture('tidal.com', `<style>nav{position:fixed;left:0;top:40px}main{position:fixed;left:240px;top:0;width:600px;height:700px;overflow:auto}section[role=presentation]{height:240px;width:220px;margin:20px}section a{height:180px;width:200px}footer{position:fixed;left:0;right:0;top:600px;height:120px;background:black;z-index:10}</style><nav><a href="/">Music</a></nav><main>${Array.from({length:6},(_,i)=>`<section role="presentation" data-test="mix-card-${i}"><a id="mix${i}" href="/mix/${i}" onclick="event.preventDefault()">Mix ${i}</a><button tabindex="-1">Hover Play</button></section>`).join('')}</main><footer data-test="play-controls"><button data-test="play" onclick="document.body.dataset.player='play'">Play</button><button data-test="pause" onclick="document.body.dataset.player='pause'">Pause</button><button data-test="next" onclick="document.body.dataset.player='next'">Next</button><button data-test="previous" onclick="document.body.dataset.player='previous'">Previous</button></footer>`);
    await key('Down'); assert.equal(await evaluate('document.activeElement.id'),'mix0');
    for (let i=1;i<=4;i++) { await key('Down'); assert.equal(await evaluate('document.activeElement.id'),'mix'+i); }
    assert.ok(await evaluate("document.querySelector('main').scrollTop > 0 && document.activeElement.getBoundingClientRect().bottom < 600"),'TIDAL must scroll beyond Custom mixes without selecting behind its fixed player');
    for (const [shortcut,expected] of [['F9','play'],['F7','pause'],['F10','next'],['F11','previous']]) { await key(shortcut,['control','shift']); assert.equal(await evaluate('document.body.dataset.player'),expected); }
    await fixture('tidal.com', `<button data-test="sidebar-collection-menu" id="collection">Collection</button><div role="menu" style="position:fixed;top:150px;left:40px"><button id="popup">Playlists</button></div><script>document.addEventListener('keydown',e=>{if(e.key==='Escape')document.querySelector('[role=menu]').style.display='none'})</script>`);
    await key('Down'); await key('Down'); await key('Return'); assert.equal(await evaluate('document.activeElement.id'),'popup');
    await key('F8',['control','shift']); assert.equal(await evaluate("getComputedStyle(document.querySelector('[role=menu]')).visibility"),'hidden');
    assert.equal(await evaluate('document.activeElement.id'),'collection');
    await key('Return'); await key('Left');
    assert.equal(await evaluate("getComputedStyle(document.querySelector('[role=menu]')).visibility"),'hidden');
    await fixture('fountain.fm', '<button>Trending</button><a id="episode" href="/episode/abc">Episode</a>');
    await key('Down'); assert.equal(await evaluate('document.activeElement.id'), 'episode');
    await fixture('www.netflix.com', '<button id="native">Player</button><button data-uia="player-back-to-browse" onclick="document.body.dataset.back=\'yes\'">Back</button>', '/watch/123');
    await key('Down'); assert.notEqual(await evaluate('document.activeElement.id'), 'native');
    await key('F8', ['control','shift']); assert.equal(await evaluate('document.body.dataset.back'), 'yes');
    assert.equal(await evaluate('getComputedStyle(document.documentElement).scrollbarWidth'), 'none');
    await fixture('www.netflix.com', `<button data-uia="control-audio-subtitle">Subtitles</button><button data-uia="subtitle-item-Off" aria-checked="false" onclick="this.setAttribute('aria-checked','true');document.querySelector('[data-uia=subtitle-item-English]').setAttribute('aria-checked','false')">Off</button><button data-uia="subtitle-item-English" aria-checked="true" onclick="this.setAttribute('aria-checked','true');document.querySelector('[data-uia=subtitle-item-Off]').setAttribute('aria-checked','false')">English</button>`, '/watch/123');
    await key('F9', ['control','shift']); assert.equal(await evaluate("document.querySelector('[data-uia=subtitle-item-Off]').getAttribute('aria-checked')"), 'true');
    await key('F9', ['control','shift']); assert.equal(await evaluate("document.querySelector('[data-uia=subtitle-item-English]').getAttribute('aria-checked')"), 'true');
    // Ctrl+Shift+F7 (sent by Sofa before Home): Netflix's own pause button, then the element itself; never resumes.
    const fakeVideo = playing => `(() => { const v = document.querySelector('video'); let p = ${!playing}; Object.defineProperty(v, 'paused', { get: () => p }); v.pause = () => { p = true; document.body.dataset.paused = 'yes'; }; })()`;
    await fixture('www.netflix.com', '<video></video><button data-uia="control-play-pause-pause" onclick="document.body.dataset.clicked=\'yes\'">Pause</button>', '/watch/123');
    await evaluate(fakeVideo(true));
    await key('F7', ['control','shift']); await new Promise(r => setTimeout(r, 250));
    assert.equal(await evaluate('document.body.dataset.clicked'), 'yes');
    assert.equal(await evaluate('document.body.dataset.paused'), 'yes');
    await fixture('www.netflix.com', '<video></video>', '/watch/123');   // controls hidden while playing: no button
    await evaluate(fakeVideo(true));
    await key('F7', ['control','shift']); await new Promise(r => setTimeout(r, 250));
    assert.equal(await evaluate('document.body.dataset.paused'), 'yes');
    await fixture('www.netflix.com', '<video></video><button data-uia="control-play-pause-pause" onclick="document.body.dataset.clicked=\'yes\'">Pause</button>', '/watch/123');
    await evaluate(fakeVideo(false));
    await key('F7', ['control','shift']); await new Promise(r => setTimeout(r, 250));
    assert.equal(await evaluate('document.body.dataset.clicked'), undefined);
    assert.ok((await evaluate('document.title')).startsWith('[sofa:idle-'), 'a pause that found nothing playing says so in the title');
    // Ctrl+Shift+F6 resumes only what Ctrl+Shift+F7 paused: the pause is reported in the title, the resume plays that video.
    const heldVideo = playing => `(() => { const v = document.querySelector('video'); let p = ${!playing}; Object.defineProperty(v, 'paused', { get: () => p }); v.pause = () => { p = true; }; v.play = () => { p = false; document.body.dataset.plays = String(Number(document.body.dataset.plays || 0) + 1); return Promise.resolve(); }; window.setPaused = value => { p = value; }; })()`;
    const settle = () => new Promise(r => setTimeout(r, 250));
    await fixture('www.netflix.com', '<title>Show</title><video></video>', '/watch/123');
    await evaluate(heldVideo(true));
    await key('F7', ['control','shift']); await settle();
    assert.match(await evaluate('document.title'), /^\[sofa:paused-[a-z0-9]+\] Show$/);
    assert.equal(await evaluate("document.querySelector('video').paused"), true);
    await key('F6', ['control','shift']); await settle();
    assert.equal(await evaluate('document.body.dataset.plays'), '1');
    await evaluate('window.setPaused(true)');   // paused again by the viewer: no longer Sofa's to resume
    await key('F6', ['control','shift']); await settle();
    assert.equal(await evaluate('document.body.dataset.plays'), '1', 'one pause earns one resume');
    await new Promise(r => setTimeout(r, 1400));
    assert.equal(await evaluate('document.title'), 'Show', 'the report leaves the title again');
    // Already paused: reported idle, and the resume key plays nothing.
    await fixture('www.netflix.com', '<title>Show</title><video></video>', '/watch/123');
    await evaluate(heldVideo(false));
    await key('F7', ['control','shift']); await settle();
    assert.match(await evaluate('document.title'), /^\[sofa:idle-[a-z0-9]+\] Show$/);
    await key('F6', ['control','shift']); await settle();
    assert.equal(await evaluate('document.body.dataset.plays'), undefined);
    // The viewer pressed Play (and paused again) after Sofa's pause: the resume key leaves it alone.
    await fixture('www.netflix.com', '<title>Show</title><video></video>', '/watch/123');
    await evaluate(heldVideo(true));
    await key('F7', ['control','shift']); await settle();
    await evaluate("document.querySelector('video').dispatchEvent(new Event('play')); window.setPaused(true)");
    await key('F6', ['control','shift']); await settle();
    assert.equal(await evaluate('document.body.dataset.plays'), undefined);
    // The video was replaced (another title) while paused: nothing to resume.
    await fixture('www.netflix.com', '<title>Show</title><video></video>', '/watch/123');
    await evaluate(heldVideo(true));
    await key('F7', ['control','shift']); await settle();
    await evaluate("document.querySelector('video').remove(); document.body.append(document.createElement('video'))");
    await evaluate(heldVideo(false));
    await key('F6', ['control','shift']); await settle();
    assert.equal(await evaluate('document.body.dataset.plays'), undefined);
    // Netflix selects without focusing (no link-preview bubble, no second highlight): read the ring.
    const ringed = () => evaluate(`(() => { const ring = document.getElementById('sofa-remote-focus'); if (ring.style.display === 'none') return null; const r = ring.getBoundingClientRect(); return [...document.querySelectorAll('body [id]')].find(el => { const b = (el.closest('li,.slider-item') || el).getBoundingClientRect(); return Math.abs(b.left - 3 - r.left) < 1.5 && Math.abs(b.top - 3 - r.top) < 1.5 && Math.abs(b.width + 6 - r.width) < 1.5; })?.id ?? null; })()`);
    const walk = async steps => { for (const [name, expected] of steps) { await key(name); assert.equal(await ringed(), expected, `${name} should select ${expected}`); } };
    const noFocus = async () => assert.equal(await evaluate('document.activeElement.tagName'), 'BODY', 'Netflix targets are selected, never focused');
    // "Who's watching?": a profile is selected before any arrow, the logo is never a target, moves are nearest-first.
    await fixture('www.netflix.com', `<style>header{position:fixed;top:0;left:0}.profile-gate-container{position:absolute;top:200px;left:0;width:1280px;text-align:center}ul{list-style:none;margin:0;padding:0}li.profile{display:inline-block;width:150px;height:190px;margin:0 10px}li.profile a{width:150px;height:180px;margin:0}#manage{display:block;margin:40px auto 0;width:200px}</style><header><a class="logo" id="logo" href="/" aria-label="Netflix">NETFLIX</a></header><div class="profile-gate-container"><ul class="choose-profile">${Array.from({ length: 5 }, (_, i) => `<li class="profile"><a class="profile-link" id="p${i}" href="/SwitchProfile?p=${i}" onclick="event.preventDefault();document.body.dataset.opened='p${i}'">Profile ${i}</a></li>`).join('')}</ul><a id="manage" href="/ManageProfiles" onclick="event.preventDefault()">Manage Profiles</a></div>`, '/browse');
    await settle();
    assert.equal(await ringed(), 'p0', 'a profile is selected as soon as the chooser shows');
    await key('Return'); assert.equal(await evaluate('document.body.dataset.opened'), 'p0', 'OK works before any arrow');
    await walk([['Right','p1'],['Right','p2'],['Up','p2'],['Down','manage'],['Right','p3'],['Down','manage'],['Up','p3'],['Left','p2'],['Up','p2']]);
    await noFocus();
    await key('Return'); assert.equal(await evaluate('document.body.dataset.opened'), 'p2');
    // Browse: nav <-> hero <-> rows. Down from a nav item lands on Play and Up retraces to that item;
    // hidden, zero-size and off-screen cards are skipped; a title's dialog takes over navigation.
    const dialog = `<div role=dialog aria-modal=true id=details style=position:fixed;inset:60px;background:#222;z-index:5><button id=close data-uia=previewModal-closebtn onclick=this.parentElement.remove()>Close</button><br><a class=playLink id=resume href=/watch/10 onclick=event.preventDefault();document.body.dataset.played=1><button data-uia=play-button tabindex=-1 style=margin:0>Resume</button></a><button id=mylist>My List</button></div>`;
    await fixture('www.netflix.com', `<style>body{margin:0}header{position:fixed;top:0;left:0;right:0;z-index:2}#search{position:absolute;right:0;top:0;width:40px}.billboard-row{position:absolute;top:250px;left:0}#info{margin-left:350px}.lolomoRow{position:absolute;left:0;white-space:nowrap}.slider-item{display:inline-block;width:150px;height:90px;margin:10px}.slider-item a{width:150px;height:90px;margin:0}</style><header><a class="logo" id="logo" href="/browse">NETFLIX</a><a id="home" href="/browse">Home</a><a id="series" href="/browse/genre/83">Series</a><a id="films" href="/browse/genre/34399">Films</a><button id="search">S</button></header><div class="billboard-row"><a class="playLink" id="play" href="/watch/1" onclick="event.preventDefault()"><button data-uia="play-button" tabindex="-1" style="margin:0">Play</button></a><button id="info" data-uia="billboard-more-info">More Info</button></div>${[0, 1].map(row => `<div class="lolomoRow" style="top:${400 + row * 130}px"><div class="slider">${Array.from({ length: 10 }, (_, i) => `<div class="slider-item"><div class="title-card"><a class="slider-refocus" id="r${row}c${i}" href="/watch/${row}${i}" ${i === 2 ? 'aria-hidden="true"' : ''} ${i === 3 ? 'style="width:0;height:0;overflow:hidden"' : ''} onclick="event.preventDefault();document.body.dataset.opened=this.id;document.body.insertAdjacentHTML('beforeend',window.dialog)">Title</a></div></div>`).join('')}</div></div>`).join('')}`, '/browse');
    await evaluate(`window.dialog = ${JSON.stringify(dialog)}; 1`);
    await walk([['Down','play'],['Up','home'],['Left','home'],['Up','home'],['Right','series'],['Right','films'],['Down','play'],['Up','films'],['Down','play'],['Right','info'],['Up','films'],['Down','info'],['Left','play'],['Down','r0c0'],['Right','r0c1'],['Right','r0c4'],['Down','r1c4'],['Left','r1c1'],['Up','r0c1'],['Right','r0c4'],['Right','r0c5'],['Right','r0c6'],['Right','r0c7'],['Right','r0c7']]);
    await noFocus();
    await key('Return'); await settle();
    assert.equal(await evaluate('document.body.dataset.opened'), 'r0c7');
    assert.equal(await ringed(), 'resume', 'the ring moves to the dialog\'s Play/Resume, off the card behind it');
    await key('Return'); assert.equal(await evaluate('document.body.dataset.played'), '1', 'OK targets the dialog, not the card behind it');
    assert.equal(await evaluate("document.querySelectorAll('#details').length"), 1);
    await walk([['Right','mylist'],['Up','close'],['Up','close'],['Down','mylist'],['Left','resume'],['Left','resume']]);
    await key('F8', ['control','shift']); await settle();
    assert.equal(await evaluate("document.querySelectorAll('#details').length"), 0, 'Back closes the dialog');
    assert.equal(await ringed(), 'r0c7', 'closing the dialog returns to the card it was opened from');
    await walk([['Left','r0c6']]);
    // Live title details: a positioned "previewModal--container detail-modal" with no dialog role, that
    // scales into place, with a focusable maturity badge and an "HD" tag that must never be targets.
    const live = main => `<div class="previewModal--container detail-modal" id=live style="position:fixed;left:240px;top:30px;width:800px;height:660px;background:#181818;z-index:5;animation:pop .25s"><style>@keyframes pop{from{transform:scale(.3)}}#live span,#lep{display:inline-block;width:40px;height:30px;margin:10px}#lep{width:300px}</style><span id=lclose data-uia=previewModal-closebtn role=button tabindex=0 aria-label=close onclick="document.getElementById('live').remove()">X</span><br>${main}<button id=ladd data-uia=add-to-my-list>+</button><button id=lthumb data-uia=thumbs-rate-button>Rate</button><button id=lmute aria-label=Mute>M</button><br><span id=lbadge class=maturity-number tabindex=0>12</span><span id=lhd class=player-feature-badge>HD</span><span id=laudio class=audio-description-badge tabindex=0>AD</span><p>Synopsis</p><div id=lep class="titleCardList--container episode-item" role=button tabindex=0>Episode 1</div></div>`;
    const livePlay = `<a class=playLink id=lplay href=/watch/9 data-uia=play-button tabindex=-1 onclick="event.preventDefault();document.body.dataset.played='live'"><button data-uia=play-button tabindex=-1 style=margin:0>Play</button></a>`;
    const animated = () => new Promise(r => setTimeout(r, 900));
    await evaluate(`window.dialog = ${JSON.stringify(live(livePlay))}; 1`);
    await key('Return'); await animated();
    assert.equal(await ringed(), 'lplay', 'the ring moves to Play in a modal without a dialog role, measured after it animates in');
    const seen = new Set();
    for (const name of ['Right','Right','Right','Right','Down','Down','Up','Left','Left','Left','Left','Up','Up','Left','Right','Down','Down','Down','Left','Right','Up']) { await key(name); seen.add(await ringed()); }
    assert.deepEqual([...seen].filter(id => !['lclose','lplay','ladd','lthumb','lmute','lep'].includes(id)), [], 'only the modal\'s controls are targets: never a badge, never the page behind');
    for (const id of ['lclose','lplay','ladd','lthumb','lmute','lep']) assert.ok(seen.has(id), `${id} must be reachable in the modal`);
    await walk([['Down','lep'],['Up','lplay']]);
    await key('Return'); assert.equal(await evaluate('document.body.dataset.played'), 'live', 'OK presses the modal\'s Play');
    await key('F8', ['control','shift']); await settle();
    assert.equal(await evaluate("document.querySelectorAll('#live').length"), 0, 'Back closes the modal');
    assert.equal(await ringed(), 'r0c6', 'closing the modal returns to the card it was opened from');
    // Resume (carry on where you left off) wins over Play when both are there.
    await evaluate(`window.dialog = ${JSON.stringify(live(livePlay + '<button id=lresume>Resume</button>'))}; 1`);
    await key('Return'); await animated();
    assert.equal(await ringed(), 'lresume', 'Resume is the modal\'s main button when present');
    await key('F8', ['control','shift']); await settle();
    assert.equal(await ringed(), 'r0c6');
    // Text fields are the exception to "never focused": login, the search box and a PIN dialog must take and keep focus.
    const focused = () => evaluate('document.activeElement.id');
    await fixture('www.netflix.com', '<style>input,button{display:block}</style><input id="email"><input id="password" type="password"><button id="signin">Sign In</button>', '/login');
    await key('Down'); assert.equal(await focused(), 'email', 'the login field takes focus from the remote');
    await key('Down'); assert.equal(await focused(), 'password');
    await key('Down'); assert.equal(await ringed(), 'signin'); await noFocus();
    await key('Up'); assert.equal(await focused(), 'password', 'and takes it again on the way back');
    await evaluate("document.body.insertAdjacentHTML('beforeend', '<p>late content</p>')"); await settle();
    assert.equal(await focused(), 'password', 'page updates must not take focus from a field');
    await fixture('www.netflix.com', '<style>body{margin:0}header{position:fixed;top:0;left:0;right:0}main{position:absolute;top:200px;left:0}</style><header><a id="home" href="/browse">Home</a><input id="searchbox"></header><main><a id="title" href="/watch/1" onclick="event.preventDefault()">Title</a></main>', '/search');
    await walk([['Down','home']]);
    await key('Right'); assert.equal(await focused(), 'searchbox', 'the search box can be returned to');
    await key('Down'); assert.equal(await ringed(), 'title'); await noFocus();
    // A dialog that opens with its own field focused (PIN): the field keeps focus, the dialog still scopes navigation.
    await evaluate(`document.body.insertAdjacentHTML('beforeend', '<div role=dialog aria-modal=true style=position:fixed;inset:60px;background:#222;z-index:5><input id=pin style=display:block><button id=confirm style=display:block>Confirm</button></div>'); document.getElementById('pin').focus(); 1`);
    await settle(); await settle();
    assert.equal(await focused(), 'pin', 'a dialog opening on a focused field keeps it focused');
    await key('Down'); assert.equal(await ringed(), 'confirm'); await noFocus();
    await key('Up'); assert.equal(await focused(), 'pin');
    // Netflix renames its classes: with none of the card selectors matching, title links (tabindex=-1 included) are still reachable.
    await fixture('www.netflix.com', `<style>body{margin:0}.row{position:absolute;left:0;top:200px}</style><div class="row">${Array.from({ length: 3 }, (_, i) => `<span class="tile-x"><a id="t${i}" href="/watch/${i}" tabindex="-1" onclick="event.preventDefault();document.body.dataset.opened=this.id">Title</a></span>`).join('')}</div>`, '/browse');
    await walk([['Down','t0'],['Right','t1'],['Right','t2']]);
    await key('Return'); assert.equal(await evaluate('document.body.dataset.opened'), 't2');
    await fixture('www.netflix.com', '<button id="only">Browse</button>', '/browse');
    assert.equal(await evaluate('window.navigation.canGoBack'), false);
    await key('F8', ['control','shift']);
    assert.ok((await evaluate('document.title')).startsWith('[sofa:home]'), 'Back with no history must ask Sofa for home');
    // Sofa then goes Home and sends the pause key: its report must not strand the Home request in the title.
    await key('F7', ['control','shift']);
    assert.match(await evaluate('document.title'), /^\[sofa:home\] \[sofa:idle-[a-z0-9]+\]$/);
    await new Promise(r => setTimeout(r, 1700));
    assert.equal(await evaluate('document.title'), '', 'Overlapping requests must both clear');
    // The page retitles itself while a request is up: its new title is what is left.
    await key('F8', ['control','shift']);
    await evaluate("document.title = 'Retitled'");
    await key('F7', ['control','shift']);
    const first = await evaluate('document.title');
    assert.match(first, /^\[sofa:home\] \[sofa:idle-[a-z0-9]+\] Retitled$/);
    await key('F7', ['control','shift']);
    const second = await evaluate('document.title');
    assert.match(second, /^\[sofa:home\] \[sofa:idle-[a-z0-9]+\] Retitled$/);
    assert.notEqual(second, first, 'each report carries a new token');
    await new Promise(r => setTimeout(r, 1700));
    assert.equal(await evaluate('document.title'), 'Retitled');
    await evaluate("document.title = ''");
    await key('F8', ['control','shift']);
    // A real origin (answered locally, no network) so the page has genuine session history.
    wc.session.protocol.handle('https', () => new Response('<title>Browse</title><button id="only">Browse</button>', { headers: { 'content-type': 'text/html' } }));
    await new Promise(r => setTimeout(r, 1700));
    assert.equal(await evaluate('document.title'), '', 'The request must clear itself');
    await win.loadURL('https://sofa-remote.test/browse');
    await evaluate(`history.pushState({}, '', '/title/1'); new Function('location', ${JSON.stringify(script)})({ hostname: 'www.netflix.com', pathname: '/title/1' })`);
    await new Promise(r => setTimeout(r, 300)); // let the freshly loaded page take input
    await key('F8', ['control','shift']);
    await new Promise(r => setTimeout(r, 300));
    assert.equal(await evaluate('location.pathname'), '/browse', 'Back with history must go back in the app');
    assert.equal((await evaluate('document.title')).includes('[sofa:home]'), false);
    // YouTube TV: outside the player Escape is YouTube's; in the player (a video filling the window)
    // it is kept from YouTube and the title asks Sofa for a real Backspace.
    const youtube = readFileSync(join(__dirname, '../resources/browser-remote/youtube-tv-back.js'), 'utf8');
    await win.loadURL('https://www.youtube.com/tv#/');
    await evaluate(youtube);
    await evaluate("document.title = 'YouTube on TV'; window.escapes = 0; window.addEventListener('keydown', e => { if (e.key === 'Escape') window.escapes++; })");
    await new Promise(r => setTimeout(r, 300)); // let the freshly loaded page take input
    await key('Escape');
    assert.equal(await evaluate('window.escapes'), 1, 'Outside the player, Escape is left to YouTube');
    assert.equal(await evaluate('document.title'), 'YouTube on TV');
    // A stand-in player: a video element filling the window, with a frame ready.
    await evaluate("const v = document.createElement('video'); v.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh'; Object.defineProperty(v, 'readyState', { get: () => 4 }); document.body.append(v); 1");
    await key('Escape');
    assert.equal(await evaluate('window.escapes'), 1, 'YouTube must not see Escape in its player (it would only show the controls)');
    assert.equal(await evaluate('document.title'), '[sofa:backspace] YouTube on TV', 'The player must ask Sofa for a real Backspace');
    await new Promise(r => setTimeout(r, 1700));
    assert.equal(await evaluate('document.title'), 'YouTube on TV', 'The request must clear itself');
    console.log('Browser remote: cards, row movement, OK, removed focus, native text editing, form navigation, modal scope, Fountain, player pass-through, Netflix profiles, bands, dialogs, text fields and selector fallback, Back-to-home and YouTube Back in the player passed');
    app.exit(0);
  } catch (error) { console.error(error); app.exit(1); }
}).finally(() => rmSync(profile, { recursive: true, force: true }));
