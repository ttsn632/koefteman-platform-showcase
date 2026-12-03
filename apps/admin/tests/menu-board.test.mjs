// TV-Speisekarte (docs/TV_SPEISEKARTE.md, migration 202612021601_menu_board.sql): the board's rules (what it shows, the
// menus' banners, the food's tiles grouped by category so everything fits, the drinks, kept copies), the kitchen host
// serving the page and its manifest, the page itself in jsdom (pairing by code or address, everything live, offline,
// "TV trennen", only the anon key), the admin page and the TV build for older TV browsers. Mocked Supabase; synthetic
// data only, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadModule } from './load-module.mjs';

const require = createRequire(new URL('../package.json', import.meta.url));
const M = await loadModule('../src/menuBoardModel.ts');
const host = await loadModule('../src/kitchenHost.ts');
const worker = (await loadModule('../src/worker.ts')).default;

const TENANT = 'aaaaaaaa-0000-4000-8000-00000000000a';
const TOKEN = 'ab'.repeat(32);
const DRINKS = 'dddddddd-0000-4000-8000-0000000000d1';
const ok = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const product = (id, category, name, cents, extra = {}) => ({
  id, category_id: category, name, description: null, price_cents: cents, selling_price_gross_cents: null, image_url: null,
  image_square_path: `${TENANT}/${id}.webp`, is_available: true, is_sold_out: false, coming_soon: false, available_from: null,
  sort_order: 1, tax_rate: 7, deposit_cents: null, ...extra,
});

// The owner's real menu (preview 02.12.2026): 4 menus, 20 food products in 9 categories, 18 drinks.
const FOOD = [['Köfte im Brot', 1], ['Köfte im Brötchen', 1], ['Pommes', 1], ['Sucuk', 2], ['Pommesbrötchen', 4], ['Falafel', 5],
  ['Spießbraten', 2], ['Beilagen', 1], ['Soßen', 3]];
const CATEGORIES = [{ id: 'c-menu', name: 'Menüs', slug: 'menues', sort_order: 0 },
  ...FOOD.map(([name], i) => ({ id: `c-${i}`, name, slug: `food-${i}`, sort_order: i + 1 })),
  { id: DRINKS, name: 'Getränke', slug: 'getraenke', sort_order: 20 }];
const PRODUCTS = [
  ...['Köfte-Menü', 'Köfte-Brötchen-Menü', 'Pommesbrötchen-Menü', 'Schüler-Combo'].map((n, i) => product(`m-${i}`, 'c-menu', n, 1500 + i)),
  ...FOOD.flatMap(([name, n], i) => Array.from({ length: n }, (_, j) => product(`f-${i}-${j}`, `c-${i}`, `${name} ${j + 1}`, 500 + j))),
  ...Array.from({ length: 18 }, (_, i) => product(`d-${i}`, DRINKS, `Getränk ${i + 1} 0,33 l`, 225)),
  product('x-sold', 'c-0', 'Ausverkauft', 900, { is_sold_out: true }),
  product('x-off', 'c-0', 'Nicht verfügbar', 900, { is_available: false }),
  product('x-soon', 'c-0', 'Bald da', 900, { coming_soon: true }),
  product('x-archived', 'c-0', 'Archiviert', 900, { archived_at: '2026-12-01T00:00:00Z' }),
];
const MENUS = [0, 1, 2, 3].map(i => ({ productId: `m-${i}`, config: {}, banner: { card: `${TENANT}/banner-${i}.webp`, carousel: `${TENANT}/wide-${i}.webp` },
  offer: { priceCents: 1400 - i * 100, singleCents: 1575, savingsCents: 175 } }));
const VIEW = { tenantId: TENANT, tenantName: 'Köfteman', logoUrl: 'https://koefteman.de/brand/logo?v=logo-1', shopDomain: 'koefteman.de',
  boardName: 'TV Innenraum', settings: { hiddenCategoryIds: [] } };

// ---------------------------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------------------------
test('rules: what the TV shows: available products only, menus with their banner card and menu price, drinks in one list, hidden categories left out', () => {
  const layout = M.boardLayout(CATEGORIES, PRODUCTS, MENUS, [], '2026-12-02');
  assert.equal(layout.menus.length, 4);
  assert.deepEqual(layout.menus[0], { id: 'm-0', name: 'Köfte-Menü', priceCents: 1400, image: { kind: 'banner', path: `${TENANT}/banner-0.webp` } });
  assert.deepEqual(layout.food.map(s => [s.name, s.items.length]), FOOD);
  assert.equal(layout.drinks.length, 18);
  assert.equal(M.boardItemCount(layout), 42);
  const names = JSON.stringify(layout);
  for (const gone of ['Ausverkauft', 'Nicht verfügbar', 'Bald da', 'Archiviert']) assert.ok(!names.includes(gone), gone);
  const hidden = M.boardLayout(CATEGORIES, PRODUCTS, MENUS, ['c-8', DRINKS], '2026-12-02');
  assert.ok(!hidden.food.some(s => s.name === 'Soßen') && hidden.drinks.length === 0, 'hidden categories');
  // A product's picture: its square photo, else its address, else none (the placeholder).
  assert.deepEqual(M.boardImage({ image_square_path: 'p/a.webp', image_url: 'https://x/a.png' }), { kind: 'photo', path: 'p/a.webp' });
  assert.deepEqual(M.boardImage({ image_square_path: null, image_url: 'https://x/a.png' }), { kind: 'url', url: 'https://x/a.png' });
  assert.equal(M.boardImage({ image_square_path: null, image_url: null }), null);
});

