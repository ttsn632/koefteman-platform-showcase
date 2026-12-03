import { useEffect, useRef, useState, type FormEvent } from 'react';
import { authErrorText } from '@koefteman/database/auth-errors';
import { legalPage } from './legal';
import { loadNewsletterSignup, subscribeNewsletter, type NewsletterSignup } from './newsletter';
import { AGE_INVALID_TEXT, AGE_QUESTION, UNDER_14_TEXT, ageBandOf, parseAgeYears, requestGuardianMail, signupAgeMetadata } from './guardian';
import { AgeYearsInput, GuardianFields } from './GuardianViews';
import { RaffleBox } from './RaffleViews';
import { RAFFLE_PATH, STUDENT_OFFER_PATH } from './schueler';
import {
  NEWSLETTER_BOX, RAFFLE_TERMS_VERSION, clearPendingAnswers, declaredAgeBand, declaredAgeText, germanDate,
  loadStudentSelf, needsAccountGuardian, needsGuardianMail, readPendingAnswers, registerStudent, savePendingAnswers, showsNewsletter, studentFormProblem,
  type StudentAnswers, type StudentSelf,
} from './studentRegistration';

type Tenant = { id: string; name: string };
type Note = { ok: boolean; text: string } | null;
const storage = () => { try { return window.localStorage; } catch { return null; } };

