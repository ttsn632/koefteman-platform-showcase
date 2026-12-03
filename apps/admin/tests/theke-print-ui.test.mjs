// Theke / Bestellungen Bondruck UI (Operations): waiting notice, PassPRNT retry only on orders,
// failed restore, and storage sync must not clobber a newer local orderId. jsdom, no network.
import { withListOrders } from './list-orders.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const dataUrl = (js) => 'data:text/javascript;base64,' + Buffer.from(js).toString('base64');
const compile = (url, imports = {}) => {
  let js = ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  for (const [from, to] of Object.entries(imports)) js = js.replaceAll(`from '${from}'`, `from '${to}'`);
  return dataUrl(js);
};
const vatUrl = compile(new URL('../../../packages/orders/src/vat.ts', import.meta.url));
const optionsUrl = compile(new URL('../../../packages/orders/src/options.ts', import.meta.url));
const menusUrl = compile(new URL('../../../packages/orders/src/menus.ts', import.meta.url), { './options': optionsUrl });

const require = createRequire(new URL('../package.json', import.meta.url));
const srcRoot = new URL('../src/', import.meta.url);
const dir = mkdtempSync(join(tmpdir(), 'theke-print-ui-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
const written = new Set();
function emit(file) {
  const rel = relative(fileURLToPath(srcRoot), fileURLToPath(file)).replace(/\.tsx?$/, '.mjs');
  if (written.has(rel)) return;
  written.add(rel);
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
    .replace(/^import ["'][^"']+\.css["'];?$/gm, '')
    .replace(/from ["']([^"']+)["']/g, (match, specifier) => {
      if (specifier === './main') return `from '${pathToFileURL(join(dir, 'testMain.mjs')).href}'`;
      if (specifier === '@koefteman/orders/vat') return `from '${vatUrl}'`;
      if (specifier === '@koefteman/orders/menus') return `from '${menusUrl}'`;
      if (specifier === 'react' || specifier === 'react-dom' || specifier === 'react/jsx-runtime' || specifier === 'lucide-react') {
        return `from '${pathToFileURL(require.resolve(specifier)).href}'`;
      }
      if (!specifier.startsWith('.')) throw new Error(`unexpected import ${specifier} in ${rel}`);
      const target = ['.ts', '.tsx'].map((ext) => new URL(specifier + ext, file)).find((url) => existsSync(url));
      emit(target);
      return `from '${pathToFileURL(join(dir, relative(fileURLToPath(srcRoot), fileURLToPath(target)).replace(/\.tsx?$/, '.mjs'))).href}'`;
    });
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), js);
}
writeFileSync(join(dir, 'testMain.mjs'), 'export const supabase=new Proxy({},{get:(_,key)=>globalThis.__thekePrintSupabase[key]});\n');
emit(new URL('Operations.tsx', srcRoot));
const { default: Operations } = await import(pathToFileURL(join(dir, 'Operations.mjs')).href);
const { createElement: h } = await import('react');

const TENANT = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const ORDER_A = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const ORDER_B = 'bbbbbbbb-0000-4000-8000-0000000000b1';
const PRINT_KEY = 'koefteman-theke-last-print';
const ONLINE_AUTO_KEY = `koefteman-online-auto-printed:${TENANT}`;

const BASE_ORDER = {
  tenant_id: TENANT, order_number: 100, created_at: '2026-10-27T08:00:00Z', status: 'confirmed',
  order_type: 'pickup', channel: 'phone', payment_method: 'cash', payment_status: 'pending',
  total_cents: 1250, delivery_fee_cents: 0, customer_name: 'Max', customer_phone: null,
  customer_email: null, delivery_address: null, notes: null, pickup_number: 7,
};
const ITEMS = [{
  id: 'item-1', order_id: ORDER_B, product_name: 'Köfte', quantity: 1, options: [],
  line_total_cents: 1250, preparation_note: null,
}];

