import { BROWSER_IDS, type BrowserChoice } from '../shared/browsers';
import { SCREEN_NAME } from './screens';
import { z } from 'zod';
import { parse as parseToml } from 'smol-toml';
import { isAllowedWebUrl } from './web-url';
import { CAMERA_ENTITY } from './camera-service';
import { CATALOGUE } from './catalogue';
import { OK_KEYS, type OkKey } from './game-remote';
import type { AppType, Background, GlobalAction, Theme } from '@shared/types';
import { BACKGROUND_IDS, DEFAULT_BACKGROUND } from '@shared/backgrounds';

/** piggy_pairing_port: an unprivileged TCP port. */
export const DEFAULT_PAIRING_PORT = 8765;
export const MIN_PAIRING_PORT = 1024;
export const MAX_PAIRING_PORT = 65535;

const appId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, 'lowercase letters, digits and dashes');
const webUrl = z.url().refine(isAllowedWebUrl, 'HTTPS required except HTTP on loopback or LAN hosts');
/** Accelerator like "Ctrl+Alt+Shift+H" or "MediaPlayPause"; validated loosely, Electron rejects bad ones. */
const accelerator = z.string().regex(/^[A-Za-z0-9+]+$/);

const AppSchema = z
  .object({
    id: appId,
    catalogue: z.string().optional(),
    name: z.string().min(1).max(40).optional(),
    type: z.enum(['web', 'desktop']).optional(),
    url: webUrl.optional(),
    browser: z.enum(['default', ...BROWSER_IDS]).optional(),
    userAgent: z.string().max(300).optional(),
    remoteNavigation: z.boolean().optional(),
    searchUrl: webUrl.optional(),
    command: z.array(z.string().min(1)).min(1).optional(),
    wmClass: z.string().regex(/^[A-Za-z0-9._-]+$/).optional(),
    hotkeys: z.record(z.string(), z.string().regex(/^[a-zA-Z0-9+_]+$/)).optional(),
    hidden: z.boolean().optional(),
    flatpak: z.string().regex(/^[A-Za-z0-9_.-]+$/).optional(),
    keepOnClose: z.boolean().optional(),
    /**
     * false: keep playing when another app or Home takes over (music); true: pause it. Games are
     * left as they are unless this is set to true explicitly (then: hotkeys.pause, then MPRIS).
     */
    pauseWhenLeft: z.boolean().optional(),
    /** A web game's OK button: "Enter" (as it is) or "Space" (for a game that fires on Space only). */
    okKey: z.enum(OK_KEYS).optional(),
    /** false: a web game's menu helper (OK focuses a centred button, arrows move between buttons) is off; okKey still applies. */
    menuHelper: z.boolean().optional(),
    /** "games" puts the tile in the Games row (no 1-9 number); "apps" moves a catalogue game back. */
    group: z.enum(['apps', 'games']).optional(),
    /** A picture for this app's tile (any app, not only games; it replaces the built-in logo): an absolute path to a PNG or JPEG on this computer. */
    art: z.string().max(1024).refine(
      (p) => p.startsWith('/') && !/[\0\n\r]/.test(p) && !p.split('/').some((part) => part === '.' || part === '..') && /\.(png|jpe?g)$/i.test(p),
      'an absolute path to a .png or .jpg file',
    ).optional(),
  })
  .strict();

/** An absolute, normalised file path ("/var/lib/docker-status/containers.json"). */
const statusFile = z.string().max(1024).refine(
  (p) => p.startsWith('/') && !/[\0\n\r]/.test(p) && !p.split('/').some((part) => part === '.' || part === '..'),
  'an absolute path to the status file',
);

/** Steam app ids, as "552990" or 552990. */
const steamAppId = z.union([z.string().regex(/^\d{1,10}$/), z.number().int().nonnegative().max(9_999_999_999)]).transform(String);