test('rules: the food groups lie side by side in lines; a line\'s room goes to the next later category that fits (the approved preview)', () => {
  const sections = FOOD.map(([name, n], i) => ({ id: `c-${i}`, name, items: Array.from({ length: n }, (_, j) => ({ id: `${i}-${j}` })) }));
  const lines = M.packFoodLines(sections, 5).map(l => l.groups.map(g => `${g.section.name}:${g.span}x${g.rows}`).join(' | '));
  assert.deepEqual(lines, [
    'Köfte im Brot:1x1 | Köfte im Brötchen:1x1 | Pommes:1x1 | Sucuk:2x1',
    'Pommesbrötchen:4x1 | Beilagen:1x1',
    'Falafel:5x1',
    'Spießbraten:2x1 | Soßen:3x1',
  ]);
  // A category with more products than columns takes whole lines.
  assert.deepEqual(M.packFoodLines([{ id: 'a', name: 'A', items: Array(7).fill({}) }, { id: 'b', name: 'B', items: [{}] }], 5)
    .map(l => l.groups.map(g => [g.section.id, g.span, g.rows])), [[['a', 5, 2]], [['b', 1, 1]]]);
});

test('rules: foodPlan picks the columns with the largest tiles and always fits the whole room, whatever the number of products', () => {
  const width = M.foodAreaWidth(M.menuColumn(4).width, true);
  const sections = n => Array.from({ length: Math.ceil(n / 3) }, (_, i) => ({ id: `s${i}`, name: `S${i}`,
    items: Array.from({ length: Math.min(3, n - i * 3) }, (_, j) => ({ id: `${i}-${j}` })) }));
  const real = FOOD.map(([name, n], i) => ({ id: `c-${i}`, name, items: Array.from({ length: n }, (_, j) => ({ id: `${i}-${j}` })) }));
  const plan = M.foodPlan(real, width);
  assert.equal(plan.cols, 5, 'the preview\'s five columns');
  assert.equal(plan.lines.length, 4);
  assert.ok(plan.textK >= 1 && plan.textK < 1.05, `names 13 px, prices 22 px as in the preview: ${plan.textK}`);
  assert.ok(plan.photoHeight >= 120, `photo ${plan.photoHeight}`);
  for (const n of [1, 3, 8, 20, 35, 60, 90]) {
    const p = M.foodPlan(sections(n), width);
    const rows = p.lines.reduce((s, l) => s + l.rows, 0);
    const height = p.lines.length * Math.round(M.HEADING_HEIGHT * p.textK) + M.LINE_GAP * (p.lines.length - 1)
      + rows * p.tileHeight + M.TILE_GAP * (rows - p.lines.length);
    assert.ok(height <= M.AREA_HEIGHT, `${n} products: ${height} px high`);
    assert.ok(p.cols * p.tileWidth + (p.cols - 1) * M.TILE_GAP <= width, `${n} products too wide`);
    assert.ok(p.photoHeight >= 30 && p.tileWidth >= 40, `${n} products: tiles ${p.tileWidth}×${p.photoHeight}`);
  }
  assert.ok(M.foodPlan(sections(3), width).tileWidth > M.foodPlan(sections(60), width).tileWidth, 'few products, larger tiles');
});

test('rules: the menus\' column is as wide as their 4:3 banners; the drinks find their size by measuring; the stage scales to any 16:9 TV', () => {
  assert.deepEqual(M.menuColumn(4), { cols: 1, cardWidth: 280, height: 210, width: 280 });
  assert.equal(M.menuColumn(1).width, M.MENU_WIDTH_MAX, 'one menu: no wider than the cap');
  assert.equal(M.menuColumn(6).cols, 2, 'one column would be narrower than the minimum: two columns');
  assert.deepEqual(M.drinkColumnChoices(1), [1]);
  assert.deepEqual(M.drinkColumnChoices(18), [2, 3]);
  assert.equal(M.fitScale(k => k <= 1.234), 1.23);
  assert.equal(M.fitScale(() => true), M.SCALE_MAX);
  assert.equal(M.fitScale(() => false), M.SCALE_MIN);
  assert.equal(M.boardScale(1920, 1080), 1);
  assert.equal(M.boardScale(1280, 720), 2 / 3);
  assert.equal(M.boardScale(3840, 2160), 2);
  assert.equal(M.boardScale(1280, 800), 2 / 3, 'letterboxed');
  assert.equal(M.boardName('Ayran 0,25 l'), 'Ayran 0,25 l');
  assert.equal(M.boardName('Falafel 10er'), 'Falafel 10 er'.replace(' ', ''), 'a word stays as it is');
  assert.equal(M.initialOf(' çay'), 'Ç');
});

