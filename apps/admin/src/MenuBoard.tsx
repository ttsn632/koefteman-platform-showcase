// TV-Speisekarte (docs/TV_SPEISEKARTE.md): the page on the TV in the dining room (kueche.koefteman.example/tv, full screen in
// the TV's browser or on a Fire TV stick). Paired once with a 6-digit code from the admin (typed with the remote, or in
// the address: /tv?code=123456); no sign-in, no staff identity on the device: it keeps only its TV token and copies of
// its state and the public assortment (shown at once on every start and when the network is down, read again in the
// background). It reads the public shop catalogue with the anon key (as the shop and the kiosk do) every 20 seconds and
// shows everything on sale at once, each product with its picture and price: the menus' banners, the food as photo
// tiles under one heading per category, the drinks. Tiles, text and pictures grow as large as the number of products
// allows (foodPlan; the drinks measured, fitScale).
// Nothing to tap; any key of the remote asks for full screen.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type RefObject, type SyntheticEvent } from 'react';
import { formatMoney } from './counterModel';
import { localToday } from '@koefteman/orders/coming-soon';
import { fetchThekeCatalog } from './thekeCatalog';
import { kioskRest, type KioskRest } from './kioskRest';
import {
  BOARD_CATALOG_MS, BOARD_HEIGHT, BOARD_PRODUCT_COLUMNS, BOARD_RETRY_MS, BOARD_STATE_MS, BOARD_TEXTS, BOARD_WIDTH, MENU_BOARD_TOKEN_STORAGE,
  boardImageSrc, boardItemCount, boardName, boardLayout, boardPairMessage, boardScale, clearBoardCache, drinkColumnChoices, fitScale, foodAreaWidth, TILE_GAP,
  foodPlan, initialOf, isBoardToken, MENU_GAP, menuColumn, normalizeBoardCode, parseBoardView, readBoardCatalog, readBoardView, writeBoardCatalog,
  writeBoardView, type BoardCatalogRows, type BoardImageSrc, type BoardItem, type BoardLayout, type BoardView, type FoodGroup,
} from './menuBoardModel';

// timing: only the tests pass it (faster timers); the page uses the real ones.
export type BoardConfig = { supabaseUrl: string; anonKey: string; timing?: { catalogMs?: number; stateMs?: number; retryMs?: number } };
type Catalog = BoardCatalogRows & { tenantId: string };

function readToken(): string | null {
  try { const t = localStorage.getItem(MENU_BOARD_TOKEN_STORAGE); return isBoardToken(t) ? t : null; } catch { return null; }
}
function writeToken(token: string | null) {
  try { if (token) localStorage.setItem(MENU_BOARD_TOKEN_STORAGE, token); else localStorage.removeItem(MENU_BOARD_TOKEN_STORAGE); } catch { /* not kept */ }
}
// A code in the address (/tv?code=123456): taken once (PairScreen), then removed from the address (it is single use).
function codeFromAddress(): string | null {
  try {
    const code = normalizeBoardCode(new URLSearchParams(window.location.search).get('code') ?? '');
    return code.length === 6 ? code : null;
  } catch { return null; }
}
function dropCodeFromAddress() {
  try { if (new URLSearchParams(window.location.search).has('code')) window.history.replaceState(null, '', window.location.pathname); } catch { /* keep it */ }
}

// The screen stays on while the page is open (where the TV's browser allows it: Wake Lock API). TVs without it keep
// their own sleep timer (docs/TV_SPEISEKARTE.md: switch it off in the TV's settings).
function useWakeLock() {
  useEffect(() => {
    type Lock = { release(): Promise<void> };
    const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<Lock> } };
    if (!nav.wakeLock) return;
    let lock: Lock | null = null;
    const take = () => { if (document.visibilityState === 'visible') nav.wakeLock!.request('screen').then(l => { lock = l; }, () => {}); };
    take();
    document.addEventListener('visibilitychange', take);
    return () => { document.removeEventListener('visibilitychange', take); if (lock) void lock.release().catch(() => {}); };
  }, []);
}

