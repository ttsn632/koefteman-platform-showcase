import { useState, useSyncExternalStore } from 'react';
import { CONSENT_STORAGE_ENTRY, MARKETING_COOKIES, legalPage } from './legal';
import { CONSENT_SUMMARY, decisionCurrent, needsDecision, shopConsent, vendorCategory, type ConsentCategory, type ConsentChoice, type ConsentController, type ConsentSource, type TrackingConfig, type TrackingVendor } from './consent';
import type { StoredConsent } from './shopStorage';

// The shop's consent state (consent.ts); the banner, the footer link and /cookies follow it.
export function useShopConsent(controller: ConsentController = shopConsent) {
  return useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
}

const PRIVACY_WORD = /^(.*)(Datenschutzerklärung)(\.?)$/s;
function ConsentText({ text }: { text: string }) {
  const parts = PRIVACY_WORD.exec(text);
  return <p className="consent-text" id="consent-text">{parts ? <>{parts[1]}<a href={legalPage('datenschutz').path} target="_blank" rel="noopener noreferrer">{parts[2]}</a>{parts[3]}</> : text}</p>;
}

const details = (vendor: TrackingVendor) => <><strong>{vendor.name}</strong> {vendor.purpose}{vendor.company ? ` Anbieter: ${vendor.company}.` : ''}</>;

type EnabledConfig = Extract<TrackingConfig, { enabled: true }>;
const CATEGORIES: { key: ConsentCategory; label: string }[] = [{ key: 'statistics', label: 'Statistik' }, { key: 'marketing', label: 'Marketing' }];

// One category of the settings ("Statistik", "Marketing"): its switch turns all its vendors on or off; with more than
// one vendor each has its own switch below it as well.
function ConsentCategoryBox({ category, label, vendors, choice, onChoice }: {
  category: ConsentCategory; label: string; vendors: TrackingVendor[]; choice: ConsentChoice; onChoice: (next: ConsentChoice) => void;
}) {
  const on = vendors.filter(v => choice[v.provider] === true).length;
  const setAll = (allow: boolean) => onChoice({ ...choice, ...Object.fromEntries(vendors.map(v => [v.provider, allow])) });
  const id = `consent-category-${category}`;
  return <div className="consent-category" data-consent-category={category}>
    <div className="consent-category-head">
      <label htmlFor={id}>{label}</label>
      <input id={id} type="checkbox" name={id} checked={on === vendors.length} ref={el => { if (el) el.indeterminate = on > 0 && on < vendors.length; }}
        onChange={e => setAll(e.target.checked)} />
    </div>
    {vendors.map(vendor => <div className="consent-vendor" key={vendor.provider}>
      {vendors.length > 1 && <input id={`consent-${vendor.provider}`} type="checkbox" name={`consent-${vendor.provider}`} checked={choice[vendor.provider] === true}
        onChange={e => onChoice({ ...choice, [vendor.provider]: e.target.checked })} />}
      {vendors.length > 1 ? <label htmlFor={`consent-${vendor.provider}`}>{details(vendor)}</label> : <span>{details(vendor)}</span>}
    </div>)}
  </div>;
}

