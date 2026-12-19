import { app, BrowserWindow, clipboard, globalShortcut, ipcMain, nativeImage, safeStorage, screen, session, shell, type IpcMainInvokeEvent } from 'electron';
import { PROJECT_URL } from '@shared/project';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AboutInfo, ActionContext, ActionEvent, CloseAppResult, GlobalAction, HomeItem, HomeItems, KeepPlayingState, PanelState, PanelView, PipState, RunningAppsList, TileState, BannerNote, VoiceBarView } from '@shared/types';
import { AppManager, browserProfileRunning, flatpakRunning, isExecutable, type OpenOptions } from './apps';
import { AppAudio, type AudioAction } from './app-audio';
import { CameraInputs } from './camera-inputs';
import { ContainerStatusSource, NOT_CONFIGURED } from './containers-status';
import { demoStatusReader, fillDemoHistory, withDemoDocker } from './containers-demo';
import { ContainerHistory } from './containers-history';
import { ContainerRestarter, type Restarter } from './containers-restart';
import { verifyContainersView } from './containers-check';
import { verifyPiggyAdd, verifyPiggyView } from './piggy-check';
import { PiggyStore, type SecretBox } from './piggy-store';
import { DEMO_PIGGY_WALLETS, PiggyService } from './piggy-service';
import { getBalanceMsats } from './nwc-client';
import { MAX_NWC_URI } from './nwc-uri';
import { DEMO_PAIRING_URL, lanIPv4, pairingClosedMessage, PiggyPairing } from './piggy-pairing';
import { discoverBrowsers, resolveBrowser, browserTile, type BrowserDiscovery } from './browsers';
import { prepareWebAppProfile } from './web-app-profile';
import { backKeyFor, backToWebApp } from './back';
import { sendKeysToApp, waitForKeysReleased } from './app-keys';
import { homeRequestWatcher } from './home-request';
import { appKeptAfterPinned, appsLeftForHome, homePauseLine, pauseKeyBeforeHome } from './home-pause';
import { talkToNodie } from './nodie-talk';
import { NODIE_ID, NodiePresenceSender, lockProbeSaysAway, nodiePresence, nodieSocketPath, nodieStillAway, presenceCommand, sendPresenceToSocket, type NodiePresence } from './nodie-presence';
import { coverToastGate, launchCover, launchCoverTimeout, requiresFullscreen } from './launch-cover';
import { withLogTime } from './log-time';
import { createSystemMute, muteBadgeBounds, muteBadgeVisible } from './system-mute';
import { guardForeground, holdFullscreen, restoreFullscreen } from './restore-fullscreen';
import { EdgeReveal } from './edge-reveal';
import { IdlePointer } from './idle-pointer';
import { cameraChangeLine, KinectExposure, parseCameraChange } from './kinect-exposure';
import { prepareLaunchCover } from './launch-cover-window';
import { parseOpenCommand, relaunchArgs, searchUrl, validateOpenCommand, type OpenCommand, type ParsedCommand } from './command';
import { ConfigError, parseConfig, SEED_CONFIG, type Config, type ResolvedApp } from './config';
import { validateBackground, validateTheme, validateBrowser, validateScreen, validateEchoCancel, validateWakeWord, validateVoiceTranscripts, writeBackground, writeTheme, writeBrowser, writeScreen, writeEchoCancel, writeWakeWord, writeVoiceTranscripts, validateAppId, validatePauseWhenLeft, writeAppPauseWhenLeft, SettingsChangedError } from './config-writer';
import { nameDisplays, parseMonitors, pickDisplay, type NamedDisplay } from './screens';
import { Debouncer } from './debounce';
import { DEMO_CAMERA_ART, DEMO_STEAM_GAMES, demoArtBitmap, demoCameraHasStill, demoCameraStillBitmap, isDemoMode, screenshotConfig, steamGamesRow } from './demo';
import { CameraStills } from './camera-stills';
import { CameraTiles } from './camera-tiles';
import { detectRoblox } from './sober';
import { findSteamGames, steamBinary, steamGameApps } from './steam';
import { chooseGameArt, GameArtFetcher } from './game-art';
import { artFileKey, artVersion, type ArtSources } from './tile-art';
import { homeCandidates, resolveHome, type HomeCandidate } from './home-items';
import { HOME_FILE, NO_CHOICES, isHomeId, isShown, readHomeVisibility, withChoice, writeHomeChoice, type HomeVisibility } from './home-visibility';
import { DEFAULT_BACKGROUND } from '@shared/backgrounds';
import { FakeMediaController, GdbusMediaController, type MediaController } from './mpris';
import { MprisPlayers, NowPlayingReporter, runtimeDir, screenSnapshot, writeReportFile } from './now-playing';
import { RUNNING_FILE, formatRunning, runRestart, runningVersion } from './restart-cli';
import { restartDeps } from './restart-cli-io';
import { contextFor, decideMenu } from './panel-logic';
import { GraphicalSession, logOff, sessionStateCommand, switchAccount } from './power';
import { createControlDispatcher, hasSearchPage, waitUntilGone } from './control-dispatch';
import { ControlServer } from './control-server';
import { NotifyQueue } from './notify';
import { MediaHold, pauseReportWatcher } from './media-hold';
import { VoiceAsk } from './voice-ask';
import { connectVoice, killMicsNow, micSources, microphoneState, pingVoice, prepareMic, startMic } from './voice-io';
import { micDotBounds, VoiceWake } from './voice-wake';
import { AppDictation, LEFT_FOR_HOME, NO_BAR, OkButton, PLAY_AGAIN, STAY_PAUSED } from './app-dictation';
import { BarWindow } from './bar-window';
import { watchActiveWindow } from './focus-watch';
import { NodieScreenSender, nodieScreen, sendScreenToSocket, type NodieScreen } from './nodie-screen';
import { mediaCommand } from './media-command';
import { MusicButtons } from './kept-music';
import { keepPlayingState } from './keep-playing';
import { keepsRunning, listedForClosing, runningAppRows } from './close-apps';
import { launchIdentity, rowToken } from './launch-identity';
import { LockWatch, sessionObjectPath } from './lock-watch';
import { WatchHistory } from './watch-history';
import { VoiceTranscripts } from './voice-transcripts';
import { isYoutubeTv, youtubeTvWatchUrl } from './web-url';
import { RemotePointer } from './pointer';
import { PipManager } from './pip';
import { cameraDipBounds, pinCamera, pinnedCameraHidden } from './pinned-camera';
import { X11PipWindows } from './x11-pip';
import { WindowHandoff, waitForWindowPaint } from './window-handoff';
import { PanelQueue, Superseded, type PanelStep } from './panel-queue';
import { PanelKeys } from './panel-keys';
import { sandboxReport } from './selfcheck';
import { typeText, pressEnter, transcribe } from './text-input';
import { setupUser } from './usersetup-io';
import { QUIT_DEADLINE_MS, RESTARTS_FILE, lockRequestData, parseLockRequest } from './recovery';
import { startCrashRecovery } from './recovery-electron';
import { DesktopMediaKeys } from './media-keys';
import type { TransportCommand } from './mpris';
import { Watchdog } from './watchdog';
import { FakeWindowManager, XdotoolWindowManager, type WindowManager } from './windows';

// ---- flags -----------------------------------------------------------------
const argv = process.argv.slice(1);
const flag = (name: string) => argv.includes(`--${name}`);
const flagValue = (name: string) => argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const DEV = flag('dev');
const SCREENSHOT = flagValue('screenshot');
/**
 * Demo mode (--demo, --screenshot or any --demo-* flag): fake window manager, no global key
 * grabs, demo config and stand-in games only, and nothing is ever launched (safe on a workstation).
 */
const DEMO = isDemoMode(argv);
const SELF_CHECK = flag('self-check');
// Diagnostic lines carry the time: the launcher may log to a file rather than the journal.
// Only tagged lines, so command-line output such as --self-check's JSON is unchanged.
{
  const plain = console.log.bind(console);
  console.log = (...args: unknown[]) => plain(withLogTime(args[0]), ...args.slice(1));
}
const DEMO_SCREEN = flagValue('demo-screen');
/** `sofa-launcher open <app> [--search ...]` on our own command line (parsed here, in this process). */
const OWN_COMMAND: ParsedCommand = parseOpenCommand(process.argv);

// ---- paths (XDG; no spaces) ------------------------------------------------
const configDir = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'sofa-launcher');
const dataDir = join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'sofa-launcher');
const configPath = join(configDir, 'config.toml');
/** Edit home screen's choices (launcher-managed; config.toml is never rewritten for them). */
const homePath = join(configDir, HOME_FILE);
const rendererHtml = join(__dirname, '../renderer/index.html');
const rendererFileUrl = pathToFileURL(rendererHtml).href;
app.setName('sofa-launcher');
app.setPath('userData', join(dataDir, 'electron'));

// ---- state -----------------------------------------------------------------
let win: BrowserWindow | null = null;
let panelWin: BrowserWindow | null = null;
let toastWin: BrowserWindow | null = null;
/** The "Muted" badge over apps (see syncMuteBadge). */
let badgeWin: BrowserWindow | null = null;
/** The small dot that shows while "Hey Nodie" (or a barge-in ask) has the microphone open (see showMicDot). */
let micWin: BrowserWindow | null = null;
let launchCoverWin: BrowserWindow | null = null;
const pendingToasts: string[] = [];
let toastTimer: NodeJS.Timeout | undefined;
/** When the toast window may next be hidden: the later of the last toast's and the banner's end. */
let toastHideAt = 0;
/** The voice bar is up in the toast window: it stays shown until the bar comes down. */
let voiceBarUp = false;
let quitting = false;
// Reloads a dead Sofa window and starts the launcher again when that does not help. Not for
// one-shot command-line runs, demo or development: there an error is only logged.
const crashRecovery = startCrashRecovery({
  restarts: !DEMO && !SELF_CHECK && !DEV && !['setup-user', 'undo-user-setup', 'quit', 'restart'].some(flag),
  quitting: () => quitting,
  stateFile: join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'sofa-launcher', RESTARTS_FILE),
  beforeExit: () => recoveryCleanup(),
  relaunchArgs: () => relaunchArgs(process.argv),
});
let reloadTimer: NodeJS.Timeout | undefined;
let config: Config = parseConfig('');
let browsers: BrowserDiscovery = { installed: [], defaultBrowser: null };
const browserFor = (a: ResolvedApp) => resolveBrowser(browsers, config.ui.browser, a.browser);
let configError: string | null = null;
/** The X11 window the panel / guide was opened over, to re-activate on dismiss. */
let panelReturnTo: string | null = null;
/** What the panel's window shows while it is up: the slide-up menu, or the screen-in-screen pop-up. */
let panelView: PanelView = 'menu';
/**
 * The panel's transitions, one at a time, newest wins (panel-queue.ts): opening it, its view
 * changing, Back to the app, and a start chosen in the pop-up. A hide at once supersedes them too.
 */
const panelQueue = new PanelQueue();
/**
 * The panel's showing now on screen: each opening, and each switch of its view, is a new one,
 * numbered (`id`, sent with its state) and made by the transition `token`. The pop-up's dismissal
 * says which showing it is for (dismissPanelFrom).
 */
let panelShowing = { id: 0, token: 0 };
/** Transitions under way that will show the panel anew (an opening, Red's request): a dismissal waits for them. */
let showingsPending = 0;
async function makingShowing<T>(work: () => Promise<T>): Promise<T> {
  showingsPending++;
  try { return await work(); } finally { showingsPending--; }
}
function newShowing(): number {
  panelShowing = { id: panelShowing.id + 1, token: panelQueue.current };
  return panelShowing.id;
}
/** The newest screen-in-screen start to begin (its generation): only its own leftovers are stopped. */
let latestPipStart = 0;
/** The app the slide-up Menu was shown over: its "Keep playing" toggle, and Close apps' return to Home. */
let panelAppId: string | null = null;
/** That app's launch identity when the Menu was shown (launch-identity.ts): the toggle applies to it only. */
let panelAppIdentity: string | null = null;
/** The app under the Menu, while the Menu is up. Synchronous: taken before anything is awaited. */
function menuAppId(): string | null {
  return panelOpen() ? panelAppId : null;
}
let panelShownAt = 0;
const windowHandoff = new WindowHandoff();
let guideReturnTo: string | null = null;
let buttonTesting = false;
let keyboardTarget: string | null = null;
let keyboardMicAllowed = false;
let lastStates: TileState[] = [];
let pipStartGeneration = 0;
let cameraInputs: CameraInputs | null = null;
let cameraOrigin: string | null = null;
/** The Docker tile's status file ([containers]); null when not set up. */
let containerSource: ContainerStatusSource | null = null;
/** The optional restart service ([containers] restart_socket); null when not set up. */
let containerRestarter: Restarter | null = null;
/** The optional update service ([containers] update_socket); null when not set up. */
let containerUpdater: Restarter | null = null;
/** What the launcher has seen of each container over the last day (the details panel's charts). */
const containerHistory = new ContainerHistory();
const containerHistoryFile = join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'sofa-launcher', 'containers-history.json');
/** Take a reading this often, whatever is on screen, so the history has no gaps while an app plays. */
const HISTORY_SAMPLE_MS = 60_000;
let historyTimer: NodeJS.Timeout | null = null;
/** Screenshots: --demo-screen=containers (the view) or --demo-docker (the tile on Home). */
const DEMO_DOCKER = DEMO_SCREEN === 'containers' || flag('demo-docker');
/** Detected games of this login: Roblox (Sober) and installed Steam games (the Games row, after configured games). */
let detectedGames: ResolvedApp[] = [];
let gamesScannedAt = 0;
const gameArtCache = new Map<string, { key: string; value: string | null }>();
/** Shown/hidden choices from home.json, and everything Edit home screen can list. */
let homeChoices: HomeVisibility = NO_CHOICES;
/** The tiles on the home screen: the only apps local control may name. */
let visibleIds = new Set<string>();
let homeList: HomeCandidate[] = [];
/** Steam's official header art ([games] fetchArt), preferred over the local cache. Never used in demo mode. */
const artFetcher = new GameArtFetcher({ dir: join(dataDir, 'game-art'), enabled: () => config.games.fetchArt && !DEMO });
/**
 * Latest stills on the home screen's camera tiles, refreshed about once a minute while Home is in
 * front (see syncCameraStills). Nothing is requested without a connected Home Assistant; demo
 * mode draws placeholders and never contacts a server.
 */
const cameraStills: CameraStills = new CameraStills({
  ids: () => DEMO
    ? config.apps.filter((a) => a.type === 'camera' && a.entity !== 'all' && demoCameraHasStill(a.id)).map((a) => a.id)
    : cameraInputs?.stillIds() ?? [],
  // A tile that is playing live keeps the still it has (its placeholder): no need to ask for another.
  fetchStill: (id): Promise<string | null> => DEMO ? Promise.resolve(demoCameraStill(id))
    : cameraTiles.open.includes(id) && cameraStills.get(id) ? Promise.resolve(cameraStills.get(id)!)
      : cameraInputs ? cameraTiles.stillEntity(id).then((entity) => cameraInputs ? cameraInputs.tileStill(id, undefined, entity ?? undefined) : null) : Promise.resolve(null),
  onChange: (appId, value) => { if (win && !win.isDestroyed()) win.webContents.send('camera-still', { appId, value }); },
  log: (message) => console.log(message),
});
/** The camera definitions the stills were fetched for; a change starts them afresh. */
let cameraStillsKey = '';
/**
 * Live pictures on those tiles while Home is in front (see syncCameraStills): each camera's
 * low-resolution stream, asked for by tile id from the home window only. Never in demo mode.
 */
const cameraTiles = new CameraTiles({
  service: () => DEMO ? null : cameraInputs?.service ?? null,
  cameras: () => config.apps.filter((a) => a.type === 'camera' && !!a.entity && a.entity !== 'all').map((a) => ({ id: a.id, entity: a.entity!, ...(a.previewEntity ? { previewEntity: a.previewEntity } : {}), ...(a.liveTile !== undefined ? { liveTile: a.liveTile } : {}) })),
  contents: () => win && !win.isDestroyed() ? win.webContents : null,
  page: process.env.ELECTRON_RENDERER_URL && DEV && !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : rendererFileUrl,
});

const wm: WindowManager = DEMO ? demoWindowManager() : new XdotoolWindowManager();
const panelKeys = new PanelKeys({
  register: (key, press) => globalShortcut.register(key, press),
  unregister: key => globalShortcut.unregister(key),
  released: () => waitForKeysReleased(30_000),
  activeWindow: () => wm.activeWindow(),
  send: (key, repeat) => {
    if (panelOpen() && !keyboardTarget) panelWin!.webContents.send('action', { action: 'panelKey', context: 'panel', key, repeat } satisfies ActionEvent);
  },
  lostFocus: () => {
    if (!panelOpen() || panelWin!.isFocused()) return;
    if (panelQueue.busy || panelQueue.leftoverPending || pipStartInPanel !== null) void focusPanel();
    else hidePanel(false);
  },
});
/** Hides a still mouse pointer over every window, as the home screen does for itself. */
const idlePointer = new IdlePointer(3);
const media: MediaController = DEMO ? new FakeMediaController() : new GdbusMediaController(wm);
const mediaKeys = new DesktopMediaKeys(join(dataDir, 'media-shortcuts.json'), {
  register: (key, callback) => globalShortcut.register(key, callback),
  unregister: key => globalShortcut.unregister(key),
});
let lastTransport = 0;
const remoteExtensionPath = app.isPackaged ? join(process.resourcesPath, 'browser-remote') : join(__dirname, '../../resources/browser-remote');
/** The games helper as shipped; each web game runs its own copy (gameRemoteDir), with its okKey. */
const gameRemoteSource = app.isPackaged ? join(process.resourcesPath, 'game-remote') : join(__dirname, '../../resources/game-remote');
const watchdog = new Watchdog({
  wm,
  launcherInFront: () => launcherInFront(),
  // A pinned camera is unmapped while a menu is over it; its viewer is still open.
  alive: (id) => apps.get(id)?.type === 'camera' && !!cameraInputs?.isOpen(id),
  onGone: (id, seen) => void appGone(id, seen),
  log: (line) => console.log(line),
});
const apps = new AppManager([], wm, {
  dataDir,
  browserExtensionPath: remoteExtensionPath,
  browserFor,
  prepareWebApp: (a, browser) => DEMO ? [] : prepareWebAppProfile(a, browser.id, { dataDir, remoteExtensionPath, gameRemoteSource }),
  managed: {
    open: (a, insetStart) => { if (!cameraInputs) return Promise.reject(new Error('Camera inputs are unavailable')); return cameraInputs.open(a.id, insetStart); },
    close: async a => cameraInputs?.close(a.id) ?? false,
    pause: async a => { if (!(pip.pinned && pip.state.insetId === a.id)) cameraInputs?.pause(a.id); },
  },
  media,
  onToast: toast,
  onStateChanged: () => void pushApps(),
  // An app opened during an ask (from anywhere): the music behind stays paused, not under it.
  onOpened: (a, spawned) => { watchdog.track(a.id, a.wmClass, !spawned); if (a.id === NODIE_ID) nodiePresenceSender.opened(); else voice.appOpened(); },
  onClosed: (a) => { watchdog.untrack(a.id); if (a.id === NODIE_ID) nodiePresenceSender.closed(); },
  onForeground: () => nodieScreenChanged(),
  containers: { ready: () => !!containerSource, status: () => containerTileStatus() },
  log: (line) => console.log(line),
  ...(DEMO ? {} : {
    appRunning: async (a: ResolvedApp, _file: string, args: string[]) =>
      a.flatpak ? flatpakRunning(a.flatpak) : a.type === 'web' ? browserProfileRunning(args) : false,
  }),
  ...(DEMO ? { demo: true, isExecutable: (f: string) => !f.includes('nodie'), flatpakInstalled: async () => true } : {}),
});
const debouncer = new Debouncer(400);
const pointer = new RemotePointer({
  // In pointer mode OK is a click, except while an app's dictation listens: then it ends that.
  register: (key, callback) => globalShortcut.register(key, () => { if (key !== 'Return' || !okButton.press()) callback(); }),
  unregister: (key) => globalShortcut.unregister(key),
  activeWindow: () => wm.activeWindow(),
  command: (args) => new Promise<void>((resolve, reject) => {
    execFile('xdotool', args, { timeout: 2000 }, (error) => error ? reject(error) : resolve());
  }),
});
/** A mouse pushed against the bottom of the screen opens the panel, as Menu does on the remote. */
const edgeReveal = new EdgeReveal({
  cursor: () => screen.getCursorScreenPoint(),
  // The screen the panel opens on: the one Home is on.
  screen: () => homeScreen(),
  // Not in remote-pointer mode: there the arrows move the mouse, and Menu is a button away.
  enabled: () => !launcherInFront() && !panelOpen() && !pointer.active && !windowHandoff.active && !panelQueue.busy,
  reveal: () => void openPanelFromEdge().catch(() => undefined),
});
// What is on screen and playing, for other programs of this login (Nod.ie): see now-playing.ts.
const nowPlayingPlayers = new MprisPlayers(wm, () => apps.list());
// The last things played, kept from the same readings: see watch-history.ts.
const watchHistory = new WatchHistory({
  demo: DEMO || SELF_CHECK,
  enabled: () => config.watchHistory,
  app: (id) => apps.get(id),
  isYoutube: (id) => { const a = apps.get(id); return !!a && a.type === 'web' && isYoutubeTv(a.url); },
  log: (line) => console.log(line),
});
const nowPlaying = new NowPlayingReporter({
  demo: DEMO || SELF_CHECK,
  version: app.getVersion(),
  enabled: () => config.shareNowPlaying,
  snapshot: () => screenSnapshot({
    launcherInFront: launcherInFront(), foregroundId: apps.foreground, lastAppId: apps.lastAppId, pip: pip.state, app: (id) => apps.get(id),
  }),
  readPlayers: (likely) => nowPlayingPlayers.read(likely),
  history: watchHistory,
});
// Nod.ie hidden behind another app or Home must not keep listening: see nodie-presence.ts.
const nodiePresenceSender = new NodiePresenceSender({
  command: (presence) => presenceCommand(apps.get(NODIE_ID), presence),
  pid: nodiePid,
  // Her socket when she has one (cheap); otherwise her command, which starts a whole process.
  socket: (presence) => sendPresenceToSocket(nodieSocketPath(), presence),
  stillAway: () => nodieStillAway({
    leaving: leavingSession, homeInFront: launcherInFront(), panelOpen: panelOpen(), locked: presenceLocked,
    activeAppId: async () => (await apps.appForWindow(await wm.activeWindow()).catch(() => null))?.id ?? null,
  }),
  run: (file, args) => new Promise<void>((resolve, reject) => {
    execFile(file, args, { timeout: 8000 }, (error) => error ? reject(error) : resolve());
  }),
  log: (line) => console.log(line),
});
/** The session was locked (or on its way out) at the last look: see the 3 s timer. */
let sessionAway = false;
/** Whether Nod.ie is on screen now; null when she isn't to be told (demo, quitting, nodie_presence = false). */
function nodiePresenceNow(locked = sessionAway || leavingSession): NodiePresence | null {
  if (DEMO || SELF_CHECK || quitting || !config.nodiePresence) return null;
  return nodiePresence({
    homeInFront: launcherInFront(), panelOpen: panelOpen(), locked,
    foregroundId: apps.foreground, lastAppId: apps.lastAppId, pip: pip.state,
  });
}
/** The app in front, Home, the panel or screen-in-screen changed: tell her, even the same word again. */
function nodieScreenChanged(): void {
  wakeScreenChanged();
  const presence = nodiePresenceNow();
  if (presence) nodiePresenceSender.changed(presence);
}
/** The 3 s timer: only looks (the lock, her process id), and tells her if something differs. */
function nodiePresenceTick(): void {
  // The lock is only asked about while she would otherwise be on screen.
  if (nodiePresenceNow(false) !== 'here') { const presence = nodiePresenceNow(); if (presence) nodiePresenceSender.tick(presence); return; }
  void presenceLocked().then((locked) => {
    sessionAway = locked;
    const presence = nodiePresenceNow();
    if (presence) nodiePresenceSender.tick(presence);
  });
}
/** Locked, the login screen is showing, or the user is on the way out. A probe that fails counts as
 *  locked: better deaf (Nod.ie) and refusing (local control) than open behind a lock. */
