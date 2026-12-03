// "Bar kassiert?" (Operations.tsx): finishing a cash order whose payment is still open asks first, for every role that
// finishes orders (kitchen and driver too). Yes confirms the payment and finishes the order in one step
// (complete_with_cash_v1); a refused call keeps the order open and shows the error; no finishes it with the payment
// open. The question follows the live order. jsdom, Supabase stub, no network.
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
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  for (const [from, to] of Object.entries(imports)) js = js.replaceAll(`from '${from}'`, `from '${to}'`);
  return dataUrl(js);
};
const vatUrl = compile(new URL('../../../packages/orders/src/vat.ts', import.meta.url));
const optionsUrl = compile(new URL('../../../packages/orders/src/options.ts', import.meta.url));
const menusUrl = compile(new URL('../../../packages/orders/src/menus.ts', import.meta.url), { './options': optionsUrl });

const require = createRequire(new URL('../package.json', import.meta.url));
const srcRoot = new URL('../src/', import.meta.url);
const dir = mkdtempSync(join(tmpdir(), 'cash-ask-'));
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
writeFileSync(join(dir, 'testMain.mjs'), 'export const supabase=new Proxy({},{get:(_,key)=>globalThis.__cashAskSupabase[key]});\n');
emit(new URL('Operations.tsx', srcRoot));
const { default: Operations } = await import(pathToFileURL(join(dir, 'Operations.mjs')).href);
const { createElement: h } = await import('react');

const TENANT = 'aaaaaaaa-0000-4000-8000-0000000000f1';
const ORDER = 'ffffffff-0000-4000-8000-0000000000f1';

// Order 34646 in short: an online cash pickup over 21,50 €, ready, payment still open.
const BASE = {
  id: ORDER, tenant_id: TENANT, order_number: 34646, created_at: '2026-11-02T12:00:00Z', status: 'ready',
  order_type: 'pickup', channel: 'online', payment_method: 'cash', payment_status: 'pending', total_cents: 2150,
  delivery_fee_cents: 0, customer_name: 'Gast', customer_phone: null, customer_email: null, delivery_address: null,
  notes: null, pickup_number: null, estimated_ready_at: null, payment_alert_decision: null, delivery_seen_at: null,
};

// Records every orders update and RPC in order. complete_with_cash_v1 applies the DB's rule (open cash payment at the
// completion step) and can be refused.
function stubDb(seed, { rpcError = null } = {}) {
  const orders = [{ ...BASE, ...seed }];
  const updates = [];
  const rpcs = [];
  const settles = [];
  return {
    orders, updates, rpcs, settles,
    from(table) {
      const state = { filters: {}, payload: null };
      const q = {
        select() { return q; },
        eq(col, val) { state.filters[col] = val; return q; },
        in() { return q; },
        order() { return q; },
        limit() { return q; },
        maybeSingle() { return q; },
        update(payload) { state.payload = payload; return q; },
        then(resolve, reject) {
          const run = async () => {
            if (table === 'orders' && state.payload) {
              updates.push({ ...state.payload, updated_at: undefined });
              const hit = orders.filter((row) => row.id === state.filters.id
                && (!state.filters.payment_status || row.payment_status === state.filters.payment_status));
              for (const row of hit) Object.assign(row, state.payload);
              return { data: hit.map((row) => ({ id: row.id })), error: null };
            }
            if (table === 'orders') return { data: orders.map((row) => ({ ...row })), error: null };
            if (table === 'order_items') {
              return { data: orders.map((row) => ({ id: `item-${row.id}`, order_id: row.id, tenant_id: TENANT, product_name: 'Köfte', quantity: 1, options: [], line_total_cents: row.total_cents, preparation_note: null })), error: null };
            }
            return { data: [], error: null };
          };
          return run().then(resolve, reject);
        },
      };
      return q;
    },
    async rpc(name, args = {}) {
      rpcs.push(name);
      if (name === 'complete_with_cash_v1') {
        if (rpcError) return { data: null, error: { message: rpcError } };
        const row = orders.find((o) => o.id === args.p_order_id);
        const next = row.order_type === 'pickup' && row.status === 'ready' ? 'picked_up'
          : row.order_type === 'delivery' && row.status === 'picked_up' ? 'delivered' : null;
        if (args.p_source !== 'admin_ui' || row.payment_method !== 'cash' || row.payment_status !== 'pending' || !next) {
          return { data: null, error: { message: 'Only an open cash payment can be confirmed when the order is handed over or delivered' } };
        }
        Object.assign(row, { payment_status: 'paid', status: next });
        return { data: { orderId: row.id, status: next, paymentStatus: 'paid' }, error: null };
      }
      if (name === 'settle_kiosk_order_v1') {
        settles.push(args);
        const row = orders.find((o) => o.id === args.p_order_id);
        Object.assign(row, { payment_method: args.p_payment_method, payment_status: 'paid' });
        return { data: { orderId: row.id, status: row.status, paymentMethod: row.payment_method, changed: true }, error: null };
      }
      if (name === 'order_receipt_v1') return { data: { enabled: true, receipts: [{ kind: 'sale', status: 'issued', externalId: '1', receiptUrl: 'https://x' }] }, error: null };
      if (name === 'request_order_print_v1' || name === 'order_print_job_v1') {
        const job = { id: `job-${args.p_order_id ?? args.p_job_id}`, status: 'printed', lastErrorCode: null, lastError: null, fallbackAt: null };
        return { data: { status: 'printed', queued: false, job }, error: null };
      }
      return { data: null, error: null };
    },
    channel() { const c = { on: () => c, subscribe: () => c }; return c; },
    removeChannel() {},
    auth: { async getSession() { return { data: { session: null } }; } },
  };
}

