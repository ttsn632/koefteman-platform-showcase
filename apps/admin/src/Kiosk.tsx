// Self-service kiosk (docs/KIOSK.md): the page on the Windows tablet where the customer orders and pays by themselves
// (kueche.koefteman.example/kiosk, full screen / Chrome kiosk mode). Paired once with a 6-digit code from the admin; no
// sign-in, no staff identity on the device: it keeps only its kiosk token and copies of its kiosk state and the public
// assortment (kioskCache.ts, shown at once on every start and read again in the background). It reads the public shop
// catalogue with the anon key (as the shop does), configures products and menus in the shop's own dialog, step by step
// and never scrolling (KioskConfigurator; the same prices and checks as the shop and the Theke, thekeDraft), and either pays by card on its own SumUp Solo (the admin Worker puts the server's
// amount on it and books the order only once SumUp confirms) or leaves the order open for the counter ("An der Kasse
// bezahlen"). Afterwards "Danke! Deine Nr. …" with the digital receipt as a QR code and "Fertig"; without a touch the
// start screen returns after 60 seconds. While ordering, 2 minutes without a touch ask "Noch da?" (in the shop's look, a
// 20-second countdown), then it starts over.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type FormEvent, type KeyboardEvent, type SyntheticEvent } from 'react';
import { parseMenuConfig, type MenuConfig } from '@koefteman/orders/menus';
import { parseOptionConfig, type OptionConfig, type OptionItemConfig } from '@koefteman/orders/options';
import { normalizeStorefrontFoodInfo, type StorefrontFoodInfo } from '@koefteman/orders/food';
import { MenuCard } from '@koefteman/shop-ui/dialog';
import { IdleScreen, QrCard } from './CustomerDisplay';
import { normalizePairCode, parseDisplaySlides, type DisplaySlide, type DisplayView, type SlideTiming } from './customerDisplayModel';
import {
  addCartLine, cartDepositCents, cartTotalCents, changeLineQuantity, counterSections, removeCartLine, counterTileImage, defaultOptionSelection, formatMoney,
  MAX_LINE_QUANTITY, menuBannerCard, menuBannerCarousel, menuOffer, type MenuOffer, menuStartKey, presetMenuChoice, productDeposits, productPriceCents, productQuantity, productSteps, toOrderItems,
  type CounterCartLine, type CounterCategory, type CounterProduct, type CounterSection, type CounterTileImage,
} from './counterModel';
import { ThekeImg } from './ThekeConfigurator';
import { KioskDialog, fitStyle } from './KioskConfigurator';
import { draftLine, type Draft } from './thekeDraft';
import { KIOSK_PRODUCT_COLUMNS, fetchThekeCatalog, thekeImageSrc, type ThekeCatalogRows, type ThekeMenuRow } from './thekeCatalog';
import { clearKioskCache, preloadImages, readKioskCatalog, readKioskFood, readKioskView, writeKioskCatalog, writeKioskFood, writeKioskView } from './kioskCache';
import {
  CATALOG_REFRESH_MS, KIOSK_REFRESH_MS, KIOSK_TEXTS, THANKS_SECONDS, KIOSK_TOKEN_STORAGE, PAY_POLL_MS, inactivityAction, isKioskToken, kioskErrorText,
  kioskPairMessage, parseKioskView, payStep, placeErrorCode, STILL_THERE_SECONDS, stillThereLeft, type KioskScreen, type KioskView, type PayAnswer,
} from './kioskModel';
import { kioskRest, type KioskRest } from './kioskRest';
import Button from './ui/Button';
import Sheet from './ui/Sheet';

// timing: only the tests pass it (faster timers); the page uses the real seconds. worker: where the Worker's kiosk
// routes are (same origin on the kitchen host).
export type KioskConfig = { supabaseUrl: string; anonKey: string; timing?: SlideTiming & { tickMs?: number; secondMs?: number }; worker?: string };
// bannerCard / bannerCarousel: the banner's 4:3 card and 16:9 carousel crops; offer: the server's menu price and saving.
type MenuEntry = { productId: string; config: MenuConfig; bannerCard: string | null; bannerCarousel: string | null; offer: MenuOffer | null };
// at: when this page read it from the database (0: the kept copy, read again in the background).
type Catalog = { tenantId: string; categories: CounterCategory[]; products: CounterProduct[]; menus: MenuEntry[]; at: number };
type Done = { orderNumber: number; receiptUrl: string | null; totalCents: number };

function readToken(): string | null {
  try { const t = localStorage.getItem(KIOSK_TOKEN_STORAGE); return isKioskToken(t) ? t : null; } catch { return null; }
}
function writeToken(token: string | null) {
  try { if (token) localStorage.setItem(KIOSK_TOKEN_STORAGE, token); else localStorage.removeItem(KIOSK_TOKEN_STORAGE); } catch { /* not kept */ }
}

function parseMenus(rows: readonly ThekeMenuRow[]): MenuEntry[] {
  return rows.flatMap(row => {
    const config = parseMenuConfig(row.config);
    return config ? [{ productId: row.productId, config, bannerCard: menuBannerCard(row.banner), bannerCarousel: menuBannerCarousel(row.banner), offer: menuOffer(row.offer) }] : [];
  });
}

const toCatalog = (tenantId: string, rows: ThekeCatalogRows, at: number): Catalog =>
  ({ tenantId, categories: rows.categories, products: rows.products, menus: parseMenus(rows.menus), at });