// The registration on /schueler (docs/SCHUELERANGEBOT.md), in the flyer's style: it sets the student mark only. Signed
// out it creates the account (or logs in) together with the answers; signed in it registers at once; registered it
// shows the offer's validity, what is still open for a 14/15 account, and the way to the raffle (/gewinnspiel, from 18)
// or an existing raffle entry.
export default function StudentRegistration({ supabase }: { supabase: any }) {
  const [tenant, setTenant] = useState<Tenant | null | 'error'>(null);
  const [session, setSession] = useState<any>(undefined);
  const [self, setSelf] = useState<StudentSelf | null>(null);
  const [signup, setSignup] = useState<NewsletterSignup>({ enabled: false });
  const [mode, setMode] = useState<'signup' | 'login'>('signup');
  const [name, setName] = useState(''); const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [age, setAge] = useState('');
  const [isStudent, setIsStudent] = useState(false); const [terms, setTerms] = useState(false); const [newsletter, setNewsletter] = useState(false);
  const [guardianName, setGuardianName] = useState(''); const [guardianEmail, setGuardianEmail] = useState('');
  const [busy, setBusy] = useState(false); const [note, setNote] = useState<Note>(null); const [checkMail, setCheckMail] = useState(false);
  const autoSent = useRef(false);
  const lockedBand = session ? declaredAgeBand(self) : null;
  const typedBand = ageBandOf(age);
  // A declared 14/15 registers as 14/15 (the database decides so); the field then only takes 14 or 15.
  const ageBand = lockedBand ?? typedBand;
  const selfVersion = useRef(0);

  useEffect(() => {
    if (!supabase) { setTenant('error'); return; }
    let live = true;
    void (async () => {
      try {
        const { data, error } = await supabase.from('tenants').select('id, name').eq('domain', window.location.hostname).eq('is_active', true).maybeSingle();
        if (!live) return;
        if (error || !data) { setTenant('error'); return; }
        setTenant(data);
        const offer = await loadNewsletterSignup(supabase, data.id);
        if (live) setSignup(offer);
      } catch { if (live) setTenant('error'); }
    })();
    void supabase.auth.getSession().then(({ data }: any) => { if (live) setSession(data.session ?? null); });
    const { data: listener } = supabase.auth.onAuthStateChange((_event: unknown, next: any) => setSession(next ?? null));
    return () => { live = false; listener.subscription.unsubscribe(); };
  }, [supabase]);

  // Signed in: the account's mark and lot; answers kept from this account's sign-up on this device are sent once.
  useEffect(() => {
    if (!supabase || !session || !tenant || tenant === 'error') { setSelf(null); return; }
    let live = true;
    const version = selfVersion.current;
    void loadStudentSelf(supabase, tenant.id).then(async current => {
      if (!live || version !== selfVersion.current) return;
      setSelf(current);
      // The age the account already gave fills the field.
      const known = declaredAgeText(current);
      if (known) setAge(previous => previous || known);
      const store = storage();
      const pending = store && readPendingAnswers(store, session.user?.email);
      if (store && (!pending || (current && (current.student || current.removed)))) clearPendingAnswers(store);
      else if (pending && current && !autoSent.current) {
        autoSent.current = true;
        // Back from the confirmation e-mail: the page opens at the top, the result is down here.
        document.getElementById('registrieren')?.scrollIntoView({ block: 'start' });
        await complete(pending);
      }
    });
    return () => { live = false; };
  }, [supabase, session, tenant]);

  const answers = (): StudentAnswers | null => {
    const ageYears = parseAgeYears(age);
    return ageYears !== null && ageBand && ageBand !== 'under_14'
      ? { ageYears, guardianName, guardianEmail, newsletter: newsletter && showsNewsletter(ageBand) && signup.enabled, termsVersion: RAFFLE_TERMS_VERSION } : null;
  };

  // Registers the signed-in account, then mails the guardian's link and signs up for the newsletter where asked.
  async function complete(given: StudentAnswers) {
    if (!tenant || tenant === 'error') return;
    setBusy(true); setNote(null);
    const result = await registerStudent(supabase, tenant.id, given);
    if (!result.ok) { setBusy(false); setNote({ ok: false, text: result.error }); return; }
    const store = storage(); if (store) clearPendingAnswers(store);
    selfVersion.current += 1;
    setSelf(result.self); setCheckMail(false);
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    const notes: string[] = [];
    if (token && needsGuardianMail(result.self)) {
      const mail = await requestGuardianMail(fetch, tenant.id, token);
      notes.push(mail.ok ? 'Wir haben deinen Eltern eine E-Mail geschickt.' : mail.error);
    }
    // The newsletter's text may still be loading when kept answers are sent right after the page opened.
    const offer = given.newsletter ? (signup.enabled ? signup : await loadNewsletterSignup(supabase, tenant.id)) : signup;
    if (token && given.newsletter && offer.enabled) {
      const nl = await subscribeNewsletter(fetch, { tenantId: tenant.id, email: data.session?.user?.email ?? '', source: 'account', consentVersion: offer.consentVersion, accessToken: token });
      notes.push(nl.ok ? 'Für den Newsletter bekommst du gleich eine E-Mail: Bitte bestätige die Anmeldung darin.' : nl.error);
    }
    setBusy(false);
    if (notes.length) setNote({ ok: true, text: notes.join(' ') });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const problem = studentFormProblem({ age, lockedBand, isStudent, terms, guardianName, guardianEmail, needsGuardian: needsAccountGuardian(ageBand, self, Boolean(session)) });
    if (problem) { setNote({ ok: false, text: problem }); return; }
    const given = answers()!;
    if (session) { await complete(given); return; }
    if (!email.trim() || password.length < 6) { setNote({ ok: false, text: 'Bitte gib deine E-Mail-Adresse und ein Passwort mit mindestens 6 Zeichen ein.' }); return; }
    if (mode === 'signup' && !name.trim()) { setNote({ ok: false, text: 'Bitte gib deinen Namen ein.' }); return; }
    setBusy(true); setNote(null);
    const store = storage();
    if (mode === 'login') {
      const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (error) { if (store) clearPendingAnswers(store); setBusy(false); setNote({ ok: false, text: authErrorText(error) }); return; }
      await complete(given);
      return;
    }
    const { data, error } = await supabase.auth.signUp({ email: email.trim(), password, options: {
      data: { name: name.trim(), ...signupAgeMetadata(age) }, emailRedirectTo: `${window.location.origin}${STUDENT_OFFER_PATH}` } });
    if (error) { if (store) clearPendingAnswers(store); setBusy(false); setNote({ ok: false, text: authErrorText(error) }); return; }
    if (data?.session) { await complete(given); return; }
    if (store) savePendingAnswers(store, given, email.trim());
    setBusy(false); setCheckMail(true); setPassword('');
  }

  if (tenant === 'error') return <p className="sch-reg-fallback">Die Registrierung ist gerade nicht möglich. Das Angebot bekommst du trotzdem direkt am Wagen.</p>;
  if (!tenant || session === undefined) return <p className="sch-reg-fallback">Wird geladen …</p>;
  if (checkMail) return <div className="sch-reg-done" role="status">
    <p className="sch-anton sch-reg-big">Fast geschafft!</p>
    <p>Wir haben dir eine E-Mail an <strong>{email.trim()}</strong> geschickt. Tipp auf den Link darin.</p>
    <p>Danach geht es hier weiter, und du bist dabei.</p>
  </div>;
  if (session && self?.removed) return <div className="sch-reg-done" role="status"><p>Dein Konto ist nicht als Schüler/in eingetragen. Sprich uns am Wagen an.</p></div>;
  if (session && self?.student) return <Registered self={self} tenantId={tenant.id} note={note} onNote={setNote} onSelf={setSelf} supabase={supabase}/>;

  const askGuardian = needsAccountGuardian(ageBand, self, Boolean(session));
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

    <div className="sch-reg-age">
      <label className="sch-reg-field"><span>{AGE_QUESTION} <em>(in Jahren, Pflicht)</em></span><AgeYearsInput id="sch-age" value={age} onChange={setAge} disabled={busy}/></label>
      <p className="sch-reg-hint">{lockedBand ? 'Du hast bei deinem Konto 14 oder 15 angegeben.' : 'Kein Ausweis, kein Geburtsdatum.'}</p>
      {age.trim() !== '' && !typedBand && <p className="sch-reg-note sch-reg-error" role="alert">{AGE_INVALID_TEXT}</p>}
      {typedBand === 'under_14' && <p className="sch-reg-note sch-reg-error" role="alert">{UNDER_14_TEXT}</p>}
    </div>

    <label className="sch-reg-check"><input type="checkbox" checked={isStudent} onChange={e => setIsStudent(e.target.checked)}/><span><strong>Ich bin Schüler/in.</strong></span></label>
    {askGuardian && <div className="sch-reg-guardian">
      <p className="sch-reg-box-title">Du bist 14 oder 15?</p>
      <p>Dann bestätigen deine Eltern dein Kundenkonto per E-Mail. Erst dann ist dein Konto aktiv.</p>
      <GuardianFields name={guardianName} email={guardianEmail} onName={setGuardianName} onEmail={setGuardianEmail} idPrefix="sch" disabled={busy}/>
    </div>}
    {showsNewsletter(ageBand) && signup.enabled && <div className="sch-reg-newsletter">
      <p className="sch-reg-box-title">{NEWSLETTER_BOX.title}</p>
      <p>{NEWSLETTER_BOX.text}</p>
      <label className="sch-reg-check"><input type="checkbox" checked={newsletter} onChange={e => setNewsletter(e.target.checked)}/><span>{NEWSLETTER_BOX.label}</span></label>
      <p className="sch-reg-consent-text">{signup.consentText}</p>
    </div>}
    <label className="sch-reg-check sch-reg-terms"><input type="checkbox" checked={terms} onChange={e => setTerms(e.target.checked)}/>
      <span>Ich habe die <a href={legalPage('datenschutz').path} target="_blank" rel="noopener">Datenschutzhinweise</a> gelesen. <em>(Pflicht)</em></span></label>
    <button className="sch-reg-submit sch-anton" type="submit" disabled={busy || typedBand === 'under_14'}>{busy ? 'Bitte warten …' : 'Jetzt registrieren'}</button>
    <p className="sch-reg-hint">Das Gewinnspiel ab 18 findest du auf <a href={RAFFLE_PATH}>koefteman.de/gewinnspiel</a>.</p>
    {note && <p className={note.ok ? 'sch-reg-note' : 'sch-reg-note sch-reg-error'} role={note.ok ? 'status' : 'alert'}>{note.text}</p>}
  </form>;
}