async function mount(mode, role, seed = {}, dbOpts = {}) {
  const { JSDOM } = require('jsdom');
  const win = new JSDOM('<!doctype html><body></body>', { url: `https://admin.koefteman.example/${mode}`, pretendToBeVisual: true }).window;
  win.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  const db = stubDb(seed, dbOpts);
  const keys = ['window', 'document', 'localStorage', 'sessionStorage', 'navigator', 'HTMLElement', 'Node', 'IS_REACT_ACT_ENVIRONMENT', '__cashAskSupabase'];
  const saved = Object.fromEntries(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) {
    const value = key === 'IS_REACT_ACT_ENVIRONMENT' ? true : key === '__cashAskSupabase' ? withListOrders(db) : win[key];
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const { act } = require('react');
  const { createRoot } = require('react-dom/client');
  const container = win.document.createElement('div');
  win.document.body.appendChild(container);
  const root = createRoot(container);
  const wait = async (ms) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
  await act(async () => { root.render(h(Operations, { tenantId: TENANT, mode, role, focusOrder: { id: ORDER } })); });
  await wait(30);
  const buttons = () => [...container.querySelectorAll('button')];
  const click = async (label) => {
    const btn = buttons().find((b) => label.test(b.textContent ?? ''));
    assert.ok(btn, `button ${label} in: ${buttons().map((b) => b.textContent).join(' | ')}`);
    await act(async () => { btn.click(); });
    await wait(60);
  };
  return {
    db, click, wait, document: win.document,
    // Another device changed the order: the board reloads on focus, as it does on realtime and the poll.
    async reload() { await act(async () => { win.dispatchEvent(new win.Event('focus')); }); await wait(60); },
    dialog: () => container.querySelector('.cash-ask'),
    text: () => container.textContent ?? '',
    has: (label) => buttons().some((b) => label.test(b.textContent ?? '')),
    async close() {
      await wait(50);
      await act(async () => root.unmount());
      for (const [key, desc] of Object.entries(saved)) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete globalThis[key];
      }
      win.close();
    },
  };
}

const statusUpdates = (db) => db.updates.filter((u) => 'status' in u).map((u) => u.status);
const paymentUpdates = (db) => db.updates.filter((u) => 'payment_status' in u).map((u) => u.payment_status);

test('Bestellungen: "Als abgeholt markieren" on an open cash order asks first and changes nothing yet', async () => {
  const view = await mount('orders', 'cashier');
  try {
    await view.click(/Als abgeholt markieren/);
    const dialog = view.dialog();
    assert.ok(dialog, 'Bar kassiert? dialog');
    assert.match(dialog.textContent, /Bar kassiert\? 21,50 €/);
    assert.ok(view.has(/Ja, bar kassiert/) && view.has(/Nein, noch offen/));
    assert.deepEqual(view.db.updates, []);
  } finally { await view.close(); }
});

const completions = (db) => db.rpcs.filter((name) => name === 'complete_with_cash_v1').length;

