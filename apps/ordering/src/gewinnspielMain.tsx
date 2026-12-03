import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { SupabaseClient } from '@supabase/supabase-js';
import GewinnspielPage, { afterFirstScreen } from './GewinnspielPage';
import { loadShopConfig } from './shopConfig';
import { tenantAwareFetch, tenantSlug } from './tenantFetch';
// Fonts and styles of the flyer pages only (main.tsx loads the whole shop's).
import '@fontsource-variable/inter';
import '@fontsource/anton/latin-400.css';
import './legal.css';
import './styles.css';
import './raffle.css';
import './schueler.css';

// koefteman.de/gewinnspiel's own light entry (gewinnspiel.html, docs/GEWINNSPIEL.md): the page of the ads renders at
// once, without the shop's code, its brand bootstrap or its consent banner, so the first screen is quick on a phone.
// Nothing for tracking is loaded here: no pixel, no consent bootstrap. The Supabase client follows as soon as the
// configuration is known (baked into the build or from the Worker's /api/config); until then the sign-up shows
// "Wird geladen". Other spellings of the path (/Gewinnspiel) still reach the page through the shop (main.tsx).
function Root() {
  const [supabase, setSupabase] = useState<SupabaseClient | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    // The client library loads once the first screen is there (pictures and fonts), so it never competes with it.
    void afterFirstScreen().then(() => Promise.all([loadShopConfig({ VITE_SUPABASE_URL: import.meta.env.VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY: import.meta.env.VITE_SUPABASE_ANON_KEY,
      VITE_AUTH_OAUTH_PROVIDERS: import.meta.env.VITE_AUTH_OAUTH_PROVIDERS }, input => fetch(input)), import('@supabase/supabase-js')])
      .then(([{ url, anonKey }, { createClient }]) => {
        if (live) setSupabase(url && anonKey ? createClient(url, anonKey, { global: tenantSlug ? { fetch: tenantAwareFetch } : undefined }) : null);
      }), () => { if (live) setSupabase(null); });
    return () => { live = false; };
  }, []);
  return <GewinnspielPage supabase={supabase}/>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><Root/></StrictMode>);
