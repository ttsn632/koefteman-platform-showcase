import { useEffect, useState } from 'react';
import { supabase } from './main';
import Panel from './ui/Panel';
import Notice from './ui/Notice';
import Switch from './ui/Switch';
import Button from './ui/Button';
import Field from './ui/Field';
import {
  AD_NAMES, PIXEL_LABELS, clearAdToken, isGoogle, formOf, formProblem, formatTime, saveAdChannel, testBlocker, withChannel,
  type AdChannel, type AdChannelsState, type AdForm, type AdProvider,
} from './adChannelModel';

// One ad channel (docs/WERBE_TRACKING.md): its IDs and switches (set_ad_channel_v1), the access token of the Meta
// Conversions API or TikTok Events API (sent once to the admin Worker, which keeps it in Vault; afterwards only
// "Hinterlegt"), and "Testereignis senden". The same RPCs and endpoints serve an API client or AI agent. With the
// channel and its browser events on, the shop shows the consent banner and loads that provider's pixel or Google tag
// only after consent; Meta/TikTok also send server purchase events when that switch is on (Google Ads: browser
// conversion only, Consent Mode v2; Google Analytics: GA4 in the banner category "Statistik", Consent Mode v2).
const STEPS: Record<AdProvider, string[]> = {
  meta: [
    'business.facebook.com → Events Manager → Datenquellen → Verbinden → Web: ein Dataset (Pixel) anlegen.',
    'Unter „Einstellungen“ die Dataset-ID kopieren und hier eintragen.',
    'Ebenfalls unter „Einstellungen“ → Conversions API → „Manuell einrichten“ → Zugriffsschlüssel generieren und unten hinterlegen.',
    'Im Reiter „Ereignisse testen“ den Test-Code (z. B. TEST12345) kopieren, hier mit Testmodus speichern und „Testereignis senden“.',
  ],
  tiktok: [
    'ads.tiktok.com → Tools → Events Manager → Web-Ereignisse → Einrichten → Manuell: einen Pixel anlegen.',
    'Den Pixel-Code kopieren und hier eintragen.',
    'Im Pixel unter „Einstellungen“ → Events API → „Zugriffstoken generieren“ und unten hinterlegen.',
    'Im Reiter „Ereignisse testen“ den Test-Code kopieren, hier mit Testmodus speichern und „Testereignis senden“.',
  ],
  google_ads: [
    'ads.google.com → Ziele → Conversions → Neue Conversion-Aktion → Website → manuell einrichten.',
    'Bei „Tag einrichten“ die Conversion-ID (AW-…) und das Conversion-Label kopieren und hier eintragen.',
    'Für erweiterte Conversions in Google Ads unter Ziele → Conversions → Einstellungen „Erweiterte Conversions“ (Google-Tag) aktivieren und hier „Erweiterter Abgleich“ anlassen.',
    'Google Ads braucht keinen Zugriffsschlüssel und hat keinen Test-Code: Mit dem Google Tag Assistant (tagassistant.google.com) den Shop öffnen, zustimmen und eine online bezahlte Testbestellung aufgeben; die Conversion erscheint dort.',
  ],
  google_analytics: [
    'analytics.google.com → Verwaltung → Property erstellen (Zeitzone und Währung des Restaurants), dann Datenstreams → Web: die Shop-Adresse als Stream anlegen.',
    'Im Datenstream die Mess-ID (G-…) kopieren und hier eintragen. Dort „Optimierte Analysen“ (erweiterte Messung) ausschalten: Der Shop meldet Seiten und Bestellschritte selbst, sonst zählt Google sie doppelt.',
    'In der Property unter Datenerhebung „Google Signale“ ausgeschaltet lassen und die Datenaufbewahrung auf 2 oder 14 Monate setzen.',
    'Geprüft wird im Browser: Shop öffnen, im Banner „Statistik“ erlauben und unter Berichte → Echtzeit (oder im Google Tag Assistant) den Besuch sehen.',
  ],
};

async function postAds(path: '/api/ads/token' | '/api/ads/test', body: Record<string, unknown>) {
  const { data } = await supabase!.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Bitte melde dich erneut an.');
  const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ ...body, source: 'admin_ui' }) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? 'Aktion fehlgeschlagen.');
  return payload as AdChannelsState & { ok?: boolean; verified?: boolean; message?: string };
}

