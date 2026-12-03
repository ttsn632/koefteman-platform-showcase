import type { ReactNode } from 'react';
import { cardConditions, cardRule, COUNTING_NOTE, FREE_TERMS, GUEST_HINT, LOYALTY_TERMS_PATH, progressAriaLabel, progressLabel, remainingLead, rewardBadge, rewardChoices, rewardLabel, stampsShown, unitNoun, type LoyaltyCard, type LoyaltyStatus } from './loyalty';

export function RewardTag({ cardName }: { cardName: string }) { return <span className="loyalty-reward-tag">TREUEPRÄMIE{cardName ? ` · ${cardName}` : ''}</span>; }

// The card's rule and conditions, as the shop and the terms page show them.
export function CardRule({ card }: { card: LoyaltyCard }) {
  const conditions = cardConditions(card);
  return <>{card.description && <p className="loyalty-description">{card.description}</p>}<p>{cardRule(card)}</p>
    {conditions.length > 0 && <p className="loyalty-conditions">{conditions.join(' · ')}</p>}</>;
}

// Accent colours per card (--loyalty-accent-1..4 and the matching badge colours, shop-v2.css and themes/*.css): by the
// card's place in the list, so neighbouring cards differ and a card keeps its colour in the account and in the cart.
export const LOYALTY_ACCENTS = 4;
export function accentIndex(position: number) { return (position % LOYALTY_ACCENTS) + 1; }

// The progress ring: the stamps so far as an arc, the count inside. The element carries the progressbar role.
function ProgressRing({ card }: { card: LoyaltyCard }) {
  const required = card.stampsRequired;
  const percent = required > 0 ? Math.round(stampsShown(card) / required * 1000) / 10 : 0;
  return <div className="loyalty-ring" role="progressbar" aria-label={progressAriaLabel(card)} aria-valuemin={0} aria-valuemax={required} aria-valuenow={stampsShown(card)}>
    <svg viewBox="0 0 140 140" aria-hidden="true" focusable="false"><circle className="loyalty-ring-track" cx="70" cy="70" r="56" />
      {percent > 0 && <circle className="loyalty-ring-arc" cx="70" cy="70" r="56" pathLength={100} strokeDasharray={`${percent} 100`} transform="rotate(-90 70 70)" />}</svg>
    <span className="loyalty-ring-label" aria-hidden="true"><strong>{progressLabel(card)}</strong><span>{unitNoun(card, required)}</span></span></div>;
}

// One stamp card: ring, name, what is left and the reward as a badge, the rule below. A full card (reward ready) is
// highlighted with "VOLL!"; its button(s) come in as children.
function StampCard({ card, accent, children }: { card: LoyaltyCard; accent: number; children?: ReactNode }) {
  const full = stampsShown(card) >= card.stampsRequired && card.stampsRequired > 0;
  if (full) return <div className="loyalty-card is-full" data-accent={accent}>
    <div className="loyalty-card-head"><strong className="loyalty-card-name">{card.name}</strong>
      <span className="loyalty-full-badge" role="progressbar" aria-label={progressAriaLabel(card)} aria-valuemin={0} aria-valuemax={card.stampsRequired} aria-valuenow={stampsShown(card)}>VOLL!</span></div>
    <p className="loyalty-remaining">Deine Prämie wartet: {rewardBadge(card)}.</p><CardRule card={card} />{children}</div>;
  return <div className="loyalty-card" data-accent={accent}>
    <div className="loyalty-card-main"><ProgressRing card={card} />
      <div className="loyalty-card-text"><strong className="loyalty-card-name">{card.name}</strong>
        <span className="loyalty-remaining">{remainingLead(card)}</span><span className="loyalty-badge">{rewardBadge(card)}</span></div></div>
    <CardRule card={card} />{children}</div>;
}

