// Kundendisplay (docs/KUNDENDISPLAY.md): the page on the iPad facing the customer (kueche.koefteman.example/kundendisplay).
// Read-only: once paired with a 6-digit code from the Theke it shows that Theke's cart live (line items with their
// ingredients/sauce, unit prices, the total large), "Bitte am Kartenterminal zahlen" while the card is due, "Danke! Deine
// Nr. …" after the sale, and the slideshow of flyers when idle. No sign-in, no staff identity on the device: it keeps only
// its display token and calls three RPCs with the public anon key (claim_customer_display_v1, get_customer_display_v1,
// get_customer_display_slides_v1). It never writes anything and never sees customer data (the state holds none).
// Digitaler Bon (202611291431): on "Danke" the QR code of the sale's digital receipt and, if the business has one, a
// second QR code (e.g. "Konto anlegen & Gewinnspiel-Lose sichern"); "Fertig" (a tap, only on this iPad) or 60 seconds
// bring back the idle screen, the next sale at the Theke at once.
// Flyer (202611301201): idle is a slideshow of the business's flyers (or, until it has one to show, its logo, the shop's
// menus and a raffle notice while the raffle runs), one slide every 8 seconds; the customer can swipe left/right or tap a
// dot, and the slideshow waits 15 seconds before it moves on. A sale at the Theke shows the cart at once; afterwards the
// slideshow continues where it was. White with Köfteman's paper beige as the accent.
// Live mitschauen (202611302300): while the Theke configures a product or menu it stands on top of the cart as "Wird
// zusammengestellt" (picture, name, base price, each choice with its surcharge, the item's price) and the total becomes
// the subtotal with it; adding it puts it in the list, cancelling removes it.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type SyntheticEvent, type TouchEvent } from 'react';
import { normalizeSupabaseUrl } from '@koefteman/database/supabase-url';
import {
  DISPLAY_POLL_MS, DISPLAY_RETRY_MS, DISPLAY_TEXTS, DISPLAY_TOKEN_STORAGE, SLIDES_REFRESH_MS, displayScreen, euro, isDisplayToken,
  normalizePairCode, pairMessage, parseDisplaySlides, parseDisplayView, raffleDeadline, slideAfter, slideDelay, slideKey, swipeStep,
  publicImageUrl, thanksKey, type DisplayBuilding, type DisplayChoice, type DisplaySignup, type DisplaySlide, type DisplayView, type SlideTiming,
} from './customerDisplayModel';
import { QR_QUIET_ZONE, qrSvgPath } from './qrCode';
import { CUSTOMER_DISPLAY_BADGE } from './demoModeModel';

// timing: only the tests pass it (a faster slideshow); the page uses 8 and 15 seconds.
export type DisplayConfig = { supabaseUrl: string; anonKey: string; timing?: SlideTiming };

function readToken(): string | null {
  try { const t = localStorage.getItem(DISPLAY_TOKEN_STORAGE); return isDisplayToken(t) ? t : null; } catch { return null; }
}
function writeToken(token: string | null) {
  try { if (token) localStorage.setItem(DISPLAY_TOKEN_STORAGE, token); else localStorage.removeItem(DISPLAY_TOKEN_STORAGE); } catch { /* not kept */ }
}

// One RPC with the anon key only (no session): PostgREST runs it as anon. The configured URL may already end in
// /rest/v1 (as the build's VITE_SUPABASE_URL does), the same URL the Supabase client accepts.
async function rpc(config: DisplayConfig, name: string, args: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(`${normalizeSupabaseUrl(config.supabaseUrl)}/rest/v1/rpc/${name}`, {
    method: 'POST', headers: { apikey: config.anonKey, 'content-type': 'application/json' }, body: JSON.stringify(args), cache: 'no-store',
  });
  if (!res.ok) throw new Error(`rpc ${res.status}`);
  return res.json();
}

// The screen stays on while the display is open (Safari 16.4+; ignored where not supported).
function useWakeLock() {
  useEffect(() => {
    type Lock = { release(): Promise<void> };
    const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<Lock> } };
    if (!nav.wakeLock) return;
    let lock: Lock | null = null;
    const take = () => { if (document.visibilityState === 'visible') nav.wakeLock!.request('screen').then(l => { lock = l; }, () => {}); };
    take();
    document.addEventListener('visibilitychange', take);
    return () => { document.removeEventListener('visibilitychange', take); void lock?.release().catch(() => {}); };
  }, []);
}

