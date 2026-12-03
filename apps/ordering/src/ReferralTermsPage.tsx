import { useEffect, useState } from 'react';
import { ShopLogo } from './ShopLogo';
import { SiteFooter } from './LegalViews';
import { loadMyReferral, providerOf, referralTerms, type MyReferral, type TermsProvider } from './referral';

type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; name: string; currency: string; provider: TermsProvider; info: MyReferral };

// /freunde-werben-bedingungen: the terms of "Freunde werben" of the business on this domain (docs/EMPFEHLUNGEN.md),
// written from its settings. Their own page, not part of the AGB or the Datenschutzerklärung (the business's
// legal-text provider feeds those). While the program is off only a short note.
export default function ReferralTermsPage({ supabase }: { supabase: any }) {
  const [state, setState] = useState<State>({ status: 'loading' });
  useEffect(() => {
    if (!supabase) { setState({ status: 'error', message: 'Die Seite ist noch nicht mit Supabase verbunden.' }); return; }
    let active = true;
    void (async () => {
      try {
        const { data: tenant, error } = await supabase.from('tenants').select('id, name, currency, address_line1, postal_code, city')
          .eq('domain', window.location.hostname).eq('is_active', true).maybeSingle();
        if (error) throw new Error(error.message);
        if (!tenant) throw new Error('Für diese Domain wurde kein aktives Restaurant gefunden.');
        const info = await loadMyReferral(supabase, tenant.id, localStorage, false);
        if (!info) throw new Error('Freunde werben konnte nicht geladen werden.');
        if (active) setState({ status: 'ready', name: tenant.name, currency: tenant.currency || 'EUR', provider: providerOf(tenant), info });
      } catch (error) {
        if (active) setState({ status: 'error', message: error instanceof Error ? error.message : 'Die Seite konnte nicht geladen werden.' });
      }
    })();
    return () => { active = false; };
  }, [supabase]);
  const name = state.status === 'ready' ? state.name : '';
  useEffect(() => { document.title = name ? `Freunde werben – ${name}` : 'Freunde werben'; }, [name]);

  return <>
    <header className="site-header checkout-site-header"><a className="wordmark" href="/" aria-label="Zur Speisekarte"><ShopLogo fallbackName={name}/></a></header>
    <main className="legal-shell">
      <a className="back-link" href="/">← ZUR SPEISEKARTE</a>
      {state.status === 'loading' && <p className="ordering-empty">Wird geladen …</p>}
      {state.status === 'error' && <div className="ordering-error">{state.message}</div>}
      {state.status === 'ready' && <ReferralTerms state={state} />}
    </main>
    <SiteFooter referral={state.status === 'ready' && state.info.enabled} />
  </>;
}

export function ReferralTerms({ state }: { state: Extract<State, { status: 'ready' }> }) {
  if (!state.info.enabled) return <article className="legal-document referral-terms">
    <p className="eyebrow">FREUNDE WERBEN</p><h1>Freunde werben</h1>
    <div className="legal-body"><p>Freunde werben ist gerade nicht aktiv.</p></div>
  </article>;
  const money = (cents: number) => new Intl.NumberFormat('de-DE', { style: 'currency', currency: state.currency }).format(cents / 100);
  const host = window.location.hostname.replace(/^www\./, '');
  const terms = referralTerms(state.info, { name: state.name, host }, state.provider, money);
  const provider = terms[terms.length - 1].startsWith('Anbieter:') ? terms.pop() : null;
  return <article className="legal-document referral-terms">
    <p className="eyebrow">FREUNDE WERBEN</p><h1>Teilnahmebedingungen „Freunde werben“</h1>
    <div className="legal-body"><ol>{terms.map((term, index) => <li key={index}>{term}</li>)}</ol>{provider && <p>{provider}</p>}</div>
  </article>;
}
