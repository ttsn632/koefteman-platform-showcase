// Entry of the TV-Speisekarte (tv.html, docs/TV_SPEISEKARTE.md). Loads only the TV page: no admin, no kitchen app, no
// supabase-js and no Supabase session (the TV calls its RPCs with the public anon key and its TV token). Built on its
// own for older TV browsers (vite.tv.config.ts).
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
// The shop's heading face (Barlow Condensed, as apps/ordering), for headings and prices at 600 only; latin only.
import '@fontsource/barlow-condensed/latin-600.css';
// The shop's look on the TV ("Papier", as the kiosk's dialog takes it from @koefteman/shop-ui), not the admin's.
import '@koefteman/shop-ui/menu-board.css';
import MenuBoard, { type BoardConfig } from './MenuBoard';
import { readBoardConfig, writeBoardConfig } from './menuBoardModel';

async function fetchConfig(): Promise<BoardConfig> {
  const response = await fetch('/api/config', { cache: 'no-store' });
  if (!response.ok) throw new Error('config');
  const body = await response.json() as { supabaseUrl?: string; supabaseAnonKey?: string };
  if (!body.supabaseUrl || !body.supabaseAnonKey) throw new Error('config');
  return { supabaseUrl: body.supabaseUrl, anonKey: body.supabaseAnonKey };
}

const root = document.getElementById('root');
const reactRoot = root ? createRoot(root) : null;
const render = (c: BoardConfig) => reactRoot?.render(<StrictMode><MenuBoard config={c} /></StrictMode>);
// Without any configuration (first start while offline): try again every 15 seconds; a TV has nobody to press reload.
function failed() {
  if (!root) return;
  reactRoot?.unmount();
  root.innerHTML = '<div class="mb-viewport"><main class="mb mb-status" style="width:100%;height:100%"><p>Die Speisekarte startet gleich …</p></main></div>';
  setTimeout(() => window.location.reload(), 15000);
}

// Built in (VITE_*), else the Worker's /api/config. A kept answer starts the TV at once (also offline); the Worker's
// answer is read in the background and, when it differs, kept and taken at once.
const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
if (url && anonKey) render({ supabaseUrl: url, anonKey });
else {
  const kept = readBoardConfig();
  if (kept) render(kept);
  void fetchConfig().then(
    fresh => {
      if (kept && kept.supabaseUrl === fresh.supabaseUrl && kept.anonKey === fresh.anonKey) return;
      writeBoardConfig(fresh);
      render(fresh);
    },
    () => { if (!kept) failed(); },
  );
}
