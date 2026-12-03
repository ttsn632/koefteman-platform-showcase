import { useState, type FormEvent, type ReactNode } from 'react';
import {
  NEW_PASSWORD_MAX_LENGTH, NEW_PASSWORD_MIN_LENGTH, RECOVERY_TEXTS, requestPasswordReset, saveNewPassword,
  type RecoveryAuth, type RecoveryRequestResult, type RecoveryReturn,
} from '@koefteman/database/password-recovery';

export type AdminRecoveryAuth = RecoveryAuth & { signOut(options: { scope: 'local' }): Promise<unknown> };

const card = (body: ReactNode) => <main className="shell"><section className="card auth-card">
  <span className="eyebrow">KÖFTEMAN PLATFORM</span>{body}</section></main>;

// "Passwort vergessen?": mails a link back to this admin host. The answer is the same whether or not the
// address has an account. A fixed address (invitation page) is shown read-only.
export function ForgotPasswordForm({ auth, initialEmail = '', fixedEmail = false, backLabel, onBack, sentHint }: {
  auth: RecoveryAuth; initialEmail?: string; fixedEmail?: boolean; backLabel: string; onBack: () => void; sentHint?: string;
}) {
  const [email, setEmail] = useState(initialEmail);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RecoveryRequestResult | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try { setResult(await requestPasswordReset(auth, email, window.location.origin)); } finally { setBusy(false); }
  }

  if (result?.ok) return <><p role="status">{result.message}{sentHint && <> {sentHint}</>}</p>
    <button className="ghost" onClick={onBack}>{backLabel}</button></>;
  return <>
    <p>Gib die E-Mail-Adresse deines Kontos ein. Wir schicken dir einen Link, mit dem du ein neues Passwort festlegst.</p>
    <form onSubmit={submit}>
      <label htmlFor="forgot-email">E-Mail</label>
      <input id="forgot-email" type="email" required autoComplete="email" value={email} readOnly={fixedEmail} onChange={e => setEmail(e.target.value)} />
      <button disabled={busy}>{busy ? 'Bitte warten …' : 'Link senden'}</button>
    </form>
    <button className="ghost" onClick={onBack}>{backLabel}</button>
    {result && <small role="alert">{result.message}</small>}
  </>;
}

// The page behind the recovery link (/passwort-neu). Saving signs the person in with the recovery session, so
// the admin opens with exactly the memberships and roles the account already has. Cancelling ends that session.
export function PasswordRecoveryPage({ auth, recovery: initial, onDone, onClose }: {
  auth: AdminRecoveryAuth; recovery: RecoveryReturn; onDone: () => void; onClose: () => void;
}) {
  const [recovery, setRecovery] = useState(initial);
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  if (recovery.kind === 'expired' || recovery.kind === 'missing') {
    return card(<><h1>{recovery.kind === 'expired' ? 'Link ungültig.' : 'Passwort zurücksetzen.'}</h1>
      <p>{RECOVERY_TEXTS[recovery.kind]}</p>
      <ForgotPasswordForm auth={auth} backLabel="Zur Anmeldung" onBack={onClose} /></>);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const result = await saveNewPassword(auth, recovery, password, repeat);
      if (result.ok) { onDone(); return; }
      setRecovery(result.next);
      setMessage(result.message);
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    await auth.signOut({ scope: 'local' });
    onClose();
  }

  return card(<><h1>Neues Passwort festlegen.</h1>
    <p>Wähle ein neues Passwort mit mindestens {NEW_PASSWORD_MIN_LENGTH} Zeichen. Danach bist du direkt angemeldet.</p>
    <form onSubmit={submit}>
      <label htmlFor="recovery-password">Neues Passwort</label>
      <input id="recovery-password" type="password" required minLength={NEW_PASSWORD_MIN_LENGTH} maxLength={NEW_PASSWORD_MAX_LENGTH} autoComplete="new-password"
        value={password} onChange={e => setPassword(e.target.value)} />
      <label htmlFor="recovery-repeat">Passwort wiederholen</label>
      <input id="recovery-repeat" type="password" required minLength={NEW_PASSWORD_MIN_LENGTH} maxLength={NEW_PASSWORD_MAX_LENGTH} autoComplete="new-password"
        value={repeat} onChange={e => setRepeat(e.target.value)} />
      <button disabled={busy}>{busy ? 'Bitte warten …' : 'Passwort speichern'}</button>
    </form>
    <button className="ghost" disabled={busy} onClick={() => void cancel()}>Abbrechen</button>
    {message && <small role="alert">{message}</small>}</>);
}