// Registered: the offer's validity, what is still open (the account's e-mail confirmation at 14/15), and the raffle: an
// existing entry (from before the raffle moved to /gewinnspiel) or the way there.
function Registered({ self, tenantId, note, onNote, onSelf, supabase }: { self: StudentSelf; tenantId: string; note: Note; onNote: (note: Note) => void; onSelf: (self: StudentSelf) => void; supabase: any }) {
  const [busy, setBusy] = useState(false);
  const guardian = self.account?.guardian;
  const accountWaits = self.account?.ageCheck === 'awaiting_guardian';
  async function resend() {
    setBusy(true);
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    const mail = token ? await requestGuardianMail(fetch, tenantId, token) : { ok: false as const, error: 'Bitte melde dich erneut an.' };
    setBusy(false);
    onNote(mail.ok ? { ok: true, text: 'Wir haben deinen Eltern die E-Mail noch einmal geschickt.' } : { ok: false, text: mail.error });
  }
  return <div className="sch-reg-done" role="status">
    <p className="sch-anton sch-reg-big">Du bist dabei!</p>
    <p>Schülerangebot freigeschaltet bis {germanDate(self.student!.validUntil)}.</p>
    {self.raffle ? <RaffleBox raffle={self.raffle} raffleOpen={self.raffleOpen} adultConfirm={{ supabase, tenantId, onConfirmed: onSelf }}/>
      : self.raffleOpen ? <p>Gewinnspiel ab 18: <a href={RAFFLE_PATH}>Gratis-Los sichern auf koefteman.de/gewinnspiel</a></p> : null}
    {accountWaits && <>
      <p className="sch-reg-wait">Dein Kundenkonto wird aktiv, sobald deine Eltern es per E-Mail bestätigen. Bis dahin kannst du nicht bestellen.</p>
      {guardian && <p className="sch-reg-hint">E-Mail an {guardian.email}{guardian.linkExpired ? ' – der Link ist abgelaufen' : ''}.</p>}
      <button className="sch-reg-secondary" type="button" disabled={busy} onClick={() => void resend()}>{busy ? 'Bitte warten …' : 'E-Mail an Eltern erneut senden'}</button>
    </>}
    {note && <p className={note.ok ? 'sch-reg-note' : 'sch-reg-note sch-reg-error'} role={note.ok ? 'status' : 'alert'}>{note.text}</p>}
  </div>;
}