// The redeem button, or one per reward when the card offers a choice.
function Redeem({ card, orderable, onRedeem }: { card: LoyaltyCard; orderable?: (productId: string) => boolean; onRedeem: (card: LoyaltyCard, productId: string) => void }) {
  const choices = rewardChoices(card, orderable);
  const button = (productId: string, label: string) => <button className="small-action loyalty-redeem" type="button" key={productId} onClick={() => onRedeem(card, productId)}>{label}</button>;
  if (choices.length === 1) return button(choices[0].id, `PRÄMIE EINLÖSEN · 1× ${rewardLabel(card, choices[0].id).toUpperCase()} GRATIS`);
  return <div className="loyalty-choice"><p>Wähle deine Prämie:</p>{choices.map(p => button(p.id, `1× ${rewardLabel(card, p.id).toUpperCase()} GRATIS`))}</div>;
}

// The customer's stamp cards. Signed in: progress per card, plus the redeem button(s) where the reward is ready
// (onRedeem with the chosen reward product) and what the current cart adds (extra). Guests: that only
// signed-in website orders count, the rules and the way to an account (accountHref, or onAccount in the checkout).
// compact: the smaller ring of the cart and the checkout; the account shows the large one. onRedeemInCart: the
// account's way to a full card's reward, which is redeemed in the shop's cart.
export function LoyaltyPanel({ status, redeemable = [], orderable, onRedeem, onRedeemInCart, extra, title = 'TREUEKARTE', accountHref = '/?account=1', onAccount, compact = true }: {
  status: LoyaltyStatus | null; redeemable?: LoyaltyCard[]; orderable?: (productId: string) => boolean; onRedeem?: (card: LoyaltyCard, productId: string) => void;
  onRedeemInCart?: () => void; extra?: (card: LoyaltyCard) => ReactNode; title?: string; accountHref?: string; onAccount?: () => void; compact?: boolean;
}) {
  if (!status || !status.cards.length) return null;
  const terms = <a className="loyalty-terms-link" href={LOYALTY_TERMS_PATH} target="_blank" rel="noopener noreferrer">Teilnahmebedingungen</a>;
  if (!status.signedIn) return <div className="loyalty-panel"><p className="loyalty-title">TREUEPROGRAMM</p><p className="loyalty-guest">{GUEST_HINT}</p>
    <ul className="loyalty-guest-cards">{status.cards.map(card => <li key={card.id}><strong>{card.name}</strong><CardRule card={card} /></li>)}</ul>
    {onAccount ? <button className="small-action loyalty-account" type="button" onClick={onAccount}>MIT KUNDENKONTO BESTELLEN</button>
      : <a className="small-action loyalty-account" href={accountHref}>KUNDENKONTO ANLEGEN ODER EINLOGGEN</a>}{terms}</div>;
  return <div className={`loyalty-panel ${compact ? 'is-compact' : 'is-large'}`}><p className="loyalty-title">{title}</p>
    {status.cards.map((card, position) => <StampCard card={card} accent={accentIndex(position)} key={card.id}>
      {extra?.(card)}
      {onRedeem && redeemable.some(c => c.id === card.id) && <Redeem card={card} orderable={orderable} onRedeem={onRedeem} />}
      {onRedeemInCart && card.rewardAvailable && rewardChoices(card).length > 0 && <button className="small-action loyalty-redeem" type="button" onClick={onRedeemInCart}>IM WARENKORB EINLÖSEN</button>}
    </StampCard>)}<p className="loyalty-note">{COUNTING_NOTE} {terms}</p></div>;
}