export default function AdChannelSettings({ tenantId, provider, state, readOnly, onState }:
  { tenantId: string; provider: AdProvider; state: AdChannelsState; readOnly: boolean; onState: (next: AdChannelsState) => void }) {
  const channel = state.channels.find(c => c.provider === provider) as AdChannel;
  const [form, setForm] = useState<AdForm>(() => formOf(channel));
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState<'save' | 'token' | 'clear' | 'test' | null>(null);
  const [message, setMessage] = useState('');
  const [tokenMessage, setTokenMessage] = useState('');
  const [testMessage, setTestMessage] = useState('');
  useEffect(() => { setForm(formOf(channel)); setToken(''); setMessage(''); setTokenMessage(''); setTestMessage(''); }, [provider]);

  const locked = readOnly || !state.canEdit || busy !== null;
  const google = isGoogle(provider);
  const analytics = provider === 'google_analytics';
  const replace = (next: AdChannel) => onState(withChannel(state, next));
  const set = (patch: Partial<AdForm>) => setForm(f => ({ ...f, ...patch }));

  async function run(kind: NonNullable<typeof busy>, show: (text: string) => void, action: () => Promise<string>) {
    setBusy(kind); show('');
    try { show(await action()); } catch (error) { show(error instanceof Error ? error.message : 'Aktion fehlgeschlagen.'); } finally { setBusy(null); }
  }
  const save = () => {
    const problem = formProblem(provider, form);
    if (problem) { setMessage(problem); return; }
    void run('save', setMessage, async () => {
      const next = await saveAdChannel(supabase, tenantId, provider, form);
      replace(next); setForm(formOf(next));
      return next.enabled ? 'Gespeichert. Der Kanal ist eingeschaltet.' : 'Gespeichert.';
    });
  };
  const saveToken = () => void run('token', setTokenMessage, async () => {
    const result = await postAds('/api/ads/token', { tenantId, provider, token });
    setToken('');
    onState({ ...state, channels: result.channels });
    if (result.message) return result.message;
    return provider === 'meta' && result.verified ? 'Zugriffsschlüssel geprüft und hinterlegt.' : 'Zugriffsschlüssel hinterlegt. Mit „Testereignis senden“ prüfen.';
  });
  const clearToken = () => void run('clear', setTokenMessage, async () => {
    replace(await clearAdToken(supabase, tenantId, provider));
    return 'Zugriffsschlüssel entfernt.';
  });
  const sendTest = () => void run('test', setTestMessage, async () => {
    const result = await postAds('/api/ads/test', { tenantId, provider });
    onState({ ...state, channels: result.channels });
    return result.message ?? '';
  });

  const dirty = JSON.stringify(form) !== JSON.stringify(formOf(channel));
  const blocker = testBlocker(channel);
  return <>
    {analytics
      ? <Notice tone="info" title="Eingeschaltet zeigt der Shop das Einwilligungsbanner mit „Statistik“.">
        Mit Browser-Ereignissen lädt der Shop Google Analytics 4 (Consent Mode v2) erst, wenn ein Besucher der Statistik zustimmt, und meldet Seiten,
        Produkte, Warenkorb, Kasse und Käufe. Vorher die Datenschutzerklärung um {AD_NAMES[provider].name} ergänzen (Rechtstexte); erst danach einschalten.
      </Notice>
      : provider === 'google_ads'
      ? <Notice tone="info" title="Eingeschaltet zeigt der Shop das Einwilligungsbanner.">
        Mit Browser-Ereignissen lädt der Shop das Google-Tag (Consent Mode v2) erst, wenn ein Besucher zustimmt, und meldet online bezahlte Käufe als
        Conversion. Barbestellungen erreichen Google nicht (keine Server-Ereignisse). Vorher die Datenschutzerklärung um {AD_NAMES[provider].name} ergänzen
        (Rechtstexte); erst danach einschalten.
      </Notice>
      : <Notice tone="info" title="Eingeschaltet zeigt der Shop das Einwilligungsbanner.">
        Mit Browser-Ereignissen lädt der Shop den Pixel erst, wenn ein Besucher zustimmt; mit Server-Ereignissen meldet zusätzlich der Server den Kauf.
        Vorher die Datenschutzerklärung um {AD_NAMES[provider].name} ergänzen (Rechtstexte); erst danach einschalten.
      </Notice>}
    <Panel className="settings-card" title="Einrichten" description="So kommst du an die Angaben:">
      <ol>{STEPS[provider].map(step => <li key={step}>{step}</li>)}</ol>
    </Panel>
    <Panel className="settings-card" title="Einstellungen">
      <div className="form-grid">
        <Field label={PIXEL_LABELS[provider]}>{id => <input id={id} value={form.pixelId} disabled={locked} autoComplete="off" spellCheck={false}
          placeholder={analytics ? 'G-ABC123DEF4' : google ? 'AW-123456789' : ''} onChange={e => set({ pixelId: e.target.value })} />}</Field>
        {provider === 'google_ads' && <Field label="Conversion-Label">{id => <input id={id} value={form.conversionLabel} disabled={locked} autoComplete="off" spellCheck={false}
          onChange={e => set({ conversionLabel: e.target.value })} />}</Field>}
      </div>
      <div className="ad-channel-switches">
        <Switch label="Kanal eingeschaltet" description="Aus: Der Shop sendet nichts an diesen Anbieter." checked={form.enabled} disabled={locked}
          onChange={e => set({ enabled: e.target.checked })} />
        <Switch label="Browser-Ereignisse" description={analytics ? 'Google Analytics im Shop – nur nach Einwilligung der Besucher zur Statistik.' : google ? 'Google-Tag im Shop und Kauf als Conversion – nur nach Einwilligung der Besucher.' : 'Pixel im Shop – nur nach Einwilligung der Besucher.'} checked={form.browserEvents} disabled={locked}
          onChange={e => set({ browserEvents: e.target.checked })} />
        {!google && <Switch label="Server-Ereignisse" description={`Käufe zusätzlich vom Server (${provider === 'meta' ? 'Conversions API' : 'Events API'}) – nur mit Einwilligung, ohne Doppelzählung.`}
          checked={form.serverEvents} disabled={locked} onChange={e => set({ serverEvents: e.target.checked })} />}
        {!analytics && <Switch label="Erweiterter Abgleich" description={google ? 'Erweiterte Conversions: gehashte E-Mail und Telefonnummer mit der Conversion – nur mit Einwilligung.' : 'Gehashte E-Mail und Telefonnummer – nur mit Einwilligung.'} checked={form.advancedMatching} disabled={locked}
          onChange={e => set({ advancedMatching: e.target.checked })} />}
        {!google && <Switch label="Testmodus" description="Server-Ereignisse erscheinen nur unter „Ereignisse testen“. Nach erfolgreicher Prüfung ausschalten." checked={form.testMode}
          disabled={locked} onChange={e => set({ testMode: e.target.checked })} />}
      </div>
      {!google && <div className="form-grid">
        <Field label="Test-Code" hint="Aus dem Reiter „Ereignisse testen“.">{(id, describedBy) => <input id={id} aria-describedby={describedBy} value={form.testEventCode}
          disabled={locked} autoComplete="off" spellCheck={false} onChange={e => set({ testEventCode: e.target.value })} />}</Field>
      </div>}
      <div className="settings-actions"><span>{message}</span>
        <Button busy={busy === 'save'} disabled={locked || !dirty} onClick={save}>Speichern</Button></div>
    </Panel>
    {channel.supportsToken && <Panel className="settings-card" title="Zugriffsschlüssel"
      description={channel.tokenStored ? `Hinterlegt${channel.tokenVerifiedAt ? ` · geprüft ${formatTime(channel.tokenVerifiedAt)}` : ' · noch nicht geprüft'}` : 'Nicht hinterlegt. Für Server-Ereignisse nötig.'}>
      <p>Der Schlüssel wird verschlüsselt gespeichert und nie wieder angezeigt. Zum Ersetzen einfach einen neuen eintragen.</p>
      <div className="form-grid">
        <Field label="Zugriffsschlüssel">{id => <input id={id} type="password" value={token} disabled={locked} autoComplete="new-password"
          placeholder={channel.tokenStored ? 'hinterlegt, zum Ersetzen neu eintragen' : ''} onChange={e => setToken(e.target.value)} />}</Field>
      </div>
      <div className="settings-actions"><span>{tokenMessage}</span>
        {channel.tokenStored && <Button variant="danger" busy={busy === 'clear'} disabled={locked} onClick={clearToken}>Schlüssel entfernen</Button>}
        <Button busy={busy === 'token'} disabled={locked || !token.trim()} onClick={saveToken}>{provider === 'meta' ? 'Prüfen und speichern' : 'Speichern'}</Button></div>
    </Panel>}
    {channel.supportsTestCode && <Panel className="settings-card" title="Testereignis"
      description={channel.lastTestAt ? `Zuletzt ${formatTime(channel.lastTestAt)}: ${channel.lastTestOk ? 'angekommen' : 'abgelehnt'}` : 'Noch kein Testereignis gesendet.'}>
      <p>Sendet einen Test-Kauf über 0,01 € ohne Kundendaten. Er erscheint nur unter „Ereignisse testen“, nicht in der Auswertung.</p>
      <div className="settings-actions"><span>{testMessage || blocker}</span>
        <Button variant="secondary" busy={busy === 'test'} disabled={locked || blocker !== null || dirty} onClick={sendTest}>Testereignis senden</Button></div>
    </Panel>}
  </>;
}
