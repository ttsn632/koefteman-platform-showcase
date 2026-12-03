import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { supabase } from './main';
import {
  ROLE_LABELS, acceptInvitationSignedIn, acceptInvitationWithPassword, previewInvitation, type InvitationPreview,
} from './roleModel';
import { ForgotPasswordForm } from './PasswordRecovery';
import { AUTH_TEXTS, isAuthRateLimited } from '@koefteman/database/auth-errors';

// The page behind the invitation link. Nothing changes until the invitee acts: a new person sets a password
// (the server creates the account with the invited address), an existing user signs in, and only then is the
// membership created. A signed-in user with another address is asked to sign out first.
export default function InvitationAccept({ token, userEmail, onAccepted, onClose }: {
  token: string; userEmail: string | null; onAccepted: (tenantId: string) => void; onClose: () => void;
}) {
  const db = supabase as any;
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [mode, setMode] = useState<'new' | 'login'>('new');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [forgot, setForgot] = useState(false);

  useEffect(() => { void previewInvitation(token).then(setPreview); }, [token]);

  async function acceptSignedIn() {
    const result = await acceptInvitationSignedIn(db, token);
    if (result.tenantId) onAccepted(result.tenantId);
    else setMessage(result.error ?? '');
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!preview?.email) return;
    setBusy(true);
    setMessage('');
    try {
      if (mode === 'new') {
        if (password !== repeat) { setMessage('Die Passwörter stimmen nicht überein.'); return; }
        const result = await acceptInvitationWithPassword(token, password);
        if (result.code === 'account_exists') { setMode('login'); setPassword(''); setRepeat(''); setMessage(result.error ?? ''); return; }
        if (!result.tenantId) { setMessage(result.error ?? ''); return; }
        await db.auth.signInWithPassword({ email: preview.email, password });
        onAccepted(result.tenantId);
      } else {
        const { error } = await db.auth.signInWithPassword({ email: preview.email, password });
        if (error) { setMessage(isAuthRateLimited(error) ? AUTH_TEXTS.rateLimited : 'Anmeldung fehlgeschlagen. Bitte prüfe das Passwort.'); return; }
        await acceptSignedIn();
      }
    } finally {
      setBusy(false);
    }
  }

  async function accept() {
    setBusy(true);
    setMessage('');
    await acceptSignedIn();
    setBusy(false);
  }

  const card = (body: ReactNode) => <main className="shell"><section className="card auth-card">
    <span className="eyebrow">KÖFTEMAN PLATFORM</span>{body}</section></main>;

  if (!preview) return card(<h1>Einladung wird geladen …</h1>);
  if (preview.status !== 'pending' || !preview.email || !preview.role) {
    const text = preview.status === 'expired'
      ? 'Diese Einladung ist abgelaufen. Bitte die Person, die dich eingeladen hat, um eine neue Einladung.'
      : preview.status === 'unavailable'
        ? 'Die Einladung konnte gerade nicht geladen werden. Bitte versuche es später erneut.'
        : preview.status === 'rate_limited'
          ? 'Zu viele Versuche in kurzer Zeit. Bitte warte ein paar Minuten und lade die Seite dann neu.'
        : 'Diese Einladung wurde bereits angenommen oder gilt nicht mehr. Bitte melde dich an. Vielleicht wurde sie auch widerrufen oder neu verschickt.';
    return card(<><h1>Einladung</h1><p>{text}</p><button className="ghost" onClick={onClose}>Zur Anmeldung</button></>);
  }

  const intro = <><h1>Einladung von {preview.tenantName}</h1>
    <p>Du wurdest als <strong>{ROLE_LABELS[preview.role]}</strong> für <strong>{preview.email}</strong> eingeladen.
      Du gehörst erst zum Team, wenn du die Einladung annimmst.</p></>;

  if (userEmail) {
    if (userEmail.trim().toLowerCase() !== preview.email) {
      return card(<>{intro}<p>Du bist als {userEmail} angemeldet. Melde dich ab und mit {preview.email} wieder an, um die Einladung anzunehmen.</p>
        <button onClick={() => void db.auth.signOut()}>Abmelden</button>
        <button className="ghost" onClick={onClose}>Später</button></>);
    }
    return card(<>{intro}
      <button disabled={busy} onClick={() => void accept()}>{busy ? 'Bitte warten …' : 'Einladung annehmen'}</button>
      <button className="ghost" onClick={onClose}>Nicht jetzt</button>
      {message && <small>{message}</small>}</>);
  }

  if (forgot) {
    return card(<>{intro}<ForgotPasswordForm auth={db.auth} initialEmail={preview.email} fixedEmail backLabel="Zurück zur Einladung"
      onBack={() => setForgot(false)} sentHint="Mit dem neuen Passwort nimmst du die Einladung danach über den Link in der Einladungs-E-Mail an." /></>);
  }

  return card(<>{intro}
    <form onSubmit={submit}>
      <label htmlFor="invite-email">E-Mail</label><input id="invite-email" type="email" value={preview.email} readOnly autoComplete="email" />
      <label htmlFor="invite-password">{mode === 'new' ? 'Passwort festlegen' : 'Passwort'}</label>
      <input id="invite-password" type="password" required minLength={mode === 'new' ? 8 : 6} maxLength={72} value={password} onChange={e => setPassword(e.target.value)}
        autoComplete={mode === 'new' ? 'new-password' : 'current-password'} />
      {mode === 'new' && <><label htmlFor="invite-repeat">Passwort wiederholen</label>
        <input id="invite-repeat" type="password" required minLength={8} maxLength={72} value={repeat} onChange={e => setRepeat(e.target.value)} autoComplete="new-password" /></>}
      <button disabled={busy}>{busy ? 'Bitte warten …' : mode === 'new' ? 'Konto anlegen und annehmen' : 'Anmelden und annehmen'}</button>
    </form>
    {mode === 'login' && <button type="button" className="text-link" onClick={() => { setForgot(true); setMessage(''); }}>Passwort vergessen?</button>}
    <button className="ghost" onClick={() => { setMode(mode === 'new' ? 'login' : 'new'); setMessage(''); }}>
      {mode === 'new' ? 'Ich habe schon ein Konto' : 'Ich habe noch kein Konto'}</button>
    {message && <small>{message}</small>}</>);
}