const ButtonsSchema = z
  .object({
    back: accelerator,
    home: accelerator,
    power: accelerator,
    cameraToggle: accelerator,
    cameraNext: accelerator,
    cameraCorner: accelerator,
    blue: accelerator,
    nodieTalk: accelerator,
    info: accelerator,
    menu: accelerator,
    input: accelerator,
    spareE: accelerator,
  })
  .partial()
  .strict();

const ConfigSchema = z
  .object({
    ui: z
      .object({
        browser: z.enum(['default', ...BROWSER_IDS]).optional(),
        defaultBrowser: z.enum(['edge']).optional(),
        theme: z.enum(['knowall', 'nodie']).default('knowall'),
        background: z.enum(BACKGROUND_IDS).default(DEFAULT_BACKGROUND),
        background_motion: z.boolean().default(true),
        screen: z.string().regex(SCREEN_NAME).default('auto'),
      })
      .strict()
      .transform(({ browser, defaultBrowser, background_motion, ...ui }) => ({ ...ui, backgroundMotion: background_motion, browser: browser ?? defaultBrowser ?? 'default' }))
      .default({ browser: 'default', theme: 'knowall', background: DEFAULT_BACKGROUND, backgroundMotion: true, screen: 'auto' }),
    apps: z.array(AppSchema).default([]),
    homeAssistant: z.object({ url: webUrl }).strict().optional(),
    cameras: z.array(z.object({
      id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,23}$/),
      name: z.string().min(1).max(40),
      entity: z.string().regex(CAMERA_ENTITY),
      /** The entity whose (low-resolution) stream the home tile plays; found automatically when unset. */
      preview_entity: z.string().regex(CAMERA_ENTITY).optional(),
      /** Play live on the home tile (true) or show stills (false); decided from Home Assistant when unset. */
      live_tile: z.boolean().optional(),
    }).strict()).max(32).default([]),
    buttons: ButtonsSchema.default({}),
    /** Docker tile: a JSON status file (written by a system service), never the Docker socket. */
    containers: z.object({
      file: statusFile,
      /** Optional: the restart service's own socket (see the README). Never Docker's socket. */
      restart_socket: statusFile.refine((p) => !/(^|\/)docker\.sock$/.test(p), 'the restart service’s socket, not Docker’s').optional(),
      update_socket: statusFile.refine((p) => !/(^|\/)docker\.sock$/.test(p), 'the update service’s socket, not Docker’s').optional(),
    }).strict().optional(),
    /** Write what is on screen to $XDG_RUNTIME_DIR/sofa-launcher/now-playing.json (for Nod.ie). */
    share_now_playing: z.boolean().default(true),
    /** Keep the last things played in $XDG_STATE_HOME/sofa-launcher/watch-history.json (for Nod.ie). */
    watch_history: z.boolean().default(true),
    /** Tell Nod.ie when she is off screen (`--presence=away`), so she stops listening and watching. */
    nodie_presence: z.boolean().default(true),
    voice_bar: z.boolean().default(true),
    /** Record prefers PipeWire's echo-cancelled microphone (Settings → Microphone writes this). */
    voice_echo_cancel: z.boolean().default(true),
    /** "Hey Nodie": where Sofa's microphone listens for her name. */
    wake_word: z.enum(['off', 'home', 'always']).default('home'),
    /** Keep what Nod.ie heard and replied, for this many hours (1–168), or "off". Checked in resolve(): a bad value is off, with a warning. */
    voice_transcripts: z.unknown().optional(),
    /** The account (uid) the local speech service runs as, when it is not root, a system account or this one. */
    dictation_service_uid: z.number().int().min(0).max(4_294_967_294).optional(),
    /** Lightning Piggy: the TCP port of the page a phone opens to add a wallet (open only while that screen is). */
    piggy_pairing_port: z.number().int().min(MIN_PAIRING_PORT).max(MAX_PAIRING_PORT).default(DEFAULT_PAIRING_PORT),
    games: z
      .object({
        enabled: z.boolean().default(true),
        hidden: z.array(steamAppId).max(1000).default([]),
        /** Download missing header artwork from Steam's public image server. */
        fetchArt: z.boolean().default(true),
      })
      .strict()
      .default({ enabled: true, hidden: [], fetchArt: true }),
  })
  .strict();

