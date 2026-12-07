/**
 * What a control request does. The launcher supplies the actions (the same ones the remote,
 * the home tiles and the panel use); this decides which to run and what to answer.
 *
 * Reusable in-process: anything that has a checked ControlRequest (the control socket today,
 * voice commands on Home later) calls the function this returns.
 */
import {
  CORNERS, CURRENT, failure,
  type ControlAppRef, type ControlDispatch, type ControlReply, type ControlRequest, type ControlTile,
} from './control-server';

/** How long one control action may hold the "one at a time" lock (beyond the server's 30 s cap). */
export const RUNNING_LAPSE_MS = 45_000;

export interface ControlApp { id: string; name: string; type: string; group?: string }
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
  /** The session is locked, or the login screen is showing. */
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
  /** End screen-in-screen, keeping one app full screen. */
  closePip(keep: 'base' | 'inset'): Promise<void>;
  /** Open the app on its search results for `query` (reopening it if it is already open). */
  search(id: string, query: string): Promise<ActionResult>;
  /** The app has a search page Sofa can open. */
  canSearch(id: string): boolean;
  /** Like the Home button. */
  home(): Promise<void>;
  toast(text: string): void;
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
const pairable = (app: ControlApp): boolean => app.type !== 'containers' && app.group !== 'games';

export function createControlDispatcher(actions: ControlActions, who = 'Nodie'): ControlDispatch {
  let running = false;
  const say = (text: string) => actions.toast(`${who}: ${text}`);
  const result = (r: ActionResult, fallback: string): ControlReply => r.ok ? { ok: true } : failure('failed', r.message || fallback);

  async function list(): Promise<ControlReply> {
    const tiles: ControlTile[] = (await actions.tiles()).map((t) => ({ appId: t.id, name: t.name, type: t.type === 'camera' ? 'camera' : 'app', running: t.running }));
    return { ok: true, tiles, ...actions.screen() };
  }

  async function act(request: Exclude<ControlRequest, { cmd: 'list' }>): Promise<ControlReply> {
    switch (request.cmd) {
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
        say(`searching ${target.name} for “${request.query.length > 60 ? `${request.query.slice(0, 59)}…` : request.query}”`);
        return result(await actions.search(target.id, request.query), `${target.name} couldn’t open its search`);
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
        if (!(pair && pair.baseId === base.id && pair.insetId === inset.id)) {
          const started = await actions.startPip(base.id, inset.id);
          if (!started.ok) return result(started, 'Couldn’t start screen-in-screen');
        }
        await actions.placeInset(corner);
        return { ok: true };
      }
    }
  }

  return async (request) => {
    try {
      if (request.cmd === 'list') return await list();
      if (await actions.locked()) return failure('locked', 'The screen is locked');
      if (actions.busy()) return failure('busy', 'Sofa is waiting for an answer on screen');
      // One action at a time: a second request never races the first one's windows.
      if (running) return failure('busy', 'Still doing the last request');
      running = true;
      // The server answers "failed" after its own 30 s cap; an action that never settles must
      // not then leave control "busy" until Sofa restarts, so the lock lapses a little later.
      const release = setTimeout(() => { running = false; }, RUNNING_LAPSE_MS);
      release.unref?.();
      try { return await act(request); } finally { clearTimeout(release); running = false; }
    } catch (error) {
      return failure('failed', (error as Error)?.message?.slice(0, 120) || 'Something went wrong');
    }
  };
}
