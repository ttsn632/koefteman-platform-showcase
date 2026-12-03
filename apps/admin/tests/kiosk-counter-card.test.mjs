// "Karte" for an open kiosk order at the counter (docs/KIOSK.md, migration 202612010901_kiosk_counter_card_solo.sql).
// Bug of 30.11.2026: "Karte" on a kiosk order "An der Kasse bezahlen" opened no SumUp Solo dialog and paid the order at
// once. Now the total goes to the Theke's Solo like a Theke sale, and the order is paid (settle_kiosk_order_v1 with the
// checkout's key) only once SumUp confirmed exactly that amount; declined or cancelled leaves it open. Without a ready Solo
// the Theke's manual "Karte bezahlt" stays. Rules and the Theke's strip in jsdom ("Karte kassiert" in Bestellungen:
// cash-ask-on-complete.test.mjs).
// Mocked Supabase and Worker; synthetic data only, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { loadModule } from './load-module.mjs';

const require = createRequire(new URL('../package.json', import.meta.url));
const M = await loadModule('../src/kioskCounterCard.ts');
const OpenOrders = (await loadModule('../src/KioskOpenOrders.tsx')).default;
const Sheet = (await loadModule('../src/KioskCardSheet.tsx')).default;

const TENANT = 'aaaaaaaa-0000-4000-8000-00000000000a';
const ORDER = { id: 'o-58', order_number: 58, total_cents: 1165, created_at: '2026-11-30T23:20:00Z' };
const ok = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

test('rules: book only a successful payment of exactly the total; declined/cancelled never; unclear after 2 minutes', () => {
  assert.equal(M.kioskCardStep({ status: 'successful', amountCents: 1165 }, 1165, 1000), 'book');
  assert.equal(M.kioskCardStep({ status: 'successful', amountCents: 1100 }, 1165, 1000), 'mismatch');
  for (const status of ['failed', 'cancelled', 'timeout']) assert.equal(M.kioskCardStep({ status }, 1165, 1000), 'declined', status);
  assert.equal(M.kioskCardStep({ status: 'pending' }, 1165, 1000), 'waiting');
  assert.equal(M.kioskCardStep(null, 1165, 1000), 'waiting', 'no answer is no payment');
  assert.equal(M.kioskCardStep({ status: 'pending' }, 1165, M.KIOSK_CARD_UNCLEAR_MS), 'unclear');
  assert.equal(M.KIOSK_CARD_UNCLEAR_MS, 120_000);
  assert.match(M.kioskSettleMessage({ hint: 'kiosk_card_needs_solo' }), /Solo/);
  assert.match(M.kioskSettleMessage({ hint: 'amount_mismatch' }), /Nicht gebucht/);
  assert.equal(M.kioskSettleMessage({ message: 'x' }), 'x');
});

// The Worker's Theke routes (docs/SUMUP.md) as a script: theke-status, checkout, status answers in order, cancel.
function workerScript({ readerReady = true, answers = [], start = { status: 'pending', amountCents: 1165, bound: true }, cancel = { status: 'cancelled' } } = {}) {
  const calls = [];
  let i = 0;
  const fetch = async (input, init = {}) => {
    const url = String(input); const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    if (url === '/api/sumup/theke-status') return ok({ readerReady });
    if (url === '/api/sumup/checkout') return typeof start === 'function' ? start(body) : ok({ idempotencyKey: body.idempotencyKey, ...start });
    if (url === '/api/sumup/checkout/status') { const a = answers[Math.min(i++, answers.length - 1)] ?? { status: 'pending' }; return ok({ idempotencyKey: body.idempotencyKey, ...a }); }
    if (url === '/api/sumup/checkout/cancel') { answers.splice(0, answers.length, cancel); i = 0; return ok({ idempotencyKey: body.idempotencyKey, ...cancel }); }
    return ok({});
  };
  return { fetch, calls };
}

