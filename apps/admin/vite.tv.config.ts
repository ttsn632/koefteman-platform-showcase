import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The TV-Speisekarte (tv.html, docs/TV_SPEISEKARTE.md) as a second build into the same dist/ (after vite.config.ts, which
// empties it): TV browsers are often years behind (Samsung Tizen, LG webOS, older Fire TV Silk), so this page alone is
// compiled down to what Chrome 64 and Safari 12 understand (ES modules, no optional chaining, no nullish coalescing, no
// class fields). Its own hashed files under assets/; the rest of the admin keeps the default target.
export const TV_BUILD_TARGET = ['es2018', 'chrome64', 'safari12', 'firefox67', 'edge79'];

export default defineConfig({
  plugins: [react()],
  build: {
    emptyOutDir: false,
    copyPublicDir: false,
    target: TV_BUILD_TARGET,
    cssTarget: ['chrome64', 'safari12'],
    // No modulepreload polyfill: one entry, its chunks load in order.
    modulePreload: { polyfill: false },
    rollupOptions: {
      input: { tv: fileURLToPath(new URL('./tv.html', import.meta.url)) },
      output: { entryFileNames: 'assets/tv-[hash].js', chunkFileNames: 'assets/tv-[name]-[hash].js', assetFileNames: 'assets/tv-[name]-[hash][extname]' },
    },
  },
});