test('rules: every menu banner stays 4:3 and all menus fit the area, 1 to 12 menus', () => {
  for (let n = 1; n <= 12; n++) {
    const c = M.menuColumn(n);
    assert.ok(Math.abs(c.cardWidth * 3 / 4 - c.height) <= 1, `${n} menus: ${c.cardWidth} × ${c.height} is 4:3`);
    const rows = Math.ceil(n / c.cols);
    assert.ok(rows * c.height + (rows - 1) * M.MENU_GAP <= M.MENU_AREA_HEIGHT, `${n} menus fit the height`);
    assert.equal(c.width, c.cols * c.cardWidth + (c.cols - 1) * M.MENU_GAP, `${n} menus: the column is as wide as the cards`);
    assert.ok(c.width <= M.MENU_WIDTH_MAX, `${n} menus: the column leaves the width to food and drinks`);
  }
});

test('rules: the TV\'s state is parsed strictly (https logo, a real domain); pairing codes and tokens', () => {
  assert.deepEqual(M.parseBoardView(VIEW), VIEW);
  assert.equal(M.parseBoardView({ ...VIEW, logoUrl: 'http://x/logo.png' }).logoUrl, null);
  assert.equal(M.parseBoardView({ ...VIEW, logoUrl: 'javascript:alert(1)' }).logoUrl, null);
  assert.equal(M.parseBoardView({ ...VIEW, shopDomain: 'evil.example/<script>' }).shopDomain, null);
  assert.deepEqual(M.parseBoardView({ ...VIEW, settings: { hiddenCategoryIds: [DRINKS, 'x', 1] } }).settings.hiddenCategoryIds, [DRINKS]);
  assert.equal(M.parseBoardView(null), null);
  assert.equal(M.parseBoardView({ ...VIEW, tenantId: 1 }), null);
  assert.equal(M.normalizeBoardCode(' 48 29-13x9'), '482913');
  assert.ok(M.isBoardToken(TOKEN) && !M.isBoardToken('AB'.repeat(32)) && !M.isBoardToken('ab'));
  assert.match(M.boardPairMessage({ ok: false, reason: 'rate_limited', retryAfterSeconds: 120 }), /2 Min/);
});

test('rules: kept copies belong to one pairing, expire after 7 days and are cleared together; pictures sized for the TV', () => {
  const store = new Map();
  const storage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k),
    key: i => [...store.keys()][i] ?? null, get length() { return store.size; } };
  M.writeBoardView(TOKEN, VIEW, storage);
  assert.deepEqual(M.readBoardView(TOKEN, storage), VIEW);
  assert.equal(M.readBoardView('cd'.repeat(32), storage), null, 'another pairing');
  assert.ok(![...store.values()].some(v => v.includes(TOKEN)), 'the token is not kept with the copy');
  const rows = { categories: CATEGORIES, products: PRODUCTS.slice(0, 2), menus: [] };
  M.writeBoardCatalog(TENANT, rows, 1000, storage);
  assert.deepEqual(M.readBoardCatalog(TENANT, 1000 + 6 * 86400000, storage), rows);
  assert.equal(M.readBoardCatalog(TENANT, 1000 + 8 * 86400000, storage), null, 'older than 7 days');
  store.set('other', 'kept');
  M.clearBoardCache(storage);
  assert.deepEqual([...store.keys()], ['other']);
  const db = { storage: { from: bucket => ({ getPublicUrl: (path, o) => ({ data: { publicUrl: `${bucket}/${path}${o?.transform ? `?w=${o.transform.width}&h=${o.transform.height}` : ''}` } }) }) } };
  assert.deepEqual(M.boardImageSrc(db, { kind: 'photo', path: 'a.webp' }), { src: 'product-images/a.webp?w=480&h=480', fallback: 'product-images/a.webp' });
  assert.match(M.boardImageSrc(db, { kind: 'banner', path: 'b.webp' }).src, /\?w=640&h=480$/);
  assert.equal(M.boardImageSrc(db, null), null);
});

// ---------------------------------------------------------------------------------------------
// Kitchen host and Worker
// ---------------------------------------------------------------------------------------------
const env = {
  PAYMENT_MODE: 'live',
  VITE_SUPABASE_URL: 'https://supabase.mock',
  VITE_SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'service',
  KITCHEN_HOSTS: 'kueche.example',
  ASSETS: { fetch: (req) => new Response(`asset ${new URL(req.url).pathname}`, { headers: { 'content-type': 'text/html' } }) },
};

test('kitchen host: the TV page and its manifest, read only; nothing else', () => {
  assert.equal(host.kitchenRouteOf('GET', '/tv'), 'boardPage');
  assert.equal(host.kitchenRouteOf('GET', '/tv/'), 'boardPage');
  assert.equal(host.kitchenRouteOf('HEAD', '/tv'), 'boardPage');
  assert.equal(host.kitchenRouteOf('POST', '/tv'), null);
  assert.equal(host.kitchenRouteOf('GET', '/tv.webmanifest'), 'boardManifest');
  assert.equal(host.kitchenRouteOf('GET', '/tv/admin'), null);
});

