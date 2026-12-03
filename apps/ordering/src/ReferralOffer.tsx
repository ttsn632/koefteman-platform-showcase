import { useEffect, useRef, useState, type ReactNode } from 'react';
import { loadMyReferral, notePromptShown, promptsAfterOrder, referralLink, REFERRAL_TERMS_PATH, rewardText, shortMoney, whatsAppShareUrl, whatsAppText,
  type MyReferral, type OfferImage, type ReferralPromo, type ShopOffer } from './referral';
import { WhatsAppIcon } from './WhatsAppIcon';

type Rpc = Parameters<typeof loadMyReferral>[0];

// A small modal in the shop's look (docs/EMPFEHLUNGEN.md): Escape, the backdrop and "Später" close it; the first
// action has the focus.
function OfferModal({ labelId, onClose, children, className = '' }: { labelId: string; onClose: () => void; children: ReactNode; className?: string }) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return <div className="offer-dialog-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <section ref={box} className={`offer-dialog ${className}`} role="dialog" aria-modal="true" aria-labelledby={labelId}>
      <button type="button" className="offer-dialog-close" aria-label="Schließen" onClick={onClose}>×</button>
      {children}
    </section>
  </div>;
}

// The offer's price as the banner and its dialog say it: "2 €" (and "statt 5,50 €"), or the coupon's label when one
// piece alone does not show a price.
export type OfferView = { offer: ShopOffer; productName: string; priceCents: number | null; wasCents: number; image: OfferImage | null };

// The banner at the very top of the shop, in the card style of the menu banners: the business's image while it says
// exactly this offer, else drawn from the data (product, price, old price).
export function OfferBanner({ view, money, onOpen }: { view: OfferView; money: (cents: number) => string; onOpen: () => void }) {
  const price = view.priceCents !== null ? shortMoney(view.priceCents, money) : null;
  const label = price ? `${view.productName} für ${price} statt ${money(view.wasCents)}` : `${view.productName}: ${view.offer.label}`;
  return <section className="offer-banner" aria-label="Dein Angebot">
    <article className="mc welcome-offer-card">
      <button type="button" className="mc-hit offer-hit" onClick={onOpen}><span className="sr-only">{label}. Angebot ansehen</span>
        {view.image ? <img className="mc-img offer-image" src={view.image.src} width={view.image.width} height={view.image.height} alt="" />
          : <span className="offer-plain" aria-hidden="true"><span className="offer-plain-copy"><span className="mc-tag">{view.offer.kind === 'welcome' ? 'Willkommen' : 'Nur für dich'}</span>
            <span className="offer-plain-title">{view.productName}</span><span className="offer-plain-sub">{price ? `für ${price}` : view.offer.label}</span></span>
            {price && <span className="offer-badge"><b>{price}</b><s>{money(view.wasCents)}</s></span>}</span>}
      </button>
    </article>
  </section>;
}

// The promo card on the start page (referralPromo), in the place and card style of the offer banner: the business's
// image while it says exactly these rewards (like a menu banner, then without a caption repeating it), else drawn from
// the data with what both get below it; always "Jetzt Freunde einladen" (Mein Konto → Freunde werben; guests sign in
// or register first). The button's text names both rewards on every card.
export function ReferralPromoCard({ promo, money, onInvite }: { promo: ReferralPromo; money: (cents: number) => string; onInvite: () => void }) {
  const price = promo.priceCents !== null ? shortMoney(promo.priceCents, money) : null;
  const min = promo.minOrderCents > 0 ? ` ab ${money(promo.minOrderCents)}` : '';
  const drawsProduct = Boolean(promo.productName && price);
  const text = <>{promo.friend && <>Dein Freund bekommt: <strong>{promo.friend}</strong>. </>}Du bekommst: <strong>{promo.own}</strong>, sobald die erste Bestellung{min} {promo.friend ? 'deines Freundes' : 'eines Freundes über deinen Link'} abgeholt ist.</>;
  return <section className="offer-banner referral-promo" aria-label="Freunde werben">
    <article className="mc referral-promo-card">
      <button type="button" className="mc-hit referral-promo-hit" onClick={onInvite}>
        {promo.image ? <><img className="mc-img offer-image" src={promo.image.src} width={promo.image.width} height={promo.image.height} alt="" /><span className="sr-only">Freunde werben. {text}</span></>
          : <span className="offer-plain" aria-hidden="true"><span className="offer-plain-copy"><span className="mc-tag">{drawsProduct ? 'Für deine Freunde' : 'Freunde werben'}</span>
            <span className="offer-plain-title">{drawsProduct ? promo.productName : 'Freunde werben'}</span>
            <span className="offer-plain-sub">{drawsProduct ? `für ${price}` : `Du bekommst ${promo.own}`}</span></span>
            {drawsProduct && <span className="offer-badge"><b>{price}</b>{promo.wasCents > promo.priceCents! && <s>{money(promo.wasCents)}</s>}</span>}</span>}
        <span className="referral-promo-cap">
          {!promo.image && <><span className="referral-promo-title">Freunde werben</span><span className="referral-promo-text">{text}</span></>}
          <span className="referral-promo-cta">Jetzt Freunde einladen</span>
        </span>
      </button>
    </article>
  </section>;
}