export default function CustomerDisplay({ config }: { config: DisplayConfig }) {
  const [token, setToken] = useState<string | null>(readToken);
  const [view, setView] = useState<DisplayView | null>(null);
  const [offline, setOffline] = useState(false);
  // The "Danke" the customer ended with "Fertig" (thanksKey); the next sale's "Danke" shows again.
  const [doneWith, setDoneWith] = useState<string | null>(null);
  // The slideshow: its slides (read every 5 minutes) and where it stands, kept here so a sale in between does not
  // restart it. byCustomer: the customer moved it (swipe or dot), so this slide stays longer; turn restarts the timer.
  const [slides, setSlides] = useState<DisplaySlide[] | null>(null);
  const [slide, setSlide] = useState({ index: 0, byCustomer: false, turn: 0 });
  useWakeLock();

  const forget = useCallback(() => { writeToken(null); setToken(null); setView(null); }, []);

  useEffect(() => {
    if (!token) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      let wait = DISPLAY_POLL_MS;
      try {
        const raw = await rpc(config, 'get_customer_display_v1', { p_token: token });
        if (!alive) return;
        const next = parseDisplayView(raw);
        if (!next) { forget(); return; }
        setView(next); setOffline(false);
      } catch {
        if (!alive) return;
        setOffline(true); wait = DISPLAY_RETRY_MS;
      }
      if (alive) timer = setTimeout(() => { void tick(); }, wait);
    };
    void tick();
    return () => { alive = false; clearTimeout(timer); };
  }, [token, config, forget]);

  // The slides: at once, then every 5 minutes. A failed read keeps the slides shown (or the logo slide at first); a
  // database without the flyer migration answers 404 and leaves the logo slide.
  useEffect(() => {
    if (!token) return;
    let alive = true;
    const storageBase = normalizeSupabaseUrl(config.supabaseUrl);
    const load = async () => {
      try {
        const raw = await rpc(config, 'get_customer_display_slides_v1', { p_token: token });
        if (alive) setSlides(parseDisplaySlides(raw, storageBase));
      } catch {
        if (alive) setSlides(s => s ?? parseDisplaySlides(null, storageBase));
      }
    };
    void load();
    const timer = setInterval(() => { void load(); }, SLIDES_REFRESH_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [token, config]);

  if (!token) return <PairScreen config={config} onPaired={t => { writeToken(t); setToken(t); }} />;
  if (!view) return <main className="cd cd-idle" aria-busy="true"><p className="cd-status">{offline ? DISPLAY_TEXTS.offline : ''}</p></main>;
  const shown = displayScreen(view.state, view.ageSeconds);
  const screen = shown === 'thanks' && doneWith === thanksKey(view.state) ? 'idle' : shown;
  const shownSlides = slides ?? [{ kind: 'brand' as const }];
  return <>
    {screen === 'idle' && <IdleScreen view={view} slides={shownSlides} at={slide} timing={config.timing}
      onMove={(index, byCustomer) => setSlide(s => ({ index, byCustomer, turn: s.turn + 1 }))} />}
    {screen === 'thanks' && <ThanksScreen number={view.state.orderNumber ?? null} receiptUrl={view.state.receiptUrl ?? null}
      signup={view.signup} onDone={() => setDoneWith(thanksKey(view.state))} />}
    {(screen === 'cart' || screen === 'card' || screen === 'cash') && <CartScreen view={view} screen={screen} storageBase={normalizeSupabaseUrl(config.supabaseUrl)} />}
    {offline && <p className="cd-offline" role="status">{DISPLAY_TEXTS.offline}</p>}
    {view.demoMode && <p className="cd-demo" role="status">{CUSTOMER_DISPLAY_BADGE}</p>}
  </>;
}

// No icon set (or offline): no broken picture, the name stands alone.
const hideImage = (event: SyntheticEvent<HTMLImageElement>) => { event.currentTarget.hidden = true; };

function logoSrc(view: DisplayView) {
  return `/icons/icon-512.png?tenant=${encodeURIComponent(view.tenantId)}`;
}

type SlidePlace = { index: number; byCustomer: boolean; turn: number };

// The idle slideshow. The timer restarts with every move (turn), so a swipe or a tap on a dot always gets the full pause.
export function IdleScreen({ view, slides, at, timing, onMove }: {
  view: DisplayView; slides: DisplaySlide[]; at: SlidePlace; timing?: SlideTiming; onMove: (index: number, byCustomer: boolean) => void;
}) {
  const count = slides.length;
  const index = count ? at.index % count : 0;
  const current = slides[index] ?? { kind: 'brand' as const };
  const move = useRef(onMove);
  move.current = onMove;
  // The way the last move went: the next slide comes in from the right, the previous one from the left.
  const way = useRef<1 | -1>(1);
  const start = useRef<{ x: number; y: number } | null>(null);
  const [drag, setDrag] = useState(0);
  const go = (to: number, step: 1 | -1, byCustomer: boolean) => { way.current = step; move.current(to, byCustomer); };

  useEffect(() => {
    if (count < 2) return;
    const timer = setTimeout(() => go(slideAfter(index, count, 1), 1, false), slideDelay(at.byCustomer, timing));
    return () => clearTimeout(timer);
  }, [index, count, at.byCustomer, at.turn, timing]);

  const point = (event: TouchEvent) => event.changedTouches[0] ?? null;
  const onTouchStart = (event: TouchEvent) => { const t = point(event); start.current = t ? { x: t.clientX, y: t.clientY } : null; };
  const onTouchMove = (event: TouchEvent) => {
    const t = point(event), s = start.current;
    if (t && s && count > 1 && Math.abs(t.clientX - s.x) > Math.abs(t.clientY - s.y)) setDrag(t.clientX - s.x);
  };
  const onTouchEnd = (event: TouchEvent) => {
    const t = point(event), s = start.current;
    start.current = null; setDrag(0);
    if (!t || !s || count < 2) return;
    const step = swipeStep(t.clientX - s.x, t.clientY - s.y);
    if (step) go(slideAfter(index, count, step), step, true);
  };
  const onTouchCancel = () => { start.current = null; setDrag(0); };

  return <main className="cd cd-idle" aria-roledescription="Karussell" aria-label={DISPLAY_TEXTS.slides}
    onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchCancel}>
    <div className="cd-stage">
      <section key={`${slideKey(current)}#${index}`} className={`cd-slide cd-slide-${current.kind} ${way.current < 0 ? 'cd-from-left' : 'cd-from-right'}${drag ? ' cd-dragging' : ''}`}
        style={drag ? { transform: `translateX(${drag}px)` } : undefined} aria-roledescription="Folie" aria-label={DISPLAY_TEXTS.slide(index + 1, count)}>
        <SlideView slide={current} view={view} />
      </section>
    </div>
    {count > 1 && <nav className="cd-dots" aria-label={DISPLAY_TEXTS.slides}>
      {slides.map((s, i) => <button key={`${slideKey(s)}#${i}`} type="button" className={i === index ? 'on' : ''} aria-label={DISPLAY_TEXTS.slide(i + 1, count)}
        aria-current={i === index ? 'true' : undefined} onClick={() => { if (i !== index) go(i, i > index ? 1 : -1, true); }} />)}
    </nav>}
  </main>;
}