test('"Ja, bar kassiert" confirms the payment and marks it picked up in one step, with receipt and till print', async () => {
  const view = await mount('orders', 'staff');
  try {
    await view.click(/Als abgeholt markieren/);
    await view.click(/Ja, bar kassiert/);
    assert.equal(completions(view.db), 1);
    assert.deepEqual(view.db.updates, [], 'no separate payment or status update');
    assert.equal(view.db.orders[0].payment_status, 'paid');
    assert.equal(view.db.orders[0].status, 'picked_up');
    assert.equal(view.dialog(), null);
    assert.ok(view.db.rpcs.includes('request_order_print_v1'), view.db.rpcs.join(','));
  } finally { await view.close(); }
});

test('a refused "Ja" keeps the order open and shows the error in the dialog', async () => {
  const view = await mount('orders', 'owner', {}, { rpcError: 'tenant is suspended: read-only' });
  try {
    await view.click(/Als abgeholt markieren/);
    await view.click(/Ja, bar kassiert/);
    assert.deepEqual(view.db.updates, []);
    assert.equal(view.db.orders[0].status, 'ready');
    assert.equal(view.db.orders[0].payment_status, 'pending');
    assert.match(view.dialog()?.textContent ?? '', /tenant is suspended: read-only/);
    assert.equal(view.db.rpcs.includes('request_order_print_v1'), false);
  } finally { await view.close(); }
});

test('"Nein, noch offen" marks it picked up and leaves the payment open, as before', async () => {
  const view = await mount('orders', 'cashier');
  try {
    await view.click(/Als abgeholt markieren/);
    await view.click(/Nein, noch offen/);
    assert.equal(completions(view.db), 0);
    assert.deepEqual(paymentUpdates(view.db), []);
    assert.deepEqual(statusUpdates(view.db), ['picked_up']);
    assert.equal(view.db.orders[0].payment_status, 'pending');
  } finally { await view.close(); }
});

test('paid, card and online orders are marked picked up without the question', async () => {
  for (const seed of [{ payment_status: 'paid' }, { payment_method: 'card' }, { payment_method: 'stripe', payment_status: 'authorized' }]) {
    const view = await mount('orders', 'cashier', seed);
    try {
      await view.click(/Als abgeholt markieren/);
      assert.equal(view.dialog(), null, JSON.stringify(seed));
      assert.deepEqual(statusUpdates(view.db), ['picked_up'], JSON.stringify(seed));
      assert.deepEqual(paymentUpdates(view.db), [], JSON.stringify(seed));
      assert.equal(completions(view.db), 0, JSON.stringify(seed));
    } finally { await view.close(); }
  }
});

test('paid on another device while the question is open: no question any more, the order is picked up as asked', async () => {
  const view = await mount('orders', 'owner');
  try {
    await view.click(/Als abgeholt markieren/);
    assert.ok(view.dialog());
    view.db.orders[0].payment_status = 'paid';
    await view.reload();
    assert.equal(view.dialog(), null);
    assert.deepEqual(statusUpdates(view.db), ['picked_up']);
    assert.equal(completions(view.db), 0);
  } finally { await view.close(); }
});

test('picked up on another device while the question is open: the question closes and nothing is sent', async () => {
  const view = await mount('orders', 'owner');
  try {
    await view.click(/Als abgeholt markieren/);
    view.db.orders[0].status = 'picked_up';
    await view.reload();
    assert.equal(view.dialog(), null);
    assert.deepEqual(view.db.updates, []);
    assert.equal(completions(view.db), 0);
  } finally { await view.close(); }
});

test('Küche, kitchen role: the same question without prices; "Ja" confirms and hands over, no print on the kitchen device', async () => {
  const view = await mount('kitchen', 'kitchen');
  try {
    await view.click(/^Abgeholt$/);
    const dialog = view.dialog();
    assert.ok(dialog, 'Bar kassiert? dialog');
    assert.match(dialog.textContent, /Bar kassiert\?/);
    assert.doesNotMatch(dialog.textContent, /21,50/, 'no prices on the kitchen board');
    await view.click(/Ja, bar kassiert/);
    assert.equal(completions(view.db), 1);
    assert.deepEqual(view.db.updates, []);
    assert.equal(view.db.orders[0].status, 'picked_up');
    assert.equal(view.db.orders[0].payment_status, 'paid');
    assert.equal(view.db.rpcs.includes('request_order_print_v1'), false);
  } finally { await view.close(); }
});