// Full screen needs a key press (browsers allow it only after one): any key of the remote asks for it.
function requestFullscreen() {
  const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
  try {
    if (document.fullscreenElement) return;
    if (el.requestFullscreen) void el.requestFullscreen().catch(() => {});
    else el.webkitRequestFullscreen?.();
  } catch { /* not allowed here */ }
}

// The 1920 × 1080 stage scaled to the window (letterboxed).
function useStageScale() {
  const [size, setSize] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const on = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', on);
    window.addEventListener('orientationchange', on);
    return () => { window.removeEventListener('resize', on); window.removeEventListener('orientationchange', on); };
  }, []);
  const scale = boardScale(size.w, size.h);
  return {
    transform: `translate(${Math.max(0, (size.w - BOARD_WIDTH * scale) / 2)}px, ${Math.max(0, (size.h - BOARD_HEIGHT * scale) / 2)}px) scale(${scale})`,
  } as CSSProperties;
}

export default function MenuBoard({ config }: { config: BoardConfig }) {
  const rest = useMemo(() => kioskRest(config), [config]);
  const [token, setToken] = useState<string | null>(readToken);
  const [addressCode, setAddressCode] = useState(codeFromAddress);
  useEffect(() => { dropCodeFromAddress(); }, []);
  const [view, setView] = useState<BoardView | null>(() => (token ? readBoardView(token) : null));
  const [catalog, setCatalog] = useState<Catalog | null>(() => {
    const kept = view ? readBoardCatalog(view.tenantId) : null;
    return kept && view ? { ...kept, tenantId: view.tenantId } : null;
  });
  const [offline, setOffline] = useState(false);
  useWakeLock();
  useEffect(() => {
    window.addEventListener('keydown', requestFullscreen);
    return () => window.removeEventListener('keydown', requestFullscreen);
  }, []);

  // Goes up when the pairing ends: a read started before keeps nothing after it.
  const pairing = useRef(0);
  const forget = useCallback(() => {
    pairing.current += 1;
    writeToken(null); clearBoardCache(); setToken(null); setView(null); setCatalog(null);
  }, []);
  const paired = useCallback((t: string) => {
    pairing.current += 1;
    clearBoardCache(); writeToken(t); setAddressCode(null); setView(readBoardView(t)); setCatalog(null); setToken(t);
  }, []);

  // What the TV is: at once, then every minute (disconnected → pairing). Offline: the last state stays, retried sooner.
  useEffect(() => {
    if (!token) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const r = await rest.rpc('get_menu_board_v1', { p_token: token });
      if (!alive) return;
      if (r.error) {
        setOffline(true);
        timer = setTimeout(() => { void load(); }, config.timing?.retryMs ?? BOARD_RETRY_MS);
        return;
      }
      const next = parseBoardView(r.data);
      if (!next) { forget(); return; }
      writeBoardView(token, next);
      setView(v => (v && JSON.stringify(v) === JSON.stringify(next) ? v : next));
      timer = setTimeout(() => { void load(); }, config.timing?.stateMs ?? BOARD_STATE_MS);
    };
    void load();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [token, rest, forget, config.timing?.stateMs, config.timing?.retryMs]);

  // The assortment: the kept copy at once, the database every 20 seconds (a failed read keeps the last good one).
  const tenantId = view?.tenantId ?? null;
  const [today, setToday] = useState(() => localToday());
  useEffect(() => {
    if (!tenantId) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = pairing.current;
    setCatalog(c => {
      if (c?.tenantId === tenantId) return c;
      const kept = readBoardCatalog(tenantId);
      return kept ? { ...kept, tenantId } : null;
    });
    const load = async () => {
      setToday(localToday());
      try {
        const fetched = await fetchThekeCatalog(rest, tenantId, BOARD_PRODUCT_COLUMNS);
        const rows: BoardCatalogRows = { categories: fetched.categories, products: fetched.products, menus: fetched.menus };
        if (!alive || started !== pairing.current) return;
        writeBoardCatalog(tenantId, rows);
        setOffline(false);
        setCatalog(c => (c && c.tenantId === tenantId && JSON.stringify([c.categories, c.products, c.menus]) === JSON.stringify([rows.categories, rows.products, rows.menus])
          ? c : { ...rows, tenantId }));
        timer = setTimeout(() => { void load(); }, config.timing?.catalogMs ?? BOARD_CATALOG_MS);
      } catch {
        if (!alive) return;
        setOffline(true);
        timer = setTimeout(() => { void load(); }, config.timing?.retryMs ?? BOARD_RETRY_MS);
      }
    };
    void load();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [tenantId, rest, config.timing?.catalogMs, config.timing?.retryMs]);

  const stage = useStageScale();
  const hidden = view?.settings.hiddenCategoryIds;
  const layout = useMemo(() => (catalog && catalog.tenantId === tenantId
    ? boardLayout(catalog.categories, catalog.products, catalog.menus, hidden ?? [], today) : null), [catalog, tenantId, hidden, today]);

  if (!token || addressCode) {
    return <PairScreen rest={rest} code={addressCode} onPaired={paired} stage={stage} />;
  }
  return <div className="mb-viewport">
    <div className="mb-stage" style={stage}>
      {!view || !layout
        ? <main className="mb mb-status"><p>{offline ? BOARD_TEXTS.pairUnavailable : BOARD_TEXTS.loading}</p></main>
        : <Board view={view} layout={layout} rest={rest} offline={offline} />}
    </div>
  </div>;
}

// ---------------------------------------------------------------------------------------------
// The board
// ---------------------------------------------------------------------------------------------
const hideOnError = (event: SyntheticEvent<HTMLImageElement>) => {
  const img = event.currentTarget;
  const fallback = img.dataset.fallback;
  if (fallback && img.src !== fallback) { img.src = fallback; delete img.dataset.fallback; return; }
  img.style.visibility = 'hidden';
};

// The product's picture; without one the placeholder (its first letter, "Foto folgt"). retry: a new number loads a
// picture that failed again (a new <img>), e.g. once the TV is back online.
function Picture({ item, rest, retry }: { item: BoardItem; rest: KioskRest; retry: number }) {
  const src: BoardImageSrc | null = boardImageSrc(rest, item.image);
  if (!src) return <span className="mb-ph" aria-hidden="true"><span>{initialOf(item.name)}</span><small>{BOARD_TEXTS.noPhoto}</small></span>;
  const banner = item.image?.kind === 'banner';
  return <img key={retry} src={src.src} data-fallback={src.fallback !== src.src ? src.fallback : undefined} alt="" decoding="async"
    width={banner ? 640 : 320} height={banner ? 480 : 320} onError={hideOnError} />;
}

function Row({ item, rest, retry }: { item: BoardItem; rest: KioskRest; retry: number }) {
  return <li className="mb-row">
    <span className="mb-pic"><Picture item={item} rest={rest} retry={retry} /></span>
    <span className="mb-tx"><b>{boardName(item.name)}</b><em>{formatMoney(item.priceCents)}</em></span>
  </li>;
}

type Fit = { cols: number; k: number };

// Finds the drinks' column count and factor (--k) at which they fill their card without overflowing: for each column
// count it may take (one render each), the largest factor by bisection on the rendered columns. Again when the drinks
// change and once the fonts are loaded.
function useDrinkFit(drinks: readonly BoardItem[], ref: RefObject<HTMLDivElement | null>): Fit {
  const choices = useMemo(() => drinkColumnChoices(drinks.length), [drinks.length]);
  const signature = useMemo(() => JSON.stringify(drinks.map(i => [i.name, i.priceCents])), [drinks]);
  const fontsReady = useFontsReady();
  const [trial, setTrial] = useState({ key: '', step: 0 });
  const results = useRef<Fit[]>([]);
  const [fit, setFit] = useState<Fit>({ cols: choices[0], k: 1 });
  const key = `${signature}|${fontsReady}`;
  const step = trial.key === key ? trial.step : 0;
  const trying = step < choices.length;
  const cols = trying ? choices[step] : fit.cols;

  useLayoutEffect(() => {
    if (trial.key !== key) { results.current = []; setTrial({ key, step: 0 }); return; }
    if (!trying) return;
    const el = ref.current;
    // A name may wrap between words, never inside one: while measuring (mb-measure) a word does not break, so a word
    // wider than its name's box counts as not fitting. Exact (sub-pixel) widths: scrollWidth/clientWidth are whole
    // pixels, and a word a fraction of a pixel too wide would still break once rendered.
    const textWidth = (n: HTMLElement) => { const r = document.createRange(); r.selectNodeContents(n); return r.getBoundingClientRect().width; };
    const fits = (k: number) => {
      if (!el) return true;
      el.style.setProperty('--k', String(k));
      const columns = el.querySelectorAll<HTMLElement>('.mb-fit');
      for (let i = 0; i < columns.length; i++) {
        const c = columns[i];
        if (c.scrollHeight > c.clientHeight + 1 || c.scrollWidth > c.clientWidth + 1) return false;
      }
      const names = el.querySelectorAll<HTMLElement>('.mb-tx b');
      for (let i = 0; i < names.length; i++) if (textWidth(names[i]) > names[i].getBoundingClientRect().width) return false;
      return true;
    };
    // Measuring sets --k by hand; put back what React rendered (React only writes it again when its value changes).
    const rendered = el?.style.getPropertyValue('--k') ?? '';
    el?.classList.add('mb-measure');
    results.current.push({ cols, k: fitScale(fits) });
    el?.classList.remove('mb-measure');
    if (el) el.style.setProperty('--k', rendered);
    if (step + 1 < choices.length) { setTrial({ key, step: step + 1 }); return; }
    // The largest factor; on (nearly) a tie the earlier choice (fewer columns, wider names).
    setFit(results.current.reduce((x, y) => (y.k > x.k + 0.02 ? y : x), results.current[0]));
    setTrial({ key, step: choices.length });
  });
  return trying ? { cols, k: fit.k } : fit;
}

// Counts up once the web fonts are loaded (the sizes are measured again with them).
function useFontsReady() {
  const [ready, setReady] = useState(0);
  useEffect(() => {
    const fonts = (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts;
    void fonts?.ready?.then(() => setReady(n => n + 1), () => {});
  }, []);
  return ready;
}

// Whether a food name does not fit on one line in its tile: then all names may take two (the tiles stay even).
function useTwoLineNames(ref: RefObject<HTMLDivElement | null>, signature: string): boolean {
  const fontsReady = useFontsReady();
  const [state, setState] = useState({ key: '', two: false });
  const key = `${signature}|${fontsReady}`;
  useLayoutEffect(() => {
    if (state.key === key) return;
    const el = ref.current;
    let two = false;
    if (el) {
      el.classList.remove('mb-two-lines');
      const names = el.querySelectorAll<HTMLElement>('.mb-tile b');
      for (let i = 0; i < names.length && !two; i++) two = names[i].scrollWidth > names[i].clientWidth + 1;
      if (state.two) el.classList.add('mb-two-lines');
    }
    setState({ key, two });
  });
  return state.two;
}

function Board({ view, layout, rest, offline }: { view: BoardView; layout: BoardLayout; rest: KioskRest; offline: boolean }) {
  const foodRef = useRef<HTMLDivElement>(null);
  const drinkRef = useRef<HTMLDivElement>(null);
  const drinkFit = useDrinkFit(layout.drinks, drinkRef);
  // Counts up each time the TV is back online: pictures that failed meanwhile are loaded again.
  const [retry, setRetry] = useState(0);
  const wasOffline = useRef(offline);
  useEffect(() => {
    if (wasOffline.current && !offline) setRetry(n => n + 1);
    wasOffline.current = offline;
  }, [offline]);
  const [logoFailed, setLogoFailed] = useState(false);
  useEffect(() => setLogoFailed(false), [view.logoUrl, retry]);
  const menu = layout.menus.length ? menuColumn(layout.menus.length) : null;
  const plan = useMemo(() => foodPlan(layout.food, foodAreaWidth(menu?.width ?? null, layout.drinks.length > 0)), [layout.food, menu?.width, layout.drinks.length]);
  const twoLines = useTwoLineNames(foodRef, `${JSON.stringify(layout.food.map(s => s.items.map(i => i.name)))}|${plan.cols}|${plan.textK}`);
  const photo = plan.photoHeight - (twoLines ? Math.round(15 * plan.textK) : 0);
  const groupWidth = (g: FoodGroup) => g.span * plan.tileWidth + (g.span - 1) * TILE_GAP;
  const drinkColumns = useMemo(() => {
    const per = Math.ceil(layout.drinks.length / Math.max(1, drinkFit.cols));
    return Array.from({ length: Math.max(1, drinkFit.cols) }, (_, i) => layout.drinks.slice(i * per, (i + 1) * per)).filter(c => c.length);
  }, [layout.drinks, drinkFit.cols]);
  const parts = `${menu ? ' mb-has-menus' : ''}${layout.drinks.length ? ' mb-has-drinks' : ''}`;
  const name = view.tenantName;
  return <main className={`mb mb-board${parts}`} aria-label={`Speisekarte ${name}`} data-items={boardItemCount(layout)}
    style={menu ? { '--mb-menu-w': `${menu.width}px` } as CSSProperties : undefined}>
    <header className="mb-head">
      {view.logoUrl && !logoFailed
        ? <img className="mb-logo" src={view.logoUrl} alt={name} onError={() => setLogoFailed(true)} />
        : <span className="mb-wordmark">{name}</span>}
      <span className="mb-head-right">
        {offline && <span className="mb-offline" role="status">{BOARD_TEXTS.offline}</span>}
        <span className="mb-tagline">{BOARD_TEXTS.tagline}</span>
        {view.shopDomain && <b className="mb-pill">{BOARD_TEXTS.online} · {view.shopDomain}</b>}
      </span>
    </header>
    {boardItemCount(layout) === 0 && <p className="mb-empty">{BOARD_TEXTS.empty}</p>}
    {menu && <section className="mb-col mb-menus" aria-label={BOARD_TEXTS.menus}>
      <h2>{BOARD_TEXTS.menus}</h2>
      {/* A banner carries the menu's name and price itself (owner 02.12.2026: "menüs bei tv ohne preis nur bild da alles
          immer drauf steht"): only the picture, rounded, no frame. A menu without a banner: its photo with name and price. */}
      <ul className="mb-menu-list">
        {layout.menus.map((m, i) => <li key={m.id} className={`mb-menu${m.image?.kind === 'banner' ? ' mb-banner' : ''}`}
          style={{ width: menu.cardWidth, height: menu.height, marginTop: i >= menu.cols ? MENU_GAP : 0, marginLeft: i % menu.cols ? MENU_GAP : 0,
            float: menu.cols > 1 ? 'left' : undefined, clear: menu.cols > 1 && i % menu.cols === 0 ? 'left' : undefined }} aria-label={`${m.name} ${formatMoney(m.priceCents)}`}>
          <span className="mb-menu-pic"><Picture item={m} rest={rest} retry={retry} /></span>
          {m.image?.kind !== 'banner' && <span className="mb-tx"><b>{m.name}</b><em>{formatMoney(m.priceCents)}</em></span>}
        </li>)}
      </ul>
    </section>}
    {plan.lines.length > 0 && <section className="mb-col mb-foodcol" aria-label={BOARD_TEXTS.food}>
      <h2>{BOARD_TEXTS.food}</h2>
      {/* The categories' groups in lines, sized by foodPlan (pixels: no aspect-ratio, no flex gap on old TVs). */}
      <div ref={foodRef} className={`mb-food${twoLines ? ' mb-two-lines' : ''}`} style={{ '--k': plan.textK } as CSSProperties}>
        {plan.lines.map((line, i) => <div key={i} className="mb-line">
          {line.groups.map(g => <section key={g.section.id} className="mb-group" aria-label={g.section.name} style={{ width: groupWidth(g) }}>
            <h3>{g.section.name}</h3>
            <div className="mb-tiles" style={{ gridTemplateColumns: `repeat(${g.span}, ${plan.tileWidth}px)`, gridTemplateRows: `repeat(${g.rows}, ${plan.tileHeight}px)` }}>
              {g.section.items.map(item => <div key={item.id} className="mb-tile">
                <span className="mb-tile-pic" style={{ height: photo }}><Picture item={item} rest={rest} retry={retry} /></span>
                <span className="mb-tx"><b>{boardName(item.name)}</b><em>{formatMoney(item.priceCents)}</em></span>
              </div>)}
            </div>
          </section>)}
        </div>)}
      </div>
    </section>}
    {layout.drinks.length > 0 && <section className="mb-col mb-drinkcol" aria-label={BOARD_TEXTS.drinks}>
      <h2>{BOARD_TEXTS.drinks}</h2>
      <div ref={drinkRef} className="mb-drinks" style={{ '--k': drinkFit.k } as CSSProperties}>
        {drinkColumns.map((col, i) => <ul key={i} className="mb-dcol mb-fit">
          {col.map(item => <Row key={item.id} item={item} rest={rest} retry={retry} />)}
        </ul>)}
      </div>
    </section>}
  </main>;
}

// ---------------------------------------------------------------------------------------------
// Pairing: the code from the admin, typed with the remote (digits, then OK) or given in the address.
// ---------------------------------------------------------------------------------------------
function PairScreen({ rest, code: given, onPaired, stage }: { rest: KioskRest; code: string | null; onPaired: (token: string) => void; stage: CSSProperties }) {
  const [code, setCode] = useState(given ?? '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const claim = useCallback(async (value: string) => {
    setBusy(true); setMessage('');
    const r = await rest.rpc('claim_menu_board_v1', { p_code: value });
    setBusy(false);
    const body = r.data as { ok?: unknown; token?: unknown } | null;
    if (!r.error && body?.ok === true && isBoardToken(body.token)) { onPaired(body.token); return; }
    setMessage(r.error ? BOARD_TEXTS.pairUnavailable : boardPairMessage(body)); setCode('');
  }, [rest, onPaired]);
  const tried = useRef(false);
  useEffect(() => {
    if (!given || tried.current) return;
    tried.current = true;
    void claim(given);
  }, [given, claim]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (code.length !== 6 || busy) return;
    requestFullscreen();
    await claim(code);
  }
  return <div className="mb-viewport">
    <div className="mb-stage" style={stage}>
      <main className="mb mb-pair">
        <form className="mb-pair-card" onSubmit={e => void submit(e)}>
          <h1>{BOARD_TEXTS.pairTitle}</h1>
          <p>{BOARD_TEXTS.pairHint}</p>
          <input className="mb-code" value={code} onChange={e => setCode(normalizeBoardCode(e.target.value))} inputMode="numeric"
            autoComplete="one-time-code" autoFocus aria-label="Code" placeholder="000000" maxLength={6} />
          {message && <p className="mb-pair-error" role="alert">{message}</p>}
          <button type="submit" className="mb-pair-button" disabled={code.length !== 6 || busy}>{busy ? BOARD_TEXTS.pairBusy : BOARD_TEXTS.pairButton}</button>
        </form>
      </main>
    </div>
  </div>;
}