async function presenceLocked(): Promise<boolean> {
  if (leavingSession) return true;
  const command = sessionStateCommand(await graphicalSessionId());
  // Can't tell which session is ours: count it as locked, like a probe that fails.
  if (!command) return true;
  return new Promise<boolean>((resolve) => execFile(command.file, command.args, { timeout: 1500, encoding: 'utf8' }, (error, stdout) => {
    // The session may have closed (a new login has a new id): ask logind again next time.
    if (error) graphicalSession.forget();
    resolve(lockProbeSaysAway(error, stdout));
  }));
}
/** This login's session id, also when started outside it (the systemd user unit): see power.ts. */
const graphicalSession = new GraphicalSession({
  environment: () => process.env.XDG_SESSION_ID,
  uid: typeof process.getuid === 'function' ? process.getuid() : undefined,
  run: ({ file, args }) => new Promise<string>((resolve, reject) => execFile(file, args, { timeout: 1500, encoding: 'utf8' }, (error, stdout) => error ? reject(error) : resolve(stdout))),
});
const graphicalSessionId = () => graphicalSession.id();
/** Nod.ie's main process id (0: running, id unknown); null when she isn't running. A Nod.ie with no
 *  window (tray, --background) still counts as running while her voice socket exists. */
async function nodiePid(): Promise<number | null> {
  const nodie = apps.get(NODIE_ID);
  const window = nodie ? (await wm.findByClass(nodie.wmClass).catch((): string[] => [])).at(-1) : undefined;
  if (window) return await wm.pidOf(window).catch(() => null) ?? 0;
  const socket = nodieSocketPath();
  return socket && existsSync(socket) ? 0 : null;
}
const audio = new AppAudio();
const volumeKeys: string[] = [];
let volumeAttempted = false;
const x11Pip = new X11PipWindows(wm);
const pip = new PipManager(Object.assign(x11Pip, {
  pin: async (window: import('./pip').PipWindow, bounds: import('./pip').Bounds) => {
    if (!cameraInputs) throw new Error('Camera viewer closed');
    await pinCamera(cameraInputs, x11Pip, screen, window, bounds);
  },
  raise: async (window: import('./pip').PipWindow) => {
    cameraInputs?.raise(window.appId);
    await x11Pip.keepAbove(window.windowId);
  },
  closePinned: async (window: import('./pip').PipWindow) => { cameraInputs?.close(window.appId); },
  // Electron owns a pinned camera's bounds: an X11 move is undone when it is shown again.
  movePinned: async (window: import('./pip').PipWindow, bounds: import('./pip').Bounds) => {
    if (!cameraInputs) throw new Error('Camera viewer closed');
    cameraInputs.pin(window.appId, cameraDipBounds(screen, bounds));
  },
}), (state) => {
  // A pinned camera was the last app opened: when it goes, its main app is the current app again.
  const kept = appKeptAfterPinned(lastPipState, state, apps.lastAppId);
  lastPipState = state;
  if (kept) apps.markCurrent(kept, !launcherInFront());
  send('pip', pipForPanel(state)); syncPipVolume(state); syncMuteBadge(); nodieScreenChanged();
}, toast);
let lastPipState: import('@shared/types').PipState = { active: false };
function syncPipVolume(state: import('@shared/types').PipState): void {
  if (!state.active) {
    for (const key of volumeKeys.splice(0)) globalShortcut.unregister(key);
    volumeAttempted = false;
  } else if (!volumeAttempted && !DEMO) {
    volumeAttempted = true;
    for (const [key, action] of [['VolumeUp', 'up'], ['VolumeDown', 'down'], ['VolumeMute', 'mute']] as const) {
      if (globalShortcut.register(key, () => {
        const state = pip.state;
        void controlPipAudio(state.focused ?? 'base', action).then(result => {
          const target = apps.get(state.focused === 'inset' ? state.insetId! : state.baseId!);
          toast(result.available ? `${target?.name}: ${result.muted ? 'muted' : `${result.volume}%`}` : 'This app has no audio stream yet');
        }).catch(() => toast('App audio control unavailable'));
      })) volumeKeys.push(key);
    }
    if (volumeKeys.length !== 3) {
      for (const key of volumeKeys.splice(0)) globalShortcut.unregister(key);
      toast('Desktop owns the volume keys. Open Screen-in-screen for each app’s own volume and mute.');
    }
  }
}

async function controlPipAudio(which: 'base' | 'inset', action: AudioAction) {
  const state = pip.state;
  const revision = pip.revision;
  if (!state.active) throw new Error('Screen-in-screen is not active');
  const id = which === 'base' ? state.baseId! : state.insetId!;
  if (!id) throw new Error('Main app closed; open an app to control it');
  const target = apps.get(id)!;
  // Camera renderers share Sofa's PID: OS process matching would affect other apps.
  if (target.type === 'camera') {
    if (!cameraInputs) throw new Error('Camera viewer closed');
    return cameraInputs.audio(id, action);
  }
  const windows = await wm.findByClass(target.wmClass);
  const pid = windows.length ? await wm.pidOf(windows.at(-1)!) : null;
  if (!pid) throw new Error('App window closed');
  return audio.control(pid, target.flatpak, action, () => pip.state.active && pip.revision === revision);
}

function demoWindowManager(): WindowManager {
  const fake = new FakeWindowManager();
  for (const c of ['jellyfin-desktop', 'sofa-netflix', 'sofa-youtube', 'sofa-homeassistant']) fake.windows.set(c, ['1']);
  return fake;
}

async function loadConfig(): Promise<void> {
  browsers = await discoverBrowsers({ demo: DEMO });
  // Demo captures must not depend on (or read) the workstation's config, Steam library or apps.
  if (DEMO) {
    config = screenshotConfig(validateTheme(flagValue('demo-theme') ?? 'knowall'), flagValue('demo-cameras') ? Number(flagValue('demo-cameras')) || 0 : DEMO_SCREEN === 'camera-home' || DEMO_SCREEN === 'edit-home', validateBackground(flagValue('demo-background') ?? DEFAULT_BACKGROUND), flag('demo-games'), flag('demo-niblie'));
    if (DEMO_DOCKER) config = withDemoDocker(config);
    configureContainers();
    scanGames(); // stand-ins only
    return;
  }
  try {
    if (!existsSync(configPath)) {
      mkdirSync(configDir, { recursive: true });
      writeFileSync(configPath, SEED_CONFIG, { mode: 0o600, flag: 'wx' });
    }
    config = parseConfig(readFileSync(configPath, 'utf8'));
    configError = null;
    if (config.voiceTranscriptsWarning) console.warn(config.voiceTranscriptsWarning);
    homeChoices = readHomeVisibility(homePath);
  } catch (e) {
    configError = e instanceof ConfigError ? e.message : `Couldn't read ${configPath}: ${(e as Error).message}`;
    console.error(configError);
  }
  scanGames();
  configureCameras();
  configureContainers();
  for (const w of [win, panelWin, toastWin]) {
    if (w && !w.isDestroyed()) w.webContents.send('appearance', appearance());
  }
}

/**
 * Re-detect games: Sober (Roblox) and the user's Steam library (on config load, and when Home
 * is shown at most every 30 s, so a game installed while Sofa runs appears). Demo: stand-ins only.
 */
function scanGames(): void {
  gamesScannedAt = Date.now();
  detectedGames = steamGamesRow({ on: DEMO, games: flag('demo-games') }, () => {
    // Every detected game is listed (Edit home screen); [games] only decides which are shown by default.
    const roblox = detectRoblox(config, { home: homedir() });
    try {
      const ids = new Set(config.apps.map((a) => a.id));
      const steam = steamBinary((file) => isExecutable(file));
      return [...roblox, ...(steam ? steamGameApps(findSteamGames({ home: homedir() }), steam).filter((a) => !ids.has(a.id)) : [])];
    } catch (e) {
      console.error(`Couldn't read Steam games: ${(e as Error).message}`);
      return roblox;
    }
  });
  applyHome();
}

/** Apply config.toml, the detected games and home.json's choices to what the launcher lists and opens. */
function applyHome(): void {
  // Pictures are versioned here and not in states(), which runs every 3 s: it looks at their files.
  homeList = homeCandidates(config, detectedGames)
    .map((c) => ({ ...c, app: { ...browserTile(c.app, browserFor(c.app)), artVersion: artVersion(artSources(c.app)) } }));
  const { visible, launchable } = resolveHome(homeList, homeChoices);
  apps.setApps(launchable, visible);
  visibleIds = new Set(visible.map((a) => a.id));
  dictation.recheck(); // its tile may be hidden now
}

/** Everything Edit home screen lists, with whether it is shown and whether it can be. */
async function homeItems(): Promise<HomeItems> {
  const list = homeList;
  const tiles = await apps.tiles(list.map((c) => c.app));
  const items = tiles.map((tile, i): HomeItem => {
    const c = list[i]!;
    // The Docker tile is "installed" once [containers] names its status file.
    const unavailable = c.needsSetup || (tile.type === 'containers' && !tile.installed) ? 'needs-setup' : tile.installed ? undefined : 'not-installed';
    return { ...tile, section: c.section, shown: !c.needsSetup && isShown(homeChoices, c.app.id, c.defaultShown), ...(unavailable ? { unavailable } : {}) };
  });
  const notes: HomeItems['notes'] = {};
  if (!items.some((i) => i.section === 'games')) notes.games = 'No games found. Installed Steam games and Roblox (the Sober Flatpak) appear here, and games added to config.toml.';
  if (!items.some((i) => i.section === 'cameras')) {
    notes.cameras = config.homeAssistantUrl
      ? 'No cameras set up. Add [[cameras]] to config.toml to show Home Assistant cameras.'
      : 'No cameras: connect Home Assistant and add [[cameras]] in config.toml.';
  }
  return { items, notes };
}

async function setHomeItem(id: unknown, shown: unknown): Promise<{ ok: boolean; message?: string; items: HomeItems }> {
  if (!isHomeId(id) || typeof shown !== 'boolean') throw new Error('Invalid home screen item');
  const item = homeList.find((c) => c.app.id === id);
  if (!item) throw new Error('Unknown home screen item');
  if (shown && item.needsSetup) return { ok: false, message: `${item.app.name} needs a URL in config.toml first`, items: await homeItems() };
  if (shown && !(await apps.tiles([item.app]))[0]?.installed) return { ok: false, message: `${item.app.name} isn’t installed`, items: await homeItems() };
  if (DEMO) {
    homeChoices = withChoice(homeChoices, id, shown, item.defaultShown); // demo mode never writes files
  } else {
    mkdirSync(configDir, { recursive: true });
    homeChoices = writeHomeChoice(homePath, id, shown, item.defaultShown);
  }
  applyHome();
  await pushApps();
  return { ok: true, items: await homeItems() };
}

const steamIdOf = (appId: string): string | undefined => /^steam-(\d{1,10})$/.exec(appId)?.[1];

/**
 * Where a tile's picture comes from. Any app: the one config.toml gave it (`art`). A Steam game:
 * the chosen picture, else the other one (a damaged download must not hide Steam's own copy).
 */
function artSources(tile: ResolvedApp): ArtSources {
  const steamId = DEMO || tile.group !== 'games' ? undefined : steamIdOf(tile.id);
  const { file, fetch } = chooseGameArt({
    local: tile.art,
    downloaded: steamId ? artFetcher.cached(steamId) : undefined,
    fetchEnabled: !!steamId && config.games.fetchArt,
  });
  return { files: [...new Set([file, tile.art])].filter((f) => f !== undefined), fetch };
}

/** A tile's artwork (a game's, or any app's own `art`), resized to a small JPEG data URL (cached until the file changes). */
function gameArt(appId: string): string | null {
  const game = apps.get(appId);
  if (!game) return null;
  // Any other app shows the picture config.toml gave it (`art`), or nothing: Steam art is games-only.
  if (game.group !== 'games') return game.art ? artDataUrl(game.art) : null;
  const demo = DEMO ? DEMO_STEAM_GAMES.find((g) => `steam-${g.appId}` === appId) : undefined;
  if (demo) {
    const picture = demo.art ? artDataUrl(demoArtFile(demo.art)) : null;
    if (picture) return picture;
    if (demo.hue === undefined) return null;
    const cached = gameArtCache.get(appId);
    if (cached) return cached.value;
    const image = nativeImage.createFromBitmap(demoArtBitmap(demo.hue), { width: 460, height: 215 });
    const value = `data:image/jpeg;base64,${image.toJPEG(82).toString('base64')}`;
    gameArtCache.set(appId, { key: 'demo', value });
    return value;
  }
  const { files, fetch } = artSources(game);
  const steamId = steamIdOf(appId);
  if (fetch && steamId) {
    // The official header replaces Steam's local copy (or the name) once it arrives.
    void artFetcher.fetch(steamId).then((saved) => {
      if (!saved) return;
      const value = gameArt(appId);
      if (value) send('game-art', { appId, value });
    });
  }
  for (const file of files) {
    const value = artDataUrl(file);
    if (value) return value;
  }
  return null;
}

/** A demo picture in the repository's docs/demo-art (absent from the packaged app). */
const demoArtFile = (name: string) => join(app.getAppPath(), 'docs', 'demo-art', name);

/** A picture file as a small JPEG data URL, or null if it can't be read (cached until the file changes). */
function artDataUrl(file: string): string | null {
  const key = artFileKey(file);
  if (!key) return null;
  const cached = gameArtCache.get(file);
  if (cached?.key === key) return cached.value;
  const image = nativeImage.createFromPath(file);
  if (image.isEmpty()) console.error(`Tile picture could not be read as an image: ${file}`);
  const value = image.isEmpty() ? null : `data:image/jpeg;base64,${image.resize({ width: 460, quality: 'good' }).toJPEG(80).toString('base64')}`;
  gameArtCache.set(file, { key, value });
  return value;
}

/** A demo camera's placeholder still (data URL), or null for the demo cameras shown without one. */
const demoStills = new Map<string, string | null>();
function demoCameraStill(appId: string): string | null {
  if (!DEMO) return null;
  if (!demoStills.has(appId)) {
    const index = Number(/^camera-demo-(\d{1,2})$/.exec(appId)?.[1] ?? NaN);
    const file = DEMO_CAMERA_ART[index];
    const photo = file && demoCameraHasStill(appId) && existsSync(demoArtFile(file)) ? nativeImage.createFromPath(demoArtFile(file)).resize({ width: 480, quality: 'good' }) : null;
    const image = photo && !photo.isEmpty() ? photo
      : demoCameraHasStill(appId) ? nativeImage.createFromBitmap(demoCameraStillBitmap(index), { width: 480, height: 270 }) : null;
    demoStills.set(appId, image ? `data:image/jpeg;base64,${image.toJPEG(80).toString('base64')}` : null);
  }
  return demoStills.get(appId) ?? null;
}

/**
 * Stills and live pictures only while Home is in front (demo: stills while its window is shown,
 * and never a live picture); both stop when it is hidden or an app comes to the front.
 */
function syncCameraStills(): void {
  cameraStills.setActive(DEMO ? !!win && !win.isDestroyed() && win.isVisible() : launcherInFront());
  cameraTiles.setActive(!DEMO && launcherInFront());
}

function configureCameras(): void {
  configureCameraInputs();
  // After cameraInputs reflects the new config, so the fresh round asks the new cameras and origin.
  const stillsKey = JSON.stringify([config.homeAssistantUrl ?? null, config.apps.filter((a) => a.type === 'camera').map((a) => [a.id, a.entity, a.previewEntity ?? null, a.liveTile ?? null])]);
  if (stillsKey !== cameraStillsKey) { cameraStillsKey = stillsKey; cameraStills.reset(); cameraTiles.reset(); syncCameraStills(); }
}

function configureCameraInputs(): void {
  if (DEMO) return;
  const definitions = config.apps.filter(a => a.type === 'camera').map(a => ({id:a.id,name:a.name,entity:a.entity!,wmClass:a.wmClass}));
  const origin = config.homeAssistantUrl ? new URL(config.homeAssistantUrl).origin : null;
  if (!origin || !definitions.length) { cameraInputs?.dispose(); cameraInputs = null; cameraOrigin = null; return; }
  if (!cameraInputs || cameraOrigin !== origin) {
    cameraInputs?.dispose();
    cameraInputs = new CameraInputs({
      origin, credentialPath:join(dataDir,'camera-connection.json'), rendererHtml,
      preloadPath:join(__dirname,'../preload/camera.js'),
      ...(process.env.ELECTRON_RENDERER_URL && DEV ? {rendererUrl:process.env.ELECTRON_RENDERER_URL} : {}),
      setClass:(id,wmClass) => wm.setClass(id,wmClass),
    });
    cameraOrigin = origin;
  }
  cameraInputs.setInputs(definitions);
}

// ---- Docker containers view ------------------------------------------------
function configureContainers(): void {
  const file = config.containersFile;
  if (!file) { containerSource = null; containerRestarter = containerUpdater = null; return; }
  if (DEMO) {
    // Screenshots only: pretend this account may restart, and that every restart works.
    containerRestarter = flag('demo-containers-restart') ? { available: async () => true, restart: async () => ({ ok: true, message: 'Restarted' }) } : null;
    containerUpdater = flag('demo-containers-restart') ? { available: async () => true, restart: async () => ({ ok: true, message: 'Updated to the newer image' }) } : null;
    const mode = flag('demo-containers-error') ? 'error' : 'ok';
    containerSource = new ContainerStatusSource({ path: file, reader: demoStatusReader(mode) });
    if (mode === 'error') void containerSource.refresh(); // the last good read, before the file "goes missing"
    void containerSource.refresh().then((snap) => fillDemoHistory(containerHistory, snap.containers, Date.now()));
    return;
  }
  const socket = config.containersRestartSocket;
  // Keep the same client while the socket is unchanged: it knows whether a restart is running.
  if (!socket) containerRestarter = null;
  else if (!(containerRestarter instanceof ContainerRestarter) || containerRestarter.path !== socket) containerRestarter = new ContainerRestarter(socket);
  const updateSocket = config.containersUpdateSocket;
  // An update pulls an image: allow it far longer than a restart (the service gives up at 20 min).
  if (!updateSocket) containerUpdater = null;
  else if (!(containerUpdater instanceof ContainerRestarter) || containerUpdater.path !== updateSocket) containerUpdater = new ContainerRestarter(updateSocket, 22 * 60_000, 'update');
  if (containerSource?.path === file) return;
  containerSource = new ContainerStatusSource({ path: file });
}

/** One history reading. A stale or unreadable file says nothing about now, so it is not recorded. */
async function sampleContainers(): Promise<void> {
  if (!containerSource) return;
  const snap = await containerSource.refresh(HISTORY_SAMPLE_MS / 2).catch(() => null);
  if (snap && !snap.error && !snap.stale) containerHistory.record(snap.containers, Date.now());
}

async function startContainerHistory(): Promise<void> {
  await containerHistory.load(containerHistoryFile, Date.now());
  let ticks = 0;
  historyTimer = setInterval(() => {
    void sampleContainers().then(() => (++ticks % 10 ? undefined : containerHistory.save(containerHistoryFile)));
  }, HISTORY_SAMPLE_MS);
  void sampleContainers();
}

/** The Docker tile's dot. While Home is in front, re-read the file at most once a minute. */
function containerTileStatus(): TileState['status'] {
  if (!containerSource) return undefined;
  if (launcherInFront() && containerSource.age > 60_000) {
    void containerSource.refresh(60_000).then(() => pushApps()).catch(() => undefined);
  }
  return containerSource.summary();
}