test('kitchen host: GET /tv serves the TV page with the page headers; the manifest is full screen and landscape, on both hosts', async () => {
  const res = await worker.fetch(new Request('https://kueche.example/tv'), env);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'asset /tv');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.match(res.headers.get('x-robots-tag'), /noindex/);
  for (const url of ['https://kueche.example/tv.webmanifest', 'https://admin.example/tv.webmanifest']) {
    const manifest = await worker.fetch(new Request(url), env);
    assert.match(manifest.headers.get('content-type'), /manifest\+json/, url);
    const body = await manifest.json();
    assert.equal(body.start_url, '/tv');
    assert.equal(body.display, 'fullscreen');
    assert.equal(body.orientation, 'landscape');
  }
});

// ---------------------------------------------------------------------------------------------
// The TV page (jsdom)
// ---------------------------------------------------------------------------------------------
const Board = await loadModule('../src/MenuBoard.tsx');

// state: what the mocked database answers (changed by a test to see the TV follow); url: the address the TV opened.
async function mountBoard({ token = TOKEN, url = 'https://kueche.koefteman.example/tv', state = {}, timing = { catalogMs: 60, stateMs: 60, retryMs: 40 }, stored = {}, setup } = {}) {
  const { JSDOM } = require('jsdom');
  const win = new JSDOM('<!doctype html><body><div id="root"></div></body>', { url, pretendToBeVisual: true }).window;
  if (token) win.localStorage.setItem(M.MENU_BOARD_TOKEN_STORAGE, token);
  for (const [key, value] of Object.entries(stored)) win.localStorage.setItem(key, value);
  const keys = ['window', 'document', 'localStorage', 'navigator', 'HTMLElement', 'Node', 'IS_REACT_ACT_ENVIRONMENT'];
  const saved = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) Object.defineProperty(globalThis, key, { value: key === 'IS_REACT_ACT_ENVIRONMENT' ? true : win[key], configurable: true, writable: true });
  // jsdom has no layout and no Range.getBoundingClientRect (every browser has it): an empty rect, like its elements'.
  win.Range.prototype.getBoundingClientRect ??= () => ({ x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 });
  setup?.(win);
  const db = { view: VIEW, products: PRODUCTS, menus: MENUS, down: false, claim: () => ({ ok: true, token: TOKEN }), ...state };
  const calls = []; const prevFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const u = new URL(String(input));
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: u.pathname, headers: init.headers, body });
    if (u.host !== 'supabase.mock') return ok({ message: 'unexpected' }, 404);
    if (db.down) throw new TypeError('Failed to fetch');
    if (u.pathname.startsWith('/rest/v1/rpc/')) {
      const name = u.pathname.split('/').pop();
      if (name === 'claim_menu_board_v1') return ok(db.claim(body.p_code));
      if (name === 'get_menu_board_v1') return ok(body.p_token === TOKEN ? db.view : null);
      if (name === 'get_storefront_menus_v1') return ok(db.menus);
      return ok({ message: 'unknown rpc' }, 404);
    }
    if (u.pathname === '/rest/v1/categories') return ok(CATEGORIES);
    if (u.pathname === '/rest/v1/products') return ok(db.products);
    return ok({ message: 'no route' }, 404);
  };
  const React = require('react'); const { createRoot } = require('react-dom/client');
  const root = createRoot(win.document.getElementById('root'));
  const settle = (ms = 30) => React.act(() => new Promise(resolve => setTimeout(resolve, ms)));
  await React.act(async () => { root.render(React.createElement(Board.default, { config: { supabaseUrl: 'https://supabase.mock', anonKey: 'anon-mock', timing } })); });
  await settle(); await settle();
  const $ = sel => win.document.querySelector(sel);
  const $$ = sel => [...win.document.querySelectorAll(sel)];
  const type = async (input, value) => React.act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
  });
  const submit = async () => { await React.act(async () => { $('form').dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true })); }); await settle(); await settle(); };
  return { win, db, calls, settle, $, $$, type, submit, text: () => win.document.body.textContent,
    async done() { await React.act(async () => root.unmount()); globalThis.fetch = prevFetch; for (const [key, desc] of Object.entries(saved)) { if (desc) Object.defineProperty(globalThis, key, desc); else delete globalThis[key]; } win.close(); } };
}

test('page: unpaired it shows the pairing screen; the code from the admin pairs it and keeps the token; only the anon key, no session', async () => {
  const b = await mountBoard({ token: null, state: { claim: code => (code === '482913' ? { ok: true, token: TOKEN } : { ok: false, reason: 'invalid' }) } });
  try {
    assert.ok(b.text().includes('TV-Speisekarte koppeln'), b.text());
    await b.type(b.$('.mb-code'), '111111');
    await b.submit();
    assert.match(b.$('.mb-pair-error').textContent, /stimmt nicht/);
    await b.type(b.$('.mb-code'), '48 29 13');
    await b.submit();
    assert.deepEqual(b.calls.filter(c => c.url.endsWith('/claim_menu_board_v1')).at(-1).body, { p_code: '482913' });
    assert.equal(b.win.localStorage.getItem(M.MENU_BOARD_TOKEN_STORAGE), TOKEN);
    await b.settle(); await b.settle();
    assert.ok(b.$('.mb-board'), 'the board after pairing');
    for (const call of b.calls) assert.deepEqual(Object.keys(call.headers).sort(), ['apikey', 'content-type'], `${call.url}: no session, no authorization header`);
  } finally { await b.done(); }
});