export type RawConfig = z.infer<typeof ConfigSchema>;

export const MIN_TRANSCRIPT_HOURS = 1;
export const MAX_TRANSCRIPT_HOURS = 168;

/**
 * `voice_transcripts` as written in config.toml: "off", or a whole number of hours from 1 to 168.
 * Anything else is off, with a warning that never quotes the value.
 */
export function parseVoiceTranscripts(value: unknown): { hours: number | null; warning?: string } {
  if (value === undefined || value === 'off') return { hours: null };
  if (typeof value === 'number' && Number.isInteger(value) && value >= MIN_TRANSCRIPT_HOURS && value <= MAX_TRANSCRIPT_HOURS) return { hours: value };
  return { hours: null, warning: `config.toml: voice_transcripts must be "off" or a whole number of hours from ${MIN_TRANSCRIPT_HOURS} to ${MAX_TRANSCRIPT_HOURS}; transcripts are off` };
}

/** Default remote mapping; see docs/keymap.md. */
export const DEFAULT_BUTTONS: Record<GlobalAction, string> = {
  back: 'Ctrl+Alt+Shift+K',
  home: 'Ctrl+Alt+Shift+H',
  power: 'Ctrl+Alt+Shift+P',
  cameraToggle: 'Ctrl+Alt+Shift+R',
  cameraNext: 'Ctrl+Alt+Shift+G',
  cameraCorner: 'Ctrl+Alt+Shift+Y',
  blue: 'Ctrl+Alt+Shift+B',
  nodieTalk: 'Ctrl+Alt+Shift+N',
  info: 'Ctrl+Alt+Shift+I',
  menu: 'Ctrl+Alt+Shift+M',
  input: 'Ctrl+Alt+Shift+S',
  spareE: 'Ctrl+Alt+Shift+E',
};

/** A fully resolved app: catalogue defaults merged with config overrides. */
export interface ResolvedApp {
  id: string;
  name: string;
  type: AppType;
  entity?: string;
  /** Camera: the entity the home tile's live picture uses ([[cameras]] preview_entity), when set. */
  previewEntity?: string;
  /** Camera: [[cameras]] live_tile, when set (true: live home tile; false: stills only). */
  liveTile?: boolean;
  url?: string;
  userAgent?: string;
  remoteNavigation?: boolean;
  /** Search URL prefix (catalogue `search` or config `searchUrl`); the encoded query is appended. */
  searchUrl?: string;
  command?: string[];
  flatpak?: string;
  keepOnClose?: boolean;
  /** The catalogue entry it was made from (`catalogue = "…"`), when there was one: an alias of Nod.ie is still Nod.ie (assistant.ts). */
  catalogue?: string;
  /** false: left playing when another app or Home takes over. Unset or true: paused. */
  pauseWhenLeft?: boolean;
  wmClass: string;
  brand?: string;
  image?: string;
  hotkeys: Record<string, string>;
  /** "games": shown in the home screen's Games row, without a 1-9 number. */
  group?: 'games';
  /** A web game's OK button (`okKey`): "Space" turns the remote's OK into Space (resources/game-remote). */
  okKey?: OkKey;
  /** `menuHelper = false`: the games helper leaves menus alone (only okKey applies). */
  menuHelper?: boolean;
  /** The command only asks another program (the Steam client) to start the app: never signal it. */
  handOff?: boolean;
  /** Held full screen though its command has no full-screen flag (catalogue `fullscreen`). */
  fullscreen?: boolean;
  /** Local artwork file (detected Steam games, or [[apps]] art on any app). */
  art?: string;
  /** The version of the tile's picture, set when the apps are set up (tile-art.ts). */
  artVersion?: string;
  /** The full browser (tabs and address bar) rather than one site in app mode. */
  fullBrowser?: boolean;
  browser?: BrowserChoice;
}

