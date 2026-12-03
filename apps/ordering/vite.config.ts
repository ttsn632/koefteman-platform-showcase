import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Three pages: the shop (index.html, the SPA fallback for every path), the raffle's light page gewinnspiel.html, which
// the static assets serve for /gewinnspiel (docs/GEWINNSPIEL.md), and the digital receipt beleg.html for /beleg
// (docs/KUNDENDISPLAY.md "Digitaler Bon").
export default defineConfig({
  plugins: [react()],
  build: { rollupOptions: { input: { main: 'index.html', gewinnspiel: 'gewinnspiel.html', beleg: 'beleg.html' } } },
});
