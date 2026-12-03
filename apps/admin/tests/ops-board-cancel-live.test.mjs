// Live ops boards (Operations.tsx + useLiveOrders): a realtime cancel must drop the ticket from Küche and
// Lieferung before the full reload finishes; unknown INSERT must not prepend a bare row that would crash
// kitchenTicket (order_items.map). Disposable Supabase stub, jsdom, no network.
import { withListOrders } from './list-orders.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const EVIDENCE = process.env.OPS_CANCEL_EVIDENCE_DIR || null;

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
const dir = mkdtempSync(join(tmpdir(), 'ops-board-cancel-'));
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
writeFileSync(join(dir, 'testMain.mjs'), 'export const supabase=new Proxy({},{get:(_,key)=>globalThis.__opsCancelSupabase[key]});\n');
emit(new URL('Operations.tsx', srcRoot));
const { default: Operations } = await import(pathToFileURL(join(dir, 'Operations.mjs')).href);
const { createElement: h } = await import('react');

const TENANT = 'aaaaaaaa-0000-4000-8000-0000000000c1';
const ORDER_K = 'cccccccc-0000-4000-8000-0000000000k1';
const ORDER_D = 'dddddddd-0000-4000-8000-0000000000d1';
const ORDER_KEEP = 'eeeeeeee-0000-4000-8000-0000000000e1';

const BASE = {
  tenant_id: TENANT, created_at: '2026-10-27T12:00:00Z', channel: 'online',
  payment_method: 'cash', payment_status: 'pending', total_cents: 1250, delivery_fee_cents: 0,
  customer_phone: null, customer_email: null, notes: null, pickup_number: null,
  estimated_ready_at: null, payment_alert_decision: null, delivery_seen_at: null,
};

function item(orderId, name = 'Köfte') {
  return {
    id: `item-${orderId}`, order_id: orderId, product_name: name, quantity: 1, options: [],
    line_total_cents: 1250, preparation_note: null,
  };
}

function liveDb(seedOrders, { holdReloadMs = 5000 } = {}) {
  const orders = seedOrders.map(({ order_items: _i, discounts: _d, ...row }) => ({ ...BASE, ...row }));
  const orderItems = seedOrders.flatMap((o) => (o.order_items ?? [item(o.id)]).map((i) => ({ ...i, tenant_id: TENANT })));
  const discounts = [];
  const orderHandlers = [];
  let loadGate = Promise.resolve();
  let releaseLoad = () => {};
  const holdNextLoads = () => {
    loadGate = new Promise((resolve) => { releaseLoad = resolve; });
  };
  const releaseLoads = () => { releaseLoad(); loadGate = Promise.resolve(); releaseLoad = () => {}; };

  const db = {
    from(table) {
      const state = { filters: {}, inFilters: {} };
      const q = {
        select() { return q; },
        eq(col, val) { state.filters[col] = val; return q; },
        order() { return q; },
        limit() { return q; },
        in(col, vals) { state.inFilters[col] = vals; return q; },
        update(payload) {
          if (table === 'orders') {
            for (const row of orders) {
              const idOk = !state.filters.id || row.id === state.filters.id;
              const tenantOk = !state.filters.tenant_id || row.tenant_id === state.filters.tenant_id;
              if (idOk && tenantOk) Object.assign(row, payload);
            }
          }
          return q;
        },
        then(resolve, reject) {
          const run = async () => {
            if (holdReloadMs > 0) await loadGate;
            let data;
            if (table === 'orders') {
              data = orders.filter((row) => !state.filters.tenant_id || row.tenant_id === state.filters.tenant_id);
            } else if (table === 'order_items') {
              data = orderItems.filter((row) => {
                if (state.filters.tenant_id && row.tenant_id !== state.filters.tenant_id) return false;
                if (state.inFilters.order_id && !state.inFilters.order_id.includes(row.order_id)) return false;
                return true;
              });
            } else if (table === 'promotion_redemptions' || table === 'customer_credit_entries') {
              data = discounts;
            } else data = [];
            return { data, error: null };
          };
          return run().then(resolve, reject);
        },
      };
      return q;
    },
    async rpc() { return { data: null, error: null }; },
    channel() {
      const c = {
        on(_type, filter, handler) {
          if (filter?.table === 'orders') orderHandlers.push(handler);
          return c;
        },
        subscribe(cb) { if (typeof cb === 'function') cb('SUBSCRIBED'); return c; },
      };
      return c;
    },
    removeChannel() {},
    auth: { async getSession() { return { data: { session: null } }; } },
    emitOrders(payload) {
      for (const handler of orderHandlers) handler(payload);
    },
    patchOrder(id, patch) {
      const row = orders.find((o) => o.id === id);
      if (row) Object.assign(row, patch);
    },
    orderStatus(id) {
      return orders.find((o) => o.id === id)?.status;
    },
    holdNextLoads,
    releaseLoads,
  };
  return db;
}