export interface GamesConfig {
  /** Show installed Steam games in the Games row. */
  enabled: boolean;
  /** Steam app ids never to show. */
  hidden: string[];
  /** Fetch missing game artwork from Steam's public image server (only the game's Steam number is sent). */
  fetchArt: boolean;
}

export interface UiConfig {
  browser: BrowserChoice;
  theme: Theme;
  background: Background;
  /** A background that moves (Snowy night's falling snow) may do so. */
  backgroundMotion: boolean;
  /** "auto" (the primary screen) or a connector name such as "HDMI-A-1". */
  screen: string;
}

export interface Config {
  ui: UiConfig;
  apps: ResolvedApp[];
  buttons: Record<GlobalAction, string>;
  homeAssistantUrl?: string;
  games: GamesConfig;
  /** share_now_playing: keep now-playing.json (what is on screen and playing) for other programs of this login. */
  shareNowPlaying: boolean;
  /** watch_history: remember the last things played (watch-history.json), so they can be listed and reopened. */
  watchHistory: boolean;
  /** nodie_presence: tell Nod.ie when she leaves and returns to the screen (microphone and camera off while hidden). */
  nodiePresence: boolean;
  /** voice_bar: Record asks Nod.ie through Sofa's own microphone and shows the listening bar; false: Record sends her talk key as before. */
  voiceBar: boolean;
  /** voice_echo_cancel: Record uses the echo-cancelled microphone when PipeWire has one; false: the plain microphone. */
  voiceEchoCancel: boolean;
  /** wake_word: where "Hey Nodie" is listened for ("home": only on Sofa's home screen; "always": over apps too; "off": never). */
  wakeWord: 'off' | 'home' | 'always';
  /** voice_transcripts: keep what Nod.ie heard and replied for this many hours (voice-transcripts.ts); null: off. */
  voiceTranscriptHours: number | null;
  /** Why voice_transcripts was taken as off, when its value was not one it can be. */
  voiceTranscriptsWarning?: string;
  /** dictation_service_uid: the only other account whose speech service dictation will use (default: system accounts). */
  dictationServiceUid?: number;
  /** piggy_pairing_port: where Lightning Piggy's add-from-phone page listens while it is open. */
  piggyPairingPort: number;
  /** The containers status file ([containers] file), if set up. */
  containersFile?: string;
  /** The restart service's socket ([containers] restart_socket), if set up. */
  containersRestartSocket?: string;
  /** The update service's socket ([containers] update_socket), if set up. */
  containersUpdateSocket?: string;
  /**
   * Every app entry of config.toml that resolves (cameras excluded), in file order, including
   * `hidden = true` ones (which are not in `apps`), so Edit home screen can switch them back on.
   */
  configuredApps: { app: ResolvedApp; hidden: boolean }[];
  /** Catalogue entries referenced by config.toml (by `catalogue = ...`). */
  usedCatalogue: string[];
}

export class ConfigError extends Error {}

export function parseConfig(toml: string): Config {
  let data: unknown;
  try {
    data = parseToml(toml);
  } catch (e) {
    throw new ConfigError(`config.toml is not valid TOML: ${(e as Error).message}`);
  }
  const result = ConfigSchema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new ConfigError(`config.toml is invalid: ${issues}`);
  }
  return resolve(result.data);
}

type RawApp = RawConfig['apps'][number];

