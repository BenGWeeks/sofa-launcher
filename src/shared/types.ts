/** Data shared between the main process and the renderer (over IPC). */

import type { Background } from './backgrounds';
export type { Background };
import type { CameraRtcSignal, CameraSource } from './camera-types';
export type Theme = 'knowall' | 'nodie';
export interface AppearanceState {
  theme: Theme;
  background: Background;
  /** `[ui] background_motion`: a background that moves (Snowy night's snow) may do so. Absent means yes. */
  backgroundMotion?: boolean;
  version: string;
  hostname?: string;
}

export type AppType = 'web' | 'desktop' | 'camera' | 'containers' | 'piggy';

/** Visual style for a tile: a CSS "brand" wordmark, or an image. */
export interface TileLook {
  brand?: string;
  image?: string;
}

export interface TileState extends TileLook {
  id: string;
  name: string;
  type: AppType;
  running: boolean;
  installed: boolean;
  /** "games": the home screen's Games row (no 1-9 number, not in the panel or screen-in-screen lists). */
  group?: 'games';
  /** This tile has a picture: the renderer asks for it with gameArt(), again whenever this changes (never a path: main/tile-art.ts). */
  artVersion?: string;
  /** Docker tile: the worst container status (red, amber, green), when known. */
  status?: 'red' | 'amber' | 'green';
}

/** The home screen's three sections, as listed by Edit home screen. */
export type HomeSection = 'apps' | 'games' | 'cameras';

/** One tile in Edit home screen. */
export interface HomeItem extends TileState {
  section: HomeSection;
  /** On the home screen now. */
  shown: boolean;
  /** Why it can't be switched on: its program is missing, or config.toml must give it a URL first. */
  unavailable?: 'not-installed' | 'needs-setup';
}

export interface HomeItems {
  items: HomeItem[];
  /** One-line explanations shown instead of an empty section. */
  notes: Partial<Record<HomeSection, string>>;
}

export type GlobalAction =
  | 'back'
  | 'home'
  | 'power'
  | 'cameraToggle'
  | 'cameraNext'
  | 'cameraCorner'
  | 'blue'
  | 'nodieTalk'
  | 'info'
  | 'menu'
  | 'input'
  | 'spareE';

/** Where the user was when a global button was pressed (drives the remote guide). */
export type ActionContext = 'home' | 'app' | 'panel';

/** A remote button press forwarded to the launcher window. */
export interface ActionEvent {
  /** A button, or 'switchAccount': Input pressed on Home. */
  action: GlobalAction | 'switchAccount' | 'panelKey';
  /** Navigation forwarded to a panel that leaves focus with the player. */
  key?: string;
  repeat?: boolean;
  context: ActionContext;
  /** The app in front (or the one the panel is over), if any. */
  appName?: string;
  /** Main app inferred before opening the screen-in-screen chooser. */
  appId?: string;
}

export interface Toast {
  text: string;
}
/** A banner from another program (Nod.ie): plain text, shown for `ms`, replacing the one before. Null takes it down. */
export interface BannerNote {
  text: string;
  /** Whose picture it carries: Nod.ie's, or Sofa's own. */
  icon: 'nodie' | 'sofa';
  ms: number;
}

/**
 * The voice bar (push-to-talk with Nod.ie), at the top of the screen over whatever is playing.
 * listening: the microphone is open. thinking: she is working on it. speaking: she is saying
 * `caption`. reply: she has finished, the words stay a moment (`silent`: she could not say them
 * aloud). error: `caption` is Sofa's own short line.
 */
export interface VoiceBarView {
  phase: 'listening' | 'thinking' | 'speaking' | 'reply' | 'error';
  caption: string;
  silent?: boolean;
  /** listening only: she sends the words so far as she hears them, so `caption` is live (its end is what matters). */
  live?: boolean;
  /** listening only, with no "Hey Nodie" needed: for the answer to her question, or for what comes after her "Yes?". */
  followUp?: 'answer' | 'prompt';
  /** Not Nod.ie: Sofa itself listens once, for this app (its name), and works the words out (main/app-dictation.ts). */
  app?: string;
  /** The page answers with this number (`voiceDrawn`) once the bar is on screen: an app's microphone opens only then. */
  confirm?: number;
}