// ---- Lightning Piggy (read-only NWC balances) -------------------------------
/** The OS keyring. safeStorage's plain-text fallback ("basic_text") is not good enough for a key that can spend. */
let keyringOk: boolean | undefined;
const keyring: SecretBox = {
  // Asked once, and only when a wallet is added (it can open a KWallet unlock dialog on KDE).
  available: () => (keyringOk ??= safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')),
  encrypt: (plain) => safeStorage.encryptString(plain),
  decrypt: (cipher) => safeStorage.decryptString(cipher),
};
let piggyService: PiggyService | null = null;
/** The Lightning Piggy view is open on Home (balances refresh only while it is also visible). */
let piggyViewOpen = false;
/** Its scan screen is open: the home window may use a camera, and only then. */
let piggyScanning = false;
/** While scanning, the Kinect bridge's exposure is turned down (if the bridge is there). */
const kinectExposure = new KinectExposure({ enabled: !DEMO });
function setPiggyScanning(on: boolean): void {
  piggyScanning = on;
  kinectExposure.setScanning(on);
}
/** Created on first use, after the app is ready (safeStorage needs it). Demo mode: made-up wallets only. */
function piggy(): PiggyService {
  if (piggyService) return piggyService;
  piggyService = new PiggyService({
    store: DEMO ? null : new PiggyStore(join(app.getPath('userData'), 'lightning-piggy.json'), keyring),
    canAdd: () => (keyring.available() ? null : 'This PC has no secure keyring to keep a wallet in'),
    getBalanceMsats: (conn) => getBalanceMsats(conn),
    onChange: (state) => { if (win && !win.isDestroyed()) win.webContents.send('piggy:state', state); },
    log: (line) => console.log(line),
    ...(DEMO ? { demo: DEMO_SCREEN === 'piggy-empty' ? [] : DEMO_PIGGY_WALLETS } : {}),
  });
  return piggyService;
}
/**
 * Adding a wallet from a phone: the add screen shows a QR code of a one-time page on this PC,
 * served only while that screen shows it (piggy-pairing.ts). The phone's connection string goes
 * to piggy().add, exactly as a scanned one does; the page in the home window never sees it.
 */
const piggyPairing = new PiggyPairing({
  port: () => config.piggyPairingPort,
  address: () => lanIPv4(),
  add: (uri) => piggy().add(uri),
  onAdded: (id) => { if (win && !win.isDestroyed()) win.webContents.send('piggy:pairing', { added: id }); },
  onClosed: (reason) => {
    const message = pairingClosedMessage(reason);
    if (message && win && !win.isDestroyed()) win.webContents.send('piggy:pairing', { closed: message });
  },
  log: (line) => console.log(line),
});
/** Balances are read only while the view is open and Home is showing. */
function syncPiggy(): void {
  if (!piggyService) return;
  const showing = piggyViewOpen && !!win && !win.isDestroyed() && win.isVisible();
  piggyService.setVisible(showing);
  if (!showing) { setPiggyScanning(false); piggyPairing.close('hidden'); }
}

/**
 * Quitting while the scan screen is open: ask it to put the camera's settings back (a webcam
 * keeps them after it is closed) and wait for it, a second at most.
 */
function releasePiggyCamera(): Promise<void> {
  if (!piggyScanning || !win || win.isDestroyed()) return Promise.resolve();
  win.webContents.send('piggy:release');
  return new Promise((resolve) => {
    const started = Date.now();
    const poll = setInterval(() => {
      if (!piggyScanning || Date.now() - started > 1000) { clearInterval(poll); resolve(); }
    }, 50);
  });
}

async function openPiggy(): Promise<{ ok: boolean; message?: string }> {
  await showHome('lightning piggy');
  if (win && !win.isDestroyed()) win.webContents.send('piggy:show');
  return { ok: true };
}

/** The Docker tile opens the launcher's own containers screen (in the home window). */
async function openContainers(id: string): Promise<{ ok: boolean; message?: string }> {
  const target = apps.get(id)!;
  if (!containerSource) return { ok: false, message: `${target.name} isn’t set up: add a [containers] status file to config.toml` };
  await showHome('containers view');
  if (win && !win.isDestroyed()) win.webContents.send('containers:show');
  return { ok: true };
}

function appearance() {
  return { theme: config.ui.theme, background: config.ui.background, backgroundMotion: config.ui.backgroundMotion, version: app.getVersion(), hostname: DEMO ? 'living-room' : hostname() };
}

// ---- windows ---------------------------------------------------------------
function webPreferences(preload: string, extra: Electron.WebPreferences = {}): Electron.WebPreferences {
  return {
    preload: join(__dirname, `../preload/${preload}.js`),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
    spellcheck: false,
    ...extra,
  };
}

function lockDown(w: BrowserWindow): void {
  // The launcher only ever shows its own bundled UI.
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

function load(w: BrowserWindow, hash: string): void {
  if (process.env.ELECTRON_RENDERER_URL && DEV && !app.isPackaged) {
    void w.loadURL(`${process.env.ELECTRON_RENDERER_URL}#${hash}`);
  } else {
    void w.loadFile(rendererHtml, { hash });
  }
}

/** The app icon for the window (task switcher, taskbar). Packaged: resources/icon.png; dev: build/icons. */
function appIcon(): Electron.NativeImage | undefined {
  const file = app.isPackaged
    ? join(process.resourcesPath, 'icon.png')
    : join(app.getAppPath(), 'build', 'icons', '256x256.png');
  const image = nativeImage.createFromPath(file);
  return image.isEmpty() ? undefined : image;
}

/** `on`: the screen area to open on (centred there, then full screen on that screen). */
function createWindow(opts: { show: boolean; hash?: string; on?: Electron.Rectangle }): BrowserWindow {
  const size = { width: Math.min(1280, opts.on?.width ?? 1280), height: Math.min(720, opts.on?.height ?? 720) };
  const w = new BrowserWindow({
    icon: appIcon(),
    ...size,
    ...(opts.on ? { x: opts.on.x + Math.round((opts.on.width - size.width) / 2), y: opts.on.y + Math.round((opts.on.height - size.height) / 2) } : {}),
    show: false,
    fullscreen: !DEV && !SELF_CHECK,
    frame: DEV,
    autoHideMenuBar: true,
    backgroundColor: '#0b0d12',
    title: 'Sofa Launcher',
    webPreferences: webPreferences('index'),
  });
  lockDown(w);
  // Live camera tiles: as in camera windows, keep the Docker/veth interfaces out of ICE gathering.
  w.webContents.setWebRTCIPHandlingPolicy('default_public_and_private_interfaces');
  if (opts.show) w.once('ready-to-show', () => w.show());
  // Stay resident: closing (Alt+F4, KWin) only hides, so Home can bring it back.
  w.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      w.hide();
    }
  });
  w.on('closed', () => {
    if (win === w) { win = null; setPiggyScanning(false); }
    // A native teardown may leave hidden overlays alive. The main window can
    // only be destroyed on exit; ordinary desktop Close is intercepted above.
    if (!quitting) app.quit();
  });
  w.on('focus', () => {
    if (Date.now() - gamesScannedAt > 30_000) scanGames();
    void pushApps();
    syncCameraStills();
  });
  // A moving background (Snowy night's snow) only moves while Home is in front.
  const tellInFront = () => { if (!w.isDestroyed()) w.webContents.send('home-in-front', win === w && launcherInFront()); };
  w.on('focus', tellInFront);
  w.on('blur', tellInFront);
  w.on('show', tellInFront);
  w.on('hide', tellInFront);
  // Hidden means "not on screen": leave any sub-screen (and release the button test's key grab).
  w.on('hide', () => {
    guideReturnTo = null;
    leaveButtonTest();
    sendAction({ action: 'home', context: 'home' });
  });
  // The button test only makes sense while this window has the keyboard. If anything else
  // comes to the front, or the renderer dies / reloads, the remote must work again at once.
  w.on('blur', () => { leaveButtonTest(); syncCameraStills(); });
  // Home's page gone or reloading: its scanner (and camera) went with it.
  w.webContents.on('render-process-gone', () => { leaveButtonTest(); if (w === win) setPiggyScanning(false); });
  w.webContents.on('did-start-loading', () => { leaveButtonTest(); if (w === win) setPiggyScanning(false); });
  if (!DEMO && !SELF_CHECK) crashRecovery.watch(w, 'Home', () => load(w, opts.hash ?? 'home'));
  load(w, opts.hash ?? 'home');
  return w;
}

/**
 * The screen the home window is on (the primary one before it exists). On a PC with a monitor
 * and a TV, the pill, the panel and the launch cover must appear where Home is, not on the
 * primary screen.
 */
function homeScreen(): Electron.Rectangle {
  const home = win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
  return home.bounds;
}

/** Each display with its connector name ("HDMI-A-1") from xrandr; numbered names without it. */
async function namedDisplays(): Promise<NamedDisplay<Electron.Display>[]> {
  const stdout = await new Promise<string>((resolve) => {
    execFile('xrandr', ['--listmonitors'], { timeout: 2000 }, (error, out) => resolve(error ? '' : String(out)));
  });
  return nameDisplays(screen.getAllDisplays(), parseMonitors(stdout), (point) => screen.dipToScreenPoint(point));
}

/** A display's bounds in physical X11 pixels (Electron reports DIP; EWMH geometry is physical). */
function physicalBounds(display: Electron.Display): Electron.Rectangle {
  const origin = screen.dipToScreenPoint(display.bounds);
  return { ...origin, width: Math.round(display.bounds.width * display.scaleFactor), height: Math.round(display.bounds.height * display.scaleFactor) };
}

function leaveFullScreen(w: BrowserWindow): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); w.removeListener('leave-full-screen', done); resolve(); };
    const timer = setTimeout(done, 1500);
    w.once('leave-full-screen', done);
    w.setFullScreen(false);
  });
}

let placingHome: Promise<void> = Promise.resolve();
/**
 * Put Home on the screen chosen in Settings → Screen ("auto": the primary one), or on the primary
 * screen while the chosen one is unplugged. It moves only when it is somewhere else, one move at
 * a time. The pill, the panel and the launch cover follow Home (homeScreen).
 */
function placeHome(): Promise<void> {
  placingHome = placingHome.then(async () => {
    if (DEMO || !win || win.isDestroyed()) return;
    const target = pickDisplay(config.ui.screen, await namedDisplays(), screen.getPrimaryDisplay());
    if (screen.getDisplayMatching(win.getBounds()).id === target.id) return;
    const full = win.isFullScreen();
    if (full) await leaveFullScreen(win);
    const { x, y, width, height } = target.workArea;
    const size = { width: Math.min(1280, width), height: Math.min(720, height) };
    win.setBounds({ x: x + Math.round((width - size.width) / 2), y: y + Math.round((height - size.height) / 2), ...size });
    if (full) win.setFullScreen(true);
    placeToasts();
  }).catch((error) => console.warn('Couldn’t move Home to the chosen screen:', error));
  return placingHome;
}

/**
 * With more than one screen, an app opened from Sofa goes to the screen Home is on, full screen
 * there. Screen-in-screen places its own pair, so that is left alone.
 */
async function bringToHomeScreen(target: ResolvedApp): Promise<void> {
  if (screen.getAllDisplays().length < 2 || !win || win.isDestroyed()) return;
  const paired = () => {
    const state = pip.state;
    return state.active && [state.baseId, state.insetId].includes(target.id);
  };
  if (paired()) return;
  const window = (await wm.findByClass(target.wmClass).catch(() => [])).at(-1);
  // Read again: a pair may have been started while the window was being looked up.
  if (!window || paired()) return;
  await x11Pip.toScreen(window, physicalBounds(screen.getDisplayMatching(win.getBounds())))
    .catch((error) => console.warn(`Couldn’t move ${target.name} to Home's screen:`, error));
}

/** Keep the toast strip on the home window's screen (it is placed again whenever Home moves). */
function placeToasts(): void {
  if (DEMO || !toastWin || toastWin.isDestroyed()) return;
  const { x, y, width, height } = homeScreen();
  toastWin.setBounds({ x, y, width, height: Math.round(height / 3) });
  if (micWin && !micWin.isDestroyed() && micWin.isVisible()) micWin.setBounds(micDotBounds(homeScreen()));
}

/**
 * The system's sound (the default output). Outside screen-in-screen the desktop owns Mute and
 * the volume buttons, and its own volume display is under Sofa's full-screen windows: so a
 * change is toasted, Home shows a badge, and a small badge window stays over apps while muted.
 */
const systemMute = createSystemMute({ demo: DEMO, demoMuted: flag('demo-muted') }, (muted, initial) => {
  console.log(`Audio: system output ${muted ? 'muted' : 'unmuted'}${initial ? ' (at start)' : ''}`);
  // Sound that is on when Sofa starts is not news.
  if (muted || !initial) toast(muted ? 'Sound muted' : 'Sound on');
  send('system-mute', muted);
  syncMuteBadge();
});

/** The badge over apps: while muted, unless Home (which has its own) or the panel is in front. */
function syncMuteBadge(): void {
  if (!badgeWin || badgeWin.isDestroyed()) return;
  if (!muteBadgeVisible({ muted: systemMute.muted, homeInFront: launcherInFront(), panelOpen: panelOpen() })) {
    if (badgeWin.isVisible()) badgeWin.hide();
    return;
  }
  // Clear of a screen-in-screen inset in the same corner.
  const state = pip.state;
  const bounds = muteBadgeBounds(homeScreen(), state.active ? state.corner : undefined);
  const now = badgeWin.getBounds();
  if (now.x !== bounds.x || now.y !== bounds.y || now.width !== bounds.width || now.height !== bounds.height) badgeWin.setBounds(bounds);
  if (!badgeWin.isVisible()) badgeWin.showInactive();
}

/**
 * X11 reports a player as obscured even behind a transparent window covering
 * every pixel. YouTube TV stops in that state. Leave a narrow strip uncovered
 * at the transparent top edge so the menu meets the bottom of the screen.
 */
function panelBounds(): Electron.Rectangle {
  const screen = homeScreen();
  const height = DEMO ? screen.height : Math.max(1, screen.height - 2);
  return { ...screen, y: screen.y + screen.height - height, height };
}

/** A frameless, transparent, always-on-top window for the panel, the toasts, the muted badge or the microphone dot. */
function createOverlay(kind: 'panel' | 'toast' | 'badge' | 'mic'): BrowserWindow {
  const { x, y, width, height } = homeScreen();
  const bounds =
    kind === 'panel'
      ? panelBounds()
      : kind === 'badge' ? muteBadgeBounds(homeScreen())
      : kind === 'mic' ? micDotBounds(homeScreen())
      : { x, y, width, height: Math.round(height / 3) };
  const w = new BrowserWindow({
    ...bounds,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    fullscreen: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: kind === 'panel',
    title: kind === 'panel' ? 'Sofa Panel' : kind === 'badge' ? 'Sofa Muted' : kind === 'mic' ? 'Sofa Microphone' : 'Sofa Toast',
    // The toast and badge windows get a preload that exposes only onToast. No overlay is ever
    // "in the background" from the user's point of view: keep their timers/animations running.
    webPreferences: webPreferences(kind === 'panel' ? 'index' : 'toast', { backgroundThrottling: false }),
  });
  lockDown(w);
  // Above every other window: Electron's highest always-on-top level.
  w.setAlwaysOnTop(true, 'screen-saver');
  if (kind !== 'panel') w.setIgnoreMouseEvents(true);
  // Hidden, however (hidePanel, or the close handler's own hide): its Close apps visit ends. A
  // blur that doesn't hide it (the first moments after showing, a window handoff) leaves it be.
  if (kind === 'panel') w.on('hide', () => { if (!w.isDestroyed()) w.webContents.send('panel:hidden'); });
  if (kind === 'panel') w.on('blur', () => {
    if (!keyboardTarget) return;
    keyboardTarget = null;
    keyboardMicAllowed = false;
    w.webContents.send('keyboard', false);
  });
  // Own WM_CLASS so KWin rules can target it without ever matching on title.
  void wm.setClass(xWindowId(w), `sofa-${kind}`).then(() => kind === 'panel' ? wm.setType?.(xWindowId(w), 'utility') : undefined).catch(() => undefined);
  w.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      w.hide();
    }
  });
  if (!DEMO && !SELF_CHECK) crashRecovery.watch(w, kind, () => load(w, kind));
  load(w, kind);
  return w;
}

function xWindowId(w: BrowserWindow): string {
  return String(w.getNativeWindowHandle().readUInt32LE(0));
}

function setLaunchCover(above: boolean): void {
  barWindow.cover(above);
  send('launch-cover', above);
  if (!launchCoverWin || launchCoverWin.isDestroyed()) return;
  if (above) {
    if (!launchCoverWin.isVisible()) {
      // The cover's minimum size starts as the primary screen's; on a smaller screen it would not fit.
      const bounds = homeScreen();
      launchCoverWin.setMinimumSize(bounds.width, bounds.height);
      launchCoverWin.setBounds(bounds);
    }
    launchCoverWin.showInactive();
  }
  else launchCoverWin.hide();
}

const coverToasts = coverToastGate(setLaunchCover, showToast);
const coverLaunch = launchCover({
  setAbove: coverToasts.setAbove,
  activeWindow: () => wm.activeWindow(),
  ownWindows: () => [win, panelWin, toastWin, badgeWin, micWin, launchCoverWin]
    .filter((w): w is BrowserWindow => !!w && !w.isDestroyed()).map(xWindowId),
  isFullscreen: (id) => wm.isFullscreen?.(id) ?? Promise.resolve(false),
});
/** The app most recently asked for, and when each app was last asked for (full-screen hold). */
let latestOpenId: string | null = null;
const openRequestedAt = new Map<string, number>();
/** Apps with a full-screen hold running: a repeat press extends it rather than starting another. */
const fullscreenHolds = new Set<string>();
/**
 * Keep the desktop covered while launching, and preserve an independent camera inset.
 * `source` only labels the journal line, so an unexpected launch can be traced to what asked for it.
 */
function openApp(id: string, options: OpenOptions = {}, source = 'home tile'): ReturnType<typeof apps.open> {
  // The music behind stays paused too, not under the app that opens.
  return dictation.leave('an app is opening', STAY_PAUSED, () => openAppNow(id, options, source));
}

async function openAppNow(id: string, options: OpenOptions, source: string): ReturnType<typeof apps.open> {
  userActed();
  const args: Parameters<typeof apps.open> = [id, options];
  latestOpenId = id;
  openRequestedAt.set(id, Date.now());
  console.log(`Open: ${id} requested by ${source}${options.url ? ' (with a URL)' : ''}${pip.state.active ? `, screen-in-screen ${pip.state.baseId}+${pip.state.insetId}` : ''}`);
  await pip.opening(args[0]);
  if (pip.pinned && pip.state.insetId === args[0]) return { ok: true, message: 'Already pinned' };
  const target = apps.get(args[0]);
  if (target?.type === 'containers') return openContainers(args[0]);
  if (target?.type === 'piggy') return openPiggy();
  const previous = pip.state;
  if (previous.active && !previous.pinned) args[1] = { ...args[1], pausePrevious: false };
  // Inside the cover, so the cover stays up until the app is full screen again.
  const open = async (): ReturnType<typeof apps.open> => {
    const opened = await apps.open(...args);
    // Opened on purpose, and up: this app is where the focus belongs now (a cancelled start's late
    // activation gives it back here), from the moment it is up, not only once it is full screen
    // again. Until then, and if it fails, the target stays (Home, for a tile).
    if (opened.ok && target && latestOpenId === target.id && !panelOpen()) panelQueue.settle((still) => refocusApp(target, still));
    if (opened.ok && target && !DEMO) {
      await bringToHomeScreen(target);
      await restoreFullscreen(target, wm, () => pip.state, (line) => console.log(line));
      // Opening anything else ends the hold; Home showing, or the app still opening, pauses it.
      if (!fullscreenHolds.has(target.id)) {
        fullscreenHolds.add(target.id);
        void holdFullscreen(target, wm, () => pip.state, {
          // Not just "another app was asked for": if that open fails, the user is still here.
          abandoned: () => latestOpenId !== target.id && apps.foreground !== target.id,
          inFront: () => apps.foreground === target.id && !launcherInFront(),
          lastRequest: () => openRequestedAt.get(target.id) ?? 0,
          log: (line) => console.log(line),
        }).finally(() => fullscreenHolds.delete(target.id));
      }
    }
    if (!opened.ok) console.log(`Open: ${id} didn't open${opened.message ? `: ${opened.message}` : ''}`);
    return opened;
  };
  // The cover would hide the bar of an ask that is listening: no cover for this launch then.
  const result = await (launcherInFront() && !DEMO && target && !voice.active
    ? coverLaunch(open, () => wm.findByClass(target.wmClass), requiresFullscreen(target), launchCoverTimeout(target))
    : open());
  if (result.ok && pip.pinned && target) {
    const id = (await wm.findByClass(target.wmClass).catch(() => [])).at(-1);
    if (previous.baseId && previous.baseId !== target.id) void apps.pause(previous.baseId);
    if (id) await pip.opened({ appId: target.id, name: target.name, windowId: id });
  }
  return result;
}

function launcherInFront(): boolean {
  return !!win && !win.isDestroyed() && win.isVisible() && win.isFocused();
}

function panelOpen(): boolean {
  return !!panelWin && !panelWin.isDestroyed() && panelWin.isVisible();
}

function showHome(reason = 'unspecified'): Promise<void> {
  return dictation.leave(`Home: ${reason}`, LEFT_FOR_HOME, () => showHomeNow(reason));
}

async function showHomeNow(reason: string): Promise<void> {
  console.log(`Home: shown (${reason})`);
  // Home covers everything: any panel transition under way is no longer wanted.
  let mine = panelQueue.supersede();
  pointer.stop();
  apps.navigate();
  const target = win;
  if (!target || target.isDestroyed() || quitting) return;
  await windowHandoff.run(async () => {
    if (!DEV && !target.isFullScreen()) target.setFullScreen(true);
    if (!target.isVisible()) {
      const shown = new Promise<void>((resolve) => target.once('show', () => resolve()));
      target.show();
      await shown;
    }
    target.focus();
    if (!DEMO) {
      try { await wm.activate(xWindowId(target)); }
      catch (error) {
        // The home window is not an X11 window (a Wayland session), so the X server cannot be
        // asked to activate it. If it has the focus already, Home is in front, which is all this
        // step is for: carry on, so Menu, Help and Power on Home still work. Otherwise it failed.
        if (!target.isFocused()) throw error;
        console.warn(`Home: the X server could not activate the home window, but it has the focus: carrying on (${String(error)})`);
      }
    }
  }, () => { coverLaunch.cancel(); if (panelOpen()) { hidePanel(false); mine = panelQueue.current; } });
  // Home is where the focus belongs now, unless something newer has happened: what a superseded
  // start still finishes (an app opening, the pair arranged) gives it back to Home.
  if (panelQueue.current === mine) panelQueue.settle(refocusHome);
  await pip.home();
  void pushApps();
}

/** An app opened on purpose takes the focus again (its newest window), if it still should once that is found. */
async function refocusApp(target: { wmClass: string }, still: () => boolean = () => true): Promise<void> {
  const window = (await wm.findByClass(target.wmClass).catch((): string[] => [])).at(-1);
  if (window && still()) await wm.activate(window).catch(() => undefined);
}

/** Home's window takes the focus again (after a superseded start's late activation). */
async function refocusHome(): Promise<void> {
  if (!win || win.isDestroyed() || !win.isVisible()) return;
  win.focus();
  if (!DEMO) await wm.activate(xWindowId(win)).catch(() => undefined);
}

/** The home screen itself: show the window and leave any guide, menu or sub-screen. */
function windowTitle(windowId: string): Promise<string> {
  return new Promise<string>((resolve) => execFile('xdotool', ['getwindowname', windowId], { timeout: 1000 }, (_error, stdout) => resolve(stdout?.trim() ?? '')));
}
const watchHomeRequest = homeRequestWatcher({ title: windowTitle });

/** Home pauses still looking for their player, by app id. */
const homePauses = new Map<string, object>();

// Power also leaves the app for Home. Send only its toggle so a second press can close the menu.
async function goHome(reason = 'unspecified', action: 'home' | 'power' = 'home'): Promise<void> {
  pipStartGeneration++;
  guideReturnTo = null;
  // Read before showHome, which forgets the foreground app. Home pressed on Home pauses
  // nothing: Play on Home may just have resumed the last app.
  // A second Home press while a pause is still finding its player would cancel it
  // (showHome starts a new navigation), so those unfinished pauses are asked for again.
  const leaving = launcherInFront() ? [...homePauses.keys()] : appsLeftForHome(pip.state, apps.lastAppId);
  // Apps the media-player pause can't reach (Netflix) pause on a key from Sofa's extension:
  // sent while the app still has the keyboard, so before Home covers it. The target is the
  // window that has the keyboard, as for Back: apps.foreground is cleared by the panel, PiP
  // and guides, and in PiP it isn't necessarily the window with the keyboard.
  const front = launcherInFront() ? null : await apps.appForWindow(await wm.activeWindow()).catch(() => null);
  if (front) await pauseKeyBeforeHome(front, sendKeysToApp);
  await showHome(reason);
  sendAction({ action, context: 'home' });
  // Like switching apps: what you leave stops playing, and stays open where it was.
  for (const id of leaving) {
    const request = {};
    homePauses.set(id, request);
    // One line per pause, whatever came of it: a film that keeps playing must show up in the log.
    void apps.pause(id)
      .then((outcome) => { const line = homePauseLine(apps.get(id)?.name ?? id, outcome); if (line) console.log(line); })
      .finally(() => { if (homePauses.get(id) === request) homePauses.delete(id); });
  }
}

function hideLauncher(): void {
  coverLaunch.cancel();
  win?.hide();
}

const send = (channel: string, payload: unknown) => {
  for (const w of [win, panelWin]) if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
};
const sendAction = (e: ActionEvent) => {
  if (win && !win.isDestroyed()) win.webContents.send('action', e);
};

let homeOverlayOpen = false;
/** The power menu (log off, switch account, quit) is open on Home: local control waits. */
let homeConfirmOpen = false;
/** Logging off or switching account has been asked for: local control is refused. */
let leavingSession = false;
/** The Docker view is open on Home: the coloured buttons filter it rather than run screen-in-screen. */
let containersViewOpen = false;
/** The screen-in-screen start (its generation) that is keeping the pinned camera unmapped. */
let pinnedStartHold: number | null = null;
/** The screen-in-screen start (its generation) chosen in the pop-up over an app, which that pop-up covers. */
let pipStartInPanel: number | null = null;
/**
 * During this showing of the panel, a start chosen in the pop-up has opened an app (or begun to),
 * or a pair has been stopped from it: the current app (what Home pauses) may be another app now
 * (the start's, the inset), not the one under the panel. Back and Red make it that one again.
 */
let panelCurrentMoved = false;
/**
 * Counts the user's navigating actions: Home, Menu, Red, Back over the panel, the pop-up's own
 * dismissal, Stop and starts, and each open asked for (local control, voice, a tile); not a press
 * for the app in front. A focus change left for later (Back's refocus, a
 * cancelled start's clean-up) is made only if nothing has been done since: it never undoes a
 * newer press (Back raising an app over Home pressed meanwhile).
 */
let remoteGeneration = 0;
/** The user did something: focus changes left for later by earlier actions are dropped. */
function userActed(): number {
  return ++remoteGeneration;
}
/**
 * AppManager's switch count right after the latest start's own latest open began, while that
 * start is under way: unchanged, nothing has been opened (or made current) since.
 */
