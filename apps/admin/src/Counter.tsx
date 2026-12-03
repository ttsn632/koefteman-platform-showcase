// Theke / counter POS on the iPad (docs/THEKE.md): category tiles (menus first), options and menu sheets,
// order panel with pickup name/VAT, Jetzt vs Telefon·später (Abholung or Lieferung with the shop's delivery rules and a
// Fahrer-Bon), Bar (given/change) and Karte (SumUp Solo Cloud API when configured, otherwise amount shown + manual
// "Karte bezahlt").
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { menuSelection, parseMenuConfig, type MenuConfig } from '@koefteman/orders/menus';
import { optionSelection, parseOptionConfig, type OptionConfig, type OptionItemConfig } from '@koefteman/orders/options';
import { supabase } from './main';
import {
  expireThekeOptions, fetchThekeCatalog, optionIsFresh, readThekeCatalog, sameCatalogRows, thekeGeneration, thekeImageSrc,
  writeThekeCatalog, writeThekeOptions, type ImageVariant, type ThekeCatalogRows, type ThekeImageSrc, type ThekeMenuRow,
} from './thekeCatalog';
import {
  CASH_PRESETS, EMPTY_ADDRESS, MAX_LINE_QUANTITY, addCartLine, addressComplete, counterContext, counterDeliveryError, counterOrderType,
  deliveryQuoteText, parseDeliveryQuote, DELIVERY_OFF_TEXT, canAddFreeLine, cartDepositCents, cartTotalCents, cashChange, changeLineQuantity, counterLineDeposit,
  counterSections, counterTileImage, currentStep, defaultOptionSelection, formatMoney, menuBannerCard, menuDetail, menuStartKey, menuSteps,
  menuDraftCents, optionDetail, optionDraftCents, presetMenuChoice, productDeposits, productPriceCents, productQuantity, productSteps, toFreeItems, toOrderItems,
  type CounterCartLine, type CounterCategory, type CounterChannel, type CounterLinePart, type CounterPay, type CounterProduct, type CounterSection,
  type CounterAddress, type CounterOrderType, type CounterTileImage, type CounterWhen, type DeliveryQuote,
} from './counterModel';
import { canOpenCashDrawer, openCashDrawer } from './cashDrawer';
import { MenuConfigurator, ProductConfigurator, ThekeImg } from './ThekeConfigurator';
import { DraftAction, draftCents, menuError, optionError, type Draft } from './thekeDraft';
import { kickReceipts, markDrinksOnlyReady } from './orderActions';
import { counterPlacementSkipsKitchen, drinkProductIds, isDrinksOnlyLines } from './orderModel';
import {
  clearPassPrntCallbackFromLocation,
  passPrntPaperEmptyHint,
  readPassPrntCallback,
} from './passprnt';
import {
  printKitchenTicket, printSuccessText, printThekeReceipt, readThekeLastPrint, storedPrintStatus, writeThekeLastPrint, type KitchenTicketOrder,
  type ThekePrintKind, type ThekePrintResult, type ThekePrintStatus,
} from './thekePrint';
import {
  blocksNewCheckout, canReleaseHeldKey, cartEditable, claimReaderBooking, clearReaderResume, isPastPendingCap, isUnboundUnclear, paidAmountMatches,
  readReaderResume, resumeAction, showsSoloSheet, startAction, statusErrorAction, updateReaderResumePhase,
  writeReaderResume, type ReaderResume,
} from './sumupResume';
import type { Role } from './roleModel';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import Notice from './ui/Notice';
import Icon from './ui/Icon';
import Segmented from './ui/Segmented';
import Sheet from './ui/Sheet';
import StatusBadge from './ui/StatusBadge';
import CustomerDisplayButton from './CustomerDisplayButton';
import KioskOpenOrders from './KioskOpenOrders';
import { readOrder } from './orderReads';
import { useCustomerDisplay } from './useCustomerDisplay';
import { displayBuilding } from './customerDisplayDraft';

// The Solo (docs/SUMUP.md) takes the card when /api/sumup/theke-status reports the reader ready (the Cloud API switched
// on and a reader paired), on the admin host and on the kitchen host (docs/KUECHE_SUBDOMAIN.md) alike; otherwise Karte
// is the manual flow (amount typed on the terminal, then "Karte bezahlt").
type Props = { tenantId: string; role: Role | null };
type MenuEntry = { productId: string; config: MenuConfig; bannerCard: string | null };
type ReaderPhase = 'idle' | 'starting' | 'waiting' | 'success' | 'paid_unbooked' | 'unclear' | 'failed' | 'cancelled' | 'timeout';
type ReaderStatus = { status: string; bound?: boolean; failureReason?: string | null; amountCents?: number };
const UNCLEAR_MESSAGE = 'Status unklar — bitte am Solo prüfen, ob bezahlt. Wenn ja: „Manuell: Karte bezahlt“, sonst schließen.';

// The menus of get_storefront_menus_v1 the Theke sells (a row without a valid config is left out).
function parseMenus(rows: readonly ThekeMenuRow[]): MenuEntry[] {
  const parsed: MenuEntry[] = [];
  for (const row of rows) {
    const config = parseMenuConfig(row.config);
    if (config) parsed.push({ productId: row.productId, config, bannerCard: menuBannerCard(row.banner) });
  }
  return parsed;
}

const centsText = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');
// The order and its lines as the kitchen ticket (with the Fahrer-Bon of a phone delivery) prints them.
const TICKET_ORDER_COLUMNS = 'id,order_number,order_type,channel,payment_method,payment_status,notes,total_cents,customer_name,customer_phone,delivery_address';
const TICKET_ITEM_COLUMNS = 'id,order_id,product_id,product_name,quantity,options,line_total_cents,preparation_note,removed_options';

let lineKey = 0;
const nextKey = () => `c-${++lineKey}-${Date.now()}`;
const newIdempotencyKey = () => (crypto.randomUUID?.() ?? `00000000-0000-4000-8000-${Date.now().toString(16).padStart(12, '0')}`);

async function deskCall<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const { data } = await supabase!.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Bitte melde dich erneut an.');
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ ...body, source: 'admin_ui' }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(payload.error ?? 'SumUp-Aktion fehlgeschlagen.'), { code: typeof payload.code === 'string' ? payload.code : undefined });
  }
  return payload as T;
}