/** `wake_word`: "Hey Nodie" is listened for never, only on Sofa's home screen, or over apps too. */
export type WakeWord = 'off' | 'home' | 'always';

/** `voice_transcripts`: "off", or how many hours (1–168) what Nod.ie heard and replied is kept on this PC. Only the setting ever crosses to a renderer, never a transcript. */
export type VoiceTranscripts = 'off' | number;

/** What the slide-up panel shows. */
export interface PanelState {
  apps: TileState[];
  pip?: PipState;
  /** The app whose window the panel is over, if it's one of ours. */
  currentAppId: string | null;
  /** "Keep playing when I leave" for that app: absent when it isn't offered (a game, a camera, Nod.ie, no [[apps]] entry). */
  keepPlaying?: KeepPlayingState | null;
  /** This showing of the panel (each opening or view switch is a new one), for the pop-up's dismissal. */
  showing?: number;
  /**
   * What the overlay shows: the slide-up menu (the default), or the screen-in-screen pop-up
   * over the app (its controls when a pair is active, otherwise the chooser).
   */
  view?: PanelView;
}

export type PanelView = 'menu' | 'pip';

/** Menu → "Keep playing when I leave": `on` is `pauseWhenLeft = false` for that app. */
export interface KeepPlayingState {
  appId: string;
  on: boolean;
}

/** Menu → "Close apps…": one running app. */
export interface RunningAppRow {
  id: string;
  name: string;
  /** Its media player says Playing: closing it asks first. */
  playing: boolean;
  /** The id and what it launches, as listed: the close confirmed must still be this app. */
  token: string;
}

/**
 * What closing one of them came to. changed: the id now launches another app than the row
 * showed (a config reload): nothing was closed, the list is read again. not-running: it had
 * already closed (or Sofa's close found nothing to signal).
 */
/**
 * The Close apps list as main read it. `stamp` goes up with each read of the running state, taken
 * when it is read: of two answers, the one with the higher stamp is the fresher, whichever arrives first.
 */
export interface RunningAppsList {
  stamp: number;
  rows: RunningAppRow[];
}

export interface CloseAppResult extends RunningAppsList {
  outcome: 'closed' | 'not-running' | 'changed';
  /** It was the app under the menu: Home is shown (rows: none, stamp 0). */
  home: boolean;
}

export interface PipState {
  /**
   * Where the inset is, relative to the panel's window, in its pixels: sent to the pages only (main
   * adds it), for the pop-up to keep clear of. Absent without a pair, or while it is browsed full screen.
   */
  insetRect?: { x: number; y: number; width: number; height: number };
  pinned?: boolean;
  active: boolean;
  focused?: 'base' | 'inset';
  baseId?: string;
  insetId?: string;
  corner?: number;
  size?: number;
  expanded?: boolean;
}

export interface AboutInfo {
  version: string;
  electron: string;
  chrome: string;
  configPath: string;
  /** OS-level sandbox evidence for this renderer (see --self-check). */
  sandboxed: boolean;
  /** Started with --no-sandbox (run from the source folder, or in development). */
  noSandboxSwitch: boolean;
}

/** A screen Sofa can run on (Menu → Settings → Screen). */
export interface ScreenInfo {
  /** Connector name ("HDMI-A-1"), the value kept in config.toml. */
  name: string;
  width: number;
  height: number;
  primary: boolean;
  /** A laptop's own screen. */
  builtIn: boolean;
  /** Sofa is on this screen now. */
  current: boolean;
}

export interface ScreenState {
  /** "auto" (the primary screen) or a connector name, which may be unplugged. */
  choice: string;
  screens: ScreenInfo[];
}

/** Settings → Microphone: what Record (the voice bar) records from. */
export interface MicrophoneState {
  /** voice_echo_cancel in config.toml. */
  echoCancel: boolean;
  /** Whether PipeWire has an echo-cancelled source. */
  available: boolean;
  /** The microphone in use, as PipeWire describes it. */
  description: string;
}