function SlideView({ slide, view }: { slide: DisplaySlide; view: DisplayView }) {
  if (slide.kind === 'flyer') {
    return <img className="cd-flyer" src={slide.src} alt={slide.title || 'Flyer'} width={slide.width} height={slide.height} draggable={false} />;
  }
  if (slide.kind === 'brand') {
    return <div className="cd-brand-slide">
      <img className="cd-logo" src={logoSrc(view)} alt="" width={512} height={512} onError={hideImage} />
      <h1 className="cd-brand">{view.tenantName}</h1>
    </div>;
  }
  const head = <header className="cd-slide-head">
    <img className="cd-head-logo" src={logoSrc(view)} alt="" width={64} height={64} onError={hideImage} />
    <span>{view.tenantName}</span>
  </header>;
  if (slide.kind === 'menu') {
    return <article className="cd-card cd-menu-card">
      {head}
      <div className="cd-menu-body">
        {slide.image && <img className="cd-menu-photo" src={slide.image} alt="" width={1200} height={900} onError={hideImage} draggable={false} />}
        <div className="cd-menu-text">
          <span className="cd-kicker">{DISPLAY_TEXTS.menu}</span>
          <h2 className="cd-menu-name">{slide.name}</h2>
          <p className="cd-menu-price">{euro(slide.priceCents)}</p>
        </div>
      </div>
    </article>;
  }
  return <article className="cd-card cd-raffle-card">
    {head}
    <div className="cd-raffle-body">
      <div className="cd-raffle-text">
        <h2 className="cd-raffle-title">{DISPLAY_TEXTS.raffleTitle}</h2>
        <p>{DISPLAY_TEXTS.raffleText}</p>
        <p className="cd-raffle-deadline">{raffleDeadline(slide.closesAt)}</p>
      </div>
      {slide.url && <QrCard value={slide.url} title={slide.label ?? DISPLAY_TEXTS.raffleTitle} hint={DISPLAY_TEXTS.receiptHint} />}
    </div>
  </article>;
}