// The kept assortment of a business (kioskCache.ts), shown until the database's answers.
function keptCatalog(tenantId: string | null | undefined): Catalog | null {
  const kept = tenantId ? readKioskCatalog(tenantId) : null;
  return tenantId && kept ? toCatalog(tenantId, kept, 0) : null;
}

let lineKey = 0;
const nextKey = () => `k-${++lineKey}-${Date.now()}`;
const newKey = () => (crypto.randomUUID?.() ?? `00000000-0000-4000-8000-${Date.now().toString(16).padStart(12, '0')}`);
const hideImage = (event: SyntheticEvent<HTMLImageElement>) => { event.currentTarget.hidden = true; };

// The screen stays on while the kiosk is open (where the browser allows it).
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

export default function Kiosk({ config }: { config: KioskConfig }) {
  const rest = useMemo(() => kioskRest(config), [config]);
  const second = config.timing?.secondMs ?? 1000;
  const [token, setToken] = useState<string | null>(readToken);
  // A kiosk that was open before starts from its kept copies (kioskCache.ts): the start screen and the assortment at
  // once, both read again in the background. "Einen Moment" only on the very first start.
  const [view, setView] = useState<KioskView | null>(() => (token ? readKioskView(token) : null));
  const [offline, setOffline] = useState(false);
  const [slides, setSlides] = useState<DisplaySlide[] | null>(null);
  const [slide, setSlide] = useState({ index: 0, byCustomer: false, turn: 0 });
  const [catalog, setCatalog] = useState<Catalog | null>(() => keptCatalog(view?.tenantId));
  // The allergen line under an option's name in the dialog (as in the shop; only shown, every option stays selectable):
  // the kept copy at once, the database's answer in the background.
  const [food, setFood] = useState<{ tenantId: string; info: StorefrontFoodInfo } | null>(() => {
    const info = view?.tenantId ? readKioskFood(view.tenantId) : null;
    return info && view ? { tenantId: view.tenantId, info } : null;
  });
  const [screen, setScreen] = useState<KioskScreen>('start');
  const [sectionId, setSectionId] = useState<string | null>(null);
  const [cart, setCart] = useState<CounterCartLine[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [payNote, setPayNote] = useState<{ text: string; retry: boolean } | null>(null);
  // amountCents: what the Solo charges (the server's price, from the start answer).
  const [paying, setPaying] = useState<{ booking: boolean; cancelling: boolean; amountCents: number | null }>({ booking: false, cancelling: false, amountCents: null });
  const lastInput = useRef(Date.now());
  const [now, setNow] = useState(Date.now());
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const options = useRef(new Map<string, OptionConfig>());
  const payRun = useRef(0);
  // The key of the card payment running now (for "Zahlung abbrechen").
  const payKey = useRef<string | null>(null);
  useWakeLock();

  // Goes up when the pairing ends: a read started before keeps nothing after it.
  const pairing = useRef(0);
  const forget = useCallback(() => {
    pairing.current += 1;
    writeToken(null); clearKioskCache(); setToken(null); setView(null); setCatalog(null);
  }, []);

  // The kiosk's state: at once, then every 30 seconds (disconnected → pairing; card ready or not).
  useEffect(() => {
    if (!token) return;
    let alive = true;
    const load = async () => {
      const r = await rest.rpc('get_kiosk_v1', { p_token: token });
      if (!alive) return;
      if (r.error) { setOffline(true); return; }
      const next = parseKioskView(r.data);
      if (!next) { forget(); return; }
      setOffline(false);
      writeKioskView(token, next);
      setView(v => (v && JSON.stringify(v) === JSON.stringify(next) ? v : next));
    };
    void load();
    const timer = setInterval(() => { void load(); }, KIOSK_REFRESH_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [token, rest, forget]);

  // The start screen's flyers (as on the Kundendisplay): at once and every 5 minutes.
  useEffect(() => {
    if (!token) return;
    let alive = true;
    const load = async () => {
      const r = await rest.rpc('get_kiosk_slides_v1', { p_token: token });
      if (!alive) return;
      if (!r.error) setSlides(parseDisplaySlides(r.data, rest.base));
      else setSlides(s => s ?? parseDisplaySlides(null, rest.base));
    };
    void load();
    const timer = setInterval(() => { void load(); }, 5 * 60_000);
    return () => { alive = false; clearInterval(timer); };
  }, [token, rest]);

  const tenantId = view?.tenantId ?? null;
  const catalogRef = useRef(catalog);
  catalogRef.current = catalog;
  // The tile pictures are loaded ahead (while the start screen shows); the product photos already when the products
  // are there, before the menus (the slowest read).
  const tileSrc = useCallback((image: CounterTileImage) => thekeImageSrc(rest, image, 'tile')?.src ?? '', [rest]);
  const loadCatalog = useCallback(async (force = false) => {
    if (!tenantId) return;
    const current = catalogRef.current;
    if (!force && current?.tenantId === tenantId && Date.now() - current.at < CATALOG_REFRESH_MS) return;
    const started = pairing.current;
    void Promise.resolve(rest.rpc('get_storefront_food_info_v1', { p_tenant_id: tenantId })).then(r => {
      const info = r.error ? null : normalizeStorefrontFoodInfo(r.data);
      if (!info || started !== pairing.current) return;
      writeKioskFood(tenantId, info);
      setFood({ tenantId, info });
    }, () => { /* keep the kept copy (or no line) */ });
    try {
      const rows = await fetchThekeCatalog(rest, tenantId, KIOSK_PRODUCT_COLUMNS,
        products => preloadImages(products.filter(p => p.is_available && !p.is_sold_out).map(p => tileSrc(counterTileImage(p)))));
      if (started !== pairing.current) return;
      writeKioskCatalog(tenantId, rows);
      options.current.clear();
      setCatalog(toCatalog(tenantId, rows, Date.now()));
    } catch { /* keep the last catalogue; the next order tries again */ }
  }, [tenantId, rest, tileSrc]);
  // Once per business: its kept copy at once (if not shown yet), the database's answers in the background.
  const refreshedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!tenantId) { refreshedFor.current = null; return; }
    if (refreshedFor.current === tenantId) return;
    refreshedFor.current = tenantId;
    const keptFood = readKioskFood(tenantId);
    setFood(f => (f?.tenantId === tenantId ? f : keptFood && { tenantId, info: keptFood }));
    if (catalogRef.current?.tenantId !== tenantId) setCatalog(keptCatalog(tenantId));
    void loadCatalog(true);
  }, [tenantId, loadCatalog]);

  // Every touch counts as activity; a 1-second tick drives "Noch da?", the reset and "Danke" ending by itself. A touch on
  // "Noch da?" is the dialog's own (it closes it at once, or "Neu starten"): counted here, the dialog would vanish at the
  // next tick between finger down and up, and the tap would land on the order behind it.
  useEffect(() => {
    const touch = (e: Event) => { if ((e.target as Partial<Element> | null)?.closest?.('.ki-still')) return; lastInput.current = Date.now(); };
    window.addEventListener('pointerdown', touch, true);
    window.addEventListener('keydown', touch, true);
    const timer = setInterval(() => setNow(Date.now()), config.timing?.tickMs ?? 1000);
    return () => { window.removeEventListener('pointerdown', touch, true); window.removeEventListener('keydown', touch, true); clearInterval(timer); };
  }, [config.timing?.tickMs]);

  const reset = useCallback(() => {
    payRun.current += 1;
    setScreen('start'); setCart([]); setDraft(null); setError(''); setDone(null); setPayNote(null); setSectionId(null);
    setPaying({ booking: false, cancelling: false, amountCents: null }); setBusy(false);
    lastInput.current = Date.now();
  }, []);
  // Keep the order: the timer from now on, shown at once (also when the clock has not moved since the last tick).
  const stay = useCallback(() => { lastInput.current = Date.now(); setNow(Date.now()); rerender(); }, []);
  const idleSeconds = Math.max(0, (now - lastInput.current) / second);
  const action = inactivityAction(screen, idleSeconds);
  useEffect(() => { if (action === 'reset') reset(); }, [action, reset]);

  // Only the assortment of this kiosk's business (a new pairing may belong to another one).
  const shown = catalog && catalog.tenantId === tenantId ? catalog : null;
  const products = shown?.products ?? [];
  const categories = shown?.categories ?? [];
  const menus = shown?.menus ?? [];
  const menuIds = useMemo(() => new Set(menus.map(m => m.productId)), [menus]);
  const sections = useMemo(() => counterSections(categories, products, menuIds), [categories, products, menuIds]);
  const section: CounterSection | null = sections.find(s => s.id === sectionId) ?? sections[0] ?? null;
  const deposits = useMemo(() => productDeposits(products), [products]);
  const total = cartTotalCents(cart);
  const deposit = cartDepositCents(cart);
  const productById = (id: string | null | undefined) => (id ? products.find(p => p.id === id) : undefined);
  // A menu shows its banner card whole (4:3, as the shop's menu tiles: "die menüs sollen auch wie auf der webseite
  // sein"), without one its photo; a product its photo.
  const tileImage = useCallback((p: CounterProduct): CounterTileImage => {
    const card = menus.find(m => m.productId === p.id)?.bannerCard;
    return card ? { kind: 'banner', path: card } : counterTileImage(p);
  }, [menus]);
  // A menu's banner (16:9, its card in the overview and the top of its dialog), else the product's photo.
  const wideBanner = useCallback((p: CounterProduct) => {
    const carousel = menus.find(m => m.productId === p.id)?.bannerCarousel;
    return carousel ? thekeImageSrc(rest, { kind: 'banner', path: carousel }, 'wide') : null;
  }, [menus, rest]);
  useEffect(() => { preloadImages(sections.flatMap(s => s.products.map(p => wideBanner(p)?.src ?? tileSrc(tileImage(p))))); }, [sections, tileSrc, tileImage, wideBanner]);
  // The dialog's tiles are large: the tile variant of the option's photo (else its linked product's), a menu part's
  // product its tile picture.
  const optionThumb = (item: Pick<OptionItemConfig, 'linkedProductId' | 'imagePath'>) => {
    const path = item.imagePath ?? productById(item.linkedProductId)?.image_square_path;
    return path ? thekeImageSrc(rest, { kind: 'photo', path }, 'tile') : null;
  };
  const slotThumb = (item: Pick<OptionItemConfig, 'linkedProductId' | 'imagePath'>) => {
    const p = productById(item.linkedProductId);
    return p ? thekeImageSrc(rest, counterTileImage(p), 'tile') : optionThumb(item);
  };
  const mainRef = useRef<HTMLElement>(null);
  // Jump navigation: a category scrolls the list to its section; scrolling marks the section on screen.
  // While a tapped jump is scrolling, the scroll-spy keeps the tapped category; the hold ends once the list has arrived at
  // the target (or the end) and its trailing scroll events have stopped, on a touch or wheel, or after a second without
  // scrolling.
  const jumping = useRef<{ target: number; timer: number } | undefined>(undefined);
  const releaseJump = () => { window.clearTimeout(jumping.current?.timer); jumping.current = undefined; };
  const holdJump = (target: number, ms = 1000) => {
    window.clearTimeout(jumping.current?.timer);
    jumping.current = { target, timer: window.setTimeout(releaseJump, ms) };
  };
  const jumpTo = (id: string) => {
    setSectionId(id);
    const main = mainRef.current;
    const el = main ? [...main.querySelectorAll<HTMLElement>('[data-section]')].find(e => e.dataset.section === id) : undefined;
    if (!main || !el) return;
    holdJump(Math.min(el.offsetTop, main.scrollHeight - main.clientHeight));
    main.scrollTo?.({ top: el.offsetTop, behavior: 'smooth' });
  };
  const onListScroll = () => {
    const main = mainRef.current;
    if (!main) return;
    if (jumping.current) {
      const arrived = Math.abs(main.scrollTop - jumping.current.target) <= 2;
      holdJump(jumping.current.target, arrived ? 200 : 1000);
      return;
    }
    const atEnd = main.scrollTop + main.clientHeight >= main.scrollHeight - 4;
    const els = [...main.querySelectorAll<HTMLElement>('[data-section]')];
    const current = atEnd ? els.at(-1) : els.filter(el => el.offsetTop <= main.scrollTop + 24).at(-1) ?? els[0];
    const id = current?.dataset.section ?? null;
    if (id && id !== sectionId) setSectionId(id);
  };

  function startOrder() {
    lastInput.current = Date.now();
    setError(''); setScreen('order');
    void loadCatalog();
  }

  async function openProduct(product: CounterProduct) {
    setError('');
    const menu = menus.find(m => m.productId === product.id);
    if (menu) {
      const preset = presetMenuChoice(menu.config);
      setDraft({ product, isMenu: true, config: null, menu: menu.config, optionIds: preset.optionIds, componentOptions: preset.componentOptions,
        note: '', stepKey: menuStartKey(menu.config, preset.optionIds, preset.componentOptions) });
      return;
    }
    let optionConfig = options.current.get(product.id);
    if (!optionConfig) {
      const r = await rest.rpc('get_product_options_v1', { p_tenant_id: tenantId, p_product_id: product.id });
      if (r.error) { setError(kioskErrorText(undefined)); return; }
      optionConfig = parseOptionConfig(r.data);
      options.current.set(product.id, optionConfig);
    }
    if (optionConfig.groups.length === 0) {
      const d: Draft = { product, isMenu: false, config: optionConfig, menu: null, optionIds: [], componentOptions: [], note: '', stepKey: '' };
      const made = draftLine(d, deposits, nextKey());
      if (made.ok) setCart(c => addCartLine(c, made.line));
      return;
    }
    const optionIds = defaultOptionSelection(optionConfig);
    setDraft({ product, isMenu: false, config: optionConfig, menu: null, optionIds, componentOptions: [], note: '',
      stepKey: productSteps(optionConfig, optionIds)[0]?.key ?? '' });
  }

  function confirmDraft() {
    if (!draft) return;
    const made = draftLine(draft, deposits, nextKey());
    if (!made.ok) {
      setError(made.error);
      if (made.stepKey) setDraft(d => d && { ...d, stepKey: made.stepKey! });
      return;
    }
    setError(''); setCart(c => addCartLine(c, made.line)); setDraft(null);
  }

  // A refused cart (a price changed, a product gone): back to the order with the reason and a fresh catalogue.
  function refused(code: string) {
    setError(kioskErrorText(code)); setScreen('order');
    void loadCatalog(true);
  }

  async function workerCall(path: string, body: Record<string, unknown>): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
    try {
      const res = await fetch(`${config.worker ?? ''}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' });
      const json = await res.json().catch(() => ({})) as Record<string, unknown>;
      return { ok: res.ok, status: res.status, body: json };
    } catch {
      return { ok: false, status: 0, body: {} };
    }
  }

  async function payByCard() {
    if (!token || !cart.length || busy) return;
    const run = ++payRun.current;
    const key = newKey();
    payKey.current = key;
    const started = Date.now();
    let amount = total;
    setBusy(true); setPayNote(null); setError(''); setPaying({ booking: false, cancelling: false, amountCents: null }); setScreen('paying');
    const start = await workerCall('/api/kiosk/checkout', { token, idempotencyKey: key, items: toOrderItems(cart), expectedTotalCents: total });
    if (run !== payRun.current) return;
    if (start.status === 401) { forget(); return; }
    const code = typeof start.body.code === 'string' ? start.body.code : undefined;
    if (!start.ok && start.status !== 0) {
      setBusy(false);
      if (code === 'price_changed' || code === 'cart_refused') { refused(code); return; }
      // No card on this kiosk now: only "An der Kasse bezahlen" or "Zurück" (the cart stays).
      if (code === 'reader_not_ready') setView(v => v && { ...v, cardReady: false });
      setPayNote({ text: kioskErrorText(code), retry: true }); setScreen('failed');
      return;
    }
    // Poll until SumUp has an answer (a start that did not answer is asked for too: it may have reached the Solo).
    let answer: PayAnswer | null = start.ok ? start.body as PayAnswer : null;
    for (;;) {
      const charged = answer?.amountCents;
      if (Number.isInteger(charged) && (charged as number) > 0 && charged !== amount) {
        amount = charged as number;
        setPaying(p => ({ ...p, amountCents: amount }));
      }
      const step = payStep(answer, Date.now() - started);
      if (step.kind === 'paid') {
        setDone({ orderNumber: step.orderNumber, receiptUrl: step.receiptUrl, totalCents: amount });
        setCart([]); setBusy(false); setScreen('paid'); lastInput.current = Date.now();
        return;
      }
      if (step.kind === 'failed') {
        setBusy(false);
        setPayNote({ text: step.reason === 'cancelled' ? KIOSK_TEXTS.payCancelled : KIOSK_TEXTS.payFailed, retry: true }); setScreen('failed');
        lastInput.current = Date.now();
        return;
      }
      if (step.kind === 'paid_unbooked' || step.kind === 'unclear') {
        if (step.kind === 'unclear') void workerCall('/api/kiosk/checkout/cancel', { token, idempotencyKey: key });
        setBusy(false); setCart([]);
        setPayNote({ text: step.kind === 'unclear' ? KIOSK_TEXTS.payUnclear : KIOSK_TEXTS.payUnbooked, retry: false }); setScreen('failed');
        lastInput.current = Date.now();
        return;
      }
      setPaying(p => ({ ...p, booking: step.kind === 'booking' }));
      await new Promise(resolve => setTimeout(resolve, PAY_POLL_MS * (second / 1000)));
      if (run !== payRun.current) return;
      const polled = await workerCall('/api/kiosk/checkout/status', { token, idempotencyKey: key });
      if (run !== payRun.current) return;
      if (polled.status === 401) { forget(); return; }
      if (polled.ok) answer = polled.body as PayAnswer;
      lastInput.current = Date.now();
    }
  }

  async function cancelCard() {
    if (!token || !payKey.current) return;
    setPaying(p => ({ ...p, cancelling: true }));
    await workerCall('/api/kiosk/checkout/cancel', { token, idempotencyKey: payKey.current });
    // The status poll reports the outcome (cancelled, or paid after all).
  }

  async function payAtCounter() {
    if (!token || !cart.length || busy) return;
    setBusy(true); setError('');
    const r = await rest.rpc('place_kiosk_order_v1', { p_token: token, p_items: toOrderItems(cart), p_expected_total_cents: total });
    setBusy(false);
    if (r.error) { refused(placeErrorCode(r.error)); return; }
    const body = (r.data ?? {}) as { ok?: unknown; reason?: unknown; orderNumber?: unknown; totalCents?: unknown };
    if (body.reason === 'unpaired') { forget(); return; }
    if (body.ok !== true || !Number.isInteger(body.orderNumber)) {
      setError(kioskErrorText(body.reason === 'rate_limited' ? 'rate_limited' : undefined)); setScreen('order');
      return;
    }
    setDone({ orderNumber: body.orderNumber as number, receiptUrl: null, totalCents: Number(body.totalCents) || total });
    setCart([]); setScreen('counter'); lastInput.current = Date.now();
  }

  if (!token) return <PairScreen rest={rest} onPaired={t => { writeToken(t); setToken(t); }} />;
  if (!view) return <main className="ki ki-loading" aria-busy="true"><p className="ki-status">{offline ? KIOSK_TEXTS.offline : KIOSK_TEXTS.loading}</p></main>;
  const displayView: DisplayView = { tenantId: view.tenantId, tenantName: view.tenantName, hints: [], state: { phase: 'idle' }, ageSeconds: 0, signup: null, demoMode: false };
  const logo = `/icons/icon-512.png?tenant=${encodeURIComponent(view.tenantId)}`;

  if (screen === 'start') {
    return <div className="ki-start">
      <IdleScreen view={displayView} slides={slides ?? [{ kind: 'brand' }]} at={slide} timing={config.timing}
        onMove={(index, byCustomer) => setSlide(s => ({ index, byCustomer, turn: s.turn + 1 }))} />
      <button type="button" className="ki-start-btn" onClick={startOrder}>
        <strong>{KIOSK_TEXTS.order}</strong><span>{KIOSK_TEXTS.orderHint}</span>
      </button>
      {offline && <p className="cd-offline" role="status">{KIOSK_TEXTS.offline}</p>}
    </div>;
  }

  if (screen === 'paid' || screen === 'counter') {
    const secondsLeft = Math.max(0, Math.ceil(THANKS_SECONDS - idleSeconds));
    return <main data-density="betrieb" className={`ki ki-thanks${done?.receiptUrl ? ' ki-thanks-qr' : ''}`} aria-live="polite">
      <div className="ki-thanks-head">
        <p className="ki-thanks-title">{screen === 'paid' ? KIOSK_TEXTS.thanks : KIOSK_TEXTS.counterTitle}</p>
        {done && <p className="ki-thanks-number">{KIOSK_TEXTS.thanksNumber(done.orderNumber)}</p>}
        <p className="ki-thanks-text">{screen === 'paid' ? KIOSK_TEXTS.thanksKitchen : KIOSK_TEXTS.counterText(formatMoney(done?.totalCents ?? 0))}</p>
      </div>
      {screen === 'paid' && done?.receiptUrl && <div className="ki-codes">
        <QrCard value={done.receiptUrl} title={KIOSK_TEXTS.receipt} hint={KIOSK_TEXTS.receiptHint} main />
      </div>}
      <button type="button" className="ki-done" onClick={reset}>{KIOSK_TEXTS.done}<small>{secondsLeft} s</small></button>
    </main>;
  }

  if (screen === 'paying') {
    return <main data-density="betrieb" className="ki ki-paying" aria-live="polite">
      <div className="ki-paying-card">
        <CardGlyph />
        <p className="ki-paying-title">{paying.booking ? KIOSK_TEXTS.booking : KIOSK_TEXTS.paying}</p>
        <p className="ki-paying-amount">{formatMoney(paying.amountCents ?? total)}</p>
        {!paying.booking && <p className="ki-paying-hint">{KIOSK_TEXTS.payingHint}</p>}
        <span className="ki-spinner" aria-hidden="true" />
      </div>
      {!paying.booking && <Button variant="secondary" size="lg" className="ki-paying-cancel" disabled={paying.cancelling} onClick={() => void cancelCard()}>
        {KIOSK_TEXTS.payCancel}</Button>}
    </main>;
  }

  if (screen === 'failed') {
    return <main data-density="betrieb" className="ki ki-failed" aria-live="polite">
      <div className="ki-failed-card">
        <p className="ki-failed-title">{payNote?.text ?? KIOSK_TEXTS.payFailed}</p>
        <div className="ki-failed-actions">
          {payNote?.retry && cart.length > 0 && view.cardReady && <Button size="lg" onClick={() => void payByCard()}>{KIOSK_TEXTS.payRetry}</Button>}
          {payNote?.retry && cart.length > 0 && <Button variant="secondary" size="lg" busy={busy} onClick={() => void payAtCounter()}>{KIOSK_TEXTS.payCounter}</Button>}
          {payNote?.retry && cart.length > 0 && <Button variant="ghost" size="lg" onClick={() => setScreen('order')}>{KIOSK_TEXTS.back}</Button>}
          {(!payNote?.retry || !cart.length) && <Button size="lg" onClick={reset}>{KIOSK_TEXTS.done}</Button>}
        </div>
      </div>
      <StillThere action={action} idleSeconds={idleSeconds} onStay={stay} onReset={reset} />
    </main>;
  }

  const updateDraft = (update: (d: Draft) => Draft) => { setError(''); setDraft(d => d && update(d)); };
  const closeDraft = () => { setDraft(null); setError(''); };
  const activeId = section?.id ?? null;
  // A cart line's picture: its product's small square photo (a menu its banner card), else the shop's placeholder (the
  // logo, faint, on the food colour).
  const lineImage = (productId: string | null) => { const p = productById(productId); return p ? thekeImageSrc(rest, tileImage(p), 'thumb') : null; };
  // A category's small square picture in the sidebar (owner 02.12.2026, the approved kiosk preview): the photo of its
  // first product that has one (a menu its banner card when it has no photo), else none (the name's initial shows).
  const categoryThumb = (list: CounterProduct[]) => {
    for (const p of list) { const src = thekeImageSrc(rest, counterTileImage(p), 'thumb'); if (src) return src; }
    for (const p of list) { const src = thekeImageSrc(rest, tileImage(p), 'thumb'); if (src) return src; }
    return null;
  };
  return <main data-density="betrieb" className="ki ki-order">
    <nav className="ki-nav" aria-label={KIOSK_TEXTS.categories}>
      <span className="ki-brand">
        <img className="ki-brand-logo" src={logo} alt={view.tenantName} onError={e => { hideImage(e); e.currentTarget.nextElementSibling?.removeAttribute('hidden'); }} />
        <span className="ki-brand-name" hidden>{view.tenantName}</span>
      </span>
      <div className="ki-cats">
        {sections.map(s => {
          const thumb = categoryThumb(s.products);
          return <button key={s.id} type="button" className={`ki-cat${s.id === activeId ? ' on' : ''}`}
            aria-current={s.id === activeId ? 'true' : undefined} onClick={() => jumpTo(s.id)}>
            {/* Without a picture the name's initial, drawn by the CSS (not part of the button's text). */}
            <span className="ki-cat-img" aria-hidden="true" data-initial={thumb ? undefined : s.name.trim().charAt(0)}>
              {thumb && <ThekeImg image={thumb} width={96} height={96} />}
            </span>
            <span className="ki-cat-name"><span className="ki-fit" style={fitStyle(s.name)}>{s.name}</span></span>
          </button>;
        })}
      </div>
      <button type="button" className="ki-cancel" onClick={reset}>{KIOSK_TEXTS.cancelOrder}</button>
    </nav>
    <section ref={mainRef} className="ki-products" aria-label="Artikel" onScroll={onListScroll}
      onPointerDown={releaseJump} onWheel={releaseJump}>
      {!shown && <p className="ki-status">{KIOSK_TEXTS.loading}</p>}
      {sections.map(s => <section key={s.id} className="ki-sec" data-section={s.id} aria-label={s.name}>
        <h2>{s.name}</h2>
        {s.menus
          // The menus as the shop's menu cards (owner 01.12.2026: "bei den menüs ist es aber nicht gleich wie auf der
          // webseite"): the banner's 16:9 crop whole (its price printed on it), without one the shop's neutral card.
          ? <div className="ki-menus shop-ui">
            {s.products.map(p => {
              const menu = menus.find(m => m.productId === p.id);
              const count = productQuantity(cart, p.id);
              const banner = menu?.bannerCarousel ? thekeImageSrc(rest, { kind: 'banner', path: menu.bannerCarousel }, 'wide') : null;
              const photo = thekeImageSrc(rest, counterTileImage(p), 'tile');
              const price = formatMoney(menu?.offer?.priceCents ?? productPriceCents(p));
              const saving = menu?.offer && menu.offer.savingsCents > 0 ? menu.offer : null;
              return <MenuCard key={p.id} name={p.name} sr={`${p.name} für ${price}${saving ? `, statt ${formatMoney(saving.singleCents)}` : ''}. Menü zusammenstellen`}
                banner={banner && <ThekeImg className="mc-img menu-banner-image" image={banner} width={800} height={450} />}
                image={photo && <ThekeImg className="mc-plain-img product-image" image={photo} width={400} height={400} />}
                save={saving && `Du sparst ${formatMoney(saving.savingsCents)}`} price={price} was={saving && formatMoney(saving.singleCents)}
                badge={count > 0 && <span className="ki-tile-count" aria-label={`${count} im Warenkorb`}>{count}</span>}
                onSelect={() => void openProduct(p)} />;
            })}
          </div>
          : <div className="ki-grid">
          {s.products.map(p => {
            const src = thekeImageSrc(rest, tileImage(p), 'tile');
            const count = productQuantity(cart, p.id);
            return <button key={p.id} type="button" className="ki-tile" onClick={() => void openProduct(p)}>
              <span className="ki-tile-media">
                {src ? <ThekeImg image={src} width={400} height={300} /> : <span className="ki-tile-fallback" aria-hidden="true">{view.tenantName}</span>}
                {count > 0 && <span className="ki-tile-count" aria-label={`${count} im Warenkorb`}>{count}</span>}
              </span>
              <span className="ki-tile-text">
                <span className="ki-tile-name ki-fit" style={fitStyle(p.name)}>{p.name}</span>
                <span className="ki-tile-price">{formatMoney(productPriceCents(p))}</span>
              </span>
            </button>;
          })}
        </div>}
      </section>)}
    </section>
    <aside className="ki-cart" aria-label={KIOSK_TEXTS.cart}>
      <h2>{KIOSK_TEXTS.cart}</h2>
      <div className="ki-lines-wrap">
        {cart.length === 0 ? <p className="ki-cart-empty">{KIOSK_TEXTS.cartEmpty}</p> : <ol className="ki-lines">
          {cart.map(l => {
            const src = lineImage(l.productId);
            return <li key={l.key} className="ki-line">
              <span className={`ki-line-img${src ? '' : ' is-empty'}`} aria-hidden="true">
                {src ? <ThekeImg image={src} width={96} height={96} /> : <img src={logo} alt="" onError={hideImage} />}
              </span>
              <span className="ki-line-main">
                <strong className="ki-line-name">{l.name}</strong>
                {!l.menuParts?.length && l.detail && l.detail.length > 0 && <span className="ki-line-detail">{l.detail.map(d => d.text).join(' · ')}</span>}
                {l.preparationNote.trim() && <span className="ki-line-detail">„{l.preparationNote.trim()}“</span>}
              </span>
              <span className="ki-line-price">{formatMoney(l.unitCents * l.quantity)}</span>
              {!!l.menuParts?.length && (
                // A menu by product (owner 02.12.2026: "da steht nicht welchem Unterprodukt im menü die jeweiligen
                // zutaten gehören bzw. die soßen"): "Köfte im Brot: Petersilie, Tomate · Soße: Knoblauch", "Getränk:
                // Fanta 0,33 l", a surcharge at the end; always in full, wrapping (owner 02.12.2026: "zeig bitte alle zutaten die
                // gewählt wurden direkt an ohne dass man klicken muss").
                <span className="ki-line-parts">
                  {l.menuParts.map((p, i) => <span key={i} className={`ki-line-part${p.alert ? ' is-alert' : ''}`}>
                    <span className="ki-line-part-text"><b>{p.label}{p.text && ':'}</b>{p.text && ` ${p.text}`}</span>
                    {p.extraCents > 0 && <span className="ki-line-part-extra">+{formatMoney(p.extraCents)}</span>}
                  </span>)}
                </span>)}
              <span className="ki-qty">
                <button type="button" aria-label={l.quantity > 1 ? `${l.name} weniger` : `${l.name} entfernen`} onClick={() => setCart(c => changeLineQuantity(c, l.key, -1))}>−</button>
                <output aria-label="Anzahl">{l.quantity}</output>
                <button type="button" aria-label={`${l.name} mehr`} disabled={l.quantity >= MAX_LINE_QUANTITY} onClick={() => setCart(c => changeLineQuantity(c, l.key, 1))}>+</button>
                <button type="button" className="ki-line-remove" onClick={() => setCart(c => removeCartLine(c, l.key))}>{KIOSK_TEXTS.remove}</button>
              </span>
            </li>;
          })}
        </ol>}
      </div>
      <div className="ki-cart-foot">
        {error && screen === 'order' && !draft && <p className="ki-error" role="alert">{error}</p>}
        <div className="ki-sum">
          <span>{KIOSK_TEXTS.total}{deposit > 0 && <small>inkl. {formatMoney(deposit)} Pfand</small>}</span>
          <strong>{formatMoney(total)}</strong>
        </div>
        <button type="button" className="ki-pay" disabled={!cart.length} onClick={() => { setError(''); setScreen('pay'); }}>{KIOSK_TEXTS.pay}</button>
      </div>
    </aside>

    {draft && <div className="ki-dlg" onKeyDown={(e: KeyboardEvent) => { if (e.key === 'Escape') closeDraft(); }}
      onClick={e => { if (e.target === e.currentTarget) closeDraft(); }}>
      <KioskDialog draft={draft} setDraft={updateDraft} error={error} onError={setError} onConfirm={confirmDraft} onClose={closeDraft}
        slotThumb={slotThumb} optionThumb={optionThumb} food={food?.tenantId === tenantId ? food.info : null}
        head={(() => {
          const menu = draft.isMenu ? menus.find(m => m.productId === draft.product.id) : undefined;
          const banner = wideBanner(draft.product);
          return { image: banner ?? thekeImageSrc(rest, counterTileImage(draft.product), 'tile'), banner: Boolean(banner),
            priceCents: menu?.offer?.priceCents ?? (draft.menu ? draft.menu.priceCents : productPriceCents(draft.product)),
            offer: menu?.offer ?? null, description: draft.product.description ?? null };
        })()} />
    </div>}

    <Sheet open={screen === 'pay'} onClose={() => setScreen('order')} title={KIOSK_TEXTS.payTitle} className="ki-pay-sheet"
      error={screen === 'pay' ? error : undefined}>
      <p className="ki-pay-total">{KIOSK_TEXTS.total}: <strong>{formatMoney(total)}</strong></p>
      <div className="ki-pay-choices">
        {view.cardReady && <button type="button" className="ki-pay-choice card" disabled={busy} onClick={() => void payByCard()}>
          <CardGlyph /><strong>{KIOSK_TEXTS.payCard}</strong><span>{KIOSK_TEXTS.payCardHint}</span></button>}
        <button type="button" className="ki-pay-choice" disabled={busy} onClick={() => void payAtCounter()}>
          <strong>{KIOSK_TEXTS.payCounter}</strong><span>{KIOSK_TEXTS.payCounterHint}</span></button>
      </div>
    </Sheet>

    <StillThere action={action} idleSeconds={idleSeconds} onStay={stay} onReset={reset} />
  </main>;
}

// "Noch da?" in the shop's look (owner 02.12.2026: "mach das schöner und in unserem stil"): the shop's Papier dialog
// (@koefteman/shop-ui papier.css: kicker, title, the black main button and the light second one) with a round countdown
// in the brand red. Any touch on it keeps the order; only "Neu starten" starts over at once.
function StillThere({ action, idleSeconds, onStay, onReset }: { action: 'none' | 'ask' | 'reset'; idleSeconds: number; onStay: () => void; onReset: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const asking = action === 'ask';
  useEffect(() => { if (asking) box.current?.focus({ preventScroll: true }); }, [asking]);
  if (!asking) return null;
  const left = stillThereLeft(idleSeconds);
  return <div className="ki-still" role="alertdialog" aria-modal="true" aria-labelledby="ki-still-title" aria-describedby="ki-still-text" onClick={onStay}>
    <div ref={box} className="ki-still-box shop-ui" tabIndex={-1}>
      <StillThereRing left={left} />
      <p className="drawer-label">{KIOSK_TEXTS.stillThereKicker}</p>
      <h2 id="ki-still-title">{KIOSK_TEXTS.stillThere}</h2>
      <p id="ki-still-text" className="ki-still-text">{KIOSK_TEXTS.stillThereText}</p>
      <div className="ki-still-actions">
        <button type="button" className="add-button" onClick={e => { e.stopPropagation(); onStay(); }}>{KIOSK_TEXTS.stillThereYes}</button>
        <button type="button" className="menu-back-button" onClick={e => { e.stopPropagation(); onReset(); }}>{KIOSK_TEXTS.stillThereNo}</button>
      </div>
    </div>
  </div>;
}

// The countdown: the seconds left in a red ring that empties towards the reset.
function StillThereRing({ left }: { left: number }) {
  const r = 44; const length = 2 * Math.PI * r;
  const share = Math.min(1, left / STILL_THERE_SECONDS);
  return <div className="ki-still-ring" role="timer" aria-label={KIOSK_TEXTS.stillThereSeconds(left)}>
    <svg viewBox="0 0 100 100" aria-hidden="true">
      <circle className="ki-still-ring-track" cx="50" cy="50" r={r} />
      <circle className="ki-still-ring-bar" cx="50" cy="50" r={r} strokeDasharray={length} strokeDashoffset={length * (1 - share)} />
    </svg>
    <span aria-hidden="true">{left}</span>
  </div>;
}

function CardGlyph() {
  return <svg className="ki-glyph" viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20" />
  </svg>;
}

function PairScreen({ rest, onPaired }: { rest: KioskRest; onPaired: (token: string) => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (code.length !== 6 || busy) return;
    setBusy(true); setMessage('');
    const r = await rest.rpc('claim_kiosk_v1', { p_code: code });
    setBusy(false);
    const body = r.data as { ok?: unknown; token?: unknown } | null;
    if (!r.error && body?.ok === true && isKioskToken(body.token)) { onPaired(body.token); return; }
    setMessage(r.error ? KIOSK_TEXTS.pairUnavailable : kioskPairMessage(body)); setCode('');
  }
  return <main className="cd cd-pair ki-pair">
    <form className="cd-pair-card" onSubmit={e => void submit(e)}>
      <h1>{KIOSK_TEXTS.pairTitle}</h1>
      <p>{KIOSK_TEXTS.pairHint}</p>
      <input className="cd-code" value={code} onChange={e => setCode(normalizePairCode(e.target.value))} inputMode="numeric" autoComplete="one-time-code"
        pattern="[0-9]{6}" maxLength={6} placeholder="000000" aria-label="Code" autoFocus />
      {message && <p className="cd-pair-error" role="alert">{message}</p>}
      <button type="submit" className="cd-pair-button" disabled={code.length !== 6 || busy}>{busy ? 'Bitte warten …' : 'Koppeln'}</button>
    </form>
  </main>;
}
