import { useEffect, useState, type FormEvent } from 'react';
import { ShopLogo } from './ShopLogo';
import { SiteFooter } from './LegalViews';
import {
  AGE_14_15_TEXT, AGE_CONSENT_LABEL, AGE_INVALID_TEXT, AGE_MAX, AGE_MIN, AGE_QUESTION, UNDER_14_TEXT, ageBandOf, ageYearsProblem,
  confirmGuardian, guardianConfirmText, guardianToken, parseAgeYears, requestGuardianMail, setMyAge, type AccountStatus,
  type GuardianConfirmResult,
} from './guardian';

// The age in years as a number field (whole years, 10 to 110; no birth date). docs/KUNDENKONTO_ALTER.md.
export function AgeYearsInput({ value, onChange, id, disabled, className }: {
  value: string; onChange: (value: string) => void; id: string; disabled?: boolean; className?: string;
}) {
  return <input id={id} className={className} type="number" inputMode="numeric" min={AGE_MIN} max={AGE_MAX} step={1} autoComplete="off"
    value={value} disabled={disabled} required onChange={e => onChange(e.target.value.replace(/[^0-9]/g, '').slice(0, 3))}/>;
}

// The age and the checkbox of the shop's sign-up forms (Mein Konto, checkout).
export function SignupAgeFields({ age, onAge, consent, onConsent, idPrefix }: {
  age: string; onAge: (age: string) => void; consent: boolean; onConsent: (consent: boolean) => void; idPrefix: string;
}) {
  const band = ageBandOf(age);
  const invalid = age.trim() !== '' && !band;
  return <div className="signup-age">
    <label><span>{AGE_QUESTION} <em>(in Jahren)</em></span><AgeYearsInput id={`${idPrefix}-age`} value={age} onChange={onAge}/></label>
    {invalid && <p className="signup-age-note" role="alert">{AGE_INVALID_TEXT}</p>}
    {band === 'under_14' && <p className="signup-age-note" role="alert">{UNDER_14_TEXT}</p>}
    {band === '14_15' && <p className="signup-age-note">{AGE_14_15_TEXT}</p>}
    {band !== 'under_14' && <label className="signup-age-consent"><input type="checkbox" checked={consent} onChange={e => onConsent(e.target.checked)}/><span>{AGE_CONSENT_LABEL}</span></label>}
  </div>;
}

// Name and e-mail of the parent or guardian (14/15 on Mein Konto, under 18 on /schueler).
export function GuardianFields({ name, email, onName, onEmail, idPrefix, disabled }: {
  name: string; email: string; onName: (value: string) => void; onEmail: (value: string) => void; idPrefix: string; disabled?: boolean;
}) {
  return <fieldset className="guardian-fields" disabled={disabled}>
    <legend>Deine Eltern</legend>
    <p>Wir schicken ihnen eine E-Mail mit einem Link zum Bestätigen.</p>
    <label htmlFor={`${idPrefix}-guardian-name`}>Name von Mutter, Vater oder Erziehungsberechtigten</label>
    <input id={`${idPrefix}-guardian-name`} autoComplete="off" maxLength={120} value={name} onChange={e => onName(e.target.value)} required/>
    <label htmlFor={`${idPrefix}-guardian-email`}>Ihre E-Mail-Adresse</label>
    <input id={`${idPrefix}-guardian-email`} type="email" autoComplete="off" maxLength={254} value={email} onChange={e => onEmail(e.target.value)} required/>
  </fieldset>;
}