/** The API the preload script exposes to the renderer as window.sofa. */
export interface SofaApi {
  appearance(): Promise<AppearanceState>;
  browsers(): Promise<import('./browsers').BrowserState>;
  setBrowser(browser: import('./browsers').BrowserChoice): Promise<void>;
  setTheme(theme: Theme): Promise<void>;
  setBackground(background: Background): Promise<void>;
  screens(): Promise<ScreenState>;
  setScreen(screen: string): Promise<void>;
  microphone(): Promise<MicrophoneState>;
  setEchoCancel(on: boolean): Promise<void>;
  /** `wake_word`: where "Hey Nodie" is listened for. */
  wakeWord(): Promise<WakeWord>;
  setWakeWord(choice: WakeWord): Promise<void>;
  /** `voice_transcripts`: the setting only. */
  voiceTranscripts(): Promise<VoiceTranscripts>;
  setVoiceTranscripts(choice: VoiceTranscripts): Promise<void>;
  onAppearance(cb: (state: AppearanceState) => void): () => void;
  /** Home is on screen and in front: false while it is hidden or an app is in front. */
  homeInFront(): Promise<boolean>;
  onHomeInFront(cb: (inFront: boolean) => void): () => void;
  listApps(): Promise<TileState[]>;
  openApp(id: string): Promise<{ ok: boolean; message?: string }>;
  closeApp(id: string): Promise<void>;
  closeLauncher(): Promise<void>;
  /** Forget the watch history (and delete its file); Sofa shows a toast. */
  clearWatchHistory(): Promise<void>;
  screenOff(): Promise<void>;
  username(): Promise<string>;
  logOff(): Promise<void>;
  /** Lock this session and show the system login screen, to sign in as someone else. */
  switchAccount(): Promise<void>;
  quit(): Promise<void>;
  returnToLastApp(): Promise<boolean>;
  /** The configured accelerator per global action ([buttons] in config.toml). */
  buttons(): Promise<Record<GlobalAction, string>>;
  about(): Promise<AboutInfo>;
  /** Open the project's page on GitHub in the desktop's browser. */
  openProject(): Promise<void>;
  /** Button test: release / reclaim the global shortcuts so raw keys reach the window. */
  buttonTest(active: boolean): Promise<void>;
  /** Remote guide closed; main returns to the app it was opened over, if any. */
  overlayChanged(open: boolean, confirming?: boolean): Promise<void>;
  /** The Docker view opened or closed: while open, the coloured buttons filter it. */
  containersView(open: boolean): Promise<void>;
  guideClosed(): Promise<void>;
  /** Slide-up panel: dismiss and re-activate the window it was opened over. */
  /** `showing`: the pop-up's showing (PanelState.showing) that asks; the slide-up menu and keyboard send none. */
  panelDismiss(showing?: number): Promise<void>;
  panelTalk(): Promise<void>;
  panelGuide(): Promise<void>;
  panelPointer(): Promise<void>;
  keyboardOpen(): Promise<void>;
  activateAction(action: 'cameraToggle' | 'nodieTalk' | 'menu' | 'info' | 'power'): Promise<void>;
  /** Types the text into the app; `submit` then presses Enter (the keyboard's Search key). */
  keyboardType(text: string, submit?: boolean): Promise<void>;
  keyboardMic(active: boolean): Promise<void>;
  keyboardTranscribe(audio: Uint8Array): Promise<string>;
  onKeyboard(cb: (visible: boolean) => void): () => void;
  onApps(cb: (apps: TileState[]) => void): () => void;
  onAction(cb: (e: ActionEvent) => void): () => void;
  onLaunchCover(cb: (covered: boolean) => void): () => void;
  onToast(cb: (toast: Toast) => void): () => void;
  onPanel(cb: (state: PanelState) => void): () => void;
  /** The panel was hidden, however it went. */
  onPanelHidden(cb: () => void): () => void;
  /** A small recent still of a camera input (data URL), or null if unavailable. */
  cameraThumbnail(appId: string): Promise<string | null>;
  /** The home screen's camera tiles' latest stills (data URLs) by tile id; cameras without one are absent. */
  cameraStills(): Promise<Record<string, string>>;
  /** A camera tile's still changed (null: it has none now, so the tile shows its icon). */
  onCameraStill(cb: (still: { appId: string; value: string | null }) => void): () => void;
  /** Live pictures on the home screen's camera tiles (the home window only). */
  cameraTiles: CameraTilesApi;
  /** A game's artwork as a small JPEG data URL, or null if it has none (yet: see onGameArt). */
  gameArt(appId: string): Promise<string | null>;
  /** Artwork that arrived later (downloaded from Steam). */
  onGameArt(cb: (art: { appId: string; value: string }) => void): () => void;
  /** Everything Edit home screen can show or hide. */
  homeItems(): Promise<HomeItems>;
  /** Show or hide one item on the home screen (saved at once). */
  setHomeItem(id: string, shown: boolean): Promise<{ ok: boolean; message?: string; items: HomeItems }>;
  /** Menu → "Keep playing when I leave" (the panel only): writes `pauseWhenLeft`; the answer is the setting now. */
  setKeepPlaying(appId: string, on: boolean): Promise<KeepPlayingState & { ok: boolean }>;
  /** Menu → "Close apps…" (the panel only): the running apps. */
  runningApps(): Promise<RunningAppsList>;
  /** Close one of them, as confirmed ("Close X?" then OK): `closeToken` is the token of the row confirmed. */
  closeRunningApp(appId: string, closeToken: string): Promise<CloseAppResult>;
  pipShow(): Promise<void>;
  pipState(): Promise<PipState>;
  pipStart(baseId: string, insetId: string): Promise<{ ok: boolean; message?: string }>;
  pipControl(action: 'base' | 'inset' | 'browse' | 'shrink' | 'close-inset' | 'corner' | 'size' | 'stop'): Promise<void>;
  pipAudio(which: 'base' | 'inset', action: 'get' | 'up' | 'down' | 'mute'): Promise<{ available: boolean; volume: number; muted: boolean }>;
  pipNodie(action: 'camera' | 'mic' | 'speaker'): Promise<void>;
  onPip(cb: (state: PipState) => void): () => void;
  /** Is the system's sound (the default output) muted? */
  systemMuted(): Promise<boolean>;
  onSystemMute(cb: (muted: boolean) => void): () => void;
}

