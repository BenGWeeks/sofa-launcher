/**
 * The renderer's Content-Security-Policy lets the page reach `ws://localhost:*` so that
 * `npm run dev` can reload it. A built launcher has no such need: the build takes it out.
 */
import type { Plugin } from 'vite';

/** What only development needs in index.html's policy. */
export const DEV_ONLY_CSP = /\s+wss?:\/\/localhost(:[^\s;"']*)?(?=[\s;"'])/g;

export function stripDevCsp(html: string): string {
  return html.replace(DEV_ONLY_CSP, '');
}

export function productionCsp(): Plugin {
  return {
    name: 'sofa:production-csp',
    apply: 'build',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        const out = stripDevCsp(html);
        // Fail the build rather than ship a page that may still open sockets.
        if (/wss?:/.test(out)) throw new Error('index.html still allows a WebSocket source after the development one was removed');
        return out;
      },
    },
  };
}
