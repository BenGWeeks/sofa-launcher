/** HTTP stays on literal loopback/private IPv4 or local DNS names, without URL normalization aliases. */
export function isAllowedWebUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:') return true;
    if (url.protocol !== 'http:' || url.username || url.password) return false;
    const host = /^http:\/\/([^/:?#@\\]+)(?::[0-9]+)?(?:[/?#]|$)/.exec(value)?.[1];
    if (!host || host !== url.hostname) return false;
    if (host === 'localhost' || host === '127.0.0.1') return true;
    if (/^(?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){3}$/.test(host)) {
      const octets = host.split('.').map(Number);
      if (octets.some((n) => n > 255)) return false;
      return octets[0] === 10 || (octets[0] === 172 && octets[1]! >= 16 && octets[1]! <= 31) || (octets[0] === 192 && octets[1] === 168);
    }
    return host.split('.').every((label) => /^[a-z0-9-]{1,63}$/.test(label)) &&
      /\.(?:local|lan|home\.arpa|internal)$/.test(host);
  } catch {
    return false;
  }
}

/** The only places a YouTube video address is believed to come from. */
const YOUTUBE_ORIGINS = new Set(['https://www.youtube.com', 'https://youtube.com', 'https://m.youtube.com', 'https://youtu.be']);
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

export const isYoutubeId = (value: unknown): value is string => typeof value === 'string' && YOUTUBE_ID.test(value);

/**
 * The video id in a YouTube address (watch?v=, /tv#/watch?v=, youtu.be/<id>, /shorts/<id>), or
 * null. Only the id ever leaves this function: the address itself is never kept.
 */
export function youtubeVideoId(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (!YOUTUBE_ORIGINS.has(url.origin) || url.username || url.password) return null;
  let id: string | null = null;
  if (url.origin === 'https://youtu.be') id = /^\/([^/]+)\/?$/.exec(url.pathname)?.[1] ?? null;
  else if (url.pathname === '/watch') id = url.searchParams.get('v');
  else if (/^\/tv\/?$/.test(url.pathname) && url.hash.startsWith('#/watch?')) id = new URLSearchParams(url.hash.slice('#/watch?'.length)).get('v');
  else id = /^\/shorts\/([^/]+)\/?$/.exec(url.pathname)?.[1] ?? null;
  return isYoutubeId(id) ? id : null;
}

/** YouTube's TV page on that video: made here from a checked id, never from an address someone sent. */
export function youtubeTvWatchUrl(id: string): string | null {
  return isYoutubeId(id) ? `https://www.youtube.com/tv#/watch?v=${id}` : null;
}

/** A web app showing YouTube's TV page (the YouTube tile). */
export function isYoutubeTv(appUrl: string | undefined): boolean {
  if (!appUrl) return false;
  try {
    const url = new URL(appUrl);
    return url.origin === 'https://www.youtube.com' && /^\/tv(?:\/|$)/.test(url.pathname);
  } catch { return false; }
}
