import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { productionCsp } from './scripts/production-csp';

export default defineConfig({
  main: { resolve: { alias: { '@shared': resolve('src/shared') } } },
  preload: {
    resolve: { alias: { '@shared': resolve('src/shared') } },
    // Two preloads: the full API for the launcher + panel, a toast-only one for the toast window.
    build: { rolldownOptions: { input: { index: resolve('src/preload/index.ts'), toast: resolve('src/preload/toast.ts'), camera: resolve('src/preload/camera.ts') } } },
  },
  renderer: {
    resolve: { alias: { '@shared': resolve('src/shared') } },
    // A built page may not reach the dev server's socket (index.html allows it for `npm run dev`).
    plugins: [svelte(), productionCsp()],
  },
});