test('page: a code in the address pairs at once and is removed from the address', async () => {
  const b = await mountBoard({ token: null, url: 'https://kueche.koefteman.example/tv?code=482913' });
  try {
    await b.settle(); await b.settle();
    assert.deepEqual(b.calls.find(c => c.url.endsWith('/claim_menu_board_v1')).body, { p_code: '482913' });
    assert.equal(b.win.location.search, '', 'the single-use code is gone from the address');
    assert.ok(b.$('.mb-board'), 'the board after pairing');
  } finally { await b.done(); }
});

test('page: everything on one screen: the menus\' banners only, the food as tiles under one heading per category, the drinks; logo and shop address', async () => {
  const b = await mountBoard();
  try {
    assert.equal(b.$('main.mb-board').dataset.items, '42');
    assert.equal(b.$('.mb-logo').getAttribute('src'), VIEW.logoUrl);
    assert.ok(b.$('.mb-head').textContent.includes('Frisch vom Grill') && b.$('.mb-pill').textContent.includes('koefteman.de'));
    // Menus: the banner card only (its name and price are printed on it), as wide as the column.
    const menus = b.$$('.mb-menu');
    assert.equal(menus.length, 4);
    assert.ok(menus.every(m => m.classList.contains('mb-banner') && !m.querySelector('.mb-tx')), 'banner only');
    assert.match(menus[0].querySelector('img').getAttribute('src'), /render\/image\/public\/menu-banners\/.*banner-0\.webp\?width=640&height=480/);
    assert.match(menus[0].getAttribute('aria-label'), /^Köfte-Menü 14,00\s€$/u);
    // Food: nine headings, 20 tiles, each with photo, name and price; no category inside the tiles.
    assert.deepEqual(b.$$('.mb-group h3').map(h => h.textContent), ['Köfte im Brot', 'Köfte im Brötchen', 'Pommes', 'Sucuk', 'Pommesbrötchen', 'Beilagen', 'Falafel', 'Spießbraten', 'Soßen']);
    assert.equal(b.$$('.mb-tile').length, 20);
    assert.equal(b.$$('.mb-line').length, 4);
    assert.ok(b.$$('.mb-tile').every(t => t.querySelector('img') && t.querySelector('.mb-tx b') && t.querySelector('.mb-tx em') && !t.querySelector('.mb-tx i')));
    assert.match(b.$('.mb-tile img').getAttribute('src'), /product-images\/.*\?width=480&height=480/);
    // Drinks: all 18 with their picture.
    assert.equal(b.$$('.mb-drinks .mb-row').length, 18);
    assert.ok(b.$('.mb-drinks').textContent.includes('Getränk 1 0,33 l'));
    for (const gone of ['Ausverkauft', 'Nicht verfügbar', 'Bald da', 'Archiviert']) assert.ok(!b.text().includes(gone), gone);
    assert.ok(!b.$('.mb-offline'), 'online');
  } finally { await b.done(); }
});

test('page: a drink\'s name wraps between words, never inside one: the drinks grow only while their longest word fits', async () => {
  // A layout model (jsdom has none): a name's box is 150 px; a word is 10.03 px per letter at --k 1. Text is laid out in
  // fractions of a pixel, scrollWidth/clientWidth are whole pixels. A word wider than the box - even by a fraction of a
  // pixel - overflows it unless the browser may break it (overflow-wrap: break-word, then it fills the box).
  const BOX = 150;
  const word = el => Math.max(...el.textContent.split(/\s+/).map(w => w.length)) * 10.03 * Number(el.closest('.mb-drinks').style.getPropertyValue('--k') || 1);
  const setup = win => {
    const isName = el => el?.matches?.('.mb-drinks .mb-tx b');
    const laidOut = el => (el.closest('.mb-measure') ? word(el) : Math.min(word(el), BOX));
    const rect = width => ({ x: 0, y: 0, left: 0, top: 0, right: width, bottom: 20, width, height: 20 });
    Object.defineProperty(win.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return isName(this) ? BOX : 0; } });
    Object.defineProperty(win.HTMLElement.prototype, 'scrollWidth', { configurable: true, get() { return isName(this) ? Math.round(laidOut(this)) : 0; } });
    const elementRect = win.HTMLElement.prototype.getBoundingClientRect;
    win.HTMLElement.prototype.getBoundingClientRect = function () { return isName(this) ? rect(BOX) : elementRect.call(this); };
    win.Range.prototype.getBoundingClientRect = function () { return rect(isName(this.startContainer) ? laidOut(this.startContainer) : 0); };
  };
  const drinks = [product('d-long', DRINKS, 'Apfelschorle 0,5 l', 300), product('d-w', DRINKS, 'Wasser', 200)];
  const b = await mountBoard({ setup, state: { products: [...PRODUCTS.filter(p => p.category_id !== DRINKS), ...drinks] } });
  try {
    const name = b.$$('.mb-drinks .mb-tx b').find(n => n.textContent.startsWith('Apfelschorle'));
    assert.ok(name, 'the drink is shown');
    const k = Number(b.$('.mb-drinks').style.getPropertyValue('--k'));
    assert.ok(k < M.SCALE_MAX, `the drinks did not grow past their longest word (--k ${k})`);
    assert.ok(word(name) <= BOX,`"Apfelschorle" (${word(name)} px) fits its ${BOX} px box without breaking`);
  } finally { await b.done(); }
});

