import { useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  NEW_PASSWORD_MAX_LENGTH, NEW_PASSWORD_MIN_LENGTH, RECOVERY_TEXTS, requestPasswordReset, saveNewPassword,
  type RecoveryRequestResult, type RecoveryReturn,
} from '@koefteman/database/password-recovery';

type Supabase = any;

// "Passwort vergessen?" on the account page and in the checkout login. It mails a link back to this shop's own
// host and answers the same whether or not the address has an account. No <form>: in the checkout it sits
// inside the order form, so Enter is handled here instead of submitting the order.
export function ForgotPassword({ supabase, initialEmail = '', fieldsClassName, buttonClassName, backLabel = 'Zurück zum Einloggen', onBack }: {
  supabase: Supabase; initialEmail?: string; fieldsClassName: string; buttonClassName: string; backLabel?: string; onBack: () => void;
}) {
  const [email, setEmail] = useState(initialEmail);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RecoveryRequestResult | null>(null);

  async function send() {
    if (busy) return;
    setBusy(true);
    try { setResult(await requestPasswordReset(supabase.auth, email, window.location.origin)); } finally { setBusy(false); }
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') { event.preventDefault(); void send(); }
  }

  return <div className="forgot-password">
    {result?.ok ? <p className="form-message" role="status">{result.message}</p> : <>
      <p className="form-message">Gib die E-Mail-Adresse deines Kontos ein. Wir schicken dir einen Link, mit dem du ein neues Passwort festlegst.</p>
      <div className={fieldsClassName}>
        <label><span>E-Mail</span><input type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} onKeyDown={onKeyDown} /></label>
        <button className={buttonClassName} type="button" disabled={busy} onClick={() => void send()}>{busy ? 'BITTE WARTEN …' : 'LINK SENDEN'}</button>
      </div>
      {result && <p className="form-message" role="alert">{result.message}</p>}
    </>}
    <button className="text-button" type="button" onClick={onBack}>{backLabel}</button>
  </div>;
}

// The page behind the recovery link (/passwort-neu). Saving keeps the customer signed in with the recovery
// session; cancelling ends it.
export function PasswordRecoveryPage({ supabase, recovery: initial, onDone, onClose }: {
  supabase: Supabase; recovery: RecoveryReturn; onDone: () => void; onClose: () => void;
}) {
  const [recovery, setRecovery] = useState(initial);
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const result = await saveNewPassword(supabase.auth, recovery, password, repeat);
      if (result.ok) { onDone(); return; }
      setRecovery(result.next);
      setMessage(result.message);
    } finally {
      setBusy(false);
    }
  }
  async function cancel() {
    await supabase.auth.signOut({ scope: 'local' });
    onClose();
  }

  const invalid = recovery.kind === 'expired' || recovery.kind === 'missing';
  return <main className="account-page">
    <button className="back-link" type="button" onClick={() => void (invalid ? onClose() : cancel())}>← ZUM SHOP</button>
    <section className="account-auth">
      <p className="eyebrow">MEIN KONTO</p>
      {invalid ? <>
        <h1>{recovery.kind === 'expired' ? 'Link ungültig.' : 'Passwort vergessen.'}</h1>
        <p className="form-message">{RECOVERY_TEXTS[recovery.kind]}</p>
        <ForgotPassword supabase={supabase} fieldsClassName="account-form" buttonClassName="account-primary" backLabel="Zurück zum Shop" onBack={onClose} />
      </> : <>
        <h1>Neues Passwort.</h1>
        <p className="form-message">Wähle ein neues Passwort mit mindestens {NEW_PASSWORD_MIN_LENGTH} Zeichen. Danach bist du direkt eingeloggt.</p>
        <form onSubmit={submit}>
          <label>Neues Passwort<input type="password" required minLength={NEW_PASSWORD_MIN_LENGTH} maxLength={NEW_PASSWORD_MAX_LENGTH}
            autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} /></label>
          <label>Passwort wiederholen<input type="password" required minLength={NEW_PASSWORD_MIN_LENGTH} maxLength={NEW_PASSWORD_MAX_LENGTH}
            autoComplete="new-password" value={repeat} onChange={e => setRepeat(e.target.value)} /></label>
          <button disabled={busy}>{busy ? 'BITTE WARTEN …' : 'PASSWORT SPEICHERN'}</button>
        </form>
        {message && <p className="form-message" role="alert">{message}</p>}
        <button className="text-button" type="button" disabled={busy} onClick={() => void cancel()}>Abbrechen</button>
      </>}
    </section>
  </main>;
}
