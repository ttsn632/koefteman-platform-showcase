import { useEffect, useRef, useState, type FormEvent } from 'react';
import { authErrorText } from '@koefteman/database/auth-errors';
import { legalPage } from './legal';
import { loadNewsletterSignup, subscribeNewsletter, type NewsletterSignup } from './newsletter';
import {
  RAFFLE_MINOR_NOTE, RAFFLE_NEWSLETTER_BOX, clearRafflePending, raffleFormProblem, raffleReturnUrl, readRafflePending,
  registerForRaffle, saveRafflePending, type RafflePending, type RafflePublic, type Utm,
} from './raffle';
import { RaffleBox } from './RaffleViews';
import { RAFFLE_TERMS_PATH } from './schueler';
import { RAFFLE_TERMS_VERSION, isMinorBand, loadStudentSelf, type StudentSelf } from './studentRegistration';
import { AGE_QUESTION, ageBandOf, ageYearsProblem, isMinorAgeGroup, signupAgeMetadata } from './guardian';
import { AgeYearsInput } from './GuardianViews';

type Tenant = { id: string; name: string };
// The age of a new account on this page: null from 18; under 14 gets no account, 14-17 take part only at the food truck
// and open their account in the shop; an empty or implausible age is asked again.
export function raffleAgeProblem(age: string): string | null {
  const problem = ageYearsProblem(age);
  if (problem) return problem;
  if (isMinorBand(ageBandOf(age))) return `${RAFFLE_MINOR_NOTE} Dein Kundenkonto (ab 14) legst du im Shop unter „Mein Konto“ an.`;
  return null;
}
type Note = { ok: boolean; text: string } | null;
const storage = () => { try { return window.localStorage; } catch { return null; } };

