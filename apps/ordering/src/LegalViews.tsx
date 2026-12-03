import { CONSENT_STORAGE_ENTRY, LEGAL_PAGES, REFERRAL_TERMS_PATH, STORAGE_INFO_PATH, STORAGE_INVENTORY, legalPage, sanitizeLegalHtml, type LegalPage, type LegalText } from './legal';
import { CookieSettingsLink, TrackingStorageInfo } from './ConsentViews';
import type { TrackingConfig } from './consent';
import { RAFFLE_TERMS_PATH, isStudentOfferHost } from './schueler';

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('de-DE', { dateStyle: 'long' }).format(date);
}

// One legal text, or a clear placeholder while the restaurant has not configured it.
export function LegalDocument({ page, text }: { page: LegalPage; text: LegalText | null }) {
  if (!text) return <article className="legal-document legal-missing" data-legal-missing={page.type}>
    <p className="eyebrow">RECHTLICHES</p><h1>{page.label}</h1>
    <p className="legal-placeholder">Dieser Rechtstext wurde vom Restaurant noch nicht hinterlegt. Bitte wende dich bei Fragen direkt an das Restaurant.</p>
  </article>;
  const updated = formatDate(text.updatedAt);
  return <article className="legal-document">
    <p className="eyebrow">RECHTLICHES</p><h1>{text.title}</h1>
    <div className="legal-body" dangerouslySetInnerHTML={{ __html: sanitizeLegalHtml(text.html) }} />
    {updated && <p className="legal-updated">Stand: {updated}</p>}
  </article>;
}

// tracking: the restaurant's ad channels (docs/WERBE_TRACKING.md). Without one the shop sets no cookies at all.
export function StorageInfo({ tracking = { enabled: false }, onSettings = () => {} }: { tracking?: TrackingConfig; onSettings?: () => void } = {}) {
  const entries = tracking.enabled ? [...STORAGE_INVENTORY, CONSENT_STORAGE_ENTRY] : STORAGE_INVENTORY;
  return <article className="legal-document">
    <p className="eyebrow">RECHTLICHES</p><h1>Cookies und lokale Speicherung</h1>
    <div className="legal-body">
      {tracking.enabled
        ? <p>Dieser Bestellshop setzt Cookies, Werbe-Pixel und Statistik-Tags nur mit deiner Einwilligung ein (unten, „nur mit deiner Einwilligung“). Ohne Einwilligung speichert er nur die folgenden Einträge im Speicher deines Browsers, die für den Warenkorb, die Bestellung, das Kundenkonto und deine Entscheidung im Cookie-Banner technisch unbedingt erforderlich sind (§ 25 Abs. 2 Nr. 2 TDDDG). Dafür ist keine Einwilligung nötig.</p>
        : <p>Dieser Bestellshop setzt keine Cookies und keine Analyse-, Werbe- oder Tracking-Dienste ein. Er speichert nur die folgenden Einträge im Speicher deines Browsers, die für den Warenkorb, die Bestellung und das Kundenkonto technisch unbedingt erforderlich sind (§ 25 Abs. 2 Nr. 2 TDDDG). Dafür ist keine Einwilligung nötig.</p>}
      <table><thead><tr><th>Eintrag</th><th>Zweck</th><th>Speicherdauer</th></tr></thead><tbody>
        {entries.map(entry => <tr key={entry.key}><td><code>{entry.key}</code><br /><small>{entry.storage}</small></td><td>{entry.purpose}</td><td>{entry.lifetime}</td></tr>)}
      </tbody></table>
      {tracking.enabled && <TrackingStorageInfo config={tracking} onSettings={onSettings} />}
      <p>Du kannst diese Einträge jederzeit über die Einstellungen deines Browsers löschen. Bei der Zahlung wirst du zu Stripe oder PayPal weitergeleitet, bei der Anmeldung mit Google oder Apple zu Google bzw. Apple; dort gelten deren Datenschutzhinweise. Mehr dazu in der <a href={legalPage('datenschutz').path}>Datenschutzerklärung</a>.</p>
    </div>
  </article>;
}

// newsletter: the restaurant offers the newsletter sign-up (docs/KUNDEN_NEWSLETTER.md); the shop's start page knows it.
// referral: Freunde werben is on (docs/EMPFEHLUNGEN.md): its terms, which live on their own page, not in the AGB.
export function SiteFooter({ newsletter = false, referral = false }: { newsletter?: boolean; referral?: boolean } = {}) {
  return <footer className="site-footer"><nav aria-label="Rechtliches">
    {LEGAL_PAGES.map(page => <a key={page.type} href={page.path}>{page.label}</a>)}
    <a href={STORAGE_INFO_PATH}>Cookies</a>
    <CookieSettingsLink />
    {newsletter && <a href="/newsletter">Newsletter</a>}
    {referral && <a href={REFERRAL_TERMS_PATH}>Freunde werben</a>}
    {typeof location !== 'undefined' && isStudentOfferHost(location.hostname) && <a href={RAFFLE_TERMS_PATH}>Teilnahmebedingungen</a>}
  </nav></footer>;
}

// AGB are part of the contract when the customer is referred to them and can take note of them when
// ordering (§ 305 Abs. 2 BGB); a notice right above the button does that, no checkbox is needed. The
// Widerrufsbelehrung and the privacy notice are information only. Links open in a new tab so the checkout stays.
export function CheckoutLegalNotice() {
  const link = (page: LegalPage) => <a href={page.path} target="_blank" rel="noopener noreferrer">{page.label}</a>;
  return <p className="legal-notice">Mit deiner Bestellung akzeptierst du unsere {link(legalPage('agb'))}. Informationen zu deinem Widerrufsrecht findest du in der {link(legalPage('widerruf'))}, zur Verarbeitung deiner Daten in der {link(legalPage('datenschutz'))}.</p>;
}

// § 312j Abs. 3 BGB: the button that places the order must say that it obliges to pay.
export function PlaceOrderButton({ submitting, disabled }: { submitting: boolean; disabled: boolean }) {
  return <button className="place-order-button" disabled={disabled} type="submit">{submitting ? 'WIRD VERARBEITET …' : 'ZAHLUNGSPFLICHTIG BESTELLEN →'}</button>;
}
