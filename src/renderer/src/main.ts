import { mount } from 'svelte';
import './app.css';
import Toasts from './lib/Toasts.svelte';
import MutedBadge from './lib/MutedBadge.svelte';
import MicDot from './lib/MicDot.svelte';
import { followAppearanceState } from './lib/appearance';
import { parseRoute } from './lib/route';

const { route, demo } = parseRoute(location.hash);
if (route === 'home' || route === 'panel') followAppearanceState(window.sofa, ({ theme, background }) => {
  document.documentElement.dataset.theme = theme;
  // Only the home screen paints a background; the panel window is transparent.
  if (route === 'home') document.documentElement.dataset.background = background;
});
const target = document.getElementById('app')!;
let cursorTimer: ReturnType<typeof setTimeout>;
document.addEventListener('mousemove', () => {
  document.documentElement.classList.add('mouse-active');
  clearTimeout(cursorTimer);
  cursorTimer = setTimeout(() => document.documentElement.classList.remove('mouse-active'), 3000);
});
// An app hotkey that reaches a Sofa window (Nod.ie's talk key is Ctrl+Shift+Space) is not
// an OK press: without this, Space would click whichever tile or button the mouse last
// clicked, because a clicked button keeps the keyboard focus.
document.addEventListener('keydown', (e) => {
  if (e.key === ' ' && (e.ctrlKey || e.altKey || e.shiftKey || e.metaKey)) e.preventDefault();
}, true);
document.addEventListener('keydown', () => {
  clearTimeout(cursorTimer);
  document.documentElement.classList.remove('mouse-active');
});
if (route === 'panel' || route === 'toast' || route === 'badge' || route === 'mic') document.documentElement.classList.add('transparent');

// Home, the panel and camera viewers load only their own screen's code. The toast and badge are
// imported above and mounted at once: main sends toasts as soon as the page has loaded, and a
// toast that arrived before a later import finished would be lost.
async function start(): Promise<void> {
  if (route === 'toast') mount(Toasts, { target });
  else if (route === 'badge') mount(MutedBadge, { target, props: { overlay: true } });
  else if (route === 'mic') mount(MicDot, { target });
  else if (route === 'camera') mount((await import('./lib/CameraView.svelte')).default, { target });
  else if (route === 'panel') mount((await import('./lib/Panel.svelte')).default, { target, props: { demo } });
  else mount((await import('./App.svelte')).default, { target, props: { demo } });
}
start().catch((error: unknown) => {
  console.error('Sofa could not start this screen:', error);
  // The overlays are transparent and sit over an app: only a full window says so on screen.
  if (route === 'home' || route === 'camera') {
    const message = document.createElement('p');
    message.setAttribute('role', 'alert');
    message.style.cssText = 'margin:0;padding:4rem;font-size:2rem;line-height:1.4;color:#e9edf5';
    message.textContent = 'Sofa Launcher could not start this screen. Restart Sofa Launcher; if it happens again, reinstall it.';
    target.replaceChildren(message);
  }
});
