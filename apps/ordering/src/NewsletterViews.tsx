import { useEffect, useState, type FormEvent } from 'react';
import { ShopLogo } from './ShopLogo';
import { SiteFooter } from './LegalViews';
import { legalPage } from './legal';
import {
  CHECK_MAIL, confirmNewsletter, loadMyNewsletter, loadNewsletterSignup, newsletterToken, subscribeNewsletter, tokenMessage, unsubscribeMyNewsletter,
  unsubscribeNewsletter, type MyNewsletter, type MyNewsletterStatus, type NewsletterRoute, type NewsletterSignup, type TokenResult,
} from './newsletter';

// The consent checkbox (checkout and /newsletter): never checked in advance; the restaurant's text with the link to its
// privacy policy, which opens in a new tab so the checkout stays. The text is shown word for word as the database stores
// it with the sign-up; only its closing "Datenschutzerklärung" becomes the link.
const PRIVACY_WORD = /^(.*)(Datenschutzerklärung)(\.?)$/s;
export function NewsletterConsent({ signup, checked, disabled, onChange }: { signup: Extract<NewsletterSignup, { enabled: true }>; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  const privacy = legalPage('datenschutz');
  const parts = PRIVACY_WORD.exec(signup.consentText);
  return <label className="newsletter-consent">
    <input type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
    <span>{parts ? <>{parts[1]}<a href={privacy.path} target="_blank" rel="noopener noreferrer">{parts[2]}</a>{parts[3]}</> : signup.consentText}</span>
  </label>;
}

type Tenant = { id: string; name: string };

// Tab "Newsletter" under Mein Konto: the status of the account's own address, the sign-up with the same consent
// checkbox and double opt-in (a pending sign-up can ask for a new link, rate-limited like every sign-up), and the
// unsubscribe with one click. Shown only while the restaurant offers the newsletter (status.enabled).
export const MY_NEWSLETTER_LABELS: Record<MyNewsletterStatus, string> = {
  none: 'Nicht angemeldet', unsubscribed: 'Nicht angemeldet', pending: 'Bestätigung ausstehend', confirmed: 'Angemeldet',
};
export function NewsletterAccountPanel({ supabase, tenantId, tenantName, accessToken, status, onChange }: {
  supabase: any; tenantId: string; tenantName: string; accessToken: string; status: Extract<MyNewsletter, { enabled: true }>;
  onChange: (next: MyNewsletter) => void;
}) {
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const name = tenantName || 'dem Restaurant';
  const email = status.email;
  async function refresh() { onChange(await loadMyNewsletter(supabase, tenantId)); }
  async function subscribe(event: FormEvent) {
    event.preventDefault();
    if (!email || busy) return;
    if (!consent) { setMessage({ ok: false, text: 'Bitte bestätige, dass du den Newsletter erhalten möchtest.' }); return; }
    setBusy(true); setMessage(null);
    const result = await subscribeNewsletter(fetch, { tenantId, email, source: 'account', consentVersion: status.consentVersion, accessToken });
    if (result.ok) { setConsent(false); await refresh(); }
    setBusy(false);
    setMessage(result.ok ? { ok: true, text: CHECK_MAIL } : { ok: false, text: result.error });
  }
  async function unsubscribe() {
    if (busy) return;
    setBusy(true); setMessage(null);
    const result = await unsubscribeMyNewsletter(supabase, tenantId);
    if (result.ok) { setConsent(false); await refresh(); }
    setBusy(false);
    setMessage(result.ok ? { ok: true, text: `Du bist abgemeldet und bekommst keinen Newsletter von ${name} mehr.` } : { ok: false, text: result.error });
  }
  const text = !email ? 'Bitte bestätige zuerst die E-Mail-Adresse deines Kontos über den Link in der E-Mail, die wir dir bei der Registrierung geschickt haben.'
    : status.status === 'confirmed' ? `Du bekommst den Newsletter von ${name} an ${email}. Abmelden kannst du dich hier mit einem Klick oder über den Link in jeder E-Mail.`
    : status.status === 'pending' ? status.expired
      ? `Der Bestätigungslink an ${email} ist abgelaufen. Fordere einen neuen an; erst mit deiner Bestätigung bist du angemeldet.`
      : `Wir haben dir eine E-Mail an ${email} geschickt. Bitte bestätige deine Anmeldung über den Link darin; erst danach bist du angemeldet.`
    : `Angebote, Aktionen und Neuigkeiten von ${name} per E-Mail an ${email}. Nach der Anmeldung schicken wir dir eine E-Mail mit einem Bestätigungslink; erst danach bist du angemeldet.`;
  return <section className="account-section account-newsletter">
    <h2>NEWSLETTER</h2>
    <p className="newsletter-status">Status: <strong data-status={status.status}>{MY_NEWSLETTER_LABELS[status.status]}</strong></p>
    <p className="newsletter-text">{text}</p>
    {email && status.status !== 'confirmed' && <form className="newsletter-account-form" onSubmit={subscribe} noValidate>
      <NewsletterConsent signup={{ enabled: true, consentVersion: status.consentVersion, consentText: status.consentText }} checked={consent} disabled={busy} onChange={setConsent} />
      <div className="newsletter-actions">
        <button className="account-primary" type="submit" disabled={busy}>{busy ? 'BITTE WARTEN …' : status.status === 'pending' ? 'LINK ERNEUT SENDEN' : 'ANMELDEN'}</button>
        {status.status === 'pending' && <button className="newsletter-secondary" type="button" disabled={busy} onClick={() => void unsubscribe()}>ANMELDUNG ZURÜCKZIEHEN</button>}
      </div>
    </form>}
    {email && status.status === 'confirmed' && <div className="newsletter-actions">
      <button className="newsletter-secondary" type="button" disabled={busy} onClick={() => void unsubscribe()}>{busy ? 'BITTE WARTEN …' : 'VOM NEWSLETTER ABMELDEN'}</button>
    </div>}
    {message && <p className={message.ok ? 'newsletter-note' : 'newsletter-note newsletter-error'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}
  </section>;
}

// /newsletter: the sign-up form of the restaurant on this domain.
function NewsletterForm({ supabase }: { supabase: any }) {
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; tenant: Tenant; signup: NewsletterSignup }>({ status: 'loading' });
  const [email, setEmail] = useState('');
  const [consent, setConsent] = useState(false);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (!supabase) { setState({ status: 'error', message: 'Die Seite ist noch nicht mit Supabase verbunden.' }); return; }
    let active = true;
    void (async () => {
      const { data: tenant, error } = await supabase.from('tenants').select('id, name').eq('domain', window.location.hostname).eq('is_active', true).maybeSingle();
      if (!active) return;
      if (error || !tenant) { setState({ status: 'error', message: 'Für diese Domain wurde kein aktives Restaurant gefunden.' }); return; }
      const signup = await loadNewsletterSignup(supabase, tenant.id);
      if (active) setState({ status: 'ready', tenant, signup });
    })();
    return () => { active = false; };
  }, [supabase]);
  useEffect(() => { document.title = state.status === 'ready' ? `Newsletter – ${state.tenant.name}` : 'Newsletter'; }, [state]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (state.status !== 'ready' || !state.signup.enabled) return;
    if (!consent) { setMessage({ ok: false, text: 'Bitte bestätige, dass du den Newsletter erhalten möchtest.' }); return; }
    setSending(true); setMessage(null);
    const result = await subscribeNewsletter(fetch, { tenantId: state.tenant.id, email, source: 'shop_form', consentVersion: state.signup.consentVersion });
    setSending(false);
    setMessage(result.ok ? { ok: true, text: CHECK_MAIL } : { ok: false, text: result.error });
    if (result.ok) { setEmail(''); setConsent(false); }
  }

  if (state.status === 'loading') return <p className="ordering-empty">Wird geladen …</p>;
  if (state.status === 'error') return <div className="ordering-error">{state.message}</div>;
  if (!state.signup.enabled) return <p className="newsletter-text">{state.tenant.name} bietet gerade keinen Newsletter an.</p>;
  return <form className="newsletter-form" onSubmit={submit} noValidate>
    <p className="newsletter-text">Angebote, Aktionen und Neuigkeiten von {state.tenant.name} per E-Mail. Nach der Anmeldung schicken wir dir eine E-Mail mit einem Bestätigungslink; erst danach bist du angemeldet.</p>
    <div className="form-grid"><label className="wide"><span>E-Mail</span><input type="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" required maxLength={254} /></label></div>
    <NewsletterConsent signup={state.signup} checked={consent} disabled={sending} onChange={setConsent} />
    {message && <p className={message.ok ? 'newsletter-note' : 'newsletter-note newsletter-error'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}
    <button className="checkout-button" type="submit" disabled={sending || !email.trim()}>{sending ? 'WIRD GESENDET …' : 'ANMELDEN'}</button>
  </form>;
}

