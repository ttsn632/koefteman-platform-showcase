import { useEffect, useState } from 'react';
import { supabase } from './main';

// PayPal direct mode (docs/PAYPAL_DIREKT.md): the restaurant enters the credentials of its own PayPal Business
// REST app. Uses the same admin Worker endpoints an API or AI client with a member token would call. The
// secret is only sent once to the Worker, which stores it in Vault; it is never shown again.
type DirectStatus = {
  mode?: string; status?: string; connected?: boolean; environment?: 'live' | 'sandbox'; credentialsEnvironment?: string | null;
  environmentMatches?: boolean; clientId?: string | null; webhookId?: string | null; verifiedAt?: string | null;
};
const EMPTY_FORM = { clientId: '', clientSecret: '', webhookId: '' };
const ENVIRONMENT_LABELS: Record<string, string> = { live: 'Live (echte Zahlungen)', sandbox: 'Sandbox (Testmodus, kein echtes Geld)' };

async function call(path: string, body: Record<string, unknown>) {
  const { data } = await supabase!.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Bitte melde dich erneut an.');
  const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ ...body, source: 'admin_ui' }) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? 'PayPal-Aktion fehlgeschlagen.');
  return payload as DirectStatus;
}

export default function PayPalDirectSettings({ tenantId, readOnly, onStatus }: { tenantId: string; readOnly: boolean; onStatus: (label: string) => void }) {
  const [state, setState] = useState<DirectStatus | null>(null);
  const [domain, setDomain] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  function apply(next: DirectStatus) {
    setState(next);
    onStatus(next.connected ? 'Verbunden' : next.status === 'pending' ? 'Einrichtung ausstehend' : 'Nicht verbunden');
  }
  useEffect(() => {
    void call('/api/paypal/status', { tenantId }).then(apply, error => setMessage(error.message));
    void (supabase as any)?.from('tenants').select('domain').eq('id', tenantId).maybeSingle().then(({ data }: { data: { domain?: string | null } | null }) => setDomain(data?.domain ?? null));
  }, [tenantId]);

  async function run(action: () => Promise<void>) {
    setBusy(true); setMessage('');
    try { await action(); } catch (error) { setMessage(error instanceof Error ? error.message : 'PayPal-Aktion fehlgeschlagen.'); } finally { setBusy(false); }
  }
  const save = () => run(async () => {
    const result = await call('/api/paypal/direct', { tenantId, ...form });
    setForm(EMPTY_FORM);
    apply(result);
    setMessage('PayPal ist verbunden. Zahlungen gehen direkt auf dein PayPal-Konto.');
  });
  const disconnect = () => run(async () => { apply(await call('/api/paypal/disconnect', { tenantId })); setMessage('PayPal wurde getrennt. Der Shop bietet PayPal nicht mehr an.'); });

  const environment = state?.environment ?? 'live';
  const where = environment === 'live' ? 'Live' : 'Sandbox';
  const webhookUrl = `https://${domain ?? '<deine-shop-adresse>'}/api/paypal/webhook`;
  const direct = state?.mode === 'direct';
  const complete = Boolean(form.clientId.trim() && form.clientSecret.trim() && form.webhookId.trim());
  return <div className="settings-card">
    <h3>Eigenes PayPal-Geschäftskonto verbinden</h3>
    <p>Du trägst die Zugangsdaten deiner eigenen PayPal-App ein. Zahlungen gehen direkt auf dein PayPal-Geschäftskonto. Umgebung: <strong>{ENVIRONMENT_LABELS[environment]}</strong>.</p>
    {direct && state?.connected && <div className="security-notice">Verbunden mit der PayPal-App mit Client-ID <code>{state.clientId}</code> · Webhook-ID <code>{state.webhookId}</code>. Das Secret ist sicher hinterlegt und wird nicht mehr angezeigt.</div>}
    {direct && state?.environmentMatches === false && <div className="error-banner" role="alert">Die hinterlegten Zugangsdaten gehören zur {state.credentialsEnvironment === 'live' ? 'Live' : 'Sandbox'}-Umgebung, der Shop läuft aber im Modus {where}. PayPal wird im Shop nicht angeboten, bis du Zugangsdaten einer {where}-App speicherst.</div>}
    <ol>
      <li>Auf <a href="https://developer.paypal.com/dashboard/applications" target="_blank" rel="noreferrer">developer.paypal.com</a> mit dem PayPal-Geschäftskonto anmelden, oben auf <strong>{where}</strong> umschalten, unter „Apps &amp; Credentials“ eine App anlegen („Create App“, Typ „Merchant“).</li>
      <li>Client-ID und Secret der App kopieren und unten eintragen.</li>
      <li>In der App unter „Webhooks“ einen Webhook anlegen: URL <code>{webhookUrl}</code>, Ereignisse „Payment capture completed“, „Payment capture denied“ und „Payment capture pending“ (PAYMENT.CAPTURE.COMPLETED, .DENIED, .PENDING).</li>
      <li>Die angezeigte Webhook-ID kopieren und unten eintragen. Dann „Prüfen und speichern“.</li>
    </ol>
    <div className="form-grid">
      <label>Client-ID<input value={form.clientId} disabled={busy || readOnly} autoComplete="off" spellCheck={false} onChange={e => setForm(f => ({ ...f, clientId: e.target.value }))} /></label>
      <label>Secret<input type="password" value={form.clientSecret} disabled={busy || readOnly} autoComplete="new-password" placeholder={direct && state?.connected ? 'hinterlegt, zum Ersetzen neu eintragen' : ''} onChange={e => setForm(f => ({ ...f, clientSecret: e.target.value }))} /></label>
      <label>Webhook-ID<input value={form.webhookId} disabled={busy || readOnly} autoComplete="off" spellCheck={false} onChange={e => setForm(f => ({ ...f, webhookId: e.target.value }))} /></label>
    </div>
    <div className="settings-actions">
      <span>{message}</span>
      {state?.status && state.status !== 'not_connected' && <button type="button" className="danger-secondary" disabled={busy || readOnly} onClick={() => void disconnect()}>PayPal trennen</button>}
      <button type="button" disabled={busy || readOnly || !complete} onClick={() => void save()}>{busy ? 'PayPal wird geprüft …' : 'Prüfen und speichern'}</button>
    </div>
  </div>;
}
