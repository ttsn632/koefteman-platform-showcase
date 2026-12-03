import { useEffect, useState } from 'react';
import type { CartQuote } from './cartQuote';
import { countdownText, nextThreshold, offerConditions, offerValueText, thresholdText, type StorefrontOffer } from './offers';
import { phoneOfferHint } from './phoneVerification';

// The server's time now (offers.ts: clockOffsetMs), ticking every second while a countdown is shown.
export function useServerNow(clockOffsetMs: number, ticking: boolean) {
  const [now, setNow] = useState(() => Date.now() + clockOffsetMs);
  useEffect(() => {
    setNow(Date.now() + clockOffsetMs);
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now() + clockOffsetMs), 1000);
    return () => clearInterval(timer);
  }, [clockOffsetMs, ticking]);
  return now;
}

function Countdown({ endsAt, now }: { endsAt: number | null; now: number }) {
  const text = countdownText(endsAt, now);
  return text ? <span className="offer-countdown" role="timer">{text}</span> : null;
}

// One offer: label, value, conditions and, when it ends, the countdown.
export function OfferCard({ offer, currency, now, detailed = false }: { offer: StorefrontOffer; currency: string; now: number; detailed?: boolean }) {
  const conditions = offerConditions(offer, currency);
  return <article className="offer-card">
    <p className="offer-value">{offerValueText(offer, currency)}</p>
    <h3 className="offer-label">{offer.label}</h3>
    {conditions.length > 0 && (detailed
      ? <ul className="offer-conditions">{conditions.map(line => <li key={line}>{line}</li>)}</ul>
      : <p className="offer-conditions-line">{conditions.join(' · ')}</p>)}
    <Countdown endsAt={offer.endsAt} now={now} />
    {detailed && offer.endsAt !== null && <p className="offer-ends">Gültig bis {new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' }).format(offer.endsAt)} Uhr</p>}
  </article>;
}

// The page "Angebote" (#angebote): every running offer with its conditions; codes are redeemed in the cart.
export function OffersPage({ offers, currency, now, onBack }: { offers: StorefrontOffer[]; currency: string; now: number; onBack: () => void }) {
  return <main className="offers-page">
    <button type="button" className="back-link" onClick={onBack}>← ZUR SPEISEKARTE</button>
    <section className="checkout-heading"><p className="eyebrow">AKTUELL</p><h1>Angebote</h1></section>
    {offers.length ? <div className="offers-grid">{offers.map(offer => <OfferCard key={offer.id} offer={offer} currency={currency} now={now} detailed />)}</div>
      : <p className="ordering-empty">Gerade gibt es keine Angebote. Schau bald wieder vorbei.</p>}
    <p className="offers-page-note">Angebote gelten automatisch, sobald dein Warenkorb die Bedingungen erfüllt; welche gelten, siehst du im Warenkorb. Einen Gutscheincode löst du im Warenkorb oder an der Kasse ein.</p>
    <button type="button" className="checkout-button offers-page-cta" onClick={onBack}>JETZT BESTELLEN →</button>
  </main>;
}

// "Noch 3,50 € bis ...": the gap to the automatic promotion the quote names next (offers.ts: nextThreshold); and, when a
// new-customer offer waits for the confirmed mobile number (reason needs_verified_phone), where to confirm it.
export function ThresholdHint({ quote, offers, currency }: { quote: CartQuote | null; offers: readonly StorefrontOffer[]; currency: string }) {
  const threshold = nextThreshold(quote, offers);
  const phone = quote?.ok ? phoneOfferHint(quote.notApplied) : null;
  return <>{threshold && <p className="offer-threshold" role="status">{thresholdText(threshold, currency)}</p>}
    {phone && <p className="offer-threshold offer-phone-hint" role="status">{phone}</p>}</>;
}

// The coupon field of the cart and the checkout: the code goes to the quote and the order; the note says what the server
// decided. onSignIn: the code needs a customer account (couponNeedsSignIn); the note gets a way to sign in or register
// that keeps the code.
export function CouponField({ code, note, applied, onRedeem, onSignIn }: { code: string; note: string | null; applied: boolean; onRedeem: (code: string) => void; onSignIn?: () => void }) {
  const [input, setInput] = useState('');
  return <div className="coupon-field">{code ? <div className="coupon-applied"><span>Gutschein <strong>{code}</strong></span><button type="button" onClick={() => { onRedeem(''); setInput(''); }}>ENTFERNEN</button></div>
    : <div className="coupon-entry"><input aria-label="Gutscheincode" placeholder="Gutscheincode" autoComplete="off" maxLength={40} value={input} onChange={event => setInput(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); onRedeem(input.trim()); } }} />
      <button type="button" className="small-action" disabled={!input.trim()} onClick={() => onRedeem(input.trim())}>EINLÖSEN</button></div>}
    {code && note && <p className={`coupon-note ${applied ? '' : 'coupon-note-problem'}`} role="status">{note}</p>}
    {code && onSignIn && <button type="button" className="coupon-sign-in" onClick={onSignIn}>EINLOGGEN ODER REGISTRIEREN</button>}</div>;
}