export default function Counter({ tenantId, role }: Props) {
  const db = supabase as any;
  // The kept catalogue (thekeCatalog.ts) shows at once; the read from the database replaces it in the background.
  const [initial] = useState(() => readThekeCatalog(tenantId));
  const [categories, setCategories] = useState<CounterCategory[]>(initial?.categories ?? []);
  const [products, setProducts] = useState<CounterProduct[]>(initial?.products ?? []);
  const [menus, setMenus] = useState<MenuEntry[]>(() => parseMenus(initial?.menus ?? []));
  const [sectionId, setSectionId] = useState<string | null>(null);
  const [cart, setCart] = useState<CounterCartLine[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [when, setWhen] = useState<CounterWhen>('now');
  // Lieferung am Telefon (docs/THEKE.md): only with "Telefon · später"; deliveryEnabled is the tenant's delivery switch
  // (tenant_delivery_settings, null while unknown), quote the shop's answer for the cart and postal code.
  const [orderType, setOrderType] = useState<CounterOrderType>('pickup');
  const [address, setAddress] = useState<CounterAddress>(EMPTY_ADDRESS);
  const [deliveryEnabled, setDeliveryEnabled] = useState<boolean | null>(null);
  const [quote, setQuote] = useState<DeliveryQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteRetry, setQuoteRetry] = useState(0);
  const [payOpen, setPayOpen] = useState<CounterPay | null>(null);
  const [given, setGiven] = useState<number | null>(null);
  const [givenText, setGivenText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [last, setLast] = useState<{
    orderId: string; orderNumber: number; totalCents: number; pay: CounterPay;
    printStatus: ThekePrintStatus; printMessage: string | null;
    // kitchen: the receipt is the kitchen ticket with the Fahrer-Bon of a phone delivery; otherwise the till receipt.
    kind?: ThekePrintKind;
  } | null>(() => {
    const stored = readThekeLastPrint(tenantId);
    if (!stored?.orderId || typeof stored.orderNumber !== 'number' || typeof stored.totalCents !== 'number'
      || (stored.pay !== 'cash' && stored.pay !== 'card')) return null;
    const printStatus: ThekePrintStatus = storedPrintStatus(stored.status);
    return {
      orderId: stored.orderId, orderNumber: stored.orderNumber, totalCents: stored.totalCents, pay: stored.pay,
      printStatus, printMessage: printStatus === 'failed' || printStatus === 'skipped' ? (stored.message ?? null) : null,
      kind: stored.kind,
    };
  });
  const [freeOpen, setFreeOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [cashOther, setCashOther] = useState(false);
  const [soloHelpOpen, setSoloHelpOpen] = useState(false);
  // Option configs of the shown products for the tile hint ("Sauce wählen"), the kept ones at once. Opening a product
  // uses its config only when this opening of the Theke read it less than OPTION_FRESH_MS ago, otherwise it reads it.
  const [optionHints, setOptionHints] = useState<Record<string, OptionConfig>>(() => Object.fromEntries(
    Object.entries(initial?.options ?? {}).map(([id, e]) => [id, parseOptionConfig(e.config)])));
  const openedAtRef = useRef(Date.now());
  const optionReadingRef = useRef(new Set<string>());
  const catalogRef = useRef<ThekeCatalogRows | null>(initial);
  const [drawerBusy, setDrawerBusy] = useState(false);
  const [drawerNotice, setDrawerNotice] = useState<{ tone: 'warn' | 'danger'; text: string } | null>(null);
  const [freeName, setFreeName] = useState('');
  const [freePrice, setFreePrice] = useState('');
  const [freeTax, setFreeTax] = useState('19');
  const [loadError, setLoadError] = useState('');
  const [readerReady, setReaderReady] = useState(false);
  const [readerName, setReaderName] = useState<string | null>(null);
  const [readerPhase, setReaderPhase] = useState<ReaderPhase>('idle');
  const [readerMessage, setReaderMessage] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);
  const placingRef = useRef(false);
  const readerPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const confirmOnceRef = useRef(false);
  const readerInFlightRef = useRef(false);
  const readerStartedAtRef = useRef(0);
  const startRejectionRef = useRef('');
  const [resumeEntry, setResumeEntry] = useState<ReaderResume | null>(null);
  const resumeRanRef = useRef<string | null>(null);
  // An unmounted Theke (view switch) must not keep polling or book: the remounted one resumes the checkout.
  const mountedRef = useRef(false);
  const waitingResumeRef = useRef<string | null>(null);

  const menuIds = useMemo(() => new Set(menus.map(m => m.productId)), [menus]);
  const sections = useMemo(() => counterSections(categories, products, menuIds), [categories, products, menuIds]);
  const activeSection = sections.find(s => s.id === sectionId) ?? sections[0] ?? null;
  const totalCents = cartTotalCents(cart);
  const depositCents = cartDepositCents(cart);
  const deposits = useMemo(() => productDeposits(products), [products]);
  const cartOpen = cartEditable(idempotencyKey);
  const deliveryType = counterOrderType(when, orderType);
  const delivering = deliveryType === 'delivery';
  const catalogItems = useMemo(() => toOrderItems(cart), [cart]);
  const deliveryFeeCents = delivering && quote?.ok ? quote.feeCents : 0;
  const dueCents = totalCents + deliveryFeeCents;
  // What still stops a delivery order (null: it can be placed); the server checks it all again.
  const deliveryBlock = !delivering ? null
    : deliveryEnabled === false ? DELIVERY_OFF_TEXT
      : !catalogItems.length ? 'Eine Lieferung braucht mindestens einen Artikel aus dem Sortiment.'
        : !addressComplete(address) ? 'Straße, PLZ und Ort eintragen.'
          : !phone.trim() ? 'Telefonnummer für den Fahrer eintragen.'
            : quoting || !quote ? 'Liefergebiet wird geprüft …'
              : quote.ok ? null : deliveryQuoteText(quote);
  const soloSheet = showsSoloSheet(readerReady, idempotencyKey);
  const change = payOpen === 'cash' ? cashChange(totalCents, given) : null;
  // Kundendisplay (docs/KUNDENDISPLAY.md): the cart for the customer's iPad, and the product or menu open in the
  // configurator as it is chosen (live mitschauen); no name, phone or notes leave here (not the sheet's note either).
  const displayDraft = useMemo(() => (draft ? displayBuilding({
    product: draft.product, basePriceCents: productPriceCents(draft.product), config: draft.config, menu: draft.menu,
    optionIds: draft.optionIds, componentOptions: draft.componentOptions, stepKey: draft.stepKey,
  }, counterTileImage(draft.product, menus.find(m => m.productId === draft.product.id)?.bannerCard), deposits) : null), [draft, menus, deposits]);
  const customerDisplay = useCustomerDisplay({ tenantId, cart, when, payOpen, last, building: displayDraft });

  // Reads the catalogue (overlapping reads share one), keeps it and shows it when it changed. A failed read keeps what
  // is shown (offline, a hiccup); only without any catalogue the Theke says why.
  const refreshCatalog = useCallback(async () => {
    try {
      const rows = await fetchThekeCatalog(db, tenantId);
      writeThekeCatalog(tenantId, rows);
      if (!mountedRef.current) return;
      setLoadError('');
      if (sameCatalogRows(catalogRef.current, rows)) return;
      catalogRef.current = rows;
      setCategories(rows.categories);
      setProducts(rows.products);
      setMenus(parseMenus(rows.menus));
    } catch (e) {
      if (mountedRef.current && !catalogRef.current) setLoadError(e instanceof Error && e.message ? e.message : 'Katalog nicht geladen');
    }
  }, [db, tenantId]);

  // Every opening of the Theke reads the catalogue once in the background and shows the kept copy meanwhile.
  useEffect(() => { void refreshCatalog(); }, [refreshCatalog]);
  useEffect(() => {
    const kept = readThekeCatalog(tenantId)?.options ?? {};
    const now = Date.now();
    const due = (activeSection?.products ?? [])
      .filter(p => !menuIds.has(p.id) && !optionReadingRef.current.has(p.id) && !optionIsFresh(kept[p.id], now, openedAtRef.current))
      .map(p => p.id);
    if (!due.length) return;
    for (const id of due) optionReadingRef.current.add(id);
    const started = thekeGeneration();
    void Promise.all(due.map(id => db.rpc('get_product_options_v1', { p_tenant_id: tenantId, p_product_id: id })
      .then((r: { data: unknown; error: unknown }) => [id, r.error ? null : r.data] as const, () => [id, null] as const)))
      .then(rows => {
        for (const id of due) optionReadingRef.current.delete(id);
        const read = rows.filter(([, data]) => data != null);
        if (read.length) writeThekeOptions(tenantId, Object.fromEntries(read), Date.now(), undefined, started);
        if (!mountedRef.current) return;
        setOptionHints(h => ({ ...h, ...Object.fromEntries(rows
          .filter(([id, data]) => data != null || !(id in h))
          .map(([id, data]) => [id, data == null ? { groups: [], items: [] } : parseOptionConfig(data)])) }));
      });
  }, [activeSection, menuIds, db, tenantId]);
  // A finished sale closes the note field again; the Solo help folds away whenever the card sheet closes.
  useEffect(() => { if (!cart.length && !notes) setNotesOpen(false); }, [cart.length, notes]);
  useEffect(() => { if (payOpen !== 'card') setSoloHelpOpen(false); if (payOpen !== 'cash') setCashOther(false); }, [payOpen]);
  useEffect(() => {
    if (!sectionId && sections[0]) setSectionId(sections[0].id);
  }, [sections, sectionId]);
  useEffect(() => {
    let live = true;
    void Promise.resolve(db.from('tenant_delivery_settings').select('is_enabled').eq('tenant_id', tenantId).maybeSingle())
      .then((r: { data: { is_enabled?: unknown } | null; error: unknown }) => {
        if (live) setDeliveryEnabled(!r.error && typeof r.data?.is_enabled === 'boolean' ? r.data.is_enabled : null);
      }, () => { if (live) setDeliveryEnabled(null); });
    return () => { live = false; };
  }, [db, tenantId]);
  // The shop's delivery answer (quote_cart_v1) for the cart and the postal code, asked again when either changes.
  const postal = address.postalCode.trim();
  const quoteKey = delivering && postal && catalogItems.length ? JSON.stringify([postal, catalogItems]) : '';
  useEffect(() => {
    setQuote(null);
    if (!quoteKey) { setQuoting(false); return; }
    let live = true;
    setQuoting(true);
    const timer = setTimeout(() => {
      const [postalCode, items] = JSON.parse(quoteKey) as [string, unknown];
      void Promise.resolve(db.rpc('quote_cart_v1', { p_tenant_id: tenantId, p_context: { orderType: 'delivery', postalCode }, p_items: items }))
        .then((r: { data: unknown; error: unknown }) => r.error ? null : parseDeliveryQuote(r.data), () => null)
        .then((q: DeliveryQuote | null) => {
          if (!live) return;
          setQuote(q ?? { ok: false, reason: 'other', missingCents: null, minimumOrderCents: null });
          setQuoting(false);
        });
    }, 350);
    return () => { live = false; clearTimeout(timer); };
  }, [quoteKey, quoteRetry, db, tenantId]);
  useEffect(() => {
    void deskCall<{ readerReady?: boolean; readerName?: string | null }>('/api/sumup/theke-status', { tenantId })
      .then(s => { setReaderReady(s.readerReady === true); setReaderName(s.readerName ?? null); })
      .catch(() => { setReaderReady(false); setReaderName(null); });
  }, [tenantId]);

  const stopReaderPoll = useCallback(() => {
    if (readerPollRef.current) { clearInterval(readerPollRef.current); readerPollRef.current = null; }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; stopReaderPoll(); };
  }, [stopReaderPoll]);

  const resetReaderFlow = useCallback(() => {
    stopReaderPoll();
    setReaderPhase('idle');
    setReaderMessage('');
    setIdempotencyKey(null);
    confirmOnceRef.current = false;
    readerInFlightRef.current = false;
    startRejectionRef.current = '';
    clearReaderResume(tenantId);
  }, [stopReaderPoll, tenantId]);

  // A Solo checkout left open by a remount (view switch, reload) comes back with its order; never a second checkout.
  const restoreReader = useCallback((entry: ReaderResume) => {
    setCart(entry.cart); setName(entry.name); setPhone(entry.phone); setNotes(entry.notes); setWhen(entry.when);
    setIdempotencyKey(entry.idempotencyKey);
    readerStartedAtRef.current = entry.startedAt;
    setGiven(null); setGivenText(''); setError('');
    setPayOpen('card');
    readerInFlightRef.current = entry.phase === 'pending';
    setReaderPhase(entry.phase === 'unclear' ? 'unclear' : entry.phase === 'pending' ? 'waiting' : 'idle');
    setReaderMessage(entry.phase === 'unclear' ? UNCLEAR_MESSAGE : '');
    setResumeEntry(entry);
  }, []);

  useEffect(() => {
    const entry = readReaderResume(tenantId);
    if (entry) restoreReader(entry);
  }, [tenantId, restoreReader]);

  function beginReaderPoll(key: string, message?: string): Promise<void> {
    if (!mountedRef.current) return Promise.resolve();
    readerInFlightRef.current = true;
    setReaderPhase('waiting');
    if (message !== undefined) setReaderMessage(message);
    stopReaderPoll();
    readerPollRef.current = setInterval(() => { if (mountedRef.current) void pollReaderStatus(key); }, 1500);
    return pollReaderStatus(key);
  }

  useEffect(() => {
    const paperHint = typeof window !== 'undefined'
      ? passPrntPaperEmptyHint(readPassPrntCallback(window.location.href))
      : null;
    if (paperHint) {
      const stored = readThekeLastPrint(tenantId);
      if (stored?.orderId) {
        writeThekeLastPrint({ tenantId, orderId: stored.orderId, status: 'failed', message: paperHint });
        setLast(prev => prev && prev.orderId === stored.orderId
          ? { ...prev, printStatus: 'failed', printMessage: paperHint }
          : prev);
      }
    }
    clearPassPrntCallbackFromLocation();
    const sync = () => {
      const stored = readThekeLastPrint(tenantId);
      if (!stored) return;
      const orderId = stored.orderId;
      const orderNumber = stored.orderNumber;
      const totalCents = stored.totalCents;
      const pay = stored.pay;
      if (!orderId || typeof orderNumber !== 'number' || typeof totalCents !== 'number'
        || (pay !== 'cash' && pay !== 'card')) return;
      const printStatus: ThekePrintStatus = storedPrintStatus(stored.status);
      const printMessage = printStatus === 'failed' || printStatus === 'skipped' ? (stored.message ?? null) : null;
      setLast(prev => {
        if (prev && prev.orderId !== orderId) return prev;
        const next = { orderId, orderNumber, totalCents, pay, printStatus, printMessage, kind: stored.kind ?? prev?.kind };
        if (prev && prev.orderId === next.orderId && prev.orderNumber === next.orderNumber
          && prev.totalCents === next.totalCents && prev.pay === next.pay && prev.kind === next.kind
          && prev.printStatus === next.printStatus && prev.printMessage === next.printMessage) return prev;
        return next;
      });
    };
    sync();
    const onVis = () => { if (document.visibilityState === 'visible') sync(); };
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', onVis);
    const t = window.setInterval(sync, 1000);
    return () => {
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', onVis);
      window.clearInterval(t);
    };
  }, [tenantId]);
  useEffect(() => {
    const stored = readThekeLastPrint(tenantId);
    if (stored?.status !== 'waiting' || !stored.orderId) return;
    if (waitingResumeRef.current === stored.orderId) return;
    if (typeof stored.orderNumber !== 'number' || typeof stored.totalCents !== 'number'
      || (stored.pay !== 'cash' && stored.pay !== 'card')) return;
    const orderId = stored.orderId;
    waitingResumeRef.current = orderId;
    void (stored.kind === 'kitchen' ? printDriverTicket(orderId) : printThekeReceipt(db, tenantId, orderId, {
      orderNumber: stored.orderNumber, totalCents: stored.totalCents, pay: stored.pay,
    })).then(result => {
      setLast(prev => prev && prev.orderId === orderId
        ? { ...prev, printStatus: result.status, printMessage: result.message }
        : prev);
    });
  }, [db, tenantId]);

  async function openProduct(product: CounterProduct) {
    if (!cartOpen) return;
    setError('');
    const menu = menus.find(m => m.productId === product.id);
    if (menu) {
      // A slot with one product only is chosen already; the dialog opens where something is to choose or to check (its sauce).
      const preset = presetMenuChoice(menu.config);
      setDraft({
        product, isMenu: true, config: null, menu: menu.config, optionIds: preset.optionIds,
        componentOptions: preset.componentOptions, note: '', stepKey: menuStartKey(menu.config, preset.optionIds, preset.componentOptions),
      });
      return;
    }
    const kept = readThekeCatalog(tenantId)?.options[product.id];
    let config: OptionConfig;
    if (optionIsFresh(kept, Date.now(), openedAtRef.current)) config = parseOptionConfig(kept!.config);
    else {
      const started = thekeGeneration();
      const { data, error: err } = await db.rpc('get_product_options_v1', { p_tenant_id: tenantId, p_product_id: product.id });
      if (err) { setError(err.message); return; }
      writeThekeOptions(tenantId, { [product.id]: data }, Date.now(), undefined, started);
      config = parseOptionConfig(data);
      setOptionHints(h => ({ ...h, [product.id]: config }));
    }
    const needs = config.groups.some(g => g.isRequired || g.minSelections > 0);
    if (!needs && config.groups.length === 0) {
      addLine({
        key: nextKey(), productId: product.id, name: product.name, quantity: 1, optionIds: [], componentOptions: [],
        preparationNote: '', unitCents: productPriceCents(product), isMenu: false, isFree: false,
        taxRate: product.tax_rate == null ? null : Number(product.tax_rate), depositCents: counterLineDeposit(product.id, [], deposits),
      });
      return;
    }
    const optionIds = defaultOptionSelection(config);
    setDraft({
      product, isMenu: false, config, menu: null, optionIds,
      componentOptions: [], note: '', stepKey: productSteps(config, optionIds)[0]?.key ?? '',
    });
  }

  // An equal line (same product, choice and note) only grows its quantity; a free position is always its own line.
  function addLine(line: CounterCartLine) {
    if (!cartOpen) return;
    setError(''); setCart(c => addCartLine(c, line)); setDraft(null);
  }

  function changeQuantity(key: string, delta: number) {
    if (!cartOpen) return;
    setCart(c => changeLineQuantity(c, key, delta));
  }

  function confirmDraft() {
    if (!draft) return;
    if (draft.isMenu && draft.menu) {
      const sel = menuSelection(draft.menu, { optionIds: draft.optionIds, componentOptions: draft.componentOptions });
      if (!sel.ok) {
        // The first step that does not pass opens with the reason.
        const open = menuSteps(draft.menu, draft.optionIds, draft.componentOptions).find(s => !s.ok);
        if (open) setDraft(d => d && { ...d, stepKey: open.key });
        setError(open ? `Bitte „${open.name}“ wählen.` : menuError(sel));
        return;
      }
      addLine({
        key: nextKey(), productId: draft.product.id, name: draft.product.name, quantity: 1,
        optionIds: draft.optionIds, componentOptions: draft.componentOptions, preparationNote: draft.note,
        unitCents: sel.menuPriceCents + sel.chargeCents, isMenu: true, isFree: false,
        taxRate: draft.product.tax_rate == null ? null : Number(draft.product.tax_rate),
        detail: menuDetail(draft.menu, draft.optionIds, draft.componentOptions),
        depositCents: counterLineDeposit(draft.product.id, sel.options.map(o => 'productId' in o ? o.productId
          : Object.values(draft.menu!.products).flatMap(p => p.options.items).find(i => i.id === o.id)?.linkedProductId), deposits),
      });
      return;
    }
    if (draft.config) {
      const sel = optionSelection(draft.config, draft.optionIds);
      if (!sel.ok) {
        const open = productSteps(draft.config, draft.optionIds).find(s => !s.ok);
        if (open) setDraft(d => d && { ...d, stepKey: open.key });
        setError(optionError(sel, draft.config));
        return;
      }
      addLine({
        key: nextKey(), productId: draft.product.id, name: draft.product.name, quantity: 1,
        optionIds: draft.optionIds, componentOptions: [], preparationNote: draft.note,
        unitCents: productPriceCents(draft.product) + sel.chargeCents, isMenu: false, isFree: false,
        taxRate: draft.product.tax_rate == null ? null : Number(draft.product.tax_rate),
        detail: optionDetail(draft.config, draft.optionIds),
        depositCents: counterLineDeposit(draft.product.id, sel.options.map(o => draft.config!.items.find(i => i.id === o.id)?.linkedProductId), deposits),
      });
    }
  }

  function addFreeLine() {
    const cents = Math.round(Number(freePrice.replace(',', '.')) * 100);
    const tax = Number(freeTax);
    if (!freeName.trim() || !Number.isFinite(cents) || cents < 0 || !Number.isFinite(tax)) {
      setError('Freie Position: Name, Preis und Steuersatz prüfen.');
      return;
    }
    addLine({
      key: nextKey(), productId: null, name: freeName.trim(), quantity: 1, optionIds: [], componentOptions: [],
      preparationNote: '', unitCents: cents, isMenu: false, isFree: true, taxRate: tax,
    });
    setFreeOpen(false); setFreeName(''); setFreePrice(''); setFreeTax('19'); setError('');
  }

  async function place(pay: CounterPay, markPaid: boolean): Promise<boolean> {
    if (placingRef.current) return false;
    if (!cart.length) { setError('Warenkorb ist leer.'); return false; }
    if (deliveryBlock) { setError(deliveryBlock); return false; }
    const customerName = name.trim() || (when === 'later' ? 'Telefon' : 'Theke');
    placingRef.current = true;
    setBusy(true); setError('');
    const channel: CounterChannel = when === 'later' ? 'phone' : 'counter';
    // A Theke order, or a phone order of drinks only, skips the kitchen board and is ready at once (a drinks-only phone
    // order still gets the server kitchen ticket when a kitchen network printer is assigned); a phone order with food
    // goes to the kitchen unpaid (counterPlacementSkipsKitchen).
    const drinksOnly = isDrinksOnlyLines(cart.map(l => l.isFree ? null : l.productId), drinkProductIds(products, categories));
    const skipsKitchen = counterPlacementSkipsKitchen(channel, drinksOnly);
    try {
      const { data, error: err } = await db.rpc('create_counter_order_v1', {
        p_tenant_id: tenantId,
        p_channel: channel,
        p_payment_method: pay,
        p_customer_name: customerName,
        p_customer_phone: phone.trim() || null,
        p_notes: notes.trim() || null,
        p_items: toOrderItems(cart),
        p_free_items: toFreeItems(cart),
        p_context: counterContext(deliveryType, address, dueCents),
        p_mark_paid: markPaid,
        p_source: 'admin_ui',
      });
      if (err) {
        // A refused order may mean a changed price or option: the next opening of a product reads it again.
        setError(counterDeliveryError(err) ?? err.message);
        expireThekeOptions(tenantId);
        void refreshCatalog();
        return false;
      }
      const orderId = typeof data?.orderId === 'string' ? data.orderId : '';
      kickReceipts(db, tenantId);
      if (skipsKitchen && orderId) void markDrinksOnlyReady(db, tenantId, orderId);
      // A phone delivery prints its kitchen ticket with the Fahrer-Bon (the kitchen network printer, else PassPRNT here);
      // its till receipt prints when it is paid, as for every phone order.
      const driver = delivering && !!orderId;
      const nextLast = {
        orderId, orderNumber: Number(data.orderNumber), totalCents: data.totalCents as number, pay,
        printStatus: ((markPaid || driver) && orderId ? 'waiting' : 'idle') as ThekePrintStatus, printMessage: null as string | null,
        kind: (driver ? 'kitchen' : 'fiscal') as ThekePrintKind,
      };
      setLast(nextLast);
      setCart([]); setName(''); setPhone(''); setNotes(''); setPayOpen(null); setGiven(null); setGivenText('');
      setOrderType('pickup'); setAddress(EMPTY_ADDRESS);
      if (driver) {
        waitingResumeRef.current = orderId;
        void printDriverTicket(orderId).then(result => {
          setLast(prev => prev && prev.orderId === orderId
            ? { ...prev, printStatus: result.status, printMessage: result.message }
            : prev);
        });
      }
      // Print must not block or undo the sale; the receipt goes to the network printer, or PassPRNT opens once the
      // fiscal HTML print URL is ready.
      if (markPaid && orderId) {
        waitingResumeRef.current = orderId;
        void printThekeReceipt(db, tenantId, orderId, {
          orderNumber: nextLast.orderNumber, totalCents: nextLast.totalCents, pay,
        }).then(result => {
          setLast(prev => prev && prev.orderId === orderId
            ? { ...prev, printStatus: result.status, printMessage: result.message }
            : prev);
        });
      }
      resetReaderFlow();
      return true;
    } finally {
      placingRef.current = false;
      setBusy(false);
    }
  }

  async function confirmReaderPaid(key: string, chargedCents: number | undefined) {
    if (!mountedRef.current || confirmOnceRef.current || placingRef.current) return;
    if (!paidAmountMatches(chargedCents, totalCents)) {
      stopReaderPoll();
      readerInFlightRef.current = false;
      updateReaderResumePhase(tenantId, key, 'paid_unbooked');
      setReaderPhase('paid_unbooked');
      setReaderMessage(`Am Solo bezahlt${typeof chargedCents === 'number' ? ` (${formatMoney(chargedCents)})` : ''}, der Betrag passt nicht zur Bestellung — nicht automatisch gebucht, bitte prüfen und manuell nachbuchen.`);
      return;
    }
    // Claimed before booking: a remount from here on never books again automatically (the booking may exist).
    if (!claimReaderBooking(tenantId, key)) {
      readerInFlightRef.current = false;
      setReaderPhase('paid_unbooked');
      setReaderMessage('Diese Solo-Zahlung wird schon gebucht — bitte in den Bestellungen prüfen.');
      return;
    }
    confirmOnceRef.current = true;
    setReaderPhase('success');
    setReaderMessage('');
    const booked = await place('card', true);
    if (!booked) {
      confirmOnceRef.current = false;
      readerInFlightRef.current = false;
      updateReaderResumePhase(tenantId, key, 'paid_unbooked');
      setReaderPhase('paid_unbooked');
      setReaderMessage('Zahlung am Solo erfolgreich, Buchung fehlgeschlagen — bitte manuell nachbuchen.');
    }
  }

  function markUnclear(key: string) {
    stopReaderPoll();
    readerInFlightRef.current = false;
    updateReaderResumePhase(tenantId, key, 'unclear');
    setReaderPhase('unclear');
    setReaderMessage(UNCLEAR_MESSAGE);
  }

  function markTerminal(key: string, status: string) {
    stopReaderPoll();
    readerInFlightRef.current = false;
    updateReaderResumePhase(tenantId, key, 'failed');
    setReaderPhase(status === 'cancelled' ? 'cancelled' : status === 'timeout' ? 'timeout' : 'failed');
    setReaderMessage(startRejectionRef.current ? `${startRejectionRef.current} Keine Buchung.`
      : status === 'cancelled' ? 'Zahlung abgebrochen. Keine Buchung.'
        : status === 'timeout' ? 'Zeitüberschreitung am Terminal. Keine Buchung.'
          : 'Karte abgelehnt oder Zahlung fehlgeschlagen. Keine Buchung.',
    );
  }

  function closeCardSheet() {
    if (readerPhase === 'paid_unbooked' || readerPhase === 'success') return;
    const key = idempotencyKey;
    if (!key) {
      resetReaderFlow();
      setPayOpen(null);
      return;
    }
    // Unclear (unbound) checkout: the sheet closes, the key stays, so a new Karte resumes it instead of charging twice.
    if (readerPhase === 'unclear') {
      stopReaderPoll();
      readerInFlightRef.current = false;
      setPayOpen(null);
      return;
    }
    // Never discard a key that may still charge: confirm remote terminal non-success first.
    void (async () => {
      try {
        const status = await deskCall<ReaderStatus>(
          '/api/sumup/checkout/status', { tenantId, idempotencyKey: key },
        );
        if (status.status === 'successful') {
          await confirmReaderPaid(key, status.amountCents);
          return;
        }
        if (status.status === 'pending') {
          if (isUnboundUnclear(status, readerStartedAtRef.current, Date.now())) {
            markUnclear(key);
            setPayOpen(null);
            return;
          }
          const cancelled = await deskCall<ReaderStatus>(
            '/api/sumup/checkout/cancel', { tenantId, idempotencyKey: key },
          ).catch(() => null);
          if (cancelled?.status === 'successful') {
            await confirmReaderPaid(key, cancelled.amountCents);
            return;
          }
          if (!cancelled || cancelled.status === 'pending') {
            if (isPastPendingCap(readerStartedAtRef.current, Date.now())) {
              markUnclear(key);
              setPayOpen(null);
              return;
            }
            beginReaderPoll(key, 'Zahlung am Solo läuft noch — bitte warten, nicht neu starten.');
            return;
          }
        }
      } catch {
        if (isPastPendingCap(readerStartedAtRef.current, Date.now())) {
          markUnclear(key);
          setPayOpen(null);
          return;
        }
        setReaderMessage('Status unklar — Checkout behalten, nicht neu starten.');
        return;
      }
      resetReaderFlow();
      setPayOpen(null);
    })();
  }

  async function pollReaderStatus(key: string) {
    let status: ReaderStatus;
    try {
      status = await deskCall<ReaderStatus>('/api/sumup/checkout/status', { tenantId, idempotencyKey: key });
    } catch (err) {
      const action = statusErrorAction((err as { code?: string }).code, readerStartedAtRef.current, Date.now());
      if (action === 'terminal') markTerminal(key, 'failed');
      else if (action === 'unclear') markUnclear(key);
      else setReaderMessage(err instanceof Error ? err.message : 'Status konnte nicht geladen werden.');
      return;
    }
    try {
      if (status.status === 'successful') {
        stopReaderPoll();
        setReaderMessage('');
        await confirmReaderPaid(key, status.amountCents);
        return;
      }
      if (status.status === 'failed' || status.status === 'cancelled' || status.status === 'timeout') {
        markTerminal(key, status.status);
        return;
      }
      if (isUnboundUnclear(status, readerStartedAtRef.current, Date.now())) {
        markUnclear(key);
        return;
      }
      if (isPastPendingCap(readerStartedAtRef.current, Date.now())) {
        // Ask SumUp to stop; if the Solo may still charge (cancel pending or unreachable) the checkout turns
        // unklar with its key kept — never a new key from a local timeout.
        const cancelled = await deskCall<ReaderStatus>(
          '/api/sumup/checkout/cancel', { tenantId, idempotencyKey: key },
        ).catch(() => null);
        if (cancelled?.status === 'successful') {
          stopReaderPoll();
          setReaderMessage('');
          await confirmReaderPaid(key, cancelled.amountCents);
          return;
        }
        if (!cancelled || cancelled.status === 'pending') {
          markUnclear(key);
          return;
        }
        stopReaderPoll();
        readerInFlightRef.current = false;
        updateReaderResumePhase(tenantId, key, 'failed');
        setReaderPhase(cancelled.status === 'cancelled' ? 'timeout' : 'failed');
        setReaderMessage('Zeitüberschreitung. Keine Buchung — bitte erneut versuchen.');
      }
    } catch (err) {
      setReaderMessage(err instanceof Error ? err.message : 'Status konnte nicht geladen werden.');
    }
  }

  async function startReaderCheckout(key: string, claimed = false) {
    if (!claimed) {
      if (placingRef.current || busy || readerInFlightRef.current) return;
      readerInFlightRef.current = true;
    } else if (placingRef.current) {
      readerInFlightRef.current = false;
      return;
    }
    // A checkout stored by an earlier mount that may still charge (or has charged) wins over a new key.
    const stored = readReaderResume(tenantId);
    if (blocksNewCheckout(stored, key)) {
      readerInFlightRef.current = false;
      resumeRanRef.current = null;
      restoreReader(stored!);
      return;
    }
    if (stored?.idempotencyKey === key) {
      readerStartedAtRef.current = stored.startedAt;
      updateReaderResumePhase(tenantId, key, 'pending');
    } else {
      readerStartedAtRef.current = Date.now();
      writeReaderResume({
        tenantId, idempotencyKey: key, phase: 'pending', amountCents: totalCents, startedAt: readerStartedAtRef.current,
        cart, name, phone, notes, when,
      });
    }
    setIdempotencyKey(key);
    setReaderPhase('starting');
    setReaderMessage('');
    confirmOnceRef.current = false;
    let started: ReaderStatus | null = null;
    let startError = '';
    startRejectionRef.current = '';
    try {
      started = await deskCall<ReaderStatus>('/api/sumup/checkout', {
        tenantId, idempotencyKey: key, amountCents: totalCents, currency: 'EUR',
      });
    } catch (err) {
      startError = err instanceof Error ? err.message : 'Solo-Checkout fehlgeschlagen.';
      if (typeof (err as { code?: unknown }).code === 'string') startRejectionRef.current = startError;
    }
    const action = startAction(started);
    if (action === 'book') {
      await confirmReaderPaid(key, started!.amountCents);
      return;
    }
    if (action === 'terminal') {
      readerInFlightRef.current = false;
      updateReaderResumePhase(tenantId, key, 'failed');
      setReaderPhase(started!.status === 'cancelled' ? 'cancelled' : 'failed');
      setReaderMessage('Zahlung am Solo nicht gestartet. Keine Buchung.');
      return;
    }
    await beginReaderPoll(key, startError ? `${startError} Status wird geprüft — nicht neu starten.` : '');
  }

  async function resumeOrRetryReaderCheckout() {
    if (placingRef.current || busy || readerInFlightRef.current || readerPhase === 'paid_unbooked' || readerPhase === 'success') return;
    const prev = idempotencyKey;
    if (prev) {
      try {
        const status = await deskCall<ReaderStatus>(
          '/api/sumup/checkout/status', { tenantId, idempotencyKey: prev },
        );
        if (status.status === 'successful') {
          await confirmReaderPaid(prev, status.amountCents);
          return;
        }
        if (status.status === 'pending') {
          readerInFlightRef.current = true;
          await startReaderCheckout(prev, true);
          return;
        }
        // Only mint a new key after status poll reports remote terminal non-success.
      } catch {
        // Uncertain remote — resume same key, never mint.
        readerInFlightRef.current = true;
        await startReaderCheckout(prev, true);
        return;
      }
    }
    await startReaderCheckout(newIdempotencyKey());
  }

  // Runs once per restored checkout, one render after restoreReader, so place() books the restored order.
  async function runReaderResume(entry: ReaderResume) {
    const key = entry.idempotencyKey;
    const remote = entry.phase === 'booking' || entry.phase === 'paid_unbooked' || entry.phase === 'unclear' ? null
      : await deskCall<ReaderStatus>('/api/sumup/checkout/status', { tenantId, idempotencyKey: key }).catch(() => null);
    const action = resumeAction(entry, remote, Date.now());
    if (action === 'book') { readerInFlightRef.current = true; await confirmReaderPaid(key, remote!.amountCents); return; }
    if (action === 'manual') {
      readerInFlightRef.current = false;
      updateReaderResumePhase(tenantId, key, 'paid_unbooked');
      setReaderPhase('paid_unbooked');
      setReaderMessage('Zahlung am Solo war erfolgreich, die Buchung ist nicht bestätigt — bitte in den Bestellungen prüfen und nur falls nötig manuell nachbuchen.');
      return;
    }
    if (action === 'unclear') { markUnclear(key); return; }
    if (action === 'terminal') { markTerminal(key, remote!.status); return; }
    await beginReaderPoll(key, 'Zahlung am Solo läuft noch — bitte warten, nicht neu starten.');
  }

  useEffect(() => {
    if (!resumeEntry || resumeRanRef.current === resumeEntry.idempotencyKey) return;
    resumeRanRef.current = resumeEntry.idempotencyKey;
    setResumeEntry(null);
    void runReaderResume(resumeEntry);
  });

  // Unclear checkout the staff checked on the Solo as not paid: releases the key and the cart, books nothing.
  function releaseUnpaidReader() {
    if (!canReleaseHeldKey(readerPhase)) return;
    resetReaderFlow();
    setPayOpen(null);
  }

  // Manual card booking from the Solo sheet: never with an amount other than the one stored with the held key.
  function bookCardManually() {
    const stored = idempotencyKey ? readReaderResume(tenantId) : null;
    if (stored && stored.idempotencyKey === idempotencyKey && !paidAmountMatches(stored.amountCents, totalCents)) {
      setReaderMessage(`Die Solo-Zahlung war über ${formatMoney(stored.amountCents)}, die Bestellung zeigt ${formatMoney(totalCents)} — nicht gebucht, bitte prüfen.`);
      return;
    }
    void place('card', true);
  }

  // paid_unbooked after a remount: the booking may already exist. Closing clears the order without booking again.
  function closeAlreadyBooked() {
    resetReaderFlow();
    setCart([]); setName(''); setPhone(''); setNotes(''); setPayOpen(null);
  }

  // The kitchen ticket with the Fahrer-Bon of a phone delivery, read back from the order so it prints what was stored.
  async function printDriverTicket(orderId: string, reprint = false): Promise<ThekePrintResult> {
    const failed = (message: string): ThekePrintResult => ({ orderId, status: 'failed', message });
    try {
      const [o, i] = await Promise.all([
        readOrder(db, tenantId, TICKET_ORDER_COLUMNS, orderId),
        db.from('order_items').select(TICKET_ITEM_COLUMNS).eq('tenant_id', tenantId).eq('order_id', orderId).order('created_at'),
      ]);
      if (o.error || i.error || !o.data) return failed('Fahrer-Bon: Bestellung nicht geladen — „Erneut drucken“.');
      const order = { ...o.data, order_items: i.data ?? [] } as KitchenTicketOrder & { id: string; total_cents: number };
      return await printKitchenTicket(db, tenantId, order, { reprint });
    } catch {
      return failed('Fahrer-Bon: Bestellung nicht geladen — „Erneut drucken“.');
    }
  }

  function reprintLast() {
    if (!last?.orderId) return;
    waitingResumeRef.current = last.orderId;
    setLast(prev => prev && { ...prev, printStatus: 'waiting', printMessage: null });
    void (last.kind === 'kitchen' ? printDriverTicket(last.orderId, true) : printThekeReceipt(db, tenantId, last.orderId, {
      orderNumber: last.orderNumber, totalCents: last.totalCents, pay: last.pay,
    }, { reprint: true })).then(result => {
      setLast(prev => prev && prev.orderId === last.orderId
        ? { ...prev, printStatus: result.status, printMessage: result.message }
        : prev);
    });
  }

  function startPay(pay: CounterPay) {
    if (placingRef.current || busy) return;
    if (!cart.length) { setError('Warenkorb ist leer.'); return; }
    if (!cartOpen && !(pay === 'card' && when === 'now')) return;
    if (when === 'later') { void place(pay, false); return; }
    // Prior key still held — reopen its sheet; status-check before any new Solo checkout (no blind mint).
    if (pay === 'card' && idempotencyKey) {
      setPayOpen('card');
      setGiven(null);
      setGivenText('');
      setError('');
      if (readerReady) void resumeOrRetryReaderCheckout();
      return;
    }
    if (pay === 'card' && readerReady) {
      if (readerInFlightRef.current || readerPhase === 'paid_unbooked' || readerPhase === 'success') return;
      readerInFlightRef.current = true;
    }
    // Bar starts on "passend": the given field shows the amount it assumes.
    setPayOpen(pay); setGiven(pay === 'cash' ? totalCents : null); setGivenText(pay === 'cash' ? centsText(totalCents) : ''); setError('');
    if (pay === 'card') {
      stopReaderPoll();
      setReaderPhase('idle');
      setReaderMessage('');
      confirmOnceRef.current = false;
      if (readerReady) {
        const key = newIdempotencyKey();
        setIdempotencyKey(key);
        void startReaderCheckout(key, true);
      } else {
        setIdempotencyKey(null);
      }
    }
  }

  // Kassenlade öffnen: drawer pulse only (no sale, no receipt, no print), recorded in the audit trail first.
  async function openDrawer() {
    setDrawerBusy(true);
    setDrawerNotice(null);
    try {
      const result = await openCashDrawer(db, tenantId);
      if (result.status === 'refused') setDrawerNotice({ tone: 'danger', text: result.message });
      else if (!result.logged) setDrawerNotice({ tone: 'warn', text: 'Kassenlade geöffnet, aber die Öffnung wurde nicht protokolliert.' });
    } finally {
      setDrawerBusy(false);
    }
  }

  if (loadError) return <EmptyState title="Theke">{loadError}</EmptyState>;

  const imageSrc = (image: CounterTileImage, variant: ImageVariant) => thekeImageSrc(db, image, variant);
  const tileImage = (p: CounterProduct) => counterTileImage(p, menus.find(m => m.productId === p.id)?.bannerCard);
  const productById = (id: string | null | undefined) => (id ? products.find(p => p.id === id) : undefined);
  // The image of an option (docs/OPTION_RULES.md, "Bilder der Optionen"): the square photo of its product from the config,
  // else from the product list; without one the tile stays text.
  const optionThumb = (item: Pick<OptionItemConfig, 'linkedProductId' | 'imagePath'>) => {
    const path = item.imagePath ?? productById(item.linkedProductId)?.image_square_path;
    return path ? thekeImageSrc(db, { kind: 'photo', path }, 'thumb') : null;
  };
  const drinkIds = drinkProductIds(products, categories);
  const sectionThumb = (s: CounterSection) => {
    for (const p of s.products) { const src = imageSrc(tileImage(p), 'thumb'); if (src) return src; }
    return null;
  };
  const freeButton = (where: 'rail' | 'bar') => canAddFreeLine(role) && (
    <button type="button" className={`theke-free theke-free-${where}`} disabled={!cartOpen} onClick={() => setFreeOpen(true)}>
      <Icon name="plus" size={18} />Freie Position…
    </button>
  );
  const payText = (pay: CounterPay) => (pay === 'card' ? 'Karte' : 'Bar');
  const soloTrouble = !readerReady || soloHelpOpen
    || readerPhase === 'failed' || readerPhase === 'cancelled' || readerPhase === 'timeout'
    || readerPhase === 'paid_unbooked' || readerPhase === 'unclear';

  return <div className="theke-page" data-density="betrieb">
    <h1 className="sr-only">Theke</h1>
    <div className="theke-bar">
      {last ? <span className={`theke-last${last.printStatus === 'failed' || last.printStatus === 'skipped' ? ' failed' : ''}`} role="status">
        {printDone(last.printStatus) && <Icon name="check" size={18} />}
        <span>Nr. {last.orderNumber} · {formatMoney(last.totalCents)} {payText(last.pay)}{lastPrintText(last.printStatus, last.kind)}</span>
        {last.printStatus !== 'idle' && <button type="button" className="theke-last-reprint" onClick={reprintLast}>
          {printDone(last.printStatus) ? 'Nochmal drucken' : 'Erneut drucken'}</button>}
      </span> : <span className="theke-bar-hint">Listenpreis ohne Shop-Aktionen</span>}
      <span className="theke-bar-gap" />
      <CustomerDisplayButton tenantId={tenantId} counterKey={customerDisplay.counterKey} displays={customerDisplay.displays} refresh={customerDisplay.refresh} />
      {freeButton('bar')}
      {canOpenCashDrawer(role) && <Button variant="secondary" icon="inbox" busy={drawerBusy} onClick={() => void openDrawer()}>Lade öffnen</Button>}
    </div>
    {/* Kiosk orders to be paid here ("An der Kasse bezahlen", docs/KIOSK.md); nothing while there is none. */}
    <KioskOpenOrders db={db} tenantId={tenantId} />
    {error && <Notice tone="danger">{error}</Notice>}
    {drawerNotice && <Notice tone={drawerNotice.tone}>{drawerNotice.text}</Notice>}
    {last && (last.printStatus === 'failed' || last.printStatus === 'skipped') && (
      <Notice tone="danger">
        {last.printMessage || 'Bondruck fehlgeschlagen.'}{' '}
        <button type="button" className="text-link" onClick={reprintLast}>Erneut drucken</button>
      </Notice>
    )}

    <div className="theke-layout">
      <nav className="theke-rail" aria-label="Kategorien">
        <div className="theke-cats" role="tablist" aria-label="Kategorien">
          {sections.map(s => {
            const active = activeSection?.id === s.id;
            const thumb = sectionThumb(s);
            return <button key={s.id} type="button" role="tab" aria-selected={active}
              className={`theke-cat${active ? ' active' : ''}${s.menus ? ' menus' : ''}`} onClick={() => setSectionId(s.id)}>
              <span className="theke-cat-thumb" aria-hidden="true">{thumb ? <ThekeImg image={thumb} width={40} height={40} /> : initials(s.name)}</span>
              <span className="theke-cat-name">{s.name}</span>
              <span className="theke-cat-count" aria-label={`${s.products.length} Artikel`}>{s.products.length}</span>
            </button>;
          })}
        </div>
        {freeButton('rail')}
      </nav>

      <div className="theke-tiles" role="tabpanel" aria-label={activeSection?.name ?? 'Artikel'}>
        {(activeSection?.products ?? []).map(p => {
          const src = imageSrc(tileImage(p), 'tile');
          const count = productQuantity(cart, p.id);
          const isMenu = menuIds.has(p.id);
          const hint = isMenu ? null : choiceHint(optionHints[p.id]);
          return <button key={p.id} type="button" className={`theke-tile${isMenu ? ' menu' : ''}`} disabled={!cartOpen} onClick={() => void openProduct(p)}
            aria-label={`${p.name}, ${formatMoney(productPriceCents(p))}${count ? `, ${count} in der Bestellung` : ''}`}>
            <span className="theke-tile-media">
              {src ? <ThekeImg image={src} width={320} height={320} />
                : <span className="theke-tile-fallback" aria-hidden="true">{initials(p.name)}</span>}
              {isMenu && <span className="theke-tile-badge">Menü</span>}
              {count > 0 && <span className="theke-tile-count" aria-hidden="true">{count}</span>}
            </span>
            <span className="theke-tile-name">{p.name}</span>
            <span className="theke-tile-foot">
              <span className="theke-tile-price">{formatMoney(productPriceCents(p))}</span>
              {hint && <span className="theke-tile-hint">{hint}</span>}
            </span>
          </button>;
        })}
        {activeSection && activeSection.products.length === 0 && <EmptyState title="Keine Artikel">In dieser Kategorie ist nichts verfügbar.</EmptyState>}
        {!sections.length && <EmptyState title="Keine Artikel">Im Sortiment ist gerade nichts für die Theke verfügbar.</EmptyState>}
      </div>

      <aside className="theke-order" aria-label="Bestellung">
        <div className="theke-order-head">
          <Segmented label="Wann" className="theke-when" options={[{ value: 'now', label: 'Jetzt' }, { value: 'later', label: 'Telefon · später' }]}
            value={when} onChange={v => setWhen(v as CounterWhen)} />
          <div className="theke-fields">
            <label className="theke-field"><span>Name</span>
              <input value={name} onChange={e => setName(e.target.value)} placeholder="oder Kennzeichen" autoComplete="off" /></label>
            {!notesOpen && !notes && <button type="button" className="theke-note-toggle" onClick={() => setNotesOpen(true)}>+ Hinweis</button>}
          </div>
          {when === 'later' && <Segmented label="Bestellart" className="theke-type"
            options={[{ value: 'pickup', label: 'Abholung' }, { value: 'delivery', label: 'Lieferung' }]}
            value={orderType} onChange={v => setOrderType(v as CounterOrderType)} />}
          {when === 'later' && <label className="theke-field"><span>Telefon</span>
            <input value={phone} onChange={e => setPhone(e.target.value)} type="tel" inputMode="tel"
              placeholder={delivering ? 'für den Fahrer' : 'optional'} /></label>}
          {delivering && <div className="theke-address" role="group" aria-label="Lieferadresse">
            <label className="theke-field theke-street"><span>Straße & Nr.</span>
              <input value={address.street} onChange={e => setAddress(a => ({ ...a, street: e.target.value }))} autoComplete="off" /></label>
            <label className="theke-field theke-postal"><span>PLZ</span>
              <input value={address.postalCode} onChange={e => setAddress(a => ({ ...a, postalCode: e.target.value }))} inputMode="numeric" autoComplete="off" /></label>
            <label className="theke-field theke-city"><span>Ort</span>
              <input value={address.city} onChange={e => setAddress(a => ({ ...a, city: e.target.value }))} autoComplete="off" /></label>
          </div>}
          {delivering && (deliveryEnabled === false || quote) && <p className={`theke-delivery-note${deliveryEnabled === false || (quote && !quote.ok) ? ' warn' : ''}`} role="status">
            {deliveryEnabled === false ? DELIVERY_OFF_TEXT : quote && deliveryQuoteText(quote)}
            {deliveryEnabled !== false && quote && !quote.ok && quote.reason === 'other' && <> <Button variant="secondary" onClick={() => setQuoteRetry(n => n + 1)}>Erneut prüfen</Button></>}</p>}
          {(notesOpen || notes) && <label className="theke-field"><span>Hinweis</span>
            <input value={notes} onChange={e => setNotes(e.target.value)} placeholder="z. B. in 20 Min." autoFocus={notesOpen && !notes} /></label>}
        </div>
        <ul className="theke-cart">
          {cart.map(l => <li key={l.key} className="theke-line">
            <div className="theke-stepper" role="group" aria-label={`Menge ${l.name}`}>
              <button type="button" aria-label={`${l.name}: eins weniger`} disabled={!cartOpen} onClick={() => changeQuantity(l.key, -1)}>−</button>
              <output aria-live="polite">{l.quantity}</output>
              <button type="button" aria-label={`${l.name}: eins mehr`} disabled={!cartOpen || l.quantity >= MAX_LINE_QUANTITY}
                onClick={() => changeQuantity(l.key, 1)}>+</button>
            </div>
            <div className="theke-line-text">
              <strong>{l.name}{l.isFree && <> <StatusBadge tone="warn">Frei</StatusBadge></>}</strong>
              {!!l.detail?.length && <LineParts parts={l.detail} />}
              {l.preparationNote && <span className="theke-line-note">Hinweis: {l.preparationNote}</span>}
              {!!l.depositCents && <span className="theke-line-detail">+ {formatMoney(l.depositCents)} Pfand{l.quantity > 1 ? ' je Stück' : ''}</span>}
            </div>
            <span className="theke-line-price">{formatMoney(l.unitCents * l.quantity)}</span>
          </li>)}
          {!cart.length && <li className="theke-cart-empty">Noch keine Positionen – Artikel antippen.</li>}
        </ul>
        <div className="theke-order-foot">
          {!cartOpen && <p className="theke-hint">Kartenzahlung offen – erst am Solo prüfen.</p>}
          {deliveryFeeCents > 0 && <p className="theke-fee"><span>Liefergebühr</span><span>{formatMoney(deliveryFeeCents)}</span></p>}
          <div className="theke-total">
            <span className="theke-total-label">Summe<small>{totalNote(depositCents, deliveryFeeCents)}</small></span>
            <strong>{formatMoney(dueCents)}</strong>
          </div>
          <div className="theke-pay">
            <button type="button" className="theke-pay-btn theke-pay-cash" disabled={!cart.length || busy || !cartOpen || !!deliveryBlock} onClick={() => startPay('cash')}>
              <Icon name="euro" size={24} />Bar</button>
            <button type="button" className="theke-pay-btn theke-pay-card" disabled={!cart.length || busy || !!deliveryBlock} onClick={() => startPay('card')}>
              <Icon name="card" size={24} />Karte</button>
          </div>
          {when === 'later' && !delivering && <p className="theke-hint">Wird bestätigt und erscheint sofort in der Küche als „Telefon · unbezahlt“ (Abholzeit in den Hinweis); Zahlung bleibt offen bis zur Abholung.</p>}
          {delivering && <p className="theke-hint">{cart.length && deliveryBlock && !quote && deliveryEnabled !== false ? `${deliveryBlock} ` : ''}Lieferung: erscheint sofort in der Küche, Fahrer-Bon wird gedruckt; Bar oder Karte = Zahlung an der Tür; Kartenzahlung an der Tür danach in Bestellungen bestätigen.</p>}
        </div>
      </aside>
    </div>

    <Sheet open={!!draft} onClose={() => setDraft(null)} className="theke-sheet" wide
      title={draft && <span className="theke-sheet-title">{draft.product.name}<span className="theke-sheet-price">{formatMoney(draftCents(draft))}</span></span>}
      footer={draft && <><Button variant="secondary" size="lg" onClick={() => setDraft(null)}>Abbrechen</Button>
        <DraftAction draft={draft} cents={draftCents(draft)} onConfirm={confirmDraft} onStep={key => { setError(''); setDraft(d => d && { ...d, stepKey: key }); }} /></>}>
      {draft && !draft.isMenu && draft.config && <ProductConfigurator config={draft.config} optionIds={draft.optionIds}
        onChange={ids => setDraft(d => d && { ...d, optionIds: ids })} stepKey={draft.stepKey} onStep={key => setDraft(d => d && { ...d, stepKey: key })}
        note={draft.note} onNote={n => setDraft(d => d && { ...d, note: n })} thumbFor={optionThumb} />}
      {draft?.isMenu && draft.menu && <MenuConfigurator menu={draft.menu} optionIds={draft.optionIds} componentOptions={draft.componentOptions}
        stepKey={draft.stepKey} onStep={key => setDraft(d => d && { ...d, stepKey: key })}
        onOptions={(ids, comps) => setDraft(d => d && { ...d, optionIds: ids, componentOptions: comps })}
        note={draft.note} onNote={n => setDraft(d => d && { ...d, note: n })} drinkIds={drinkIds}
        thumbFor={item => imageSrc((p => p ? counterTileImage(p) : null)(productById(item.linkedProductId)), 'thumb')} optionThumbFor={optionThumb} />}
    </Sheet>

    <Sheet open={payOpen === 'cash'} onClose={() => setPayOpen(null)} title="Bar kassieren" className="theke-sheet"
      footer={<><Button variant="secondary" size="lg" onClick={() => setPayOpen(null)}>Abbrechen</Button>
        <button type="button" className="theke-pay-btn theke-pay-cash theke-sheet-go" disabled={busy || !change?.ok} aria-busy={busy || undefined}
          onClick={() => void place('cash', true)}>{busy ? 'Bitte warten …' : 'Bar bezahlt'}</button></>}>
      <p className="theke-due"><span>Zu zahlen</span><strong>{formatMoney(totalCents)}</strong></p>
      <p className="theke-cash-label">Kunde gibt</p>
      <div className="theke-cash-presets">
        {CASH_PRESETS(totalCents).map(c => <button key={c} type="button" className={!cashOther && given === c ? 'active' : ''} aria-pressed={!cashOther && given === c}
          onClick={() => { setCashOther(false); setGiven(c); setGivenText(centsText(c)); }}>
          {c === totalCents && <small>Passend</small>}<strong>{formatMoney(c)}</strong></button>)}
        <button type="button" className={`theke-cash-other${cashOther ? ' active' : ''}`} aria-pressed={cashOther}
          onClick={() => { setCashOther(true); setGiven(null); setGivenText(''); }}>Anderer Betrag …</button>
      </div>
      {cashOther && <label className="theke-field theke-given"><span>Gegeben</span><input inputMode="decimal" value={givenText} autoFocus onChange={e => {
        setGivenText(e.target.value);
        const n = Number(e.target.value.replace(',', '.'));
        setGiven(Number.isFinite(n) && e.target.value.trim() ? Math.round(n * 100) : null);
      }} placeholder="0,00" /></label>}
      {change?.ok && <p className="theke-change"><span>Rückgeld</span><strong>{formatMoney(change.changeCents)}</strong></p>}
      {change && !change.ok && <Notice tone="warn">Noch {formatMoney(change.missingCents)} fehlen.</Notice>}
    </Sheet>

    <Sheet open={payOpen === 'card'} onClose={closeCardSheet} title="Kartenzahlung" className="theke-sheet"
      footer={soloSheet ? <>
        <Button variant="secondary" size="lg" onClick={closeCardSheet}
          disabled={busy || readerPhase === 'success' || readerPhase === 'paid_unbooked'}>Abbrechen</Button>
        {!soloTrouble && <Button variant="ghost" size="lg" onClick={() => setSoloHelpOpen(true)}>Problem am Solo?</Button>}
        {soloTrouble && <>
          {readerReady && (readerPhase === 'failed' || readerPhase === 'cancelled' || readerPhase === 'timeout') && (
            <Button size="lg" busy={busy} onClick={() => void resumeOrRetryReaderCheckout()}>Erneut an Solo</Button>
          )}
          {canReleaseHeldKey(readerPhase) && (
            <Button variant="secondary" size="lg" disabled={busy} onClick={releaseUnpaidReader}>Nicht bezahlt (am Solo geprüft)</Button>
          )}
          <Button variant="secondary" size="lg" busy={busy}
            disabled={readerPhase === 'waiting' || readerPhase === 'starting' || readerPhase === 'success'}
            onClick={bookCardManually}>Manuell: Karte bezahlt</Button>
        </>}
      </> : <>
        <Button variant="secondary" size="lg" onClick={closeCardSheet}>Abgelehnt · zurück</Button>
        <button type="button" className="theke-pay-btn theke-pay-card theke-sheet-go" disabled={busy} aria-busy={busy || undefined}
          onClick={() => void place('card', true)}>{busy ? 'Bitte warten …' : 'Karte bezahlt'}</button>
      </>}>
      <p className="theke-due"><span>Betrag am Kartenterminal</span><strong>{formatMoney(totalCents)}</strong></p>
      {soloSheet ? <>
        {!readerReady && readerPhase !== 'starting' && readerPhase !== 'waiting' && (
          <Notice tone="warn">Status kann gerade nicht automatisch geprüft werden – bitte am Solo prüfen.</Notice>
        )}
        {(readerPhase === 'starting' || readerPhase === 'waiting') && (
          <p className="theke-card-step">Warte auf Karte am {readerName ? `Solo „${readerName}“` : 'Solo'}… Bitte Kunde zahlen lassen.</p>
        )}
        {readerPhase === 'success' && <Notice tone="ok">Zahlung erfolgreich — Buchung wird bestätigt…</Notice>}
        {readerPhase === 'paid_unbooked' && <>
          <Notice tone="warn">Karte bereits bezahlt — bitte nur noch manuell nachbuchen (kein Abbrechen/Erneut).</Notice>
          <p className="theke-hint">Steht die Bestellung schon in den Bestellungen?{' '}
            <button type="button" className="text-link" onClick={closeAlreadyBooked}>Schon gebucht · schließen</button></p>
        </>}
        {readerMessage && <Notice tone={readerPhase === 'unclear' ? 'warn' : 'danger'}>{readerMessage}</Notice>}
        {readerPhase === 'idle' && !readerMessage && <p className="theke-card-step">Betrag geht direkt aufs Solo.</p>}
        {soloTrouble && <p className="theke-hint">Notfalls: „Manuell: Karte bezahlt“, wenn am Solo schon erfolgreich gezahlt wurde.</p>}
      </> : <ol className="theke-card-steps">
        <li>Betrag am Kartenterminal eintippen und Kunde zahlen lassen.</li>
        <li>Erst wenn das Terminal die Zahlung als erfolgreich zeigt: „Karte bezahlt“.</li>
      </ol>}
    </Sheet>

    <Sheet open={freeOpen} onClose={() => setFreeOpen(false)} title="Freie Position"
      footer={<><Button variant="secondary" onClick={() => setFreeOpen(false)}>Abbrechen</Button>
        <Button onClick={addFreeLine}>Hinzufügen</Button></>}>
      <label>Bezeichnung<input value={freeName} onChange={e => setFreeName(e.target.value)} /></label>
      <label>Preis (€)<input inputMode="decimal" value={freePrice} onChange={e => setFreePrice(e.target.value)} /></label>
      <label>MwSt. (%)<input inputMode="decimal" value={freeTax} onChange={e => setFreeTax(e.target.value)} /></label>
      <Notice tone="warn">Nur Inhaber/Admin. Umgeht Artikel und Bestand — Steuer selbst setzen.</Notice>
    </Sheet>
  </div>;
}

