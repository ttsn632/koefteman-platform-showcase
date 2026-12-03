// Entry of the self-service kiosk page (kiosk.html, docs/KIOSK.md). Loads only the kiosk: no admin, no kitchen app, no
// Theke, no supabase-js and no Supabase session (the kiosk calls its RPCs with the public anon key and its kiosk token).
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
// The kiosk's headings, categories and prices in the shop's narrow headline font, self-hosted (kiosk.css --ki-head).
import '@fontsource/barlow-condensed/latin-600.css';
import './ui/tokens.css';
import './ui/base.css';
import './ui/components.css';
import './counter.css';
import './customer-display.css';
import './kiosk.css';
// The product dialog and the menu cards are the shop's (KioskConfigurator, Kiosk.tsx): tokens and frame, tiles,
// progress and parts, menu cards.
import '@koefteman/shop-ui/papier.css';
import '@koefteman/shop-ui/options.css';
import '@koefteman/shop-ui/menu-dialog.css';
import '@koefteman/shop-ui/menu-card.css';
import Kiosk, { type KioskConfig } from './Kiosk';
import { readKioskConfig, writeKioskConfig } from './kioskCache';

async function fetchConfig(): Promise<KioskConfig> {
  const response = await fetch('/api/config');
  if (!response.ok) throw new Error('config');
  const body = await response.json() as { supabaseUrl?: string; supabaseAnonKey?: string };
  if (!body.supabaseUrl || !body.supabaseAnonKey) throw new Error('config');
  return { supabaseUrl: body.supabaseUrl, anonKey: body.supabaseAnonKey };
}

const root = document.getElementById('root');
const reactRoot = root ? createRoot(root) : null;
const render = (c: KioskConfig) => reactRoot?.render(<StrictMode><Kiosk config={c} /></StrictMode>);
function failed() {
  if (!root) return;
  reactRoot?.unmount();
  root.innerHTML = '<main class="ki ki-loading"><p class="ki-status">Der Kiosk konnte nicht starten. Bitte neu laden.</p></main>';
  setTimeout(() => window.location.reload(), 15000);
}

// Built in (VITE_*), else the Worker's /api/config. A kept answer (kioskCache.ts) starts the kiosk at once; the Worker's
// answer is read in the background and, when it differs, kept and taken at once.
const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
if (url && anonKey) render({ supabaseUrl: url, anonKey });
else {
  const kept = readKioskConfig();
  if (kept) render(kept);
  void fetchConfig().then(
    fresh => {
      if (kept?.supabaseUrl === fresh.supabaseUrl && kept.anonKey === fresh.anonKey) return;
      writeKioskConfig(fresh);
      render(fresh);
    },
    () => { if (!kept) failed(); },
  );
}
