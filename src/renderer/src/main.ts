import { mount } from 'svelte';
import './app.css';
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
if (route === 'panel' || route === 'toast' || route === 'badge') document.documentElement.classList.add('transparent');

// Each window loads only its own screen: the toast and badge windows are a few kilobytes, and
// the home screen's code is not parsed again for the panel or a camera window.
async function start(): Promise<void> {
  if (route === 'camera') mount((await import('./lib/CameraView.svelte')).default, { target });
  else if (route === 'badge') mount((await import('./lib/MutedBadge.svelte')).default, { target, props: { overlay: true } });
  else if (route === 'panel') mount((await import('./lib/Panel.svelte')).default, { target, props: { demo } });
  else if (route === 'toast') mount((await import('./lib/Toasts.svelte')).default, { target });
  else mount((await import('./App.svelte')).default, { target, props: { demo } });
}
void start();
