/**
 * What a control request does. The launcher supplies the actions (the same ones the remote,
 * the home tiles and the panel use); this decides which to run and what to answer.
 *
 * Reusable in-process: anything that has a checked ControlRequest (the control socket today,
 * voice commands on Home later) calls the function this returns.
 */
import {
  CORNERS, CURRENT, failure,
  type ControlAppRef, type ControlDispatch, type ControlRecentItem, type ControlReply, type ControlRequest, type ControlTile,
} from './control-server';
import type { DictationResult } from './app-dictation';
import type { MediaAction, MediaCommandResult } from './media-command';
import { BACKGROUNDS, type Background } from '@shared/backgrounds';
import type { Banner } from './notify';
import type { WatchItem } from './watch-history';

/** How long one control action may hold the "one at a time" lock (beyond the server's 30 s cap). */
export const RUNNING_LAPSE_MS = 45_000;

export interface ControlApp { id: string; name: string; type: string; group?: string }
/** A browser app with a search page (`searchUrl`): the rule behind `canSearch`. */
export const hasSearchPage = (app: { type: string; searchUrl?: string } | undefined): boolean => app?.type === 'web' && !!app.searchUrl;
export interface ActionResult { ok: boolean; message?: string }

export interface ControlActions {
  /** A tile on the home screen (hidden ones are not offered to callers). */
  visible(id: string): ControlApp | undefined;
  /** Any app Sofa knows, for naming what is already on screen. */
  app(id: string): ControlApp | undefined;
  /** The visible tiles, in home-screen order. */
  tiles(): Promise<{ id: string; name: string; type: string; running: boolean }[]>;
  /** What is on screen now. */
  screen(): { screen: 'home' | 'app'; pip: null | { base: ControlAppRef; inset: ControlAppRef; focused: 'base' | 'inset' } };
  /** The session is locked, or the login screen is showing. Not knowing must answer true (or reject). */
  locked(): Promise<boolean>;
  /** A confirmation that must not be interrupted is open (power, switch account). */
  busy(): boolean;
  /** The app in front (behind Home, if Home is showing), or null when there is none. */
  current(): Promise<string | null>;
  /** Like choosing the tile on Home. */
  open(id: string): Promise<ActionResult>;
  /** Like choosing a pair in the screen-in-screen chooser. */
  startPip(baseId: string, insetId: string): Promise<ActionResult>;
  /** The active pair, if any. */
  pair(): { baseId?: string; insetId: string } | null;
  placeInset(corner: number): Promise<void>;
  /** The pair's inset window is on screen (asked right after starting a pair). */
  insetShown(): boolean;
  /** End screen-in-screen, keeping one app full screen. */
  closePip(keep: 'base' | 'inset'): Promise<void>;
  /** Open the app on its search results for `query` (reopening it if it is already open). */
  search(id: string, query: string): Promise<ActionResult>;
  /** The app has a search page Sofa can open. */
  canSearch(id: string): boolean;
  /** The watch history (watch-history.ts). */
  history: {
    /** `watch_history` is on. */
    enabled(): boolean;
    /** Newest first. */
    recent(limit: number, appId?: string): WatchItem[];
    get(id: string): WatchItem | undefined;
  };
  /** The app can be opened at a YouTube video (the YouTube tile). */
  canWatch(id: string): boolean;
  /** Open the app at that YouTube video (reopening it if it is already open). Sofa makes the address. */
  watch(id: string, youtubeId: string): Promise<ActionResult>;
  /** Like the Home button. */
  home(): Promise<void>;
  /** Pause or play the app in front (media-command.ts). */
  media(action: MediaAction): Promise<MediaCommandResult>;
  /** The Home background in use. */
  background(): Background;
  /** Like choosing it in Menu → Background: saved to config.toml and repainted at once. */
  setBackground(id: Background): Promise<ActionResult>;
  /** Listening once for a web app (app-dictation.ts). */
  dictation: {
    /** Checks for itself that the app is in front and the microphone free. */
    listen(app: ControlApp, gone?: AbortSignal): Promise<DictationResult>;
    /** Do an action that changes something: a dictation under way ends first, and what the action does to playback stands. */
    giveWay<T>(cmd: string, go: () => Promise<T>): Promise<T>;
  };
  toast(text: string): void;
  /** Show a banner over whatever is on screen: silent, never focused, queued behind any other. */
  notify(banner: Banner): void;
}

/**
 * Waits until `running()` says the app has gone. Closing an app only sends it the signal: opening
 * it again before its window has gone would find the old window and bring that forward instead.
 * Resolves false if it is still running after `timeoutMs`.
 */