// The banner (owner's design, docs/WERBE_TRACKING.md): a small card at the bottom (desktop: bottom left, about 380 px)
// without an overlay, so the menu stays usable. First layer: "🍪 Cookies" with the short text, "Einstellungen" as a link,
// "Ablehnen" and "Akzeptieren" as the same button, side by side. Settings: Notwendig (always on), Statistik and
// Marketing, nothing chosen in advance, the full text, then "Alle ablehnen" and "Alle akzeptieren" (again the same
// button) and "Auswahl speichern".
export function ConsentBanner({ config, stored, settings, notice = null, now = Date.now(), onDecide, onSettings, onClose }: {
  config: EnabledConfig; stored: StoredConsent | null; settings: boolean; notice?: string | null; now?: number;
  onDecide: (choice: ConsentChoice, source: ConsentSource) => void; onSettings: () => void; onClose: () => void;
}) {
  const current = decisionCurrent(config, stored, now);
  const [choice, setChoice] = useState<ConsentChoice>(() => Object.fromEntries(config.channels.map(c => [c.provider, current && stored?.channels[c.provider] === true])));
  const source: ConsentSource = settings ? 'shop_settings' : 'shop_banner';
  const all = (allow: boolean) => Object.fromEntries(config.channels.map(c => [c.provider, allow])) as ConsentChoice;
  const actions = <div className="consent-actions">
    <button className="consent-button" type="button" data-consent="necessary" onClick={() => onDecide(all(false), source)}>{settings ? 'ALLE ABLEHNEN' : 'ABLEHNEN'}</button>
    <button className="consent-button" type="button" data-consent="all" onClick={() => onDecide(all(true), source)}>{settings ? 'ALLE AKZEPTIEREN' : 'AKZEPTIEREN'}</button>
  </div>;
  const noticeLine = notice && <p className="consent-notice" role="alert">{notice}</p>;
  if (!settings) return <section className="consent-banner" role="dialog" aria-modal="false" aria-labelledby="consent-title" aria-describedby="consent-summary" data-consent-layer="banner">
    <p className="consent-summary" id="consent-summary"><strong id="consent-title"><span aria-hidden="true">🍪 </span>Cookies</strong> · {config.summary || CONSENT_SUMMARY}{' '}
      <button className="consent-link" type="button" data-consent="settings" onClick={onSettings}>Einstellungen</button></p>
    {noticeLine}
    {actions}
  </section>;
  return <section className="consent-banner" role="dialog" aria-modal="false" aria-labelledby="consent-title" aria-describedby="consent-text" data-consent-layer="settings">
    <div className="consent-head">
      <p className="consent-eyebrow">COOKIE-EINSTELLUNGEN</p>
      {current && <button className="consent-close" type="button" data-consent="close" aria-label="Schließen" onClick={onClose}>
        <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><path d="M4 4l12 12M16 4L4 16" stroke="currentColor" strokeWidth="2.4" fill="none" /></svg></button>}
    </div>
    <h2 id="consent-title">Was darf mitlaufen?</h2>
    <div className="consent-categories">
      <div className="consent-category" data-consent-category="necessary">
        <div className="consent-category-head"><strong>Notwendig</strong><span className="consent-always">IMMER AN</span></div>
        <span>Warenkorb, Login, Bestellung, Sicherheit und diese Entscheidung. Dafür ist keine Einwilligung nötig.</span>
      </div>
      {CATEGORIES.map(({ key, label }) => {
        const vendors = config.vendors.filter(v => vendorCategory(v) === key);
        return vendors.length ? <ConsentCategoryBox key={key} category={key} label={label} vendors={vendors} choice={choice} onChoice={setChoice} /> : null;
      })}
    </div>
    <ConsentText text={config.text} />
    {noticeLine}
    {actions}
    <button className="consent-button consent-save" type="button" data-consent="save" onClick={() => onDecide(choice, source)}>AUSWAHL SPEICHERN</button>
  </section>;
}

// Shown on every page while the restaurant uses a channel: when a decision is due, or when the visitor opened the settings.
export function ShopConsent({ supabase, controller = shopConsent }: { supabase: any; controller?: ConsentController }) {
  const state = useShopConsent(controller);
  if (!state.config.enabled || (!state.settingsOpen && !needsDecision(state.config, state.stored) && !state.notice)) return null;
  return <ConsentBanner key={`${state.settingsOpen}:${state.stored?.decidedAt ?? 0}`} config={state.config} stored={state.stored} settings={state.settingsOpen} notice={state.notice}
    onDecide={(choice, source) => void controller.decide(choice, source, supabase)} onSettings={controller.openSettings} onClose={() => { controller.closeSettings(); controller.dismissNotice(); }} />;
}

// "Cookie-Einstellungen" in the footer of every page, only while the restaurant uses a channel.
export function CookieSettingsLink({ controller = shopConsent }: { controller?: ConsentController }) {
  const state = useShopConsent(controller);
  if (!state.config.enabled) return null;
  return <button className="footer-link-button" type="button" onClick={controller.openSettings}>Cookie-Einstellungen</button>;
}

// /cookies while the restaurant uses a channel: the stored decision and, per vendor, the cookies its pixel sets only
// after consent, with the button to change or withdraw it.
export function TrackingStorageInfo({ config, onSettings }: { config: EnabledConfig; onSettings: () => void }) {
  return <>
    <h2>{config.vendors.some(v => vendorCategory(v) === 'statistics') ? 'Statistik und Werbung' : 'Werbung'} (nur mit deiner Einwilligung)</h2>
    <p>Die folgenden Cookies und Einträge entstehen erst, wenn du im Cookie-Banner zugestimmt hast; vorher wird kein Pixel und kein Tag geladen. Du kannst deine Entscheidung jederzeit ändern oder widerrufen. Bei einem Widerruf löschen wir diese Cookies und Einträge und laden die Seite ohne Pixel neu.</p>
    <table><thead><tr><th>Cookie</th><th>Anbieter und Zweck</th><th>Speicherdauer</th></tr></thead><tbody>
      {config.vendors.flatMap(vendor => MARKETING_COOKIES[vendor.provider].map(cookie => <tr key={`${vendor.provider}:${cookie.cookie}`}>
        <td><code>{cookie.cookie}</code><br /><small>{cookie.storage ?? 'Cookie'}</small></td><td>{vendor.name}{vendor.company ? ` (${vendor.company})` : ''}: {cookie.purpose}</td><td>{cookie.lifetime}</td></tr>))}
    </tbody></table>
    <p><button className="checkout-button" type="button" onClick={onSettings}>COOKIE-EINSTELLUNGEN ÄNDERN</button></p>
    <p className="legal-updated">Deine Entscheidung steht in <code>{CONSENT_STORAGE_ENTRY.key}</code> (siehe oben).</p>
  </>;
}