test('page: pictures that failed while offline are loaded again once the TV is back online', async () => {
  const React = require('react');
  const b = await mountBoard();
  try {
    const fail = img => { img.dispatchEvent(new b.win.Event('error')); img.dispatchEvent(new b.win.Event('error')); };
    b.db.down = true;
    await b.settle(150);
    await React.act(async () => { for (const img of b.$$('.mb-board img:not(.mb-logo)')) fail(img); b.$('.mb-logo').dispatchEvent(new b.win.Event('error')); });
    assert.ok(b.$('.mb-offline'), 'offline');
    assert.ok(b.$$('.mb-board img:not(.mb-logo)').every(img => img.style.visibility === 'hidden'), 'failed pictures hidden while offline');
    assert.ok(!b.$('.mb-logo'), 'the wordmark instead of the logo');
    b.db.down = false;
    await b.settle(150); await b.settle(150);
    assert.ok(!b.$('.mb-offline'), 'back online');
    const imgs = b.$$('.mb-board img:not(.mb-logo)');
    assert.equal(imgs.length, 4 + 20 + 18);
    assert.ok(imgs.every(img => img.style.visibility !== 'hidden'), 'every picture is shown again');
    assert.match(b.$('.mb-menu img').getAttribute('src'), /render\/image\/public\/menu-banners\/.*banner-0\.webp\?width=640&height=480/);
    assert.ok(b.$('.mb-logo'), 'the logo is tried again');
  } finally { await b.done(); }
});

test('page: seven menus are laid out in two columns of uncropped 4:3 banners', async () => {
  const ids = [4, 5, 6];
  const b = await mountBoard({ state: {
    products: [...PRODUCTS, ...ids.map(i => product(`m-${i}`, 'c-menu', `Menü ${i}`, 1500 + i))],
    menus: [...MENUS, ...ids.map(i => ({ ...MENUS[0], productId: `m-${i}`, banner: { card: `${TENANT}/banner-${i}.webp`, carousel: `${TENANT}/wide-${i}.webp` } }))],
  } });
  try {
    const menus = b.$$('.mb-menu');
    assert.equal(menus.length, 7);
    const sizes = menus.map(m => [parseFloat(m.style.width), parseFloat(m.style.height)]);
    assert.ok(sizes.every(([w, h]) => Math.abs(w * 3 / 4 - h) <= 1), JSON.stringify(sizes));
    assert.equal(b.$('main.mb-board').style.getPropertyValue('--mb-menu-w'), `${2 * sizes[0][0] + M.MENU_GAP}px`);
    assert.deepEqual(menus.map(m => m.style.float), Array(7).fill('left'));
    const rows = Math.ceil(7 / 2);
    assert.ok(rows * sizes[0][1] + (rows - 1) * M.MENU_GAP <= M.MENU_AREA_HEIGHT);
  } finally { await b.done(); }
});

test('page: without a picture the placeholder with the first letter and "Foto folgt"', async () => {
  const b = await mountBoard({ state: { products: PRODUCTS.map(p => (p.id === 'f-8-0' ? { ...p, image_square_path: null } : p)) } });
  try {
    const tile = b.$$('.mb-tile').find(t => t.textContent.includes('Soßen 1'));
    assert.ok(!tile.querySelector('img'));
    assert.equal(tile.querySelector('.mb-ph').textContent, 'SFoto folgt');
  } finally { await b.done(); }
});

test('page: live: a new price, a sold-out product and a hidden category show at the next read without touching the TV', async () => {
  const b = await mountBoard();
  try {
    assert.ok(b.text().includes('Pommes 1'));
    b.db.products = PRODUCTS.map(p => (p.id === 'f-2-0' ? { ...p, price_cents: 450 } : p.id === 'f-3-0' ? { ...p, is_sold_out: true } : p));
    b.db.view = { ...VIEW, settings: { hiddenCategoryIds: [DRINKS] } };
    await b.settle(120); await b.settle(120);
    const pommes = b.$$('.mb-tile').find(t => t.textContent.includes('Pommes 1'));
    assert.ok(pommes.textContent.includes('4,50'), pommes.textContent);
    assert.ok(!b.text().includes('Sucuk 1'), 'sold out is gone');
    assert.ok(!b.$('.mb-drinks'), 'the hidden drinks are gone');
    assert.equal(b.$('main.mb-board').dataset.items, String(42 - 1 - 18));
  } finally { await b.done(); }
});

test('page: a "Bald verfügbar" product dated tomorrow appears once the day changes, without a catalog change', async () => {
  const RealDate = globalThis.Date;
  const tomorrow = new RealDate(RealDate.now() + 86400000);
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(tomorrow);
  const b = await mountBoard({ state: { products: [...PRODUCTS, product('x-new', 'c-0', 'Neu ab morgen', 990, { coming_soon: true, available_from: day })] } });
  try {
    assert.ok(!b.text().includes('Neu ab morgen'), 'not yet orderable today');
    globalThis.Date = class extends RealDate {
      constructor(...args) { if (args.length) super(...args); else super(RealDate.now() + 86400000); }
      static now() { return RealDate.now() + 86400000; }
    };
    await b.settle(120); await b.settle(120);
    assert.ok(b.text().includes('Neu ab morgen'), 'orderable from the new day on');
  } finally { globalThis.Date = RealDate; await b.done(); }
});