function stubDb({ open = [ORDER], settleError = null, settleResult = null } = {}) {
  const rpcs = [];
  const db = {
    rpcs,
    from(table) {
      const q = { select() { return q; }, eq() { return q; }, in() { return q; }, order() { return Promise.resolve({ data: table === 'orders' ? open.slice() : [], error: null }); },
        maybeSingle() { return Promise.resolve({ data: null, error: null }); }, single() { return Promise.resolve({ data: null, error: null }); } };
      return q;
    },
    async rpc(name, args) {
      rpcs.push([name, args]);
      if (name === 'settle_kiosk_order_v1') {
        if (settleError) return { data: null, error: settleError };
        if (settleResult) return { data: settleResult, error: null };
        open = open.filter(o => o.id !== args.p_order_id);
        return { data: { status: 'confirmed', paymentMethod: args.p_payment_method, changed: true }, error: null };
      }
      return { data: null, error: null };
    },
    auth: { async getSession() { return { data: { session: { access_token: 'jwt' } } }; } },
  };
  return db;
}

async function mount(Component, props, worker, before = () => {}) {
  const { JSDOM } = require('jsdom');
  const win = new JSDOM('<!doctype html><body><div id="root"></div></body>', { url: 'https://admin.koefteman.example/theke', pretendToBeVisual: true }).window;
  const keys = ['window', 'document', 'localStorage', 'sessionStorage', 'navigator', 'HTMLElement', 'Node', 'IS_REACT_ACT_ENVIRONMENT'];
  const saved = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) Object.defineProperty(globalThis, key, { value: key === 'IS_REACT_ACT_ENVIRONMENT' ? true : win[key], configurable: true, writable: true });
  const prevFetch = globalThis.fetch;
  globalThis.fetch = worker.fetch;
  before();
  const React = require('react'); const { createRoot } = require('react-dom/client');
  const root = createRoot(win.document.getElementById('root'));
  const wait = (ms = 20) => React.act(() => new Promise(resolve => setTimeout(resolve, ms)));
  await React.act(async () => { root.render(React.createElement(Component, props)); });
  await wait(); await wait();
  const buttons = () => [...win.document.querySelectorAll('button')];
  const button = text => buttons().find(b => b.textContent.trim() === text) ?? buttons().find(b => b.textContent.includes(text));
  const click = async el => { assert.ok(el, `button in: ${buttons().map(b => b.textContent).join(' | ')}`); await React.act(async () => { el.dispatchEvent(new win.MouseEvent('click', { bubbles: true })); }); await wait(); };
  return { win, wait, button, click, text: () => win.document.body.textContent,
    async done() { await React.act(async () => root.unmount()); globalThis.fetch = prevFetch; for (const [key, desc] of Object.entries(saved)) { if (desc) Object.defineProperty(globalThis, key, desc); else delete globalThis[key]; } win.close(); } };
}
const settles = db => db.rpcs.filter(r => r[0] === 'settle_kiosk_order_v1');

test('Theke: "Karte" on an open kiosk order sends its total to the Theke\'s Solo and pays it only after SumUp confirmed it (the bug of 30.11.2026)', async () => {
  const db = stubDb();
  const worker = workerScript({ answers: [{ status: 'pending' }, { status: 'pending' }, { status: 'successful', amountCents: 1165 }] });
  const c = await mount(OpenOrders, { db, tenantId: TENANT }, worker);
  try {
    await c.click(c.button('Karte'));
    const start = worker.calls.find(w => w.url === '/api/sumup/checkout');
    assert.ok(start, 'the amount goes to the Solo');
    assert.equal(start.body.amountCents, 1165);
    assert.equal(start.body.tenantId, TENANT);
    assert.match(start.body.idempotencyKey, /^[0-9a-f-]{36}$/);
    assert.ok(c.text().includes('Warte auf Karte am Solo'), c.text());
    assert.equal(settles(db).length, 0, 'nothing paid while the Solo waits');
    assert.ok(c.button('Bar').disabled, '"Bar" waits while the card payment is open');
    // The status poll (every 2 s) reaches "successful".
    for (let n = 0; n < 4 && !settles(db).length; n++) await c.wait(2100);
    assert.deepEqual(settles(db)[0][1], { p_tenant_id: TENANT, p_order_id: 'o-58', p_payment_method: 'card', p_source: 'admin_ui',
      p_sumup_idempotency_key: start.body.idempotencyKey });
    await c.wait(50);
    assert.ok(!c.text().includes('Nr. 58'), 'paid and gone from the strip: ' + c.text());
    assert.equal(M.readKioskCardHeld(TENANT, 'o-58'), null, 'attempt released');
  } finally { await c.done(); }
});