// Mein Konto while the account is not active (docs/KUNDENKONTO_ALTER.md): the age step instead of orders and data.
// Undeclared: give the age (14/15 with the guardian, 16+ active at once). Waiting: the guardian's address, send the link
// again or correct it (and the age within 14/15).
export function AccountAgeStep({ supabase, tenantId, accessToken, status, onChange }: {
  supabase: any; tenantId: string; accessToken: string; status: AccountStatus; onChange: (status: AccountStatus) => void;
}) {
  const fixed14 = status.ageGroup === '14_15';
  const [age, setAge] = useState(status.ageYears !== null ? String(status.ageYears) : '');
  const band = fixed14 ? '14_15' : ageBandOf(age);
  const [consent, setConsent] = useState(false);
  const [editing, setEditing] = useState(!status.guardian);
  const [guardianName, setGuardianName] = useState(status.guardian?.name ?? '');
  const [guardianEmail, setGuardianEmail] = useState(status.guardian?.email ?? '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function send() {
    const mail = await requestGuardianMail(fetch, tenantId, accessToken);
    setMessage(mail.ok ? { ok: true, text: 'Wir haben deinen Eltern eine E-Mail geschickt. Sobald sie bestätigen, ist dein Konto aktiv.' } : { ok: false, text: mail.error });
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    const problem = ageYearsProblem(age);
    if (problem) { setMessage({ ok: false, text: problem }); return; }
    if (!consent && !fixed14) { setMessage({ ok: false, text: `Bitte bestätige: ${AGE_CONSENT_LABEL}` }); return; }
    setBusy(true); setMessage(null);
    const result = await setMyAge(supabase, tenantId, parseAgeYears(age)!, guardianName, guardianEmail);
    if (!result.ok) { setBusy(false); setMessage({ ok: false, text: result.error }); return; }
    onChange(result.status);
    if (result.status.ageCheck === 'awaiting_guardian') { setEditing(false); await send(); }
    setBusy(false);
  }
  async function resend() { setBusy(true); setMessage(null); await send(); setBusy(false); }

  const waiting = status.ageCheck === 'awaiting_guardian' && status.guardian && !editing;
  return <section className="account-section account-age">
    <h2>NOCH EIN SCHRITT</h2>
    {waiting ? <>
      <p>Dein Konto wird aktiv, sobald deine Eltern bestätigen.</p>
      <p>{status.guardian!.requestedAt ? 'Wir haben eine E-Mail geschickt an' : 'Tippe auf „Link senden“, dann schicken wir eine E-Mail an'} <strong>{status.guardian!.email}</strong>.</p>
      {status.guardian!.linkExpired && <p className="form-message">Der Link ist abgelaufen. Schick einen neuen.</p>}
      <div className="account-age-actions">
        <button className="account-primary" type="button" disabled={busy} onClick={() => void resend()}>{status.guardian!.requestedAt ? 'LINK ERNEUT SENDEN' : 'LINK SENDEN'}</button>
        <button className="text-button" type="button" disabled={busy} onClick={() => { setEditing(true); setMessage(null); }}>Andere E-Mail-Adresse angeben</button>
      </div>
    </> : <form className="account-form" onSubmit={submit} noValidate>
      {fixed14 ? <>
        <p>Du hast angegeben, dass du 14 oder 15 bist. {AGE_14_15_TEXT}</p>
        <label>{AGE_QUESTION} (14 oder 15)<AgeYearsInput id="account-age-age" value={age} onChange={setAge} disabled={busy}/></label>
      </> : <>
        <p>Bevor du mit deinem Konto bestellen kannst, sag uns kurz, wie alt du bist. Ein Geburtsdatum brauchen wir nicht.</p>
        <SignupAgeFields age={age} onAge={setAge} consent={consent} onConsent={setConsent} idPrefix="account-age"/>
      </>}
      {band === '14_15' && <GuardianFields name={guardianName} email={guardianEmail} onName={setGuardianName} onEmail={setGuardianEmail} idPrefix="account-age" disabled={busy}/>}
      <button className="account-primary" type="submit" disabled={busy || band === 'under_14'}>{busy ? 'BITTE WARTEN …' : band === '14_15' && !status.guardian?.accountConfirmedAt ? 'ELTERN-E-MAIL SENDEN' : 'WEITER'}</button>
    </form>}
    {message && <p className={message.ok ? 'form-message' : 'form-message form-error'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}
  </section>;
}

// Mein Konto → Daten of an active account in a restaurant with the age rule: add or correct the age (set_my_age_v1).
// The group follows with the same rules: from 18 the raffle counts automatically, 16/17 and 14/15 take part only with a
// parent at the food truck; 14/15 also waits for the guardian's e-mail confirmation unless a guardian already confirmed.
export function AccountAgeSection({ supabase, tenantId, accessToken, status, onChange }: {
  supabase: any; tenantId: string; accessToken: string; status: AccountStatus; onChange: (status: AccountStatus) => void;
}) {
  const [age, setAge] = useState(status.ageYears !== null ? String(status.ageYears) : '');
  const [guardianName, setGuardianName] = useState(status.guardian?.name ?? '');
  const [guardianEmail, setGuardianEmail] = useState(status.guardian?.email ?? '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const band = ageBandOf(age);
  const asksGuardian = band === '14_15' && !status.guardian?.accountConfirmedAt;
  const current = status.ageYears !== null ? `${status.ageYears} Jahre` : status.ageGroup === '14_15' ? '14 oder 15'
    : status.ageGroup === '16_17' ? '16 oder 17' : status.ageGroup === '18_plus' ? '18 oder älter' : status.ageGroup === '16_plus' ? '16 oder älter' : 'noch nicht angegeben';
  async function submit(event: FormEvent) {
    event.preventDefault();
    const problem = ageYearsProblem(age);
    if (problem) { setMessage({ ok: false, text: problem }); return; }
    setBusy(true); setMessage(null);
    const result = await setMyAge(supabase, tenantId, parseAgeYears(age)!, asksGuardian ? guardianName : '', asksGuardian ? guardianEmail : '');
    if (!result.ok) { setBusy(false); setMessage({ ok: false, text: result.error }); return; }
    // Now 14/15 without a confirmed guardian: the account waits, and the guardian gets the link right away.
    if (result.status.ageCheck === 'awaiting_guardian') await requestGuardianMail(fetch, tenantId, accessToken);
    setBusy(false);
    setMessage({ ok: true, text: 'Dein Alter ist gespeichert.' });
    onChange(result.status);
  }
  return <section className="account-section account-age">
    <h2>DEIN ALTER</h2>
    <p>Gespeichert: <strong>{current}</strong>. Stimmt das nicht mehr, trag hier dein Alter in Jahren ein. Ein Geburtsdatum brauchen wir nicht.</p>
    <form className="account-form" onSubmit={submit} noValidate>
      <label>{AGE_QUESTION} (in Jahren)<AgeYearsInput id="account-age-years" value={age} onChange={setAge} disabled={busy}/></label>
      {band === 'under_14' && <p className="signup-age-note" role="alert">{UNDER_14_TEXT}</p>}
      {asksGuardian && <><p className="signup-age-note">{AGE_14_15_TEXT}</p>
        <GuardianFields name={guardianName} email={guardianEmail} onName={setGuardianName} onEmail={setGuardianEmail} idPrefix="account-years" disabled={busy}/></>}
      <button className="account-primary" type="submit" disabled={busy || band === 'under_14'}>{busy ? 'BITTE WARTEN …' : 'ALTER SPEICHERN'}</button>
    </form>
    {message && <p className={message.ok ? 'form-message' : 'form-message form-error'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}
  </section>;
}

// /eltern/bestaetigen: the guardian's page. One button, so a link preview of the mail program confirms nothing.
export default function GuardianConfirmPage() {
  const [token] = useState(() => guardianToken(window.location.hash));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<GuardianConfirmResult | null>(token ? null
    : { status: 'invalid', customerName: null, tenantName: null, confirmed: { account: false, raffle: false } });
  useEffect(() => { document.title = 'Einverständnis bestätigen'; }, []);
  async function run() {
    if (!token) return;
    setBusy(true);
    const next = await confirmGuardian(fetch, token);
    setBusy(false); setResult(next);
    // The token is used up: it leaves the address bar and the history entry.
    if (next.status !== 'unavailable') window.history.replaceState(window.history.state, document.title, window.location.pathname);
  }
  const answer = result && guardianConfirmText(result);
  return <>
    <header className="site-header checkout-site-header"><a className="wordmark" href="/" aria-label="Zur Speisekarte"><ShopLogo decorative/></a></header>
    <main className="legal-shell newsletter-shell guardian-shell">
      <h1>Einverständnis</h1>
      {answer ? <div className="newsletter-result" role="status"><h2>{answer.title}</h2><p className="newsletter-text">{answer.text}</p>
        {result!.status === 'unavailable' && <button className="checkout-button" type="button" disabled={busy} onClick={() => void run()}>ERNEUT VERSUCHEN</button>}</div>
      : <div className="newsletter-result">
        <p className="newsletter-text">Ihr Kind hat Sie als Elternteil bzw. Erziehungsberechtigte/r angegeben. Mit dem Klick bestätigen Sie das Kundenkonto Ihres Kindes (14 oder 15 Jahre). Für die Verlosung zum Schülerangebot geben Eltern die Zustimmung persönlich bei uns am Wagen.</p>
        <p className="newsletter-text">Sind Sie nicht einverstanden, schließen Sie die Seite einfach.</p>
        <button className="checkout-button" type="button" disabled={busy} onClick={() => void run()}>{busy ? 'BITTE WARTEN …' : 'JETZT BESTÄTIGEN'}</button>
      </div>}
    </main>
    <SiteFooter/>
  </>;
}