test('page: offline it keeps the last menu with a note and comes back by itself; a TV started offline shows its kept copy', async () => {
  const b = await mountBoard();
  let stored;
  try {
    b.db.down = true;
    await b.settle(150); await b.settle(150);
    assert.ok(b.$('.mb-offline').textContent.includes('Offline'), 'offline note');
    assert.equal(b.$('main.mb-board').dataset.items, '42', 'the last menu stays');
    b.db.down = false;
    await b.settle(150); await b.settle(150);
    assert.ok(!b.$('.mb-offline'), 'back online');
    stored = Object.fromEntries(Object.keys(b.win.localStorage).filter(k => k.startsWith(M.BOARD_CACHE_PREFIX)).map(k => [k, b.win.localStorage.getItem(k)]));
  } finally { await b.done(); }
  const again = await mountBoard({ state: { down: true }, stored });
  try {
    assert.equal(again.$('main.mb-board').dataset.items, '42', 'kept copy shown at once');
    assert.ok(again.$('.mb-offline'));
  } finally { await again.done(); }
});

test('page: "TV trennen" in the admin: the TV forgets its token and kept copies and shows the pairing screen', async () => {
  const b = await mountBoard();
  try {
    assert.ok(b.$('.mb-board'));
    b.db.view = null;
    await b.settle(120); await b.settle(60);
    assert.ok(b.text().includes('TV-Speisekarte koppeln'), b.text());
    assert.equal(b.win.localStorage.getItem(M.MENU_BOARD_TOKEN_STORAGE), null);
    assert.deepEqual(Object.keys(b.win.localStorage).filter(k => k.startsWith(M.BOARD_CACHE_PREFIX)), []);
  } finally { await b.done(); }
});

test('page: the TV reads only its own state and the public catalogue: no orders, customers or other RPCs', async () => {
  const b = await mountBoard();
  try {
    await b.settle(120);
    const paths = new Set(b.calls.map(c => c.url));
    assert.deepEqual([...paths].sort(), ['/rest/v1/categories', '/rest/v1/products', '/rest/v1/rpc/get_menu_board_v1', '/rest/v1/rpc/get_storefront_menus_v1']);
    const products = b.calls.find(c => c.url === '/rest/v1/products');
    assert.ok(products, 'products read');
  } finally { await b.done(); }
});

// ---------------------------------------------------------------------------------------------
// Admin: Betrieb › TV-Speisekarte
// ---------------------------------------------------------------------------------------------
const Settings = await loadModule('../src/MenuBoardSettings.tsx');
const AdminApi = await loadModule('../src/menuBoardAdminApi.ts');

async function mountComponent(Component, props) {
  const { JSDOM } = require('jsdom');
  const win = new JSDOM('<!doctype html><body><div id="root"></div></body>', { url: 'https://admin.koefteman.example/', pretendToBeVisual: true }).window;
  const keys = ['window', 'document', 'localStorage', 'navigator', 'HTMLElement', 'Node', 'IS_REACT_ACT_ENVIRONMENT'];
  const saved = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) Object.defineProperty(globalThis, key, { value: key === 'IS_REACT_ACT_ENVIRONMENT' ? true : win[key], configurable: true, writable: true });
  const React = require('react'); const { createRoot } = require('react-dom/client');
  const root = createRoot(win.document.getElementById('root'));
  const settle = () => React.act(() => new Promise(resolve => setTimeout(resolve, 20)));
  await React.act(async () => { root.render(React.createElement(Component, props)); });
  await settle(); await settle();
  const buttons = text => [...win.document.querySelectorAll('button')].filter(b => b.textContent.trim() === text);
  const click = async el => { assert.ok(el, 'element to click'); await React.act(async () => { el.dispatchEvent(new win.MouseEvent('click', { bubbles: true })); }); await settle(); };
  return { win, settle, buttons, click, text: () => win.document.body.textContent,
    async done() { await React.act(async () => root.unmount()); for (const [key, desc] of Object.entries(saved)) { if (desc) Object.defineProperty(globalThis, key, desc); else delete globalThis[key]; } win.close(); } };
}

