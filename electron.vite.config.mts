import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';

// Main and preload only import `electron` and Node built-ins in M0, which are
// always external. Renderer has one HTML entry per window.
export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    root: resolve('src/renderer'),
    build: {
      rollupOptions: {
        input: {
          overlay: resolve('src/renderer/overlay/index.html'),
          panel: resolve('src/renderer/panel/index.html'),
        },
      },
    },
  },
});