async function mount(mode, seedOrders, opts = {}) {
  const { JSDOM } = require('jsdom');
  const win = new JSDOM('<!doctype html><body></body>', {
    url: `https://admin.koefteman.example/${mode}`, pretendToBeVisual: true,
  }).window;
  win.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  const db = liveDb(seedOrders, opts);
  const keys = [
    'window', 'document', 'localStorage', 'sessionStorage', 'navigator', 'HTMLElement', 'Node',
    'IS_REACT_ACT_ENVIRONMENT', '__opsCancelSupabase',
  ];
  const saved = Object.fromEntries(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) {
    const value = key === 'IS_REACT_ACT_ENVIRONMENT' ? true
      : key === '__opsCancelSupabase' ? withListOrders(db)
        : win[key];
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const { act } = require('react');
  const { createRoot } = require('react-dom/client');
  const container = win.document.createElement('div');
  win.document.body.appendChild(container);
  const root = createRoot(container);
  const wait = async (ms) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
  await act(async () => {
    root.render(h(Operations, {
      tenantId: TENANT,
      mode,
      role: mode === 'delivery' ? 'driver' : 'kitchen',
    }));
  });
  await wait(30);
  return {
    db,
    container,
    win,
    text: () => container.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    html: () => container.innerHTML,
    tickets: () => [...container.querySelectorAll(mode === 'delivery' ? 'article.dcard' : 'article.ticket')],
    labels: () => [...container.querySelectorAll(mode === 'delivery' ? 'article.dcard' : 'article.ticket')]
      .map((el) => el.getAttribute('aria-label') ?? ''),
    wait,
    async close() {
      await act(async () => { root.unmount(); });
      for (const [key, desc] of Object.entries(saved)) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete globalThis[key];
      }
      win.close();
    },
  };
}

function saveEvidence(name, html) {
  if (!EVIDENCE) return;
  mkdirSync(EVIDENCE, { recursive: true });
  const doc = `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>${name}</title>
<style>
body{font:16px/1.4 system-ui;background:#111;color:#f5f5f5;padding:1.5rem}
.board,.delivery-list{display:flex;gap:1rem;flex-wrap:wrap}
.ticket,.dcard{background:#1c1c1c;border:1px solid #444;border-radius:12px;padding:1rem;min-width:220px}
.ticket-number,.board-head h1{font-size:1.4rem}
.board-lane{flex:1;min-width:200px}
.board-lane-head{display:flex;justify-content:space-between;margin-bottom:.5rem}
.empty-state{opacity:.6}
</style></head><body><h1>${name}</h1>${html}</body></html>`;
  writeFileSync(join(EVIDENCE, `${name}.html`), doc);
}

