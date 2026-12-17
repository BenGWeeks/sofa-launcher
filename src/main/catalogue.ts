/**
 * Built-in app catalogue. Config entries reference these by `catalogue = "<id>"`
 * and may override any field. User-specific values (e.g. a Home Assistant URL)
 * are deliberately absent here and come from config.
 */
export interface CatalogueEntry {
  name: string;
  type: 'web' | 'desktop' | 'containers' | 'piggy';
  url?: string;
  command?: string[];
  flatpak?: string;
  keepOnClose?: boolean;
  /** false: keeps playing when you switch to another app or go Home (music). Unset means true: it is paused. */
  pauseWhenLeft?: boolean;
  wmClass?: string;
  userAgent?: string;
  remoteNavigation?: boolean;
  /** URL prefix for a search; the encoded text is appended (`sofa-launcher open <id> --search`). */
  search?: string;
  brand?: string;
  image?: string;
  hotkeys?: Record<string, string>;
  /** "games": the Games row on the home screen. */
  group?: 'games';
  /** Opens the whole browser (tabs, address bar) instead of one site in app mode. */
  fullBrowser?: boolean;
  /** A desktop app with no full-screen flag that Sofa still holds full screen (Sober). */
  fullscreen?: boolean;
}

/** A TV user agent so youtube.com/tv serves the 10-foot UI. */
export const YOUTUBE_TV_UA =
  'Mozilla/5.0 (Linux; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36';

export const CATALOGUE: Record<string, CatalogueEntry> = {
  netflix: {
    name: 'Netflix', type: 'web', url: 'https://www.netflix.com/browse', remoteNavigation: true,
    search: 'https://www.netflix.com/search?q=', brand: 'netflix',
    // pause: Sofa's extension (remote.js) pauses the page; Netflix ignores the MPRIS pause.
    // resume: the extension plays again only what its own pause stopped (see media-hold.ts).
    hotkeys: { subtitles: 'ctrl+shift+F9', pause: 'ctrl+shift+F7', resume: 'ctrl+shift+F6' },
  },
  prime: {
    name: 'Prime Video', type: 'web', url: 'https://www.primevideo.com/', remoteNavigation: true,
    search: 'https://www.primevideo.com/search?phrase=', brand: 'prime',
    hotkeys: { subtitles: 'c', pause: 'ctrl+shift+F7', resume: 'ctrl+shift+F6' },
  },
  youtube: {
    name: 'YouTube',
    type: 'web',
    url: 'https://www.youtube.com/tv',
    userAgent: YOUTUBE_TV_UA,
    search: 'https://www.youtube.com/tv#/search?q=',
    brand: 'youtube',
    hotkeys: { subtitles: 'c' },
  },
  disney: { name: 'Disney+', type: 'web', url: 'https://www.disneyplus.com/', brand: 'disney' },
  iplayer: { name: 'BBC iPlayer', type: 'web', url: 'https://www.bbc.co.uk/iplayer', brand: 'iplayer' },
  // No `search`: channel4.com has no results page to link to (its header search jumps straight to a programme).
  channel4: { name: 'Channel 4', type: 'web', url: 'https://www.channel4.com/', brand: 'channel4' },
  // Music keeps playing behind other apps and Home (pauseWhenLeft); films and spoken word pause.
  spotify: { name: 'Spotify', type: 'web', url: 'https://open.spotify.com/', brand: 'spotify', pauseWhenLeft: false },
  tidal: { name: 'TIDAL', type: 'web', url: 'https://listen.tidal.com/', brand: 'tidal', remoteNavigation: true, pauseWhenLeft: false },
  audible: { name: 'Audible', type: 'web', url: 'https://www.audible.co.uk/library', brand: 'audible', remoteNavigation: true },
  fountain: { name: 'Fountain', type: 'web', url: 'https://fountain.fm/feed', brand: 'fountain', remoteNavigation: true },
  homeassistant: { name: 'Home Assistant', type: 'web', brand: 'homeassistant' },
  // Self-hosted animal cameras: the instance URL is supplied in the user's config.
  // Its TV view handles directional keys itself, so generic browser navigation stays off.
  niblie: { name: 'Niblie', type: 'web', image: 'niblie', remoteNavigation: false },
  jellyfin: {
    name: 'Jellyfin',
    type: 'desktop',
    command: [
      'flatpak', 'run', '--branch=stable', '--arch=x86_64',
      '--command=jellyfin-desktop', 'org.jellyfin.JellyfinDesktop', '--tv', '--fullscreen',
    ],
    flatpak: 'org.jellyfin.JellyfinDesktop',
    wmClass: 'jellyfin-desktop',
    brand: 'jellyfin',
    hotkeys: { subtitles: 's' },
  },
  jellyseerr: { name: 'Jellyseerr', type: 'web', brand: 'jellyseerr' },
  // General browsing: the full browser in its own Sofa profile, starting on the browser's new-tab page.
  edge: { name: 'Microsoft Edge', type: 'web', fullBrowser: true, brand: 'edge' },
  roblox: {
    // Roblox runs on Linux through the Sober Flatpak.
    name: 'Roblox',
    type: 'desktop',
    command: ['flatpak', 'run', 'org.vinegarhq.Sober'],
    flatpak: 'org.vinegarhq.Sober',
    // WM_CLASS is "sober", "org.vinegarhq.Sober": Sofa matches the class (second) part, so the
    // instance name "sober" never finds the window (no full screen, Exit can't close it).
    wmClass: 'org.vinegarhq.Sober',
    // Sober has no full-screen flag and opens maximised under the taskbar: Sofa holds it full screen.
    fullscreen: true,
    brand: 'roblox',
    group: 'games',
  },
  // The launcher's own containers view; needs a [containers] table in config.toml.
  docker: { name: 'Docker', type: 'containers', brand: 'docker' },
  // The launcher's own read-only Lightning Piggy view (Nostr Wallet Connect balances).
  'lightning-piggy': { name: 'Lightning Piggy', type: 'piggy', image: 'lightning-piggy' },
  nodie: {
    name: 'Nodie',
    type: 'desktop',
    command: ['~/.local/bin/nodie-desktop', '--tv'],
    wmClass: 'nodie',
    image: 'nodie',
    hotkeys: { talk: 'ctrl+shift+space', camera: 'ctrl+shift+c', mic: 'ctrl+shift+m', speaker: 'ctrl+shift+s' },
  },
};
