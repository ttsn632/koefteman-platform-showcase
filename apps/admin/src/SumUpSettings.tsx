import { useEffect, useState } from 'react';
import { supabase } from './main';
import Panel from './ui/Panel';
import Notice from './ui/Notice';
import Button from './ui/Button';
import Switch from './ui/Switch';

// SumUp Solo Cloud API (docs/SUMUP.md): owner/admin paste API key + affiliate key + merchant code, pair the Solo
// with a pairing code from the device. Secrets go once to the Worker/Vault and are never shown again. Solo Lite
// cannot use this path — keep typing the amount on the terminal as fallback when Cloud API is off or unpaired.

export type SumUpState = {
  connected?: boolean; status?: string; enabled?: boolean; readerReady?: boolean;
  merchantCode?: string | null; affiliateAppId?: string | null;
  readerId?: string | null; readerName?: string | null; readerModel?: string | null;
};

const EMPTY = { merchantCode: '', apiKey: '', affiliateKey: '', affiliateAppId: 'de.koefteman.admin' };
const PAIR_EMPTY = { pairingCode: '', name: 'Theke' };

async function call<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const { data } = await supabase!.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Bitte melde dich erneut an.');
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ ...body, source: 'admin_ui' }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? 'SumUp-Aktion fehlgeschlagen.');
  return payload as T;
}

export function sumupCardStatus(state: SumUpState | null): string {
  if (!state?.connected) return 'Nicht verbunden';
  if (state.readerReady) return 'Verbunden';
  if (state.enabled !== true) return 'Manuell (Cloud API aus)';
  return 'Reader fehlt';
}

export function sumupCardDetail(state: SumUpState | null): string | null {
  if (!state?.connected) return null;
  if (state.readerReady) return state.readerName ? `Solo · ${state.readerName}` : 'Solo bereit';
  if (state.enabled !== true) return 'Theke tippt Betrag am Terminal';
  return 'Solo noch nicht gepaart';
}

