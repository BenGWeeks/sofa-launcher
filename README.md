<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo.svg">
    <img alt="Sofa Launcher" src="assets/logo.svg" width="100%">
  </picture>
</p>

Sofa Launcher turns a Linux living-room PC into a **Smart TV you control from the sofa**. It is a full-screen launcher driven entirely by a remote control (a SofaBaton U1 through a Flirc receiver): open and switch between streaming services and desktop apps, show a camera or a second app in the corner, and never reach for a keyboard or mouse.

**Smart TV launcher** | **Remote controlled** | **Steam games** | **Screen-in-screen** | **Home Assistant cameras** | **Linux / KDE Plasma** | **Electron + Svelte**

![Platform](https://img.shields.io/badge/platform-Linux%20%7C%20KDE%20Plasma%20X11-lightgrey.svg)
![Electron](https://img.shields.io/badge/electron-45-47848f.svg)
![Svelte](https://img.shields.io/badge/svelte-5-ff3e00.svg)
![TypeScript](https://img.shields.io/badge/typescript-strict-3178c6.svg)
![Package](https://img.shields.io/badge/package-.deb-a80030.svg)

![Sofa Launcher home screen](docs/screenshots/home.png)

## Features

- **Everything from the remote**: arrows, OK, Back, Home, Menu, the number keys and the colour buttons all do something sensible, in the launcher and inside each app.
- **Streaming and desktop apps side by side**: Netflix, Prime Video, YouTube (its TV interface), Disney+, BBC iPlayer, Channel 4, Spotify, TIDAL, Audible and Fountain as browser apps; the full Microsoft Edge browser for general browsing; Jellyfin Desktop and Nod.ie as desktop apps; your own in `config.toml`.
- **Edit home screen with the remote**: show or hide any app, game or camera from a grid of tiles, without touching `config.toml`.
- **Games row**: the logged-in user's installed Steam games, and Roblox when the Sober Flatpak is installed, appear on the home screen automatically, with Steam's artwork, next to games you add yourself.
- **Screen-in-screen**: put one app or a Home Assistant camera in a corner over another, move and resize it, and switch which one the remote controls.
- **Lightning Piggy**: a child's Lightning wallets as big, bright piggies that fill up with gold, read-only over Nostr Wallet Connect. Add one from your phone: scan the QR code the TV shows and paste the wallet's connection on the page that opens.
- **Docker at a glance**: a Docker tile opens a full-screen view of every container on the TV PC, grouped by stack, with an icon and a red/amber/green status each (read-only).
- **Talk to Nod.ie**: press Record, or say "Hey Nodie", to ask the Nod.ie assistant something or to pause and play, over whatever is on screen. A dot shows whenever the microphone is listening for her name.
- **Slide-up menu while watching**: switch app, close it, open the on-screen keyboard or the remote pointer, without leaving what is playing.
- **Back that behaves like a TV**: Back goes back inside the app, and from the app's first page returns to the launcher with the app left running.
- **Two themes and twenty-one backgrounds**, chosen with the remote from a grid of thumbnails:
  three are for Christmas, one with gently falling snow.
- **Built-in help**: a picture of the remote showing what each button does right now, and a button test for setting up a new remote.
- **Sandboxed install**: a Debian package under `/opt/sofa-launcher` with an AppArmor profile; settings and autostart belong to the TV user.

## Screenshots

All taken from the real app in demo mode (`npm run screenshot`).

| Background picker | Settings | Screen-in-screen chooser |
|---|---|---|
| ![Background picker](docs/screenshots/background-picker.png) | ![Settings](docs/screenshots/settings-menu.png) | ![Screen-in-screen chooser](docs/screenshots/pip-chooser.png) |

| Remote guide | Power menu |
|---|---|
| ![Remote guide](docs/screenshots/remote-guide.png) | ![Power menu](docs/screenshots/power-menu.png) |

Settings → **About** shows the version, a link to this repository (Down, then OK opens it in the desktop's browser) and a Lightning QR code for saying thanks:

![About](docs/screenshots/about.png)

| Games row | Apps, games and cameras | Slide-up menu while watching |
|---|---|---|
| ![Home screen with a Games row](docs/screenshots/home-games.png) | ![Home screen with apps, games and cameras](docs/screenshots/home-games-cameras.png) | ![Slide-up menu](docs/screenshots/panel.png) |

| Edit home screen |
|---|
| ![Edit home screen: tiles with a tick are on the home screen, faded ones are hidden](docs/screenshots/edit-home.png) |

| KnowAll green, Planet edge background | Nod.ie orange, Horizon glow background | Button test |
|---|---|---|
| ![Green theme with the Planet edge background](docs/screenshots/home-planet.png) | ![Orange theme with the Horizon glow background](docs/screenshots/home-nodie-horizon-glow.png) | ![Button test](docs/screenshots/button-test.png) |

| Lightning Piggy | Switching piggy | Remove, with a confirm |
|---|---|---|
| ![Lightning Piggy: the piggy fills with gold to its balance](docs/screenshots/lightning-piggy.png) | ![Lightning Piggy on the second wallet](docs/screenshots/lightning-piggy-switch.png) | ![Remove a wallet: Cancel is highlighted](docs/screenshots/lightning-piggy-remove.png) |

| Add a wallet from your phone | The page on the phone | Or use the TV camera |
|---|---|---|
| ![Add a wallet: the TV shows a QR code of a one-time page (demo address and token)](docs/screenshots/lightning-piggy-add.png) | ![The phone page: paste the wallet connection and press Add](docs/screenshots/lightning-piggy-phone.png) | ![Scanning a wallet's QR code (demo drawing)](docs/screenshots/lightning-piggy-scan.png) |

| No wallets yet |
|---|
| ![Empty state](docs/screenshots/lightning-piggy-empty.png) |

| Docker containers | Docker tile on Home |
|---|---|
| ![Docker containers view](docs/screenshots/containers.png) | ![Home screen with the Docker tile](docs/screenshots/home-docker.png) |

See [docs/ARCHITECTURE.adoc](docs/ARCHITECTURE.adoc) for how it is built, [docs/keymap.md](docs/keymap.md) for the remote's key map, and [PLAN.md](PLAN.md) for the original design plan (historical).

## Develop (a development PC)

```bash
npm install
npm run dev          # windowed, hot reload (dev only: --no-sandbox)
npm run check        # typecheck + unit tests
npm run screenshot   # regenerate docs/screenshots (demo data)
npm run dist:deb     # build release/sofa-launcher_<ver>_amd64.deb
```

Demo mode (`--demo`, `--screenshot=…` or any `--demo-…` flag) is safe on a workstation:
it uses built-in demo settings, lists only fictional stand-in games (`--demo-games`),
never reads the machine's Steam library or downloads art, and never launches, closes
or signals a real app.

Settings live in `~/.config/sofa-launcher/config.toml` (created on first run).
While it runs, the launcher claims the remote's Ctrl+Alt+Shift+letter keys
globally, on a development PC too.

## Install (the TV PC)

1. **Administrator**: `sudo scripts/install-system.sh sofa-launcher_<ver>_amd64.deb <sha256>`
   (verifies the checksum and, if it can, the signed build provenance; installs to `/opt/sofa-launcher` with
   its AppArmor profile). See [Releasing](#releasing) for the optional provenance check.
2. **TV user**, in the TV session: `sofa-launcher --self-check` must print `"ok": true`.
   Run `sofa-launcher --setup-user` once as the TV user to start the launcher at login.
   Then start *Sofa Launcher* from the menu. To remove autostart, run
   `sofa-launcher --undo-user-setup`. Setup writes a systemd user unit
   (`~/.config/systemd/user/sofa-launcher.service`) and an autostart entry that starts it; see
   [Crash recovery](#crash-recovery). An autostart file or unit that Sofa did not write is left
   unchanged. After updating from 0.9.14 or earlier, run `sofa-launcher --setup-user` once more.
3. *(Optional)* **Administrator**: install the Sofa login screen (below), so the TV shows Sofa's look
   after a reboot or **Switch account** instead of the desktop's default login screen.

## Login screen

An SDDM greeter theme that matches the home screen and works with the remote. Nobody is signed in
automatically: people choose themselves and type their password as usual.

| Remote | Does |
|---|---|
| ◀ ▶ / 1–9 | Choose a person (or **Someone else**, for accounts left off the screen) |
| OK | Select; then sign in |
| 0–9 | Type into the password box (a keyboard works too) |
| Input | On-screen keyboard for letters and symbols: arrows move, OK types the key, **Done** signs in |
| Back | Close the keyboard, then go back to the people |
| Power | Restart / Shut down / Cancel (Cancel is highlighted first) |

![Login screen](docs/screenshots/login-people.png)

![On-screen keyboard](docs/screenshots/login-keyboard.png)

A person's picture shows on their tile when the login screen can read it: set one in System
Settings → Users, or put it in `/var/lib/AccountsService/icons/<username>`. A `~/.face.icon` in a
private home folder can't be read by the login screen, so it shows initials instead. With many
accounts the tiles shrink to fit. It signs in to an X11 session (Sofa Launcher needs X11); set
`session=last` in `theme.conf.user` to use the last session instead.

Install it as an administrator, from a checkout that only administrators can change (for example
one cloned by root): the theme sees every password typed, so whoever can edit the checkout could
change what gets installed. The script checks this: it refuses if the theme, its pictures, or any
folder above them belongs to someone other than root or you, or can be changed by its group or by
other users. Ubuntu's default `umask 002` makes a fresh clone group-writable, so fix that first with
`chmod -R go-w <checkout>` (and `chmod go-w` on any parent folder the error names).

```sh
sudo scripts/install-sddm-theme.sh --background smoke-left --appearance knowall \
  --hide-users admin-account,service-account
```

- `--background`: any of Sofa's picture backdrops (`horizon`, `ribbons`, `smoke-left`, …,
  or `snowy-night`, `fairy-lights` and `tree-glow` for Christmas; the login screen's snow does not move).
- `--appearance`: `knowall` (lime) or `nodie` (orange) focus colour.
- `--hide-users`: accounts to leave off the screen, such as admin or service accounts. They can
  still sign in through **Someone else**. Running it again without `--hide-users` keeps the list;
  `--hide-users ''` shows everyone again.

It copies the theme to `/usr/share/sddm/themes/sofa` and selects it in
`/etc/sddm.conf.d/zz-sofa-theme.conf`, which also turns off SDDM's own pop-up keyboard (Qt's
virtual keyboard covers the password box and can't be used with the remote; the theme's keyboard,
on the Input button, replaces it). It never turns on automatic login. Run it again to change the
options, or `sudo scripts/install-sddm-theme.sh --remove` to go back to the previous login screen.
Settings in `/etc/sddm.conf` override the drop-in folder; the installer warns about any that would
(a different theme, `HideUsers`, automatic login) but leaves that file alone.
The theme runs on SDDM's Qt 5 greeter (Ubuntu 24.04) and its Qt 6 greeter. To preview it in a
window without logging out: `sddm-greeter --test-mode --theme /usr/share/sddm/themes/sofa`
(`sddm-greeter-qt6` on newer releases).

## Remote

| Button | Does |
|---|---|
| Arrows / OK | Move / open |
| 1–9 | Open tile 1–9 (home screen and panel) |
| Back | Home: return to the last app · Panel: back to the app · Guide / menus: close |
| Home | Always opens the full home screen, and pauses the app you leave (music keeps playing: `pauseWhenLeft`) |
| ☰ Menu | Home: Settings (button test · remote guide · theme · background · edit home screen · clear watch history · about · quit completely) · in an app: the panel |
| ⓘ Info | Remote guide for what's on screen now; Back or Info closes it |
| Power | Power menu: close launcher (back to the desktop) / switch account (confirmed) / log off (confirmed) / screen off / cancel |
| Input | On Home: **Switch account**. Asks first, then locks this session and shows the system login screen, where the next person signs in as usual. The launcher never handles a password. For another account to land on its own Sofa home, run `sofa-launcher --setup-user` once as that account |
| ● Record | Talk to Nod.ie, from anywhere: the listening bar shows at the top of the screen ([below](#talking-to-nodie-record)). Again while listening: finished speaking. Again while she thinks or answers: stop her and listen anew. Back or Home: cancel |
| Red | Choose the main and inset apps; stop screen-in-screen when active |
| Green | Switch remote controls between the main and inset apps |
| Yellow / Blue | Move the inset to the next corner / change its size |

Toasts appear in their own always-on-top window, so they show over a playing app.

While the system's sound is muted, Sofa shows a **Muted** badge: next to the clock on Home, and
in the top-right corner over an app (top-left if a screen-in-screen inset is there). A toast says
"Sound muted" or "Sound on" when it changes. The desktop's own volume display is hidden under
Sofa's full-screen windows, so without this a muted TV looks like a silent video. Sofa only
reads the state (`pactl`); Mute and the volume buttons still belong to the desktop.

![Home with the Muted badge](docs/screenshots/home-muted.png)

Switching apps pauses the one you leave (MPRIS), and so does going Home: the app
stays open where it was, and Play on Home resumes it. Netflix and Prime Video ignore the
MPRIS pause, so going Home also sends them Ctrl+Shift+F7 first, which Sofa's browser extension
turns into a pause (`hotkeys.pause`). Home waits at most 0.7 s for that: if the Home button is
held longer, the key isn't sent (logged as `pause key … not sent`) and only MPRIS is tried. Nod.ie is never
paused, and nor are games, unless a game opts in with `pauseWhenLeft = true` (see Games). If an app the launcher opened
loses all its windows, the home screen comes back.

Music is different: TIDAL and Spotify keep playing when you switch to another app, open
Nod.ie or go Home, so you can listen while doing something else (the log says
`TIDAL keeps playing (pauseWhenLeft = false)`). You can still reach it:

- Talking to Nod.ie (Record or "Hey Nodie") pauses it while she listens and answers, whatever
  is in front (an app, Nod.ie or Home), and plays it again afterwards. It stays paused if an
  app was opened or switched to meanwhile (so it doesn't play under that app), or if she
  paused or played something. Going Home, or asking her anything else, plays it again. Music
  that was already paused stays paused.
- On Home or with Nod.ie in front, the remote's Play/Pause, Stop, Next and Previous go to the
  last app you used. If that app isn't playing and the music is, they go to the music instead.
  A second press then goes to that music too, so Play/Pause pauses it and plays it again.
  This lasts until you open or switch to an app.
- Asking Nod.ie to pause or play reaches the music too. "Pause" goes to the music when nothing
  in front is playing (Home, Nod.ie, a paused video, a game or a camera). "Play" goes to the
  music when there is nothing in front to play again (Home, Nod.ie, a stopped video, a game or
  a camera). A video playing in front keeps "play", rather than start the music under it.

A kept app keeps playing when you open another app that plays sound, so two soundtracks can
play at once (TIDAL under a film, say). Pause the music first (Play/Pause on Home), or set
`pauseWhenLeft = true` on it.

**Only one plays in the background.** The kept app you leave playing (going Home or switching
apps) becomes the background item. Any other kept app still playing behind it is paused over
MPRIS, so leaving Spotify playing pauses the TIDAL you left earlier. Opening a kept app pauses
nothing: only leaving it does, so TIDAL plays on under Spotify until you leave Spotify. A kept
app you leave paused changes nothing, and if it was the background item it stays that, paused.
Going Home from screen-in-screen leaves both of its apps, so the same rule applies to them.
Games, cameras and Nod.ie (under any id: an entry with `catalogue = "nodie"`, or Nod.ie's own
program or window) are never touched, and neither is the app in front, nor the one under the
slide-up Menu. If the music already behind won't pause, or Sofa can't tell whether it did (its
player or status can't be read), it stays the background item and a toast says **Couldn't
pause …**. These decisions are taken one at a time, in the order you made them, together with
the strip's buttons and the remote's Play/Pause on Home; one overtaken by a newer switch, Home,
Menu or open is decided again rather than pausing the app you have just chosen. Each decision is
a `Background: …` line in the log.

**Playing in the background, on Home.** While there is a background item, Home shows a small
strip at the top, between the greeting and the clock: the app's tile picture and name, its title
and artist when its player gives them (MPRIS), and three buttons. Press **Up** from the top row
of tiles to reach it, **Left/Right** to choose a button, **OK** to press it and **Down** to go
back to the tiles.

- **Pause / Play** pauses or plays it (MPRIS; nothing is played while the screen is locked).
  Play first pauses anything else playing behind (other kept apps, and the last app you used,
  which the remote's Play may have resumed), so only one plays. A player that has stopped isn't
  started from here: open the app to choose something.
- **Stop** pauses it and takes the strip away: it is no longer the background item. If Nod.ie
  had paused it to listen, or starts listening while Stop is being done, it isn't played again
  when she has answered (until you play it yourself). If it won't pause, or Sofa can't tell, the
  strip stays and a toast says **Couldn't pause …**.
- **Open** brings the app to the front, unless you have moved on (opened something else) since
  pressing it.

A button applies to the app the strip shows: if another has just taken its place, the press is
ignored and the strip catches up. The strip also goes when the app is closed or loses its player. The remote's Play/Pause on Home
works as before (above).

**Menu → Keep playing when I leave: On / Off** sets this from the remote, for the app the
slide-up menu is over. It writes `pauseWhenLeft = false` (On) or `true` (Off) into that app's
`[[apps]]` entry in `config.toml`, keeping your comments and each line's own line ending, and the
change applies at once (the very next time you leave the app). It is
offered only for web and desktop apps that have their own `[[apps]]` entry: not for games
(Steam games and Roblox are found, not listed), cameras or Nod.ie. If the file can't be changed
safely (an unusual layout, say), a toast says so and nothing is changed.

**Menu → Close apps…** lists the apps Sofa sees running (the green dots on Home), each with its
tile picture, its name and **Playing** when its player says so. Left/Right choose one and OK
closes it, as Menu → Close does: a silent app at once, a playing one only after a second OK on
**Close X? OK again**. Whether it is playing is checked when you press OK, on every window of the
app (minimised ones too, all read at once and then once more); one that started playing after the
list was shown, or whose player, windows or processes can't be read, asks too. The second OK
confirms exactly what was asked about: if the app's windows or processes have changed since (or
its id now names another app), it asks again. Nothing is torn down before that answer, so moving
on leaves screen-in-screen as it was. The close reaches exactly the windows, processes and Flatpak
instances found, never Nod.ie's (nor an app Sofa started as her), even if `config.toml` is
reloaded meanwhile. Closing the app the menu is over returns to Home; closing another
leaves you in the list, which is read again. Back returns to the menu. Nod.ie (under any id) and apps with
`keepOnClose = true` are listed as **Keeps running** and can't be closed here. Cameras, the
Docker view and Lightning Piggy aren't listed. Closing the background item takes Home's strip
away at once.

Each app's `pauseWhenLeft` setting in `config.toml` decides; leaving it out means `true`
(paused), except for TIDAL and Spotify, and for games: a game is left untouched unless
it sets `pauseWhenLeft = true` itself (see Games):

```toml
[[apps]]
id = "tidal"
catalogue = "tidal"
pauseWhenLeft = true     # pause TIDAL when you leave it, like a film

[[apps]]
id = "audible"
catalogue = "audible"
pauseWhenLeft = false    # keep this one playing behind other apps and Home
```

As with `keepOnClose`, the catalogue's `pauseWhenLeft = false` applies only while the entry
keeps the catalogue's `type`. A `tidal` entry changed to `type = "desktop"` is paused when
left unless it sets `pauseWhenLeft = false` itself.

Developer note: `src/main/media-hold.ts` (`MediaHold`) is the "pause now, resume exactly that
later" primitive behind the voice bar (`voice-ask.ts`, wired in `index.ts` as `mediaRoutes`).
`hold()` pauses the app in front (not games, not Nod.ie) and remembers what it paused, only
once the pause is confirmed:

- Over MPRIS the player must go from Playing to Paused.
- For Netflix and Prime Video the browser extension pauses on Ctrl+Shift+F7. It answers in the
  window title (`[sofa:paused-…]` or `[sofa:idle-…]`, with a new token each time).

At the same time it pauses, by MPRIS only, each kept app (`pauseWhenLeft = false`) that is
playing behind it (`AppManager.keptWindows`, `kept-music.ts`). It keeps one whose Pause was
sent but not yet seen to take. `release()` resumes only what it paused. For the app in front
it uses MPRIS `Play` while still Paused, or Ctrl+Shift+F6 `hotkeys.resume`, which plays only
a video the extension itself paused. It does nothing there if another app or Home is in front
by then. Music behind is played again only if it is Paused at that moment, and only when the
voice bar asks (`resumeBehind`: its own rule, above). Nothing is played while the screen is
locked: it asks right before each Play. Each hold has an owner (Record, or one `dictate`): a
release lets go of its owner's hold only, and a new owner takes over what is already paused.

`src/main/background-player.ts` (`BackgroundPlayer`) is the "only one background item" rule and
Home's strip. `AppManager.pause` calls `onKeptLeft` for a kept app it leaves playing; `left()`
then makes it the background item if its player is Playing, and pauses (confirmed, by MPRIS) any
other kept app Playing that isn't in front. Home's 3-second timer and Home being shown call
`refresh()`, which reads the player (title and artist from `playerDetails` in `now-playing.ts`)
and forgets the item once its app or player has gone (a status that can't be read keeps it).
Leaves, sweeps, strip commands, every remote button on Home (`exclusive()`) and the voice hold's
hold and release (`MediaHold`) share one queue (`media-queue.ts`). The background rule's turns
wait until navigation has settled: `AppManager.beginNavigation()` counts an open, Home, Menu, Back
from Menu, screen-in-screen and strip Open until the app in front is set, and moves
`AppManager.generation` at both ends; the hold's turns don't wait (a navigation may wait on them),
and no turn waits longer than 5 s. Each command carries the generation from when it was pressed.
Every Pause and Play is sent by `PlaybackController.send(player, action, guard)`, which reads the
status, asks `guard()` (stale: nothing changes, whatever the status), and for Play asks the lock
and `guard()` again right before the D-Bus call, in the same turn: the guard says no once the
generation or `inFront()` has changed or a navigation is under way, and players are compared, not
app ids (no player of an app in front is paused, even under another id). `inFront()` is the app in
front, the app under the slide-up Menu, and the screen-in-screen pair only while Home doesn't cover
it. A status, player or player owner that can't be read is never taken as Paused or "none". Strip
Stop marks the app with `MediaHold.stopped` only as its guard lets the Pause go; a voice release
never plays it again (`allow(app)` lets go of every player name it was stopped under). A sweep is
committed (`MediaHold.forget(player)`) only once what it was for has happened; the hold's release
asks the same before each Play. On Home, the remote's buttons are checked again before any key,
player command or desktop fallback (same generation, Home still in front); Play/Pause looks at
every window of the app and, before a Play, pauses what else plays behind. A strip Open carries
its generation into `AppManager.open` (`expectGeneration`), which refuses once Sofa has moved on.
`goHome` marks the apps it leaves (`leaving()`), so an older leave waiting its turn doesn't pause
them first; Back from Menu sets the app in front again (`returnedTo`). Closing (Close apps and the
panel's Close app) is `AppManager.resolveClose` then `closeTarget`: windows, processes and Flatpak
instances (`flatpak kill` by instance id, never app id) found once, Nod.ie by window class, program
and the app Sofa started; Close apps' second OK must bring back the snapshot's `closeToken`. `isAssistant`
(`assistant.ts`) tells Nod.ie by id, catalogue, window class or program. The page's side is
`src/renderer/src/lib/background-strip.ts`; the Menu toggle's writer is
`editAppPauseWhenLeft` in `config-writer.ts`. Menu → Close apps… is `src/main/close-apps.ts`
(which apps are listed, which keep running) and `src/renderer/src/lib/close-apps.ts` (OK, the
confirmation and the focus); AppManager's `onClosed` calls `BackgroundPlayer.forget`.

Opening an app from Home shows a black cover until its window is active and
fullscreen, with an eight-second timeout for slow or nonfullscreen apps. Record and
"Hey Nodie" come first: the cover goes when the voice bar comes up, and an app opened
while Nod.ie is listening or answering gets none. The app opens just the same.

Jellyfin starts with its native TV interface in fullscreen. For desktop apps or
websites without arrow navigation, choose **Menu → Remote pointer**. Arrows move
the cursor (hold to accelerate), OK clicks, CH +/− scroll, and Back exits pointer
mode. Home, Menu and changing the focused window also release pointer controls.

While Sofa is running, the mouse pointer hides everywhere on the display after
three seconds without movement, over apps and the desktop as well as Home, and
returns as soon as the mouse moves. It comes back for good when Sofa quits.

With a mouse, push the pointer against the bottom edge of the screen while an app
is in front and the panel slides up, as it does for Menu. Click a tile or a
button to use it, or click anywhere above the panel to go back to the app. The
edge does nothing on the home screen, on the bare desktop or in remote-pointer mode.

Closing or quitting Sofa closes apps opened or brought forward through Sofa in
that session, including Nod.ie. Apps never opened through Sofa remain untouched.
Set `keepOnClose = true` on an app to keep it running explicitly.

On Home, Down from the last tile row enters the bottom controls. Left/Right
select Screen-in-screen, Nodie, Menu, Help or Power; OK activates the selected control and
Up returns to the app grid. Back from Nodie's main window returns to Sofa Home.

Select a text field in an app, then press **Input** (or **Menu → Keyboard / mic**).
The keyboard keeps numbers above the letters, switches between letters and
symbols, and includes Space, Delete, Type text, Search and Cancel. **Type text**
types the words into the field; **Search** types them and then presses Enter.

To speak instead of typing, press Up from the number row to reach the microphone
beside the text box, then OK to start and OK again to stop. Dictation is opt-in,
stops after 15 seconds, and sends audio to the local Whisper endpoint at
`127.0.0.1:8100`. Sofa first checks who is listening there: the recording is
only sent, and the words only used, when that program runs as you, as root or
as a system account (below 1000). Anyone else's, such as another signed-in
account's, is refused with "Dictation service isn't trusted". If your speech
service runs as an ordinary account, name it in `config.toml` (above the first
`[section]`) with `dictation_service_uid = 1001` (the number `id -u NAME`
prints). The words arrive without the commas and full stops speech
recognition adds, and Search is selected, so one more OK runs the search. Closing
the keyboard releases the microphone.

![On-screen keyboard with the microphone beside the text box](docs/screenshots/keyboard-mic.png)

The microphone
hardware path still requires a person to test it; synthetic speech verified that
the local transcription service responds.

Audible opens the UK library and its Cloud Player; override its URL for a
different marketplace. Fountain opens its listener feed at `fountain.fm/feed`.
Both use the same per-app persistent-profile arrangement as the other web apps.

Prime Video, Netflix, Audible and Fountain use Sofa's bundled navigation
extension in their dedicated browser profiles. Arrows select controls and title
cards, OK opens them, and a bright outline identifies the selection. Moving the
mouse restores the pointer. Video-player keys and text editing stay native.
YouTube keeps its own TV interface. Set `remoteNavigation = false` on an app to
disable the extension for that app.

The extension has no extension API permissions or background process and is
restricted to the listed streaming-site domains. Sofa enables browser developer
mode only in these separate profiles, while the browser is stopped, to load the
bundled extension. Existing profile preferences and login storage are preserved;
the user's ordinary browser profile and password-manager extensions are not changed.
The production launcher does not open a browser debugging port.

To restart Sofa after installing a new version, run `sofa-launcher --restart`: it keeps the
apps open (see [Restart for an update](#restart-for-an-update)). `scripts/restart-user.sh`
does the same; `scripts/restart-user.sh --close-apps`
quits completely first (`sofa-launcher --quit`, which closes the session's apps), then starts
Sofa again, through systemd when the unit is there. Power → Close hides Sofa after closing the session's apps;
Home/Power can reopen it while it remains resident.

### Crash recovery

- **A Sofa window** (Home, the panel, toasts, the muted badge) whose page dies, hangs or fails
  to load is reloaded: after 0.5 s, 2 s, then 5 s, at most 3 times in 5 minutes. If it still
  fails, the launcher is started again.
- **An uncaught error in the launcher** is logged and the launcher is started again. An
  unhandled promise rejection is only logged. Lines start with `Recovery:`.
- **At most 3 such restarts in 5 minutes**, with or without systemd; the times are kept in
  `~/.local/state/sofa-launcher/restarts.json`. After that the error is logged and Sofa keeps
  running rather than leave a bare desktop. Before a recovery exit Sofa undoes
  screen-in-screen and saves its state (2 s at most).
- **Who starts it again:** systemd, when Sofa runs as `sofa-launcher.service` (written by
  `--setup-user`): 2 s after the process ends with an error. A process that dies outright
  (killed, segfault) is restarted at most 5 times in 5 minutes, then the unit stays failed
  (`systemctl --user status sofa-launcher`). Started any other way, Sofa relaunches itself,
  without replaying an `open …` command. `sofa-launcher --quit` and Power → Close are not crashes.
- **At login** the autostart entry runs `systemctl --user start sofa-launcher.service` and,
  if that fails, starts the launcher directly as before. It first copies `DISPLAY`,
  `XAUTHORITY`, `XDG_SESSION_ID` and the seat into systemd, since a user service is not part
  of the login session. Should `XDG_SESSION_ID` still be missing, Sofa asks logind for the
  account's graphical session (`loginctl show-user <uid> -p Display`), for the lock checks,
  Log off and Switch account alike.
- **Open apps survive a crash restart** (the unit uses `KillMode=process`): a film keeps
  playing and Nod.ie stays open; the new launcher finds their windows again. So do they across
  `sofa-launcher --restart`. An ordinary quit (`--quit`, `systemctl --user restart`) still closes
  the session's apps, Nod.ie included.
- **Quit** gives cleanup 5 s, then saves its state and exits anyway. X11 helper commands (`xdotool`, `xprop`,
  `xset`) are stopped after 3 s without an answer.

### Restart for an update

After installing a release, restart Sofa without closing what is open:

```bash
sudo sofa-update <version> && sofa-launcher --restart
```

`sofa-launcher --restart` asks the running launcher (through the same single-instance channel
as `--quit`) to leave the way a crash recovery does: it undoes screen-in-screen and saves its
state (2 s at most), but does **not** close the session's apps. A film keeps playing and Nod.ie
stays open; the new launcher adopts their windows, as after a crash, and "Hey Nodie" listens
again. Under `sofa-launcher.service` it exits with status 75 and systemd starts the new version
2 s later; started any other way, it relaunches itself. It is not counted as a crash
(`restarts.json` is left alone), and the command clears systemd's failed state and start count
(`systemctl --user reset-failed`) first, so deploys don't use up the unit's 5 starts in 5 minutes.

The command waits for the old launcher to leave and the new one to appear (up to 20 s each),
starting the unit itself if systemd hasn't. It exits non-zero only when Sofa isn't running at
the end. If the old launcher hasn't left after 20 s, it says "the running Sofa didn't restart",
quits it the ordinary way (closing its apps) and starts Sofa. With no launcher running, it
starts one.

**Updating from 0.9.23 or earlier closes the apps once.** Those launchers don't understand the
request: they would treat it as an empty command and go Home over the film. So `--restart` reads
the running launcher's version first (from `$XDG_RUNTIME_DIR/sofa-launcher/running.json`, or
`now-playing.json` for older launchers). If the version is older than 0.9.24 or unknown, it
quits that launcher completely and starts the new one, and says the apps close this time. Every
update after that keeps them open.

`scripts/restart-user.sh` does the same: it makes the same version checks, on the running and
the installed launcher, then hands over to `sofa-launcher --restart`.
`scripts/restart-user.sh --close-apps` is the old, complete restart: `--quit` first, which
closes the session's apps. Avoid
`systemctl --user restart sofa-launcher.service` for deploys: systemd stops Sofa the ordinary
way, which closes the apps.

Device evidence and remaining acceptance checks are recorded in
link:docs/TV_ACCEPTANCE.adoc[TV acceptance checks].

## Edit home screen

Choose **Menu → Edit home screen** to show or hide tiles with the remote. It
lists three sections, **Apps**, **Games** and **Cameras**, as a grid of tiles
with each item's own artwork and name:

- A **tick** in the corner means the tile is on the home screen; a faded, grey
  tile with an **empty circle** is hidden.
- Arrows move across a section and between sections; **OK** shows or hides the
  selected tile, and the home screen behind changes at once. **Back** returns to
  Settings. Reordering is not possible here (the order is `config.toml`'s).
- **Apps** lists every catalogue app (except games), whether or not `config.toml`
  mentions it, plus your own apps. A switched-on catalogue app behaves like any
  other: it opens, appears in the slide-up menu and takes the next 1–9 number
  after the apps from `config.toml`. Apps whose program is missing are marked
  **Not installed** and can't be switched on. Home Assistant and Jellyseerr are
  marked **Needs setup** until `config.toml` gives them their address.
- **Games** lists configured games, Roblox when Sober is installed, and every
  installed Steam game (Steam games in `[games] hidden`, or every detected game
  with `enabled = false`, start hidden).
- **Cameras** lists the camera grid and each camera; without cameras it says how
  to add them.

Ten tiles fit across, and about five rows: thirteen apps, a row of games and up
to nineteen cameras fit without scrolling. Beyond that the list scrolls under a
fixed title, keeping the selected tile in view.

Hidden tiles also leave the slide-up menu and the screen-in-screen chooser, as
`hidden = true` does. A hidden camera (or app) can still be opened by its id,
for example by `sofa-launcher open`.

The choices are saved in `~/.config/sofa-launcher/home.json`, never in your
hand-edited `config.toml`:

```json
{ "version": 1, "hidden": ["netflix", "steam-552990", "camera-front-door"], "shown": ["disney"] }
```

Ids are the launcher's own: the app id (`roblox` for detected Roblox), `steam-<appid>`, `camera-<id>` or
`all-cameras`. A choice in `home.json` wins over `config.toml` (including over
`hidden = true` and `[games] hidden`); only choices that differ from
`config.toml` are stored, so switching a tile back forgets it. The file is
written atomically with mode 600. A missing or damaged file just means "no
choices" and never stops the launcher; ids it doesn't know (a game that is
uninstalled for now) are kept and ignored.

## Games

The home screen gets a **Games** row, between Apps and Cameras, as soon as there
is a game to show. Games have no 1–9 number, and they are left out of the
slide-up menu and the screen-in-screen chooser. With games but no cameras, the
apps keep their grid (six to a row, up to two rows) with the Games row below,
scrolling sideways when it has more than six games; with more than twelve apps,
every row becomes a single sideways-scrolling line as with cameras. With games
and cameras both present, the tiles shrink so all three rows fit; each row
scrolls sideways.
Up/Down move between rows (to the same position in the next row, or its last
tile), Left/Right along a row, and Down from the last row reaches the bottom
controls.

**Steam games** are found automatically: the installed games of the logged-in
user, read from their own Steam folder (`~/.local/share/Steam`,
`~/.steam/debian-installation`, `~/.steam/steam` or `~/.steam/root`) and every
Steam library listed in its `libraryfolders.vdf`. Libraries on a drive that is
not mounted are skipped. Most recently played come first. Each Linux account
has its own Steam folder and its own `config.toml`, so each account sees its
own games with no extra setup. The tile shows the game's header picture,
filling the tile. The list is re-read when the config changes and when Home is
shown (at most every 30 seconds).

Steam's own artwork cache can hold an event or collaboration banner instead of
the game's normal picture, so Sofa downloads each game's official store header
picture from Steam's image server (`shared.cloudflare.steamstatic.com`, then
`cdn.cloudflare.steamstatic.com`) into `~/.local/share/sofa-launcher/game-art/`
and uses that file from then on. Until it arrives (or if it can't be fetched)
the tile shows Steam's cached artwork, or the game's name when there is none.
This is the one case where drawing a tile contacts an outside
service, and all it sends is the game's public Steam number (in the address;
no cookies or account details). Only JPEG or PNG pictures up to 2 MB are
accepted, each request gives up after five seconds, and a game whose picture
couldn't be fetched is retried at most once a day. Switch it off with
`fetchArt = false`; then no requests are made at all and the tile shows
Steam's cached artwork.

Steam's own tools (Proton, the Steam Linux Runtimes, Steamworks redistributables)
are left out. Other non-game entries, such as soundtracks, VR utilities or
Wallpaper Engine, cannot be told apart reliably: hide them by Steam app id
(the number in the game's Steam store URL):

```toml
[games]
enabled = true                      # false: detected games (Steam, Roblox) start hidden (Edit home screen can show some)
hidden = ["431960", "468020"]       # Steam app ids to leave out
fetchArt = true                     # false: never download artwork from Steam (use Steam's cached copy)
```

**Roblox** appears automatically, like Steam games: it runs on Linux through the
[Sober](https://sober.vinegarhq.org/) Flatpak (`org.vinegarhq.Sober`), and as soon
as Sober is installed, system-wide (`/var/lib/flatpak`) or for the user
(`~/.local/share/flatpak`), a Roblox tile joins the Games row, before the Steam
games. Finding it only checks that Sober's files are there (no `flatpak`
command), on the same schedule as Steam games, so Sober installed while Sofa
runs shows up the next time Home is shown (re-checked at most every 30 seconds).
Like every Flatpak tile, the tile then confirms Sober with `flatpak info`, at
most once a minute. Hide it in Edit home screen (id `roblox`; `[games] hidden`
takes Steam app ids only), or with `[games] enabled = false` along with the
Steam games.

**Your own games**: mark any app with `group = "games"` to put it in the Games
row instead of Apps (`group = "apps"` moves it back). Configured games come first,
in config order, then detected games. To place Roblox yourself, or hide it in
`config.toml`, list it; a configured Roblox (catalogue `roblox`, id `roblox`, or
the Sober Flatpak) replaces the detected one:

```toml
[[apps]]
id = "roblox"
catalogue = "roblox"
```

A game that runs in the browser goes in the Games row too, with a picture of your
choice (a PNG or JPEG on the TV PC; without `art` the tile shows the name):

```toml
[[apps]]
id = "invaders"
name = "Invaders"
type = "web"
url = "https://example.com/invaders/"
group = "games"
art = "/home/tvuser/.config/sofa-launcher/tiles/invaders.png"
```

Any app can have its own picture, not only games: add `art` to an app in the Apps
rows and its tile shows the picture (a 16:10 crop of a PNG or JPEG on the TV PC) instead
of its logo or name, under the same app name. Your picture wins over a built-in logo,
so use it for an app that has none, such as a web app:

```toml
[[apps]]
id = "plebeian-market"
name = "Plebeian Market"
type = "web"
url = "https://plebeian.market/"
art = "/home/tvuser/.config/sofa-launcher/tiles/plebeian-market.png"
```

A changed picture needs no restart. Pointing `art` at another file, or removing it,
shows as soon as `config.toml` is saved. A file overwritten in place is noticed the next
time the config is saved or Home is shown (at most every 30 seconds).

A browser game sees the remote as a keyboard: the arrows, OK as Enter, and Back as
Escape (for other browser apps Back is "go back a page").

**The games remote helper.** Every browser game (`type = "web"` with `group = "games"`)
opens with a small Sofa browser extension (`resources/game-remote`) that makes menus
usable with the remote and can turn OK into Space. It is loaded only into the games' own
browser profiles, so it can run on any site there, and never into other apps or the
full browser.

- **Nothing focused** (the usual state while playing): the arrows, OK and Space go
  straight to the game, untouched. The one exception: a menu screen nobody focused,
  such as a start screen whose buttons only a mouse could reach. If a visible button
  (or a link that stays in the game) sits in the middle of the screen, a fresh OK press
  focuses the most prominent one (buttons first; then the largest, nearest the centre)
  and draws a bright focus ring round it, instead of passing the press on. Header and
  corner buttons (login, sound) are never picked this way, so OK in a game with only
  those on screen still fires. Nor is a link to another site or a new window (a centred
  advert): OK goes to the game.
- **A button focused**: OK presses it (the browser's own Enter). The arrows move to the
  nearest visible button or link in that direction, unless the page handles the arrow
  itself (a game with its own menu navigation keeps it).
- **Back to the game**: focus the helper gave is let go when its button is hidden or
  removed (the start screen went away when the game began), so OK reaches the game
  again. It is also let go when the game takes an arrow while that button stays focused
  (the game is playing). OK then won't pick that button again until the set of buttons
  in the middle of the screen changes (a new screen, such as game over), so a Restart
  button under the game costs one OK each time that set changes. Focus the page gave
  itself is never taken away.

The first OK can't tell a menu from play. In a game with a button in the middle of the
screen during play (a Restart or New game button under the board), that first OK
focuses it rather than firing. If the game then takes no arrows (so the button stays
focused), a second OK presses it. "The set changes" means the buttons themselves, not
how they look. So a game can keep losing OK presses during play if it redraws or
re-creates its buttons, or shows and hides a button in the middle of the screen. For
such a game, turn the menu helper off; `okKey` still works:

```toml
menuHelper = false       # OK and the arrows always go straight to the game
```

Some games fire only on the Space bar. Pallasite is one: in play, FIRE is Space alone,
so OK does nothing. Set `okKey = "Space"` on such a game and OK becomes Space for it (key
`" "`, code `Space`, keyCode 32), held and released with OK, so holding OK keeps firing:

```toml
[[apps]]
id = "pallasite"
name = "Pallasite"
type = "web"
url = "https://pallasite.app/"
group = "games"
okKey = "Space"          # "Enter" (the default) or "Space"
```

OK stays Enter in a text field (typing a high-score name) and on a focused button or
link, which OK presses. `okKey` and `menuHelper` are only for browser games; elsewhere
they do nothing. Sofa writes each game's own copy of the extension, with its settings,
to `~/.local/share/sofa-launcher/game-remote/<id>/` before the game opens (nothing goes
through the game's address or the network). If that copy can't be written, or the
game's browser profile can't be prepared for it, the log says
`games remote helper not loaded` and the game opens without it.

**Stopping a game's music when you leave it.** Games are left exactly as they were when
you go Home or switch apps. A game whose music should stop can opt in with
`pauseWhenLeft = true` (set explicitly; leaving it out keeps the game untouched). Home
then sends the game its own pause key (`hotkeys.pause`) while it is still in front
(waiting at most 0.7 s, as for Netflix), then pauses its player through MPRIS as a
backstop, as for other apps; the log says what came of it. Switching straight to
another app uses MPRIS only. For Pallasite the pause key is `p` (P pauses the game in
play and turns its music down):

```toml
[[apps]]
id = "pallasite"
# ...as above...
pauseWhenLeft = true
hotkeys = { pause = "p" }
```

The pause key is sent whatever screen the game is on. P is a toggle: in play it
pauses, on the pause screen it resumes. Pause the game with Back (Escape) and then
press Home, and the key resumes it behind Home. On a screen where letters are typed,
such as Pallasite's high-score name, it types the letter (a "P" in the name). Coming
back, the game is still paused with its music down until you press P (or Back) again.

OK on a Steam game runs `steam -silent -applaunch <appid>` (Steam is found on
`PATH`, then `/usr/games/steam` and `/usr/bin/steam`; without it there are no Steam
games). Home returns to the launcher and leaves the game running untouched:
games are never sent a pause command or a key when you switch away (unless one opts
in with `pauseWhenLeft = true`, above), and OK on
the tile again brings the same game back. Games get up to two minutes to show a
window (updates, shader compilation) before Sofa says the game didn't open.

Known limitations of this first version:

- Sofa recognises a Steam game's window by the class Proton gives it,
  `steam_app_<appid>`. Linux-native games use their own window class, so Sofa
  does not see their window: after two minutes it reports that the game didn't
  open (while it may be running), the running dot stays off, and OK runs
  `steam -applaunch` again (what Steam does then is untested).
- Roblox runs in the Sober Flatpak, whose window class is `org.vinegarhq.Sober`
  (checked on the TV with `xprop WM_CLASS`). Sober has no full-screen flag, so
  Sofa holds its window full screen.
- **Close** on a game (slide-up menu, or closing the launcher) sends SIGTERM to the
  process that owns the game's window, as for other desktop apps; it never signals
  Steam itself. Whether every game exits cleanly on SIGTERM (and saves) is untested.
- Not yet tested on the TV with a real game: launching, whether the remote's Home
  reaches Sofa while a full-screen game holds the keyboard, and how a game behaves
  when it loses focus.

## Docker containers

The **Docker** tile opens a full-screen view of the TV PC's containers: one card per
container with its icon, name, image and status, grouped under a heading per
compose stack, problems first. Arrows move, **OK** shows details (status text,
state, stack, service, image, container id), **Back** closes the details and then
the view. The view re-reads the status every 10 seconds while open; the tile's
dot (red if anything is red, else amber if anything is amber, else green) is
refreshed at most once a minute while Home is on screen.

| Colour | Word on the card | Meaning |
|---|---|---|
| 🔴 red (✕ octagon) | unhealthy · failed · dead | running but its health check fails; exited with an error code; dead |
| 🟠 amber (! triangle) | starting · restarting · paused · created | not ready yet, or held |
| 🟢 green (✓ circle) | healthy · running | running and healthy, or running with no health check |
| ⚪ grey (■ ring) | stopped | exited with code 0, 137 or 143: what `docker stop` / `compose down` leave |

Set it up in `config.toml`:

```toml
[[apps]]
id = "docker"
catalogue = "docker"

[containers]
file = "/var/lib/docker-status/containers.json"   # absolute path
```

Without `[containers]` the tile shows **not set up**.

**Why a file, not Docker:** the launcher runs as the unprivileged TV user, and Docker
access is root-equivalent. Even a read-only Docker API proxy is not safe:
`GET /containers/{id}/json` returns every container's environment variables,
including secrets. So a system service on the TV PC writes just the fields the
view needs to a JSON file the TV user can read, every 15 seconds (atomically); the
launcher only reads that file. It never talks to Docker.

The file is a JSON array of
`{"Id", "Names", "Image", "State", "Status", "Health": {"Status"}, "Project", "Service"}`
(the Docker Engine API's names; `Project` and `Service` are the compose labels,
empty when not set), plus three optional fields: `Description` (a sentence),
`Cpu` (percent of one core) and `Mem` (bytes in use). An `Update` object (`{Available, Current, Latest, Kind, Checked}`)
is passed on from an update checker's JSON file when `SOFA_UPDATES_FILE` points at one.
[`docs/examples/container-status.sh`](docs/examples/container-status.sh) is a
writer that produces all of it. It is treated as untrusted: at most 2 MB and 500 entries,
every field validated and length-capped, unknown fields ignored. If a read fails
(missing, unreadable, invalid JSON), the view keeps the last good data, greyed,
with the error. If the file is more than a minute old, the view says the status is
stale: its writer may have stopped. Either way the tile's dot is at least amber.

**Descriptions.** A card shows what its container is for when the status file says
so, and the details panel shows it in full. The example writer takes it from a
compose label, falling back to the description the image itself carries
(`org.opencontainers.image.description`, which many published images set):

```yaml
services:
  sonarr:
    labels:
      sofa.description: "Finds new TV episodes and files them in the library."
```

**Last 24 hours.** The details panel (OK on a card) shows a status strip for the
last day with the share of time the container was running normally, and, when the
file publishes `Cpu` and `Mem`, a line for each. The launcher records this itself:
it reads the status file once a minute, whatever is on screen, and keeps ten-minute
slices in `~/.local/state/sofa-launcher/containers-history.json`. A slice shows the
worst status seen in it, so a short outage stays visible. Time the launcher was not
running, or the file was stale, is drawn as **No reading**, never guessed.

![A container's details: description, status over 24 hours, CPU and memory](docs/screenshots/containers-details.png)

**Updates.** If the status file carries an `Update` object for a container
(`{"Available": true, "Current": "1.2.3", "Latest": "1.2.4", "Kind": "pinned", "Checked": "2026-11-19T04:30:00Z"}`;
`Kind` is `pinned`, `floating` or `local`, and `Available` may be `null` when
nothing could be compared), its card gets an arrow-in-a-ring marker, the header
counts the updates, and the details panel shows the versions and when the
registry was checked. The launcher only displays this: it never updates anything.

**Restarting a container (optional, for chosen accounts only).** The view is
read-only unless you set up the restart service in
[`docs/examples/container-restart/`](docs/examples/container-restart/): a systemd
socket that restarts one named container and does nothing else (no stop, no remove,
no other Docker command). The launcher still never talks to Docker; it sends
`restart <name>` to that socket and shows the one-line answer.

- **Who may restart** is decided by the system, not the launcher: only members of
  the socket's group (`sofa-docker` in the example) can open it. For any other
  account the details panel has no Restart button, and the socket would refuse
  them anyway.
- **Which containers:** any that is running, except those whose compose file sets
  the label `sofa.restart: "false"`. The service checks both itself. It never
  starts a container that was stopped.
- **On the remote:** OK on a card, → to **Restart**, OK, then → and OK again on
  **Restart now**. The confirmation starts on **Cancel**, so a second OK by reflex
  does nothing.

```bash
sudo groupadd --system sofa-docker
sudo gpasswd -a tvuser sofa-docker          # each account that may restart; log out and in again
sudo install -m 755 docs/examples/container-restart/sofa-container-restart /usr/local/sbin/
sudo install -m 644 docs/examples/container-restart/sofa-container-restart.socket \
                    docs/examples/container-restart/sofa-container-restart@.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now sofa-container-restart.socket
```

Set `User=` in the service file to an account in the `docker` group (not the TV
user), then tell the launcher where the socket is:

```toml
[containers]
file = "/var/lib/docker-status/containers.json"
restart_socket = "/run/sofa-container-restart.sock"
```

Anyone holding the remote in a session of an allowed account can restart
containers, so keep shared logins out of the group.

![Asking before a restart](docs/screenshots/containers-restart.png)

**Updating a container (optional, opt-in, for chosen accounts only).** The same service
script can also update a container to its newer image, through a **separate socket and
group**: restarting re-runs code that is already there, while an update runs new code from
the image's publisher, so who may update is decided separately (`sofa-update`, not
`sofa-docker`).

- **Which containers:** only compose services whose compose file opts in with the label
  `sofa.update: "true"`, and only while they are running. Leave databases out unless you
  want them updated from the sofa. The status writer publishes `Updatable` from the label,
  and the service checks the label itself.
- **What it does:** `docker compose pull <service>`, then `docker compose up -d --no-deps
  --no-build <service>`, with the project's own compose files (from the container's compose
  labels): one service, never a build, nothing else in the stack. It answers *updated to
  the newer image*, *already up to date*, or why it could not.
- **In the launcher:** when the details show **Update → Available** for an opted-in container
  and this account may update, **Update** appears beside **Restart**. The confirmation names
  the image and the change (`2.18.4 → 2.18.5`, or the image digests for a floating tag such as
  `valkey/valkey:9`) and starts on **Cancel**.

```yaml
services:
  sonarr:
    labels:
      sofa.update: "true"
```

```bash
sudo groupadd --system sofa-update
sudo gpasswd -a tvuser sofa-update          # each account that may update; log out and in again
sudo install -m 755 docs/examples/container-restart/sofa-container-restart /usr/local/sbin/
sudo install -m 644 docs/examples/container-restart/sofa-container-update.socket \
                    docs/examples/container-restart/sofa-container-update@.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now sofa-container-update.socket
```

The service's account (`User=`, in the `docker` group) must be able to read those stacks'
compose files and `.env`. Then:

```toml
[containers]
update_socket = "/run/sofa-container-update.sock"
```

The launcher offers **Update** only to an account that can open that socket: the system
decides, not the launcher. Anyone holding the remote in a session of such an account can
update the opted-in containers, so keep shared logins out of `sofa-update`.

Stacks whose names share a first word with another stack are shown together
(`t3-stack`, `t3-host-relay` → **t3**); containers without a stack go under
**Other**. Inside a stack, cards drop the stack's prefix (`nextcloud-db` → `db`).
Icons come from [dashboard-icons](https://github.com/homarr-labs/dashboard-icons),
bundled with the app (never downloaded at run time); a container without one gets
a two-letter monogram.

The packaged AppArmor profile is electron-builder's `flags=(unconfined)` profile
(it only adds `userns` for Chromium's sandbox), so it does not restrict which files
the launcher reads. Ordinary file permissions apply: the TV user must be able to
read the file.

`--demo-screen=containers` shows the view with 85 fictional containers;
add `--demo-containers-error` for the unreadable/stale state and `--demo-docker` to
put the tile on the demo Home.

## Lightning Piggy

The **Lightning Piggy** tile opens a full-screen, child-friendly view of
[Lightning Piggy](https://lightningpiggy.com) wallets, in the Lightning Piggy app's
colours and card designs. Each wallet is a big graffiti piggy that fills with gold as its
balance grows (1,000,000 sats is a full piggy), holding a little Genesis Piggy display with the
balance in sats, and a goal bar to the next round number. No prices are fetched.

It is **read-only**: Sofa only ever asks a wallet for `get_balance` (and `get_info`). It has
no way to pay, make invoices or anything else; an allow-list in
[`src/main/nwc-client.ts`](src/main/nwc-client.ts) refuses every other method, and a test
checks it. In the wallet, give the connection **only** the `get_balance` permission ("read
balance"), plus `get_info` if the wallet asks: those are the only two methods Sofa sends.
Never give it `pay_invoice`, `pay_keysend`, `multi_pay_invoice`, `make_invoice` or any other
permission. Then, even if the connection string ever leaked, it could only read the balance.

Add the tile in `config.toml` (or show it from **Edit home screen**):

```toml
[[apps]]
id = "lightning-piggy"
catalogue = "lightning-piggy"
```

With the remote: **◀ ▶** (or **1–9**) switch piggy; **OK** on a piggy opens **Rename**,
**Change card** and **Remove** (which asks first, with Cancel highlighted); **OK** on
**Add a wallet** starts adding one; **Back** steps out, then returns Home. Balances are read
when the view opens and every minute while it is on screen, never while it is hidden.

**Adding a wallet.** In the wallet app, create a Nostr Wallet Connect connection (a
`nostr+walletconnect://…` code), then:

- **From your phone** (the usual way, and what the add screen opens on). The TV shows a QR
  code: scan it with the phone's own camera, and a page opens on the phone (it must be on the
  same home network as the TV). In the wallet app, create a connection with only `get_balance`
  (and `get_info` if it asks), copy it, paste it on that page and press
  **Add**; the TV goes straight on to naming the new piggy. The page is served by Sofa itself,
  only while the add screen shows the code: a one-time address with a random 128-bit token
  (`http://<TV's address>:8765/pair/<token>`), closed as soon as a wallet is added, the screen
  is left (or Home goes behind an app), after 5 minutes, after 5 failed tries, or when Sofa
  quits. The connection goes from the phone straight to Sofa's main process and is added
  exactly as a scanned code is; the TV's screen never sees it, and it is never logged. The page
  loads nothing from anywhere else and runs no scripts. If the TV has no home-network address,
  the screen says so; use one of the ways below. Fixed-focus TV cameras (a Kinect, say) can't
  read the dense QR codes wallets show, which is why this is the default.

  **Use it only on your own home Wi-Fi, never on guest or public Wi-Fi.** The page is plain
  HTTP: the connection string travels from the phone to the TV **unencrypted** across your
  home network, where anyone who can watch that network's traffic could read it. (Once it
  arrives, Sofa stores it encrypted, below.) This is one more reason to give the connection
  only the balance permission. To limit who can reach the page, Sofa listens only on the TV's
  home-network address, not on every interface, and answers only devices with a private
  (`10.*`, `172.16–31.*`, `192.168.*`) or link-local address; everyone else gets a bare 404.

  **Firewall.** The page listens on TCP port 8765 (change it with `piggy_pairing_port` in
  `config.toml`, above the first `[section]`). If the TV PC runs a firewall that drops incoming
  connections (Ubuntu's `ufw` with its default policy does), allow that port from your home
  network once, for example:

  ```sh
  sudo ufw allow from 192.0.2.0/24 to any port 8765 proto tcp comment 'Sofa: Lightning Piggy pairing'
  ```

  (with your own home network's range in place of `192.0.2.0/24`). Nothing listens on the port except while the add screen
  shows its code.
- **Use the TV camera instead**: scan the wallet's own QR code with a camera plugged into the
  TV PC. The preview is zoomed in on the middle of the picture. The **Zoom** bar along the
  bottom of the picture shows the zoom (1×, 2×, 3×, the chosen one in gold); **◀ ▶** (or
  **−** / **+**) changes it, and the new zoom flashes big in the middle for a moment. The code
  goes inside the square. Hold the phone about an arm's length away: a fixed-focus TV
  camera is blurry closer than that. The scanner reads the middle of the camera's full-HD
  picture at full resolution, so even a small, dense code works, and it copes with a phone
  screen washed out in a dark room. While scanning, Sofa also tunes the camera itself: a
  webcam's own exposure (compensation, exposure time or brightness), zoom and autofocus, when
  it offers them; for the Kinect, whose feed offers none, the Kinect webcam bridge's
  `/run/kinect-webcam/exposure` file (written only if the bridge made it; starts at `-1.5`).
  Exposure follows what the scanner sees: down when the target square is blown out, up when
  it's too dark, a step at a time, and once a setting has proved too bright it isn't
  returned to for the rest of the scan (unless the scene clearly changes). Each change is
  one line in Sofa's log (`Piggy camera: exposure -2 (saturated 30%)`). The camera's own settings go back when
  scanning stops or Sofa quits, and the Kinect file goes back to what it held before (also
  if the screen crashes). If the screen crashes mid-scan, a webcam's settings are put back
  at the start of the next scan.
  If there are several cameras, **▲ ▼** switches between
  them. The camera is used only while the scan screen is open and is
  switched off as soon as you leave it (or Home goes behind an app). The QR code is decoded
  in the screen's own process (jsQR), and the decoded string is sent once, straight to Sofa's
  main process, which checks and stores it; the screen does not keep it.
- **Paste on this PC**: copy the code on the TV PC, then choose **Paste on this PC** (or press
  Ctrl+V). Sofa's main process reads the clipboard itself, and clears it once the wallet is
  saved.

On the add screen, **◀ ▶** move between **Use the TV camera instead** and **Paste on this
PC**, and **OK** chooses; **Back** from the camera returns to the phone code (a new one), and
**Back** again leaves. Then name the wallet (an on-screen letter grid, or type on a keyboard)
and pick its card.

**Where the connection is kept.** A connection string holds a key that can spend from the
wallet, so it never goes into `config.toml`, logs, toasts, local control or now-playing.
Apart from the one scanned string above, the screen never handles it (the phone page sends it
to the main process, not to the screen), and the stored secret is
never sent back to it: the page only gets each wallet's id, name, card and balance.
The string is checked strictly, encrypted with the desktop keyring (Electron `safeStorage`:
KWallet or the GNOME keyring) and saved in `~/.config/sofa-launcher/lightning-piggy.json`
(mode 0600), with only the name and card in plain text. Removing a wallet deletes its saved
connection. Without a working keyring Sofa refuses to save one rather than fall back to plain
text. The keyring is only touched when a wallet is added or read, so opening Lightning Piggy
with no wallets never brings up a keyring (KWallet) prompt. To revoke access entirely, delete the connection in the wallet app.

`--demo-screen=piggy` shows three made-up wallets (`piggy-empty`, `piggy-add` and
`piggy-scan` for the other screens; the add screen shows a made-up address and token, with
nothing listening, and the scan screen draws a placeholder, never a camera).

## Screen-in-screen

Choose **Screen-in-screen** on Home or in the app panel, select the main app,
then select a different app for the inset. Both keep running; **Green** switches
which one receives arrows and OK. **Yellow** cycles corners and **Blue** cycles
30%, 40% and 50% inset widths. **Red** stops and restores both windows. Open
Screen-in-screen again for named controls or to choose a different pair.

This resizes the original app windows, preserving their browser profiles and
rendering paths. It requires X11 and Python 3. Window-management checks passed
on the TV PC's KWin with temporary native windows; real-service playback and
DRM compatibility still need device testing. See
[the implementation and test notes](docs/SCREEN_IN_SCREEN.adoc).

Camera insets stay pinned above Home and newly opened apps. Sofa temporarily hides
the inset while its panel, toasts, menus, logout confirmation or remote guide are open,
then restores it without taking focus. Edge popups can still appear beneath the
inset; Sofa cannot detect external browser menus. Opening an app
changes the base while keeping the camera, corner and size in memory until you
press **Red** or choose **Menu → Screen-in-screen → Close second screen**.
The pinned viewer never takes keyboard focus; the remote controls the foreground
app. Camera insets cannot be selected for remote input or expanded for browsing.
Closing the base app keeps the camera pinned. Selecting its own tile shows
“Already pinned”. Closing Sofa removes the inset. Nothing is restored after restarting Sofa.

App-as-inset pairs also remain active on Home, though Sofa covers them. Opening a
different app ends the pair and restores both windows. Only Sofa's own isolated
Home Assistant camera viewer supports pinning across app switches.

Camera viewers request a still through Home Assistant's authenticated camera proxy
while live video connects, then fade to live video on the first decoded frame.
A failed still request leaves the usual connecting/error display. Credentials stay
in the main process and authenticated request headers; snapshots reach the viewer
as JPEG data URLs. Camera signaling sockets remain scoped to individual sessions.

Camera tiles on the home screen show each camera's latest still through the same
proxy (a small, about 480 px wide JPEG), fetched when Home appears and about once
a minute while it stays in front, a few cameras at a time; nothing is requested
while an app is in front or before Home Assistant is connected. Cameras with a
still come first in the Cameras row (after **All cameras**), in config order; a
camera whose still can't be fetched keeps its icon. The row only reorders while
the remote isn't on it, so the selected tile never jumps.

While Home is in front, the tiles of **mains-powered** cameras then play live,
muted, over their still. **Battery cameras keep the still**, refreshed about
once a minute as above, because a live tile would hold the camera awake. A
camera counts as battery-powered when Home Assistant has a battery sensor for
it: `sensor.<name>_battery`, where `<name>` is the camera's entity without a
trailing `_live_view`, `_fluent`, `_clear` or `_snapshot` (so
`camera.barn_live_view` looks for `sensor.barn_battery`). Until Home Assistant
has answered, every tile shows stills. To decide yourself, set
`live_tile = true` or `live_tile = false` for that camera in `config.toml`. The
log records each decision once (`Camera barn: home tile still (battery)`,
`Camera door: home tile live (camera.door_fluent)`). A tile that is playing no
longer has its still refreshed. Stills for a Ring camera come from its "Last
recording" entity (`camera.<name>_last_recording`) when Home Assistant has one,
since a Ring "Live view" entity can't give stills. On a live tile: the still (or icon) stays until the first frame and comes back
if the stream fails or stalls, and a failed tile tries again after 5 seconds,
then 10, 20, 40 and at most every minute. Tiles connect two at a time. Every
tile stream (and every still request) stops as soon as Home is hidden or an app comes to the front, and
starts again when Home returns. Tiles never play sound. The home window asks the
main process for a stream by tile id only; like a camera window it receives
opaque media handles or WebRTC signalling, never the token or a Home Assistant
address. Demo mode (`--demo…`) never streams.

Tiles play each camera's **low-resolution stream** where there is one. Sofa
looks for it in Home Assistant by the Reolink integration's naming: for
`camera.barn_clear`, `camera.barn_live_view` or `camera.barn` it uses
`camera.barn_fluent` (or `camera.barn_live_view_fluent`) when Home Assistant
lists that entity and it is not unavailable; an entity already ending in
`_fluent` is used as it is; otherwise the tile plays the camera's own entity.
The log line for a live tile names the entity chosen.
To choose it yourself, name the entity in `config.toml`:

```toml
[[cameras]]
id = "barn"
name = "Barn"
entity = "camera.barn_clear"            # the full viewer
preview_entity = "camera.barn_fluent"   # the home tile (optional)
live_tile = true                        # optional: true = live, false = stills
```

Opening the camera still shows `entity` at full quality. A low-resolution
entity that is disabled in Home Assistant (Settings → Devices & services →
the camera's device → its disabled entities) is not listed, so enable it there
first. A camera with no second stream plays its one stream on the tile. If a
battery camera's sensor has another name (it was renamed, or its integration
names it differently), set `live_tile = false` for it.

## Browser configuration

Web apps use a Chromium-based browser: Edge, Chrome, Chromium, Brave or Vivaldi.
Choose **Menu → Browser** to use the system default or an installed browser.
The choice is saved in `config.toml` and applies to apps opened afterwards;
already-running apps stay open. Flatpak and Snap browsers are not supported
(on Ubuntu, `chromium-browser` is a Snap; use Edge, Brave, Vivaldi or a Chromium .deb).
Firefox can't be used: web apps rely on Chromium's app windows and per-app profiles.

```toml
[ui]
browser = "default"  # default, edge, chrome, chromium, brave or vivaldi
```

## Screen

With more than one screen (a monitor and a TV, or a laptop plugged into a TV), choose
**Menu → Settings → Screen** to pick the one Sofa appears on. It lists each connected
screen by its connector name (`HDMI-A-1`, `DP-2`), the name the desktop's display settings
use. Home moves there straight away. The pill, the panel and the launch cover follow
Home, and apps opened from Sofa are moved to Home's screen and made full screen there.

**Automatic** (the default) uses the primary screen. A chosen screen that is unplugged
is kept: Sofa uses the primary screen until it is plugged in again, then moves back.

```toml
[ui]
screen = "auto"  # or a connector name, e.g. "HDMI-A-1"
```

`default` reads `xdg-settings get default-web-browser`. If that browser is not
supported or installed, Sofa uses the first installed of Edge, Chromium, Brave,
Vivaldi, then Chrome.

Google Chrome is the last choice: since Chrome 137 it may ignore the command-line
option that loads Sofa's remote helper (arrow navigation in Netflix and Prime Video,
and Back to Sofa home), so a Chrome system default is only used when nothing else is
installed. Choosing Chrome explicitly still works, but those features may be missing.
The deprecated `defaultBrowser = "edge"` is accepted when `browser` is absent.
An app can set `browser = "chrome"` (or any choice above) to override `[ui]`.

Each app has its own persistent profile under `~/.local/share/sofa-launcher/`:
Edge keeps `profiles/<appId>` for existing logins; other browsers use
`profiles/<browserId>/<appId>`. Switching browsers keeps their logins separate.

The catalogue's `edge` id opens the selected full browser with tabs and an address
bar, starting on its new-tab page. Its name and artwork follow the browser choice.
Switch it on in **Edit home screen**, or add:

```toml
[[apps]]
id = "edge"
catalogue = "edge"
```

It keeps its own profile and `sofa-edge` window class. Back sends Alt+Left.
The full browser starts maximised so its toolbar stays visible. The desktop
taskbar may remain visible, depending on desktop settings. The remote pointer
and on-screen keyboard work as in other apps.

## Home Assistant configuration

New installs use `http://homeassistant.local:8123`. Change the Home Assistant
app's `url` in `config.toml` to your own address, for example
`http://192.168.1.50:8123` or `https://ha.example.com`. Camera inputs can also use
`[homeAssistant] url` for their shared connection. Existing configs are preserved.

Web URLs accept HTTPS anywhere. Plain HTTP accepts `localhost`, `127.0.0.1`,
canonical private IPv4 addresses in `10.0.0.0/8`, `172.16.0.0/12` and
`192.168.0.0/16`, and hostnames ending in `.local`, `.lan`, `.home.arpa` or
`.internal`. Public HTTP hosts, IPv6 HTTP, userinfo and alternate numeric IP
spellings are rejected. Camera connections use `ws://` for HTTP and `wss://`
for HTTPS. The browser navigation extension remains restricted to HTTPS
streaming sites.

## Local control

```bash
sofa-launcher open netflix                      # open or bring forward
sofa-launcher open youtube --search "Bluey"     # open at the search results (fresh start only)
```

The running launcher receives the command (single-instance). `--search` works
for Netflix, Prime Video and YouTube when the app isn't already open; desktop
apps ignore it. The text is limited to 200 printable characters.

## Now playing (for Nod.ie)

So that the Nod.ie assistant can answer "what's this?", Sofa keeps a small file
saying what is on screen:

```
$XDG_RUNTIME_DIR/sofa-launcher/now-playing.json     # usually /run/user/1000/…
```

```json
{
  "checkedAt": "2026-12-07T20:15:04.120Z",
  "source": "sofa-launcher", "version": "0.9.9",
  "screen": "app",
  "foreground": { "appId": "jellyfin", "name": "Jellyfin" },
  "pip": null,
  "media": [
    { "appId": "jellyfin", "player": "org.jellyfin.JellyfinDesktop", "state": "playing",
      "title": "S2:E5 The Bells", "artist": null, "album": "Some Series",
      "season": 2, "episode": 5, "positionSec": 754, "durationSec": 2710 }
  ]
}
```

- `screen` is `home` or `app`; `foreground` is the app in front (`null` on Home);
  `pip` names both apps of a screen-in-screen pair and which has the remote.
- `media` lists up to three media players (MPRIS), playing first, with the Sofa
  app each belongs to when Sofa can tell. `season` and `episode` are filled in only
  when the title states them (`S2:E5`, `S02E05`, `Season 2 Episode 5`).
- Only titles, artists, albums and times are shared: never an address, a file
  path, artwork or a picture of the screen. Text is limited to 200 characters and
  the file to 4 KB.
- The folder and file can be read by this login only (modes 0700 and 0600), and
  live in memory: nothing is kept after logging out. The file is rewritten when
  something changes and at least every 20 seconds (treat one older than 90
  seconds as out of date), and deleted when Sofa quits. Without
  `XDG_RUNTIME_DIR` nothing is written.

To switch it off, add this line at the top of `config.toml`, above the first
`[section]` (anywhere lower, TOML reads it as part of that section and the config
is rejected). The file is deleted straight away; the default is `true`.

```toml
share_now_playing = false
```

## Watch history (for Nod.ie)

So that Nod.ie can answer "what YouTube videos was I watching?" and "open the
last video I was watching", Sofa remembers the last 50 things played in its apps:

```
$XDG_STATE_HOME/sofa-launcher/watch-history.json     # usually ~/.local/state/…
```

```json
{ "version": 1, "items": [
  { "id": "9f2c41a07b3e", "appId": "youtube", "appName": "YouTube", "title": "How bridges are built",
    "startedAt": "2026-12-07T19:58:10.000Z", "lastSeenAt": "2026-12-07T20:15:00.000Z", "youtubeId": "dQw4w9WgXcQ" }
] }
```

- An item is kept once it has been **playing for 30 seconds in all** (pauses do
  not count), from the same media-player readings as [Now playing](#now-playing-for-nodie):
  the players are not asked twice. While it goes on playing, `lastSeenAt` moves
  on; the same thing played again straight after is still one item.
- Only players Sofa can tie to one of its apps, with a title, are kept. Nod.ie
  herself and cameras never are.
- Each item holds the app, the title (cleaned as for Now playing) and two times.
  For the **YouTube tile only** it also holds the video's 11-character id, taken
  from the player's address when that is on `www.youtube.com`, `youtube.com`,
  `m.youtube.com` or `youtu.be`. The address itself is never stored, and titles
  are never written to the journal.
- The folder and file can be read by this login only (modes 0700 and 0600); Sofa
  refuses a folder that is a link or belongs to someone else. Unlike Now playing,
  the file is on disk and stays after a restart. A damaged file is ignored and
  the history starts empty.
- **Menu → Settings → Clear watch history** forgets everything and deletes the
  file (toast: `Watch history cleared`).

To switch it off, add this line at the top of `config.toml`, above the first
`[section]`. Recording stops and the file is deleted straight away; the default
is `true`. It is independent of `share_now_playing`: either works without the other.

```toml
watch_history = false
```

Nod.ie reads and reopens items through the `recent` and `resume` requests below.

## Nod.ie off screen: microphone and camera off

Nod.ie only listens and watches while you can see her. Sofa tells her when she
leaves and returns to the screen by running her own launch command (the `nodie`
tile's `command`, by default `~/.local/bin/nodie-desktop --tv`) with one more
switch, which is handed to the running Nod.ie and never starts or shows her:

```
~/.local/bin/nodie-desktop --tv --presence=away    # off screen: microphone and camera off
~/.local/bin/nodie-desktop --tv --presence=here    # back: restores only what "away" turned off
```

- **Here**: Nod.ie is the app in front, or either window of a
  [screen-in-screen](#screen-in-screen) pair (to keep her with you over a film,
  put her in the corner).
- **Away**: anything else. Another app in front, Home or the slide-up panel
  over her (also over a pair she is in), a locked screen, logging off.
- **Her own window in front**: shown from her tray icon or hotkey, or started
  by hand, Nod.ie can be in front without Sofa having opened her. Sofa looks at
  the window in front every few seconds (a cheap look that starts nothing) and
  tells her "here" while it is hers, and "away" as soon as another window takes
  the front. Never while the screen is locked, on Home or with the panel open;
  if the look fails, she counts as away.
- Sofa uses Nod.ie's socket when she has one, which costs next to nothing:
  one frame on `$XDG_RUNTIME_DIR/nodie/voice.sock`
  (`{"v":1,"type":"presence","value":"away"}`), answered
  `{"type":"ok","presence":"away"}`. Without the socket, or on any other answer
  or none within 2 seconds, it runs the command above instead.
- It is sent on every real change of the screen (an app coming to the front,
  Home, the panel, screen-in-screen starting or ending), even when the word is
  the same as last time: Nod.ie may have been shown by her own tray icon or
  hotkey since. A burst of changes is one send of the newest state, and there
  are at least 2 seconds between sends. A locked screen is noticed within a few
  seconds; if the lock can't be read, it counts as locked.
- A Nod.ie that was restarted by something other than Sofa (her process id
  changed; looked at every 15 seconds) assumes she is on screen, so she is told
  the current word again. "Away" is also repeated every 30 seconds over the
  socket, or every 5 minutes by the command (which starts a whole Nod.ie
  process each time), unless hers is the window in front. "Here" is not repeated.
- Nothing is sent while Nod.ie isn't running. A change is a journal line
  (`Nodie: presence away`); repeats are not. A send that fails is logged and
  tried again after 30 seconds, then 1, 2, 4 and 5 minutes, whether it was
  "away", "here" or the "here" for her own window. Only a real change of the
  screen, or another window taking the front from hers, sends sooner.
- A tile with a different `command` is used as it is: the switch is added to
  the end. It needs a Nod.ie that understands `--presence`.

To switch it off, add this line at the top of `config.toml`, above the first
`[section]`; the default is `true`.

```toml
nodie_presence = false
```

## Talking to Nod.ie (Record)

Record asks Nod.ie without opening her window, on Home and over any app. Sofa
pauses what is playing, opens its own microphone and streams it to Nod.ie's
voice service (`$XDG_RUNTIME_DIR/nodie/voice.sock`; the contract is
`docs/SOFA-VOICE.adoc` in Nod.ie). She answers aloud. A bar at the top centre of
the screen, over whatever is in front, shows her picture with her voice ring:

| The bar says | Meaning |
| --- | --- |
| LISTENING | The microphone is open. With a Nod.ie that offers live words (`partials` in her `ping`) the words she has heard so far show as you speak, the newest two lines; otherwise "Listening…" |
| THINKING | She has heard the end (about a second of quiet, or Record again) and is working on it. What she heard is shown |
| NODIE | Her answer, while she says it and for about 6 seconds after. "Not spoken" when she could not say it aloud (muted, no voice): it then stays up longer, to be read |
| Didn’t catch that | Nothing was heard, or she did not answer. The bar goes after a moment |

- **Record again** while listening means "I have finished". While she is
  thinking or answering it stops her and listens anew. **Back** cancels (and does
  nothing else); **Home** cancels and goes Home.
- **What was playing** is played again after her answer, and after an error or
  a cancel. It stays paused when she changed the screen (opened an app, started
  or closed screen-in-screen, searched, went Home), when she asked before doing
  so ("Search YouTube for…?"), and after Home. Only what Sofa itself paused is
  ever played again, in the same app and window.
- **The microphone** is the PipeWire echo-cancelled source when there is one (a
  source whose name contains `echo-cancel` or `ec_source`), otherwise the
  default microphone; **Menu → Settings → Microphone** shows which, and the
  journal says so too (`Voice: microphone …`). See
  [Echo cancelling](#echo-cancelling) below. It is
  recorded (`pw-record`, 16 kHz mono) only while the bar says LISTENING and is
  closed the moment listening ends, so the desktop shows no microphone in use at
  any other time (unless ["Hey Nodie"](#hey-nodie-wake-word) is listening, which
  its own dot shows). Sound goes only to Nod.ie on this PC, never to a file.
- **A locked screen** (or the login screen) refuses: nothing is recorded or
  shown. A lock during an ask cancels it.
- If she sends nothing for 2 seconds while listening or thinking, or listening
  and thinking pass 60 seconds, the ask is cancelled.
- The bar takes no focus and lets clicks through. While it is up, banners
  (`notify`, below) wait and are shown afterwards; Sofa's own short messages
  stack under it. With "reduce animations" on in the desktop's settings the
  ring is still (the rim only).
- The journal has states, codes and lengths (`Voice: result (heard 12 chars,
  reply 16 chars, spoken, sofa open done) · stay paused`), never what was heard
  or said.
- Without Nod.ie's voice service (she isn't running, or is an older Nod.ie),
  when she is busy, or when her own window is on screen with its microphone
  live, Record does what it did before: it sends her talk key, or on Home
  starts her.

To go back to that for every press, add this line at the top of `config.toml`,
above the first `[section]`; the default is `true`.

```toml
voice_bar = false
```

### Echo cancelling

The TV's own sound reaches the microphone, so without help Nod.ie hears the
film as well as you. PipeWire can take the TV's sound back out of the
microphone ("echo cancelling"): it makes a second microphone, the
echo-cancelled one, and Record uses that when it is there.

**Menu → Settings → Microphone** shows what Record listens with and lets you
change it from the sofa:

![Settings → Microphone](docs/screenshots/settings-microphone.png)

| Row | Shows |
| --- | --- |
| Microphone | The microphone in use, by PipeWire's description of it, e.g. "Echo-cancelled microphone (Kinect)". For reading only |
| Echo cancelling | **On** or **Off**; OK switches it. **Not available** (and it cannot be chosen) when PipeWire has no echo-cancelled source, with "Set up PipeWire echo cancellation to use it" underneath |

The choice is kept in `config.toml` as `voice_echo_cancel`, above the first
`[section]`; Sofa writes the line for you. The default is `true`.

```toml
voice_echo_cancel = false
```

| `voice_echo_cancel` | Echo-cancelled source | Record listens with |
| --- | --- | --- |
| `true` | there is one | the echo-cancelled source |
| `true` | none | the default microphone |
| `false` | none | the default microphone |
| `false` | there is one, and the default microphone is another | the default microphone |
| `false` | there is one, and it is the default microphone | the first real microphone that is not echo-cancelled |

An output's monitor is never taken for a microphone. Switch it off when the
echo-cancelled microphone hears you worse than the plain one (to compare them),
or when you listen on headphones. Sofa only chooses which source to record
from: it never changes PipeWire's settings or files.

#### Setting it up (the TV PC)

Echo cancelling is PipeWire's, not Sofa's, and is set up once per PC. On the TV
it is a drop-in file for the account Sofa runs as,
`~/.config/pipewire/pipewire.conf.d/60-echo-cancel.conf`:

```
context.modules = [
  { name = libpipewire-module-echo-cancel
    args = {
      library.name = aec/libspa-aec-webrtc
      # Take what the default output (the TV) is playing as the sound to remove,
      # so nothing has to be played through a special output.
      monitor.mode = true
      audio.rate = 16000
      audio.channels = 1
      capture.props = {
        # Your microphone: its name in `pactl list short sources`.
        target.object = "alsa_input.usb-YOUR_MICROPHONE"
      }
      source.props = {
        # Sofa finds the source by this name.
        node.name = "echo-cancel-source"
        node.description = "Echo-cancelled microphone (Kinect)"
      }
    }
  }
]
```

| Setting | Why |
| --- | --- |
| `library.name = aec/libspa-aec-webrtc` | The WebRTC canceller, which ships with PipeWire |
| `monitor.mode = true` | The sound to remove is read from the default output's monitor |
| `capture.props` `target.object` | The real microphone to clean up (on the TV, the Kinect's microphone array) |
| `source.props` `node.name = "echo-cancel-source"` | The name Sofa looks for (`echo-cancel` or `ec_source` in a source's name) |
| `source.props` `node.description` | What Settings → Microphone shows |
| `audio.rate = 16000`, `audio.channels = 1` | What Record sends Nod.ie: 16 kHz, one channel |

Then restart PipeWire and look for the new source:

```bash
systemctl --user restart pipewire pipewire-pulse wireplumber
pactl list short sources | grep echo-cancel
```

Settings → Microphone now shows it, with Echo cancelling **On**. On the TV the
echo-cancelled source is also the system's default microphone
(`pactl set-default-source echo-cancel-source`), so other programs get it too;
that is why switching Echo cancelling off looks for the real microphone rather
than taking the default.

## Hey Nodie (wake word)

With a Nod.ie that has her wake word set up, saying "Hey Nodie" does what
Record does, with no button: the voice bar appears, what is playing pauses, and
she listens, answers and lets it play again by the same rules as
[Record](#talking-to-nodie-record). Anyone in the room can use it, children
included.

Where Sofa listens is one setting, in **Menu → Settings → Hey Nodie** or at the
top of `config.toml` (above the first `[section]`):

```toml
wake_word = "home"     # "home" (the default), "always" or "off"
```

| `wake_word` | Sofa listens for her name |
| --- | --- |
| `"home"` | Only while Sofa's home screen is in front. Opening an app stops it at once; coming Home starts it again |
| `"always"` | On Home and over every app |
| `"off"` | Never. The microphone opens only when you press Record |

- **The microphone dot.** A small orange microphone in the top-left corner of
  the screen shows for exactly as long as the wake word has the microphone
  open: on Home and, in "always" mode, over apps. It takes no focus and lets
  clicks through. No dot means Sofa is not listening for her name.
  It glows gently with what the microphone hears (after echo cancelling): only
  a loudness number reaches it, and no sound is kept.
- **Privacy.** While the dot shows, the microphone (the one Record uses: see
  [Echo cancelling](#echo-cancelling), and **Settings → Microphone**; the sound
  is sent as recorded, with nothing added to it) is streamed to
  Nod.ie's voice service on this PC, which listens for "Hey Nodie" and keeps
  only the last two seconds in memory. Sofa keeps nothing: no sound is kept,
  and no words are written to a file (unless you switch on
  [voice transcripts](#voice-transcripts-opt-in)) or to the log, which has states and codes only
  (`Wake: armed`, `Wake: heard`, `Wake: disarmed (an app is in front)`). The
  microphone is open only while the dot shows or the voice bar says LISTENING,
  and `pgrep pw-record` finds nothing at any other time.
- **It never listens** on a locked screen or at the login screen. Sofa hears
  the desktop announce the lock (logind and the screen saver, over D-Bus) and
  closes the microphone at once; it also looks every 3 seconds, and a lock that
  can't be read counts as locked. Nor does it listen
  while logging off, switching account or quitting, in demo mode, with
  `voice_bar = false`, or while an ask is already running. Pressing **Record**
  while it is listening stops it and starts the usual Record ask; it listens
  again when that ask is over.
- **It needs** Nod.ie's voice service with `wake` in her `ping`. Without it
  nothing is recorded and no dot shows; Sofa looks again every minute. If she
  declines (her own setting is off, or her window is on screen) Sofa waits for
  the next change of what is in front, or a minute. If her service goes away
  Sofa tries again after 2 seconds, then 4, up to once a minute.
- **"Pause" and "play".** Asked only that, she pauses or plays the app in front
  (`media`, [below](#control-from-nodie)) and says nothing: the bar shows
  "Paused." or "Playing." for a moment, with no "not spoken" hint, and Sofa
  never plays again what it had paused to listen. This works after Record too.
- Sofa tells Nod.ie whether Home or an app is in front (`screen`, on her voice
  socket) whenever that changes and every 30 seconds, so her own "home screen
  only" setting agrees with Sofa's. The lock screen counts as an app.

### Answering her (follow-ups)

When her spoken answer asks something back ("There are 412 films in Jellyfin.
Want me to check what's new?"), Sofa listens for your answer straight away, so
"yes" is enough: no "Hey Nodie" and no Record. It works after Record and after
"Hey Nodie".

![The voice bar: her question, then listening for the answer](docs/screenshots/voice-follow-up.png)

- **When.** "Hey Nodie" and then a pause: she says a quiet "Yes?", and Sofa
  listens for what you say next. Otherwise, her answer was spoken aloud and asks for a reply: Nod.ie says so
  (`"expectsReply": true` in her result), or, when she doesn't say either way,
  her last sentence ends with "?". `"expectsReply": false` means no.
- **How.** Only after she has finished speaking (her result comes once she
  has; Sofa waits a moment more), the bar says LISTENING with "Listening for
  your answer…" (just "Listening…" after "Yes?"), and it is the same ask as Record: the same microphone, live
  words, and what was playing stays paused. Your answer goes to her as a Record
  ask does, so it needs no name.
- **Nothing said.** Nod.ie ends the listen herself after about 4 seconds with
  no speech (Sofa gives up after 6 seconds if she hasn't). A Nod.ie that offers
  `noSpeechMs` in her `ping` is asked to wait 8 seconds for a follow-up's first
  words instead (Sofa then gives up after 9). Either way the bar goes quietly
  (no "Didn't catch that"), what was paused plays again as after her answer,
  and "Hey Nodie" listens again. **Back** or **Home** stops it at once.
- **Not** after any other quiet answer ("Paused."), one she could not say
  aloud, an error, or one that changed the screen; not with
  `wake_word = "off"` unless you began with Record; not over an app when
  `wake_word = "home"`. At most three answers in a row are listened for, then
  it is "Hey Nodie" (or Record) again.
- The journal has one line when it listens and one when it ends:
  `Voice: follow-up listening (reason: prompt|flag|question)`,
  `Voice: follow-up ended (no speech|no speech after words|heard|cancelled|mic failed|error: <code>)`.
  Opening an app in "home" mode while it waits or listens stops it at once.
  Never the words.

**Interrupting her (barge-in).** With a Nod.ie that offers it (`barge` in her
`ping`), every ask (begun with "Hey Nodie", Record or a follow-up) keeps the
microphone open while she thinks and speaks (the dot shows): say "stop" to stop her (the bar
goes and what was paused plays again), or "Hey Nodie" to ask something new
straight away (over an app too, whatever `wake_word` says, with what was
paused still paused). With a Nod.ie that does not offer it, nothing changes; the
journal says `Voice: she stopped (you said stop)` or
`Voice: she stopped to listen (Hey Nodie)`.

### Voice transcripts (opt-in)

To check afterwards what was asked and what she replied, Sofa can keep a short
transcript of each answer, whether it began with "Hey Nodie" or Record. It is
off by default. Switch it on in **Menu → Settings → Hey Nodie → Keep a
transcript of what Nodie hears** (Off, 24 hours or 7 days), or at the top of
`config.toml` (above the first `[section]`):

```toml
voice_transcripts = 24     # "off" (the default) or a whole number of hours, 1 to 168
```

Any other value counts as off, with a warning in the log.

```
$XDG_STATE_HOME/sofa-launcher/voice-transcripts.jsonl     # usually ~/.local/state/…
```

One JSON line per answer:

```json
{"at":"2026-12-07T20:15:00.000Z","source":"wake","heard":"what's the weather tomorrow","reply":"Sunny, 12 degrees.","flags":{"spoken":true,"quiet":false,"resume":true,"screenChanged":false}}
```

`source` is `wake`, `push` (Record) or `follow-up` (an answer to her question,
[below](#answering-her-follow-ups)). The file is yours alone (directory 0700,
file 0600) and stays on this PC: nothing is sent anywhere or shown on screen,
and the words never go to the log, which keeps its lengths-only `Voice: result`
line. Answers older than the period are dropped when Sofa starts, on each
answer and every hour; switching it off deletes the file.

![Settings → Hey Nodie, with the transcript setting](docs/screenshots/settings-hey-nodie-transcript.png)

## Control from Nod.ie

The Nod.ie assistant (or any program of the same login) can ask Sofa to open an
app, full screen or in screen-in-screen, to pause or play what is in front, or
to show a short banner over whatever is playing, through a local socket:

```
$XDG_RUNTIME_DIR/sofa-launcher/control.sock     # usually /run/user/1000/…
```

Send one line of JSON ending in a newline (4 KB at most), read one line of JSON
back; Sofa then closes the connection. Every request carries `"v": 1`.

```bash
echo '{"v":1,"cmd":"pip","inset":"front-door"}' | nc -U -q1 "$XDG_RUNTIME_DIR/sofa-launcher/control.sock"
```

| Request | What it does |
|---|---|
| `{"v":1,"cmd":"list"}` | The tiles on the home screen and what is showing (below) |
| `{"v":1,"cmd":"open","appId":"netflix"}` | Open full screen, exactly like choosing the tile (a camera opens its viewer) |
| `{"v":1,"cmd":"pip","inset":"front-door"}` | Put a camera or an app in the corner, over the app in front |
| `{"v":1,"cmd":"pip","inset":"youtube","base":"jellyfin","corner":"top-left"}` | The same with a named main app and corner |
| `{"v":1,"cmd":"search","appId":"youtube","query":"peppa pig"}` | Open a web app on its search results (a tile that `list` marks `searchable`, such as YouTube, Netflix or Prime Video). An app already open is restarted on the results. The words are cleaned as for `--search` and never logged |
| `{"v":1,"cmd":"recent"}` | The [watch history](#watch-history-for-nodie), newest first (below). `"appId":"youtube"` keeps one tile's items; `"limit"` is 1–20 (10 by default) |
| `{"v":1,"cmd":"resume","id":"9f2c41a07b3e"}` | Open an item from `recent` again: a YouTube video at the video itself, anything else by searching its app for the title. An app already open is restarted |
| `{"v":1,"cmd":"pip-close"}` | End screen-in-screen and keep the main app; `"keep":"inset"` keeps the other one |
| `{"v":1,"cmd":"home"}` | Like the Home button |
| `{"v":1,"cmd":"media","action":"pause"}` | Pause the app in front; `"action":"play"` plays it (below) |
| `{"v":1,"cmd":"background","value":"snowy-night"}` | Change the Home background, exactly like choosing it in Menu → Background: saved to `config.toml` and shown at once. `value` is one of Sofa's own background ids (below): never a file or an address |
| `{"v":1,"cmd":"background"}` | Which background is on, and the ones there are (below) |
| `{"v":1,"cmd":"dictate","appId":"sofa-market"}` | Listen once for the web app in front and answer with the words (below): `{"ok":true,"text":"coffee beans"}` |
| `{"v":1,"cmd":"notify","text":"Dinner is ready","source":"nodie","icon":"nodie"}` | Show a silent banner at the top of the screen, over whatever is playing (below) |

- `base` defaults to `"current"`: the app in front (Nod.ie herself counts), or
  the last app when Home is showing. With nothing open the answer is `no_base`.
  `corner` is `bottom-right` (the default), `bottom-left`, `top-right` or `top-left`.
  Asking again for a pair that is already showing only moves the inset.
- `list` answers
  `{"ok":true,"tiles":[{"appId":"netflix","name":"Netflix","type":"app","running":true,"searchable":true},{"appId":"front-door","name":"Front door","type":"camera","running":false}],"screen":"home","pip":null}`.
  `type` is `app` or `camera` (All cameras is a camera). `"searchable":true` marks
  the tiles `search` works on: web apps with a search page, built in or from
  `searchUrl` in `config.toml`. Every other tile leaves the field out. `screen` is `home` or
  `app`; `pip` is `null` or `{"base":{"appId","name"},"inset":{"appId","name"},"focused":"base"}`.
- `recent` answers
  `{"ok":true,"items":[{"id":"9f2c41a07b3e","appId":"youtube","appName":"YouTube","title":"How bridges are built","at":"2026-12-07T20:15:00.000Z","resume":"exact"}]}`.
  `at` is when it was last seen playing; `id` is opaque and stays the same while
  the item is in the list. `resume` is `exact` when Sofa can open the video itself
  (the YouTube tile, with a video id: Sofa makes the address
  `https://www.youtube.com/tv#/watch?v=<id>` from the stored id, the caller never
  sends one), `search` when Sofa can search the app for the title, and `none` when
  it can't reopen it (e.g. a desktop app such as Jellyfin). Items of tiles no longer on the home screen are
  left out. Like `list` it is not rate limited; unlike `list` it answers `locked`
  while the screen is locked. With `watch_history = false` both requests answer `invalid`,
  `Watch history is off`.
- `background` with a `value` answers `{"ok":true}` and shows the toast
  "Nodie: background Snowy night"; a `value` that is not a background id answers
  `invalid`. Without a `value` it changes nothing and answers
  `{"ok":true,"value":"midnight","options":[{"id":"midnight","name":"Midnight"},{"id":"snowy-night","name":"Snowy night"}]}`
  (`options` lists all twenty-one, in the menu's order); that question is not rate
  limited, and like `recent` it answers `locked` while the screen is locked.
- `resume` of an item whose app has no search page and no video id (Jellyfin,
  say) answers `invalid`, `Can’t reopen that`.
- `media` pauses or plays the app in front: in screen-in-screen, the one the
  remote controls. `action` is `"pause"` or `"play"` and nothing else
  (`"toggle"` is reserved and answers `invalid`). Netflix and Prime Video are
  paused and played through Sofa's browser extension, everything else through
  the app's media player (MPRIS). The answer is `{"ok":true}` when it is now
  paused (or playing), also if it already was. It goes to the music left
  playing behind instead (an app with `pauseWhenLeft = false`, such as TIDAL),
  by its media player, when there is such music and one of these is true:
  - Home, one of Sofa's own screens, Nod.ie, a game, a camera or an app with no
    player is in front.
  - It is `"pause"`, the app in front is paused or stopped, and the music is
    playing.
  - It is `"play"`, the app in front is stopped, and the music is paused (or
    the voice bar paused it). A video playing in front keeps `"play"` as
    "already playing".
  `"pause"` goes to the first playing music, else the one the voice bar paused,
  else one already paused (`ok`). `"play"` goes to the one the voice bar
  paused, else the first playing, else the first paused. The answer is
  `no_base` when Home, one of Sofa's own screens or nothing is in front and
  there is no such music. It is `invalid` for an app that can't be paused or
  played (a game, a camera, Nod.ie herself, an app with no player) when there
  is no such music.
  It shows no toast, counts towards the 10 requests a minute like any other
  command, and answers `locked` while the screen is locked. During a voice
  ask, Sofa does not afterwards play again what it paused to listen.
- `dictate` lets a web app of your own offer "search by voice": its server, running
  as the same user on the TV PC, asks Sofa to listen once, and gets the words.
  - `appId` must be a web app on the home screen, and the one in front, with Sofa's
    panel closed. Anything else answers `invalid`. It says who is asking, but proves nothing: any program
    running as this user can send it, as with every command here.
  - A bar at the top of the screen says LISTENING, with the app's name, for as
    long as the microphone is open, then WORKING while the words are worked out.
    What is playing is paused meanwhile, as for Record, and plays again afterwards
    if the app is still in front. Nothing plays while the screen is locked, and
    after a lock it stays paused: press Play.

    ![The bar while a web app's dictation listens, and while it is turned into words](docs/screenshots/dictation.png)
  - Listening ends about 1.2 seconds after you stop speaking, when you press OK
    or Record, or after 15 seconds. Back stops it and does nothing else. Home,
    Menu, Input, Info, Power and the coloured buttons stop it and do
    what they always do. So does Record while the bar says WORKING: that asks
    Nod.ie. Play/Pause, the other player buttons and the volume
    buttons leave it alone.
  - It also stops when another window comes to the front (even another window of
    the same app), when an app or Sofa's panel is opening, when its tile is hidden
    from the home screen, when the bar can no longer be seen, and at a lock.
  - **Send one request for each press** of the app's microphone button, and
    ignore key repeat (in a web page, `keydown` events with `repeat` set): a
    remote's OK repeats many times a second while it is held.
  - After each time it listened, however that ended, the microphone stays closed
    for 2 seconds, or 3 if a button stopped it. Listening time is limited too: 20
    seconds at one go, which come back at 10 seconds a minute. One listening ends
    when they run out, and with less than 5 seconds left none starts. Both limits
    are shared by all apps, and beyond them the answer is `rate_limited`. Several
    searches in a row are fine.
  - `dictate` never uses up the 10 requests a minute the other commands share. It
    has its own limit of 10 requests in any 5 seconds. Requests answered `busy` or
    `invalid` count towards it; ones refused for being over it don't.
  - Any other command that changes something stops it and then goes ahead. `media`
    has the last word on what was paused: after `pause` it stays paused. `list`,
    `recent` and `notify` leave it alone.
  - It answers `busy` while the voice bar, the on-screen keyboard's microphone or
    another dictation is in use. "Hey Nodie" lets go of the microphone first and
    listens again afterwards. A lock during it answers `locked`.
  - It answers `failed` with a short message when nothing was heard
    (`Didn’t catch that`, after about 6 seconds), when it was stopped
    (`Cancelled`), when the microphone or the speech service is unavailable or
    not trusted, when the bar could not be shown, or when it took too long. The
    answer comes within 30 seconds, so wait at least that long for it.
  - Keep the connection open until the answer comes: closing it stops the
    listening and closes the microphone. A caller that only stops sending still
    gets its answer, possibly with spaces in front of the JSON. With `nc`, use
    `-q35` rather than `-q1`.
  - **Privacy.** The microphone opens only for this request, once the bar is drawn
    and Sofa has checked again that the screen is unlocked and the app is still
    in front. It closes the moment listening ends, or if the bar is lost. The
    recording stays in memory and
    goes only to the speech service on this PC that the on-screen keyboard uses,
    with the same check of who runs it. Nothing is written to a file. The words
    go to the caller and are never logged. The journal shows the app, what
    happened and how long the text was, for example:

    ```
    Dictation: listening for sofa-market
    Dictation: heard the end (silence)
    Dictation: done (12 chars)
    Control: dictate sofa-market ok
    ```

    One that fails, is stopped or is refused gives the reason instead.
    `voice_bar` and `wake_word` do not switch dictation off.
- `notify` shows `text` in a banner at the top centre of the screen for 8
  seconds: over a full-screen app (Netflix in Edge, Jellyfin, a game) and on Home
  alike. It makes no sound, takes no focus and no remote buttons, and nothing
  that is playing is paused. The answer is `{"ok":true}` once the banner is
  accepted.
  - `text` (required) is plain text, never markup: 1–140 characters after
    cleaning. White space, new lines included, becomes single spaces; control
    characters, direction overrides and zero-width characters are removed. Text
    that is then empty or longer than 140 characters answers `invalid` (it is
    not cut short).
  - `source` (required) says who is speaking and must be `"nodie"`.
  - `icon` (optional) may only be `"nodie"`: the banner then carries Nod.ie's
    picture. Without it the banner carries Sofa's icon. No other field is
    accepted: no picture path or address, no duration, no sound.
  - One banner shows at a time. Up to 3 more wait their turn; a fourth pushes
    out the oldest one waiting.
  - At most 4 banners a minute and 2 in any 10 seconds, or the answer is
    `rate_limited`. Each `notify` also counts towards the 10 requests a minute
    of all commands.
  - While the screen is locked the answer is `locked` and nothing is shown; a
    banner still up or waiting when the screen locks is dropped.
  - The words are never written to the log: only
    `Control: notify from nodie (15 chars) ok`.
- Every other answer is `{"ok":true}` or
  `{"ok":false,"error":"…","message":"short text"}`, where `error` is one of:

| `error` | Meaning |
|---|---|
| `unknown_app` | No tile on the home screen has that id (hidden tiles are not offered) |
| `unknown_item` | `resume`: nothing in the watch history has that id (it was cleared, or pushed out by newer items) |
| `no_base` | `"base":"current"` with nothing open, or the inset is itself the app in front; `media` with no app in front and no `pauseWhenLeft = false` music open behind |
| `locked` | The session is locked, or the login screen or another account is showing, or Sofa can't tell. Every request but `list` answers this then, the watch history (`recent`, `resume`) included |
| `busy` | The power menu (log off, switch account) or the button test is open, another request is still running, for `dictate` the microphone is in use (another `dictate` included), or four connections are already open. `notify` interrupts nothing, so it is only refused as `busy` for the connections |
| `rate_limited` | More than 10 requests in a minute (`list`, `recent` and `background` without a `value` are not counted), or for `notify` more than 4 banners in a minute or 2 in 10 seconds. `dictate` is counted on its own: more than 10 requests in 5 seconds, too soon after the last time it listened (2 seconds, or 3 if a button stopped it), or too much listening in the last minutes |
| `invalid` | Not the request format above: wrong `v`, an unknown command, field or corner, the same app twice, a tile screen-in-screen cannot use (Games, Docker), the watch history switched off, an item that can’t be reopened, a `media` action other than `play` or `pause` or an app that can’t be paused or played, or for `notify` text that is empty or over 140 characters once cleaned, or an unknown `source` or `icon`, or for `dictate` an app that is not a web tile in front, or one under Sofa's panel |
| `failed` | Sofa tried and could not (the message says why), or it took over 30 seconds |

What keeps this safe:

- Requests name tiles by id and nothing else: never an address, a command or a
  file. Anything not in the format above is refused.
- The folder and socket can be used by this login only (modes 0700 and 0600).
  Sofa refuses a folder that is a link or belongs to someone else, and removes
  only its own left-over socket. Without `XDG_RUNTIME_DIR` it does not listen;
  the socket is removed when Sofa quits.
- A connection that sends nothing complete for 5 seconds, or more than 4 KB, is closed.
- Each action that changes the screen shows a toast (`Nodie: opening Netflix`,
  `Nodie: Front door in the corner`,
  `Nodie: opening “How bridges are built” on YouTube`) and is written to the journal
  (`Control: open netflix ok`, `Control: resume 9f2c41a07b3e ok`: ids, never titles). The caller is only known to be this login, so
  the toast says who is expected rather than who was checked.

## Appearance

Choose **Menu → Theme → KnowAll green / Nod.ie orange** with the remote.
The choice is saved as `[ui] theme = "knowall"` or `"nodie"` in
`~/.config/sofa-launcher/config.toml`; edits reload live in the home, panel and toast windows.

Choose **Menu → Background** for the home screen backdrop, from a grid of
thumbnails (arrows move, OK chooses). There are twenty-one, all
dark and quiet: gradients and glows (`midnight`, `corner-glow`, `horizon-glow`,
`brand-wash`, `dot-grid`, `near-black`), pictures (`horizon`, `ribbons`,
`smoke-left`, `smoke-right`, `nebula`, `planet`), stage pictures with
silhouettes (`pavement-lights`, `glove-and-hat`, `toe-stand`, `moonlit-night`,
`stage-lean`, `moonwalk`) and, in the last row, three for Christmas
(`snowy-night`, `fairy-lights`, `tree-glow`). Corner glow and Horizon glow
follow the theme colour. The choice is saved as `[ui] background = "planet"`.
Nod.ie can change it too: see `background` under [Local control](#local-control).

Snowy night has snow falling gently behind the tiles: about a hundred small,
soft flakes, never over a tile, a menu or any text, and fainter behind the
greeting and the clock. It moves only while Home is in front: with an app in
front, or Home hidden, it stops and uses no processor time. With the desktop's
"reduce motion" setting on, the flakes are drawn but keep still. To have no
snow at all, set this in `~/.config/sofa-launcher/config.toml`:

```toml
[ui]
background_motion = false   # true (the default): a background that moves may do so
```

| Snowy night | Fairy lights | Tree glow |
|---|---|---|
| ![Home with the Snowy night background](docs/screenshots/home-snowy-night.png) | ![Home with the Fairy lights background](docs/screenshots/home-fairy-lights.png) | ![Home with the Tree glow background](docs/screenshots/home-tree-glow.png) |

![Home screen with the Stage lean background](docs/screenshots/home-stage-lean.png)

Web apps accept HTTPS and local-network HTTP as described in Home Assistant configuration.
The initial Jellyseerr tile uses `http://127.0.0.1:5055` on this PC.

![Home screen with Nod.ie orange](docs/screenshots/home-nodie.png)

## Releasing

Bump the version in `package.json` and `package-lock.json`, review and merge the
change, then tag the merged commit:

```bash
git tag vX.Y.Z && git push origin vX.Y.Z
```

The tag must match `package.json`. The release workflow checks the code, builds
the Debian package, signs a build-provenance attestation for it, and attaches the
`.deb` and `SHA256SUMS` to the GitHub Release.

On the TV PC, **an administrator** keeps a reviewed copy of
`scripts/install-system.sh` in an admin-owned location such as
`/usr/local/sbin/sofa-install`. Download the `.deb` and read its SHA256 from the
Release page through the administrator’s own browser or `gh` session. Install using that
independently obtained checksum:

```bash
sudo sofa-install sofa-launcher_<ver>_amd64.deb <sha256>
```

The release workflow also signs a build-provenance attestation for the `.deb`. The
SHA256 only shows the file matches the Release page; the attestation shows it was
built by this repository's release workflow. `sofa-install` checks it when root has
GitHub CLI 2.49 or later (`gh attestation`; Ubuntu's own `gh` package can be older,
so install it from [GitHub's apt repository](https://github.com/cli/cli/blob/trunk/docs/install_linux.md))
signed in with `sudo gh auth login`. Without that, it prints a warning and relies
on the SHA256 alone. To refuse installing unless the attestation is verified:

```bash
sudo SOFA_REQUIRE_ATTESTATION=1 sofa-install sofa-launcher_<ver>_amd64.deb <sha256>
```

To check a download by hand (any machine with `gh` signed in):

```bash
gh attestation verify sofa-launcher_<ver>_amd64.deb --repo BenGWeeks/sofa-launcher \
  --signer-workflow BenGWeeks/sofa-launcher/.github/workflows/release.yml
```

### Deploying releases without an administrator

Optionally, an administrator can let the TV user install **published releases** without a
password, so updates don't wait for someone with admin rights. Run this once, from a checkout of
the reviewed scripts:

```bash
sudo scripts/setup-self-update.sh <tv-user>      # undo: sudo scripts/setup-self-update.sh --remove
```

It installs `sofa-install` (updated from `scripts/install-system.sh`) and `sofa-update`
(`scripts/update-system.sh`) in `/usr/local/sbin`, both root-owned. It also adds
`/etc/sudoers.d/sofa-update`, which allows the TV user to run that one command, and nothing
else, without a password (checked with `visudo` before it goes in). The TV user then updates with:

```bash
sudo sofa-update <version> && sofa-launcher --restart     # e.g. 0.9.22
```

`sofa-launcher --restart` starts the new version and keeps open apps, such as a film or Nod.ie,
running (see [Restart for an update](#restart-for-an-update)). The first update from 0.9.23 or
earlier closes the apps once, because those launchers can't restart without closing them.

`sofa-update` accepts only a version number:
- It downloads that version's `.deb` and `SHA256SUMS` from this repository's GitHub Release, never
  a PR or branch build and never a file the caller supplies.
- It refuses any version that isn't newer than the installed one.
- The `.deb`'s own version must be the one asked for.
- It hands over to `sofa-install` with `SOFA_REQUIRE_ATTESTATION=1`, so every check above runs:
  SHA256, package name, install path, AppArmor profile, and the signed build provenance, which is
  **required**. A release asset replaced by hand, checksums and all, is refused. This needs root's
  GitHub CLI signed in once: `sudo gh auth login` (a read-only token is enough). Without it,
  `sofa-update` refuses to install.

The trade-off: a release built by this repository's release workflow (that is, from a version tag
pushed by anyone with write access) can then be installed on the TV without an administrator.

On first run, the **TV user** checks the sandbox and then sets up autostart:

```bash
sofa-launcher --self-check    # must print "ok": true
sofa-launcher --setup-user
```

Screen-in-screen also has separate named audio menus for the main and inset app.
Green selects the app for remote input; Sofa tries to route Volume +/− and Mute
to that app while the pair is active. If KDE owns these keys, use the named audio
menus instead (the physical volume keys retain system control). Nodie pairs add
camera, listening and voice-output toggles; these are separate controls.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to contribute. This is a public repository, so **never commit secrets or personal details**. To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Licence

Sofa Launcher is released under the [MIT License](LICENSE).

Streaming-service names and logos shown in the app and screenshots are trademarks of their owners; they are used only to identify each service and are not covered by the MIT licence.