// Tapping the banner: what the customer gets, "Ab in den Wagen" (the product into the cart with the code, the cart
// opens with the price) and the terms.
export function OfferDialog({ view, money, busy, error, onTake, onClose }: { view: OfferView; money: (cents: number) => string; busy: boolean; error: string; onTake: () => void; onClose: () => void }) {
  const price = view.priceCents !== null ? shortMoney(view.priceCents, money) : null;
  const welcome = view.offer.kind === 'welcome';
  return <OfferModal labelId="offer-title" onClose={onClose}>
    {view.image && <img className="offer-dialog-image" src={view.image.src} width={view.image.width} height={view.image.height} alt="" />}
    <p className="eyebrow">{welcome ? 'DEIN WILLKOMMENSGESCHENK' : 'NUR FÜR DEIN KUNDENKONTO'}</p>
    <h2 id="offer-title">{price ? `Dein ${view.productName} für ${price}` : `Dein ${view.offer.label}`}</h2>
    <p>{welcome ? 'Schön, dass du über die Einladung deines Freundes da bist. ' : ''}
      {price ? <>Bei deiner nächsten Bestellung bekommst du einmal {view.productName} für <strong>{price}</strong> statt {money(view.wasCents)}.</> : <>Einmal für deine Bestellung: <strong>{view.offer.label}</strong>.</>}
      {' '}Gilt nur mit deinem Kundenkonto. Wir legen es dir in den Warenkorb, der Preis steht dort.</p>
    {error && <p className="offer-dialog-error" role="alert">{error}</p>}
    <div className="offer-dialog-actions">
      <button type="button" className="offer-dialog-take" data-autofocus disabled={busy} aria-busy={busy || undefined} onClick={onTake}>{busy ? 'EINEN MOMENT …' : 'AB IN DEN WAGEN'}</button>
      <button type="button" className="offer-dialog-later" onClick={onClose}>SPÄTER</button>
    </div>
    <a className="offer-dialog-terms" href={REFERRAL_TERMS_PATH} target="_blank" rel="noopener noreferrer">Teilnahmebedingungen</a>
  </OfferModal>;
}

// After an order: "Werbe jetzt deine Freunde" with the rewards as the restaurant set them (labels from the program,
// nothing fixed), "Per WhatsApp teilen" with the usual ready-made text and "Später".
export function ReferralPrompt({ info, shopName, origin, money, onClose }: { info: MyReferral; shopName: string; origin: string; money: (cents: number) => string; onClose: () => void }) {
  if (!info.code) return null;
  const link = referralLink(origin, info.code);
  const min = info.minOrderCents > 0 ? ` ab ${money(info.minOrderCents)}` : '';
  return <OfferModal labelId="referral-prompt-title" className="referral-prompt" onClose={onClose}>
    <p className="eyebrow">FREUNDE WERBEN</p>
    <h2 id="referral-prompt-title">Werbe jetzt deine Freunde</h2>
    <p>Für jede erste Bestellung{min} eines Freundes über deinen Link bekommst du: <strong>{rewardText(info.referrerReward, money)}</strong>.
      {info.inviteeReward && <> Dein Freund bekommt: <strong>{rewardText(info.inviteeReward, money)}</strong>.</>}</p>
    <div className="offer-dialog-actions">
      <a className="offer-dialog-take referral-whatsapp" data-autofocus href={whatsAppShareUrl(whatsAppText(info, shopName, link, money))} target="_blank" rel="noopener noreferrer" onClick={onClose}><WhatsAppIcon />PER WHATSAPP TEILEN</a>
      <button type="button" className="offer-dialog-later" onClick={onClose}>SPÄTER</button>
    </div>
    <a className="offer-dialog-terms" href={REFERRAL_TERMS_PATH} target="_blank" rel="noopener noreferrer">Teilnahmebedingungen</a>
  </OfferModal>;
}

// On the order confirmation (cash orders and the return from Stripe / PayPal once paid): the program loads without the
// device id (no signals); signed-in customers with a code see the prompt at most once a day, guests nothing.
export function ReferralAfterOrder({ supabase, tenantId, shopName, currency }: { supabase: Rpc | null; tenantId: string; shopName: string; currency: string }) {
  const [info, setInfo] = useState<MyReferral | null>(null);
  const money = (cents: number) => new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(cents / 100);
  useEffect(() => {
    if (!supabase) return;
    let live = true;
    void loadMyReferral(supabase, tenantId, localStorage, false).then(loaded => {
      if (!live || !loaded) return;
      const storage = (() => { try { return localStorage; } catch { return null; } })();
      if (!storage || !promptsAfterOrder(loaded, storage)) return;
      notePromptShown(loaded, storage);
      setInfo(loaded);
    });
    return () => { live = false; };
  }, [supabase, tenantId]);
  if (!info) return null;
  return <ReferralPrompt info={info} shopName={shopName} origin={window.location.origin} money={money} onClose={() => setInfo(null)} />;
}