// The sign-up on /gewinnspiel (docs/GEWINNSPIEL.md): signed out it creates the customer account (or logs in) and signs
// up with the terms; a new account states its age in years (owner, 25.11.2026: every new account does; 01.12.2026: in
// years, not as a range), and only 18 or older goes on here (it is the 18+ confirmation; the database derives the group
// 18_plus from the age); logging in or signed in it asks
// "Ich bin mindestens 18 Jahre alt". Signed up it shows the participant number and the lots (an older /schueler entry
// confirms "mind. 18" there; a paid online Köfte im Brot makes an account a participant on its own). Login, sign-up and
// the return from the confirmation e-mail work as on /schueler (StudentRegistrationForm.tsx), without guardian fields:
// under 18 there is no online sign-up, only the entry at the food truck. The advertising source (utm) comes
// from the page's address and goes only to register_for_raffle_v1 and into the confirmation e-mail's link.
export default function RaffleRegistration({ supabase, tenant, facts, utm }: { supabase: any; tenant: Tenant; facts: RafflePublic; utm: Utm }) {
  const [session, setSession] = useState<any>(undefined);
  const [self, setSelf] = useState<StudentSelf | null>(null);
  const [signup, setSignup] = useState<NewsletterSignup>({ enabled: false });
  const [mode, setMode] = useState<'signup' | 'login'>('signup');
  const [name, setName] = useState(''); const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [adult, setAdult] = useState(false); const [terms, setTerms] = useState(false); const [newsletter, setNewsletter] = useState(false);
  const [age, setAge] = useState('');
  const ageBand = ageBandOf(age);
  // The age typed so far rules out this sign-up (under 18, or not a plausible age).
  const ageRefused = age.trim() !== '' && ageBand !== '18_plus';
  const [busy, setBusy] = useState(false); const [note, setNote] = useState<Note>(null); const [checkMail, setCheckMail] = useState(false);
  const autoSent = useRef(false);
  const selfVersion = useRef(0);

  useEffect(() => {
    let live = true;
    void loadNewsletterSignup(supabase, tenant.id).then(offer => { if (live) setSignup(offer); });
    void supabase.auth.getSession().then(({ data }: any) => { if (live) setSession(data.session ?? null); });
    const { data: listener } = supabase.auth.onAuthStateChange((_event: unknown, next: any) => setSession(next ?? null));
    return () => { live = false; listener.subscription.unsubscribe(); };
  }, [supabase, tenant.id]);

  // Signed in: the account's entry; answers kept from this account's sign-up on this device are sent once.
  useEffect(() => {
    if (!session) { setSelf(null); return; }
    let live = true;
    const version = selfVersion.current;
    void loadStudentSelf(supabase, tenant.id).then(async current => {
      if (!live || version !== selfVersion.current) return;
      setSelf(current);
      const store = storage();
      const pending = store && readRafflePending(store, session.user?.email);
      if (store && (!pending || current?.raffle)) clearRafflePending(store);
      else if (pending && current && facts.open && !autoSent.current) {
        autoSent.current = true;
        // Back from the confirmation e-mail: the page opens at the top, the result is down here.
        document.getElementById('mitmachen')?.scrollIntoView({ block: 'start' });
        await complete(pending);
      }
    });
    return () => { live = false; };
  }, [supabase, session, tenant.id]);

  // Signs the signed-in account up, then the newsletter where asked.
  async function complete(given: RafflePending) {
    setBusy(true); setNote(null);
    const result = await registerForRaffle(supabase, tenant.id, given.termsVersion, utm);
    const store = storage(); if (store) clearRafflePending(store);
    if (!result.ok) { setBusy(false); setNote({ ok: false, text: result.error }); return; }
    selfVersion.current += 1;
    setSelf(result.self); setCheckMail(false);
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    // The newsletter's text may still be loading when kept answers are sent right after the page opened.
    const offer = given.newsletter ? (signup.enabled ? signup : await loadNewsletterSignup(supabase, tenant.id)) : signup;
    if (token && given.newsletter && offer.enabled) {
      const nl = await subscribeNewsletter(fetch, { tenantId: tenant.id, email: data.session?.user?.email ?? '', source: 'account', consentVersion: offer.consentVersion, accessToken: token });
      setNote(nl.ok ? { ok: true, text: 'Für den Newsletter bekommst du gleich eine E-Mail: Bitte bestätige die Anmeldung darin.' } : { ok: false, text: nl.error });
    }
    setBusy(false);
  }

  // A new account: the age decides (only 18 or older signs up here); otherwise the "mind. 18" checkbox.
  const newAccount = !session && mode === 'signup';
  async function submit(event: FormEvent) {
    event.preventDefault();
    const problem = newAccount ? raffleAgeProblem(age) ?? raffleFormProblem({ adult: true, terms }) : raffleFormProblem({ adult, terms });
    if (problem) { setNote({ ok: false, text: problem }); return; }
    const given: RafflePending = { termsVersion: RAFFLE_TERMS_VERSION, newsletter: newsletter && signup.enabled };
    if (session) { await complete(given); return; }
    if (!email.trim() || password.length < 6) { setNote({ ok: false, text: 'Bitte gib deine E-Mail-Adresse und ein Passwort mit mindestens 6 Zeichen ein.' }); return; }
    if (mode === 'signup' && !name.trim()) { setNote({ ok: false, text: 'Bitte gib deinen Namen ein.' }); return; }
    setBusy(true); setNote(null);
    if (mode === 'login') {
      const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (error) { setBusy(false); setNote({ ok: false, text: authErrorText(error) }); return; }
      await complete(given);
      return;
    }
    // The age goes to the account; the database derives the group 18_plus from it (docs/KUNDENKONTO_ALTER.md).
    const { data, error } = await supabase.auth.signUp({ email: email.trim(), password, options: {
      data: { name: name.trim(), ...signupAgeMetadata(age) }, emailRedirectTo: raffleReturnUrl(window.location.origin, utm) } });
    if (error) { setBusy(false); setNote({ ok: false, text: authErrorText(error) }); return; }
    if (data?.session) { await complete(given); return; }
    const store = storage(); if (store) saveRafflePending(store, given, email.trim());
    setBusy(false); setCheckMail(true); setPassword('');
  }

  const noteView = note && <p className={note.ok ? 'sch-reg-note' : 'sch-reg-note sch-reg-error'} role={note.ok ? 'status' : 'alert'}>{note.text}</p>;
  if (session === undefined) return <p className="sch-reg-fallback">Wird geladen …</p>;
  if (checkMail) return <div className="sch-reg-done" role="status">
    <p className="sch-anton sch-reg-big">Fast geschafft!</p>
    <p>Wir haben dir eine E-Mail an <strong>{email.trim()}</strong> geschickt. Tipp auf den Link darin.</p>
    <p>Danach geht es hier weiter, und dein Los ist gesichert.</p>
  </div>;
  if (session && self?.raffle) return <div className="sch-reg-done" role="status">
    {self.raffle.status === 'active' && <p className="sch-anton sch-reg-big">Du bist dabei!</p>}
    <RaffleBox raffle={self.raffle} raffleOpen={self.raffleOpen} adultConfirm={{ supabase, tenantId: tenant.id, onConfirmed: setSelf }}/>
    {noteView}
  </div>;
  if (!facts.open) return <p className="sch-reg-fallback">Teilnahmeschluss vorbei – Ziehung am 05.12.</p>;
  if (session && isMinorAgeGroup(self?.account?.ageGroup)) return <div className="sch-reg-done" role="status"><p>{RAFFLE_MINOR_NOTE}</p></div>;

  return <form className="sch-reg-form" onSubmit={submit} noValidate>
    {session ? <p className="sch-reg-who">Angemeldet als <strong>{session.user?.email}</strong></p> : <>
      <div className="sch-reg-switch" role="group" aria-label="Konto">
        <button type="button" aria-pressed={mode === 'signup'} onClick={() => setMode('signup')}>Neu hier</button>
        <button type="button" aria-pressed={mode === 'login'} onClick={() => setMode('login')}>Ich habe ein Konto</button>
      </div>
      {mode === 'signup' && <label className="sch-reg-field"><span>Dein Name</span><input autoComplete="name" value={name} onChange={e => setName(e.target.value)} maxLength={120}/></label>}
      <label className="sch-reg-field"><span>Deine E-Mail</span><input type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} maxLength={254}/></label>
      <label className="sch-reg-field"><span>Passwort</span><input type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={password} onChange={e => setPassword(e.target.value)} minLength={6}/></label>
      {mode === 'login' && <a className="sch-reg-small-link" href="/?account=1">Passwort vergessen?</a>}
    </>}
    {newAccount ? <div className="sch-reg-age">
      <label className="sch-reg-field"><span>{AGE_QUESTION} <em>(in Jahren, Pflicht)</em></span><AgeYearsInput id="gw-age" value={age} onChange={setAge} disabled={busy}/></label>
      <p className="sch-reg-hint">Kein Ausweis, kein Geburtsdatum. Dein Alter weist du erst bei der Gewinnübergabe mit dem Ausweis nach.</p>
      {ageRefused && <p className="sch-reg-note sch-reg-error" role="alert">{raffleAgeProblem(age)}</p>}
    </div>
    : <label className="sch-reg-check"><input type="checkbox" checked={adult} onChange={e => setAdult(e.target.checked)}/><span><strong>Ich bin mindestens 18 Jahre alt.</strong> <em>(Pflicht)</em></span></label>}
    {!(newAccount && ageRefused) && <p className="sch-reg-minor">{RAFFLE_MINOR_NOTE}</p>}
    {signup.enabled && <div className="sch-reg-newsletter">
      <p className="sch-reg-box-title">{RAFFLE_NEWSLETTER_BOX.title}</p>
      <p>{RAFFLE_NEWSLETTER_BOX.text}</p>
      <label className="sch-reg-check"><input type="checkbox" checked={newsletter} onChange={e => setNewsletter(e.target.checked)}/><span>{RAFFLE_NEWSLETTER_BOX.label}</span></label>
      <p className="sch-reg-consent-text">{signup.consentText}</p>
    </div>}
    <label className="sch-reg-check sch-reg-terms"><input type="checkbox" checked={terms} onChange={e => setTerms(e.target.checked)}/>
      <span>Ich akzeptiere die <a href={RAFFLE_TERMS_PATH} target="_blank" rel="noopener">Teilnahmebedingungen</a> und habe die <a href={legalPage('datenschutz').path} target="_blank" rel="noopener">Datenschutzhinweise</a> gelesen. <em>(Pflicht)</em></span></label>
    <button className="sch-reg-submit sch-anton" type="submit" disabled={busy || (newAccount && ageRefused)}>{busy ? 'Bitte warten …' : 'Gratis-Los sichern'}</button>
    <p className="sch-reg-hint">1 Los gratis, ohne Kauf. Teilnahmeschluss 05.12.2026, 17 Uhr.</p>
    {noteView}
  </form>;
}