let startSwitches: number | null = null;
function syncCameraOverlays(): void {
  cameraInputs?.suppressPinned(pinnedCameraHidden({
    starting: pinnedStartHold !== null, homeOverlayOpen, homeVisible: !!win?.isVisible(), panelOpen: panelOpen(), panelView,
  }));
}

/**
 * The pair as the panel's page is told it: with where the inset really is (`insetRect`), relative
 * to the panel's window, in its pixels (DIP), so the pop-up keeps its box and veil off it exactly.
 */
function pipForPanel(state: PipState = pip.state): PipState {
  const area = state.active ? pip.insetArea : null;
  if (!area) return state;
  const dip = cameraDipBounds(screen, area);
  const origin = panelBounds();
  return { ...state, insetRect: { x: dip.x - origin.x, y: dip.y - origin.y, width: dip.width, height: dip.height } };
}

/**
 * The screen-in-screen pop-up leaves a pinned camera in view: raised again (without focus) once
 * the overlay has been shown and activated, so it stays above both the app and the overlay.
 */
function raisePinnedInset(): void {
  if (pip.pinned) void pip.home().catch(() => undefined);
}

function toast(text: string): void { coverToasts.toast(text); }

function showToast(text: string): void {
  if (!toastWin || toastWin.isDestroyed()) return console.log(`toast: ${text}`);
  if (!barWindow.ready) {
    pendingToasts.push(text); // the window is still loading (e.g. a config error at startup), or loading again
    pendingToasts.splice(0, pendingToasts.length - 3); // it shows three at most
    return;
  }
  toastWin.webContents.send('toast', { text });
  holdToastWindow(4000);
}

/** Show the toast window (never focused) and keep it up for at least `ms` more. */
function holdToastWindow(ms: number): void {
  if (!toastWin || toastWin.isDestroyed()) return;
  toastHideAt = Math.max(toastHideAt, Date.now() + ms);
  toastWin.showInactive();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { if (!voiceBarUp) toastWin?.hide(); }, toastHideAt - Date.now());
}

// ---- push-to-talk ----------------------------------------------------------
/** Pauses what is playing while Nod.ie listens and answers, and plays again only what it paused: see media-hold.ts. */
const mediaRoutes = {
  front: async () => {
    const windowId = launcherInFront() ? null : await wm.activeWindow();
    const front = await apps.appForWindow(windowId);
    return front && windowId ? { app: front, windowId } : null;
  },
  players: new GdbusMediaController(wm),
  sendKeys: sendKeysToApp,
  keyReport: pauseReportWatcher({ title: windowTitle }),
  /** Music left playing behind (pauseWhenLeft = false): the hold pauses it too, and "pause" on Home reaches it. */
  background: () => apps.keptWindows(),
  locked: presenceLocked, // nothing is played behind a lock
  log: (line: string) => console.log(line),
};
const mediaHold = new MediaHold(mediaRoutes);
/** The remote's player buttons on Home or with Nod.ie in front: the music behind when the last app isn't playing (kept-music.ts). */
const musicButtons = new MusicButtons({
  players: mediaRoutes.players,
  appForWindow: (windowId) => apps.appForWindow(windowId),
  keptWindows: () => apps.keptWindows(),
  switches: () => apps.switches,
});
/** The toast window: whether its page is there, and whether the voice bar on it can really be seen (bar-window.ts). */
const barWindow = new BarWindow({
  ask: (id) => toastWin?.webContents.send('toast:ask', id),
  show: (view) => showVoiceBar(view, 'dictation'), // only a dictation asks for its bar to be confirmed
  ready: () => { for (const t of pendingToasts.splice(0)) toast(t); },
  lost: (why) => { dictation.cancel(`the bar can’t be seen: ${why}`, { message: NO_BAR }); },
});
/** The bar can be shown: this is not a demo, and its window is up. */
const barReady = (): boolean => !DEMO && !SELF_CHECK && !quitting && barWindow.ready;
/** The voice bar can be used to ask Nod.ie: `voice_bar` is on too. */
const voiceBarUsable = (): boolean => config.voiceBar && barReady();
/**
 * Record: ask Nod.ie over her voice socket, with the bar at the top of the screen (voice-ask.ts).
 * The bar lives in the toast window, so it is above full-screen apps, never focused and lets
 * clicks through. While it is up it has the top of the screen: banners wait and are shown
 * afterwards; Sofa's own short toasts stack under it.
 */
/** The microphone for Record and for "Hey Nodie" alike: chosen by `voice_echo_cancel` (Settings → Microphone). */
const openVoiceMic = (audio: (pcm: Buffer) => void, stopped: () => void) => startMic(audio, stopped, (line) => console.log(line), () => micSources(false, !config.voiceEchoCancel), undefined, config.voiceEchoCancel);
/** The same microphone, chosen first and opened later. */
const prepareVoiceMic = () => prepareMic((line) => console.log(line), () => micSources(false, !config.voiceEchoCancel), undefined, config.voiceEchoCancel);
/** What Nod.ie heard and replied, kept on this PC only while `voice_transcripts` says so: see voice-transcripts.ts. */
const voiceTranscripts = new VoiceTranscripts({
  demo: DEMO || SELF_CHECK,
  hours: () => config.voiceTranscriptHours,
  log: (line) => console.log(line),
});
const voice: VoiceAsk = new VoiceAsk({
  enabled: voiceBarUsable,
  locked: presenceLocked, // fail-closed: a lock that can't be read counts as locked
  // Record while "Hey Nodie" is listening: that lets go of her socket and the microphone first.
  clear: () => wake.release('Record'),
  idle: () => wake.update(),
  // Whether her question may be answered without her name: the same setting and screen the wake word goes by.
  followUp: () => ({ wakeWord: config.wakeWord, inFront: launcherInFront() ? 'home' : 'app' }),
  continued: () => wake.continued(),
  ping: () => pingVoice(nodieSocketPath()),
  connect: (handlers) => connectVoice(nodieSocketPath(), handlers),
  mic: openVoiceMic,
  hold: () => mediaHold.hold('foreground', 'voice'),
  release: (resume, resumeBehind) => mediaHold.release({ resume, resumeBehind, owner: 'voice' }),
  fallback: () => talkWithKey(),
  show: (view) => showVoiceBar(view, 'voice'),
  // Barge-in: the ask's microphone streams while she speaks, so the same dot as "Hey Nodie" shows.
  indicator: showMicDot,
  micLevel: sendMicLevel,
  level: sendVoiceLevel,
  log: (line) => console.log(line),
  transcript: (entry) => voiceTranscripts.record(entry),
});

// ---- dictation for an app of our own -----------------------------------------
/** OK ends the listening rather than reaching the app: taken only for as long as a dictation listens. */
const okButton = new OkButton({
  register: (callback) => globalShortcut.register('Return', callback),
  unregister: () => globalShortcut.unregister('Return'),
  released: () => waitForKeysReleased(15_000), // as long as a dictation listens
});
/**
 * `dictate` on the control socket (app-dictation.ts): listens once for the web app in front, with
 * Record's microphone, bar and pause of what is playing, and the keyboard's speech service.
 */
const dictation: AppDictation = new AppDictation({
  barReady: () => barReady() && barWindow.clear, // not `voice_bar`: that is about asking Nod.ie
  busy: () => voice.active || keyboardMicAllowed,
  locked: presenceLocked, // fail-closed: a lock that can't be read counts as locked
  activeWindow: () => wm.activeWindow(),
  owner: async (window) => (await apps.appForWindow(window))?.id ?? null,
  offered: (id) => visibleIds.has(id) && apps.get(id)?.type === 'web' && !panelOpen(),
  watch: (changed) => watchActiveWindow(changed),
  clear: () => {
    if (voice.visible) voice.cancel('an app is listening'); // only her last answer, still showing
    return wake.release('an app is listening');
  },
  idle: () => wake.update(),
  hold: (owner) => mediaHold.hold('foreground', `dictation ${owner}`),
  release: (owner, media) => mediaHold.release({ ...media, owner: `dictation ${owner}` }),
  prepareMic: prepareVoiceMic,
  draw: (view) => barWindow.draw(view),
  show: (view) => showVoiceBar(view, 'dictation'),
  level: sendVoiceLevel,
  ok: okButton,
  transcribe: (wav, signal) => transcribe(wav, { serviceUid: config.dictationServiceUid, log: (line) => console.log(line), toast, signal, filename: 'speech.wav' }),
  log: (line) => console.log(line),
});

/** The 3 s timer, behind the desktop's own word for it (lock-watch.ts): nothing is heard behind a lock. */
function dropDictationIfLocked(): void {
  if (!dictation.active) return;
  void presenceLocked().catch(() => true).then((locked) => { if (locked) dictation.cancel('screen locked', { locked: true }); });
}

function sendVoiceLevel(level: number): void {
  if (voiceBarUp && toastWin && !toastWin.isDestroyed()) toastWin.webContents.send('voice-level', level);
}

/** Who put up the bar that is showing: nobody else takes it down, however late they are done. */
let voiceBarOf: 'voice' | 'dictation' | null = null;
function showVoiceBar(view: VoiceBarView | null, by: 'voice' | 'dictation'): void {
  if (!toastWin || toastWin.isDestroyed()) return;
  if (!view && voiceBarOf !== null && voiceBarOf !== by) return;
  voiceBarOf = view && by;
  // A bar that is put up is seen, as its microphone is open: the cover goes and the launch carries on.
  if (view && barWindow.covered) coverLaunch.cancel();
  barWindow.put(view);
  toastWin.webContents.send('voice', view);
  if (view) {
    voiceBarUp = true;
    banners.pause();
    toastWin.showInactive();
    return;
  }
  if (!voiceBarUp) return;
  voiceBarUp = false;
  banners.resume();
  holdToastWindow(0); // hide now, unless a toast or a banner still needs the window
}

// ---- "Hey Nodie" -----------------------------------------------------------
/** The lock as the 3 s timer last read it, for the screen report (the wake word asks for itself). */
let wakeLocked = false;
let lockLook: { at: number; answer: Promise<boolean> } | null = null;
/** presenceLocked, asked at most once a second: the wake word and the screen report look together. */
function lockedLately(): Promise<boolean> {
  if (!lockLook || Date.now() - lockLook.at > 1000) lockLook = { at: Date.now(), answer: presenceLocked().catch(() => true) };
  return lockLook.answer;
}
/** "Hey Nodie" is switched on and could be listened for: the voice bar works and the dot can be shown. */
const wakeOn = (): boolean => config.wakeWord !== 'off' && voiceBarUsable() && !leavingSession && !!micWin && !micWin.isDestroyed();
const nodieScreenNow = (): NodieScreen => nodieScreen({ homeInFront: launcherInFront(), locked: wakeLocked || leavingSession });
/** Tells Nod.ie whether Home or an app is in front: she declines the wake word in her "home only" mode without it. */
const nodieScreenSender = new NodieScreenSender({
  caps: async () => (await pingVoice(nodieSocketPath()))?.caps ?? null,
  send: (value) => sendScreenToSocket(nodieSocketPath(), value),
  log: (line) => console.log(line),
});
/**
 * "Hey Nodie" (voice-wake.ts): while armed, the microphone streams to her and the dot shows.
 * Her name turns that connection into an ask on the voice bar, exactly as Record does.
 */
/** What the wake word last decided was in front: logged on each change, with why, so a stuck focus shows up. */
let wakeSawHome: boolean | null = null;
function wakeScreen(): 'home' | 'app' {
  const home = launcherInFront();
  if (home !== wakeSawHome) {
    wakeSawHome = home;
    const visible = !!win && !win.isDestroyed() && win.isVisible();
    const focused = !!win && !win.isDestroyed() && win.isFocused();
    console.log(`Wake: in front is ${home ? 'Home' : 'an app'} (launcherInFront ${home}: visible ${visible}, focused ${focused})`);
  }
  return home ? 'home' : 'app';
}
const wake: VoiceWake = new VoiceWake({
  mode: () => config.wakeWord,
  screen: wakeScreen,
  enabled: wakeOn,
  busy: () => voice.active || dictation.active,
  locked: lockedLately, // fail-closed: a lock that can't be read counts as locked
  settled: () => nodieScreenSender.settled(),
  ping: () => pingVoice(nodieSocketPath()),
  connect: (handlers) => connectVoice(nodieSocketPath(), handlers),
  mic: openVoiceMic, // the same choice of microphone as Record
  adopt: (session) => voice.adopt(session),
  // Barge-in on her wake request too, unless she refused it on either path (one flag, kept by the voice bar).
  barge: { allowed: () => voice.bargeAllowed, refuse: () => voice.refuseBarge() },
  indicator: showMicDot,
  level: sendMicLevel,
  log: (line) => console.log(line),
});

/** This login's logind session path, for the lock watch (refreshed by the 3 s timer). */
let lockSessionPath: string | undefined;
/**
 * The lock as the desktop announces it (lock-watch.ts): the microphone closes at once, not at
 * the timer's next look, whether "Hey Nodie" is listening or an ask (Record or wake) is running.
 * Started with the first look that finds the bar can be shown; the 3 s look stays as the fallback.
 */
const lockWatch = new LockWatch({
  session: () => lockSessionPath,
  onEvent: (event) => {
    if (event === 'locked') {
      // Whatever was read a moment ago is out of date: locked, until the lock is asked again.
      lockLook = { at: Date.now(), answer: Promise.resolve(true) };
      wakeLocked = true;
      wake.lock();
      if (voice.visible || voice.active) voice.cancel('screen locked', { resume: false });
      dictation.cancel('screen locked', { locked: true });
      if (wakeOn()) nodieScreenSender.changed('app');
      return;
    }
    lockLook = null;
    wakeTick();
  },
  log: (line) => console.log(line),
});

/** The dot in the top-left corner, over Home and over apps, for exactly as long as the wake word (or a barge-in ask) has the microphone. Never focused. */
function showMicDot(on: boolean): void {
  if (!micWin || micWin.isDestroyed()) return;
  if (!on) {
    if (micWin.isVisible()) micWin.hide();
    return;
  }
  micWin.setBounds(micDotBounds(homeScreen()));
  micWin.showInactive();
  // Start from rest: the glow it had when it was last hidden is out of date.
  micWin.webContents.send('mic-level', 0);
}

/** The dot's glow: how loud the microphone is, 0–1 (voice-wake.ts throttles it). Nothing while hidden. */
function sendMicLevel(level: number): void {
  if (!micWin || micWin.isDestroyed() || !micWin.isVisible()) return;
  micWin.webContents.send('mic-level', level);
}

/** The app in front, Home or the panel changed: tell her which, and arm or disarm to match. */
function wakeScreenChanged(): void {
  try {
    if (wakeOn()) nodieScreenSender.changed(nodieScreenNow());
  } finally {
    wake.screenChanged(); // arm or disarm whatever the report did
    voice.frontChanged(); // an app opened over a follow-up in "home" mode: it stops
  }
}

/** The 3 s timer: a lock disarms and counts as "app"; the screen report is repeated when due. */
function wakeTick(): void {
  void wake.tick();
  voice.frontChanged();
  if (barReady()) { // whatever `voice_bar` says: a web app's dictation opens the microphone too
    lockWatch.start();
    void graphicalSessionId().then((id) => { lockSessionPath = id ? sessionObjectPath(id) : undefined; }, () => {});
  }
  if (!wakeOn()) return;
  if (!launcherInFront()) return nodieScreenSender.tick('app');
  void lockedLately().then((locked) => {
    wakeLocked = locked;
    nodieScreenSender.tick(nodieScreenNow());
  });
}

/** Record before the voice bar, and still when Nod.ie's voice service isn't there: her own talk key, or opening her. */
function talkWithKey(): Promise<void> {
  return talkToNodie({
    app: config.apps.find((a) => a.hotkeys.talk),
    isRunning: (id) => apps.isRunning(id),
    launcherInFront: launcherInFront(),
    open: (id) => openApp(id, {}, 'talk hotkey'),
    sendKeys: sendKeysToApp,
    toast,
  });
}

/** The 3 s timer: nothing is heard or shown behind a lock. */
function dropVoiceIfLocked(): void {
  if (!voice.visible && !voice.active) return;
  if (leavingSession) { voice.cancel('leaving', { resume: false }); return; }
  void presenceLocked().catch(() => true).then((locked) => { if (locked) voice.cancel('screen locked', { resume: false }); });
}

/**
 * Banners asked for over local control (`notify`): one at a time in the toast window, so they
 * sit above full-screen apps and on Home alike, take no focus and make no sound. The words
 * are never logged.
 */
const banners = new NotifyQueue({
  show: (banner, ms) => {
    if (!toastWin || toastWin.isDestroyed() || !barWindow.ready) return;
    const note: BannerNote = { text: banner.text, icon: banner.icon ?? 'sofa', ms };
    toastWin.webContents.send('banner', note);
    holdToastWindow(ms + 400); // a moment longer than the banner, so it is never cut off
  },
  clear: () => { if (toastWin && !toastWin.isDestroyed()) toastWin.webContents.send('banner', null); },
});
/** The 3 s timer: a banner asked for before the screen locked neither stays up nor waits behind the lock. */
function dropBannersIfLocked(): void {
  if (!banners.active) return;
  if (leavingSession) return banners.cancel();
  void presenceLocked().catch(() => true).then((locked) => { if (locked) banners.cancel(); });
}

async function pushApps(): Promise<TileState[]> {
  lastStates = await apps.states();
  send('apps', lastStates);
  return lastStates;
}

// ---- slide-up panel --------------------------------------------------------
/**
 * What opening the panel came to: the transition's number once it is up and focused, 'home' when
 * there was no app to open it over (Home was shown), or null when something newer replaced it.
 */
type PanelOpened = number | 'home' | null;

/**
 * Show the panel over the app in front. Over anything else (a bare desktop) the full home screen is the right answer.
 * `view` 'pip' shows the screen-in-screen pop-up there instead of the slide-up menu. One panel
 * transition (panelQueue): it supersedes any under way, and stops if a newer one comes.
 */
async function openPanel(view: PanelView = 'menu', request?: { generation: number; window: string }): Promise<PanelOpened> {
  const played = playOnUnderPanel(); // at the press, not when its turn comes
  return makingShowing(() => panelQueue.run((step) => openPanelStep(step, view, request, played)));
}

/** The app under the panel plays on: told to while it is still in front. Resolves once it does (or has given up). */
function playOnUnderPanel(): Promise<void> {
  dictation.cancel('the panel is opening');
  return dictation.settled(); // also when the button has stopped it already
}

async function openPanelStep(step: PanelStep, view: PanelView, request?: { generation: number; window: string }, played = playOnUnderPanel()): Promise<PanelOpened> {
  let claimed = false;
  try {
    return await openPanelNow(step, view, request, played, () => { claimed = true; });
  } finally {
    // Given up on (dropped, superseded, failed) before it was shown: the hidden panel keeps no
    // app, return window, view or transient parent of this attempt's.
    if (claimed && !panelOpen()) {
      panelReturnTo = null;
      panelAppId = null;
      panelAppIdentity = null;
      panelView = 'menu';
      void panelTransientFor(null);
    }
  }
}

async function openPanelNow(step: PanelStep, view: PanelView, request: { generation: number; window: string } | undefined, played: Promise<void>, claim: () => void): Promise<PanelOpened> {
  /** A screen-in-screen request (`request`) that something newer for screen-in-screen replaced: Home, a start, Stop. */
  const replaced = () => !!request && request.generation !== pipStartGeneration;
  let shown = false;
  /**
   * Given up on, with no newer transition to take the window over: a panel this showed goes again,
   * unfocused, rather than stay over the app (where its keys would still go to the app).
   */
  const drop = (): null => {
    if (shown && step.live && panelOpen()) hidePanel(false);
    return null;
  };
  await step.wait(played);
  if (replaced()) return drop();
  windowHandoff.cancel();
  apps.navigate();
  if (!panelWin || panelWin.isDestroyed()) { await goHome('panel window missing'); return 'home'; }
  // Over the window the request was made over, not whatever is in front by now.
  const active = request ? request.window : await step.wait(wm.activeWindow());
  const current = await step.wait(apps.appForWindow(active)); // one WM_CLASS read
  if (replaced()) return drop();
  if (!current) { await goHome('no app under the panel'); return 'home'; }
  claim();
  panelReturnTo = active;
  panelAppId = current.id;
  panelAppIdentity = launchIdentity(current, config.ui.browser);
  panelView = view;
  syncCameraOverlays(); // the panel already up (rare): its camera rule follows the view at once
  // Show first with what we already know; fresh running/installed states follow on the 'apps' channel.
  const state: PanelState = { apps: lastStates, currentAppId: current.id, pip: pipForPanel(), keepPlaying: keepPlayingFor(current.id), view, showing: newShowing() };
  panelWin.webContents.send('panel', state);
  resizePanel(false);
  // The app must stay in KWin's fullscreen layer while the panel has focus, or the
  // desktop taskbar is raised over it. A failure here costs only that polish.
  if (active) await step.wait(panelTransientFor(active));
  if (replaced()) return drop(); // nothing shown yet
  panelWin.showInactive();
  shown = true;
  // A first frame that fails or never comes (the one-second limit) is treated as painted: the
  // same path follows, so a request given up on meanwhile still hides it again.
  await step.wait(panelPainted().catch(() => undefined));
  if (replaced()) return drop();
  panelShownAt = Date.now();
  // Keep YouTube TV focused underneath both the slider and the chooser. A failed
  // binding falls back to the ordinary focused panel, never to a half-working remote.
  const keepFocus = !DEMO && active && current.type === 'web' && isYoutubeTv(current.url)
    && !panelWin.isFocused() && await step.wait(wm.activeWindow()) === active && panelKeys.start(active);
  if (!keepFocus) await step.wait(focusPanel());
  else console.log('Panel: remote navigation over YouTube TV, player kept in focus');
  if (view === 'pip') raisePinnedInset();
  void pushApps();
  panelQueue.settle(focusPanel);
  return panelQueue.current;
}

/**
 * The mouse reached the bottom edge. Unlike Menu, this does nothing unless one of our apps is
 * in front: on a bare desktop the bottom edge belongs to the taskbar, not to Sofa.
 */
async function openPanelFromEdge(): Promise<void> {
  const asked = panelQueue.current;
  const current = await apps.appForWindow(await wm.activeWindow());
  // A panel transition since (Red, Menu) answers for the screen: this older lookup gives way.
  if (asked !== panelQueue.current) return;
  if (!current || launcherInFront() || panelOpen()) return;
  await openPanel();
}

/**
 * The panel is already up over an app (its Screen-in-screen button, or Red pressed over it):
 * show the screen-in-screen pop-up in its place. The app under it, and where focus returns, stay.
 * Part of the transition (`step`) that asked for it.
 */
async function showPanelView(step: PanelStep, view: PanelView): Promise<void> {
  if (!panelWin || panelWin.isDestroyed() || !panelAppId) return;
  if (keyboardTarget) {
    keyboardTarget = null;
    keyboardMicAllowed = false;
    panelWin.webContents.send('keyboard', false);
  }
  const state: PanelState = { apps: lastStates, currentAppId: panelAppId, pip: pipForPanel(), keepPlaying: keepPlayingFor(panelAppId), view, showing: newShowing() };
  panelWin.webContents.send('panel', state);
  panelView = view;
  syncCameraOverlays();
  // Red over a start that had opened another app: the chooser is over the app under it again,
  // which is the current app again (under the panel, so not in front).
  if (panelCurrentMoved) markAppCurrent(panelAppId, false);
  // An earlier transition may have shown it and been replaced before it took the focus.
  if (!panelWin.isFocused() && !panelKeys.active) {
    await step.wait(focusPanel());
    panelShownAt = Date.now(); // focused now: a blur straight after is part of showing it, not a reason to hide
  }
  if (view === 'pip') raisePinnedInset();
  panelQueue.settle(focusPanel);
}

