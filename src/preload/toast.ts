import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { AppearanceState, BannerNote, Toast, ToastApi, VoiceBarView } from '@shared/types';

/** Least privilege: the toast window can read appearance and listen for toasts, banners, the voice bar and the microphone dot's loudness, and say that it is there and has drawn the bar. */
const api: ToastApi = {
  appearance: () => ipcRenderer.invoke('launcher:appearance'),
  onAppearance: (cb) => {
    const listener = (_e: IpcRendererEvent, payload: AppearanceState) => cb(payload);
    ipcRenderer.on('appearance', listener);
    return () => ipcRenderer.removeListener('appearance', listener);
  },
  onToast: (cb) => {
    const listener = (_e: IpcRendererEvent, payload: Toast) => cb(payload);
    ipcRenderer.on('toast', listener);
    return () => ipcRenderer.removeListener('toast', listener);
  },
  onBanner: (cb) => {
    const listener = (_e: IpcRendererEvent, payload: BannerNote | null) => cb(payload);
    ipcRenderer.on('banner', listener);
    return () => ipcRenderer.removeListener('banner', listener);
  },
  onVoice: (cb) => {
    const listener = (_e: IpcRendererEvent, payload: VoiceBarView | null) => cb(payload);
    ipcRenderer.on('voice', listener);
    return () => ipcRenderer.removeListener('voice', listener);
  },
  onVoiceLevel: (cb) => {
    const listener = (_e: IpcRendererEvent, payload: number) => cb(payload);
    ipcRenderer.on('voice-level', listener);
    return () => ipcRenderer.removeListener('voice-level', listener);
  },
  voiceDrawn: (confirm) => ipcRenderer.invoke('toast:voiceDrawn', confirm),
  onAsked: (cb) => {
    const listener = (_e: IpcRendererEvent, id: number) => cb(id);
    ipcRenderer.on('toast:ask', listener);
    return () => ipcRenderer.removeListener('toast:ask', listener);
  },
  here: (id) => ipcRenderer.invoke('toast:here', id),
  onMicLevel: (cb) => {
    const listener = (_e: IpcRendererEvent, payload: number) => cb(payload);
    ipcRenderer.on('mic-level', listener);
    return () => ipcRenderer.removeListener('mic-level', listener);
  },
};

contextBridge.exposeInMainWorld('sofa', api);