function ThanksScreen({ number, receiptUrl, signup, onDone }: {
  number: number | null; receiptUrl: string | null; signup: DisplaySignup | null; onDone: () => void;
}) {
  const codes = receiptUrl || signup;
  return <main className={`cd cd-thanks${codes ? ' cd-thanks-codes' : ''}`} aria-live="polite">
    <div className="cd-thanks-head">
      <p className="cd-thanks-title">{DISPLAY_TEXTS.thanks}</p>
      {number !== null && <p className="cd-thanks-number">{DISPLAY_TEXTS.thanksNumber(number)}</p>}
    </div>
    {codes && <div className="cd-codes">
      {receiptUrl && <QrCard value={receiptUrl} title={DISPLAY_TEXTS.receipt} hint={DISPLAY_TEXTS.receiptHint} main />}
      {signup && <QrCard value={signup.url} title={signup.label} hint={DISPLAY_TEXTS.receiptHint} />}
    </div>}
    <button type="button" className="cd-done" onClick={onDone}>{DISPLAY_TEXTS.done}</button>
  </main>;
}

export function QrCard({ value, title, hint, main = false }: { value: string; title: string; hint: string; main?: boolean }) {
  const qr = useMemo(() => qrSvgPath(value), [value]);
  const box = qr.size + 2 * QR_QUIET_ZONE;
  return <figure className={`cd-qr${main ? ' cd-qr-main' : ''}`}>
    <svg viewBox={`${-QR_QUIET_ZONE} ${-QR_QUIET_ZONE} ${box} ${box}`} role="img" aria-label={`QR-Code: ${title}`} shapeRendering="crispEdges">
      <rect x={-QR_QUIET_ZONE} y={-QR_QUIET_ZONE} width={box} height={box} fill="#fff" />
      <path d={qr.path} fill="#000" />
    </svg>
    <figcaption><strong>{title}</strong><span>{hint}</span></figcaption>
  </figure>;
}