function adminSupabase(orders, {
  printDelayMs = 0, printResult = { status: 'sent', message: null }, receiptStatusByOrderId = {},
} = {}) {
  const rows = {
    orders: orders.map((o) => {
      const { order_items: _omitItems, ...rest } = o;
      return { ...BASE_ORDER, ...rest };
    }),
    order_items: orders.flatMap((o, idx) => {
      if (Array.isArray(o.order_items) && o.order_items.length === 0) return [];
      return ITEMS.map((i) => ({
        ...i, id: `${i.id}-${idx}`, order_id: o.id, tenant_id: TENANT,
      }));
    }),
  };
  const printCalls = [];
  return {
    printCalls,
    from(table) {
      const state = { filters: {}, data: rows[table] ?? [] };
      const q = {
        select() { return q; },
        eq(col, val) { state.filters[col] = val; return q; },
        order() { return q; },
        limit() { return q; },
        in(col, vals) { state.filters[col] = vals; return q; },
        update(payload) {
          if (table === 'orders') {
            state.data = state.data.map((row) => {
              const idOk = !state.filters.id || row.id === state.filters.id;
              const tenantOk = !state.filters.tenant_id || row.tenant_id === state.filters.tenant_id;
              return idOk && tenantOk ? { ...row, ...payload } : row;
            });
            rows.orders = state.data;
          }
          return q;
        },
        then(resolve, reject) {
          return Promise.resolve({ data: state.data, error: null }).then(resolve, reject);
        },
      };
      return q;
    },
    async rpc(name, args = {}) {
      if (name === 'order_receipt_v1') {
        const orderId = args.p_order_id;
        const status = receiptStatusByOrderId[orderId] ?? 'issued';
        if (status === 'failed' || status === 'skipped' || status === 'pending' || status === 'sending' || status === 'parked') {
          return {
            data: {
              enabled: true,
              receipts: [{
                kind: 'sale', status, externalId: null, errorMessage: status === 'pending' ? null : `Beleg ${status}`,
              }],
            },
            error: null,
          };
        }
        return {
          data: {
            enabled: true,
            receipts: [{
              kind: 'sale', status: 'issued', externalId: '222226009', receiptUrl: 'https://myhellocash.com/r/x',
            }],
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
    auth: { getSession: async () => ({ data: { session: { access_token: 'jwt' } } }) },
    channel() { const c = { on: () => c, subscribe: () => c }; return c; },
    removeChannel() {},
    // Used only if thekePrint is not stubbed; keep for completeness.
    _printDelayMs: printDelayMs,
    _printResult: printResult,
    _printCalls: printCalls,
  };
}

async function mount(mode, {
  storage = null, onlineAutoPrinted = null, orders = [{ id: ORDER_B }], printHoldMs = 50,
  sessionStorageBroken = false, receiptStatusByOrderId = {}, role = 'owner',
  /** Initial window.location.href (e.g. PassPRNT callback query). */
  locationHref = 'https://admin.koefteman.example/orders',
  /** When using node:test fake timers, tick scheduled delays so mount/settle can resolve. */
  timerTick = null,
  /** A network printer is assigned: every receipt is queued there and printed at once. */
  networkPrinter = false,
} = {}) {
  const { JSDOM } = require('jsdom');
  const win = new JSDOM('<!doctype html><body></body>', {
    url: 'https://admin.koefteman.example/orders', pretendToBeVisual: true,
  }).window;
  win.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  const store = new Map();
  if (storage) store.set(PRINT_KEY, JSON.stringify(storage));
  if (onlineAutoPrinted) store.set(ONLINE_AUTO_KEY, JSON.stringify(onlineAutoPrinted));
  const sessionApi = {
    getItem: (k) => {
      if (sessionStorageBroken) throw new Error('private');
      return store.has(k) ? store.get(k) : null;
    },
    setItem: (k, v) => {
      if (sessionStorageBroken) throw new Error('private');
      store.set(k, String(v));
    },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
    key: (i) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  };
  const opened = [];
  let href = locationHref;
  const locationStub = {
    get href() { return href; },
    set href(v) { opened.push(String(v)); href = String(v); },
    toString() { return href; },
  };
  const origReplace = win.history.replaceState.bind(win.history);
  win.history.replaceState = (state, title, url) => {
    if (url != null) href = String(new URL(String(url), href));
    return origReplace(state, title, url);
  };
  const fetchImpl = async (input) => {
    if (String(input).includes('/api/hellocash/receipts/print')) {
      return new Response(JSON.stringify({
        url: 'https://admin.koefteman.example/api/hellocash/receipts/print-file?t=signed',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 404 });
  };
  const windowProxy = new Proxy(win, {
    get(target, prop, receiver) {
      if (prop === 'location') return locationStub;
      if (prop === 'sessionStorage') return sessionApi;
      if (prop === 'fetch') return fetchImpl;
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set(target, prop, value) {
      if (prop === 'location') {
        if (value && typeof value === 'object' && 'href' in value) locationStub.href = value.href;
        return true;
      }
      return Reflect.set(target, prop, value);
    },
  });

  const db = adminSupabase(orders, { receiptStatusByOrderId });
  // Hold every order_receipt_v1 while printHoldMs > 0 so the waiting notice is observable
  // before PassPRNT opens (OrderReceipt also polls the same RPC on mount).
  const baseRpc = db.rpc.bind(db);
  const networkCalls = [];
  db.rpc = async (name, args) => {
    if (name === 'order_receipt_v1' && printHoldMs > 0) {
      await new Promise((r) => setTimeout(r, printHoldMs));
    }
    if (networkPrinter && (name === 'request_order_print_v1' || name === 'order_print_job_v1')) {
      networkCalls.push({ name, args });
      const status = name === 'request_order_print_v1' ? 'pending' : 'printed';
      const job = { id: `job-${args.p_order_id ?? args.p_job_id}`, status, lastErrorCode: null, lastError: null, fallbackAt: null };
      return { data: { status, queued: name === 'request_order_print_v1', job }, error: null };
    }
    return baseRpc(name, args);
  };

  const keys = [
    'window', 'document', 'localStorage', 'sessionStorage', 'navigator', 'HTMLElement', 'Node',
    'IS_REACT_ACT_ENVIRONMENT', '__thekePrintSupabase', 'fetch',
  ];
  const saved = Object.fromEntries(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) {
    const value = key === 'IS_REACT_ACT_ENVIRONMENT' ? true
      : key === '__thekePrintSupabase' ? withListOrders(db)
        : key === 'fetch' ? fetchImpl
          : key === 'sessionStorage' ? sessionApi
            : key === 'window' ? windowProxy
              : win[key];
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }

  const { act } = require('react');
  const { createRoot } = require('react-dom/client');
  const container = win.document.createElement('div');
  win.document.body.appendChild(container);
  const root = createRoot(container);
  const waitMs = async (ms) => {
    await act(async () => {
      const done = new Promise((resolve) => setTimeout(resolve, ms));
      if (typeof timerTick === 'function') timerTick(ms);
      await done;
    });
  };
  await act(async () => {
    root.render(h(Operations, { tenantId: TENANT, mode, role, focusOrder: orders[0] ? { id: orders[0].id } : null }));
  });
  await waitMs(20);

  const text = () => container.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const clickConfirmCash = async () => {
    const btn = [...container.querySelectorAll('button')].find((b) => /Barzahlung bestätigen/.test(b.textContent ?? ''));
    assert.ok(btn, 'Barzahlung bestätigen button');
    await act(async () => { btn.click(); });
    await waitMs(30);
  };
  const clickAccept = async () => {
    const btn = [...container.querySelectorAll('button')].find((b) => /Bestellung annehmen/.test(b.textContent ?? ''));
    assert.ok(btn, 'Bestellung annehmen button');
    await act(async () => { btn.click(); });
    await waitMs(30);
  };
  const settle = async (ms) => { await waitMs(ms); };
  const visibilityChange = async () => {
    await act(async () => {
      win.document.dispatchEvent(new win.Event('visibilitychange'));
    });
  };

  return {
    text, clickConfirmCash, clickAccept, settle, visibilityChange, opened, store, container, win, networkCalls,
    async close() {
      await act(async () => root.unmount());
      for (const [key, desc] of Object.entries(saved)) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete globalThis[key];
      }
      win.close();
    },
  };
}

test('orders board: restored sent print shows status in list; Erneut only in detail', async () => {
  const view = await mount('orders', {
    storage: {
      tenantId: TENANT, orderId: ORDER_A, orderNumber: 3, totalCents: 900, pay: 'cash',
      status: 'sent', message: null,
    },
    orders: [{ id: ORDER_A, status: 'confirmed', payment_status: 'paid', payment_method: 'cash', channel: 'phone' }],
    printHoldMs: 0,
  });
  try {
    assert.match(view.text(), /Bon an PassPRNT gesendet/);
    assert.doesNotMatch(view.text(), /Fehlt Papier|Rolle leer/);
    const row = [...view.container.querySelectorAll('li')].find((li) => li.textContent?.includes('Nr.'));
    const detail = view.container.querySelector('.order-detail');
    assert.ok(row && detail);
    const listReprint = [...row.querySelectorAll('button')].some((b) => /Erneut drucken/.test(b.textContent ?? ''));
    const detailReprint = [...detail.querySelectorAll('button')].some((b) => /Erneut drucken/.test(b.textContent ?? ''));
    assert.equal(listReprint, false);
    assert.equal(detailReprint, true);
  } finally {
    await view.close();
  }
});

test('orders board: PassPRNT paper-empty callback shows Rolle leer', async () => {
  const view = await mount('orders', {
    storage: {
      tenantId: TENANT, orderId: ORDER_A, orderNumber: 3, totalCents: 900, pay: 'cash',
      status: 'sent', message: null,
    },
    orders: [{ id: ORDER_A, status: 'confirmed', payment_status: 'paid', payment_method: 'cash', channel: 'phone' }],
    printHoldMs: 0,
    locationHref: 'https://admin.koefteman.example/orders?passprnt_code=7&passprnt_message=paper%20empty',
  });
  try {
    assert.match(view.text(), /Rolle leer/);
    assert.doesNotMatch(view.text(), /Fehlt Papier/);
    const stored = JSON.parse(view.store.get(PRINT_KEY));
    assert.equal(stored.status, 'failed');
    assert.match(stored.message ?? '', /Rolle leer/);
  } finally {
    await view.close();
  }
});

test('orders board: PassPRNT offline callback does not claim Rolle leer', async () => {
  const view = await mount('orders', {
    storage: {
      tenantId: TENANT, orderId: ORDER_A, orderNumber: 3, totalCents: 900, pay: 'cash',
      status: 'sent', message: null,
    },
    orders: [{ id: ORDER_A, status: 'confirmed', payment_status: 'paid', payment_method: 'cash', channel: 'phone' }],
    printHoldMs: 0,
    locationHref: 'https://admin.koefteman.example/orders?passprnt_code=5&passprnt_message=ERROR_DEVICE_OFFLINE_BEGINCHECKEDBLOCK',
  });
  try {
    assert.match(view.text(), /Bon an PassPRNT gesendet/);
    assert.doesNotMatch(view.text(), /Rolle leer|Fehlt Papier/);
    const stored = JSON.parse(view.store.get(PRINT_KEY));
    assert.equal(stored.status, 'sent');
  } finally {
    await view.close();
  }
});

test('orders board: restored failed print shows error; Erneut only in detail', async () => {
  const view = await mount('orders', {
    storage: {
      tenantId: TENANT, orderId: ORDER_A, orderNumber: 3, totalCents: 900, pay: 'cash',
      status: 'failed', message: 'Beleg noch nicht bereit — später „Erneut drucken“.',
    },
    orders: [{ id: ORDER_A, status: 'confirmed', payment_status: 'paid', payment_method: 'cash', channel: 'phone' }],
    printHoldMs: 0,
  });
  try {
    assert.match(view.text(), /Beleg noch nicht bereit/);
    assert.doesNotMatch(view.text(), /Bon an PassPRNT gesendet/);
    const row = [...view.container.querySelectorAll('li')].find((li) => li.textContent?.includes('Nr.'));
    const detail = view.container.querySelector('.order-detail');
    assert.ok(row && detail);
    // List may show the error message text that mentions „Erneut drucken“; the control itself is only in detail.
    const listReprint = [...row.querySelectorAll('button')].some((b) => /Erneut drucken/.test(b.textContent ?? ''));
    const detailReprint = [...detail.querySelectorAll('button')].some((b) => /Erneut drucken/.test(b.textContent ?? ''));
    assert.equal(listReprint, false);
    assert.equal(detailReprint, true);
  } finally {
    await view.close();
  }
});

test('orders board: restored waiting resumes PassPRNT and offers Erneut in detail', async () => {
  const view = await mount('orders', {
    storage: {
      tenantId: TENANT, orderId: ORDER_A, orderNumber: 3, totalCents: 900, pay: 'cash',
      status: 'waiting', message: null,
    },
    orders: [{ id: ORDER_A, status: 'confirmed', payment_status: 'paid', payment_method: 'cash', channel: 'phone' }],
    printHoldMs: 200,
  });
  try {
    assert.match(view.text(), /Bon wird vorbereitet/);
    const detail = view.container.querySelector('.order-detail');
    assert.match(detail?.textContent ?? '', /Erneut drucken/);
    await view.settle(2500);
    assert.ok(view.opened.some((u) => String(u).startsWith('starpassprnt://')), view.opened);
    const stored = JSON.parse(view.store.get(PRINT_KEY));
    assert.equal(stored.orderId, ORDER_A);
    assert.equal(stored.status, 'sent');
  } finally {
    await view.close();
  }
});

test('orders board: restored waiting kitchen resumes PassPRNT despite auto-print claim', async () => {
  // Reload mid-awaitNetworkPrint: claim blocks auto-print re-entry; resume must continue kitchen so PassPRNT fallback runs.
  const view = await mount('orders', {
    storage: {
      tenantId: TENANT, orderId: ORDER_B, orderNumber: 55, totalCents: 1250, pay: 'cash',
      kind: 'kitchen', status: 'waiting', message: null,
    },
    onlineAutoPrinted: { orderIds: [ORDER_B] },
    orders: [{
      id: ORDER_B, status: 'new', order_type: 'pickup', channel: 'online',
      payment_method: 'cash', payment_status: 'pending', order_number: 55, total_cents: 1250,
    }],
    printHoldMs: 0,
  });
  try {
    await view.settle(2500);
    assert.ok(view.opened.some((u) => String(u).startsWith('starpassprnt://')), view.opened);
    assert.ok(view.opened.some((u) => String(u).includes('html=')), view.opened);
    const stored = JSON.parse(view.store.get(PRINT_KEY));
    assert.equal(stored.kind, 'kitchen');
    assert.equal(stored.orderId, ORDER_B);
    assert.equal(stored.status, 'sent');
    assert.match(view.text(), /Bon an PassPRNT gesendet/);
    const claimed = JSON.parse(view.store.get(ONLINE_AUTO_KEY));
    assert.ok(claimed.orderIds.includes(ORDER_B), claimed);
  } finally {
    await view.close();
  }
});

test('kitchen board: no PassPRNT retry banner even with stored print context', async () => {
  const view = await mount('kitchen', {
    storage: {
      tenantId: TENANT, orderId: ORDER_A, orderNumber: 3, totalCents: 900, pay: 'cash',
      status: 'sent', message: null,
    },
    orders: [{ id: ORDER_A, status: 'confirmed' }],
    printHoldMs: 0,
  });
  try {
    assert.doesNotMatch(view.text(), /PassPRNT/);
    assert.doesNotMatch(view.text(), /Erneut drucken/);
    assert.doesNotMatch(view.text(), /Bon wird vorbereitet/);
  } finally {
    await view.close();
  }
});

test('delivery board: no PassPRNT retry banner even with stored print context', async () => {
  const view = await mount('delivery', {
    storage: {
      tenantId: TENANT, orderId: ORDER_A, orderNumber: 3, totalCents: 900, pay: 'cash',
      status: 'sent', message: null,
    },
    orders: [{ id: ORDER_A, status: 'ready', order_type: 'delivery', payment_status: 'paid' }],
    printHoldMs: 0,
  });
  try {
    assert.doesNotMatch(view.text(), /PassPRNT/);
    assert.doesNotMatch(view.text(), /Erneut drucken/);
  } finally {
    await view.close();
  }
});

test('Barzahlung bestätigen shows waiting notice then opens PassPRNT with print-file url', async () => {
  const view = await mount('orders', {
    orders: [{ id: ORDER_B, status: 'confirmed', payment_status: 'pending', payment_method: 'cash', channel: 'phone', order_number: 100, total_cents: 1250 }],
    printHoldMs: 400,
  });
  try {
    await view.clickConfirmCash();
    assert.match(view.text(), /Bon wird vorbereitet/);
    await view.settle(2500);
    assert.ok(view.opened.some((u) => String(u).startsWith('starpassprnt://')), view.opened);
    assert.ok(
      view.opened.some((u) => String(u).includes(encodeURIComponent('https://admin.koefteman.example/api/hellocash/receipts/print-file?t=signed'))),
      view.opened,
    );
    assert.ok(!view.opened.some((u) => String(u).includes(encodeURIComponent('https://myhellocash.com'))), view.opened);
    const stored = JSON.parse(view.store.get(PRINT_KEY));
    assert.equal(stored.orderId, ORDER_B);
    assert.equal(stored.orderNumber, 100);
    assert.equal(stored.totalCents, 1250);
    assert.equal(stored.pay, 'cash');
    assert.equal(stored.status, 'sent');
  } finally {
    await view.close();
  }
});

test('Erneut drucken persists full print context from order for Theke restore', async () => {
  const view = await mount('orders', {
    storage: {
      tenantId: TENANT, orderId: ORDER_B, orderNumber: 100, totalCents: 1250, pay: 'cash',
      status: 'failed', message: 'Beleg noch nicht bereit — später „Erneut drucken“.',
    },
    orders: [{ id: ORDER_B, status: 'confirmed', payment_status: 'paid', payment_method: 'cash', channel: 'phone', order_number: 100, total_cents: 1250 }],
    printHoldMs: 0,
  });
  try {
    assert.match(view.text(), /Erneut drucken/);
    const btn = [...view.container.querySelectorAll('button')].find((b) => /Erneut drucken/.test(b.textContent ?? ''));
    assert.ok(btn);
    const { act } = require('react');
    await act(async () => { btn.click(); });
    await view.settle(2500);
    const stored = JSON.parse(view.store.get(PRINT_KEY));
    assert.equal(stored.orderId, ORDER_B);
    assert.equal(stored.orderNumber, 100);
    assert.equal(stored.totalCents, 1250);
    assert.equal(stored.pay, 'cash');
    assert.equal(stored.status, 'sent');
  } finally {
    await view.close();
  }
});

test('storage sync keeps each order print result; waiting on B does not drop sent on A', async () => {
  const view = await mount('orders', {
    storage: {
      tenantId: TENANT, orderId: ORDER_A, orderNumber: 1, totalCents: 500, pay: 'cash',
      status: 'sent', message: null,
    },
    orders: [
      { id: ORDER_B, status: 'confirmed', payment_status: 'pending', payment_method: 'cash', channel: 'phone', order_number: 2 },
      { id: ORDER_A, status: 'confirmed', payment_status: 'paid', payment_method: 'cash', channel: 'phone', order_number: 1 },
    ],
    printHoldMs: 1800,
  });
  try {
    assert.match(view.text(), /Bon an PassPRNT gesendet/);
    await view.clickConfirmCash();
    assert.match(view.text(), /Bon wird vorbereitet/);
    // Per-order results: ORDER_A sent stays visible while ORDER_B waits.
    await view.settle(1100);
    assert.match(view.text(), /Bon wird vorbereitet/);
    assert.match(view.text(), /Bon an PassPRNT gesendet/);
    await view.settle(3500);
  } finally {
    await view.close();
  }
});

test('prepaid online arrival auto-prints once; accept does not print again', async () => {
  const view = await mount('orders', {
    orders: [{
      id: ORDER_B, status: 'new', order_type: 'pickup', channel: 'online',
      payment_method: 'stripe', payment_status: 'paid', order_number: 42, total_cents: 1500,
    }],
    printHoldMs: 400,
  });
  try {
    assert.match(view.text(), /Bon wird vorbereitet/);
    await view.settle(2500);
    assert.ok(view.opened.some((u) => String(u).startsWith('starpassprnt://')), view.opened);
    assert.ok(
      view.opened.some((u) => String(u).includes(encodeURIComponent('https://admin.koefteman.example/api/hellocash/receipts/print-file?t=signed'))),
      view.opened,
    );
    const openedAfterArrival = view.opened.length;
    const claimed = JSON.parse(view.store.get(ONLINE_AUTO_KEY));
    assert.ok(claimed.orderIds.includes(ORDER_B));
    const stored = JSON.parse(view.store.get(PRINT_KEY));
    assert.equal(stored.orderId, ORDER_B);
    assert.equal(stored.orderNumber, 42);
    assert.equal(stored.status, 'sent');
    await view.clickAccept();
    await view.settle(500);
    assert.equal(view.opened.length, openedAfterArrival);
  } finally {
    await view.close();
  }
});

test('network printer: prepaid online arrival and cash kitchen ticket print there, PassPRNT stays closed', async () => {
  const ORDER_C = 'cccccccc-0000-4000-8000-0000000000c1';
  const view = await mount('orders', {
    orders: [
      { id: ORDER_B, status: 'new', order_type: 'pickup', channel: 'online', payment_method: 'stripe', payment_status: 'paid', order_number: 42, total_cents: 1500 },
      { id: ORDER_C, status: 'new', order_type: 'pickup', channel: 'online', payment_method: 'cash', payment_status: 'pending', order_number: 43, total_cents: 1250, created_at: '2026-10-27T08:01:00Z' },
    ],
    printHoldMs: 0, networkPrinter: true,
  });
  try {
    // One after the other: each job is read back (every 1.5 s) before the next order prints.
    for (let i = 0; i < 40 && JSON.parse(view.store.get(PRINT_KEY) ?? '{}').orderId !== ORDER_C; i++) await view.settle(250);
    for (let i = 0; i < 40 && JSON.parse(view.store.get(PRINT_KEY)).status === 'waiting'; i++) await view.settle(250);
    assert.deepEqual(view.opened, []);
    const requests = view.networkCalls.filter((c) => c.name === 'request_order_print_v1');
    assert.deepEqual(requests.map((c) => [c.args.p_order_id, c.args.p_kind, c.args.p_reprint]), [[ORDER_B, 'fiscal', false], [ORDER_C, 'kitchen', false]]);
    const claimed = JSON.parse(view.store.get(ONLINE_AUTO_KEY));
    assert.deepEqual(claimed.orderIds, [ORDER_B, ORDER_C]);
    assert.equal(JSON.parse(view.store.get(PRINT_KEY)).status, 'printed');
    assert.match(view.text(), /Bon am Netzwerkdrucker gedruckt/);
  } finally {
    await view.close();
  }
});

test('network printer: Erneut drucken asks for a reprint, not the automatic print', async () => {
  const view = await mount('orders', {
    storage: { tenantId: TENANT, orderId: ORDER_B, orderNumber: 3, totalCents: 1250, pay: 'cash', status: 'printed', message: null },
    printHoldMs: 0, networkPrinter: true,
  });
  try {
    assert.match(view.text(), /Bon am Netzwerkdrucker gedruckt/);
    const btn = [...view.container.querySelectorAll('button')].find((b) => /Erneut drucken/.test(b.textContent ?? ''));
    assert.ok(btn, 'Erneut drucken');
    const { act } = require('react');
    await act(async () => { btn.click(); });
    await view.settle(2500);
    const request = view.networkCalls.find((c) => c.name === 'request_order_print_v1');
    assert.equal(request?.args.p_reprint, true);
    assert.deepEqual(view.opened, []);
  } finally {
    await view.close();
  }
});

test('cash online new order auto-prints kitchen ticket via PassPRNT html=', async () => {
  const view = await mount('orders', {
    orders: [{
      id: ORDER_B, status: 'new', order_type: 'pickup', channel: 'online',
      payment_method: 'cash', payment_status: 'pending', order_number: 55, total_cents: 1250,
    }],
    printHoldMs: 0,
  });
  try {
    await view.settle(200);
    assert.ok(view.opened.some((u) => String(u).startsWith('starpassprnt://')), view.opened);
    assert.ok(view.opened.some((u) => String(u).includes('html=')), view.opened);
    assert.ok(view.opened.some((u) => String(u).includes(encodeURIComponent('Küchenbon – kein Beleg'))), view.opened);
    assert.ok(!view.opened.some((u) => /[?&]url=/.test(String(u))), view.opened);
    const claimed = JSON.parse(view.store.get(ONLINE_AUTO_KEY));
    assert.ok(claimed.orderIds.includes(ORDER_B));
    const stored = JSON.parse(view.store.get(PRINT_KEY));
    assert.equal(stored.kind, 'kitchen');
    assert.equal(stored.orderId, ORDER_B);
    assert.equal(stored.status, 'sent');
    assert.match(view.text(), /Bon an PassPRNT gesendet/);
    assert.match(view.text(), /Erneut drucken/);
  } finally {
    await view.close();
  }
});

test('prepaid online already claimed in sessionStorage does not auto-print again', async () => {
  const view = await mount('orders', {
    onlineAutoPrinted: { orderIds: [ORDER_B] },
    orders: [{
      id: ORDER_B, status: 'new', order_type: 'pickup', channel: 'online',
      payment_method: 'paypal', payment_status: 'paid',
    }],
    printHoldMs: 0,
  });
  try {
    await view.settle(300);
    assert.equal(view.opened.length, 0);
    assert.doesNotMatch(view.text(), /Bon wird vorbereitet/);
  } finally {
    await view.close();
  }
});

test('online auto-print continues when sessionStorage unavailable and shows unprotected notice', async () => {
  const ORDER_U = 'dddddddd-0000-4000-8000-0000000000d1';
  const view = await mount('orders', {
    sessionStorageBroken: true,
    orders: [{
      id: ORDER_U, status: 'new', order_type: 'pickup', channel: 'online',
      payment_method: 'cash', payment_status: 'pending', order_number: 77, total_cents: 900,
    }],
    printHoldMs: 0,
  });
  try {
    await view.settle(300);
    assert.ok(view.opened.some((u) => String(u).startsWith('starpassprnt://')), view.opened);
    assert.ok(view.opened.some((u) => String(u).includes('html=')), view.opened);
    assert.match(view.text(), /Doppeldruck-Schutz in diesem Browser-Modus nicht verfügbar/);
    const openedOnce = view.opened.length;
    await view.settle(400);
    assert.equal(view.opened.length, openedOnce);
  } finally {
    await view.close();
  }
});

test('two eligible online kitchen orders: serial PassPRNT in arrival order', async () => {
  const ORDER_C = 'cccccccc-0000-4000-8000-0000000000c1';
  const view = await mount('orders', {
    orders: [
      {
        id: ORDER_B, status: 'new', order_type: 'pickup', channel: 'online',
        payment_method: 'cash', payment_status: 'pending', order_number: 55, total_cents: 1250,
        created_at: '2026-10-27T08:00:00Z',
      },
      {
        id: ORDER_C, status: 'new', order_type: 'pickup', channel: 'online',
        payment_method: 'card', payment_status: 'pending', order_number: 56, total_cents: 1300,
        created_at: '2026-10-27T08:01:00Z',
      },
    ],
    printHoldMs: 0,
  });
  try {
    await view.settle(400);
    const passprnt = () => view.opened.filter((u) => String(u).startsWith('starpassprnt://'));
    assert.equal(passprnt().length, 2, view.opened);
    assert.ok(passprnt().every((u) => String(u).includes('html=')), view.opened);
    const claimed = JSON.parse(view.store.get(ONLINE_AUTO_KEY));
    assert.equal(claimed.orderIds.length, 2);
    assert.ok(claimed.orderIds.includes(ORDER_B));
    assert.ok(claimed.orderIds.includes(ORDER_C));
  } finally {
    await view.close();
  }
});

test('PassPRNT open releases busy for next order without remount', async () => {
  const ORDER_C = 'cccccccc-0000-4000-8000-0000000000c2';
  const view = await mount('orders', {
    orders: [
      {
        id: ORDER_B, status: 'new', order_type: 'pickup', channel: 'online',
        payment_method: 'cash', payment_status: 'pending', order_number: 55, total_cents: 1250,
        created_at: '2026-10-27T08:00:00Z',
      },
      {
        id: ORDER_C, status: 'new', order_type: 'pickup', channel: 'online',
        payment_method: 'card', payment_status: 'pending', order_number: 56, total_cents: 1300,
        created_at: '2026-10-27T08:01:00Z',
      },
    ],
    printHoldMs: 0,
  });
  try {
    Object.defineProperty(view.win.document, 'visibilityState', {
      configurable: true, get: () => 'hidden',
    });
    await view.settle(500);
    const passprnt = () => view.opened.filter((u) => String(u).startsWith('starpassprnt://'));
    // Busy ends when PassPRNT opens — cancel/stay-on-page must not block the queue until remount.
    assert.equal(passprnt().length, 2, view.opened);
  } finally {
    await view.close();
  }
});

test('two eligible prepaid online orders: serial fiscal PassPRNT in arrival order', async () => {
  const ORDER_C = 'cccccccc-0000-4000-8000-0000000000c3';
  const view = await mount('orders', {
    orders: [
      {
        id: ORDER_B, status: 'new', order_type: 'pickup', channel: 'online',
        payment_method: 'paypal', payment_status: 'paid', order_number: 55, total_cents: 1250,
        created_at: '2026-10-27T08:00:00Z',
      },
      {
        id: ORDER_C, status: 'new', order_type: 'pickup', channel: 'online',
        payment_method: 'stripe', payment_status: 'paid', order_number: 56, total_cents: 1300,
        created_at: '2026-10-27T08:01:00Z',
      },
    ],
    printHoldMs: 0,
  });
  try {
    await view.settle(2500);
    const passprnt = () => view.opened.filter((u) => String(u).startsWith('starpassprnt://'));
    assert.equal(passprnt().length, 2, view.opened);
    assert.ok(passprnt().every((u) => /[?&]url=/.test(String(u))), view.opened);
    const claimed = JSON.parse(view.store.get(ONLINE_AUTO_KEY));
    assert.equal(claimed.orderIds.length, 2);
  } finally {
    await view.close();
  }
});

test('prepaid and cash online orders print serially in arrival order', async () => {
  const ORDER_PREPAID = 'cccccccc-0000-4000-8000-0000000000c5';
  const ORDER_KITCHEN = 'cccccccc-0000-4000-8000-0000000000c6';
  const view = await mount('orders', {
    orders: [
      {
        id: ORDER_PREPAID, status: 'new', order_type: 'pickup', channel: 'online',
        payment_method: 'paypal', payment_status: 'paid', order_number: 55, total_cents: 1250,
        created_at: '2026-10-27T08:00:00Z',
      },
      {
        id: ORDER_KITCHEN, status: 'new', order_type: 'pickup', channel: 'online',
        payment_method: 'cash', payment_status: 'pending', order_number: 56, total_cents: 1300,
        created_at: '2026-10-27T08:01:00Z',
      },
    ],
    printHoldMs: 1200,
  });
  try {
    await view.settle(400);
    const passprnt = () => view.opened.filter((u) => String(u).startsWith('starpassprnt://'));
    // Serial: prepaid arrives first and is still waiting for HelloCash — kitchen must not jump the queue.
    assert.equal(passprnt().length, 0, view.opened);
    await view.settle(3500);
    assert.ok(passprnt().some((u) => /[?&]url=/.test(String(u))), view.opened);
    assert.ok(passprnt().some((u) => String(u).includes('html=')), view.opened);
    const first = passprnt().find((u) => /[?&]url=/.test(String(u)));
    const second = passprnt().find((u) => String(u).includes('html='));
    assert.ok(first, view.opened);
    assert.ok(second, view.opened);
    assert.ok(view.opened.indexOf(first) < view.opened.indexOf(second), view.opened);
    const claimed = JSON.parse(view.store.get(ONLINE_AUTO_KEY));
    assert.ok(claimed.orderIds.includes(ORDER_PREPAID));
    assert.ok(claimed.orderIds.includes(ORDER_KITCHEN));
  } finally {
    await view.close();
  }
});

test('failed fiscal auto-print releases claim, shows Erneut in detail, still prints the next', async () => {
  const ORDER_C = 'cccccccc-0000-4000-8000-0000000000c4';
  const view = await mount('orders', {
    orders: [
      {
        id: ORDER_B, status: 'new', order_type: 'pickup', channel: 'online',
        payment_method: 'paypal', payment_status: 'paid', order_number: 55, total_cents: 1250,
        created_at: '2026-10-27T08:00:00Z',
      },
      {
        id: ORDER_C, status: 'new', order_type: 'pickup', channel: 'online',
        payment_method: 'stripe', payment_status: 'paid', order_number: 56, total_cents: 1300,
        created_at: '2026-10-27T08:01:00Z',
      },
    ],
    printHoldMs: 0,
    receiptStatusByOrderId: {
      [ORDER_B]: 'failed',
    },
  });
  try {
    await view.settle(2500);
    const passprnt = () => view.opened.filter((u) => String(u).startsWith('starpassprnt://'));
    assert.equal(passprnt().length, 1, view.opened);
    assert.ok(passprnt().some((u) => /[?&]url=/.test(String(u))), view.opened);
    assert.match(view.text(), /Beleg failed|Bondruck fehlgeschlagen|Beleg-Status/);
    const rowB = [...view.container.querySelectorAll('li')].find((li) => li.textContent?.includes('Nr. 55'));
    const rowC = [...view.container.querySelectorAll('li')].find((li) => li.textContent?.includes('Nr. 56'));
    const detail = view.container.querySelector('.order-detail');
    assert.ok(rowB, 'order B row');
    assert.ok(rowC, 'order C row');
    assert.ok(detail, 'detail panel');
    assert.equal([...rowB.querySelectorAll('button')].some((b) => /Erneut drucken/.test(b.textContent ?? '')), false);
    assert.match(view.text(), /Beleg failed|Bondruck fehlgeschlagen|Beleg-Status/);
    assert.equal([...detail.querySelectorAll('button')].some((b) => /Erneut drucken/.test(b.textContent ?? '')), true);
    assert.match(rowC.textContent ?? '', /Bon an PassPRNT gesendet/);
    assert.doesNotMatch(rowC.textContent ?? '', /Beleg failed|Bondruck fehlgeschlagen|Beleg-Status/);
    const claimed = JSON.parse(view.store.get(ONLINE_AUTO_KEY) ?? '{"orderIds":[]}');
    // Soft fail releases B so a later issued sale can auto-print; C remains claimed after sent.
    assert.ok(!claimed.orderIds.includes(ORDER_B), claimed);
    assert.ok(claimed.orderIds.includes(ORDER_C), claimed);
  } finally {
    await view.close();
  }
});

test('prepaid fiscal auto-print retries after soft fail once sale becomes issued', async (t) => {
  const ORDER_PREPAID = 'cccccccc-0000-4000-8000-0000000000d1';
  // Date must be mocked too: defer uses Date.now() alongside setTimeout.
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  const receiptStatusByOrderId = { [ORDER_PREPAID]: 'failed' };
  const view = await mount('orders', {
    orders: [{
      id: ORDER_PREPAID, status: 'new', order_type: 'pickup', channel: 'online',
      payment_method: 'stripe', payment_status: 'paid', order_number: 34604, total_cents: 500,
      created_at: '2026-10-27T08:00:00Z',
    }],
    printHoldMs: 0,
    receiptStatusByOrderId,
    timerTick: (ms) => t.mock.timers.tick(ms),
  });
  try {
    await view.settle(2_500);
    assert.equal(view.opened.filter((u) => String(u).startsWith('starpassprnt://')).length, 0, view.opened);
    assert.match(view.text(), /Beleg failed|Bondruck fehlgeschlagen|Beleg-Status/);
    const claimedAfterFail = JSON.parse(view.store.get(ONLINE_AUTO_KEY) ?? '{"orderIds":[]}');
    assert.ok(!claimedAfterFail.orderIds.includes(ORDER_PREPAID), claimedAfterFail);
    receiptStatusByOrderId[ORDER_PREPAID] = 'issued';
    // Past ONLINE_AUTO_PRINT_RETRY_MS (8s) defer, then auto-print claims again and opens PassPRNT.
    await view.settle(10_000);
    const passprnt = view.opened.filter((u) => String(u).startsWith('starpassprnt://'));
    assert.equal(passprnt.length, 1, view.opened);
    assert.ok(passprnt.some((u) => /[?&]url=/.test(String(u))), view.opened);
    assert.ok(passprnt.some((u) => String(u).includes('back=' + encodeURIComponent('https://admin.koefteman.example/orders'))), passprnt);
    const claimed = JSON.parse(view.store.get(ONLINE_AUTO_KEY));
    assert.ok(claimed.orderIds.includes(ORDER_PREPAID), claimed);
  } finally {
    await view.close();
    t.mock.timers.reset();
  }
});

test('waiting resume soft-fail releases claim and retries once sale issued', async (t) => {
  const ORDER_PREPAID = 'cccccccc-0000-4000-8000-0000000000d3';
  // Reload mid-HelloCash wait: claim + waiting left behind; resume must soft-fail-release like finish().
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  const receiptStatusByOrderId = { [ORDER_PREPAID]: 'failed' };
  const view = await mount('orders', {
    storage: {
      tenantId: TENANT, orderId: ORDER_PREPAID, orderNumber: 34606, totalCents: 500,
      kind: 'fiscal', status: 'waiting', message: null,
    },
    onlineAutoPrinted: { orderIds: [ORDER_PREPAID] },
    orders: [{
      id: ORDER_PREPAID, status: 'new', order_type: 'pickup', channel: 'online',
      payment_method: 'stripe', payment_status: 'paid', order_number: 34606, total_cents: 500,
      created_at: '2026-10-27T08:00:00Z',
    }],
    printHoldMs: 0,
    receiptStatusByOrderId,
    timerTick: (ms) => t.mock.timers.tick(ms),
  });
  try {
    await view.settle(2_500);
    assert.equal(view.opened.filter((u) => String(u).startsWith('starpassprnt://')).length, 0, view.opened);
    assert.match(view.text(), /Beleg failed|Bondruck fehlgeschlagen|Beleg-Status/);
    const claimedAfterFail = JSON.parse(view.store.get(ONLINE_AUTO_KEY) ?? '{"orderIds":[]}');
    assert.ok(!claimedAfterFail.orderIds.includes(ORDER_PREPAID), claimedAfterFail);
    receiptStatusByOrderId[ORDER_PREPAID] = 'issued';
    await view.settle(10_000);
    const passprnt = view.opened.filter((u) => String(u).startsWith('starpassprnt://'));
    assert.equal(passprnt.length, 1, view.opened);
    assert.ok(passprnt.some((u) => /[?&]url=/.test(String(u))), view.opened);
    const claimed = JSON.parse(view.store.get(ONLINE_AUTO_KEY));
    assert.ok(claimed.orderIds.includes(ORDER_PREPAID), claimed);
  } finally {
    await view.close();
    t.mock.timers.reset();
  }
});

test('Erneut after soft-fail reclaim window does not open a second PassPRNT', async (t) => {
  const ORDER_PREPAID = 'cccccccc-0000-4000-8000-0000000000d2';
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  const receiptStatusByOrderId = { [ORDER_PREPAID]: 'failed' };
  const view = await mount('orders', {
    orders: [{
      id: ORDER_PREPAID, status: 'new', order_type: 'pickup', channel: 'online',
      payment_method: 'stripe', payment_status: 'paid', order_number: 34605, total_cents: 500,
      created_at: '2026-10-27T08:00:00Z',
    }],
    printHoldMs: 0,
    receiptStatusByOrderId,
    timerTick: (ms) => t.mock.timers.tick(ms),
  });
  try {
    await view.settle(2_500);
    assert.equal(view.opened.filter((u) => String(u).startsWith('starpassprnt://')).length, 0, view.opened);
    const claimedAfterFail = JSON.parse(view.store.get(ONLINE_AUTO_KEY) ?? '{"orderIds":[]}');
    assert.ok(!claimedAfterFail.orderIds.includes(ORDER_PREPAID), claimedAfterFail);
    receiptStatusByOrderId[ORDER_PREPAID] = 'issued';
    const detail = view.container.querySelector('.order-detail');
    assert.ok(detail, 'detail panel');
    const btn = [...detail.querySelectorAll('button')].find((b) => /Erneut drucken/.test(b.textContent ?? ''));
    assert.ok(btn, 'Erneut drucken');
    const { act } = require('react');
    await act(async () => { btn.click(); });
    await view.settle(2_500);
    const passprnt = () => view.opened.filter((u) => String(u).startsWith('starpassprnt://'));
    assert.equal(passprnt().length, 1, view.opened);
    assert.ok(passprnt().some((u) => /[?&]url=/.test(String(u))), view.opened);
    const claimedAfterErneut = JSON.parse(view.store.get(ONLINE_AUTO_KEY) ?? '{"orderIds":[]}');
    assert.ok(claimedAfterErneut.orderIds.includes(ORDER_PREPAID), claimedAfterErneut);
    // Soft-fail retry timer (8s) still fires; claim from sent must block a second auto PassPRNT.
    await view.settle(10_000);
    assert.equal(passprnt().length, 1, view.opened);
    const claimed = JSON.parse(view.store.get(ONLINE_AUTO_KEY));
    assert.ok(claimed.orderIds.includes(ORDER_PREPAID), claimed);
  } finally {
    await view.close();
    t.mock.timers.reset();
  }
});

test('long fiscal HelloCash wait keeps serial busy until that order finishes', async (t) => {
  const ORDER_PREPAID = 'cccccccc-0000-4000-8000-0000000000c7';
  const ORDER_KITCHEN = 'cccccccc-0000-4000-8000-0000000000c8';
  // Hold ≥ former 20s claim-max; fake timers so CI does not sleep wall-clock 25s+.
  const PRINT_HOLD_MS = 25_000;
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'], now: Date.now() });
  const view = await mount('orders', {
    orders: [
      {
        id: ORDER_PREPAID, status: 'new', order_type: 'pickup', channel: 'online',
        payment_method: 'paypal', payment_status: 'paid', order_number: 70, total_cents: 1250,
        created_at: '2026-10-27T08:00:00Z',
      },
      {
        id: ORDER_KITCHEN, status: 'new', order_type: 'pickup', channel: 'online',
        payment_method: 'cash', payment_status: 'pending', order_number: 71, total_cents: 1300,
        created_at: '2026-10-27T08:01:00Z',
      },
    ],
    printHoldMs: PRINT_HOLD_MS,
    timerTick: (ms) => t.mock.timers.tick(ms),
  });
  try {
    const passprnt = () => view.opened.filter((u) => String(u).startsWith('starpassprnt://'));
    assert.equal(passprnt().length, 0, view.opened);
    // Past former 20s release, still inside 25s HelloCash hold — kitchen must not open PassPRNT.
    await view.settle(20_500);
    assert.equal(passprnt().length, 0, view.opened);
    const mid = JSON.parse(view.store.get(PRINT_KEY));
    assert.equal(mid.orderId, ORDER_PREPAID);
    assert.equal(mid.status, 'waiting');
    assert.equal(mid.kind, 'fiscal');
    await view.settle(5_000);
    assert.ok(passprnt().some((u) => /[?&]url=/.test(String(u))), view.opened);
    assert.ok(passprnt().some((u) => String(u).includes('html=')), view.opened);
    const first = passprnt().find((u) => /[?&]url=/.test(String(u)));
    const second = passprnt().find((u) => String(u).includes('html='));
    assert.ok(first && second, view.opened);
    assert.ok(view.opened.indexOf(first) < view.opened.indexOf(second), view.opened);
    const stored = JSON.parse(view.store.get(PRINT_KEY));
    assert.notEqual(stored.message, 'Druck durch neueren Auftrag ersetzt.');
    const rowPrepaid = [...view.container.querySelectorAll('li')].find((li) => li.textContent?.includes('Nr. 70'));
    assert.ok(rowPrepaid, 'prepaid row');
    assert.match(rowPrepaid.textContent ?? '', /Bon an PassPRNT gesendet/);
    assert.doesNotMatch(rowPrepaid.textContent ?? '', /Druck durch neueren Auftrag ersetzt/);
  } finally {
    await view.close();
    t.mock.timers.reset();
  }
});

test('kitchen role skips prepaid delivery fiscal auto-print without claiming', async () => {
  const ORDER_DELIVERY = 'cccccccc-0000-4000-8000-0000000000c9';
  const ORDER_PICKUP = 'cccccccc-0000-4000-8000-0000000000ca';
  const view = await mount('orders', {
    role: 'kitchen',
    orders: [
      {
        id: ORDER_DELIVERY, status: 'new', order_type: 'delivery', channel: 'online',
        payment_method: 'stripe', payment_status: 'paid', order_number: 80, total_cents: 2000,
        created_at: '2026-10-27T08:00:00Z',
      },
      {
        id: ORDER_PICKUP, status: 'new', order_type: 'pickup', channel: 'online',
        payment_method: 'paypal', payment_status: 'paid', order_number: 81, total_cents: 1500,
        created_at: '2026-10-27T08:01:00Z',
      },
    ],
    printHoldMs: 0,
  });
  try {
    await view.settle(2500);
    const passprnt = () => view.opened.filter((u) => String(u).startsWith('starpassprnt://'));
    assert.equal(passprnt().length, 1, view.opened);
    assert.ok(passprnt().every((u) => /[?&]url=/.test(String(u))), view.opened);
    const claimed = JSON.parse(view.store.get(ONLINE_AUTO_KEY) ?? '{"orderIds":[]}');
    assert.ok(!claimed.orderIds.includes(ORDER_DELIVERY), claimed);
    assert.ok(claimed.orderIds.includes(ORDER_PICKUP), claimed);
    const stored = JSON.parse(view.store.get(PRINT_KEY));
    assert.equal(stored.orderId, ORDER_PICKUP);
    assert.equal(stored.status, 'sent');
  } finally {
    await view.close();
  }
});

test('kitchen role Erneut does not start fiscal print for delivery', async () => {
  const ORDER_DELIVERY = 'cccccccc-0000-4000-8000-0000000000cb';
  const view = await mount('orders', {
    role: 'kitchen',
    storage: {
      tenantId: TENANT, orderId: ORDER_DELIVERY, orderNumber: 82, totalCents: 1800,
      kind: 'fiscal', status: 'failed', message: 'Beleg failed',
    },
    // Already claimed so auto-print does not race the manual Erneut path.
    onlineAutoPrinted: { orderIds: [ORDER_DELIVERY] },
    orders: [{
      id: ORDER_DELIVERY, status: 'new', order_type: 'delivery', channel: 'online',
      payment_method: 'stripe', payment_status: 'paid', order_number: 82, total_cents: 1800,
    }],
    printHoldMs: 0,
  });
  try {
    await view.settle(400);
    assert.equal(view.opened.length, 0);
    const btn = [...view.container.querySelectorAll('button')].find((b) => /Erneut drucken/.test(b.textContent ?? ''));
    assert.ok(btn, 'Erneut drucken');
    const { act } = require('react');
    await act(async () => { btn.click(); });
    await view.settle(400);
    assert.equal(view.opened.length, 0);
    assert.match(view.text(), /Kein Zugriff auf den Kassenbon/);
  } finally {
    await view.close();
  }
});