/** Merge one config entry with its catalogue entry. Throws ConfigError if it can't be used. */
function resolveApp(a: RawApp): ResolvedApp {
  const base = a.catalogue ? CATALOGUE[a.catalogue] : undefined;
  if (a.catalogue && !base) throw new ConfigError(`app "${a.id}": unknown catalogue entry "${a.catalogue}"`);
  const type = a.type ?? base?.type;
  if (!type) throw new ConfigError(`app "${a.id}": needs a type ("web" or "desktop") or a catalogue entry`);
  // A catalogue entry used as another kind of app (the Jellyfin desktop tile pointed at the
  // server's web page, say) keeps its name and look only: how the catalogue's kind is started,
  // found and checked for being installed does not apply to the other kind.
  const how = base && base.type === type ? base : undefined;
  const merged: ResolvedApp = {
    id: a.id,
    name: a.name ?? base?.name ?? a.id,
    type,
    url: a.url ?? how?.url,
    browser: a.browser,
    userAgent: a.userAgent ?? how?.userAgent,
    remoteNavigation: a.remoteNavigation ?? how?.remoteNavigation,
    searchUrl: a.searchUrl ?? how?.search,
    command: a.command ?? how?.command,
    flatpak: a.flatpak ?? how?.flatpak,
    keepOnClose: a.keepOnClose ?? how?.keepOnClose,
    pauseWhenLeft: a.pauseWhenLeft ?? how?.pauseWhenLeft,
    wmClass: a.wmClass ?? how?.wmClass ?? `sofa-${a.id}`,
    brand: base?.brand,
    image: base?.image,
    hotkeys: { ...how?.hotkeys, ...a.hotkeys },
  };
  if (a.catalogue) merged.catalogue = a.catalogue;
  if ((a.group ?? base?.group) === 'games') merged.group = 'games';
  if (a.art) merged.art = a.art;
  // Only a web game has the games helper that reads it; anywhere else it would do nothing.
  if (merged.group === 'games' && type === 'web') {
    if (a.okKey) merged.okKey = a.okKey;
    if (a.menuHelper === false) merged.menuHelper = false;
  }
  if (base?.fullBrowser && type === 'web') merged.fullBrowser = true;
  if (how?.fullscreen && type === 'desktop') merged.fullscreen = true;
  if (type === 'web' && !merged.url && !merged.fullBrowser) throw new ConfigError(`app "${a.id}": web apps need a url`);
  if (type === 'web' && merged.url && !isAllowedWebUrl(merged.url))
    throw new ConfigError(`app "${a.id}": url must be HTTPS or loopback/LAN HTTP`);
  if (type === 'desktop' && !merged.command) throw new ConfigError(`app "${a.id}": desktop apps need a command`);
  return merged;
}

/** A catalogue entry on its own, as if config.toml listed `catalogue = "<id>"`; null if it needs settings first (a URL). */
export function resolveCatalogueApp(id: string): ResolvedApp | null {
  if (!CATALOGUE[id] || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) return null;
  try { return resolveApp({ id, catalogue: id }); } catch { return null; }
}

function resolve(raw: RawConfig): Config {
  const seen = new Set<string>();
  const apps: ResolvedApp[] = [];
  const configuredApps: Config['configuredApps'] = [];
  for (const a of raw.apps) {
    if (seen.has(a.id)) throw new ConfigError(`config.toml: duplicate app id "${a.id}"`);
    seen.add(a.id);
    if (a.hidden) {
      // Hidden entries were never validated: one that doesn't resolve simply stays hidden.
      try { configuredApps.push({ app: resolveApp(a), hidden: true }); } catch { /* stays hidden */ }
      continue;
    }
    const merged = resolveApp(a);
    configuredApps.push({ app: merged, hidden: false });
    apps.push(merged);
  }
  const homeAssistantUrl = raw.homeAssistant?.url ?? apps.find(app => app.id === 'homeassistant')?.url;
  if (raw.cameras.length && !homeAssistantUrl) throw new ConfigError('Camera inputs need a Home Assistant URL');
  const cameraEntities = new Set<string>();
  for (const camera of raw.cameras) {
    const id = `camera-${camera.id}`;
    if (seen.has(id) || cameraEntities.has(camera.entity)) throw new ConfigError('Duplicate camera input');
    seen.add(id); cameraEntities.add(camera.entity);
    apps.push({ id, name: camera.name, type: 'camera', entity: camera.entity, ...(camera.preview_entity ? { previewEntity: camera.preview_entity } : {}), ...(camera.live_tile !== undefined ? { liveTile: camera.live_tile } : {}), wmClass: `sofa-${id}`, brand: 'camera', hotkeys: {} });
  }
  if (raw.cameras.length) {
    if (seen.has('all-cameras')) throw new ConfigError('The app id all-cameras is reserved for the camera grid');
    apps.splice(apps.length - raw.cameras.length, 0, { id: 'all-cameras', name: 'All cameras', type: 'camera', entity: 'all', wmClass: 'sofa-all-cameras', brand: 'camera', hotkeys: {} });
  }
  const usedCatalogue = [...new Set(raw.apps.flatMap((a) => (a.catalogue ? [a.catalogue] : [])))];
  const transcripts = parseVoiceTranscripts(raw.voice_transcripts);
  return { voiceTranscriptHours: transcripts.hours, ...(transcripts.warning ? { voiceTranscriptsWarning: transcripts.warning } : {}), ui: raw.ui, apps, homeAssistantUrl, buttons: { ...DEFAULT_BUTTONS, ...raw.buttons }, games: raw.games, shareNowPlaying: raw.share_now_playing, watchHistory: raw.watch_history, nodiePresence: raw.nodie_presence, voiceBar: raw.voice_bar, voiceEchoCancel: raw.voice_echo_cancel, wakeWord: raw.wake_word, dictationServiceUid: raw.dictation_service_uid, piggyPairingPort: raw.piggy_pairing_port, configuredApps, usedCatalogue, containersFile: raw.containers?.file, containersRestartSocket: raw.containers?.restart_socket, containersUpdateSocket: raw.containers?.update_socket };
}