export async function waitUntilGone(running: () => Promise<boolean>, timeoutMs = 8_000, stepMs = 250,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))): Promise<boolean> {
  for (let waited = 0; ; waited += stepMs) {
    if (!await running().catch(() => true)) return true;
    if (waited >= timeoutMs) return false;
    await sleep(stepMs);
  }
}

/** Tiles screen-in-screen can use: the chooser's own rule (no Games row, no Docker view). */
const pairable = (app: ControlApp): boolean => app.type !== 'containers' && app.type !== 'piggy' && app.group !== 'games';

export function createControlDispatcher(actions: ControlActions, who = 'Nodie'): ControlDispatch {
  /** The action holding the "one at a time" lock: only that action (or its own lapse) lets go of it. */
  let running: symbol | null = null;
  const say = (text: string) => actions.toast(`${who}: ${text}`);
  const result = (r: ActionResult, fallback: string): ControlReply => r.ok ? { ok: true } : failure('failed', r.message || fallback);

  async function list(): Promise<ControlReply> {
    const tiles: ControlTile[] = (await actions.tiles()).map((t) => ({
      appId: t.id, name: t.name, type: t.type === 'camera' ? 'camera' : 'app', running: t.running, ...(actions.canSearch(t.id) ? { searchable: true as const } : {}),
    }));
    return { ok: true, tiles, ...actions.screen() };
  }

  const quoted = (text: string) => `“${text.length > 60 ? `${text.slice(0, 59)}…` : text}”`;
  /** How `resume` would open an item again, or null when it can't. */
  const reopen = (item: WatchItem, target: ControlApp): 'exact' | 'search' | null =>
    item.youtubeId && actions.canWatch(target.id) ? 'exact' : actions.canSearch(target.id) ? 'search' : null;

  /** What was watched, newest first. Only tiles on the home screen: the others can't be named or reopened. */
  function recent(request: Extract<ControlRequest, { cmd: 'recent' }>): ControlReply {
    if (!actions.history.enabled()) return failure('invalid', 'Watch history is off');
    if (request.appId !== undefined && !actions.visible(request.appId)) return failure('unknown_app', 'No tile with that id');
    const items: ControlRecentItem[] = [];
    // Every item is looked at (there are at most 50), so hidden tiles don't shorten the answer.
    for (const item of actions.history.recent(Number.MAX_SAFE_INTEGER, request.appId)) {
      const target = actions.visible(item.appId);
      if (!target) continue;
      items.push({ id: item.id, appId: item.appId, appName: item.appName, title: item.title, at: item.lastSeenAt, resume: reopen(item, target) ?? 'none' });
      if (items.length >= request.limit) break;
    }
    return { ok: true, items };
  }

  /** Every "not for you" is `invalid`: the caller says it is the app itself, so there is nothing to choose between. */
  async function dictate(appId: string, gone?: AbortSignal): Promise<ControlReply> {
    const target = actions.visible(appId);
    if (!target) return failure('invalid', 'No tile with that id');
    if (target.type !== 'web') return failure('invalid', `${target.name} isn’t a web app`);
    // No toast: the listening bar says it. The words go to the caller and nowhere else.
    const heard = await actions.dictation.listen(target, gone);
    return heard.ok ? { ok: true, text: heard.text } : failure(heard.error, heard.message);
  }

  async function act(request: Exclude<ControlRequest, { cmd: 'list' | 'recent' | 'notify' | 'dictate' }>): Promise<ControlReply> {
    switch (request.cmd) {
      case 'background': {
        const chosen = BACKGROUNDS.find((b) => b.id === request.value);
        if (!chosen) return failure('invalid', 'No background with that id');
        say(`background ${chosen.label}`);
        return result(await actions.setBackground(chosen.id), 'Couldn’t save the background');
      }
      case 'home':
        say('going Home');
        await actions.home();
        return { ok: true };
      case 'open': {
        const target = actions.visible(request.appId);
        if (!target) return failure('unknown_app', 'No tile with that id');
        say(`opening ${target.name}`);
        return result(await actions.open(target.id), `${target.name} couldn’t open`);
      }
      case 'search': {
        const target = actions.visible(request.appId);
        if (!target) return failure('unknown_app', 'No tile with that id');
        if (!actions.canSearch(target.id)) return failure('invalid', `${target.name} has no search Sofa can open`);
        say(`searching ${target.name} for ${quoted(request.query)}`);
        return result(await actions.search(target.id, request.query), `${target.name} couldn’t open its search`);
      }
      case 'resume': {
        if (!actions.history.enabled()) return failure('invalid', 'Watch history is off');
        const item = actions.history.get(request.id);
        if (!item) return failure('unknown_item', 'Nothing in the watch history has that id');
        const target = actions.visible(item.appId);
        if (!target) return failure('unknown_app', 'Its tile is no longer on the home screen');
        const how = reopen(item, target);
        if (!how) return failure('invalid', 'Can’t reopen that');
        say(`opening ${quoted(item.title)} on ${target.name}`);
        return result(
          how === 'exact' ? await actions.watch(target.id, item.youtubeId!) : await actions.search(target.id, item.title),
          `${target.name} couldn’t open it`,
        );
      }
      case 'media': {
        // No toast: the answer is one word on the voice bar, and nothing is said over the programme.
        const outcome = await actions.media(request.action);
        if (outcome === 'ok') return { ok: true };
        if (outcome === 'locked') return failure('locked', 'The screen is locked');
        return outcome === 'no_base' ? failure('no_base', 'Nothing is in front to pause or play') : failure('invalid', 'The app in front can’t be paused or played');
      }
      case 'pip-close': {
        if (!actions.pair()) return failure('failed', 'Screen-in-screen is not on');
        say('closing screen-in-screen');
        await actions.closePip(request.keep);
        return { ok: true };
      }
      case 'pip': {
        const inset = actions.visible(request.inset);
        if (!inset) return failure('unknown_app', 'No tile with that id');
        let base: ControlApp | undefined;
        if (request.base === CURRENT) {
          // Asking again for the inset already in the corner keeps its main app and only moves it.
          if (actions.pair()?.insetId === inset.id) {
            say(`${inset.name} in the corner`);
            await actions.placeInset(CORNERS.indexOf(request.corner));
            return { ok: true };
          }
          const id = await actions.current();
          base = id ? actions.app(id) : undefined;
          if (!base) return failure('no_base', 'Nothing is open to put it over');
          if (base.id === inset.id) return failure('no_base', `${inset.name} is the app in front`);
        } else {
          base = actions.visible(request.base);
          if (!base) return failure('unknown_app', 'No tile with that id');
        }
        if (!pairable(inset) || !pairable(base)) return failure('invalid', `${(pairable(inset) ? base : inset).name} can’t be used in screen-in-screen`);
        const corner = CORNERS.indexOf(request.corner);
        const pair = actions.pair();
        say(`${inset.name} in the corner`);
        // The same pair again only moves the inset.
        const starting = !(pair && pair.baseId === base.id && pair.insetId === inset.id);
        if (starting) {
          const started = await actions.startPip(base.id, inset.id);
          if (!started.ok) return result(started, 'Couldn’t start screen-in-screen');
        }
        await actions.placeInset(corner);
        // "ok" means it is there to see. Only after a start: later, a menu may rightly be over it.
        if (starting && !actions.insetShown()) return failure('failed', `${inset.name} didn’t appear in the corner`);
        return { ok: true };
      }
    }
  }

  return async (request, gone) => {
    try {
      if (request.cmd === 'list') return await list();
      // Everything else waits for an unlocked screen, the watch history included: what was
      // watched is not for whoever is standing at a locked TV. A probe that fails counts as locked.
      if (await actions.locked().catch(() => true)) return failure('locked', 'The screen is locked');
      if (request.cmd === 'recent') return recent(request);
      // Asking which background is on changes nothing: it neither waits for a menu nor for another request.
      if (request.cmd === 'background' && request.value === undefined) {
        return { ok: true, value: actions.background(), options: BACKGROUNDS.map((b) => ({ id: b.id, name: b.label })) };
      }
      // A banner interrupts nothing (no focus, no window moves): it neither waits for a menu on
      // screen nor for another request. It is never shown behind a lock: checked just above.
      if (request.cmd === 'notify') {
        actions.notify({ text: request.text, ...(request.icon ? { icon: request.icon } : {}) });
        return { ok: true };
      }
      if (actions.busy()) return failure('busy', 'Sofa is waiting for an answer on screen');
      // One action at a time: a second request never races the first one's windows.
      if (running) return failure('busy', 'Still doing the last request');
      // A dictation looks after itself and gives way to everything below, so it doesn't hold the lock.
      if (request.cmd === 'dictate') return await dictate(request.appId, gone);
      const mine = Symbol('control action');
      running = mine;
      // A lock that lapsed may by now belong to a newer action: only the owner lets go of it.
      const letGo = () => { if (running === mine) running = null; };
      // The server answers "failed" after its own 30 s cap; an action that never settles must
      // not then leave control "busy" until Sofa restarts, so the lock lapses a little later.
      const release = setTimeout(letGo, RUNNING_LAPSE_MS);
      release.unref?.();
      try { return await actions.dictation.giveWay(request.cmd, () => act(request)); } finally { clearTimeout(release); letGo(); }
    } catch (error) {
      return failure('failed', (error as Error)?.message?.slice(0, 120) || 'Something went wrong');
    }
  };
}
