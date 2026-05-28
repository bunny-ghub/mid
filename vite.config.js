import { defineConfig } from 'vite';

export default defineConfig({
  // Allow large audio files as assets
  build: {
    target: 'esnext',
    assetsInlineLimit: 0,
  },
  server: {
    port: 5173,
    open: true,
  },
  optimizeDeps: {
    include: ['@spotify/basic-pitch', '@tonejs/midi'],
  },
});
