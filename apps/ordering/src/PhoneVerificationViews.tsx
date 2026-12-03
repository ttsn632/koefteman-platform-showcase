import { FormEvent, useEffect, useState } from 'react';
import { formatMobile, phoneVerificationEnabled, PHONE_REQUIRED_HINT, PHONE_UNAVAILABLE, RESEND_SECONDS, sendPhoneCode, verifyPhoneCode,
  type PhoneVerificationStatus } from './phoneVerification';

type Rpc = Parameters<typeof verifyPhoneCode>[0];

// Mein Konto → Daten: confirm the mobile number with a code sent by SMS. Once confirmed the number belongs to this
// account; another account of the restaurant cannot confirm it again.
export function PhoneVerificationSection({ supabase, tenantId, accessToken, status, initialPhone, onVerified }: {
  supabase: Rpc; tenantId: string; accessToken: string; status: PhoneVerificationStatus; initialPhone: string; onVerified: (phone: string) => void;
}) {
  const pending = status.pendingPhone && status.pendingExpiresAt && status.pendingExpiresAt > Date.now() ? status.pendingPhone : null;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [phone, setPhone] = useState(initialPhone);
  const [sentTo, setSentTo] = useState<string | null>(pending);
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { let live = true; void phoneVerificationEnabled().then(on => { if (live) setEnabled(on); }); return () => { live = false; }; }, []);
  useEffect(() => {
    if (resendAt <= now) return;
    const timer = setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(timer);
  }, [resendAt, now]);

  if (status.verified && status.phone) return <section className="account-section phone-verification">
    <h2>HANDYNUMMER</h2>
    <p className="phone-verified"><strong>Bestätigt:</strong> {formatMobile(status.phone)}</p>
    <p className="subtle-note">Diese Nummer gehört zu deinem Kundenkonto. Möchtest du sie ändern, wende dich bitte an das Restaurant.</p>
  </section>;
  if (enabled === null || (!enabled && !status.required)) return null;

  async function send(event?: FormEvent) {
    event?.preventDefault();
    if (busy) return;
    setBusy(true); setMessage('');
    const result = await sendPhoneCode(tenantId, sentTo ?? phone, accessToken);
    setBusy(false);
    if (!result.ok) {
      setMessage(result.message);
      if (result.retryAfterSeconds) { setResendAt(Date.now() + result.retryAfterSeconds * 1000); setNow(Date.now()); }
      return;
    }
    setSentTo(result.phone); setCode(''); setResendAt(Date.now() + RESEND_SECONDS * 1000); setNow(Date.now());
    setMessage(`Wir haben dir einen Code an ${formatMobile(result.phone)} geschickt. Er gilt 10 Minuten.`);
  }
  async function check() {
    if (busy) return;
    setBusy(true); setMessage('');
    const result = await verifyPhoneCode(supabase, tenantId, code);
    setBusy(false);
    if (result.ok) { setMessage(''); onVerified(result.phone); return; }
    setMessage(result.message);
    if (result.codeEnded) setCode('');
  }
  const wait = Math.max(0, Math.ceil((resendAt - now) / 1000));
  return <section className="account-section phone-verification" aria-labelledby="phone-verification-title">
    <h2 id="phone-verification-title">HANDYNUMMER BESTÄTIGEN</h2>
    <p>{status.required ? PHONE_REQUIRED_HINT : 'Mit bestätigter Handynummer sicherst du dein Kundenkonto; pro Person gibt es eines.'}</p>
    {!enabled ? <p className="form-message">{PHONE_UNAVAILABLE}</p>
      : sentTo ? <form className="account-form" onSubmit={event => { event.preventDefault(); void check(); }}>
        <label>Code aus der SMS<input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code}
          onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} /></label>
        <button disabled={busy || code.length !== 6}>BESTÄTIGEN</button>
        <div className="phone-verification-actions">
          <button className="text-button" type="button" disabled={busy || wait > 0} onClick={() => void send()}>{wait > 0 ? `Neuen Code senden (${wait} s)` : 'Neuen Code senden'}</button>
          <button className="text-button" type="button" disabled={busy} onClick={() => { setSentTo(null); setCode(''); setMessage(''); }}>Andere Nummer</button>
        </div>
      </form>
      : <form className="account-form" onSubmit={send}>
        <label>Handynummer<input type="tel" autoComplete="tel" placeholder="0151 23456789" value={phone} onChange={event => setPhone(event.target.value)} /></label>
        <button disabled={busy || !phone.trim() || wait > 0}>{wait > 0 ? `CODE PER SMS SENDEN (${wait} s)` : 'CODE PER SMS SENDEN'}</button>
        <p className="subtle-note">Wir schicken dir einen 6-stelligen Code per SMS. Nur deutsche Handynummern.</p>
      </form>}
    {message && <p className="form-message" role="status">{message}</p>}
  </section>;
}

// The note at the top of Mein Konto while a confirmed number is required and missing.
export function PhoneVerificationNotice({ status, onOpen }: { status: PhoneVerificationStatus | null; onOpen: () => void }) {
  if (!status?.required || status.verified) return null;
  return <div className="phone-verification-notice" role="note">
    <span>{PHONE_REQUIRED_HINT}</span>
    <button type="button" className="small-action" onClick={onOpen}>JETZT BESTÄTIGEN</button>
  </div>;
}
