import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createSupabaseClient } from '@koefteman/database';
import { readRecoveryReturn } from '@koefteman/database/password-recovery';
// Fonts ship with the app (self-hosted, subsets load on demand); no request to a font CDN. Inter for the kitchen host,
// Geist and Instrument Serif (page headings) for the admin's theme (ui/admin-tokens.css).
import '@fontsource-variable/inter';
import '@fontsource-variable/geist';
import '@fontsource/instrument-serif/latin-400.css';
// Design system first (tokens, the admin's theme over them, element defaults, components, shell), then the page
// styles built on it.
import './ui/tokens.css';
import './ui/admin-tokens.css';
import './ui/base.css';
import './ui/components.css';
import './ui/shell.css';
import './ui/agent.css';
import './ui/agent-answer.css';
import './styles.css';
import './settings.css';
import './operations.css';
import './counter.css';
import './overview.css';
import './home.css';
import './platform.css';
import './food-info.css';
import './documents.css';
import './option-groups.css';
import './menus.css';
import './photos.css';
import './agents.css';
import './notifications.css';
import './haccp.css';
import './timeclock.css';
import './customer-display-pairing.css';
import './flyers.css';
import './usta-mail.css';
import { applyPageTheme } from './useTheme';

// The kitchen host and the Usta app stay light; the admin starts with the last theme chosen in this browser (App
// applies the signed-in person's own choice).
applyPageTheme();

type PublicConfig = {
  supabaseUrl?: string;
  supabaseAnonKey?: string;
};

const rootElement = document.getElementById('root');
export let supabase: ReturnType<typeof createSupabaseClient> | null = null;
// Read before the Supabase client takes the recovery session out of the URL.
export const initialRecovery = readRecoveryReturn(window.location);

function showBootError(error: unknown) {
  console.error('Admin konnte nicht gestartet werden:', error);
  if (!rootElement) return;
  rootElement.innerHTML = `
    <main class="shell">
      <section class="card">
        <span class="eyebrow">Admin</span>
        <h1>Admin konnte nicht geladen werden.</h1>
        <p>Die Anwendung ist erreichbar, beim Start ist aber ein Fehler aufgetreten. Bitte lade die Seite neu. Wenn die Meldung bleibt, prüfen wir den Fehler direkt.</p>
        <button type="button" onclick="window.location.reload()">Neu laden</button>
      </section>
    </main>
  `;
}

async function boot() {
  if (!rootElement) throw new Error('Root-Element fehlt.');

  const buildUrl = import.meta.env.VITE_SUPABASE_URL;
  const buildAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

  let url = buildUrl;
  let anonKey = buildAnonKey;

  if (!url || !anonKey) {
    const response = await fetch('/api/config');
    if (!response.ok) throw new Error('Cloudflare-Konfiguration konnte nicht geladen werden.');
    const config = await response.json() as PublicConfig;
    url = config.supabaseUrl;
    anonKey = config.supabaseAnonKey;
  }

  if (!url || !anonKey) throw new Error('Supabase-Konfiguration fehlt.');
  supabase = createSupabaseClient(url, anonKey);

  // kueche.html (the kitchen host, docs/KUECHE_SUBDOMAIN.md) loads the kitchen board only, never the admin; usta.html
  // (the owner's phone app, docs/USTA_APP.md) only the app "Usta".
  const app = document.documentElement.dataset.app;
  const { default: App } = app === 'kitchen' ? await import('./KitchenApp') : app === 'usta' ? await import('./UstaApp') : await import('./App');
  createRoot(rootElement).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void boot().catch(showBootError);