test('Theke: declined at the Solo books nothing; the order stays open and "Bar" works again', async () => {
  const db = stubDb();
  const worker = workerScript({ answers: [{ status: 'failed' }] });
  const c = await mount(Sheet, { db, tenantId: TENANT, order: ORDER, onClose() {}, onPaid() { throw new Error('paid'); }, pollMs: 10 }, worker);
  try {
    await c.wait(60);
    assert.ok(c.text().includes('Nicht gebucht, die Bestellung bleibt offen'), c.text());
    assert.equal(settles(db).length, 0);
    assert.equal(M.readKioskCardHeld(TENANT, 'o-58'), null, 'a declined attempt does not block cash');
    assert.ok(c.button('Erneut an Solo'));
  } finally { await c.done(); }
});

test('Theke: "Zahlung abbrechen" cancels at the Solo; nothing booked', async () => {
  const db = stubDb();
  const worker = workerScript({ answers: [{ status: 'pending' }] });
  const c = await mount(Sheet, { db, tenantId: TENANT, order: ORDER, onClose() {}, onPaid() { throw new Error('paid'); }, pollMs: 30 }, worker);
  try {
    await c.click(c.button('Zahlung abbrechen'));
    await c.wait(80);
    assert.ok(worker.calls.some(w => w.url === '/api/sumup/checkout/cancel'), 'cancel sent to the Solo');
    assert.ok(c.text().includes('Nicht gebucht'), c.text());
    assert.equal(settles(db).length, 0);
  } finally { await c.done(); }
});

test('Theke: no answer for 2 minutes is "unklar": never booked, the attempt is kept until checked on the Solo', async () => {
  const db = stubDb();
  const worker = workerScript({ answers: [{ status: 'pending' }] });
  let closed = false;
  const c = await mount(Sheet, { db, tenantId: TENANT, order: ORDER, onClose() { closed = true; }, onPaid() { throw new Error('paid'); }, pollMs: 10, unclearMs: 40 }, worker);
  try {
    await c.wait(120);
    assert.ok(c.text().includes('Status unklar'), c.text());
    assert.equal(settles(db).length, 0);
    assert.ok(M.readKioskCardHeld(TENANT, 'o-58'), 'kept: "Karte" again asks the same checkout');
    await c.click(c.button('Nicht bezahlt (am Solo geprüft)'));
    assert.ok(closed && M.readKioskCardHeld(TENANT, 'o-58') === null);
  } finally { await c.done(); }
});

test('Theke: paid at the Solo with another amount is never booked', async () => {
  const db = stubDb();
  const worker = workerScript({ answers: [{ status: 'successful', amountCents: 1000 }] });
  const c = await mount(Sheet, { db, tenantId: TENANT, order: ORDER, onClose() {}, onPaid() { throw new Error('paid'); }, pollMs: 10 }, worker);
  try {
    await c.wait(60);
    assert.ok(c.text().includes('passt nicht zur Bestellung'), c.text());
    assert.equal(settles(db).length, 0);
  } finally { await c.done(); }
});

