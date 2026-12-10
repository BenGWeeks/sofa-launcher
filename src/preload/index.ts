import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { AppearanceState, AboutInfo, ActionEvent, BackgroundView, GlobalAction, PanelState, PipState, SofaApi, TileState, Toast } from '@shared/types';
import type { ContainersApi } from '@shared/containers';
import type { PiggyApi, PiggyPairingEvent, PiggyState } from '@shared/piggy';
import type { CameraRtcSignal } from '@shared/camera-types';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: SofaApi = {
  appearance: () => ipcRenderer.invoke('launcher:appearance'),
  browsers: () => ipcRenderer.invoke('launcher:browsers'),
  setBrowser: (browser) => ipcRenderer.invoke('launcher:setBrowser', browser),
  microphone: () => ipcRenderer.invoke('launcher:microphone'),
  setEchoCancel: (on) => ipcRenderer.invoke('launcher:setEchoCancel', on),
  setTheme: (theme) => ipcRenderer.invoke('launcher:setTheme', theme),
  setBackground: (background) => ipcRenderer.invoke('launcher:setBackground', background),
  screens: () => ipcRenderer.invoke('launcher:screens'),
  setScreen: (screen) => ipcRenderer.invoke('launcher:setScreen', screen),
  wakeWord: () => ipcRenderer.invoke('launcher:wakeWord'),
  setWakeWord: (choice) => ipcRenderer.invoke('launcher:setWakeWord', choice),
  voiceTranscripts: () => ipcRenderer.invoke('launcher:voiceTranscripts'),
  setVoiceTranscripts: (choice) => ipcRenderer.invoke('launcher:setVoiceTranscripts', choice),
  onAppearance: (cb) => subscribe<AppearanceState>('appearance', cb),
  homeInFront: () => ipcRenderer.invoke('launcher:homeInFront'),
  onHomeInFront: (cb) => subscribe<boolean>('home-in-front', cb),
  listApps: () => ipcRenderer.invoke('apps:list'),
  openApp: (id) => ipcRenderer.invoke('apps:open', id),
  closeApp: (id) => ipcRenderer.invoke('apps:close', id),
  closeLauncher: () => ipcRenderer.invoke('launcher:close'),
  clearWatchHistory: () => ipcRenderer.invoke('launcher:clearWatchHistory'),
  username: () => ipcRenderer.invoke('launcher:username'),
  logOff: () => ipcRenderer.invoke('launcher:logOff'),
  switchAccount: () => ipcRenderer.invoke('launcher:switchAccount'),
  screenOff: () => ipcRenderer.invoke('launcher:screenOff'),
  quit: () => ipcRenderer.invoke('launcher:quit'),
  returnToLastApp: () => ipcRenderer.invoke('launcher:lastApp'),
  buttons: () => ipcRenderer.invoke('launcher:buttons') as Promise<Record<GlobalAction, string>>,
  about: () => ipcRenderer.invoke('launcher:about') as Promise<AboutInfo>,
  openProject: () => ipcRenderer.invoke('launcher:openProject'),
  buttonTest: (active) => ipcRenderer.invoke('launcher:buttonTest', active === true),
  overlayChanged: (open, confirming) => ipcRenderer.invoke('launcher:overlay', open, confirming === true),
  containersView: (open) => ipcRenderer.invoke('launcher:containersView', open),
  guideClosed: () => ipcRenderer.invoke('launcher:guideClosed'),
  panelTalk: () => ipcRenderer.invoke('panel:talk'),
  panelGuide: () => ipcRenderer.invoke('panel:guide'),
  panelPointer: () => ipcRenderer.invoke('panel:pointer'),
  keyboardOpen: () => ipcRenderer.invoke('keyboard:open'),
  activateAction: (action) => ipcRenderer.invoke('launcher:action', action),
  keyboardType: (text, submit) => ipcRenderer.invoke('keyboard:type', text, submit === true),
  keyboardMic: (active) => ipcRenderer.invoke('keyboard:mic', active),
  keyboardTranscribe: (audio) => ipcRenderer.invoke('keyboard:transcribe', audio),
  onKeyboard: (cb) => subscribe<boolean>('keyboard', cb),
  panelDismiss: () => ipcRenderer.invoke('panel:dismiss'),
  onApps: (cb) => subscribe<TileState[]>('apps', cb),
  onAction: (cb) => subscribe<ActionEvent>('action', cb),
  onLaunchCover: (cb) => subscribe<boolean>('launch-cover', cb),
  onToast: (cb) => subscribe<Toast>('toast', cb),
  onPanel: (cb) => subscribe<PanelState>('panel', cb),
  cameraThumbnail: (appId) => ipcRenderer.invoke('launcher:camera-thumbnail', appId),
  cameraStills: () => ipcRenderer.invoke('launcher:camera-stills'),
  onCameraStill: (cb) => subscribe<{ appId: string; value: string | null }>('camera-still', cb),
  cameraTiles: {
    ids: () => ipcRenderer.invoke('camera-tile:ids'),
    onIds: (cb) => subscribe<string[]>('camera-tiles', cb),
    start: (appId) => ipcRenderer.invoke('camera-tile:start', appId),
    stop: (appId) => ipcRenderer.invoke('camera-tile:stop', appId),
    media: (appId, handle, range) => ipcRenderer.invoke('camera-tile:media', appId, handle, range),
    rtcOffer: (appId, id, offer) => ipcRenderer.invoke('camera-tile:rtc-offer', appId, id, offer),
    rtcCandidate: (appId, id, candidate) => ipcRenderer.invoke('camera-tile:rtc-candidate', appId, id, candidate),
    rtcStop: (appId, id) => ipcRenderer.invoke('camera-tile:rtc-stop', appId, id),
    onRtc: (cb) => subscribe<CameraRtcSignal>('camera-tile-rtc', cb),
  },
  gameArt: (appId) => ipcRenderer.invoke('launcher:game-art', appId),
  onGameArt: (cb) => subscribe<{ appId: string; value: string }>('game-art', cb),
  homeItems: () => ipcRenderer.invoke('home:items'),
  setHomeItem: (id, shown) => ipcRenderer.invoke('home:set', id, shown),
  setKeepPlaying: (appId, on) => ipcRenderer.invoke('panel:keepPlaying', appId, on),
  runningApps: () => ipcRenderer.invoke('panel:runningApps'),
  closeRunningApp: (appId, closeToken) => ipcRenderer.invoke('panel:closeRunning', appId, typeof closeToken === 'string' ? closeToken : null),
  background: () => ipcRenderer.invoke('background:state'),
  onBackground: (cb) => subscribe<BackgroundView | null>('background', cb),
  backgroundControl: (action, appId) => ipcRenderer.invoke('background:control', action, appId),
  pipShow: () => ipcRenderer.invoke('pip:show'),
  pipAudio: (which, action) => ipcRenderer.invoke('pip:audio', which, action),
  pipNodie: (action) => ipcRenderer.invoke('pip:nodie', action),
  pipState: () => ipcRenderer.invoke('pip:state'),
  pipStart: (baseId, insetId) => ipcRenderer.invoke('pip:start', baseId, insetId),
  pipControl: (action) => ipcRenderer.invoke('pip:control', action),
  onPip: (cb) => subscribe<PipState>('pip', cb),
  systemMuted: () => ipcRenderer.invoke('launcher:systemMuted'),
  onSystemMute: (cb) => subscribe<boolean>('system-mute', cb),
};

