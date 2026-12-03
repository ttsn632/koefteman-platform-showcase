import { useEffect, useState } from 'react';
import { ShopLogo } from './ShopLogo';
import { SiteFooter } from './LegalViews';
import { loadLoyaltyStatus, type LoyaltyStatus } from './loyalty';
import { LoyaltyTerms } from './LoyaltyViews';

type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; name: string; loyalty: LoyaltyStatus };

// /treueprogramm: the loyalty programme's terms of the restaurant on this domain (docs/TREUEPROGRAMM.md).
export default function LoyaltyTermsPage({ supabase }: { supabase: any }) {
  const [state, setState] = useState<State>({ status: 'loading' });
  useEffect(() => {
    if (!supabase) { setState({ status: 'error', message: 'Die Seite ist noch nicht mit Supabase verbunden.' }); return; }
    let active = true;
    void (async () => {
      try {
        const { data: tenant, error } = await supabase.from('tenants').select('id, name').eq('domain', window.location.hostname).eq('is_active', true).maybeSingle();
        if (error) throw new Error(error.message);
        if (!tenant) throw new Error('Für diese Domain wurde kein aktives Restaurant gefunden.');
        const loyalty = await loadLoyaltyStatus(supabase, tenant.id);
        if (!loyalty) throw new Error('Das Treueprogramm konnte nicht geladen werden.');
        if (active) setState({ status: 'ready', name: tenant.name, loyalty });
      } catch (error) {
        if (active) setState({ status: 'error', message: error instanceof Error ? error.message : 'Die Seite konnte nicht geladen werden.' });
      }
    })();
    return () => { active = false; };
  }, [supabase]);
  const name = state.status === 'ready' ? state.name : '';
  useEffect(() => { document.title = name ? `Treueprogramm – ${name}` : 'Treueprogramm'; }, [name]);

  return <>
    <header className="site-header checkout-site-header"><a className="wordmark" href="/" aria-label="Zur Speisekarte"><ShopLogo fallbackName={name}/></a></header>
    <main className="legal-shell">
      <a className="back-link" href="/">← ZUR SPEISEKARTE</a>
      {state.status === 'loading' && <p className="ordering-empty">Wird geladen …</p>}
      {state.status === 'error' && <div className="ordering-error">{state.message}</div>}
      {state.status === 'ready' && <LoyaltyTerms status={state.loyalty} />}
    </main>
    <SiteFooter />
  </>;
}