/** Give the panel's window the keyboard (the remote's arrows and OK), as opening it does. */
async function focusPanel(): Promise<void> {
  if (!panelWin || panelWin.isDestroyed() || !panelOpen()) return;
  panelKeys.stop();
  panelWin.focus();
  if (!DEMO) await wm.activate(xWindowId(panelWin)).catch(() => undefined);
}

/**
 * A panel that lost focus is stale: hide it, so the next Menu press opens a fresh panel. Not
 * while a start chosen in the screen-in-screen pop-up is opening its apps (each takes the focus):
 * the pop-up is that start's cover, and where Back cancels it and an error shows.
 */
function panelBlurred(): void {
  if (panelOpen() && !windowHandoff.active && !panelQueue.busy && !panelQueue.leftoverPending && pipStartInPanel === null && Date.now() - panelShownAt > 500) hidePanel(false);
}

/**
 * `panel:dismiss`: only the panel's own page may ask. The pop-up says which showing it closes
 * (`showing`): one for an earlier showing is ignored, and one that comes while a newer showing is
 * on its way (Red still looking at the app under it) waits for it, then applies only if its
 * showing is still the one up. Anything else under way that is not a new showing (a start chosen
 * in this pop-up) is superseded at once, as Back always did. (The slide-up menu and keyboard send
 * none: dismissed as asked.)
 */
function dismissPanelFrom(e: IpcMainInvokeEvent, showing?: unknown): void | Promise<void> {
  if (!fromPanel(e)) throw new Error('Dismiss: wrong window');
  userActed();
  if (showing === undefined) return dismissPanel();
  if (showing !== panelShowing.id) return;
  if (showingsPending > 0 && panelQueue.current !== panelShowing.token) {
    return panelQueue.whenIdle().then(() => (panelShowing.id === showing ? dismissPanel() : undefined));
  }
  return dismissPanel();
}

/**
 * Back, or the panel's own close: return to the app under it. A panel that is no longer up
 * (an action already handed focus to an app, or Home took over) has nothing to return to.
 */
function dismissPanel(): void | Promise<void> {
  if (!panelOpen()) return;
  return hidePanel(true);
}

/**
 * `reactivate`: Back to the app under the panel, as a panel transition (newest wins): the app is
 * activated first and the panel goes once that has painted, so nothing shows in between; a newer
 * transition meanwhile (Red, Menu) keeps the panel. Otherwise the panel goes at once, ending any
 * transition under way.
 */
function hidePanel(reactivate: boolean, openedId?: string): void | Promise<void> {
  if (reactivate) {
    const back = panelReturnTo;
    // Taken now: hiding the panel forgets them. Only after a start has opened an app does the
    // app under the panel need making current again; a plain Menu → Back changes nothing.
    const appId = panelCurrentMoved ? panelAppId : null;
    if (!back) return goHome('nothing to return to from the panel');
    // Another app opened or made current meanwhile (local control, voice: one that was already
    // opening when Back was pressed records itself when it is up) keeps the screen and stays the
    // current app: Back neither brings the app under the panel over it nor makes that current.
    //
    // Known limit: an app whose open was asked for just before Back and that became current just
    // before it (local control still moving its window) is taken as the app under the panel's
    // past, and Back returns to the app under the panel over it.
    let seen = { switches: apps.switches, last: apps.lastAppId };
    /** Nothing done by the user since this Back: its later focus changes still apply. */
    const acted = remoteGeneration;
    const latest = () => remoteGeneration === acted;
    const unchanged = () => apps.switches === seen.switches && apps.lastAppId === seen.last;
    const markReturned = () => {
      if (!appId || !unchanged() || !latest()) return;
      markAppCurrent(appId, true);
      seen = { switches: apps.switches, last: apps.lastAppId };
    };
    /** The app that became the current app meanwhile, if one did (only a switch counted: none). */
    const newer = () => (apps.lastAppId !== seen.last ? apps.get(apps.lastAppId ?? '') : undefined);
    /** The app under the panel is in front again, and the current app (what Home pauses), unless something newer has happened since. */
    const returned = async (still: () => boolean) => {
      const now = () => still() && latest();
      if (!now()) return;
      const other = newer();
      if (other) return refocusApp(other, now);
      await wm.activate(back);
      if (now()) markReturned();
    };
    return panelQueue.run(async (step) => {
      if (!newer()) await step.wait(wm.activate(back));
      await step.wait(panelPainted().catch(() => undefined));
      hidePanel(false);
      markReturned();
      // Current just then (even while the app under the panel was being activated): it has the screen.
      const other = newer();
      if (other && latest()) await refocusApp(other, latest);
      panelQueue.settle(returned);
    }).then(() => undefined, () => goHome('return from the panel failed'));
  }
  panelQueue.supersede(); // whatever was still on its way for this showing is no longer wanted
  panelKeys.stop();
  windowHandoff.cancel();
  keyboardTarget = null;
  keyboardMicAllowed = false;
  panelWin?.webContents.send('keyboard', false);
  panelReturnTo = null;
  panelAppId = null;
  panelAppIdentity = null;
  panelView = 'menu';
  panelCurrentMoved = false;
  panelWin?.hide();
  // Opening an app deliberately from the panel replaces the panel as the focus
  // target, even if a cancelled inset finishes opening afterwards.
  const opened = openedId && apps.foreground === openedId ? apps.get(openedId) : null;
  if (opened) panelQueue.settle(still => refocusApp(opened, still));
  resizePanel(false);
  // Never leave the hidden panel parented to an app window that may close.
  void panelTransientFor(null);
}

/**
 * After a start chosen in the pop-up opened another app and was cancelled: the app under the
 * panel is the current app again (Home pauses it). `inFront`: Back has brought it forward; Red
 * keeping the chooser up leaves it under the panel. Nothing changes if it already is.
 */
function markAppCurrent(appId: string, inFront: boolean): void {
  if (apps.lastAppId !== appId || apps.foreground !== (inFront ? appId : null)) apps.markCurrent(appId, inFront);
}

/** Serialised, so a clear from an earlier hide can never land after the next open's set. */
let panelTransientQueue: Promise<void> = Promise.resolve();
function panelTransientFor(parent: string | null): Promise<void> {
  panelTransientQueue = panelTransientQueue.then(async () => {
    if (!panelWin || panelWin.isDestroyed() || !wm.setTransientFor) return;
    await wm.setTransientFor(xWindowId(panelWin), parent).catch(() => undefined);
  });
  return panelTransientQueue;
}

async function panelPainted(): Promise<void> {
  if (!panelWin || panelWin.isDestroyed() || !panelWin.isVisible()) return;
  await waitForWindowPaint(() => panelWin!.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))'));
}

async function focusPip(action: 'base' | 'inset' | 'browse' | 'shrink'): Promise<void> {
  if (pip.pinned && action !== 'base') return toast('Camera pinned · remote controls stay with the foreground app');
  await windowHandoff.run(async () => {
    if (action === 'browse') await pip.browse();
    else if (action === 'shrink') await pip.shrink();
    else await pip.focus(action);
  }, () => { hidePanel(false); hideLauncher(); });
}

function resizePanel(keyboard: boolean): void {
  if (!panelWin || panelWin.isDestroyed()) return;
  // KWin's native-fullscreen transparent surfaces can lose their painted frame.
  if (!DEMO) panelWin.setBounds(panelBounds());
}

async function openKeyboard(): Promise<void> {
  pointer.stop();
  // The screen-in-screen pop-up has nothing to type into, and the keyboard would sit under it.
  if (panelOpen() && panelView === 'pip') return toast('Close Screen-in-screen to use the keyboard');
  if (!panelOpen()) {
    const opened = await openPanel();
    // No app to type into (a bare desktop: Home was shown instead).
    if (opened === 'home') return toast('Open an app and select a text field first');
    // Replaced while it opened (the pop-up shown, Back, Home): no keyboard for this one.
    if (opened === null || opened !== panelQueue.current || panelView === 'pip') return;
  }
  if (!panelReturnTo || !panelWin || !panelOpen()) return toast('Open an app and select a text field first');
  keyboardTarget = panelReturnTo;
  if (panelKeys.active) await focusPanel();
  if (!keyboardTarget || !panelOpen()) return;
  resizePanel(true);
  panelWin.webContents.send('keyboard', true);
}

/** The name of the app in front, for the remote guide. */
async function appNameFor(windowId: string | null): Promise<string | undefined> {
  const byWindow = await apps.appForWindow(windowId);
  return (byWindow ?? (apps.lastAppId ? apps.get(apps.lastAppId) : undefined))?.name;
}

// ---- watchdog --------------------------------------------------------------
/** An app the launcher opened lost its windows. Only take over the screen if that app was what the user was looking at. */
async function appGone(id: string, seen: boolean): Promise<void> {
  console.log(`Watchdog: ${id} ${seen ? 'has no windows any more' : 'never showed a window'}${apps.lastAppId === id ? '' : ' (not the current app; ignored)'}`);
  if (id === NODIE_ID) nodiePresenceSender.closed();
  if (apps.lastAppId !== id) return; // not the current app: forget it quietly
  const inFront = await apps.appForWindow(await wm.activeWindow());
  if (inFront && inFront.id !== id) return; // the user is already in another app of ours
  const name = apps.get(id)?.name ?? id;
  toast(seen ? `${name} closed` : `${name} didn’t open`);
  await goHome(`${name} ${seen ? 'closed (its window disappeared)' : 'never showed a window'}`);
}

// ---- remote buttons --------------------------------------------------------
async function onAction(action: GlobalAction): Promise<void> {
  if (quitting) return;
  if (action === 'back' && buttonTesting) return;
  if (!debouncer.allow(action)) return;
  // Only a press that navigates counts (Home, Menu, Red, Back over the panel): one for the app in
  // front (its Back, subtitles, colours) leaves you where you are, and a focus change left for
  // later (a cancelled start's late window given back) still applies.
  if (action === 'home' || action === 'power' || action === 'menu' || action === 'cameraToggle' || (action === 'back' && panelOpen())) userActed();
  if (dictation.active) {
    // Back only stops it. Record, like OK, means "I have finished" while it listens, and is Record
    // otherwise (below). Any other button stops it and does its own work.
    if (action === 'back') { dictation.cancel('Back', { byHand: true }); return; }
    if (action === 'nodieTalk' && dictation.finish()) return;
    if (action === 'home' || action === 'power') {
      const button = action === 'home' ? 'Home' : 'Power';
      return dictation.leave(button, LEFT_FOR_HOME, () => goHome(`${button} button`, action), { byHand: true });
    }
    if (action !== 'nodieTalk') dictation.cancel(`the ${action} button`, { byHand: true });
  }
  if (pointer.active) {
    pointer.stop();
    if (action === 'back') return toast('Normal remote controls');
  }
  // Back during an ask only stops it. Home stops it and still goes Home, which pauses what it
  // leaves: so nothing in front is played again first. Music behind plays on, as Home leaves it.
  if (action === 'back' && voice.cancel('Back')) return;
  if (action === 'home' || action === 'power') voice.cancel(action === 'home' ? 'Home' : 'Power', LEFT_FOR_HOME);
  const state = { launcherInFront: launcherInFront(), panelOpen: panelOpen() };
  console.log(`Remote: ${action} (${state.panelOpen ? 'panel' : state.launcherInFront ? 'Home' : `in ${apps.foreground ?? 'an app'}`})`);
  if (action !== 'info' && action !== 'back') guideReturnTo = null; // any other button abandons a guide opened over an app
  if (containersViewOpen && state.launcherInFront && !state.panelOpen && ['cameraToggle', 'cameraNext', 'cameraCorner', 'blue'].includes(action)) {
    win!.webContents.send('action', { action, context: 'home' } satisfies ActionEvent);
    return;
  }
  switch (action) {
    case 'cameraToggle':
      if (pip.state.active) {
        // A start chosen in the pop-up still arranging the pair is cancelled first (it would bring
        // its main app forward when done), then the pair stops.
        cancelPipStart();
        // The pop-up stays up: it has the focus, also after the cancelled start's late arranging.
        if (pipStartInPanel !== null) { panelQueue.supersede(); panelQueue.settle(focusPanel); }
        pairStoppedFromPanel();
        await pip.stop();
        return toast('Screen-in-screen stopped');
      }
      return showPipMenu();
    case 'cameraNext': {
      const state = pip.state;
      if (!state.active) return toast('Choose two apps with Red or Screen-in-screen');
      const active = await wm.activeWindow();
      const current = await apps.appForWindow(active);
      return focusPip(current?.id === state.insetId ? 'base' : 'inset');
    }
    case 'cameraCorner':
      if (!pip.state.active) return toast('Choose two apps with Red or Screen-in-screen');
      return pip.move();
    case 'blue':
      if (!pip.state.active) return toast('Choose two apps with Red or Screen-in-screen');
      return pip.resize();
    case 'back': {
      // While Red is still looking up the app, Back cancels that request. It must
      // not also reach the player and take the viewer out of the video.
      if (!state.panelOpen && showingsPending > 0) {
        panelQueue.supersede();
        return;
      }
      // A visible panel is always on top; guides and menus live in the main window.
      if (state.panelOpen) {
        panelWin!.webContents.send('action', { action, context: 'panel' } satisfies ActionEvent);
        return;
      }
      if (state.launcherInFront) {
        sendAction({ action, context: 'home' });
        return;
      }
      const active = await wm.activeWindow();
      const current = await apps.appForWindow(active);
      // Nod.ie's avatar has no page history: Back returns to Sofa, without
      // closing the assistant or changing microphone/camera state.
      if (current?.type === 'camera') return goHome('Back from a camera');
      if (current?.id === 'nodie') {
        const title = active ? await windowTitle(active) : '';
        if (title !== 'Nod.ie Settings') return goHome('Back from Nod.ie');
      }
      const key = backKeyFor(current ?? undefined);
      // One line per Back, so a report like "Back only shows YouTube's controls" can be checked.
      console.log(`Back: ${key} to ${current ? `${current.name} (${current.type})` : 'the window in front (not one of Sofa’s apps)'}, window ${active ?? 'unknown'}`);
      if (current?.type === 'web' && active) {
        await backToWebApp(key, active, {
          sendKeys: async (k) => { const sent = await sendKeysToApp(k); if (k !== key) console.log(`Back: ${current.name} asked for a real ${k}: ${sent ? 'sent' : 'dropped'}`); return sent; },
          watchHome: async (w) => { const request = await watchHomeRequest(w); console.log(`Back: ${current.name} asked for ${request ?? 'nothing'}`); return request; },
          activeWindow: () => wm.activeWindow(), goHome,
        });
      } else await sendKeysToApp(key);
      return;
    }
    case 'home':
      return goHome('Home button');
    case 'menu':
      if (decideMenu(state) === 'close-panel') return hidePanel(true);
      if (decideMenu(state) === 'open-panel') { await openPanel(); return; }
      await showHome('Menu button');
      sendAction({ action, context: 'home' });
      return;
    case 'power':
      return goHome('Power button', action);
    case 'info': {
      const context: ActionContext = contextFor(state);
      if (context === 'home') {
        // On the home screen Info toggles the guide; the renderer calls guideClosed(),
        // which returns to the app a previous Info press came from, if any.
        sendAction({ action, context });
        return;
      }
      const back = context === 'panel' ? panelReturnTo : await wm.activeWindow();
      const appName = await appNameFor(back);
      await showHome('guide');
      guideReturnTo = back;
      sendAction({ action, context, appName });
      return;
    }
    case 'nodieTalk':
      // After a dictation's bar and microphone have gone. Her ask takes over what that had paused.
      return dictation.leave('Record', PLAY_AGAIN, async () => {
        if (dictation.active) return toast('The microphone is still in use: try again'); // its recorder has not exited in time
        return voice.record();
      });
    case 'input':
      if (keyboardTarget) return hidePanel(true);
      // On Home there is nothing to type into: Input offers the other accounts instead.
      // Read the renderer's answer: it only asks on the Home screen itself.
      if (state.launcherInFront && !panelOpen()) { sendAction({ action: 'switchAccount', context: 'home' }); return; }
      return openKeyboard();
    case 'spareE': {
      if (state.launcherInFront || state.panelOpen) return toast('E turns subtitles on/off while watching a video');
      const target = await apps.appForWindow(await wm.activeWindow());
      const key = target?.hotkeys.subtitles;
      if (!key) return toast('Subtitles are not available in this app');
      await sendKeysToApp(key).catch(() => toast('Could not reach the subtitle control'));
      return;
    }
  }
}

/**
 * Screen-in-screen's pop-up (the panel's button, Red, Home's footer). Over an app it opens in
 * the panel's overlay, over that app, which keeps playing; closing it returns to that app. On
 * Home, or over anything that is not one of Sofa's apps, it opens on Home as before.
 */
async function showPipMenu(): Promise<void> {
  const generation = ++pipStartGeneration;
  // A panel transition: Back (or anything newer) before this is answered drops it; it drops any
  // still under way (an earlier Red, a Menu press, a Back still returning to the app).
  const onHome = await makingShowing(() => panelQueue.run(async (step) => {
    // Read the current app before bringing Sofa forward (including panel actions).
    const panel = panelOpen();
    const under = panel ? panelReturnTo : launcherInFront() ? null : await step.wait(wm.activeWindow());
    const current = under ? await step.wait(apps.appForWindow(under)) : null;
    if (generation !== pipStartGeneration) return null;
    if (current && panelWin && !panelWin.isDestroyed()) {
      console.log(`Screen-in-screen: pop-up over ${current.name}`);
      if (panel && panelOpen()) await showPanelView(step, 'pip');
      else await openPanelStep(step, 'pip', { generation, window: under! });
      return null;
    }
    return { over: current }; // on Home, or over a window that is not one of Sofa's apps
  }));
  if (!onHome) return; // shown over the app, or replaced
  await showHome('screen-in-screen chooser');
  if (generation !== pipStartGeneration) return;
  sendAction({ action: 'cameraToggle', context: 'home', appId: onHome.over?.id });
}

const CANCELLED = { ok: false, message: 'Cancelled' } as const;

async function startPip(baseId: string, insetId: string): Promise<{ ok: boolean; message?: string }> {
  userActed();
  if (DEMO) return { ok: false, message: 'Screen-in-screen needs two real app windows on an X11 desktop' };
  if (baseId === insetId || !apps.get(baseId) || !apps.get(insetId)) return { ok: false, message: 'Choose two different apps' };
  const generation = ++pipStartGeneration;
  // Chosen in the pop-up over an app: that overlay stays up throughout, in place of Home, as the
  // start's cover and owner, and the start is a panel transition: Back (or anything newer) ends it.
  if (panelOpen() && panelView === 'pip') {
    return (await panelQueue.run((step) => startPipNow(generation, baseId, insetId, step))) ?? CANCELLED;
  }
  return startPipNow(generation, baseId, insetId, null);
}

/**
 * The pop-up stages the inset without activating it or changing Home's pause target.
 * A newly launched external app may still take focus itself. Keep the pop-up usable
 * in that case too. Local control and Home's chooser use Home to cover the start.
 */
async function startPipNow(generation: number, baseId: string, insetId: string, step: PanelStep | null): Promise<{ ok: boolean; message?: string }> {
  const fromPopup = step !== null;
  if (fromPopup) pipStartInPanel = generation;
  latestPipStart = generation;
  /** Still this start (and, from the pop-up, still the newest panel transition). */
  const live = () => generation === pipStartGeneration && (!step || step.live);
  /** What is being waited for now: it may still finish (and take the focus) after this start was superseded. */
  let inFlight: Promise<unknown> = Promise.resolve();
  let pairing = false;
  /** AppManager's switch count right after this start's own latest open began: unchanged, nothing has been opened (or made current) since. */
  let ownSwitches: number | null = null;
  const wait = <T>(promise: Promise<T>): Promise<T> => { inFlight = promise; return step ? step.wait(promise) : promise; };
  pointer.stop();
  try {
    await wait(pip.stop());
    for (const id of [baseId, insetId]) {
      if (!live()) return CANCELLED;
      console.log(`Open: ${id} requested by screen-in-screen start (${baseId}+${insetId})`);
      if (fromPopup) panelCurrentMoved = true;
      const opening = apps.open(id, { pausePrevious: false, insetStart: fromPopup && id === insetId ? generation : undefined });
      ownSwitches = apps.switches;
      startSwitches = ownSwitches;
      const result = await wait(opening);
      if (fromPopup && live() && (!panelKeys.active || await wait(wm.activeWindow()) !== panelReturnTo)) {
        await wait(focusPanel());
      }
      if (!result.ok) return { ok: false, message: result.message ?? `${apps.get(id)?.name ?? 'App'} couldn’t open` };
    }
    if (!live()) return CANCELLED;
    const base = apps.get(baseId)!;
    const inset = apps.get(insetId)!;
    const baseWindows = await wait(wm.findByClass(base.wmClass));
    // A new camera is deliberately still unmapped, so a WM search cannot see it.
    const insetWindows = fromPopup && inset.type === 'camera' && cameraInputs
      ? cameraInputs.windowsFor(insetId) : await wait(wm.findByClass(inset.wmClass));
    const baseWindow = baseWindows.at(-1);
    const insetWindow = insetWindows.at(-1);
    if (!baseWindow || !insetWindow) throw new Error('One of the app windows closed');
    if (!live()) return CANCELLED;
    // Keep Sofa covering the desktop while KWin changes both app geometries (the pop-up does, over an app).
    if (!fromPopup) await showHome('screen-in-screen starting');
    if (!live()) return CANCELLED;
    // Electron reports DIP; EWMH geometry uses physical X11 pixels. Convert
    // the origin separately so mixed-scale display arrangements stay correct.
    const display = screen.getDisplayMatching(win!.getBounds());
    // A camera viewer stays unmapped until its main app is in front and Home has gone: it must
    // be mapped again after X11 prepared it (see pinnedCameraHidden), however this was started.
    pinnedStartHold = generation;
    syncCameraOverlays();
    pairing = true;
    await wait(pip.start({ appId: baseId, name: base.name, windowId: baseWindow }, { appId: insetId, name: inset.name, windowId: insetWindow, camera: inset.type === 'camera' }, physicalBounds(display)));
    if (!live()) { await pip.stop(); return CANCELLED; }
    hidePanel(false);
    hideLauncher();
    pinnedStartHold = null;
    syncCameraOverlays();
    toast(`${inset.name} over ${base.name} · Green switches remote · ${volumeKeys.length === 3 ? 'Volume/mute control the selected app' : 'Screen-in-screen has each app’s volume; volume keys still control the system'} · Yellow moves · Blue resizes · Red stops`);
    return { ok: true };
  } catch (error) {
    if (error instanceof Superseded) {
      // Superseded (Back, Red, Home) while something was still being done. What replaced it owns
      // the screen and the focus, but an app still opening or the pair still being arranged may
      // take the focus once it finishes: then, in the panel's turn, a pair this started is
      // stopped and the focus goes back where the newest transition left it.
      const paired = pairing;
      // An app still opening for it never comes forward or becomes the current app. Not if
      // anything has been opened since (voice, local control): that open is the user's, and has
      // already left this one behind.
      if (ownSwitches !== null && apps.switches === ownSwitches) apps.navigate();
      panelQueue.afterLeftover(inFlight, async (cleanup) => {
        if (paired && latestPipStart === generation) await cleanup.wait(pip.stop());
        // Only if this start's own apps took the focus: not an app opened since on purpose.
        const front = await cleanup.wait(apps.appForWindow(await cleanup.wait(wm.activeWindow())).catch(() => null));
        // (reassert puts back the focus of the newest finished transition, so a newer press's own.)
        if (!front || front.id === baseId || front.id === insetId) await cleanup.wait(panelQueue.reassert());
      });
      throw error;
    }
    // Cancelled meanwhile (Home, a newer start, Stop): what replaced it owns the screen, the focus
    // and the pair; this start touches none of them. (pip.start undoes its own half-done work.)
    if (!live()) return CANCELLED;
    await wait(pip.stop());
    // The pop-up, still up, shows the error and offers the apps again; otherwise Home does.
    if (fromPopup && panelOpen()) {
      if (!panelKeys.active) await wait(focusPanel());
    } else await showHome('screen-in-screen failed to start');
    if (!live()) return CANCELLED;
    const message = (error as Error).message || 'Couldn’t start screen-in-screen';
    toast(message);
    return { ok: false, message };
  } finally {
    // A superseded pair may still be taking its snapshots. Let it finish
    // before discarding a viewer it never pinned.
    if (fromPopup && cameraInputs && apps.get(insetId)?.type === 'camera') {
      const discard = () => cameraInputs?.discardStaged(insetId, generation);
      if (pairing) void inFlight.then(discard, discard);
      else discard();
    }
    // A newer start owns the hold now; otherwise never leave the viewer hidden.
    if (pinnedStartHold === generation) { pinnedStartHold = null; syncCameraOverlays(); }
    if (pipStartInPanel === generation) pipStartInPanel = null;
    if (latestPipStart === generation) startSwitches = null;
  }
}

