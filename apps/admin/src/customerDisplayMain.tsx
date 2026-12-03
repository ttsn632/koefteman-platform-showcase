// Entry of the Kundendisplay page (kundendisplay.html, docs/KUNDENDISPLAY.md). Loads only the display: no admin, no
// kitchen app, no Supabase session (the display calls its RPCs with the public anon key).
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import './ui/tokens.css';
import './customer-display.css';
import CustomerDisplay, { type DisplayConfig } from './CustomerDisplay';

async function config(): Promise<DisplayConfig> {
  const url = import.meta.env.VITE_SUPABASE_URL;
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
  if (url && anonKey) return { supabaseUrl: url, anonKey };
  const response = await fetch('/api/config');
  if (!response.ok) throw new Error('config');
  const body = await response.json() as { supabaseUrl?: string; supabaseAnonKey?: string };
  if (!body.supabaseUrl || !body.supabaseAnonKey) throw new Error('config');
  return { supabaseUrl: body.supabaseUrl, anonKey: body.supabaseAnonKey };
}

const root = document.getElementById('root');
void config().then(
  c => { if (root) createRoot(root).render(<StrictMode><CustomerDisplay config={c} /></StrictMode>); },
  () => {
    if (!root) return;
    root.innerHTML = '<main class="cd cd-idle"><p class="cd-status">Das Display konnte nicht starten. Bitte neu laden.</p></main>';
    setTimeout(() => window.location.reload(), 15000);
  },
);