export default function SumUpSettings({ tenantId, readOnly, onState }: {
  tenantId: string; readOnly: boolean; onState: (state: SumUpState) => void;
}) {
  const [state, setState] = useState<SumUpState | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [pair, setPair] = useState(PAIR_EMPTY);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  function apply(next: SumUpState) {
    setState(next);
    onState(next);
  }

  useEffect(() => {
    void call<SumUpState>('/api/sumup/status', { tenantId }).then(apply, error => setMessage(error.message));
  }, [tenantId]);

  async function run(action: () => Promise<void>) {
    setBusy(true); setMessage('');
    try { await action(); } catch (error) {
      setMessage(error instanceof Error ? error.message : 'SumUp-Aktion fehlgeschlagen.');
    } finally { setBusy(false); }
  }

  const save = () => run(async () => {
    const result = await call<SumUpState>('/api/sumup/connect', { tenantId, ...form });
    setForm(EMPTY);
    apply(result);
    setMessage('SumUp ist verbunden. Als Nächstes Solo per Pairing-Code koppeln.');
  });

  const disconnect = () => run(async () => {
    apply(await call<SumUpState>('/api/sumup/disconnect', { tenantId }));
    setMessage('SumUp wurde getrennt. Die Theke nutzt wieder die manuelle Kartenzahlung.');
  });

  const pairReader = () => run(async () => {
    const result = await call<SumUpState>('/api/sumup/pair', {
      tenantId, pairingCode: pair.pairingCode, name: pair.name || 'Theke',
    });
    setPair(PAIR_EMPTY);
    apply(result);
    setMessage(result.enabled === true
      ? 'Solo ist gepaart. An der Theke geht der Betrag direkt aufs Terminal.'
      : 'Solo ist gepaart. Zum Schluss „Cloud-API an der Theke nutzen“ einschalten.');
  });

  const unpair = () => run(async () => {
    apply(await call<SumUpState>('/api/sumup/unpair', { tenantId }));
    setMessage('Solo entkoppelt. Am Gerät unter Verbindungen → API noch „Trennen“ tippen.');
  });

  const toggleEnabled = (enabled: boolean) => run(async () => {
    apply(await call<SumUpState>('/api/sumup/enabled', { tenantId, enabled }));
    setMessage(enabled
      ? 'Cloud-API an der Theke aktiv (wenn ein Solo gepaart ist).'
      : 'Cloud-API aus: Theke tippt den Betrag wieder manuell am Terminal.');
  });

  const complete = Boolean(form.merchantCode.trim() && form.apiKey.trim() && form.affiliateKey.trim() && form.affiliateAppId.trim());
  const pairOk = PAIRING_OK(pair.pairingCode);

  return <>
    <Panel className="settings-card" title="SumUp Solo (Cloud API)"
      description="Betrag von der Theke direkt aufs Solo — ohne Tippen. Solo Lite kann das nicht; dafür bleibt die manuelle Bestätigung.">
      <Notice tone="warn">Zu kaufen: <strong>SumUp Solo</strong> (nicht Solo Lite). Cloud API laut SumUp nur für Solo und Go.
        Vor dem Gerätetest: Virtual Solo unter virtual-solo.sumup.com mit Sandbox-Händlerkonto.</Notice>
      <ol className="hellocash-steps">
        <li>Solo bestellen (SumUp Shop DE: „Solo Kartenterminal“). Gerät auspacken, WLAN (oder freigeschaltetes Mobilfunk) verbinden, am Solo ausloggen falls eingeloggt.</li>
        <li>In <a href="https://me.sumup.com" target="_blank" rel="noreferrer">me.sumup.com</a> → Einstellungen → Für Entwickler → Toolkit: <strong>API-Schlüssel</strong> (Secret) und <strong>Affiliate Key</strong> anlegen.
          Application-ID z. B. <code>de.koefteman.admin</code> (muss zur Affiliate-App-ID unten passen). Merchant Code steht im SumUp-Profil.</li>
        <li>Unten Merchant Code, API-Schlüssel und Affiliate Key eintragen → „Prüfen und speichern“. Der Schlüssel wird nicht wieder angezeigt.</li>
        <li>Am Solo (Firmware mindestens 3.3.39.0): oberes Menü → Verbindungen → WLAN → API → Verbinden → Pairing-Code (5 Min. gültig) hier eintragen und koppeln.</li>
        <li>Zum Schluss „Cloud-API an der Theke nutzen“ einschalten. Bis dahin bleibt die Theke beim Betrag-Tippen am Terminal (z. B. Solo Lite).</li>
        <li>An der Theke „Karte“: Betrag geht aufs Solo; nach erfolgreicher Zahlung bestätigt die Theke die Buchung (HelloCash-Beleg wie bisher).</li>
      </ol>
      {state?.connected && <Notice tone={state.readerId ? 'ok' : 'warn'} title="Verbunden">
        Merchant <code>{state.merchantCode}</code>
        {state.readerId ? <> · Reader <code>{state.readerName || state.readerId}</code>{state.readerModel ? ` (${state.readerModel})` : ''}</> : ' · noch kein Solo gepaart'}.
        Schlüssel sicher hinterlegt.
      </Notice>}
      <div className="form-grid">
        <label>Merchant Code<input value={form.merchantCode} disabled={busy || readOnly} autoComplete="off" spellCheck={false}
          placeholder={state?.merchantCode ?? 'z. B. MTEST00A'}
          onChange={e => setForm(f => ({ ...f, merchantCode: e.target.value }))} /></label>
        <label>API-Schlüssel<input type="password" value={form.apiKey} disabled={busy || readOnly} autoComplete="new-password"
          placeholder={state?.connected ? 'hinterlegt, zum Ersetzen neu eintragen' : ''}
          onChange={e => setForm(f => ({ ...f, apiKey: e.target.value }))} /></label>
        <label>Affiliate Key<input type="password" value={form.affiliateKey} disabled={busy || readOnly} autoComplete="new-password"
          placeholder={state?.connected ? 'hinterlegt, zum Ersetzen neu eintragen' : ''}
          onChange={e => setForm(f => ({ ...f, affiliateKey: e.target.value }))} /></label>
        <label>Affiliate App-ID<input value={form.affiliateAppId} disabled={busy || readOnly} autoComplete="off" spellCheck={false}
          onChange={e => setForm(f => ({ ...f, affiliateAppId: e.target.value }))} /></label>
      </div>
      <div className="settings-actions">
        <span>{message}</span>
        {state?.connected && <Button variant="danger" disabled={busy || readOnly} onClick={() => void disconnect()}>SumUp trennen</Button>}
        <Button busy={busy} disabled={busy || readOnly || !complete} onClick={() => void save()}>Prüfen und speichern</Button>
      </div>
    </Panel>

    {state?.connected && <Panel className="settings-card" title="Solo koppeln" description="Pairing-Code vom Gerät; danach Theke → Karte → Betrag aufs Solo.">
      <div className="form-grid">
        <label>Pairing-Code<input value={pair.pairingCode} disabled={busy || readOnly} autoComplete="off" spellCheck={false}
          placeholder="8–9 Zeichen vom Solo" onChange={e => setPair(p => ({ ...p, pairingCode: e.target.value.toUpperCase() }))} /></label>
        <label>Anzeigename<input value={pair.name} disabled={busy || readOnly} autoComplete="off"
          onChange={e => setPair(p => ({ ...p, name: e.target.value }))} /></label>
      </div>
      {state.connected && <Switch label="Cloud-API an der Theke nutzen"
        description="Aus = Betrag weiter manuell am Terminal tippen"
        checked={state.enabled === true} disabled={busy || readOnly}
        onChange={e => void toggleEnabled(e.target.checked)} />}
      <div className="settings-actions">
        {state.readerId && <Button variant="danger" disabled={busy || readOnly} onClick={() => void unpair()}>Solo entkoppeln</Button>}
        <Button busy={busy} disabled={busy || readOnly || !pairOk} onClick={() => void pairReader()}>Solo koppeln</Button>
      </div>
    </Panel>}
  </>;
}

function PAIRING_OK(code: string) {
  return /^[A-Za-z0-9]{8,9}$/.test(code.trim());
}