/** Written to ~/.config/sofa-launcher/config.toml on first run (never overwritten). */
export const SEED_CONFIG = `# Sofa Launcher configuration. Tiles appear in this order (1-9 on the remote).
# Catalogue apps: netflix, prime, youtube, disney, iplayer, channel4, spotify, tidal, audible, fountain, homeassistant, jellyfin, jellyseerr, nodie, roblox, edge, docker
# Any field can be overridden; set hidden = true to hide a tile.
# Menu → Edit home screen shows or hides apps, games and cameras without editing this file:
# those choices are kept in home.json next to it, and win over hidden = true here.
# group = "games" puts an app in the Games row (no 1-9 number).
# art = "/abs/path/picture.png" gives any app's tile its own picture (PNG or JPEG), instead of its logo or name.
# Switching apps or going Home pauses the app you leave. Music (tidal, spotify) keeps playing
# instead: pauseWhenLeft = false. Set pauseWhenLeft = true on it to pause it too, or
# pauseWhenLeft = false on another app to leave that one playing.
# Roblox appears in the Games row automatically when the Sober Flatpak (org.vinegarhq.Sober) is
# installed; list it here only to change it (e.g. its place, or hidden = true):
#   [[apps]]
#   id = "roblox"
#   catalogue = "roblox"

# Sofa keeps a small file saying which app is in front and what is playing (title, artist,
# times), so the Nod.ie assistant can answer "what's this?". Only programs of this login can
# read it. To stop, uncomment this line (it must stay above the first [section]):
# share_now_playing = false
#
# Sofa also remembers the last 50 things played (app, title and time; for YouTube the video's
# id), so Nod.ie can answer "what was I watching?" and open one again. Settings → Clear watch
# history empties it. To stop, and delete what is kept, uncomment this line (above the first
# [section] too):
# watch_history = false
#
# While Nod.ie is hidden (another app or Home is in front) Sofa tells her so, and she turns
# her microphone and camera off until she is back on screen. To stop that, uncomment this
# line (above the first [section] too):
# nodie_presence = false
#
# Record talks to Nod.ie without opening her: Sofa pauses what is playing, listens on its own
# microphone only while the bar at the top of the screen says so, and she answers aloud. To go
# back to Record sending Nod.ie's own talk key, uncomment this line (above the first [section] too):
# voice_bar = false
#
# Record uses PipeWire's echo-cancelled microphone when there is one, so Nod.ie does not hear
# the TV. Settings → Microphone switches that off and on, and writes this line for you:
# voice_echo_cancel = false
#
# "Hey Nodie": with a Nod.ie that has her wake word set up, Sofa's microphone listens for her
# name while Sofa's home screen is in front ("home", the default), over apps as well ("always")
# or never ("off"), with the same microphone as Record. A small microphone dot in the top-left corner shows whenever it is listening.
# Also in Settings → Hey Nodie. It needs the voice bar above. (Above the first [section] too.)
# wake_word = "off"
#
# Keep a transcript of what Nod.ie hears and replies, for checking afterwards: stored only on
# this PC (~/.local/state/sofa-launcher/voice-transcripts.jsonl, readable by you alone) and
# deleted automatically after this many hours (1 to 168). Off by default; also in Settings →
# Hey Nodie. (Above the first [section] too.)
# voice_transcripts = 24
#
# Dictation (the keyboard's microphone) only uses the speech service on 127.0.0.1:8100 when it
# runs as you, root or a system account. If yours runs as another account, give that account's
# number (id -u NAME) here (above the first [section] too):
# dictation_service_uid = 1001
#
# Lightning Piggy adds a wallet from a phone: the TV shows a QR code, and the phone opens a page
# on this PC to paste the wallet's connection into. That page listens on this port (on the home
# network) only while the add-a-wallet screen shows the code. Allow it through a firewall (see
# the README), or change it here (1024 to 65535, above the first [section] too):
# piggy_pairing_port = 8765

[ui]
browser = "default"
# Appearance: "knowall" (luminous green) or "nodie" (Bitcoin orange).
theme = "knowall"
# Home background (Menu → Background): midnight, corner-glow, horizon-glow, brand-wash, dot-grid,
# near-black, horizon, ribbons, smoke-left, smoke-right, nebula, planet, pavement-lights,
# glove-and-hat, toe-stand, moonlit-night, stage-lean, moonwalk, or for Christmas snowy-night,
# fairy-lights or tree-glow.
background = "midnight"
# Snowy night has gently falling snow. false keeps it still.
background_motion = true
# Screen Sofa runs on: "auto" (the primary screen) or a connector name such as "HDMI-A-1"
# (Menu → Settings → Screen lists them). Unplugged, it falls back to the primary screen.
screen = "auto"

[[apps]]
id = "jellyfin"
catalogue = "jellyfin"

# Jellyseerr on this PC; change the address if it runs elsewhere on your network
[[apps]]
id = "jellyseerr"
catalogue = "jellyseerr"
url = "http://127.0.0.1:5055"

[[apps]]
id = "netflix"
catalogue = "netflix"

[[apps]]
id = "prime"
catalogue = "prime"

[[apps]]
id = "youtube"
catalogue = "youtube"

[[apps]]
id = "homeassistant"
catalogue = "homeassistant"
# Change to your Home Assistant address, e.g. http://192.168.1.50:8123 or https://ha.example.com
url = "http://homeassistant.local:8123"

[[apps]]
id = "nodie"
catalogue = "nodie"

[[apps]]
id = "audible"
catalogue = "audible"

[[apps]]
id = "fountain"
catalogue = "fountain"

[[apps]]
id = "tidal"
catalogue = "tidal"

# Installed Steam games of this login (and Roblox, if Sober is installed) appear in the Games row after the games above.
# [games]
# enabled = true          # false hides detected games (Steam and Roblox) until shown in Edit home screen
# hidden = ["552990"]     # Steam app ids to leave out (hide Roblox in Edit home screen)
# fetchArt = true         # download each game's official picture from Steam (sends only the game's Steam number)

# Lightning Piggy: read-only Lightning wallet balances for children (see README):
#   [[apps]]
#   id = "lightning-piggy"
#   catalogue = "lightning-piggy"

# The Docker tile shows container status from a read-only JSON file (see README):
#   [[apps]]
#   id = "docker"
#   catalogue = "docker"
#   [containers]
#   file = "/var/lib/docker-status/containers.json"

# Remote buttons (see docs/keymap.md). Defaults shown; uncomment to change.
[buttons]
# home = "Ctrl+Alt+Shift+H"
# power = "Ctrl+Alt+Shift+P"
`;