test('Küche, kitchen role: a refused "Ja" shows the error and does not hand over', async () => {
  const view = await mount('kitchen', 'kitchen', {}, { rpcError: 'order not found' });
  try {
    await view.click(/^Abgeholt$/);
    await view.click(/Ja, bar kassiert/);
    assert.match(view.dialog()?.textContent ?? '', /order not found/);
    assert.deepEqual(view.db.updates, []);
    assert.equal(view.db.orders[0].status, 'ready');
  } finally { await view.close(); }
});

test('Küche, kitchen role: "Nein, noch offen" hands over with the payment open', async () => {
  const view = await mount('kitchen', 'kitchen');
  try {
    await view.click(/^Abgeholt$/);
    await view.click(/Nein, noch offen/);
    assert.deepEqual(statusUpdates(view.db), ['picked_up']);
    assert.deepEqual(paymentUpdates(view.db), []);
    assert.equal(completions(view.db), 0);
  } finally { await view.close(); }
});

test('Küche: an unpaid phone order, cash or card, has no "Abgeholt" and no "Bar kassiert?", only "An der Theke kassieren"', async () => {
  for (const payment_method of ['cash', 'card']) {
    const view = await mount('kitchen', 'kitchen', { channel: 'phone', payment_method });
    try {
      assert.equal(view.has(/^Abgeholt$/), false, payment_method);
      assert.equal(view.dialog(), null);
      assert.equal(view.text().includes('An der Theke kassieren'), true, payment_method);
      assert.deepEqual(view.db.updates, []);
      assert.equal(completions(view.db), 0);
    } finally { await view.close(); }
  }
});

test('Küche: a phone order paid at the Theke gets "Abgeholt" back and no hint', async () => {
  const view = await mount('kitchen', 'kitchen', { channel: 'phone', payment_status: 'paid' });
  try {
    assert.equal(view.text().includes('An der Theke kassieren'), false);
    await view.click(/^Abgeholt$/);
    assert.equal(view.dialog(), null);
    assert.deepEqual(statusUpdates(view.db), ['picked_up']);
  } finally { await view.close(); }
});

test('Lieferung, driver: "Als geliefert markieren" asks; "Ja" confirms the cash and delivers in one step', async () => {
  const view = await mount('delivery', 'driver', { order_type: 'delivery', status: 'picked_up' });
  try {
    await view.click(/^Unterwegs/);
    await view.click(/Als geliefert markieren/);
    assert.match(view.dialog()?.textContent ?? '', /Bar kassiert\?/);
    await view.click(/Ja, bar kassiert/);
    assert.equal(completions(view.db), 1);
    assert.deepEqual(view.db.updates, []);
    assert.equal(view.db.orders[0].status, 'delivered');
    assert.equal(view.db.orders[0].payment_status, 'paid');
    assert.equal(view.db.rpcs.includes('request_order_print_v1'), false);
  } finally { await view.close(); }
});

test('Lieferung, driver: "Lieferung übernehmen" (on its way) does not ask', async () => {
  const view = await mount('delivery', 'driver', { order_type: 'delivery', status: 'ready' });
  try {
    await view.click(/Lieferung übernehmen/);
    assert.equal(view.dialog(), null);
    assert.deepEqual(statusUpdates(view.db), ['picked_up']);
  } finally { await view.close(); }
});

// "Karte kassiert" of an open kiosk order (docs/KIOSK.md, bug of 30.11.2026): the total goes to the Theke's Solo; the
// order is not paid on this page's word, only once SumUp confirmed the payment.
test('Bestellungen: "Karte kassiert" on an open kiosk order sends the total to the Theke\'s Solo and pays nothing before SumUp confirms', async () => {
  const calls = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input); const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    const answer = url === '/api/sumup/theke-status' ? { readerReady: true } : { idempotencyKey: body?.idempotencyKey, status: 'pending', amountCents: 2150, bound: true };
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const view = await mount('orders', 'cashier', { channel: 'kiosk', status: 'new', payment_method: 'card', payment_status: 'pending' });
  view.db.auth.getSession = async () => ({ data: { session: { access_token: 'jwt' } } });
  try {
    await view.click(/Karte kassiert/);
    const start = calls.find((c) => c.url === '/api/sumup/checkout');
    assert.ok(start, 'the amount goes to the Solo: ' + JSON.stringify(calls.map((c) => c.url)));
    assert.equal(start.body.amountCents, 2150);
    assert.match(view.text(), /Warte auf Karte am Solo/);
    assert.ok(!view.db.rpcs.includes('settle_kiosk_order_v1'), 'not paid while the Solo waits');
    assert.deepEqual(paymentUpdates(view.db), [], 'no direct payment update');
  } finally { await view.close(); globalThis.fetch = prevFetch; }
});