// Drafts until a lawyer has checked them (scout report 4.4; the restaurant's own terms replace DRAFT_TERMS). The
// reminder to have them checked is for the restaurant and appears only in the admin (Marketing → Treueprogramm).
const LOYALTY_SOON = 'Unser Treueprogramm startet bald.';
const DRAFT_TERMS: [string, string][] = [
  ['Teilnahme', 'Teilnehmen kann jede Person mit einem Kundenkonto in diesem Bestellshop. Die Teilnahme ist kostenlos und an das Kundenkonto gebunden.'],
  ['Was zählt', `${COUNTING_NOTE} Stornierte oder erstattete Bestellungen zählen nicht; was sie gebracht haben, wird wieder abgezogen. Welche Bestellungen und Produkte eine Karte zählt, steht bei der Karte.`],
  ['Prämie', `Ist eine Karte voll, löst du die Prämie bei einer späteren Bestellung über die Webseite mit deinem Kundenkonto ein. Die Prämie ist gratis, ${FREE_TERMS}. Pro Bestellung und Karte gibt es höchstens eine Prämie. Wird die Bestellung mit der Prämie storniert oder erstattet, bekommst du die Stempel zurück.`],
  ['Kein Geldwert', 'Stempel und Prämien sind persönlich, nicht übertragbar und nicht verkäuflich. Sie werden nicht in Geld ausgezahlt und nicht mit anderen Leistungen verrechnet.'],
  ['Änderung und Ende', 'Wir können Karten und Programm ändern oder beenden, kündigen das aber mindestens 4 Wochen vorher im Bestellshop an. Erreichte Prämien bleiben danach mindestens 3 Monate einlösbar. Gesammelte Stempel verfallen nicht ohne Vorwarnung.'],
  ['Missbrauch', 'Wer das Programm missbraucht, zum Beispiel mit mehreren Konten oder manipulierten Bestellungen, kann ausgeschlossen werden; bereits erschlichene Prämien entfallen.'],
  ['Konto löschen', 'Löschst du dein Kundenkonto, sind deine Bestellungen nicht mehr mit dir verbunden. Gesammelte Stempel und offene Prämien entfallen damit.'],
];
const DRAFT_PRIVACY = [
  'Für das Treueprogramm verarbeiten wir keine zusätzlichen Daten: Den Fortschritt berechnen wir bei jedem Aufruf aus den Bestellungen deines Kundenkontos (Bestellzeit, Bestellart, Zahlart, Produkte, Warenwert und Status). Eingelöste Prämien speichern wir zusammen mit der Bestellung. Rechtsgrundlage ist die Durchführung des Programms, an dem du mit deinem Kundenkonto teilnimmst (Art. 6 Abs. 1 lit. b DSGVO).',
  'Deinen Fortschritt siehst nur du in deinem Kundenkonto. Das Restaurant wertet das Programm nur in Summen aus; das Personal sieht an einer Bestellung nur, dass eine Position eine Treueprämie ist. Es gibt keine Ranglisten und kein zusätzliches Tracking für das Programm.',
  'Löschst du dein Kundenkonto, wird die Verbindung zwischen deinen Bestellungen und dir aufgehoben, und dein Fortschritt entfällt. Bestellungen selbst bewahren wir nur so lange auf, wie es gesetzliche Pflichten verlangen. Deine Rechte (Auskunft, Berichtigung, Löschung, Einschränkung, Widerspruch, Beschwerde bei einer Aufsichtsbehörde) stehen in der Datenschutzerklärung.',
];

// /treueprogramm: the terms of the programme (the restaurant's text, or the draft), the active cards with every
// condition, and the draft privacy section for the restaurant's Datenschutzerklärung; no operator notes. Without an active card the
// programme has not started yet: only a short note, no terms and no privacy section.
export function LoyaltyTerms({ status }: { status: LoyaltyStatus }) {
  if (!status.cards.length) return <article className="legal-document loyalty-terms">
    <p className="eyebrow">TREUEPROGRAMM</p><h1>Treueprogramm</h1>
    <div className="legal-body"><p>{LOYALTY_SOON}</p></div>
  </article>;
  const own = status.termsText ?? null;
  return <article className="legal-document loyalty-terms">
    <p className="eyebrow">TREUEPROGRAMM</p><h1>Teilnahmebedingungen</h1>
    {own ? <div className="legal-body">{own.split(/\n+/).filter(p => p.trim()).map((p, i) => <p key={i}>{p}</p>)}</div>
      : <div className="legal-body">{DRAFT_TERMS.map(([heading, body]) => <section key={heading}><h2>{heading}</h2><p>{body}</p></section>)}</div>}
    <div className="legal-body"><h2>Aktuelle Karten</h2>
      <ul className="loyalty-guest-cards">{status.cards.map(card => <li key={card.id}><strong>{card.name}</strong><CardRule card={card} /></li>)}</ul>
      <p>{COUNTING_NOTE}</p></div>
    <div className="legal-body"><h2>Datenschutz im Treueprogramm</h2>
      {DRAFT_PRIVACY.map((p, i) => <p key={i}>{p}</p>)}</div>
  </article>;
}