// The small line under "Summe": what the total includes besides the goods.
function totalNote(depositCents: number, deliveryFeeCents: number) {
  const parts = [depositCents > 0 ? `${formatMoney(depositCents)} Pfand` : '', deliveryFeeCents > 0 ? 'Liefergebühr' : ''].filter(Boolean);
  return parts.length ? `inkl. ${parts.join(' · ')} · MwSt.` : 'inkl. MwSt.';
}
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toLocaleUpperCase('de-DE');
const printDone = (status: ThekePrintStatus) => status === 'sent' || status === 'printed';
function lastPrintText(status: ThekePrintStatus, kind?: ThekePrintKind) {
  const bon = kind === 'kitchen' ? 'Fahrer-Bon' : 'Bon';
  if (status === 'sent') return ` · ${bon} gesendet`;
  if (status === 'printed') return ` · ${bon} gedruckt`;
  if (status === 'waiting' || status === 'printing') return ` · ${bon} wird vorbereitet…`;
  if (status === 'failed' || status === 'skipped') return ` · ${bon} fehlt`;
  return '';
}
// The tile hint of a product whose dialog asks for a choice ("Sauce wählen"); null without required group or unknown yet.
function choiceHint(config: OptionConfig | undefined) {
  const group = config?.groups.find(g => g.isRequired || g.minSelections > 0);
  return group ? `${group.name} wählen` : null;
}

function LineParts({ parts }: { parts: readonly CounterLinePart[] }) {
  return <span className="theke-line-detail">{parts.map((p, i) => <Fragment key={i}>{i > 0 && ' · '}
    <span className={p.alert ? 'theke-alert' : undefined}>{p.text}</span></Fragment>)}</span>;
}