/**
 * A pair stopped from the panel (its Stop, or Red over its controls): from now on the app under
 * the panel is the current app (what Home pauses, even before you are back in it), not the inset
 * the pair's start opened last. In front only once Back brings it there.
 */
function pairStoppedFromPanel(): void {
  if (!panelOpen() || !panelAppId || !pip.state.active) return;
  panelCurrentMoved = true;
  markAppCurrent(panelAppId, false);
}

/**
 * The pop-up's Stop (also sent by its Back while a start is under way): screen-in-screen ends,
 * and a start under way is cancelled.
 */
async function stopPipFromControl(): Promise<void> {
  userActed();
  cancelPipStart();
  pairStoppedFromPanel();
  await pip.stop();
}

/**
 * A start under way is cancelled (Stop, Red): it goes no further, and an app it is still opening
 * never comes forward or stays the app in front (Now Playing). Not if anything has been opened
 * since (local control, voice): that open is the user's, and has already left the start's behind.
 */
function cancelPipStart(): void {
  pipStartGeneration++;
  if (startSwitches === null || apps.switches === startSwitches) apps.navigate();
}

async function onTransport(command: TransportCommand): Promise<void> {
  if (quitting || Date.now() - lastTransport < 300) return;
  lastTransport = Date.now();
  if (pip.pinned && !pip.state.baseId) {
    toast('Main app closed; open an app to control it');
    return;
  }
  let target = panelOpen() ? panelReturnTo : await wm.activeWindow();
  const lastId = pip.state.active ? (pip.state.focused === 'inset' ? pip.state.insetId : pip.state.baseId) : apps.lastAppId;
  if (launcherInFront() && lastId) {
    const current = apps.get(lastId);
    if (current) target = (await wm.findByClass(current.wmClass)).at(-1) ?? null;
  }
  // On Home or with Nod.ie in front, music left playing behind (pauseWhenLeft = false) gets the
  // buttons when the last app isn't playing: Pause stops the music you can hear, not a film that
  // is already paused, and a second press plays that music again.
  if (!pip.state.active) target = await musicButtons.windowFor(target, launcherInFront());
  const current = await apps.appForWindow(target);
  if (!current || !target) return mediaKeys.desktopFallback(command).catch(() => {});
  // Games get no player commands: a stray pause or key in a game is worse than none.
  if (current.type === 'camera' || current.id === 'nodie' || current.group === 'games') return;
  if (current.brand === 'tidal' && target === await wm.activeWindow()) {
    const key = { PlayPause:'F9', Stop:'F7', Next:'F10', Previous:'F11' }[command];
    await sendKeysToApp(`ctrl+shift+${key}`);
    return;
  }
  if (!await media.controlWindow(target, command, { flatpakId: current.flatpak })) toast(`${current.name} has no player ready`);
}

function registerButtons(): void {
  pointer.stop();
  if (panelKeys.active) void focusPanel();
  globalShortcut.unregisterAll();
  okButton.dropped(); // the settings may be reloaded while a dictation listens: OK still ends it
  if (DEMO || buttonTesting) return; // never grab keys in demo mode; the button test wants raw keys
  const failed: string[] = [];
  for (const [action, accel] of Object.entries(config.buttons) as [GlobalAction, string][]) {
    try {
      if (!globalShortcut.register(accel, () => void onAction(action).catch(() => toast('Couldn’t apply that remote action')))) failed.push(`${action} (${accel})`);
    } catch {
      failed.push(`${action} (${accel})`);
    }
  }
  if (!mediaKeys.register(command => void onTransport(command).catch(() => toast('Player control unavailable')))) failed.push('player controls');
  volumeKeys.splice(0);
  volumeAttempted = false;
  syncPipVolume(pip.state);
  if (failed.length) toast(`Couldn’t claim remote buttons: ${failed.join(', ')}`);
}

/** Button test: release the global grabs so the window sees the raw keys; reclaim them after. */
function setButtonTest(active: boolean): void {
  if (buttonTesting === active) return;
  buttonTesting = active;
  registerButtons();
}

/** Force the button test off (window lost focus, renderer gone, another app opened): the remote must work. */
function leaveButtonTest(): void {
  if (!buttonTesting) return;
  setButtonTest(false);
  sendAction({ action: 'home', context: 'home' });
}

// ---- local control command -------------------------------------------------
/** Choosing a tile: on Home, in the panel, or by local control. */
async function openTile(id: string, source: string, viaPanel = false): ReturnType<typeof apps.open> {
  pipStartGeneration++;
  const previousPair = pip.state;
  const result = await openApp(id, {}, source);
  if (result.ok && previousPair.active && !pip.state.active) for (const previous of [previousPair.baseId, previousPair.insetId]) if (previous && previous !== id) void apps.pause(previous);
  if (result.message) toast(result.message);
  if (viaPanel) hidePanel(false, result.ok ? id : undefined);
  setTimeout(() => void pushApps(), 1500);
  return result;
}

/**
 * End screen-in-screen and leave one of the two full screen. Keeping the main app is the
 * panel's "Close second screen"; keeping the inset closes the main app instead. A pinned
 * camera's main app is independent of it and is never closed.
 */
async function closePipKeeping(keep: 'base' | 'inset'): Promise<void> {
  const { baseId, insetId, pinned } = pip.state;
  const [stayId, goId] = keep === 'base' ? [baseId, insetId] : [insetId, baseId];
  const generation = ++pipStartGeneration;
  await pip.stop();
  if (generation !== pipStartGeneration) return;
  if (!pinned && goId && !await apps.close(goId)) toast(`Screen-in-screen stopped; ${apps.get(goId)?.name ?? 'the other app'} could not close`);
  if (generation !== pipStartGeneration) return;
  if (pinned && keep === 'base') { if (panelOpen()) await hidePanel(true); return; }
  if (stayId) {
    console.log(`Open: ${stayId} requested by screen-in-screen stop`);
    // The camera takes the screen from its main app, which stops playing as for any switch.
    await apps.open(stayId, { pausePrevious: pinned });
  }
  if (generation !== pipStartGeneration) return;
  hidePanel(false);
  hideLauncher();
}

// ---- local control (control-server.ts): the Nod.ie assistant opens apps ------
/** The app in front, or the one behind Home; null when nothing is open. */
async function currentAppId(): Promise<string | null> {
  const pair = pip.state;
  if (pair.active && pair.baseId) return pair.baseId;
  if (launcherInFront()) return apps.lastAppId && await apps.isRunning(apps.lastAppId) ? apps.lastAppId : null;
  const front = await apps.appForWindow(panelReturnTo ?? await wm.activeWindow()).catch(() => null);
  return front?.id ?? apps.foreground;
}

/**
 * Open a web app on `url`. A web app can't be sent to a new page once open: start it afresh,
 * closing it as the panel's Close does (screen-in-screen let go of it first), and only
 * reopening once its window has really gone.
 */
async function restartAt(id: string, url: string, why: string): Promise<{ ok: boolean; message?: string }> {
  const app = apps.get(id);
  if (!app) return { ok: false, message: 'No such app' };
  pointer.stop();
  if (await apps.isRunning(id)) {
    pipStartGeneration++;
    await pip.closing(id);
    if (!await apps.close(id)) return { ok: false, message: `Couldn’t restart ${app.name}` };
    if (!await waitUntilGone(() => apps.isRunning(id))) return { ok: false, message: `${app.name} didn’t close in time` };
  }
  const result = await openApp(id, { url }, why);
  if (result.ok && panelOpen()) hidePanel(false, id);
  setTimeout(() => void pushApps(), 1500);
  return result;
}

/** One request, already checked: also the way in for voice commands spoken on Home. */
const controlDispatch = createControlDispatcher({
  visible: (id) => (visibleIds.has(id) ? apps.get(id) : undefined),
  app: (id) => apps.get(id),
  tiles: async () => (await apps.states()).filter((t) => t.installed),
  screen: () => {
    const { screen: where, pip: pair } = screenSnapshot({ launcherInFront: launcherInFront(), foregroundId: apps.foreground, lastAppId: apps.lastAppId, pip: pip.state, app: (id) => apps.get(id) });
    return { screen: where, pip: pair };
  },
  locked: presenceLocked, // fail-closed: a lock that can't be read counts as locked
  busy: () => buttonTesting || (homeConfirmOpen && !!win && !win.isDestroyed() && win.isVisible()),
  current: currentAppId,
  open: async (id) => {
    voice.screenChanged('app');
    pointer.stop();
    const result = await openTile(id, 'local control');
    if (result.ok && panelOpen()) hidePanel(false, id);
    return result;
  },
  startPip: (baseId, insetId) => { voice.screenChanged('app'); return startPip(baseId, insetId); },
  pair: () => (pip.state.active && pip.state.insetId ? { baseId: pip.state.baseId, insetId: pip.state.insetId } : null),
  placeInset: (corner) => pip.place(corner),
  // Only a camera viewer is Sofa's own window; another app's inset is taken to be where KWin put it.
  insetShown: () => {
    const pair = pip.state;
    if (!pair.active || !pair.insetId) return false;
    return !pair.pinned || !!cameraInputs?.isShown(pair.insetId);
  },
  closePip: (keep) => { voice.screenChanged(); return closePipKeeping(keep); },
  canSearch: (id) => hasSearchPage(apps.get(id)),
  search: async (id, query) => {
    const app = apps.get(id);
    const url = app ? searchUrl(app, query) : null;
    if (!app || !url) return { ok: false, message: 'No search page' };
    voice.screenChanged('app');
    return restartAt(id, url, 'local control search');
  },
  history: {
    enabled: () => watchHistory.active(),
    recent: (limit, appId) => watchHistory.recent(limit, appId),
    get: (id) => watchHistory.get(id),
  },
  canWatch: (id) => { const app = apps.get(id); return !!app && app.type === 'web' && isYoutubeTv(app.url); },
  watch: async (id, youtubeId) => {
    // The address is made here, from the video's id: the history never holds one.
    const url = youtubeTvWatchUrl(youtubeId);
    if (url) voice.screenChanged('app');
    return url ? restartAt(id, url, 'local control resume') : { ok: false, message: 'Not a video id' };
  },
  home: () => { voice.screenChanged(); return goHome('local control'); },
  dictation, // `listen` for a web app, and `giveWay` to everything else
  media: async (action) => {
    const outcome = await mediaCommand(action, { ...mediaRoutes, hold: mediaHold });
    // What she did stands: the voice bar must not play again what it paused to listen.
    if (outcome === 'ok') voice.screenChanged('media');
    return outcome;
  },
  background: () => config.ui.background,
  setBackground: async (id) => {
    if (DEMO) return { ok: false, message: 'Background persistence is disabled in demo mode' };
    try { writeBackground(configPath, id); } catch { return { ok: false, message: 'Couldn’t save the background' }; }
    await loadConfig(); // every window repaints, as after Menu → Background
    return { ok: true };
  },
  toast,
  notify: (banner) => banners.push(banner),
});
const control = new ControlServer({ demo: DEMO || SELF_CHECK, dispatch: controlDispatch, log: (line) => console.log(line) });

async function openCommand({ appId, search }: OpenCommand): Promise<void> {
  pipStartGeneration++;
  const previousPair = pip.state;
  pointer.stop();
  leaveButtonTest();
  const target = apps.get(appId);
  if (!target) return toast(`Unknown app: ${appId}`);
  let url: string | undefined;
  let note: string | undefined;
  if (search) {
    if (target.type !== 'web') note = 'search is ignored for desktop apps';
    else if (await apps.isRunning(appId)) note = 'already open, so no search; close it first';
    else if (!target.searchUrl) note = 'it has no search page';
    else url = searchUrl(target, search) ?? undefined;
  }
  const result = await openApp(appId, url ? { url } : {}, 'open command');
  if (result.ok && panelOpen()) hidePanel(false, appId);
  if (result.ok && previousPair.active && !pip.state.active) for (const id of [previousPair.baseId, previousPair.insetId]) if (id && id !== appId) void apps.pause(id);
  const text = [result.message ?? (note ? target.name : ''), note].filter(Boolean).join(' · ');
  if (text) toast(text);
  setTimeout(() => void pushApps(), 1500);
}

async function handleCommand(parsed: ParsedCommand): Promise<void> {
  if (!parsed) return goHome('unrecognised command');
  if (!parsed.ok) {
    console.error(parsed.error);
    return toast(parsed.error);
  }
  return openCommand(parsed.command);
}

// ---- IPC -------------------------------------------------------------------
/** Only our own windows, showing our bundled page, may call into the main process. */
function trusted(e: IpcMainInvokeEvent): boolean {
  const ours = [win, panelWin, toastWin].some((w) => w && !w.isDestroyed() && w.webContents === e.sender);
  const url = e.senderFrame?.url ?? '';
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  const fromBundle = url.startsWith(rendererFileUrl) || (!!devUrl && DEV && !app.isPackaged && url.startsWith(devUrl));
  return ours && fromBundle;
}

