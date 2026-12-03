import { useEffect, useState } from 'react';
import { supabase } from './main';
import Panel from './ui/Panel';
import PageHeader from './ui/PageHeader';
import Button from './ui/Button';
import Notice from './ui/Notice';
import Icon, { type IconName } from './ui/Icon';
import StatusBadge, { type StatusTone } from './ui/StatusBadge';
import PayPalDirectSettings from './PayPalDirectSettings';
import HelloCashSettings from './HelloCashSettings';
import SumUpSettings, { sumupCardDetail, sumupCardStatus, type SumUpState } from './SumUpSettings';
import PrinterSettings from './PrinterSettings';
import { printersCardStatus, type PrinterList } from './printerModel';
import { cardDetail, cardStatus, type HelloCashState } from './helloCashModel';
import AdChannelSettings from './AdChannelSettings';
import { AD_NAMES, AD_PROVIDERS, adCardDetail, adCardStatus, loadAdChannels, type AdChannelsState, type AdProvider } from './adChannelModel';

// Integrations page (v2): a page head, then one card per external system in two groups (Betrieb und Zahlung,
// Werbe-Tracking). The settings of an integration open only on demand: a click on its card shows the integration's own
// view, whose page head has a way back to the cards; nothing is rendered below the cards. Same pattern for every integration (Stripe, PayPal, HelloCash, SumUp, Drucker, the ad channels). Lexware Office opens
// the Belege page, where its receipt address is set. The ad channels (Meta, TikTok, Google Ads, Google Analytics; docs/WERBE_TRACKING.md)
// have their own group and load their state here, through the same member RPC an API or AI client calls.
type CoreKey = 'stripe' | 'paypal' | 'hellocash' | 'sumup' | 'printers';
export type IntegrationKey = CoreKey | AdProvider;
const isAd = (key: IntegrationKey): key is AdProvider => (AD_PROVIDERS as string[]).includes(key);

export function statusTone(status: string): StatusTone {
  if (status === 'Verbunden') return 'ok';
  if (status === 'Einrichtung ausstehend' || status === 'Handlungsbedarf' || status === 'Aktion erforderlich') return 'warn';
  if (status === 'Token abgelehnt' || status === 'Fehler') return 'danger';
  return 'neutral';
}

// One integration card (v2): the system's icon tile and its status top, then name, what it does and a muted detail line.
function IntegrationCard({ name, description, status, detail, icon, onOpen }:
  { name: string; description: string; status: string; detail?: string | null; icon: IconName; onOpen?: () => void }) {
  const body = <>
    <span className="integration-card-head">
      <span className="integration-logo" aria-hidden="true"><Icon name={icon} size={18} /></span>
      <StatusBadge tone={statusTone(status)} dot>{status}</StatusBadge>
    </span>
    <span className="integration-name">{name}</span>
    <span className="integration-description">{description}</span>
    {detail && <span className="integration-detail-line">{detail}</span>}
  </>;
  if (!onOpen) return <div className="integration-card integration-card-disabled">{body}</div>;
  return <button type="button" className="integration-card" onClick={onOpen}>
    {body}<span className="sr-only">{status === 'Nicht verbunden' ? 'Einrichten' : 'Bearbeiten'}</span>
  </button>;
}

const CORE_NAMES: Record<CoreKey, { name: string; description: string }> = {
  stripe: { name: 'Stripe', description: 'Online-Zahlungen mit Stripe + Link' },
  paypal: { name: 'PayPal', description: 'PayPal Checkout' },
  hellocash: { name: 'HelloCash', description: 'Kasse: Online-Artikel und später Belege' },
  sumup: { name: 'SumUp Solo', description: 'Theke: Betrag direkt aufs Solo (Cloud API)' },
  printers: { name: 'Drucker', description: 'Epson-Bondrucker im Netzwerk (Server Direct Print)' },
};
const NAMES: Record<IntegrationKey, { name: string; description: string }> = { ...CORE_NAMES, ...AD_NAMES };
const ICON: Record<IntegrationKey, IconName> = { stripe: 'card', paypal: 'card', hellocash: 'theke', sumup: 'card', printers: 'printer', meta: 'statistics', tiktok: 'statistics', google_ads: 'statistics', google_analytics: 'statistics' };