test('Theke: a reload resumes the open attempt: the same key is asked again, no second checkout on the Solo', async () => {
  const db = stubDb();
  const worker = workerScript({ answers: [{ status: 'successful', amountCents: 1165 }] });
  const key = 'bbbbbbbb-0000-4000-8000-0000000000b9';
  let paid = null;
  const c = await mount(Sheet, { db, tenantId: TENANT, order: ORDER, onClose() {}, onPaid(r) { paid = r; }, pollMs: 10 }, worker,
    () => M.writeKioskCardHeld(TENANT, { key, orderId: 'o-58', amountCents: 1165, startedAt: Date.now() }));
  try {
    await c.wait(60);
    assert.ok(!worker.calls.some(w => w.url === '/api/sumup/checkout'), 'no second checkout');
    assert.equal(worker.calls.find(w => w.url === '/api/sumup/checkout/status')?.body.idempotencyKey, key);
    assert.equal(settles(db)[0][1].p_sumup_idempotency_key, key);
    assert.equal(paid?.paymentMethod, 'card');
  } finally { await c.done(); }
});

test('Theke: without a ready Solo "Karte" is the manual flow ("Karte bezahlt", as for a Theke sale)', async () => {
  const db = stubDb();
  const worker = workerScript({ readerReady: false });
  let paid = null;
  const c = await mount(Sheet, { db, tenantId: TENANT, order: ORDER, onClose() {}, onPaid(r) { paid = r; } }, worker);
  try {
    assert.ok(c.text().includes('am Kartenterminal eintippen'), c.text());
    assert.ok(!worker.calls.some(w => w.url === '/api/sumup/checkout'), 'no Solo checkout');
    await c.click(c.button('Karte bezahlt'));
    assert.deepEqual(settles(db)[0][1], { p_tenant_id: TENANT, p_order_id: 'o-58', p_payment_method: 'card', p_source: 'admin_ui' });
    assert.equal(paid?.paymentMethod, 'card');
  } finally { await c.done(); }
});

test('Theke: the database refusing a card payment without the Solo is shown, nothing paid', async () => {
  const db = stubDb({ settleError: { message: 'x', hint: 'kiosk_card_needs_solo' } });
  const worker = workerScript({ readerReady: false });
  const c = await mount(Sheet, { db, tenantId: TENANT, order: ORDER, onClose() {}, onPaid() { throw new Error('paid'); } }, worker);
  try {
    await c.click(c.button('Karte bezahlt'));
    assert.ok(c.text().includes('Karte geht nur über das Solo der Theke'), c.text());
  } finally { await c.done(); }
});

test('Sheet: the order was already paid with another Solo payment (another device) while this card was charged: refund hint, not paid', async () => {
  const db = stubDb({ settleResult: { status: 'confirmed', paymentMethod: 'card', changed: false, bound: false } });
  const worker = workerScript({ answers: [{ status: 'successful', amountCents: 1165 }] });
  let paid = 0;
  const c = await mount(Sheet, { db, tenantId: TENANT, order: ORDER, onClose() {}, onPaid() { paid++; }, pollMs: 10 }, worker);
  try {
    await c.wait(60);
    assert.equal(settles(db).length, 1);
    assert.ok(settles(db)[0][1].p_sumup_idempotency_key, 'booked with the checkout key');
    assert.equal(paid, 0, 'not treated as paid');
    assert.ok(c.text().includes('bitte in der SumUp-App erstatten'), c.text());
  } finally { await c.done(); }
});

test('Sheet: a retried booking of the checkout that already paid the order is paid, no refund hint', async () => {
  const db = stubDb({ settleResult: { status: 'confirmed', paymentMethod: 'card', changed: false, bound: true } });
  const worker = workerScript({ answers: [{ status: 'successful', amountCents: 1165 }] });
  let paid = 0;
  const c = await mount(Sheet, { db, tenantId: TENANT, order: ORDER, onClose() {}, onPaid() { paid++; }, pollMs: 10 }, worker);
  try {
    await c.wait(60);
    assert.equal(paid, 1);
    assert.ok(!c.text().includes('erstatten'), c.text());
  } finally { await c.done(); }
});