test('admin: Betrieb › TV-Speisekarte pairs a TV with a code (also as an address), lists it, chooses categories and disconnects it', async () => {
  const rpcs = [];
  let boards = [{ id: 'b-1', name: 'TV Innenraum', createdAt: '2026-12-02T10:00:00Z', lastSeenAt: '2026-12-02T11:59:00Z', online: true }];
  let hidden = [];
  const db = {
    async rpc(name, args) {
      rpcs.push([name, args]);
      if (name === 'list_menu_boards_v1') return { data: boards, error: null };
      if (name === 'get_menu_board_settings_v1') return { data: { hiddenCategoryIds: hidden }, error: null };
      if (name === 'save_menu_board_settings_v1') { hidden = args.p_settings.hiddenCategoryIds; return { data: { hiddenCategoryIds: hidden }, error: null }; }
      if (name === 'create_menu_board_pairing_v1') return { data: { code: '482913', expiresAt: '2026-12-02T12:10:00Z', name: args.p_name }, error: null };
      if (name === 'revoke_menu_board_v1') { boards = []; return { data: true, error: null }; }
      return { data: null, error: { message: 'unknown' } };
    },
    from(table) {
      const q = { select() { return q; }, eq() { return q; }, order() { return q; },
        then(resolve) { return Promise.resolve({ data: table === 'categories' ? [{ id: 'c-1', name: 'Köfte' }, { id: 'c-2', name: 'Extras' }] : [], error: null }).then(resolve); } };
      return q;
    },
  };
  const c = await mountComponent(Settings.default, { db, tenantId: TENANT, role: 'owner' });
  try {
    assert.ok(c.text().includes('TV Innenraum') && c.text().includes('Online'), c.text());
    assert.ok(c.text().includes('kueche.koefteman.example/tv'), 'the TV\'s address');
    await c.click(c.buttons('Code erzeugen')[0]);
    assert.ok(c.text().includes('482913') && c.text().includes('kueche.koefteman.example/tv?code=482913'), c.text());
    assert.deepEqual(rpcs.find(r => r[0] === 'create_menu_board_pairing_v1')[1], { p_tenant_id: TENANT, p_name: 'TV Innenraum', p_source: 'admin_ui' });
    // Leave Extras off the TV.
    const extras = [...c.win.document.querySelectorAll('.menu-board-categories label')].find(l => l.textContent.includes('Extras')).querySelector('input');
    assert.equal(extras.checked, true);
    await c.click(extras);
    await c.click(c.buttons('Speichern')[0]);
    assert.deepEqual(rpcs.find(r => r[0] === 'save_menu_board_settings_v1')[1], { p_tenant_id: TENANT, p_settings: { hiddenCategoryIds: ['c-2'] }, p_source: 'admin_ui' });
    // TV trennen asks first.
    await c.click(c.buttons('TV trennen')[0]);
    assert.ok(c.text().includes('trennen?'), 'asks first');
    await c.click(c.buttons('TV trennen').at(-1));
    assert.deepEqual(rpcs.find(r => r[0] === 'revoke_menu_board_v1')[1], { p_tenant_id: TENANT, p_board_id: 'b-1', p_source: 'admin_ui' });
    assert.ok(c.text().includes('Noch kein TV'));
  } finally { await c.done(); }
  const staff = await mountComponent(Settings.default, { db, tenantId: TENANT, role: 'staff' });
  try { assert.ok(staff.text().includes('nur Inhaber und Admins')); assert.equal(staff.buttons('Code erzeugen').length, 0); } finally { await staff.done(); }
  assert.equal(AdminApi.boardAddress('admin.koefteman.example'), 'kueche.koefteman.example/tv');
  assert.equal(AdminApi.boardAddress('test-admin.koefteman.example', '123456'), 'test-kueche.koefteman.example/tv?code=123456');
});

// ---------------------------------------------------------------------------------------------
// Build for older TV browsers
// ---------------------------------------------------------------------------------------------
test('TV page (vite build output): tv.html loads only the TV page, compiled for older TV browsers, with its manifest', { timeout: 600000 }, async () => {
  const { build } = await import('vite');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const result = await build({ root, configFile: fileURLToPath(new URL('../vite.tv.config.ts', import.meta.url)), logLevel: 'silent', build: { write: false } });
  const output = (Array.isArray(result) ? result : [result]).flatMap(r => r.output);
  const file = name => output.find(o => o.fileName === name);
  const page = file('tv.html');
  assert.ok(page, 'dist/tv.html missing');
  const html = String(page.source);
  for (const meta of ['/tv.webmanifest', 'noindex', 'viewport']) assert.ok(html.includes(meta), meta);
  const src = html.match(/<script type="module"[^>]*src="\/([^"]+)"/)[1];
  const seen = new Set(); const walk = name => { if (seen.has(name)) return; seen.add(name); const f = file(name); for (const next of [...f.imports, ...f.dynamicImports]) walk(next); };
  walk(src);
  const modules = [...seen].flatMap(name => file(name).moduleIds.map(id => id.split('?')[0].replace(/\\/g, '/')));
  assert.ok(modules.some(id => id.endsWith('/src/MenuBoard.tsx')), 'the TV page is not bundled');
  for (const forbidden of ['/src/App.tsx', '/src/KitchenApp.tsx', '/src/Counter.tsx', '/src/Kiosk.tsx', '/src/main.tsx', '/src/worker.ts', '@supabase/supabase-js'])
    assert.ok(!modules.some(id => id.includes(forbidden)), `the TV page bundles ${forbidden}`);
  // Chrome 64 / Safari 12: no optional chaining, no nullish coalescing in the shipped code.
  const code = [...seen].map(name => file(name).code).join('\n');
  assert.ok(!/\?\.[A-Za-z_$[(]/.test(code), 'optional chaining in the TV bundle');
  assert.ok(!/[^?]\?\?[^?]/.test(code.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""')), 'nullish coalescing in the TV bundle');
  const css = output.filter(o => o.fileName.endsWith('.css')).map(o => String(o.source)).join('\n');
  for (const modern of ['color-mix(', 'aspect-ratio', 'clamp(', 'container-type']) assert.ok(!css.includes(modern), `${modern} in the TV styles`);
});