async function startOnboarding(path: string, tenantId: string, fallback: string) {
  const { data } = await supabase!.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Bitte melde dich erneut an.');
  const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ tenantId, source: 'admin_ui' }) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? fallback);
  return payload;
}

export default function Integrations({ tenantId, readOnly, open, onOpen, stripeStatus, paypalStatus, onPaypalStatus, hellocash, onHellocash, sumup, onSumup, lexwareStatus, onOpenDocuments, paypalReturn, onPaypalReturnDone }: {
  tenantId: string | null; readOnly: boolean; open: IntegrationKey | null; onOpen: (key: IntegrationKey | null) => void;
  stripeStatus: string; paypalStatus: string; onPaypalStatus: (status: string) => void;
  hellocash: HelloCashState | null; onHellocash: (state: HelloCashState) => void;
  sumup: SumUpState | null; onSumup: (state: SumUpState) => void;
  lexwareStatus: string; onOpenDocuments: () => void;
  paypalReturn: boolean; onPaypalReturnDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [ads, setAds] = useState<AdChannelsState | null>(null);
  const [adsError, setAdsError] = useState('');
  const [printerStatus, setPrinterStatus] = useState('Nicht verbunden');
  useEffect(() => {
    setAds(null); setAdsError('');
    if (tenantId) void loadAdChannels(supabase, tenantId).then(setAds, error => setAdsError(error instanceof Error ? error.message : ''));
  }, [tenantId]);
  // The printers' card shows whether they ask for work; the settings view keeps it current while it is open.
  useEffect(() => {
    if (!tenantId || readOnly) return;
    void (supabase as any).rpc('list_tenant_printers_v1', { p_tenant_id: tenantId })
      .then(({ data }: { data: PrinterList | null }) => { if (data) setPrinterStatus(printersCardStatus(data)); });
  }, [tenantId, readOnly, open]);
  const hellocashStatus = cardStatus(hellocash);
  const adChannel = (key: AdProvider) => ads?.channels.find(c => c.provider === key);
  const statuses: Record<IntegrationKey, string> = { stripe: stripeStatus, paypal: paypalStatus, hellocash: hellocashStatus, sumup: sumupCardStatus(sumup), printers: printerStatus,
    meta: adCardStatus(adChannel('meta')), tiktok: adCardStatus(adChannel('tiktok')), google_ads: adCardStatus(adChannel('google_ads')),
    google_analytics: adCardStatus(adChannel('google_analytics')) };

  async function redirect(path: string, fallback: string) {
    if (!tenantId) return;
    setBusy(true); setMessage('');
    try {
      const payload = await startOnboarding(path, tenantId, fallback);
      if (!payload.url) throw new Error(fallback);
      window.location.assign(payload.url);
    } catch (error) { setMessage(error instanceof Error ? error.message : fallback); setBusy(false); }
  }
  async function completePayPal() {
    if (!tenantId) return;
    setBusy(true); setMessage('');
    try {
      const payload = await startOnboarding('/api/paypal/complete', tenantId, 'PayPal-Status konnte nicht übernommen werden.');
      onPaypalStatus(payload.connected ? 'Verbunden' : 'Einrichtung ausstehend');
      setMessage(payload.connected ? 'PayPal wurde verbunden.' : 'PayPal-Einrichtung ist noch nicht vollständig.');
      onPaypalReturnDone();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'PayPal-Status konnte nicht übernommen werden.'); }
    finally { setBusy(false); }
  }
  const show = (key: IntegrationKey | null) => { setMessage(''); onOpen(key); };

  if (!open) return <div className="settings-page integrations-page">
    <PageHeader title="Integrationen" description="Verbindungen zu Kasse, Zahlungen, Buchhaltung, Druckern und Werbung. Eine Karte öffnen, um sie einzurichten oder zu bearbeiten." />
    <div className="section-head"><h2>Betrieb und Zahlung</h2></div>
    <div className="integration-grid">
      {(Object.keys(CORE_NAMES) as CoreKey[]).map(key => <IntegrationCard key={key} {...NAMES[key]} icon={ICON[key]} status={statuses[key]}
        detail={key === 'hellocash' ? cardDetail(hellocash) : key === 'sumup' ? sumupCardDetail(sumup) : null} onOpen={() => show(key)} />)}
      <IntegrationCard name="Lexware Office" description="Buchhaltung: freigegebene Belege per E-Mail an den Belegempfang" icon="documents" status={lexwareStatus}
        detail="Wird unter „Belege“ eingerichtet" onOpen={onOpenDocuments} />
    </div>
    <div className="section-head"><h2>Werbe-Tracking</h2><p>Werbung auf Facebook, Instagram, TikTok und Google messen und mit Google Analytics auswerten. Lädt im Shop nur nach Einwilligung. Nur Inhaber und Admins richten das ein.</p></div>
    {adsError && <Notice tone="danger">{adsError}</Notice>}
    <div className="integration-grid">
      {AD_PROVIDERS.map(key => <IntegrationCard key={key} {...NAMES[key]} icon={ICON[key]} status={statuses[key]} detail={adCardDetail(adChannel(key))}
        onOpen={ads ? () => show(key) : undefined} />)}
    </div>
  </div>;

  return <div className="settings-page integration-view">
    <PageHeader back={{ label: 'Integrationen', onClick: () => show(null) }} title={NAMES[open].name} description={NAMES[open].description}
      actions={<StatusBadge tone={statusTone(statuses[open])} dot>{statuses[open]}</StatusBadge>} />
    {open === 'stripe' && <Panel className="settings-card" title="Stripe Connect" description={stripeStatus === 'Verbunden' ? 'Stripe ist für diesen Betrieb verbunden.' : 'Stripe-Einrichtung für diesen Betrieb.'}>
      <p>Stripe übernimmt die sichere Kontoerstellung, Identitätsprüfung und Auszahlungsdaten. API-Schlüssel werden nicht im Browser gespeichert.</p>
      <div className="settings-actions"><span>{message}</span>
        <Button busy={busy} disabled={readOnly} onClick={() => void redirect('/api/stripe/connect', 'Stripe Connect konnte nicht gestartet werden.')}>{stripeStatus === 'Verbunden' ? 'Stripe verwalten' : 'Stripe verbinden'}</Button>
      </div>
    </Panel>}
    {open === 'paypal' && <>
      {tenantId && <PayPalDirectSettings tenantId={tenantId} readOnly={readOnly} onStatus={onPaypalStatus} />}
      <Panel className="settings-card" title="Alternativ: PayPal-Partnerprogramm" description="PayPal übernimmt die Händler-Anmeldung und Berechtigungsfreigabe. Zugangsdaten werden nicht im Browser gespeichert. Nur verfügbar, wenn die Plattform beim PayPal-Partnerprogramm freigeschaltet ist.">
        {paypalReturn && <div className="settings-actions"><span>Zurück von PayPal: Verbindung jetzt prüfen und abschließen?</span>
          <Button busy={busy} disabled={readOnly} onClick={() => void completePayPal()}>PayPal-Verbindung abschließen</Button></div>}
        <div className="settings-actions"><span>{message}</span>
          <Button variant="secondary" busy={busy} disabled={readOnly} onClick={() => void redirect('/api/paypal/connect', 'PayPal Connect konnte nicht gestartet werden.')}>{paypalStatus === 'Verbunden' ? 'PayPal verwalten' : 'PayPal verbinden'}</Button>
        </div>
      </Panel>
    </>}
    {open === 'hellocash' && tenantId && <HelloCashSettings tenantId={tenantId} readOnly={readOnly} onState={onHellocash} />}
    {open === 'sumup' && tenantId && <SumUpSettings tenantId={tenantId} readOnly={readOnly} onState={onSumup} />}
    {open === 'printers' && tenantId && <PrinterSettings tenantId={tenantId} readOnly={readOnly} onStatus={setPrinterStatus} />}
    {isAd(open) && tenantId && ads && <AdChannelSettings key={open} tenantId={tenantId} provider={open} state={ads} readOnly={readOnly} onState={setAds} />}
  </div>;
}