function CartScreen({ view, screen, storageBase }: { view: DisplayView; screen: 'cart' | 'card' | 'cash'; storageBase: string }) {
  const items = view.state.items ?? [];
  const building = view.state.building ?? null;
  // With a product being put together: the subtotal holds it and its Pfand, so nothing jumps when it is added.
  const buildingDeposit = building?.depositCents ?? 0;
  const total = (view.state.totalCents ?? 0) + (building?.priceCents ?? 0) + buildingDeposit;
  const deposit = (view.state.depositCents ?? 0) + buildingDeposit;
  const list = useRef<HTMLOListElement>(null);
  // The newest line is in view (it is added at the end).
  useEffect(() => { list.current?.lastElementChild?.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [items.length]);
  return <main className={`cd cd-cart cd-${screen}${building ? ' cd-building-on' : ''}`}>
    <header className="cd-head">
      <img className="cd-head-logo" src={logoSrc(view)} alt="" width={64} height={64} onError={hideImage} />
      <span>{view.tenantName}</span>
    </header>
    <div className="cd-list">
      {building && <BuildingCard building={building} storageBase={storageBase} />}
      <ol className="cd-items" ref={list} aria-label="Deine Bestellung">
        {items.map((item, i) => <li key={i} className="cd-item">
          <span className="cd-qty">{item.quantity}×</span>
          <span className="cd-item-text">
            <strong>{item.name}</strong>
            {item.details.length > 0 && <span className="cd-details">{item.details.join(' · ')}</span>}
            {item.quantity > 1 && <span className="cd-unit">je {euro(item.unitCents)}</span>}
          </span>
          <span className="cd-price">{euro(item.lineCents)}</span>
        </li>)}
      </ol>
    </div>
    <section className="cd-sum" aria-live="polite">
      <span className="cd-sum-label">{building ? DISPLAY_TEXTS.subtotal : DISPLAY_TEXTS.total}{deposit > 0 && <small>inkl. {euro(deposit)} Pfand</small>}</span>
      <strong className="cd-total">{euro(total)}</strong>
      {screen === 'card' && <p className="cd-pay cd-pay-card"><CardGlyph />{DISPLAY_TEXTS.card}</p>}
      {screen === 'cash' && <p className="cd-pay">{DISPLAY_TEXTS.cash}</p>}
    </section>
  </main>;
}

// A choice's amount: a surcharge "+0,50 €"; a discount "−1,29 €"; in a menu priced as the sum of its products (noBase)
// a product's own single price "8,90 €" (its options stay surcharges).
function choiceAmount(c: DisplayChoice, noBase: boolean): string {
  if (c.cents < 0) return `−${euro(-c.cents)}`;
  return noBase && !c.sub ? euro(c.cents) : `+${euro(c.cents)}`;
}

// The product or menu being put together at the Theke: picture, name, base price, each choice (a menu's products with
// their own options under them) with its surcharge, and the item's price so far.
function BuildingCard({ building, storageBase }: { building: DisplayBuilding; storageBase: string }) {
  const src = building.image ? publicImageUrl(storageBase, building.image.bucket, building.image.path) : null;
  return <section className="cd-building" aria-live="polite" aria-label={DISPLAY_TEXTS.building}>
    <p className="cd-building-kicker">{DISPLAY_TEXTS.building}{building.step && <span> · {building.step}</span>}</p>
    <div className="cd-building-main">
      {src && <img key={src} className="cd-building-photo" src={src} alt="" width={160} height={160} onError={hideImage} draggable={false} />}
      <div className="cd-building-text">
        <strong className="cd-building-name">{building.name}</strong>
        {!building.noBase && <span className="cd-building-base">{euro(building.baseCents)}</span>}
      </div>
      <strong className="cd-building-price">{euro(building.priceCents)}</strong>
    </div>
    {building.choices.length > 0 && <ul className="cd-choices">
      {building.choices.map((c, i) => <li key={`${i}:${c.group}:${c.text}`} className={`cd-choice${c.sub ? ' sub' : ''}`}>
        <span className="cd-choice-text">{c.group && <small>{c.group}</small>}{c.text}</span>
        {c.cents !== 0 && <span className={`cd-choice-price${c.cents < 0 ? ' minus' : ''}`}>{choiceAmount(c, !!building.noBase)}</span>}
      </li>)}
    </ul>}
  </section>;
}

function CardGlyph() {
  return <svg className="cd-glyph" viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20" />
  </svg>;
}

function PairScreen({ config, onPaired }: { config: DisplayConfig; onPaired: (token: string) => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (code.length !== 6 || busy) return;
    setBusy(true); setMessage('');
    try {
      const raw = await rpc(config, 'claim_customer_display_v1', { p_code: code }) as { ok?: unknown; token?: unknown } | null;
      if (raw?.ok === true && isDisplayToken(raw.token)) { onPaired(raw.token); return; }
      setMessage(pairMessage(raw)); setCode('');
    } catch {
      setMessage(DISPLAY_TEXTS.pairUnavailable);
    } finally {
      setBusy(false);
    }
  }
  return <main className="cd cd-pair">
    <form className="cd-pair-card" onSubmit={e => void submit(e)}>
      <h1>{DISPLAY_TEXTS.pairTitle}</h1>
      <p>{DISPLAY_TEXTS.pairHint}</p>
      <input className="cd-code" value={code} onChange={e => setCode(normalizePairCode(e.target.value))} inputMode="numeric" autoComplete="one-time-code"
        pattern="[0-9]{6}" maxLength={6} placeholder="000000" aria-label="Code" autoFocus />
      {message && <p className="cd-pair-error" role="alert">{message}</p>}
      <button type="submit" className="cd-pair-button" disabled={code.length !== 6 || busy}>{busy ? 'Bitte warten …' : 'Koppeln'}</button>
    </form>
  </main>;
}