// /newsletter/bestaetigen and /newsletter/abmelden: one button, so a link preview of the mail program that opens the
// page confirms or unsubscribes nothing.
function NewsletterLink({ route }: { route: Exclude<NewsletterRoute, 'form'> }) {
  const [token] = useState(() => newsletterToken(window.location.hash, route));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TokenResult | null>(token ? null : { status: 'invalid', tenantName: null });
  useEffect(() => { document.title = route === 'confirm' ? 'Newsletter bestätigen' : 'Newsletter abmelden'; }, [route]);
  async function run() {
    if (!token) return;
    setBusy(true);
    const next = await (route === 'confirm' ? confirmNewsletter : unsubscribeNewsletter)(fetch, token);
    setBusy(false); setResult(next);
    // The token is used up (or no longer needed): it leaves the address bar and the history entry.
    if (next.status !== 'unavailable') window.history.replaceState(window.history.state, document.title, window.location.pathname);
  }
  if (result) {
    const m = tokenMessage(result);
    return <div className="newsletter-result" role="status"><h2>{m.title}</h2><p className="newsletter-text">{m.text}</p>
      {result.status === 'expired' && <a className="newsletter-link" href="/newsletter">Erneut anmelden</a>}
      {result.status === 'unavailable' && <button className="checkout-button" type="button" disabled={busy} onClick={() => void run()}>ERNEUT VERSUCHEN</button>}</div>;
  }
  return <div className="newsletter-result">
    <p className="newsletter-text">{route === 'confirm' ? 'Bitte bestätige deine Anmeldung zum Newsletter.' : 'Möchtest du dich vom Newsletter abmelden?'}</p>
    <button className="checkout-button" type="button" disabled={busy} onClick={() => void run()}>{busy ? 'BITTE WARTEN …' : route === 'confirm' ? 'ANMELDUNG BESTÄTIGEN' : 'ABMELDEN'}</button>
  </div>;
}

export default function NewsletterPage({ supabase, route }: { supabase: any; route: NewsletterRoute }) {
  return <>
    <header className="site-header checkout-site-header"><a className="wordmark" href="/" aria-label="Zur Speisekarte"><ShopLogo decorative/></a></header>
    <main className="legal-shell newsletter-shell">
      <a className="back-link" href="/">← ZUR SPEISEKARTE</a>
      <h1>Newsletter</h1>
      {route === 'form' ? <NewsletterForm supabase={supabase} /> : <NewsletterLink route={route} />}
    </main>
    <SiteFooter />
  </>;
}