test('kitchen: a new order shows Nicht angenommen and accepting moves it to confirmed', async () => {
  const neu = {
    id: ORDER_K, order_number: 42, status: 'new', order_type: 'pickup',
    customer_name: 'Neu Gast', payment_method: 'cash', payment_status: 'pending',
    order_items: [item(ORDER_K)],
  };
  const view = await mount('kitchen', [neu], { holdReloadMs: 0 });
  try {
    assert.match(view.text(), /Nicht angenommen/);
    const accept = [...view.container.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Bestellung annehmen');
    assert.ok(accept, 'Bestellung annehmen');
    await require('react').act(async () => { accept.click(); });
    await view.wait(40);
    assert.equal(view.db.orderStatus(ORDER_K), 'confirmed');
    assert.doesNotMatch(view.text(), /Nicht angenommen/);
    assert.equal(
      [...view.container.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Bestellung annehmen'),
      false,
    );
    assert.match(view.text(), /Nr\. 42/);
  } finally {
    await view.close();
  }
});

test('kitchen: realtime Storno removes the ticket immediately while reload is still held', async () => {
  const keep = {
    id: ORDER_KEEP, order_number: 101, status: 'in_preparation', order_type: 'pickup',
    customer_name: 'Bleibt', order_items: [item(ORDER_KEEP, 'Dürüm')],
  };
  const gone = {
    id: ORDER_K, order_number: 100, status: 'confirmed', order_type: 'pickup',
    customer_name: 'Storno Gast', order_items: [item(ORDER_K)],
  };
  const view = await mount('kitchen', [gone, keep], { holdReloadMs: 5000 });
  try {
    assert.match(view.text(), /Nr\. 100/);
    assert.match(view.text(), /Nr\. 101/);
    assert.ok(view.labels().some((l) => /Nr\. 100/.test(l)));
    saveEvidence('kitchen-before-cancel', view.html());

    view.db.holdNextLoads();
    view.db.patchOrder(ORDER_K, { status: 'cancelled' });
    await view.wait(0);
    await require('react').act(async () => {
      view.db.emitOrders({
        eventType: 'UPDATE',
        new: { id: ORDER_K, status: 'cancelled', order_type: 'pickup', tenant_id: TENANT },
        old: { id: ORDER_K },
      });
    });
    await view.wait(20);

    assert.equal(view.labels().some((l) => /Nr\. 100/.test(l)), false, 'cancelled ticket gone before reload');
    assert.ok(view.labels().some((l) => /Nr\. 101/.test(l)), 'other kitchen ticket stays');
    assert.doesNotMatch(view.text(), /TypeError|Cannot read properties/);
    saveEvidence('kitchen-after-cancel', view.html());
  } finally {
    view.db.releaseLoads();
    await view.close();
  }
});

test('delivery: realtime Storno removes the card immediately while reload is still held', async () => {
  const delivery = {
    id: ORDER_D, order_number: 200, status: 'ready', order_type: 'delivery',
    customer_name: 'Fahrer Gast',
    delivery_address: { address_line1: 'Musterstr. 1', postal_code: '10115', city: 'Berlin' },
    order_items: [item(ORDER_D, 'Menü')],
  };
  const view = await mount('delivery', [delivery], { holdReloadMs: 5000 });
  try {
    assert.match(view.text(), /Nr\. 200|Musterstr/);
    assert.ok(view.tickets().length >= 1);
    saveEvidence('delivery-before-cancel', view.html());

    view.db.holdNextLoads();
    view.db.patchOrder(ORDER_D, { status: 'cancelled' });
    await require('react').act(async () => {
      view.db.emitOrders({
        eventType: 'UPDATE',
        new: { id: ORDER_D, status: 'cancelled', order_type: 'delivery', tenant_id: TENANT },
        old: { id: ORDER_D },
      });
    });
    await view.wait(20);

    assert.equal(view.tickets().length, 0, 'cancelled delivery gone before reload');
    assert.match(view.text(), /Keine Lieferungen|0 offene/);
    saveEvidence('delivery-after-cancel', view.html());
  } finally {
    view.db.releaseLoads();
    await view.close();
  }
});

test('adversarial: unknown INSERT bare row does not crash kitchen (waits for reload)', async () => {
  const existing = {
    id: ORDER_KEEP, order_number: 101, status: 'confirmed', order_type: 'pickup',
    customer_name: 'Bleibt', order_items: [item(ORDER_KEEP, 'Dürüm')],
  };
  const view = await mount('kitchen', [existing], { holdReloadMs: 5000 });
  try {
    assert.ok(view.labels().some((l) => /Nr\. 101/.test(l)));
    view.db.holdNextLoads();
    // Simulate create_counter_order_v1 / online INSERT: realtime payload has no order_items.
    await require('react').act(async () => {
      view.db.emitOrders({
        eventType: 'INSERT',
        new: {
          id: 'ffffffff-0000-4000-8000-0000000000f1',
          status: 'confirmed',
          order_type: 'pickup',
          order_number: 999,
          tenant_id: TENANT,
          customer_name: 'Neu Theke',
        },
        old: null,
      });
    });
    await view.wait(20);
    assert.equal(view.labels().some((l) => /Nr\. 999/.test(l)), false, 'bare INSERT not shown');
    assert.ok(view.labels().some((l) => /Nr\. 101/.test(l)));
    assert.doesNotMatch(view.text(), /TypeError|Cannot read properties of undefined/);
    // Board still renders tickets (map over order_items would have thrown).
    assert.ok(view.container.querySelector('.kitchen-board') || view.container.querySelector('.board'));
    saveEvidence('kitchen-after-bare-insert', view.html());
  } finally {
    view.db.releaseLoads();
    await view.close();
  }
});

// Owner's word 11.11.2026: an order whose online payment the customer aborted must not reach the kitchen. Bestellungen
// lists it without "Bestellung annehmen"; the kitchen board shows no unpaid Stripe/PayPal order, also an accepted one.
test('aborted online payment: Bestellungen offers no accept, the kitchen board shows it only once paid', async () => {
  const aborted = {
    id: ORDER_K, order_number: 300, status: 'new', order_type: 'pickup',
    customer_name: 'Abbruch Gast', payment_method: 'stripe', payment_status: 'pending', order_items: [item(ORDER_K)],
  };
  const acceptedUnpaid = {
    id: ORDER_KEEP, order_number: 301, status: 'confirmed', order_type: 'pickup',
    customer_name: 'Fehlgeschlagen', payment_method: 'paypal', payment_status: 'failed', order_items: [item(ORDER_KEEP)],
  };
  const orders = await mount('orders', [aborted], { holdReloadMs: 0 });
  try {
    assert.match(orders.text(), /Nr\. 300/);
    assert.equal([...orders.container.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Bestellung annehmen'), false);
    assert.match(orders.text(), /Online-Zahlung nicht abgeschlossen/);
  } finally {
    await orders.close();
  }
  const kitchen = await mount('kitchen', [aborted, acceptedUnpaid], { holdReloadMs: 0 });
  try {
    assert.equal(kitchen.tickets().length, 0, 'no unpaid online order on the kitchen board');
    kitchen.db.patchOrder(ORDER_K, { payment_status: 'paid' });
    await require('react').act(async () => {
      kitchen.db.emitOrders({ eventType: 'UPDATE', new: { id: ORDER_K, payment_status: 'paid' }, old: { id: ORDER_K } });
    });
    await kitchen.wait(40);
    assert.deepEqual(kitchen.labels().map((l) => /Nr\. 300/.test(l)), [true], 'paid later: on the board, the failed one still not');
    assert.match(kitchen.text(), /Nicht angenommen/);
  } finally {
    await kitchen.close();
  }
});