// "Karte kassiert" of an open online order paid by card (owner's decision 01.12.2026): the same Solo flow as a kiosk order;
// phone orders keep the manual "Kartenzahlung bestätigen".
function soloFetch(status) {
  const calls = [];
  const prev = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input); const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    const answer = url === '/api/sumup/theke-status' ? { readerReady: true } : { idempotencyKey: body?.idempotencyKey, status: status(url), amountCents: 2150, bound: true };
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, restore: () => { globalThis.fetch = prev; } };
}

test('Bestellungen: "Karte kassiert" on an open online card order goes to the Theke\'s Solo and pays only after SumUp confirms', async () => {
  let sumup = 'pending';
  const solo = soloFetch(() => sumup);
  const view = await mount('orders', 'cashier', { channel: 'online', status: 'confirmed', payment_method: 'card', payment_status: 'pending' });
  view.db.auth.getSession = async () => ({ data: { session: { access_token: 'jwt' } } });
  try {
    assert.ok(!view.has(/Kartenzahlung bestätigen/), 'no manual confirmation for an online card order');
    await view.click(/Karte kassiert/);
    const start = solo.calls.find((c) => c.url === '/api/sumup/checkout');
    assert.ok(start, 'the amount goes to the Solo: ' + JSON.stringify(solo.calls.map((c) => c.url)));
    assert.equal(start.body.amountCents, 2150);
    assert.match(view.text(), /Warte auf Karte am Solo/);
    assert.deepEqual(view.db.settles, [], 'not paid while the Solo waits');
    await view.reload();
    const storno = view.document.querySelectorAll('button');
    assert.ok([...storno].find((b) => /Stornieren/.test(b.textContent ?? ''))?.disabled, 'no Storno while the card payment is open');
    sumup = 'successful';
    await view.wait(2200);
    assert.equal(view.db.settles.length, 1, 'booked once SumUp confirmed');
    assert.equal(view.db.settles[0].p_payment_method, 'card');
    assert.equal(view.db.settles[0].p_sumup_idempotency_key, start.body.idempotencyKey);
    assert.equal(view.db.orders[0].payment_status, 'paid');
    assert.deepEqual(paymentUpdates(view.db), [], 'no direct payment update');
  } finally { await view.close(); solo.restore(); }
});

test('Bestellungen: declined at the Solo leaves an online card order open', async () => {
  const solo = soloFetch((url) => url === '/api/sumup/checkout' ? 'pending' : 'failed');
  const view = await mount('orders', 'cashier', { channel: 'online', status: 'confirmed', payment_method: 'card', payment_status: 'pending' });
  view.db.auth.getSession = async () => ({ data: { session: { access_token: 'jwt' } } });
  try {
    await view.click(/Karte kassiert/);
    assert.ok(solo.calls.some((c) => c.url === '/api/sumup/checkout'), 'the amount went to the Solo');
    assert.match(view.document.body.textContent, /Nicht gebucht, die Bestellung bleibt offen/);
    assert.deepEqual(view.db.settles, []);
    assert.deepEqual(paymentUpdates(view.db), []);
    assert.equal(view.db.orders[0].payment_status, 'pending');
  } finally { await view.close(); solo.restore(); }
});

test('Bestellungen: a phone card order keeps the manual "Kartenzahlung bestätigen"; online cash keeps "Barzahlung bestätigen"', async () => {
  const phone = await mount('orders', 'cashier', { channel: 'phone', status: 'confirmed', payment_method: 'card', payment_status: 'pending' });
  try {
    assert.ok(!phone.has(/Karte kassiert/));
    await phone.click(/Kartenzahlung bestätigen/);
    assert.deepEqual(paymentUpdates(phone.db), ['paid']);
    assert.deepEqual(phone.db.settles, []);
  } finally { await phone.close(); }
  const cash = await mount('orders', 'cashier', { channel: 'online', status: 'confirmed', payment_method: 'cash', payment_status: 'pending' });
  try {
    assert.ok(!cash.has(/Karte kassiert/));
    await cash.click(/Barzahlung bestätigen/);
    assert.deepEqual(paymentUpdates(cash.db), ['paid']);
  } finally { await cash.close(); }
});