contextBridge.exposeInMainWorld('sofa', api);

/** The Docker containers view: read-only status, nothing else. */
const containers: ContainersApi = {
  snapshot: (fresh) => ipcRenderer.invoke('containers:snapshot', fresh === true),
  onShow: (cb) => subscribe<void>('containers:show', () => cb()),
  history: (name) => ipcRenderer.invoke('containers:history', name),
  restart: (name) => ipcRenderer.invoke('containers:restart', name),
  update: (name) => ipcRenderer.invoke('containers:update', name),
};
contextBridge.exposeInMainWorld('sofaContainers', containers);

/**
 * Lightning Piggy: balances only. A connection string goes one way, once (`add`), and the
 * answer is an id; nothing secret ever comes back to the page.
 */
const piggy: PiggyApi = {
  state: () => ipcRenderer.invoke('piggy:state'),
  onState: (cb) => subscribe<PiggyState>('piggy:state', cb),
  onShow: (cb) => subscribe<void>('piggy:show', () => cb()),
  view: (open) => ipcRenderer.invoke('piggy:view', open === true),
  scanning: (open) => ipcRenderer.invoke('piggy:scanning', open === true),
  camera: (change) => ipcRenderer.invoke('piggy:camera', change),
  onRelease: (cb) => subscribe<void>('piggy:release', () => cb()),
  add: (uri) => ipcRenderer.invoke('piggy:add', uri),
  addFromClipboard: () => ipcRenderer.invoke('piggy:addFromClipboard'),
  pairing: ((open: boolean) => ipcRenderer.invoke('piggy:pairing', open === true)) as PiggyApi['pairing'],
  onPairing: (cb) => subscribe<PiggyPairingEvent>('piggy:pairing', cb),
  update: (id, patch) => ipcRenderer.invoke('piggy:update', id, patch),
  remove: (id) => ipcRenderer.invoke('piggy:remove', id),
  refresh: () => ipcRenderer.invoke('piggy:refresh'),
};
contextBridge.exposeInMainWorld('sofaPiggy', piggy);