function handle(channel: string, fn: (e: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void {
  ipcMain.handle(channel, (e, ...args) => {
    if (!trusted(e)) throw new Error(`${channel}: untrusted sender`);
    return fn(e, ...args);
  });
}

/** Menu → "Keep playing when I leave" for this app, or null where it isn't offered (no [[apps]] entry of its own, a game, a camera, Nod.ie). */
function keepPlayingFor(appId: string): KeepPlayingState | null {
  return keepPlayingState(apps.get(appId), config.configuredApps.some((c) => c.app.id === appId));
}

/**
 * The panel's toggle, for the app under that panel only: write `pauseWhenLeft` for its [[apps]]
 * entry, then reload. The app Sofa holds in memory gets the new value first (the write is
 * synchronous), so leaving it right after already follows it, without waiting for the reload;
 * a write that fails puts the old value back, shows a toast and changes nothing.
 */
async function setKeepPlaying(appIdValue: unknown, onValue: unknown): Promise<KeepPlayingState & { ok: boolean }> {
  const appId = validateAppId(appIdValue);
  const on = validatePauseWhenLeft(onValue);
  // The app under the panel, taken now, before anything is awaited: never one found later.
  const under = panelOpen() ? menuAppId() : null;
  const underIdentity = panelAppIdentity;
  const before = keepPlayingFor(appId);
  if (!before) throw new Error('Keep playing is not offered for this app');
  if (under !== appId) throw new Error('Keep playing: not the app under the menu');
  const app = apps.get(appId)!;
  const name = app.name;
  // The id now names another app than the one the Menu was opened over (a config reload): its entry is not this one.
  if (launchIdentity(app, config.ui.browser) !== underIdentity) {
    console.log(`Keep playing: ${appId} now names another app than the Menu was opened over: not saved`);
    toast('Settings changed: open the Menu again');
    return { ...before, ok: false };
  }
  if (DEMO) {
    toast('Settings aren’t saved in demo mode');
    return { ...before, ok: false };
  }
  const previous = app.pauseWhenLeft;
  app.pauseWhenLeft = !on;
  try {
    // The file must still give this id that app too (saved since, not yet reloaded): checked as it is written.
    writeAppPauseWhenLeft(configPath, appId, !on, underIdentity);
  } catch (error) {
    app.pauseWhenLeft = previous;
    if (error instanceof SettingsChangedError) {
      console.log(`Keep playing: ${appId} now names another app in config.toml: not saved`);
      toast('Settings changed: open the Menu again');
      return { ...before, ok: false };
    }
    console.error(`Keep playing: couldn't save pauseWhenLeft = ${!on} for ${name}: ${(error as Error).message}`);
    toast(`Couldn’t save that setting for ${name}`);
    return { ...before, ok: false };
  }
  console.log(`Keep playing: ${name} set to ${on ? 'keep playing' : 'pause'} when left (pauseWhenLeft = ${!on})`);
  await loadConfig();
  return { ...(keepPlayingFor(appId) ?? { appId, on }), ok: true };
}

/** How many times Close apps has read the running state: each answer's stamp. */
let closeListReads = 0;

/**
 * Menu → "Close apps…": the running apps (Home's running dots) that may be closed here, each with
 * its row token (its id and what it launches) and whether its player says Playing (a hint only).
 */
/** How long one row's "Playing" hint may take before the list goes without it. */
const PLAYING_HINT_MS = 1000;
function withinHint(lookup: Promise<boolean>): Promise<boolean> {
  return new Promise((resolve) => {
    const late = setTimeout(() => resolve(false), PLAYING_HINT_MS);
    lookup.then((playing) => { clearTimeout(late); resolve(playing); }, () => { clearTimeout(late); resolve(false); });
  });
}

let closeListQueue: Promise<unknown> = Promise.resolve();
/**
 * Close apps' list, read one at a time: a read finishes (its players asked too) before the next
 * reads the running state, so a later stamp is always a later look, and the panel's "freshest
 * stamp wins" can't put back a row an overlapping, slower read saw before it went.
 */
function runningApps(): Promise<RunningAppsList> {
  const read = closeListQueue.then(readRunningApps, readRunningApps);
  closeListQueue = read.catch(() => undefined);
  return read;
}

async function readRunningApps(): Promise<RunningAppsList> {
  const tiles = await pushApps();
  // Stamped when the running state is read: the panel shows the freshest read, whichever answers first.
  const stamp = ++closeListReads;
  const rows = await runningAppRows<ResolvedApp>(tiles, (id) => apps.get(id), (a) => {
    if (DEMO) return Promise.resolve(false); // never ask this PC's players in demo mode
    // Only the "Playing" hint: never let a slow window or player hold the list (or the reads queued behind it).
    return withinHint((async () => {
      const [windowId] = await wm.findByClass(a.wmClass).catch((): string[] => []);
      const player = windowId ? await mediaRoutes.players.playerForWindow(windowId, { flatpakId: a.flatpak }).catch(() => null) : null;
      return !!player && await mediaRoutes.players.playbackStatus(player).catch(() => null) === 'Playing';
    })());
  }, (a) => rowToken(a, config.ui.browser));
  return { stamp, rows };
}

/**
 * Close one app from that list, confirmed ("Close X?", then OK on the same row): `tokenValue` is
 * that row's token. Closed only while the id still launches what the row showed ('changed'
 * otherwise, and the list is read again), and then exactly as the panel's Close app closes it
 * (screen-in-screen lets go of it, AppManager.close). One already gone answers with the list as it
 * is now. The app under the menu: Home is shown after, as Menu → Close does, unless you have gone
 * to another app or Home meanwhile.
 */
async function closeRunningApp(idValue: unknown, tokenValue: unknown): Promise<CloseAppResult> {
  const appId = validateAppId(idValue);
  const named = apps.get(appId)?.name ?? lastStates.find((t) => t.id === appId)?.name ?? appId;
  const gone = async (): Promise<CloseAppResult> => {
    toast(`${named} has already closed`);
    return { outcome: 'not-running', home: false, ...await runningApps() };
  };
  const changed = async (): Promise<CloseAppResult> => {
    console.log(`Close apps: ${appId} now launches another app than was listed: not closed`);
    toast('That app changed. Check the list again.');
    return { outcome: 'changed', home: false, ...await runningApps() };
  };
  const listed = apps.get(appId);
  if (!listed) return gone();
  if (typeof tokenValue !== 'string' || tokenValue !== rowToken(listed, config.ui.browser)) return changed();
  // Taken before anything is awaited: the app under the menu, and how many switches there have been.
  const underMenu = panelOpen() && menuAppId() === appId;
  const switches = apps.switches;
  const tile = (await pushApps()).find((t) => t.id === appId);
  // Bound again after that await, right before the close: still running, still the same app, never Nod.ie.
  const target = apps.get(appId);
  if (!target || !tile || !listedForClosing(tile)) return gone();
  // Its token, or keepOnClose since (not part of it): not the app that was listed.
  if (rowToken(target, config.ui.browser) !== tokenValue || keepsRunning(target)) return changed();
  // The panel's Close app, as on main.
  pipStartGeneration++;
  await pip.closing(appId);
  // Bound once more right before anything is signalled: screen-in-screen letting go of it takes time.
  const now = apps.get(appId);
  if (!now) return gone(); // its entry removed meanwhile: nothing left to close
  if (rowToken(now, config.ui.browser) !== tokenValue || keepsRunning(now)) return changed();
  const closed = await apps.close(appId);
  console.log(`Close apps: ${target.name} ${closed ? 'closed' : 'was not running'} (from the menu${underMenu ? ', the app under it' : ''})`);
  toast(closed ? `Closed ${target.name}` : `${target.name} isn’t running`);
  if (underMenu && closed && apps.switches === switches && !launcherInFront()) {
    await goHome(`closed ${target.name} from Close apps`);
    return { outcome: 'closed', home: true, stamp: 0, rows: [] };
  }
  return { outcome: closed ? 'closed' : 'not-running', home: false, ...await runningApps() };
}

function fromPanel(e: IpcMainInvokeEvent): boolean {
  return !!panelWin && e.sender === panelWin.webContents;
}

function fromToasts(e: IpcMainInvokeEvent): boolean {
  return !!toastWin && !toastWin.isDestroyed() && e.sender === toastWin.webContents;
}

function registerIpc(): void {
  handle('launcher:appearance', () => appearance());
  handle('toast:here', (e, id) => { if (fromToasts(e)) barWindow.answered(id); });
  handle('toast:voiceDrawn', (e, id) => { if (fromToasts(e)) barWindow.drawn(id); });
  handle('launcher:homeInFront', () => launcherInFront());
  handle('launcher:setTheme', async (_e, value) => {
    const theme = validateTheme(value);
    if (DEMO) throw new Error('Theme persistence is disabled in demo mode');
    writeTheme(configPath, theme);
    await loadConfig();
  });
  handle('launcher:setBackground', async (_e, value) => {
    const background = validateBackground(value);
    if (DEMO) throw new Error('Background persistence is disabled in demo mode');
    writeBackground(configPath, background);
    await loadConfig();
  });
  handle('launcher:screens', async () => {
    const primary = screen.getPrimaryDisplay().id;
    const current = win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()).id : primary;
    return {
      choice: config.ui.screen,
      screens: (await namedDisplays()).map(({ name, display }) => ({
        name,
        width: Math.round(display.bounds.width * display.scaleFactor),
        height: Math.round(display.bounds.height * display.scaleFactor),
        primary: display.id === primary,
        builtIn: !!display.internal,
        current: display.id === current,
      })),
    };
  });
  handle('launcher:setScreen', async (_e, value) => {
    const choice = validateScreen(value);
    if (DEMO) throw new Error('Screen persistence is disabled in demo mode');
    writeScreen(configPath, choice);
    await loadConfig();
    await placeHome();
  });
  handle('launcher:wakeWord', () => config.wakeWord);
  handle('launcher:setWakeWord', async (_e, value) => {
    const choice = validateWakeWord(value);
    if (DEMO) throw new Error('Wake word persistence is disabled in demo mode');
    writeWakeWord(configPath, choice);
    await loadConfig();
    wakeScreenChanged(); // arm or disarm now, not at the next look
  });
  // The setting only: what was heard and replied never leaves the main process.
  handle('launcher:voiceTranscripts', () => config.voiceTranscriptHours ?? 'off');
  handle('launcher:setVoiceTranscripts', async (_e, value) => {
    const choice = validateVoiceTranscripts(value);
    if (DEMO) throw new Error('Voice transcript persistence is disabled in demo mode');
    writeVoiceTranscripts(configPath, choice);
    await loadConfig();
    voiceTranscripts.apply(); // off deletes the file now; a shorter period prunes now
  });
  handle('launcher:browsers', () => ({ choice: config.ui.browser, installed: browsers.installed.map((b) => b.id), defaultBrowser: browsers.defaultBrowser?.id ?? null }));
  handle('launcher:setBrowser', async (_e, value) => {
    const browser = validateBrowser(value);
    if (DEMO) throw new Error('Browser persistence is disabled in demo mode');
    if (browser !== 'default' && !browsers.installed.some((b) => b.id === browser)) throw new Error('Browser is not installed');
    writeBrowser(configPath, browser);
    await loadConfig();
    await pushApps();
  });
  // Screenshots never ask this PC about its microphones (--demo-no-echo-cancel: a PC without the source).
  handle('launcher:microphone', async () => DEMO
    ? flag('demo-no-echo-cancel')
      ? { echoCancel: true, available: false, description: 'USB microphone' }
      : { echoCancel: true, available: true, description: 'Echo-cancelled microphone (USB microphone)' }
    : microphoneState(await micSources(true, !config.voiceEchoCancel), config.voiceEchoCancel));
  handle('launcher:setEchoCancel', async (_e, value) => {
    const on = validateEchoCancel(value);
    if (DEMO) throw new Error('Microphone persistence is disabled in demo mode');
    writeEchoCancel(configPath, on);
    await loadConfig();
  });
  handle('launcher:containersView', (e, open) => {
    if (e.sender !== win?.webContents || typeof open !== 'boolean') throw new Error('Invalid containers view state');
    containersViewOpen = open;
  });
  // Lightning Piggy: the home window only. Connection strings come in (once, validated in
  // PiggyService) and never go out; the page gets ids, names, themes and balances.
  const homeOnly = (e: IpcMainInvokeEvent) => { if (e.sender !== win?.webContents) throw new Error('Lightning Piggy: wrong window'); };
  handle('piggy:state', (e) => { homeOnly(e); return piggy().state(); });
  handle('piggy:view', (e, open) => {
    homeOnly(e);
    if (typeof open !== 'boolean') throw new Error('Invalid Lightning Piggy view state');
    piggyViewOpen = open;
    if (!open) piggyPairing.close('left');
    syncPiggy();
  });
  handle('piggy:pairing', async (e, open) => {
    homeOnly(e);
    if (typeof open !== 'boolean') throw new Error('Invalid pairing state');
    if (!open) { piggyPairing.close('left'); return undefined; }
    if (!piggyViewOpen || !win?.isVisible()) return { ok: false, message: 'Open Lightning Piggy first' };
    // Screenshots: a made-up address; nothing listens.
    if (DEMO) return { ok: true, url: DEMO_PAIRING_URL };
    const state = piggy().state();
    if (!state.canAdd) return { ok: false, message: state.addBlocked ?? 'Adding wallets is off' };
    return piggyPairing.open();
  });
  handle('piggy:scanning', (e, open) => {
    homeOnly(e);
    if (typeof open !== 'boolean') throw new Error('Invalid scanning state');
    setPiggyScanning(open && piggyViewOpen);
  });
  // The scan screen's camera tuning: the Kinect bridge's exposure (written here, the page
  // can't), or a change it made to a webcam itself, logged in one line. Checked first.
  handle('piggy:camera', (e, raw) => {
    homeOnly(e);
    const change = parseCameraChange(raw);
    if (!change || !piggyScanning) return false;
    if (change.setting === 'kinect' && !kinectExposure.set(change.value as number)) return false;
    console.log(cameraChangeLine(change));
    return true;
  });
  handle('piggy:add', (e, uri) => {
    homeOnly(e);
    if (!piggyViewOpen || typeof uri !== 'string' || uri.length > MAX_NWC_URI) return { ok: false, message: 'That is not a wallet connection' };
    return piggy().add(uri);
  });
  handle('piggy:addFromClipboard', async (e) => {
    homeOnly(e);
    if (!piggyViewOpen) return { ok: false, message: 'Open Lightning Piggy first' };
    const text = DEMO ? '' : (await clipboard.readText()).trim();
    if (!text) return { ok: false, message: 'The clipboard is empty: copy the wallet’s connection first' };
    if (text.length > MAX_NWC_URI) return { ok: false, message: 'The clipboard holds something too long to be a wallet connection' };
    const result = piggy().add(text);
    // Saved (encrypted): don't leave a spending key lying on the clipboard, unless it has changed since.
    if (result.ok && (await clipboard.readText()).trim() === text) clipboard.clear();
    return result;
  });
  handle('piggy:update', (e, id, patch) => { homeOnly(e); return piggy().update(id, patch); });
  handle('piggy:remove', (e, id) => { homeOnly(e); return piggy().remove(id); });
  handle('piggy:refresh', async (e) => { homeOnly(e); if (piggyViewOpen) await piggy().refreshAll(); });
  handle('launcher:overlay', (e, open, confirming) => {
    if (e.sender !== win?.webContents || typeof open !== 'boolean') throw new Error('Invalid overlay state');
    homeOverlayOpen = open; homeConfirmOpen = open && confirming === true; syncCameraOverlays();
  });
  handle('launcher:systemMuted', () => systemMute.muted);
  handle('apps:list', () => pushApps());
  handle('apps:open', (e, id) => (typeof id === 'string' ? openTile(id, fromPanel(e) ? 'panel' : 'home tile', fromPanel(e)) : { ok: false }));
  handle('apps:close', async (e, id) => {
    if (typeof id !== 'string') return;
    const target = apps.get(id);
    if (!target) return;
    pipStartGeneration++;
    await pip.closing(id);
    const closed = await apps.close(id);
    toast(closed ? `Closed ${target.name}` : `${target.name} isn’t running`);
    if (fromPanel(e)) await goHome(`closed ${target.name} from the panel`); // the app under the panel is gone (or never was): nothing to return to
    setTimeout(() => void pushApps(), 1500);
  });
  handle('launcher:close', async () => {
    pointer.stop();
    const generation = ++pipStartGeneration;
    await pip.stop();
    await apps.closeSession();
    // Home may have been pressed while a slow app was closing.
    if (generation === pipStartGeneration) hideLauncher();
  });
  handle('launcher:clearWatchHistory', () => {
    watchHistory.clear();
    toast('Watch history cleared');
  });
  handle('launcher:username', () => (DEMO ? 'tvuser' : userInfo().username));
  handle('launcher:logOff', async () => {
    if (DEMO) return toast('Log off is disabled in demo mode');
    leavingSession = true;
    wake.update(); // the microphone closes before the session goes
    try {
      await logOff(await graphicalSessionId(), ({ file, args }) => new Promise<void>((resolve, reject) => {
        execFile(file, args, { timeout: 10_000 }, (err) => err ? reject(err) : resolve());
      }));
      // An app can still refuse the log off (KDE asks it to close): if the session is still here
      // a minute later, stop reporting it as leaving so Nod.ie's control isn't refused forever.
      setTimeout(() => { leavingSession = false; }, 60_000).unref();
    } catch {
      leavingSession = false;
      graphicalSession.forget();
      toast('Couldn’t log off. Try again from the desktop.');
      throw new Error('Log off failed');
    }
  });
  handle('launcher:switchAccount', async () => {
    if (DEMO) return toast('Switching account is disabled in demo mode');
    leavingSession = true;
    wake.update(); // the microphone closes before the session goes
    try {
      await switchAccount(await graphicalSessionId(), process.env.XDG_SEAT_PATH, {
        run: ({ file, args }) => new Promise<string>((resolve, reject) => {
          execFile(file, args, { timeout: 10_000, encoding: 'utf8' }, (err, stdout) => err ? reject(err) : resolve(stdout));
        }),
      });
    } catch {
      graphicalSession.forget();
      toast('Couldn’t show the login screen');
      throw new Error('Switch account failed');
    } finally { leavingSession = false; } // from here the session itself reports that it is locked
  });
  handle('launcher:quit', () => {
    quitting = true;
    app.quit();
  });
  // Delay so the OK key-up (and any repeat) doesn't immediately wake the screen via DPMS.
  handle('launcher:screenOff', () => new Promise<void>((r) => setTimeout(() => void wm.screenOff().finally(r), 700)));
  handle('launcher:lastApp', async () => {
    if (!apps.lastAppId || !(await apps.isRunning(apps.lastAppId))) {
      toast('Nothing to go back to');
      return false;
    }
    if (pip.state.active) { await focusPip('base'); return true; }
    return (await openApp(apps.lastAppId, {}, 'last app')).ok;
  });
  handle('launcher:buttons', () => config.buttons);
  // The About screen's link. The address is fixed here: the page cannot choose what opens.
  handle('launcher:openProject', async () => {
    if (DEMO) return;
    try {
      await shell.openExternal(PROJECT_URL);
      // The browser opens behind full-screen Home: step aside, as for an app (Home brings Sofa back).
      hideLauncher();
    } catch { toast('Couldn’t open the browser'); }
  });
  handle('launcher:about', (e): AboutInfo => {
    let sandboxed = false;
    try {
      sandboxed = sandboxReport(e.sender.getOSProcessId()).osSandboxed;
    } catch {
      /* /proc unreadable */
    }
    return { version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome,
      // Screenshots must not show whoever took them: demo mode names the usual place.
      configPath: DEMO ? '~/.config/sofa-launcher/config.toml' : configPath, sandboxed,
      noSandboxSwitch: app.commandLine.hasSwitch('no-sandbox') };
  });
  handle('launcher:buttonTest', (_e, active) => setButtonTest(active === true));
  handle('launcher:guideClosed', () => {
    const back = guideReturnTo;
    guideReturnTo = null;
    if (back) {
      return windowHandoff.run(() => wm.activate(back), hideLauncher).catch(() => goHome('return to the app failed'));
    }
  });
  handle('panel:talk', () => onAction('nodieTalk'));
  handle('panel:runningApps', (e) => {
    if (!fromPanel(e)) throw new Error('Close apps: wrong window');
    return runningApps();
  });
  handle('panel:closeRunning', (e, appId, token) => {
    if (!fromPanel(e)) throw new Error('Close apps: wrong window');
    return closeRunningApp(appId, token);
  });
  handle('panel:keepPlaying', (e, appId, on) => {
    if (!fromPanel(e)) throw new Error('Keep playing: wrong window');
    return setKeepPlaying(appId, on);
  });
  handle('panel:pointer', async () => {
    if (DEMO) return toast('Pointer controls are disabled in demo mode');
    const target = panelReturnTo;
    if (!target || !panelOpen()) return;
    try {
      await windowHandoff.run(() => wm.activate(target), () => hidePanel(false));
      if (await wm.activeWindow() !== target) throw new Error('App lost focus');
      if (!pointer.start(target)) throw new Error('Keys unavailable');
      toast('Pointer: arrows move · OK clicks · CH +/− scroll · Back exits');
    } catch {
      pointer.stop();
      toast('Couldn’t enable pointer controls');
    }
  });
  handle('panel:guide', () => onAction('info'));
  handle('keyboard:open', () => openKeyboard());
  handle('launcher:action', (_event, action) => {
    if (typeof action !== 'string' || !['cameraToggle', 'nodieTalk', 'menu', 'info', 'power'].includes(action)) throw new Error('Unknown action');
    return onAction(action as GlobalAction);
  });
  handle('keyboard:type', async (event, text, submit) => {
    if (!fromPanel(event) || !keyboardTarget || !panelOpen() || DEMO) throw new Error('Keyboard is not active');
    const target = keyboardTarget;
    if (typeof text !== 'string' || text.length > 2000 || /[\x00-\x08\x0b-\x1f\x7f]/.test(text)) throw new Error('Invalid text');
    await windowHandoff.run(() => wm.activate(target), () => hidePanel(false));
    if (await wm.activeWindow() !== target) throw new Error('App lost focus');
    await typeText(text);
    if (submit !== true) return;
    // Search: Enter follows the text. The OK press that chose Search may still be held, and
    // a key synthesised while the same key is down never reaches the app.
    await waitForKeysReleased();
    if (await wm.activeWindow() !== target) throw new Error('App lost focus');
    await pressEnter();
  });
  handle('keyboard:mic', (event, active) => {
    keyboardMicAllowed = fromPanel(event) && !!keyboardTarget && panelOpen() && active === true && !DEMO;
  });
  handle('keyboard:transcribe', (event, audio) => {
    if (!fromPanel(event) || !keyboardTarget || !panelOpen() || DEMO) throw new Error('Keyboard is not active');
    return transcribe(audio, { serviceUid: config.dictationServiceUid, log: (line) => console.log(line), toast });
  });
  handle('panel:dismiss', (e, showing) => dismissPanelFrom(e, showing));
  handle('launcher:camera-thumbnail', async (_event, appId) => {
    if (typeof appId !== 'string' || apps.get(appId)?.type !== 'camera') return null;
    if (DEMO) return demoCameraStill(appId);
    return cameraStills.get(appId) ?? (await cameraInputs?.thumbnail(appId)) ?? null;
  });
  handle('launcher:camera-stills', () => cameraStills.stills);
  // Read-only: the view re-reads at most every 5 s (on open, `fresh` reads now).
  handle('containers:snapshot', async (_event, fresh) => {
    if (!containerSource) return NOT_CONFIGURED;
    const [snap, canRestart, canUpdate] = await Promise.all([containerSource.refresh(fresh === true ? 0 : 5000), containerRestarter?.available() ?? false, containerUpdater?.available() ?? false]);
    return { ...snap, canRestart, canUpdate };
  });
  // The one thing the view can change. Only a container the status file lists, and has not
  // marked as protected; the restart service makes its own checks and has the last word.
  handle('containers:restart', async (_event, name) => {
    const target = typeof name === 'string' ? containerSource?.snapshot().containers.find((c) => c.name === name) : undefined;
    if (!containerRestarter || !target) return { ok: false, message: 'Restarting isn’t set up for this container' };
    if (!target.restartable) return { ok: false, message: `${target.name} is protected from restarts` };
    if (target.state !== 'running') return { ok: false, message: `${target.name} is not running` };
    const result = await containerRestarter.restart(target.name);
    void containerSource?.refresh(0).then(() => pushApps()).catch(() => undefined);
    return result;
  });
  // Updating: only a running container the status file lists as opted in (sofa.update) with a
  // newer image; the update service checks the label itself and has the last word.
  handle('containers:update', async (_event, name) => {
    const target = typeof name === 'string' ? containerSource?.snapshot().containers.find((c) => c.name === name) : undefined;
    if (!containerUpdater || !target) return { ok: false, message: 'Updating isn’t set up for this container' };
    if (!target.updatable) return { ok: false, message: `${target.name} is not set up for updates (sofa.update)` };
    if (target.state !== 'running') return { ok: false, message: `${target.name} is not running` };
    const result = await containerUpdater.restart(target.name);
    void containerSource?.refresh(0).then(() => pushApps()).catch(() => undefined);
    return result;
  });
  handle('containers:history', (_event, name) => (containerSource && typeof name === 'string' && name.length <= 128
    ? containerHistory.series(name, Date.now()) : null));
  handle('launcher:game-art', (_event, appId) => (typeof appId === 'string' ? gameArt(appId) : null));
  handle('home:items', () => homeItems());
  handle('home:set', (_event, id, shown) => setHomeItem(id, shown));
  handle('pip:show', () => showPipMenu());
  handle('pip:state', () => pipForPanel());
  handle('pip:audio', (_event, which, action) => {
    if (!['base', 'inset'].includes(which as string) || !['get', 'up', 'down', 'mute'].includes(action as string)) throw new Error('Invalid audio control');
    return controlPipAudio(which as 'base' | 'inset', action as AudioAction);
  });
  handle('pip:nodie', async (_event, action) => {
    if (!['camera', 'mic', 'speaker'].includes(action as string) || !pip.state.active) throw new Error('Invalid Nodie control');
    const state = pip.state;
    const target = [state.baseId, state.insetId].map(id => apps.get(id!)).find(a => a?.hotkeys.camera && a.hotkeys.mic);
    if (!target) throw new Error('Nodie is not in the selected pair');
    await focusPip(target.id === state.baseId ? 'base' : 'inset');
    await sendKeysToApp(target.hotkeys[action as string]!);
  });
  handle('pip:start', (_event, baseId, insetId) => {
    if (typeof baseId !== 'string' || typeof insetId !== 'string') throw new Error('Invalid app selection');
    return startPip(baseId, insetId);
  });
  handle('pip:control', async (_event, action) => {
    if (!['base', 'inset', 'browse', 'shrink', 'close-inset', 'corner', 'size', 'stop'].includes(action as string)) throw new Error('Unknown screen-in-screen control');
    if (action === 'close-inset') return closePipKeeping('base');
    if (action === 'stop') return stopPipFromControl();
    if (action === 'corner') return pip.move();
    if (action === 'size') return pip.resize();
    return focusPip(action as 'base' | 'inset' | 'browse' | 'shrink');
  });
}

// ---- modes -----------------------------------------------------------------
async function runSelfCheck(): Promise<void> {
  const w = createWindow({ show: false });
  await new Promise<void>((r) => w.webContents.once('did-finish-load', () => r()));
  const report = sandboxReport(w.webContents.getOSProcessId());
  const ok = report.osSandboxed && !app.commandLine.hasSwitch('no-sandbox');
  console.log(JSON.stringify({ ok, electron: process.versions.electron, ...report }, null, 2));
  app.exit(ok ? 0 : 1);
}

async function runScreenshot(path: string): Promise<void> {
  const w = win!;
  await new Promise<void>((r) => w.webContents.once('did-finish-load', () => r()));
  const demoAction = flagValue('demo-action') as GlobalAction | 'switchAccount' | undefined;
  if (demoAction === 'info') setTimeout(() => sendAction({ action: 'info', context: 'app', appName: 'Netflix' }), 400);
  else if (demoAction) setTimeout(() => sendAction({ action: demoAction, context: 'home' }), 400);
  await new Promise((r) => setTimeout(r, 1200));
  if (flag('demo-confirm-logout')) {
    await w.webContents.executeJavaScript(`
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    `);
    await new Promise((r) => setTimeout(r, 150));
    const cancelFocused = await w.webContents.executeJavaScript(`document.querySelector('.opt.f')?.textContent.trim() === 'Cancel'`);
    if (!cancelFocused) throw new Error('Logout confirmation must focus Cancel');
  }
  const renderedTheme = await w.webContents.executeJavaScript('document.documentElement.dataset.theme');
  if (renderedTheme !== config.ui.theme) throw new Error('Renderer must apply the configured theme');
  if (!DEMO_SCREEN) {
    const renderedBackground = await w.webContents.executeJavaScript('document.documentElement.dataset.background');
    if (renderedBackground !== config.ui.background) throw new Error('Home must apply the configured background');
  }
  if (!DEMO_SCREEN?.startsWith('panel')) {
    const version = await w.webContents.executeJavaScript("document.querySelector('.version')?.textContent");
    if (version !== `v${app.getVersion()}`) throw new Error('Home must display the app version');
  }
  if (DEMO_SCREEN === 'panel-pip') {
    if (!await w.webContents.executeJavaScript("!!document.querySelector('.panel:not(.screen-selecting)') && !!Array.from(document.querySelectorAll('.actions button')).find(b => b.textContent.includes('Close second screen'))")) throw new Error('Menu must initially expose the bottom panel and inset close action');
    for (const [key, expected] of [
      ['ArrowUp', '.main-screen.selected'], ['ArrowRight', '.inset-screen.selected'],
      ['ArrowDown', '.panel:not(.screen-selecting)'], ['ArrowUp', '.inset-screen.selected'],
      ['ArrowLeft', '.main-screen.selected'], ['ArrowRight', '.inset-screen.selected'],
    ]) {
      await w.webContents.executeJavaScript(`window.dispatchEvent(new KeyboardEvent('keydown', {key: '${key}', cancelable:true}));`);
      await new Promise(r => setTimeout(r, 50));
      if (!await w.webContents.executeJavaScript(`!!document.querySelector('${expected}')`)) throw new Error('Directional screen selection failed: ' + key);
    }
    console.log('Directional inset selection and panel return verified');
  }
  const renderedAppNames = () => w.webContents.executeJavaScript("[...document.querySelectorAll('.app-row > .app-slot .label .name')].map(node => node.textContent)") as Promise<string[]>;
  if (DEMO_SCREEN === 'camera-home') {
    const press = async (key: string) => {
      await w.webContents.executeJavaScript(`window.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},cancelable:true}));`);
      await new Promise(r => setTimeout(r, 30));
    };
    const focused = (row: string, text: string) => w.webContents.executeJavaScript(`!!document.querySelector('.${row} .focused')?.textContent.includes(${JSON.stringify(text)})`);
    const games = flag('demo-games');
    await press('ArrowDown');
    if (games) {
      if (!await focused('game-row', 'Roblox')) throw new Error('Down must reach the games, configured games first');
      await press('ArrowDown');
    }
    if (!await focused('camera-row', 'All cameras')) throw new Error('Down must reach the camera inputs');
    for (let i=0;i<9;i++) await press('ArrowRight');
    if (!await w.webContents.executeJavaScript("document.querySelector('.camera-row').scrollLeft > 0")) throw new Error('Camera inputs must scroll with remote focus');
    await press('ArrowDown');
    if (!await w.webContents.executeJavaScript("document.querySelector('.footer-button.focused')?.textContent.includes('Power')")) throw new Error('Down from cameras must reach Power');
    await press('ArrowUp'); await press('ArrowUp');
    if (games) {
      if (!await focused('game-row', 'Roblox')) throw new Error('Up must restore the previous game');
      for (let i = 0; i < 7; i++) await press('ArrowRight');
      if (!await focused('game-row', 'Paper Planets')) throw new Error('Right must reach the last game');
      if (!await w.webContents.executeJavaScript("document.querySelector('.game-row').scrollLeft > 0")) throw new Error('Games must scroll with remote focus');
      await press('ArrowUp');
    }
    if (!await focused('app-row', 'Jellyfin')) throw new Error('Up must restore the previous app');
    const photoIndex = (await renderedAppNames()).indexOf('Nodie');
    if (photoIndex < 0) throw new Error('The demo needs a photo tile');
    for (let i = 0; i < photoIndex; i++) await press('ArrowRight');
    if (!await focused('app-row', 'Nodie')) throw new Error('Photo tile focus must be visible');
    await press('ArrowDown');
    await press('ArrowUp');
    if (!await focused('app-row', 'Nodie')) throw new Error('Returning to Apps must restore photo tile focus');
    if (await w.webContents.executeJavaScript("document.documentElement.scrollHeight > innerHeight || document.querySelector('main').scrollHeight > document.querySelector('main').clientHeight")) throw new Error('Home must fit without vertical scrolling');
    console.log(`Apps, ${games ? 'games, ' : ''}cameras, horizontal scrolling, footer navigation and photo tile focus verified`);
  }
  if (!DEMO_SCREEN && flag('demo-games') && !flagValue('demo-keys')) {
    const screenshotAppNames = await renderedAppNames();

    // Games, no cameras: the Apps grid wraps above the Games row; every direction and the footer must work.
    const press = async (key: string) => {
      await w.webContents.executeJavaScript(`window.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},cancelable:true}));`);
      await new Promise(r => setTimeout(r, 30));
    };
    const js = (code: string) => w.webContents.executeJavaScript(code) as Promise<unknown>;
    const focused = (row: string, text: string) => js(`!!document.querySelector('.${row} .focused')?.textContent.includes(${JSON.stringify(text)})`);
    if (!await js("!!document.querySelector('main.wrapped')")) throw new Error('Games without cameras must wrap the apps');
    if (!await js("(() => { const s = [...document.querySelectorAll('.app-row > .app-slot')]; return s.length > 6 && s[6].getBoundingClientRect().top > s[0].getBoundingClientRect().bottom; })()")) throw new Error('Apps must wrap onto a second row');
    await press('ArrowDown');
    if (!await focused('app-row', screenshotAppNames[6]!)) throw new Error('Down must move within the Apps grid');
    await press('ArrowDown');
    if (!await focused('game-row', 'Roblox')) throw new Error('Down from the last Apps row must reach the Games row');
    for (let i = 0; i < 7; i++) await press('ArrowRight');
    if (!await focused('game-row', 'Paper Planets')) throw new Error('Right must reach the last game');
    if (!await js("document.querySelector('.game-row').scrollLeft > 0")) throw new Error('Games must scroll with remote focus');
    await press('ArrowDown');
    if (!await js("!!document.querySelector('.footer-button.focused')?.textContent.includes('Power')")) throw new Error('Down from the Games row must reach the footer');
    await press('ArrowUp');
    if (!await focused('game-row', 'Paper Planets')) throw new Error('Up from the footer must return to the game');
    await press('ArrowUp');
    if (!await focused('app-row', screenshotAppNames.at(-1)!)) throw new Error('Up from a game must reach the last Apps row');
    await press('ArrowUp');
    if (!await focused('app-row', screenshotAppNames[screenshotAppNames.length - 7]!)) throw new Error('Up must move within the Apps grid');
    for (let i = 0; i < 6; i++) await press('ArrowLeft');
    if (!await focused('app-row', 'Jellyfin')) throw new Error('Left must reach the first app');
    // Leave the screen as it started for the picture: the walk above scrolled the Games row to its end.
    await js("document.querySelectorAll('.row').forEach((row) => { row.scrollLeft = 0; })");
    await new Promise(r => setTimeout(r, 150));
    for (const [selector, what] of [['.app-row', 'Apps'], ['.game-row', 'Games']]) {
      if (!await js(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); const f = document.querySelector('footer').getBoundingClientRect(); return r.top >= 0 && r.bottom <= f.top + 1; })()`)) throw new Error(`${what} must sit above the footer, unclipped`);
    }
    if (await js("document.documentElement.scrollHeight > innerHeight || document.querySelector('main').scrollHeight > document.querySelector('main').clientHeight")) throw new Error('Home must fit without vertical scrolling');
    await js("document.querySelector('.game-row').scrollLeft = 0"); // picture the row from its start
    console.log('Wrapped apps, games row, sideways scrolling and footer navigation verified');
  }
  if (DEMO_SCREEN === 'edit-home') {
    // Edit home screen: OK hides the focused tile and the home screen behind updates at once.
    const js = (code: string) => w.webContents.executeJavaScript(code) as Promise<unknown>;
    await new Promise(r => setTimeout(r, 300));
    if (!await js("document.querySelectorAll('.choice').length > 0 && !!document.querySelector('.choice.f')")) throw new Error('Edit home screen must list items with one focused');
    if (!await js("[...document.querySelectorAll('.choice')].some(c => c.textContent.includes('Not installed'))")) throw new Error('A missing program must be marked not installed');
  }
  // --demo-keys=ArrowRight,ArrowRight,Enter presses keys before the capture, to picture a state.
  for (const key of (flagValue('demo-keys') ?? '').split(',').filter((k) => /^[A-Za-z0-9]+$/.test(k))) {
    await w.webContents.executeJavaScript(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, cancelable: true }))`);
    await new Promise((r) => setTimeout(r, 80));
  }
  if (flagValue('demo-keys')) await new Promise((r) => setTimeout(r, 400)); // let smooth scrolling settle
  // Only the Settings menu itself (optionally with the Browser list open); other --demo-keys
  // paths open different pickers.
  if (DEMO_SCREEN === 'menu' && [undefined, '', 'ArrowDown,ArrowRight,Enter'].includes(flagValue('demo-keys'))) {
    const fits = await w.webContents.executeJavaScript(`(() => {
      const menu = document.querySelector('.menu');
      const rect = menu?.getBoundingClientRect();
      return !!rect && rect.top >= 0 && rect.bottom <= innerHeight && menu.scrollHeight <= menu.clientHeight && menu.scrollWidth <= menu.clientWidth;
    })()`);
    if (!fits) throw new Error('Settings and browser choices must fit without scrolling or clipping');
    console.log('Settings layout fits without scrolling or clipping');
  }
  // The microphone dot is small: its corner of Home only.
  const image = await w.webContents.capturePage(DEMO_SCREEN?.startsWith('mic-dot') ? { x: 0, y: 0, width: 240, height: 135 } : undefined);
  const out = resolve(path);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, image.toPNG());
  console.log(`screenshot written: ${out}`);
  if (DEMO_SCREEN === 'menu' && flagValue('demo-keys') === 'ArrowDown,ArrowRight,Enter') {
    if (!await w.webContents.executeJavaScript(`document.querySelector('[aria-label="Browser"]')?.textContent.includes('System default (Microsoft Edge)') && [...document.querySelectorAll('.opt')].map(b => b.textContent.trim()).join('|') === 'System default (Microsoft Edge)|Microsoft Edge|Google Chrome'`)) throw new Error('Demo browser choices must list only the default, Edge and Chrome');
    await w.webContents.executeJavaScript(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));`);
    await new Promise((r) => setTimeout(r, 80));
    if (!await w.webContents.executeJavaScript(`!!document.querySelector('[aria-label="Couldn’t save browser. Try again?"]')`)) throw new Error('Demo browser changes must refuse persistence');
    await w.webContents.executeJavaScript(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));`);
    await new Promise((r) => setTimeout(r, 80));
    if (!await w.webContents.executeJavaScript(`document.querySelector('[aria-label="Settings"] .opt.f')?.textContent.includes('Browser')`)) throw new Error('Browser Back must restore Settings focus');
    console.log('Browser arrows, OK, demo persistence refusal and Back verified');
  }
  if (DEMO_SCREEN === 'pip') {
    await w.webContents.executeJavaScript(`
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    `);
    await new Promise((r) => setTimeout(r, 100));
    const chooserValid = await w.webContents.executeJavaScript(`
      document.querySelector('.pip-chooser p')?.textContent.includes('2 ·') &&
      document.querySelector('.pip-chooser p')?.textContent.includes('Jellyseerr') &&
      !Array.from(document.querySelectorAll('.pip-chooser button')).some((b) => b.textContent.includes('Jellyseerr'))
    `);
    if (!chooserValid) throw new Error('Screen-in-screen must choose a main app and exclude it from the inset choices');
    await w.webContents.executeJavaScript(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));`);
    await new Promise((r) => setTimeout(r, 100));
    const backValid = await w.webContents.executeJavaScript(`document.querySelector('.pip-chooser p')?.textContent.includes('1 ·')`);
    if (!backValid) throw new Error('Back must return to main-app selection');
    sendAction({ action: 'home', context: 'home' });
    await new Promise(r => setTimeout(r, 50));
    sendAction({ action: 'cameraToggle', context: 'app', appId: 'youtube' });
    await new Promise(r => setTimeout(r, 100));
    const inferred = await w.webContents.executeJavaScript(`!document.querySelector('.pip-chooser p')?.textContent.includes('2 ·') && document.querySelector('.pip-chooser p')?.textContent.includes('Choose what to show over YouTube') && !Array.from(document.querySelectorAll('.pip-chooser button')).some(b => b.textContent.includes('YouTube'))`);
    if (!inferred) throw new Error('Screen-in-screen must infer the current app and only ask for the second');
    await w.webContents.executeJavaScript(`window.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',cancelable:true}));`);
    if (await w.webContents.executeJavaScript("!!document.querySelector('.pip-chooser')")) throw new Error('Back must cancel a one-step inset chooser');
    console.log('Screen-in-screen remote chooser verified');
  }
  if (DEMO_SCREEN === 'containers' && !flagValue('demo-keys')) await verifyContainersView(w.webContents);
  if (DEMO_SCREEN === 'piggy' && !flagValue('demo-keys')) await verifyPiggyView(w.webContents);
  if (DEMO_SCREEN === 'piggy-add' && !flagValue('demo-keys')) await verifyPiggyAdd(w.webContents);
  // Exercise the real renderer after each capture: Home must dismiss every overlay,
  // including the Power menu's nested logout confirmation, without returning to an app.
  if (!DEMO_SCREEN?.startsWith('panel')) {
    sendAction({ action: 'home', context: 'home' });
    await new Promise((r) => setTimeout(r, 150));
    const homeVisible = await w.webContents.executeJavaScript(`
      !document.querySelector('[role="dialog"]') && !!document.querySelector('section[aria-label="Apps"]')
    `);
    if (!homeVisible) throw new Error('Home must dismiss overlays and show the app grid');
    console.log('Home overlay dismissal verified');
  }
  app.quit();
}