/**
 * A camera tile's live stream, by tile id. Main chooses the entity and talks to Home Assistant;
 * the page gets opaque media handles or WebRTC signalling, as a camera window does.
 */
export interface CameraTilesApi {
  /** The tiles that may play now: empty while Home is hidden or Home Assistant isn't connected. */
  ids(): Promise<string[]>;
  onIds(cb: (ids: string[]) => void): () => void;
  start(appId: string): Promise<CameraSource>;
  /** The tile stopped playing: main lets go of its stream. */
  stop(appId: string): Promise<void>;
  media(appId: string, handle: string, range?: { start: number; end: number }): Promise<Uint8Array>;
  rtcOffer(appId: string, id: string, offer: string): Promise<void>;
  rtcCandidate(appId: string, id: string, candidate: RTCIceCandidateInit): Promise<void>;
  rtcStop(appId: string, id: string): Promise<void>;
  onRtc(cb: (signal: CameraRtcSignal) => void): () => void;
}

/** The toast window's preload exposes only this. */
export type ToastApi = Pick<SofaApi, 'onToast' | 'appearance' | 'onAppearance'> & {
  /** The toast window only: a banner to show, or null to take it down. */
  onBanner(cb: (banner: BannerNote | null) => void): () => void;
  /** The voice bar to show, or null to take it down. */
  onVoice(cb: (view: VoiceBarView | null) => void): () => void;
  /** Loudness 0–1 for the voice bar's ring. */
  onVoiceLevel(cb: (level: number) => void): () => void;
  /** The voice bar that asked for it (`confirm`) has been drawn. */
  voiceDrawn(confirm: number): Promise<void>;
  /** The main process asks whether the page is there, with a number to answer by: nothing is shown on it before. */
  onAsked(cb: (id: number) => void): () => void;
  here(id: number): Promise<void>;
  /** The microphone dot's window only: how loud the "Hey Nodie" microphone is, 0–1. */
  onMicLevel(cb: (level: number) => void): () => void;
};
