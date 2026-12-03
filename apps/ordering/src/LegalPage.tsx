import { useEffect, useState } from 'react';
import { ShopLogo } from './ShopLogo';
import { LegalDocument, SiteFooter, StorageInfo } from './LegalViews';
import { loadLegalText, type LegalPage as LegalPageInfo, type LegalText } from './legal';
import { useShopConsent } from './ConsentViews';
import { shopConsent } from './consent';

type Tenant = { id: string; name: string };
type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; tenant: Tenant; text: LegalText | null };

// /impressum, /datenschutz, /agb, /widerruf (page set) and /cookies (page null) of the restaurant on this domain.
export default function LegalPage({ supabase, page }: { supabase: any; page: LegalPageInfo | null }) {
  const [state, setState] = useState<State>({ status: 'loading' });
  // /cookies lists the ad pixels' cookies while the restaurant uses an ad channel (docs/WERBE_TRACKING.md).
  const consent = useShopConsent();
  useEffect(() => {
    if (!supabase) { setState({ status: 'error', message: 'Die Seite ist noch nicht mit Supabase verbunden.' }); return; }
    let active = true;
    void (async () => {
      try {
        const { data: tenant, error } = await supabase.from('tenants').select('id, name').eq('domain', window.location.hostname).eq('is_active', true).maybeSingle();
        if (error) throw new Error(error.message);
        if (!tenant) throw new Error('Für diese Domain wurde kein aktives Restaurant gefunden.');
        const text = page ? await loadLegalText(supabase, tenant.id, page.type) : null;
        if (active) setState({ status: 'ready', tenant, text });
      } catch (error) {
        if (active) setState({ status: 'error', message: error instanceof Error ? error.message : 'Die Seite konnte nicht geladen werden.' });
      }
    })();
    return () => { active = false; };
  }, [supabase, page?.type]);
  useEffect(() => {
    const name = state.status === 'ready' ? state.tenant.name : '';
    const title = page ? (state.status === 'ready' && state.text ? state.text.title : page.label) : 'Cookies';
    document.title = name ? `${title} – ${name}` : title;
  }, [state, page]);

  const tenantName = state.status === 'ready' ? state.tenant.name : '';
  return <>
    <header className="site-header checkout-site-header"><a className="wordmark" href="/" aria-label="Zur Speisekarte"><ShopLogo fallbackName={tenantName}/></a></header>
    <main className="legal-shell">
      <a className="back-link" href="/">← ZUR SPEISEKARTE</a>
      {state.status === 'loading' && <p className="ordering-empty">Wird geladen …</p>}
      {state.status === 'error' && <div className="ordering-error">{state.message}</div>}
      {state.status === 'ready' && (page ? <LegalDocument page={page} text={state.text} /> : <StorageInfo tracking={consent.config} onSettings={shopConsent.openSettings} />)}
    </main>
    <SiteFooter />
  </>;
}