/** Hash route for the main window in screenshot mode (the renderer seeds demo data). */
function demoHash(): string {
  if (DEMO_SCREEN === 'panel-pip') return 'panel?demo=pip';
  if (DEMO_SCREEN === 'panel') return 'panel?demo=1';
  if (DEMO_SCREEN === 'panel-keyboard') return 'panel?demo=keyboard';
  if (DEMO_SCREEN) return `home?demo=${encodeURIComponent(DEMO_SCREEN)}`;
  return 'home';
}

// ---- lifecycle -------------------------------------------------------------
let lastCleanupDone = false;
/**
 * What must happen however the launcher ends (an ordinary quit, the quit deadline, a recovery
 * exit): remove the files others read as "Sofa is running" and save what is only in memory.
 * Quick and synchronous; one step failing does not stop the next.
 */
function lastCleanup(): void {
  if (lastCleanupDone) return;
  lastCleanupDone = true;
  const steps: Array<() => void> = [
    () => kinectExposure.restore(),
    // A recorder must not outlive us holding the microphone: app.exit leaves no time for SIGTERM.
    () => killMicsNow(),
    () => removeRunningFile(),
    () => nowPlaying.dispose(),
    () => watchHistory.dispose(),
    () => voiceTranscripts.dispose(),
    () => control.dispose(),
    () => piggyPairing.close('quit'),
    () => { if (!DEMO) containerHistory.saveSync(containerHistoryFile); }, // demo history is made up: never keep it
  ];
  for (const step of steps) {
    try { step(); } catch (error) { console.error('Quit: a cleanup step failed:', error); }
  }
}
/**
 * Before a recovery exit. The apps stay open, so screen-in-screen has to be undone here: what
 * the inset and main windows looked like before is only in this process's memory, and the next
 * launcher could not put them back.
 */
async function recoveryCleanup(): Promise<void> {
  quitting = true;
  wake.dispose();
  // The launcher's own helper processes: with KillMode=process nobody else ends them.
  const helpers: Array<() => void> = [
    () => lockWatch.stop(), // gdbus monitors
    () => systemMute.dispose(), // pactl subscribe
    () => idlePointer.stop(), // python3 pointer helper
    () => edgeReveal.stop(),
    () => killMicsNow(), // pw-record (Hey Nodie, an ask)
  ];
  for (const stop of helpers) {
    try { stop(); } catch (error) { console.error('Recovery: stopping a helper failed:', error); }
  }
  pipStartGeneration++;
  // The apps stay open: what a dictation had paused plays again.
  dictation.cancel('restarting');
  const played = dictation.settled();
  try { await pip.stop(); }
  finally { lastCleanup(); await played; }
}
// The command parsed from our own argv travels to the running instance as additionalData,
// so Chromium's argv rewriting never gets a look-in. The receiver re-validates it.
// --restart sends its request itself, only to a launcher new enough to understand it (restart-cli.ts).
const quitAndRestart = flag('quit') && flag('restart');
const lockData = quitAndRestart ? undefined : lockRequestData({ quit: flag('quit'), restart: false, open: OWN_COMMAND });
/** running.json: this launcher's version and process, for `sofa-launcher --restart` to read. */
const runningFile = (() => { const dir = runtimeDir(); return dir ? join(dir, RUNNING_FILE) : null; })();
function writeRunningFile(): void {
  if (!runningFile) return;
  try { writeReportFile(runningFile, formatRunning(app.getVersion(), process.pid)); }
  catch (error) { console.error(`Could not write ${runningFile}:`, error); }
}
function removeRunningFile(): void {
  if (!runningFile || DEMO || SELF_CHECK) return;
  try { if (runningVersion({ running: readFileSync(runningFile, 'utf8') }, process.pid)) rmSync(runningFile, { force: true }); }
  catch { /* not there */ }
}
/**
 * `sofa-launcher --restart` (deploying a release): like a crash recovery exit, not like Quit.
 * Screen-in-screen is undone and state saved, the apps (a film, Nod.ie) stay open, and the new
 * launcher adopts them. The desktop's media shortcuts stay handed over: the journal outlives
 * this process and the next launcher takes them again. Not counted as a crash.
 */
function restartKeepingApps(): void {
  if (quitting) return;
  if (!crashRecovery.restartForUpdate()) return;
  voice.cancel('quitting', { resume: false });
  coverLaunch.cancel();
  pointer.stop();
}
if (quitAndRestart) {
  console.error('Choose either --quit or --restart');
  app.exit(1);
} else if (flag('setup-user') || flag('undo-user-setup')) {
  try {
    if (flag('setup-user') && flag('undo-user-setup')) throw new Error('Choose either --setup-user or --undo-user-setup');
    console.log(setupUser(homedir(), flag('undo-user-setup')));
    if (flag('undo-user-setup')) void mediaKeys.restore().then(() => app.exit(0), () => app.exit(1));
    else app.exit(0);
  } catch (error) {
    console.error(`User setup failed: ${(error as Error).message}`);
    app.exit(1);
  }
} else if (flag('restart')) {
  // Before any lock: a launcher too old for the request is quit and started instead.
  void runRestart(restartDeps()).then((code) => app.exit(code), (error) => {
    console.error('Restart failed:', error);
    app.exit(1);
  });
} else if (!SELF_CHECK && !DEMO && !app.requestSingleInstanceLock(lockData)) {
  app.quit();
} else if (flag('quit')) {
  app.exit(0);
} else {
  app.on('second-instance', (_e, _argv, _cwd, data) => {
    const request = parseLockRequest(data);
    if (request.kind === 'quit') return app.quit();
    if (request.kind === 'restart') return restartKeepingApps();
    if (quitting) return;
    void handleCommand(validateOpenCommand(request.open));
  });
  app.whenReady().then(async () => {
    if (app.isPackaged && app.commandLine.hasSwitch('no-sandbox')) {
      console.error('Refusing to run the packaged launcher with --no-sandbox.');
      return app.exit(1);
    }
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
      const audioOnly = 'mediaTypes' in details && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio';
      // Lightning Piggy's QR scan: a camera, no microphone, for the home window, only while its scan screen is open.
      const videoOnly = 'mediaTypes' in details && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'video';
      if (permission === 'media' && videoOnly && piggyScanning && !DEMO && wc === win?.webContents) return callback(true);
      callback(permission === 'media' && audioOnly && keyboardMicAllowed && !!keyboardTarget && panelOpen() && wc === panelWin?.webContents);
    });
    if (SELF_CHECK) return runSelfCheck();
    await loadConfig();
    if (!DEMO) await mediaKeys.prepare();
    registerIpc();
    // Open straight on the chosen screen: created elsewhere and moved, Home would flash on the
    // primary screen first. placeHome below still corrects anything the window manager changes.
    const startOn = DEMO ? undefined : pickDisplay(config.ui.screen, await namedDisplays(), screen.getPrimaryDisplay()).workArea;
    win = createWindow({ show: true, hash: demoHash(), on: startOn });
    win.on('show', syncCameraOverlays);
    win.on('hide', syncCameraOverlays);
    win.on('show', syncCameraStills);
    win.on('hide', syncCameraStills);
    win.on('show', syncPiggy);
    win.on('hide', syncPiggy);
    // The add screen's process gone (or reloading): its pairing page goes with it.
    win.webContents.on('render-process-gone', () => piggyPairing.close('screen crashed'));
    win.webContents.on('did-start-loading', () => piggyPairing.close('left'));
    if (!SCREENSHOT) {
      toastWin = createOverlay('toast');
      barWindow.watch(toastWin);
      win?.on('move', placeToasts);
      win?.on('show', placeToasts);
      // A screen plugged in, unplugged or resized can move Home without the window itself moving.
      screen.on('display-added', placeToasts);
      screen.on('display-removed', placeToasts);
      screen.on('display-metrics-changed', placeToasts);
      // The chosen screen plugged in (Home goes there) or unplugged (Home goes to the primary one).
      // xrandr can learn a new screen's name a moment after Electron sees it: look again shortly.
      screen.on('display-added', () => { void placeHome(); setTimeout(() => void placeHome(), 1500); });
      screen.on('display-removed', () => void placeHome());
      toastWin.on('show', syncCameraOverlays);
      toastWin.on('hide', syncCameraOverlays);
      badgeWin = createOverlay('badge');
      micWin = createOverlay('mic');
      // Home coming to the front or leaving it, and the panel opening or closing, decide the badge.
      win?.on('focus', syncMuteBadge);
      win?.on('blur', syncMuteBadge);
      win?.on('show', syncMuteBadge);
      win?.on('hide', syncMuteBadge);
      panelWin = createOverlay('panel');
      panelWin.on('focus', () => panelKeys.stop());
      panelWin.on('hide', () => panelKeys.stop());
      panelWin.on('show', () => dictation.recheck());
      panelWin.on('show', syncMuteBadge);
      panelWin.on('hide', syncMuteBadge);
      // The same four, and the panel, decide whether Nod.ie is on screen.
      win?.on('focus', nodieScreenChanged);
      win?.on('blur', nodieScreenChanged);
      win?.on('show', nodieScreenChanged);
      win?.on('hide', nodieScreenChanged);
      panelWin.on('show', nodieScreenChanged);
      panelWin.on('hide', nodieScreenChanged);
      panelWin.on('show', syncCameraOverlays);
      panelWin.on('hide', syncCameraOverlays);
      panelWin.on('hide', () => {
        if (win && !win.isDestroyed() && !win.isVisible()) void pushApps();
      });
      panelWin.on('blur', panelBlurred);
    }
    void placeHome();
    win.webContents.once('did-finish-load', () => {
      syncCameraStills();
      if (configError) toast(configError);
      registerButtons();
    });
    // Home and its listeners exist before this optional X11 enhancement is prepared.
    if (!DEMO) launchCoverWin = await prepareLaunchCover(wm, lockDown);
    if (SCREENSHOT) return runScreenshot(SCREENSHOT);
    if (!DEMO) writeRunningFile();
    if (OWN_COMMAND) setTimeout(() => void handleCommand(OWN_COMMAND), 500);
    if (!DEMO) try {
      let homeTimer: NodeJS.Timeout | undefined;
      watch(configDir, (_ev, file) => {
        if (file === HOME_FILE) {
          // Our own saves land here too: re-read quietly.
          clearTimeout(homeTimer);
          homeTimer = setTimeout(() => { homeChoices = readHomeVisibility(homePath); applyHome(); void pushApps(); }, 300);
          return;
        }
        if (file !== 'config.toml') return;
        // Editors save atomically (several events, sometimes a half-written file): settle first.
        clearTimeout(reloadTimer);
        reloadTimer = setTimeout(async () => {
          await loadConfig();
          wakeScreenChanged(); // `wake_word` or `voice_bar` may have changed
          voiceTranscripts.apply(); // `voice_transcripts` may have changed
          registerButtons();
          void pushApps();
          void placeHome();
          toast(configError ?? 'Settings reloaded');
        }, 300);
      });
    } catch {
      /* config dir may not be watchable; reload on restart instead */
    }
    /** Steps of the 3 s timer that threw at their last run: each is logged once, and again when it works. */
    const failing = new Set<string>();
    /** One look of the 3 s timer: a step that throws is logged and never stops the ones after it (the wake word's lock and screen checks). */
    const look = (name: string, step: () => void) => {
      try {
        step();
        if (failing.delete(name)) console.log(`Timer: ${name} works again`);
      } catch (error) {
        if (!failing.has(name)) console.log(`Timer: ${name} failed (${error instanceof Error ? error.name : 'error'})`);
        failing.add(name);
      }
    };
    setInterval(() => {
      // Only while the launcher is in front: no xdotool churn during video.
      look('apps', () => { if (launcherInFront()) void pushApps(); });
      look('camera stills', syncCameraStills);
      look('mute badge', syncMuteBadge);
      look('pip', () => { void pip.check(); });
      look('presence', nodiePresenceTick);
      look('banners', dropBannersIfLocked);
      look('voice', dropVoiceIfLocked);
      look('dictation', dropDictationIfLocked);
      look('wake', wakeTick);
      // A desktop app knocked out of full screen by something Sofa didn't do (e.g. launched again).
      look('full screen', () => {
        if (!DEMO && !launcherInFront() && !panelOpen() && apps.foreground && !fullscreenHolds.has(apps.foreground)) {
          void guardForeground(apps.get(apps.foreground), wm, () => pip.state, (line) => console.log(line));
        }
      });
    }, 3000);
    if (!DEMO) watchdog.start();
    nowPlaying.start();
    voiceTranscripts.start(); // prune (or delete when off) now, then hourly
    void control.start();
    systemMute.start();
    if (!DEMO) void startContainerHistory();
    // Not in dev: a pointer that vanishes is unwelcome on a desk.
    if (!DEMO && !DEV) idlePointer.start();
    if (!DEMO) edgeReveal.start();
  });
  let cleanupFinished = false;
  let cleanupStarted = false;
  app.on('before-quit', (event) => {
    quitting = true;
    piggyPairing.close('quit');
    wake.dispose(); // the microphone closes first
    voice.cancel('quitting', { resume: false });
    dictation.cancel('quitting', { media: { resume: false, resumeBehind: false } });
    coverLaunch.cancel();
    pointer.stop();
    if (cleanupFinished || DEMO || SELF_CHECK) return;
    event.preventDefault();
    if (!cleanupStarted) {
      // Only one cleanup pass, even if Quit is pressed repeatedly.
      cleanupStarted = true;
      // Cleanup waits on other programs (the inset, the apps being closed, the desktop's
      // shortcut service). One that never answers must not keep a half-closed launcher around.
      setTimeout(() => {
        console.error(`Quit: cleanup did not finish in ${QUIT_DEADLINE_MS / 1000} s; exiting without the rest of it`);
        lastCleanup(); // app.exit skips will-quit
        app.exit(0);
      }, QUIT_DEADLINE_MS);
      pipStartGeneration++;
      void releasePiggyCamera().then(() => pip.stop()).then(() => apps.closeSession()).finally(async () => {
        await mediaKeys.restore().catch(() => console.error('Could not restore desktop media shortcuts; use --undo-user-setup to retry'));
        cleanupFinished = true;
        app.quit();
      });
    }
  });
  app.on('will-quit', () => {
    lastCleanup();
    wake.dispose();
    lockWatch.stop();
    voice.cancel('quitting', { resume: false });
    dictation.cancel('quitting', { media: { resume: false, resumeBehind: false } });
    banners.cancel();
    systemMute.dispose();
    idlePointer.stop();
    edgeReveal.stop();
    if (historyTimer) clearInterval(historyTimer);
    cameraTiles.dispose();
    cameraInputs?.dispose();
    watchdog.stop();
    globalShortcut.unregisterAll();
  });
  app.on('window-all-closed', () => {
    // Normal Close only hides our windows, so this is an actual teardown (for
    // example Electron handling SIGTERM). Do not retain a windowless lock owner.
    if (!quitting) app.quit();
  });
}
