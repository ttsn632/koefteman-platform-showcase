// Self-service kiosk (docs/KIOSK.md, migration 202611301802_kiosk.sql): the kiosk's rules (inactivity, "Noch da?",
// "Danke" for 60 seconds, payment answers), the admin Worker's kiosk routes (its own Solo, the server's amount, the order
// only after SumUp confirmed it, the admin pairing a Solo), the kitchen host serving the page and only the kiosk's payment
// routes, and the page itself in jsdom (pairing, start, ordering, "An der Kasse bezahlen", card payment with the receipt
// QR code, "Noch da?" and the reset). Mocked Supabase and SumUp; synthetic data only, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadModule } from './load-module.mjs';

const require = createRequire(new URL('../package.json', import.meta.url));
const M = await loadModule('../src/kioskModel.ts');
const host = await loadModule('../src/kitchenHost.ts');
const worker = (await loadModule('../src/worker.ts')).default;

const TENANT = 'aaaaaaaa-0000-4000-8000-00000000000a';
const KIOSK = 'kkkkkkkk-0000-4000-8000-00000000000k'.replace(/k/g, 'c');
const TOKEN = 'ab'.repeat(32);
const API_KEY = 'sup_sk_test_secret_value_abcdef12';
const AFFILIATE = '00000000-0000-4000-8000-00000000a0f1';
const MERCHANT = 'MTEST00A';
const THEKE_READER = 'rdr_3MSAFM23CK82VSTT4BN6RWSQ65';
const KIOSK_READER = 'rdr_KIOSK00000000000000000001';
const IDEM = 'bbbbbbbb-0000-4000-8000-0000000000b1';
const CLIENT_TX = 'cccccccc-0000-4000-8000-0000000000c1';
const CHECKOUT_ID = 'dddddddd-0000-4000-8000-0000000000d1';
const RECEIPT_URL = 'https://koefteman.de/beleg#Ab3_xY9-Kq2LmN4pQr5StU6vWx7Yz8A0';
const ok = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

// ---------------------------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------------------------
test('rules: "Noch da?" after 2 minutes while ordering, then 20 seconds to the reset; "Danke" 60 seconds; never during the card payment', () => {
  assert.equal(M.IDLE_SECONDS, 120);
  assert.equal(M.STILL_THERE_SECONDS, 20);
  assert.equal(M.THANKS_SECONDS, 60);
  for (const screen of ['order', 'pay', 'failed']) {
    assert.equal(M.inactivityAction(screen, 60), 'none', screen);
    assert.equal(M.inactivityAction(screen, 119.9), 'none', screen);
    assert.equal(M.inactivityAction(screen, 120), 'ask', screen);
    assert.equal(M.inactivityAction(screen, 139.9), 'ask', screen);
    assert.equal(M.inactivityAction(screen, 140), 'reset', screen);
  }
  for (const screen of ['paid', 'counter']) {
    assert.equal(M.inactivityAction(screen, 59), 'none', screen);
    assert.equal(M.inactivityAction(screen, 60), 'reset', screen);
  }
  assert.equal(M.inactivityAction('paying', 10_000), 'none', 'the payment ends by itself');
  assert.equal(M.inactivityAction('start', 10_000), 'none');
  assert.equal(M.stillThereLeft(120), 20);
  assert.equal(M.stillThereLeft(125), 15);
  assert.equal(M.stillThereLeft(125.5), 15, 'whole seconds, rounded up');
  assert.equal(M.stillThereLeft(1000), 0);
});

test('dialog layout: a step\'s tiles four in a row as in the shop, never scrolling; more in a row only when they would get too low', () => {
  // The Zutaten of the Köfte-Menü at iPad landscape (the grid's room 1052 × 303): four in a row, two rows of 147 px.
  assert.deepEqual(M.kioskTileGrid(6, 1052, 303), { cols: 4, height: 147 });
  // Few options: four in a row, square at most.
  assert.deepEqual(M.kioskTileGrid(2, 1052, 500), { cols: 4, height: 257 });
  // Many options in a low room: five or six in a row when four would leave the tiles lower than KIOSK_TILE_MIN.
  const many = M.kioskTileGrid(18, 1052, 330);
  assert.ok(many.cols > 4 && many.height >= M.kioskTileGrid(18, 1052, 330).height);
  // Whatever the count and the room: the rows fit the height and the columns the width, the tiles never wider than high
  // would allow (square at most).
  for (const [width, height] of [[1052, 303], [976, 260], [1052, 440], [700, 200], [1400, 600]]) for (const count of [1, 2, 4, 6, 7, 8, 12, 18, 24, 30]) {
    const g = M.kioskTileGrid(count, width, height);
    const rows = Math.ceil(count / g.cols);
    assert.ok(rows * g.height + (rows - 1) * 8 <= height + 0.5, `${count} at ${width}×${height}: rows fit`);
    assert.ok(g.height <= (width - (g.cols - 1) * 8) / g.cols + 0.5, `${count} at ${width}×${height}: at most square`);
    if (g.cols > 4) assert.ok(M.kioskTileGrid(count, width, height).height > 0 && Math.floor((height - (Math.ceil(count / 4) - 1) * 8) / Math.ceil(count / 4)) < M.KIOSK_TILE_MIN, 'more columns only for low rows');
  }
  // Not measured yet (first paint): four columns, the tiles' own height.
  assert.deepEqual(M.kioskTileGrid(8, 0, 0), { cols: 4, height: 0 });
});

test('rules: payment answers; paid only with a booked order number; unclear after 2 minutes; amount mismatch never books', () => {
  assert.deepEqual(M.payStep({ status: 'pending' }, 1000), { kind: 'waiting' });
  assert.deepEqual(M.payStep(null, 1000), { kind: 'waiting' });
  assert.deepEqual(M.payStep({ status: 'pending' }, M.PAY_UNCLEAR_MS + 1), { kind: 'unclear' });
  assert.deepEqual(M.payStep({ status: 'successful', booked: true, orderNumber: 57, receiptUrl: RECEIPT_URL }, 5000),
    { kind: 'paid', orderNumber: 57, receiptUrl: RECEIPT_URL });
  assert.deepEqual(M.payStep({ status: 'successful', booked: true, orderNumber: 57, receiptUrl: 'https://evil.example/x' }, 5000),
    { kind: 'paid', orderNumber: 57, receiptUrl: null }, 'a link that is not a receipt link is not shown');
  assert.deepEqual(M.payStep({ status: 'successful', booked: false, problem: 'booking_failed' }, 5000), { kind: 'booking' });
  assert.deepEqual(M.payStep({ status: 'successful', booked: false, problem: 'amount_mismatch' }, 5000), { kind: 'paid_unbooked' });
  assert.deepEqual(M.payStep({ status: 'cancelled' }, 5000), { kind: 'failed', reason: 'cancelled' });
  assert.deepEqual(M.payStep({ status: 'failed' }, 5000), { kind: 'failed', reason: 'declined' });
  assert.equal(M.parseKioskView(null), null);
  assert.equal(M.parseKioskView({ tenantId: 'x' }), null);
  assert.deepEqual(M.parseKioskView({ tenantId: TENANT, tenantName: 'Köfteman', kioskName: 'Kiosk 1', cardReady: true }),
    { tenantId: TENANT, tenantName: 'Köfteman', kioskName: 'Kiosk 1', cardReady: true });
  assert.equal(M.placeErrorCode({ hint: 'price_changed' }), 'price_changed');
  assert.equal(M.placeErrorCode({ hint: 'product_coming_soon' }), 'cart_refused');
  assert.equal(M.placeErrorCode({ code: '22023' }), 'cart_refused');
  assert.match(M.kioskErrorText('price_changed'), /Preis/);
  assert.match(M.kioskPairMessage({ ok: false, reason: 'rate_limited', retryAfterSeconds: 125 }), /3 Min/);
  assert.deepEqual(M.kioskManifestBody().display, 'fullscreen');
});

// ---------------------------------------------------------------------------------------------
// The admin Worker: the kiosk's card payment (kitchen host) and the admin's Solo pairing (admin host)
// ---------------------------------------------------------------------------------------------
const env = {
  PAYMENT_MODE: 'live',
  VITE_SUPABASE_URL: 'https://supabase.mock',
  VITE_SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'service',
  KITCHEN_HOSTS: 'kueche.example',
  ASSETS: { fetch: (req) => new Response(`asset ${new URL(req.url).pathname}`, { headers: { 'content-type': 'text/html' } }) },
};
const creds = { merchantCode: MERCHANT, apiKey: API_KEY, affiliateKey: AFFILIATE, affiliateAppId: 'de.koefteman.admin',
  readerId: THEKE_READER, readerName: 'Theke', readerModel: 'solo', enabled: true };

function harness({ session = { kioskId: KIOSK, tenantId: TENANT, readerId: KIOSK_READER, active: true }, sumup = {}, claim = null, complete = null,
  role = 'owner', limiter = { allowed: true, retryAfterSeconds: 0 } } = {}) {
  const calls = [];
  let row = null;
  const fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const call = { url: String(input), path: url.pathname, host: url.host, method: init.method ?? 'GET', body: init.body };
    calls.push(call);
    if (url.host === 'supabase.mock') {
      if (url.pathname === '/rest/v1/rpc/get_tenant_access_v1') return ok({ tenantId: TENANT, userId: 'user-1', role, tenantActive: true });
      const args = JSON.parse(init.body ?? '{}');
      call.rpc = url.pathname.split('/').pop();
      call.args = args;
      assert.equal(init.headers.authorization, 'Bearer service', 'service role for RPCs');
      switch (call.rpc) {
        case 'consume_rate_limit_v1': return ok(limiter);
        case 'kiosk_session_v1': return ok(args.p_token === TOKEN ? session : null);
        case 'sumup_credentials_v1': return ok(creds);
        case 'kiosk_claim_checkout_v1': {
          if (claim) return claim(args);
          if (row) return ok({ ...row, created: false });
          row = { id: 'chk-1', idempotencyKey: args.p_idempotency_key, amountCents: 1165, currency: 'EUR', readerId: KIOSK_READER,
            clientTransactionId: null, checkoutId: null, status: 'pending', failureReason: null, tenantId: TENANT };
          return ok({ ...row, created: true });
        }
        case 'sumup_bind_checkout_v1':
          row = { ...row, clientTransactionId: args.p_client_transaction_id, checkoutId: args.p_checkout_id };
          return ok(row);
        case 'kiosk_checkout_row_v1':
          return ok(row && row.idempotencyKey === args.p_idempotency_key && args.p_kiosk_id === KIOSK ? row : null);
        case 'sumup_set_checkout_status_v1':
          row = { ...row, status: args.p_status };
          return ok({ ...row, changed: true });
        case 'kiosk_checkout_gone_v1': return ok(null);
        case 'kiosk_complete_checkout_v1':
          return complete ? complete(args) : ok({ orderId: 'order-1', orderNumber: 57, receiptUrl: RECEIPT_URL });
        case 'kiosk_reader_of_v1': return ok({ id: KIOSK, readerId: null });
        case 'kiosk_set_reader_v1': return ok({ id: KIOSK, name: 'Kiosk 1', readerId: args.p_reader_id || null, cardReady: !!args.p_reader_id });
        default: throw new Error('unexpected rpc ' + call.rpc);
      }
    }
    if (url.host === 'api.sumup.com') {
      call.step = url.pathname.includes('/terminate') ? 'terminate'
        : url.pathname.includes('/checkout/') ? 'getCheckout'
          : url.pathname.endsWith('/checkout') ? 'checkout'
            : url.pathname.endsWith('/readers') && call.method === 'POST' ? 'pair' : 'other';
      call.reader = (url.pathname.match(/readers\/(rdr_[A-Za-z0-9]+)/) ?? [])[1];
      const handler = sumup[call.step] ?? ({
        checkout: () => ok({ data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX } }),
        getCheckout: () => ok({ data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX, status: 'pending' } }),
        terminate: () => new Response(null, { status: 204 }),
        pair: () => ok({ id: KIOSK_READER, name: 'Kiosk', status: 'paired', device: { model: 'solo' } }),
      })[call.step];
      if (!handler) throw new Error('unexpected sumup ' + call.step);
      return handler(call);
    }
    throw new Error('unexpected host ' + url.host);
  };
  return { calls, fetch, rpcs: (name) => calls.filter(c => c.rpc === name).map(c => c.args), sumup: () => calls.filter(c => c.step) };
}

async function send(h, path, body, { origin = 'https://kueche.example', auth = false } = {}) {
  const prev = globalThis.fetch; const logs = [];
  const log = console.log; const warn = console.warn; const error = console.error;
  globalThis.fetch = h.fetch;
  console.log = l => logs.push(l); console.warn = l => logs.push(l); console.error = l => logs.push(l);
  try {
    const response = await worker.fetch(new Request(`${origin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.7', ...(auth ? { authorization: 'Bearer jwt' } : {}) },
      body: JSON.stringify(body),
    }), env);
    const text = await response.text();
    assert.doesNotMatch(text + logs.join('\n'), new RegExp(`${API_KEY}|${AFFILIATE}|${TOKEN}`), 'no secret or kiosk token in answers or logs');
    return { status: response.status, body: text.startsWith('{') ? JSON.parse(text) : text };
  } finally {
    globalThis.fetch = prev; console.log = log; console.warn = warn; console.error = error;
  }
}
const ITEMS = [{ product_id: 'p-1', quantity: 1, option_ids: [] }];

test('worker: the kiosk pays on its own Solo for the amount of the database, without a session, rate-limited per network', async () => {
  const h = harness();
  const r = await send(h, '/api/kiosk/checkout', { token: TOKEN, idempotencyKey: IDEM, items: ITEMS, expectedTotalCents: 1165, amountCents: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, 'pending');
  assert.equal(r.body.amountCents, 1165);
  assert.deepEqual(h.rpcs('consume_rate_limit_v1').map(a => a.p_action), ['kiosk_sumup_start']);
  const claim = h.rpcs('kiosk_claim_checkout_v1')[0];
  assert.deepEqual(claim, { p_kiosk_id: KIOSK, p_idempotency_key: IDEM, p_items: ITEMS, p_expected_total_cents: 1165 }, 'the kiosk sends no amount');
  const checkout = h.sumup().find(c => c.step === 'checkout');
  assert.equal(checkout.reader, KIOSK_READER, 'the kiosk\'s Solo, not the Theke\'s');
  const body = JSON.parse(checkout.body);
  assert.equal(body.total_amount.value, 1165);
  assert.equal(body.description, 'Kiosk');
  assert.equal(body.return_url, undefined, 'no webhook on the kitchen host');
  // The same key again: no second checkout on the Solo.
  await send(h, '/api/kiosk/checkout', { token: TOKEN, idempotencyKey: IDEM, items: ITEMS, expectedTotalCents: 1165 });
  assert.equal(h.sumup().filter(c => c.step === 'checkout').length, 1);
});

test('worker: unknown token, no Solo, a refused cart, rate limits', async () => {
  let r = await send(harness(), '/api/kiosk/checkout', { token: 'cd'.repeat(32), idempotencyKey: IDEM, items: ITEMS });
  assert.equal(r.status, 401); assert.equal(r.body.code, 'kiosk_unpaired');
  r = await send(harness({ session: { kioskId: KIOSK, tenantId: TENANT, readerId: null, active: true } }), '/api/kiosk/checkout', { token: TOKEN, idempotencyKey: IDEM, items: ITEMS });
  assert.equal(r.status, 409); assert.equal(r.body.code, 'reader_not_ready');
  const refused = harness({ claim: () => new Response(JSON.stringify({ code: '22023', hint: 'price_changed', message: 'The order total is higher than shown' }), { status: 400 }) });
  r = await send(refused, '/api/kiosk/checkout', { token: TOKEN, idempotencyKey: IDEM, items: ITEMS, expectedTotalCents: 100 });
  assert.equal(r.status, 409); assert.equal(r.body.code, 'price_changed');
  assert.equal(refused.sumup().length, 0, 'nothing on the Solo');
  const gone = harness({ claim: () => new Response(JSON.stringify({ code: 'P0001', message: 'A product is no longer available' }), { status: 400 }) });
  r = await send(gone, '/api/kiosk/checkout', { token: TOKEN, idempotencyKey: IDEM, items: ITEMS });
  assert.equal(r.body.code, 'cart_refused');
  const busy = harness({ claim: () => ok({ rateLimited: true, retryAfterSeconds: 90 }) });
  r = await send(busy, '/api/kiosk/checkout', { token: TOKEN, idempotencyKey: IDEM, items: ITEMS });
  assert.equal(r.status, 429); assert.equal(r.body.code, 'rate_limited');
  const limited = harness({ limiter: { allowed: false, retryAfterSeconds: 120 } });
  r = await send(limited, '/api/kiosk/checkout', { token: TOKEN, idempotencyKey: IDEM, items: ITEMS });
  assert.equal(r.status, 429);
  assert.equal(limited.rpcs('kiosk_session_v1').length, 0, 'counted before anything else');
  r = await send(harness(), '/api/kiosk/checkout', { token: TOKEN, idempotencyKey: 'nope', items: ITEMS });
  assert.equal(r.status, 400);
  r = await send(harness(), '/api/kiosk/checkout', { token: TOKEN, idempotencyKey: IDEM, items: [] });
  assert.equal(r.status, 400);
});

test('worker: the status asks SumUp on the kiosk\'s Solo; once paid the order is booked and the number and receipt link come back', async () => {
  let paid = false;
  const h = harness({ sumup: { getCheckout: () => ok({ data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX, status: paid ? 'successful' : 'pending' } }) } });
  await send(h, '/api/kiosk/checkout', { token: TOKEN, idempotencyKey: IDEM, items: ITEMS });
  let r = await send(h, '/api/kiosk/checkout/status', { token: TOKEN, idempotencyKey: IDEM });
  assert.equal(r.body.status, 'pending');
  assert.equal(h.rpcs('kiosk_complete_checkout_v1').length, 0, 'no order before the payment');
  assert.ok(h.sumup().filter(c => c.step === 'getCheckout').every(c => c.reader === KIOSK_READER));
  paid = true;
  r = await send(h, '/api/kiosk/checkout/status', { token: TOKEN, idempotencyKey: IDEM });
  assert.deepEqual({ status: r.body.status, booked: r.body.booked, orderNumber: r.body.orderNumber, receiptUrl: r.body.receiptUrl },
    { status: 'successful', booked: true, orderNumber: 57, receiptUrl: RECEIPT_URL });
  assert.deepEqual(h.rpcs('kiosk_complete_checkout_v1')[0], { p_kiosk_id: KIOSK, p_idempotency_key: IDEM });
  assert.deepEqual(h.rpcs('consume_rate_limit_v1').map(a => a.p_action), ['kiosk_sumup_start', 'kiosk_sumup_poll', 'kiosk_sumup_poll']);
  // A running payment may finish on a kiosk disconnected meanwhile: status and cancel ask for the payment session.
  assert.ok(h.rpcs('kiosk_session_v1').filter(a => a.p_payment === true).length >= 2);
  // Not booked: amount mismatch (never) or a hiccup (the next poll books).
  const mismatch = harness({ sumup: { getCheckout: () => ok({ data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX, status: 'successful' } }) },
    complete: () => new Response(JSON.stringify({ code: '22023', hint: 'amount_mismatch' }), { status: 400 }) });
  await send(mismatch, '/api/kiosk/checkout', { token: TOKEN, idempotencyKey: IDEM, items: ITEMS });
  r = await send(mismatch, '/api/kiosk/checkout/status', { token: TOKEN, idempotencyKey: IDEM });
  assert.deepEqual({ booked: r.body.booked, problem: r.body.problem }, { booked: false, problem: 'amount_mismatch' });
  // Another kiosk's key is not found.
  r = await send(harness(), '/api/kiosk/checkout/status', { token: TOKEN, idempotencyKey: 'eeeeeeee-0000-4000-8000-0000000000e1' });
  assert.equal(r.status, 404);
});

test('worker: cancel stops the kiosk\'s Solo and is cancelled only once SumUp confirms', async () => {
  const h = harness({ sumup: { getCheckout: () => ok({ data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX, status: 'cancelled' } }) } });
  await send(h, '/api/kiosk/checkout', { token: TOKEN, idempotencyKey: IDEM, items: ITEMS });
  const r = await send(h, '/api/kiosk/checkout/cancel', { token: TOKEN, idempotencyKey: IDEM });
  assert.equal(r.body.status, 'cancelled');
  const stop = h.sumup().find(c => c.step === 'terminate');
  assert.equal(stop.reader, KIOSK_READER);
  assert.equal(h.rpcs('sumup_set_checkout_status_v1').at(-1).p_failure_reason, 'cancelled_at_kiosk');
});

test('worker: the Theke resolves a kiosk payment left unclear or unbooked: asks SumUp on the kiosk\'s Solo again and books once paid', async () => {
  let paid = false;
  const h = harness({ role: 'staff', sumup: { getCheckout: () => ok({ data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX, status: paid ? 'successful' : 'pending' } }) } });
  await send(h, '/api/kiosk/checkout', { token: TOKEN, idempotencyKey: IDEM, items: ITEMS });
  const resolve = body => send(h, '/api/kiosk/checkout/resolve', { tenantId: TENANT, kioskId: KIOSK, idempotencyKey: IDEM, source: 'admin_ui', ...body }, { origin: 'https://admin.example', auth: true });
  let r = await resolve({});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, 'pending');
  assert.equal(h.rpcs('kiosk_complete_checkout_v1').length, 0, 'nothing booked while SumUp has no answer');
  paid = true;
  r = await resolve({});
  assert.deepEqual({ status: r.body.status, booked: r.body.booked, orderNumber: r.body.orderNumber }, { status: 'successful', booked: true, orderNumber: 57 });
  assert.deepEqual(h.rpcs('kiosk_complete_checkout_v1').at(-1), { p_kiosk_id: KIOSK, p_idempotency_key: IDEM });
  assert.ok(h.sumup().filter(c => c.step === 'getCheckout').every(c => c.reader === KIOSK_READER));
  assert.equal(h.sumup().filter(c => c.step === 'terminate').length, 0, 'never cancels');
  // Another kiosk's key, a malformed request, a role outside the desk: nothing.
  r = await resolve({ kioskId: 'eeeeeeee-0000-4000-8000-0000000000e1' });
  assert.equal(r.status, 404);
  r = await resolve({ idempotencyKey: 'nope' });
  assert.equal(r.status, 400);
  r = await send(harness({ role: 'driver' }), '/api/kiosk/checkout/resolve', { tenantId: TENANT, kioskId: KIOSK, idempotencyKey: IDEM }, { origin: 'https://admin.example', auth: true });
  assert.equal(r.status, 403);
  // Booking refused after the money moved (e.g. a product deleted meanwhile): reported, the Theke marks it "Erledigt".
  const refused = harness({ sumup: { getCheckout: () => ok({ data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX, status: 'successful' } }) },
    complete: () => new Response(JSON.stringify({ code: '23503', message: 'fk' }), { status: 409 }) });
  await send(refused, '/api/kiosk/checkout', { token: TOKEN, idempotencyKey: IDEM, items: ITEMS });
  r = await send(refused, '/api/kiosk/checkout/resolve', { tenantId: TENANT, kioskId: KIOSK, idempotencyKey: IDEM }, { origin: 'https://admin.example', auth: true });
  assert.deepEqual({ status: r.body.status, booked: r.body.booked, problem: r.body.problem }, { status: 'successful', booked: false, problem: 'booking_failed' });
  // SumUp no longer knows the checkout: recorded (the Theke may then mark it "Erledigt"), still pending, nothing booked.
  const lost = harness({ sumup: { getCheckout: () => ok({ error_code: 'NOT_FOUND', message: 'not found' }, 404) } });
  await send(lost, '/api/kiosk/checkout', { token: TOKEN, idempotencyKey: IDEM, items: ITEMS });
  r = await send(lost, '/api/kiosk/checkout/resolve', { tenantId: TENANT, kioskId: KIOSK, idempotencyKey: IDEM }, { origin: 'https://admin.example', auth: true });
  assert.equal(r.body.status, 'pending', JSON.stringify(r.body));
  assert.deepEqual(lost.rpcs('kiosk_checkout_gone_v1'), [{ p_kiosk_id: KIOSK, p_idempotency_key: IDEM }]);
  assert.equal(lost.rpcs('kiosk_complete_checkout_v1').length, 0);
  // The kiosk's own status poll never records it.
  await send(lost, '/api/kiosk/checkout/status', { token: TOKEN, idempotencyKey: IDEM });
  assert.equal(lost.rpcs('kiosk_checkout_gone_v1').length, 1);
});

test('worker: a Solo is paired to a kiosk in the admin only (owners and admins), never on the kitchen host', async () => {
  const h = harness();
  let r = await send(h, '/api/kiosk/solo/pair', { tenantId: TENANT, kioskId: KIOSK, pairingCode: 'ab12cd34', source: 'admin_ui' }, { origin: 'https://admin.example', auth: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(h.sumup().find(c => c.step === 'pair') !== undefined, true);
  assert.equal(h.rpcs('kiosk_set_reader_v1')[0].p_reader_id, KIOSK_READER);
  assert.equal(h.rpcs('kiosk_set_reader_v1')[0].p_actor_user_id, 'user-1');
  r = await send(harness({ role: 'staff' }), '/api/kiosk/solo/pair', { tenantId: TENANT, kioskId: KIOSK, pairingCode: 'ab12cd34' }, { origin: 'https://admin.example', auth: true });
  assert.equal(r.status, 403);
  r = await send(harness(), '/api/kiosk/solo/pair', { tenantId: TENANT, kioskId: KIOSK, pairingCode: 'ab12cd34' }, { auth: true });
  assert.equal(r.status, 404, 'not on the kitchen host');
});

test('kitchen host: the kiosk page and manifest, the three payment routes; nothing else of the kiosk', () => {
  assert.equal(host.kitchenRouteOf('GET', '/kiosk'), 'kioskPage');
  assert.equal(host.kitchenRouteOf('GET', '/kiosk/'), 'kioskPage');
  assert.equal(host.kitchenRouteOf('POST', '/kiosk'), null);
  assert.equal(host.kitchenRouteOf('GET', '/kiosk.webmanifest'), 'kioskManifest');
  for (const path of ['/api/kiosk/checkout', '/api/kiosk/checkout/status', '/api/kiosk/checkout/cancel']) {
    assert.equal(host.kitchenRouteOf('POST', path), 'kioskCheckout', path);
    assert.equal(host.kitchenRouteOf('GET', path), null, path);
  }
  for (const path of ['/api/kiosk/solo/pair', '/api/kiosk/solo/unpair']) assert.equal(host.kitchenRouteOf('POST', path), null, path);
  assert.equal(host.kitchenRouteOf('POST', '/api/kiosk/checkout/resolve'), 'kitchenApi', 'the Theke resolves with its kitchen session');
});

test('kitchen host: GET /kiosk serves the kiosk page with the page headers; the manifest is full screen', async () => {
  const prev = globalThis.fetch;
  try {
    const res = await worker.fetch(new Request('https://kueche.example/kiosk'), env);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'asset /kiosk');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.match(res.headers.get('x-robots-tag'), /noindex/);
    const manifest = await worker.fetch(new Request('https://kueche.example/kiosk.webmanifest'), env);
    const body = await manifest.json();
    assert.equal(body.start_url, '/kiosk');
    assert.equal(body.display, 'fullscreen');
  } finally { globalThis.fetch = prev; }
});

// ---------------------------------------------------------------------------------------------
// The kiosk page (jsdom)
// ---------------------------------------------------------------------------------------------
const Kiosk = await loadModule('../src/Kiosk.tsx');
const CATEGORIES = [{ id: 'cat-1', name: 'Köfte', slug: 'koefte', sort_order: 1 }, { id: 'cat-2', name: 'Getränke', slug: 'getraenke', sort_order: 2 }];
const PRODUCTS = [
  { id: 'prod-1', category_id: 'cat-1', name: 'Köfte im Brot', description: null, price_cents: 890, selling_price_gross_cents: 890, image_url: null,
    image_square_path: null, is_available: true, is_sold_out: false, coming_soon: false, available_from: null, sort_order: 1, tax_rate: 7, deposit_cents: 0 },
  { id: 'prod-2', category_id: 'cat-2', name: 'Ayran', description: null, price_cents: 250, selling_price_gross_cents: 250, image_url: null,
    image_square_path: null, is_available: true, is_sold_out: false, coming_soon: false, available_from: null, sort_order: 2, tax_rate: 19, deposit_cents: 25 },
];
const SAUCE = { groups: [{ id: 'g-1', name: 'Soße', minSelections: 1, maxSelections: 1, isRequired: true, freeSelectionCount: 0 }],
  items: [{ id: 'o-1', groupId: 'g-1', name: 'Knoblauch', chargeCents: 0, defaultSelected: false, maxQuantity: 1, sortOrder: 1 }] };
const VIEW = { tenantId: TENANT, tenantName: 'Köfteman', kioskName: 'Kiosk 1', cardReady: true };

// stored: localStorage before the start (the kept copies of an earlier start); gate: a promise the database's answers
// wait for (get_kiosk_v1 and the assortment), to see what shows before they arrive.
async function mountKiosk({ rpc = () => null, worker: workerAnswer = () => ok({}), token = TOKEN, view = VIEW, timing, products = PRODUCTS, menus = [], stored = {}, gate = null } = {}) {
  const { JSDOM } = require('jsdom');
  const win = new JSDOM('<!doctype html><body><div id="root"></div></body>', { url: 'https://kueche.koefteman.example/kiosk', pretendToBeVisual: true }).window;
  win.HTMLElement.prototype.scrollIntoView = () => {};
  if (token) win.localStorage.setItem(M.KIOSK_TOKEN_STORAGE, token);
  for (const [key, value] of Object.entries(stored)) win.localStorage.setItem(key, value);
  const keys = ['window', 'document', 'localStorage', 'navigator', 'HTMLElement', 'Node', 'IS_REACT_ACT_ENVIRONMENT'];
  const saved = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) Object.defineProperty(globalThis, key, { value: key === 'IS_REACT_ACT_ENVIRONMENT' ? true : win[key], configurable: true, writable: true });
  const calls = []; const prevFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, headers: init.headers, body });
    if (url.startsWith('/api/kiosk/')) return workerAnswer(url, body);
    const u = new URL(url);
    if (u.host !== 'supabase.mock') return ok({ message: 'unexpected' }, 404);
    if (gate && /\/(get_kiosk_v1|get_storefront_menus_v1|categories|products)$/.test(u.pathname)) await gate;
    if (u.pathname.startsWith('/rest/v1/rpc/')) {
      const name = u.pathname.split('/').pop();
      if (name === 'get_kiosk_v1') return ok(view);
      if (name === 'get_kiosk_slides_v1') return ok({ flyers: [], menus: [], raffle: null });
      if (name === 'get_storefront_menus_v1') return ok(menus);
      if (name === 'get_product_options_v1') return ok(body.p_product_id === 'prod-1' ? SAUCE : { groups: [], items: [] });
      const answer = await rpc(name, body);
      return answer instanceof Response ? answer : ok(answer);
    }
    if (u.pathname === '/rest/v1/categories') return ok(CATEGORIES);
    if (u.pathname === '/rest/v1/products') return ok(products);
    return ok({ message: 'no Route matched' }, 404);
  };
  const React = require('react'); const { createRoot } = require('react-dom/client');
  const root = createRoot(win.document.getElementById('root'));
  const settle = (ms = 20) => React.act(() => new Promise(resolve => setTimeout(resolve, ms)));
  await React.act(async () => { root.render(React.createElement(Kiosk.default, { config: { supabaseUrl: 'https://supabase.mock', anonKey: 'anon-mock', ...(timing ? { timing } : {}) } })); });
  await settle(); await settle();
  const $ = sel => win.document.querySelector(sel);
  const button = text => [...win.document.querySelectorAll('button')].find(b => b.textContent.includes(text));
  // An option's tile in the dialog (the shop's: a label around a checkbox).
  const tile = text => [...win.document.querySelectorAll('.ki-dlg .choice-tile')].find(t => t.textContent.includes(text));
  const click = async el => { assert.ok(el, 'element to click'); await React.act(async () => { el.dispatchEvent(new win.MouseEvent('pointerdown', { bubbles: true })); el.dispatchEvent(new win.MouseEvent('click', { bubbles: true })); }); await settle(); };
  return { win, calls, settle, $, button, tile, click, text: () => win.document.body.textContent,
    async done() { await React.act(async () => root.unmount()); globalThis.fetch = prevFetch; for (const [key, desc] of Object.entries(saved)) { if (desc) Object.defineProperty(globalThis, key, desc); else delete globalThis[key]; } win.close(); } };
}

async function orderKoefteAndAyran(k) {
  await k.click(k.$('.ki-start-btn'));
  assert.ok(k.text().includes('Köfte im Brot'), 'products shown');
  await k.click(k.button('Köfte im Brot'));
  assert.equal(k.$('.ki-dlg .option-tiles-section h3').textContent, 'SOSSE', 'the configurator asks for the sauce');
  await k.click(k.tile('Knoblauch'));
  await k.click(k.button('IN DEN WARENKORB'));
  await k.click(k.button('Getränke'));
  await k.click(k.button('Ayran'));
  assert.ok(k.$('.ki-cart').textContent.includes('Knoblauch'), 'the cart shows the sauce');
  assert.ok(k.$('.ki-sum').textContent.includes('11,65'), 'total with Pfand: ' + k.$('.ki-sum').textContent);
}

test('page: without a pairing it asks for the code once and keeps the token; only the anon key, no session', async () => {
  const k = await mountKiosk({ token: null, rpc: name => (name === 'claim_kiosk_v1' ? { ok: true, token: TOKEN } : null) });
  try {
    assert.ok(k.text().includes('Kiosk koppeln'));
    const React = require('react');
    const input = k.$('.cd-code');
    await React.act(async () => { const setter = Object.getOwnPropertyDescriptor(k.win.HTMLInputElement.prototype, 'value').set; setter.call(input, '48 29 13'); input.dispatchEvent(new k.win.Event('input', { bubbles: true })); });
    await React.act(async () => { k.$('form').dispatchEvent(new k.win.Event('submit', { bubbles: true, cancelable: true })); });
    await k.settle(); await k.settle();
    const claim = k.calls.find(c => c.url.endsWith('/rpc/claim_kiosk_v1'));
    assert.deepEqual(claim.body, { p_code: '482913' });
    assert.deepEqual(Object.keys(claim.headers).sort(), ['apikey', 'content-type'], 'no session, no authorization header');
    assert.equal(k.win.localStorage.getItem(M.KIOSK_TOKEN_STORAGE), TOKEN);
    assert.ok(k.$('.ki-start-btn').textContent.includes('Hier bestellen'));
  } finally { await k.done(); }
});

test('page: start → order with the Theke\'s steps (sauce), "An der Kasse bezahlen": the order waits at the counter; "Fertig" starts over', async () => {
  const k = await mountKiosk({ rpc: (name, body) => (name === 'place_kiosk_order_v1' ? { ok: true, orderNumber: 58, totalCents: 1165 } : null) });
  try {
    await orderKoefteAndAyran(k);
    await k.click(k.$('.ki-pay'));
    assert.ok(k.text().includes('Wie möchtest du bezahlen?'));
    await k.click(k.button('An der Kasse bezahlen'));
    const place = k.calls.find(c => c.url.endsWith('/rpc/place_kiosk_order_v1'));
    assert.equal(place.body.p_token, TOKEN);
    assert.equal(place.body.p_expected_total_cents, 1165);
    assert.deepEqual(place.body.p_items, [{ product_id: 'prod-1', quantity: 1, option_ids: ['o-1'] }, { product_id: 'prod-2', quantity: 1, option_ids: [] }]);
    assert.ok(!k.calls.some(c => c.url.startsWith('/api/kiosk/')), 'no card payment');
    assert.ok(k.text().includes('Deine Nr. 58') && k.text().includes('an der Kasse bezahlen: 11,65'), k.text());
    assert.equal(k.$('.cd-qr'), null, 'no receipt before the payment');
    await k.click(k.$('.ki-done'));
    assert.ok(k.$('.ki-start-btn'), 'back to the start');
  } finally { await k.done(); }
});

test('page: a tapped category stays marked while its jump is still scrolling, however slow; afterwards the scroll-spy works again', async () => {
  const k = await mountKiosk();
  try {
    await k.click(k.$('.ki-start-btn'));
    const React = require('react');
    const main = k.$('.ki-products');
    const [koefte, getraenke] = main.querySelectorAll('[data-section]');
    Object.defineProperty(koefte, 'offsetTop', { value: 0 });
    // Köfte is so short that, like a short late section at the list's end, the scroll-spy would not pick it at its target.
    Object.defineProperty(getraenke, 'offsetTop', { value: 20 });
    let top = 500;
    Object.defineProperties(main, { clientHeight: { value: 400 }, scrollHeight: { value: 900 },
      scrollTop: { get: () => top, configurable: true }, scrollTo: { value: () => {} } });
    const scrollTo = async y => { top = y; await React.act(async () => { main.dispatchEvent(new k.win.Event('scroll', { bubbles: true })); }); };
    const marked = () => k.$('.ki-cats [aria-current="true"]')?.textContent;
    await scrollTo(500);
    assert.equal(marked(), 'Getränke');
    await k.click(k.button('Köfte'));
    assert.equal(marked(), 'Köfte');
    await k.settle(300); // a slow tablet: the smooth scroll reports late
    await scrollTo(300);
    assert.equal(marked(), 'Köfte', 'still the tapped category while the jump scrolls past Getränke');
    await scrollTo(0);
    await scrollTo(0); // the smooth scroll still reports at its target after arriving
    assert.equal(marked(), 'Köfte', 'trailing scroll events of the arrived jump keep the tapped category');
    await k.settle(300); // the jump's scroll has settled
    await scrollTo(300);
    assert.equal(marked(), 'Getränke', 'after the jump settled, scrolling marks the section on screen again');
  } finally { await k.done(); }
});

// Owner 01.12.2026: "vor allem bei dem menü trenne die punkte ab oder mach wie auf der webseite multistep"; the menu tile
// shows its banner whole, as the shop's.
const MENU_PRODUCT = { ...PRODUCTS[0], id: 'menu-1', name: 'Köfte-Menü', price_cents: 1200, selling_price_gross_cents: 1200,
  description: 'Köfte im Brot und ein Getränk nach Wahl.',
  image_square_path: 'aaaaaaaa-0000-4000-8000-00000000000a/bbbbbbbb-0000-4000-8000-00000000000b-square.jpg', sort_order: 0 };
// The shop's allergen information (get_storefront_food_info_v1): the sauce and the Ayran declared, the Cola not.
const FOOD = { allergens: [{ code: 'a', label: 'A', name: 'Glutenhaltiges Getreide', description: '' }, { code: 'g', label: 'G', name: 'Milch', description: '' }],
  additives: [], products: {}, optionItems: { 'o-1': { allergens: ['a'], additives: [] }, 'i-ayran': { allergens: [], additives: [] } } };
const MENU = { productId: 'menu-1', banner: { carousel: `${TENANT}/menu-carousel.webp`, card: `${TENANT}/menu-card.webp` },
  offer: { priceCents: 1200, singleCents: 1390, savingsCents: 190 }, config: {
  priceCents: 1200,
  slots: { groups: [{ id: 's-main', name: 'Hauptgericht', minSelections: 1, maxSelections: 1, isRequired: true, freeSelectionCount: 0 },
    { id: 's-drink', name: 'Getränk', minSelections: 1, maxSelections: 1, isRequired: true, freeSelectionCount: 0 }],
  items: [{ id: 'i-main', groupId: 's-main', name: 'Köfte im Brot', chargeCents: 0, maxQuantity: 1, linkedProductId: 'prod-1' },
    { id: 'i-ayran', groupId: 's-drink', name: 'Ayran', chargeCents: 0, maxQuantity: 1, linkedProductId: 'prod-2' },
    { id: 'i-cola', groupId: 's-drink', name: 'Cola', chargeCents: 0, maxQuantity: 1, linkedProductId: 'prod-2' }] },
  products: { 'prod-1': { priceCents: 890, taxRate: 7, options: SAUCE }, 'prod-2': { priceCents: 250, taxRate: 19, options: { groups: [], items: [] } } },
} };

// Owner 01.12.2026: "bei den menüs ist es aber nicht gleich wie auf der webseite": the menus as the shop's menu cards, the
// dialog with the shop's head (banner, price with single prices and saving, description) and the allergen line.
test('page: the dialog is the shop\'s: a menu step by step with its progress, parts and summary; WEITER asks for a required choice; ZURÜCK; the menu as the shop\'s card and head; the allergen line', async () => {
  const k = await mountKiosk({ products: [MENU_PRODUCT, ...PRODUCTS], menus: [MENU], rpc: name => (name === 'get_storefront_food_info_v1' ? FOOD : null) });
  try {
    await k.click(k.$('.ki-start-btn'));
    assert.equal(k.win.document.querySelectorAll('.ki-tile').length, PRODUCTS.length, 'the menu is no product tile');
    const card = [...k.win.document.querySelectorAll('.ki-menus .mc-hit')].find(b => b.textContent.includes('Köfte-Menü'));
    assert.match(card.querySelector('.mc-img').src, /menu-banners\/.*menu-carousel\.webp/, 'the shop\'s menu card: the 16:9 banner');
    assert.equal(card.querySelector('.sr-only').textContent, 'Köfte-Menü für 12,00 €, statt 13,90 €. Menü zusammenstellen');
    assert.equal(card.querySelector('.mc-cap'), null, 'a banner card has no caption: the price is on the banner');
    await k.click(card);
    const box = k.$('.ki-dlg-box.shop-ui');
    assert.ok(box, 'the shop\'s dialog (papier.css scope)');
    assert.equal(box.querySelector('.drawer-label').textContent, 'MENÜ ZUSAMMENSTELLEN');
    assert.equal(box.querySelector('h2').textContent, 'Köfte-Menü');
    assert.match(box.querySelector('.ki-dlg-media.is-banner img').src, /menu-carousel\.webp/, 'the banner on top');
    assert.equal(box.querySelector('.drawer-base-price').textContent, '12,00 € 13,90 € Du sparst 1,90 €inkl. MwSt.');
    assert.equal(box.querySelector('.drawer-description').textContent, 'Köfte im Brot und ein Getränk nach Wahl.');
    assert.equal(k.tile('Knoblauch').querySelector('.food-codes').textContent, 'Allergene/Zusatzstoffe: A', 'the shop\'s allergen line');
    assert.ok(k.win.localStorage.getItem(`koefteman.kiosk.food.v1.${TENANT}`), "kept for the next start (kioskCache.ts)");
    const progress = () => k.$('.menu-progress-title').textContent;
    assert.equal(progress(), 'Schritt 1 von 3 · Soße für Köfte im Brot', 'the preset Köfte im Brot asks for its sauce first');
    assert.equal(k.$('.menu-steps'), null, 'no bar over the parts (owner 02.12.2026)');
    const lines = () => [...k.win.document.querySelectorAll('.menu-part-steps')].map(ol => [...ol.children].map(li => li.className).join(' '));
    assert.deepEqual(lines(), ['is-current', 'is-open'], 'under each part its own line, one segment per step of the part');
    assert.deepEqual([...k.win.document.querySelectorAll('.menu-part strong')].map(p => p.textContent), ['Hauptgericht', 'Getränk']);
    assert.equal(k.win.document.querySelectorAll('.option-tiles-section').length, 1, 'one group per step');
    assert.equal(k.$('.option-tiles-section h3').textContent, 'SOSSE');
    assert.ok(k.$('.menu-part:not(.is-current)').disabled, 'a later part opens once the steps before pass');
    assert.equal(k.$('.drawer-total').textContent, 'GESAMT · 12,00 €inkl. MwSt.');
    await k.click(k.button('WEITER'));
    assert.equal(k.$('.selection-error').textContent, 'Bitte „Soße“ wählen.', 'WEITER says what is missing');
    assert.equal(progress(), 'Schritt 1 von 3 · Soße für Köfte im Brot', 'and stays');
    assert.equal(k.$('.ki-step.is-drinks'), null, 'a food step keeps the shop\'s tiles');
    await k.click(k.tile('Knoblauch'));
    assert.ok(k.tile('Knoblauch').classList.contains('is-on'), 'chosen: the shop\'s red edge and check');
    assert.equal(k.$('.selection-error'), null);
    await k.click(k.button('WEITER'));
    assert.equal(progress(), 'Schritt 2 von 3 · Getränk wählen');
    assert.ok(k.$('.menu-part.is-done'), 'the done part has its check');
    assert.deepEqual(lines(), ['is-done', 'is-current']);
    assert.equal(k.tile('Ayran').querySelector('.choice-price').textContent, 'inklusive');
    assert.ok(k.$('.ki-step.is-drinks'), 'the drink part shows its drinks large (kiosk.css .is-drinks)');
    assert.equal(k.tile('Ayran').querySelector('.food-codes').textContent, 'Keine Hauptallergene');
    assert.equal(k.tile('Cola').querySelector('.food-codes'), null, 'no information: no line, and no "nicht bestellbar"');
    assert.equal(k.tile('Cola').querySelector('input').disabled, false, 'it can be chosen as before');
    await k.click(k.button('ZURÜCK'));
    assert.ok(k.tile('Knoblauch').classList.contains('is-on'), 'back to the sauce, still chosen');
    await k.click(k.button('WEITER'));
    await k.click(k.tile('Ayran'));
    assert.equal(progress(), 'Schritt 3 von 3 · Übersicht', 'a one-choice part moves on by itself');
    const summary = k.$('.menu-summary').textContent;
    assert.ok(summary.includes('Knoblauch') && summary.includes('Ayran'), summary);
    assert.ok(k.$('.preparation-note-section textarea'), 'the kitchen note on the summary, as in the shop');
    await k.click(k.button('IN DEN WARENKORB'));
    assert.equal(k.$('.ki-dlg'), null, 'the dialog closed');
    const line = k.$('.ki-line').textContent;
    assert.ok(line.includes('Köfte-Menü') && line.includes('Knoblauch') && line.includes('Ayran'), line);
    // Owner 02.12.2026: "im warenkorb ist die aufschlüsselung für die combos auch nicht sauber": one line per product.
    assert.deepEqual([...k.win.document.querySelectorAll('.ki-line-part')].map(p => p.textContent), ['Köfte im Brot: Knoblauch', 'Getränk: Ayran']);
    assert.equal(k.$('.ki-line-detail'), null, 'not also the old one-line text');
    // Owner 02.12.2026: "zeig bitte alle zutaten die gewählt wurden direkt an ohne dass man klicken muss".
    assert.equal(k.$('.ki-line-parts').tagName, 'SPAN', 'always in full, nothing to tap open');
    assert.equal(k.$('.ki-line-parts').getAttribute('aria-expanded'), null);
  } finally { await k.done(); }
});

// Owner 02.12.2026: "kiosk fortschritt immernoch nicht sauber" (a preset part with optional steps had its check at the
// start), "mach unter jede kategorie beim menü wie köfte im brot einen sauberen balken …", "ja aber in der breite von
// dem bestandteil".
test('page: a menu part gets its line and its check only once the guest went through its steps', async () => {
  const optional = { groups: [{ ...SAUCE.groups[0], minSelections: 0, isRequired: false }, { id: 'g-2', name: 'Zutaten', minSelections: 0, maxSelections: null, isRequired: false, freeSelectionCount: 0 }],
    items: [...SAUCE.items, { id: 'o-2', groupId: 'g-2', name: 'Tomate', chargeCents: 0, defaultSelected: false, maxQuantity: 1, sortOrder: 1 }] };
  const menu = { ...MENU, config: { ...MENU.config, products: { ...MENU.config.products, 'prod-1': { ...MENU.config.products['prod-1'], options: optional } } } };
  const k = await mountKiosk({ products: [MENU_PRODUCT, ...PRODUCTS], menus: [menu] });
  try {
    await k.click(k.$('.ki-start-btn'));
    await k.click([...k.win.document.querySelectorAll('.ki-menus .mc-hit')].find(b => b.textContent.includes('Köfte-Menü')));
    const lines = () => [...k.win.document.querySelectorAll('.menu-part-steps')].map(ol => [...ol.children].map(li => li.className).join(' '));
    const checks = () => [...k.win.document.querySelectorAll('.menu-part')].map(b => b.classList.contains('is-done'));
    const title = () => k.$('.menu-progress-title').textContent;
    assert.equal(title(), 'Schritt 1 von 3 · Zutaten für Köfte im Brot', 'the line over the parts stays');
    assert.equal(k.$('.menu-steps'), null, 'no bar');
    assert.deepEqual(lines(), ['is-current is-open', 'is-open'], 'Köfte im Brot: two segments (Zutaten, Soße), Getränk one');
    assert.deepEqual(checks(), [false, false], 'its steps pass already, but no check before the guest went through them');
    await k.click(k.button('WEITER'));
    assert.deepEqual(lines(), ['is-done is-current', 'is-open']);
    assert.deepEqual(checks(), [false, false], 'the current part has no check yet');
    await k.click(k.button('WEITER'));
    assert.equal(title(), 'Schritt 2 von 3 · Getränk wählen');
    assert.deepEqual(lines(), ['is-done is-done', 'is-current']);
    assert.deepEqual(checks(), [true, false], 'gone through: its check');
    await k.click(k.tile('Ayran'));
    assert.equal(title(), 'Schritt 3 von 3 · Übersicht');
    assert.deepEqual(lines(), ['is-done is-done', 'is-done']);
    assert.deepEqual(checks(), [true, true]);
    await k.click(k.$('.menu-part'));
    assert.equal(title(), 'Schritt 1 von 3 · Zutaten für Köfte im Brot', 'a tap on a part goes back to it');
    assert.deepEqual(lines(), ['is-current is-done', 'is-done'], 'what was gone through stays done');
    assert.deepEqual(checks(), [false, true]);
  } finally { await k.done(); }
});

// Owner 01.12.2026: "zeig im warenkorb auch das produktbild", "der user muss auch aus dem warenkorb entfernen können
// anzahl angeben und ändern können", "weiter zur bezahlung in grün".
test('page: a cart line shows its picture (else the placeholder), − n + and Entfernen; the price is quantity × unit price, the total follows', async () => {
  const k = await mountKiosk({ products: [MENU_PRODUCT, ...PRODUCTS], menus: [MENU] });
  try {
    await k.click(k.$('.ki-start-btn'));
    assert.ok(k.$('.ki-pay').disabled, 'nothing to pay yet');
    await k.click(k.button('Getränke'));
    await k.click(k.button('Ayran'));
    const lines = () => [...k.win.document.querySelectorAll('.ki-line')];
    const line = () => lines()[0];
    assert.ok(line().querySelector('.ki-line-img.is-empty img'), 'no photo: the shop\'s placeholder');
    assert.equal(line().querySelector('.ki-line-price').textContent, '2,50 €');
    await k.click(line().querySelector('button[aria-label="Ayran mehr"]'));
    await k.click(line().querySelector('button[aria-label="Ayran mehr"]'));
    assert.equal(line().querySelector('output').textContent, '3');
    assert.equal(line().querySelector('.ki-line-price').textContent, '7,50 €', '3 × 2,50 €');
    assert.ok(k.$('.ki-sum').textContent.includes('8,25'), '3 × 2,50 € and 3 × 0,25 € Pfand: ' + k.$('.ki-sum').textContent);
    await k.click(line().querySelector('button[aria-label="Ayran weniger"]'));
    assert.equal(line().querySelector('.ki-line-price').textContent, '5,00 €');
    await k.click(line().querySelector('button[aria-label="Ayran weniger"]'));
    await k.click(line().querySelector('button[aria-label="Ayran entfernen"]'));
    assert.equal(lines().length, 0, '− at 1 takes the line out');
    await k.click(k.button('Ayran'));
    await k.click(k.button('Köfte-Menü'));
    await k.click(k.tile('Knoblauch')); await k.click(k.button('WEITER')); await k.click(k.tile('Ayran'));
    await k.click(k.button('IN DEN WARENKORB'));
    assert.equal(lines().length, 2);
    assert.match(lines()[1].querySelector('.ki-line-img img').src, /menu-card\.webp/, 'a menu line shows its banner card');
    await k.click(lines()[0].querySelector('.ki-line-remove'));
    assert.equal(lines().length, 1, 'Entfernen takes the line out whatever its quantity');
    assert.ok(lines()[0].textContent.includes('Köfte-Menü'));
    assert.ok(k.$('.ki-sum').textContent.includes('12,25'), 'the total: ' + k.$('.ki-sum').textContent);
    assert.ok(!k.$('.ki-pay').disabled);
  } finally { await k.done(); }
});

test('page: card on the Solo, the amount from the server, "Danke! Deine Nr." with the receipt QR code, back to the start after 60 seconds', async () => {
  let polls = 0;
  const k = await mountKiosk({
    timing: { tickMs: 10, secondMs: 20 },
    worker: (url, body) => {
      if (url === '/api/kiosk/checkout') return ok({ idempotencyKey: body.idempotencyKey, status: 'pending', amountCents: 1165, bound: true });
      if (url === '/api/kiosk/checkout/status') { polls += 1; return ok(polls < 2 ? { status: 'pending' } : { status: 'successful', booked: true, orderNumber: 57, receiptUrl: RECEIPT_URL }); }
      return ok({});
    },
  });
  try {
    await orderKoefteAndAyran(k);
    await k.click(k.$('.ki-pay'));
    await k.click(k.button('Mit Karte zahlen'));
    const start = k.calls.find(c => c.url === '/api/kiosk/checkout');
    assert.equal(start.body.token, TOKEN);
    assert.equal(start.body.expectedTotalCents, 1165);
    assert.equal(start.body.amountCents, undefined, 'the kiosk sends no amount');
    assert.ok(k.text().includes('Bitte jetzt am Kartenterminal bezahlen'));
    for (let i = 0; i < 20 && !k.$('.ki-thanks'); i++) await k.settle(30);
    assert.ok(k.text().includes('Danke!') && k.text().includes('Deine Nr. 57'), k.text());
    assert.ok(k.$('.cd-qr svg'), 'receipt QR code');
    assert.equal(k.$('.cd-qr').getAttribute('class').includes('cd-qr-main'), true);
    for (let i = 0; i < 150 && !k.$('.ki-start-btn'); i++) await k.settle(20);
    assert.ok(k.$('.ki-start-btn'), 'start again after 60 (test) seconds');
  } finally { await k.done(); }
});

test('page: a declined card offers card again, the counter or back; the cart stays', async () => {
  const k = await mountKiosk({ worker: url => (url === '/api/kiosk/checkout' ? ok({ status: 'failed' }) : ok({})) });
  try {
    await orderKoefteAndAyran(k);
    await k.click(k.$('.ki-pay'));
    await k.click(k.button('Mit Karte zahlen'));
    assert.ok(k.text().includes('Die Zahlung hat nicht geklappt.'), k.text());
    assert.ok(k.button('Nochmal mit Karte') && k.button('An der Kasse bezahlen') && k.button('Zurück'));
    await k.click(k.button('Zurück'));
    assert.ok(k.$('.ki-sum').textContent.includes('11,65'), 'the cart is kept');
  } finally { await k.done(); }
});

test('page: a Solo that is not ready keeps the cart and offers the counter or back, never the card again', async () => {
  const k = await mountKiosk({ rpc: (name) => (name === 'place_kiosk_order_v1' ? { ok: true, orderNumber: 59, totalCents: 1165 } : null),
    worker: url => (url === '/api/kiosk/checkout' ? ok({ error: 'x', code: 'reader_not_ready' }, 409) : ok({})) });
  try {
    await orderKoefteAndAyran(k);
    await k.click(k.$('.ki-pay'));
    await k.click(k.button('Mit Karte zahlen'));
    assert.ok(k.text().includes('Bitte an der Kasse bezahlen'), k.text());
    assert.equal(k.button('Nochmal mit Karte'), undefined, 'no card again');
    assert.ok(k.button('Zurück'));
    await k.click(k.button('Zurück'));
    assert.ok(k.$('.ki-sum').textContent.includes('11,65'), 'the cart is kept');
    await k.click(k.$('.ki-pay'));
    assert.equal(k.button('Mit Karte zahlen'), undefined, 'the card choice is gone');
    await k.click(k.button('An der Kasse bezahlen'));
    assert.ok(k.text().includes('Deine Nr. 59'), k.text());
  } finally { await k.done(); }
});

test('page: the paying screen shows the amount the Solo charges (the server\'s), not the cart\'s', async () => {
  const k = await mountKiosk({ timing: { tickMs: 10, secondMs: 20 },
    worker: (url, body) => (url === '/api/kiosk/checkout' ? ok({ idempotencyKey: body.idempotencyKey, status: 'pending', amountCents: 1099 })
      : url === '/api/kiosk/checkout/status' ? ok({ status: 'cancelled', amountCents: 1099 }) : ok({})) });
  try {
    await orderKoefteAndAyran(k);
    await k.click(k.$('.ki-pay'));
    await k.click(k.button('Mit Karte zahlen'));
    assert.ok(k.$('.ki-paying-amount').textContent.includes('10,99'), k.$('.ki-paying-amount').textContent);
    for (let i = 0; i < 20 && !k.$('.ki-failed'); i++) await k.settle(30);
    assert.ok(k.text().includes('Die Zahlung wurde abgebrochen.'), k.text());
  } finally { await k.done(); }
});

test('page: without a Solo only "An der Kasse bezahlen"; a changed price sends the customer back to the order', async () => {
  const k = await mountKiosk({ view: { ...VIEW, cardReady: false },
    rpc: name => (name === 'place_kiosk_order_v1' ? new Response(JSON.stringify({ code: '22023', hint: 'price_changed', message: 'x' }), { status: 400 }) : null) });
  try {
    await orderKoefteAndAyran(k);
    await k.click(k.$('.ki-pay'));
    assert.equal(k.button('Mit Karte zahlen'), undefined);
    await k.click(k.button('An der Kasse bezahlen'));
    assert.ok(k.text().includes('Ein Preis hat sich gerade geändert'), k.text());
    assert.ok(k.$('.ki-products'), 'back on the order');
  } finally { await k.done(); }
});

// "Noch da?" with fake timers (node:test mock.timers on Date and setInterval, the page's 1-second tick): the real
// 120 + 20 seconds. setTimeout stays real, so the mocked fetch answers and the settling still run.
async function mountIdleKiosk(t, options = {}) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  const k = await mountKiosk(options);
  const React = require('react');
  k.wait = async seconds => { for (let i = 0; i < seconds; i++) await React.act(async () => { t.mock.timers.tick(1000); }); };
  k.touch = async () => { await React.act(async () => { k.win.document.body.dispatchEvent(new k.win.MouseEvent('pointerdown', { bubbles: true })); }); };
  const done = k.done;
  k.done = async () => { try { await done(); } finally { t.mock.timers.reset(); } };
  return k;
}

test('page: "Noch da?" only after 120 seconds without a touch, in the shop\'s look with a 20-second countdown; a touch closes it and keeps the order', async t => {
  const k = await mountIdleKiosk(t);
  try {
    await orderKoefteAndAyran(k);
    await k.wait(119);
    assert.equal(k.$('.ki-still'), null, 'not yet after 119 seconds');
    await k.wait(1);
    const dialog = k.$('.ki-still');
    assert.ok(dialog, 'asks after 120 seconds');
    assert.equal(dialog.getAttribute('role'), 'alertdialog');
    assert.ok(k.$('.ki-still-box').classList.contains('shop-ui'), 'the shop\'s Papier dialog');
    assert.equal(k.win.document.activeElement, k.$('.ki-still-box'), 'the dialog itself takes the focus');
    assert.equal(k.$('.ki-still .drawer-label').textContent, 'Kurze Frage');
    assert.equal(k.$('#ki-still-title').textContent, 'Noch da?');
    assert.equal(k.$('.ki-still-text').textContent, 'Deine Bestellung wird sonst gleich gelöscht.');
    assert.equal(k.$('.ki-still .add-button').textContent, 'WEITER BESTELLEN');
    assert.equal(k.$('.ki-still .menu-back-button').textContent, 'Neu starten');
    assert.equal(k.$('.ki-still-ring span').textContent, '20');
    await k.wait(5);
    assert.equal(k.$('.ki-still-ring span').textContent, '15', 'counts down');
    assert.equal(k.$('.ki-still-ring').getAttribute('aria-label'), '15 Sekunden');
    // A touch anywhere on it (here its veil) closes it; the order stays.
    await k.click(k.$('.ki-still'));
    assert.equal(k.$('.ki-still'), null, 'closed by the touch');
    assert.ok(k.$('.ki-sum').textContent.includes('11,65'), 'order kept');
    // The timer starts again from the touch: another full 120 seconds.
    await k.wait(119);
    assert.equal(k.$('.ki-still'), null);
    await k.wait(1);
    assert.ok(k.$('.ki-still'));
    await k.click(k.button('WEITER BESTELLEN'));
    assert.equal(k.$('.ki-still'), null, '"WEITER BESTELLEN" closes it');
    assert.ok(k.$('.ki-sum').textContent.includes('11,65'), 'order kept');
  } finally { await k.done(); }
});

test('page: every touch while ordering restarts the 120 seconds; without an answer the countdown ends in the reset', async t => {
  const k = await mountIdleKiosk(t);
  try {
    await orderKoefteAndAyran(k);
    await k.wait(100);
    await k.touch();
    await k.wait(100);
    assert.equal(k.$('.ki-still'), null, '200 seconds in all, but only 100 since the last touch');
    await k.wait(20);
    assert.ok(k.$('.ki-still'), '120 seconds after the touch');
    await k.wait(19);
    assert.equal(k.$('.ki-still-ring span').textContent, '1');
    assert.ok(k.$('.ki-sum'), 'still the order one second before the end');
    await k.wait(1);
    assert.equal(k.$('.ki-still'), null);
    assert.ok(k.$('.ki-start-btn'), 'started over after 20 seconds without an answer');
    await k.click(k.$('.ki-start-btn'));
    assert.ok(k.$('.ki-cart').textContent.includes('Noch nichts ausgewählt'), 'the cart is empty after the reset');
  } finally { await k.done(); }
});

test('page: "Neu starten" starts over at once', async t => {
  const k = await mountIdleKiosk(t);
  try {
    await orderKoefteAndAyran(k);
    await k.wait(120);
    // The finger on the dialog is its own touch: held through a tick, the dialog stays until the tap ends on its button.
    const React = require('react');
    await React.act(async () => { k.button('Neu starten').dispatchEvent(new k.win.MouseEvent('pointerdown', { bubbles: true })); });
    await k.wait(1);
    assert.ok(k.$('.ki-still'), 'still open under the finger');
    await k.click(k.button('Neu starten'));
    assert.equal(k.$('.ki-still'), null);
    assert.ok(k.$('.ki-start-btn'), 'the start screen');
    await k.click(k.$('.ki-start-btn'));
    assert.ok(k.$('.ki-cart').textContent.includes('Noch nichts ausgewählt'), 'the cart is empty');
  } finally { await k.done(); }
});

test('page: no "Noch da?" while the card is on the Solo nor on "Danke"; "Danke" ends after its 60 seconds as before', async t => {
  let paid = false;
  const k = await mountIdleKiosk(t, {
    worker: (url, body) => {
      if (url === '/api/kiosk/checkout') return ok({ idempotencyKey: body.idempotencyKey, status: 'pending', amountCents: 1165, bound: true });
      if (url === '/api/kiosk/checkout/status') return ok(paid ? { status: 'successful', booked: true, orderNumber: 57, receiptUrl: RECEIPT_URL } : { status: 'pending' });
      return ok({});
    },
  });
  try {
    await orderKoefteAndAyran(k);
    await k.click(k.$('.ki-pay'));
    await k.click(k.button('Mit Karte zahlen'));
    assert.ok(k.$('.ki-paying'), 'the card is on the Solo');
    // 115 seconds without a touch, still within the payment's own 2 minutes (no status poll in between: those wait on
    // the real setTimeout): the payment ends by itself, never by "Noch da?".
    await k.wait(115);
    assert.equal(k.$('.ki-still'), null, 'no "Noch da?" during the card payment');
    assert.ok(k.$('.ki-paying'));
    paid = true;
    for (let i = 0; i < 40 && !k.$('.ki-thanks'); i++) await k.settle(100);
    assert.ok(k.text().includes('Deine Nr. 57'), k.text());
    await k.wait(59);
    assert.equal(k.$('.ki-still'), null, 'no "Noch da?" on "Danke"');
    assert.ok(k.$('.ki-thanks'), '"Danke" stays its 60 seconds');
    await k.wait(1);
    assert.ok(k.$('.ki-start-btn'), 'then the start screen, as before');
  } finally { await k.done(); }
});

test('page: a disconnected kiosk ("Kiosk trennen") asks for a new code', async () => {
  const k = await mountKiosk({ view: null });
  try {
    assert.ok(k.text().includes('Kiosk koppeln'));
    assert.equal(k.win.localStorage.getItem(M.KIOSK_TOKEN_STORAGE), null);
  } finally { await k.done(); }
});

// ---------------------------------------------------------------------------------------------
// Fast start (kioskCache.ts, docs/KIOSK.md "Schnell starten")
// ---------------------------------------------------------------------------------------------
const K = await loadModule('../src/kioskCache.ts');
const DAY = 24 * 60 * 60_000;
function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { map, get length() { return map.size; }, key: i => [...map.keys()][i] ?? null,
    getItem: k => (map.has(k) ? map.get(k) : null), setItem: (k, v) => { map.set(k, String(v)); }, removeItem: k => { map.delete(k); } };
}
const keptCopies = (products = PRODUCTS, savedAt = Date.now()) => {
  const storage = memoryStorage();
  K.writeKioskView(TOKEN, VIEW, storage);
  K.writeKioskCatalog(TENANT, { categories: CATEGORIES, products, menus: [] }, savedAt, storage);
  return Object.fromEntries(storage.map);
};

test('fast start: the kept kiosk belongs to its pairing; the assortment is kept up to 7 days; a disconnect removes only the copies', () => {
  const storage = memoryStorage({ [M.KIOSK_TOKEN_STORAGE]: TOKEN, 'koefteman.theke.catalog.v1.x': '{}' });
  K.writeKioskView(TOKEN, VIEW, storage);
  assert.deepEqual(K.readKioskView(TOKEN, storage), VIEW);
  assert.equal(K.readKioskView('cd'.repeat(32), storage), null, 'another pairing starts without it');
  assert.ok(!storage.getItem(K.KIOSK_VIEW_STORAGE).includes(TOKEN), 'the token itself is not copied');
  K.writeKioskCatalog(TENANT, { categories: CATEGORIES, products: PRODUCTS, menus: [] }, 1000, storage);
  assert.deepEqual(K.readKioskCatalog(TENANT, 1000 + 6 * DAY, storage)?.products.map(p => p.id), ['prod-1', 'prod-2']);
  assert.equal(K.readKioskCatalog(TENANT, 1000 + 8 * DAY, storage), null, 'older than 7 days: waits for the database');
  assert.equal(K.readKioskCatalog('other', 1000, storage), null);
  storage.setItem(K.kioskCatalogKey('bad'), '{"savedAt":1,"categories":[],"products":"x","menus":[]}');
  assert.equal(K.readKioskCatalog('bad', 1, storage), null, 'malformed');
  K.writeKioskConfig({ supabaseUrl: 'https://x.supabase.co', anonKey: 'anon' }, storage);
  assert.deepEqual(K.readKioskConfig(storage), { supabaseUrl: 'https://x.supabase.co', anonKey: 'anon' });
  storage.setItem(K.KIOSK_CONFIG_STORAGE, '{"supabaseUrl":"javascript:x","anonKey":"a"}');
  assert.equal(K.readKioskConfig(storage), null);
  K.writeKioskFood(TENANT, FOOD, 1000, storage);
  assert.deepEqual(K.readKioskFood(TENANT, 1000 + 6 * DAY, storage)?.optionItems['o-1'], { allergens: ['a'], additives: [] }, 'the allergen information kept');
  assert.equal(K.readKioskFood(TENANT, 1000 + 8 * DAY, storage), null, 'older than 7 days: waits for the database');
  assert.equal(K.readKioskFood('other', 1000, storage), null);
  K.clearKioskCache(storage);
  assert.deepEqual([...storage.map.keys()].sort(), ['koefteman-kiosk-token', 'koefteman.theke.catalog.v1.x']);
});

test('fast start: a kiosk opened before shows the start screen and its products at once, never "Einen Moment"; the database\'s answer replaces them', async () => {
  let open;
  const gate = new Promise(resolve => { open = resolve; });
  const fresh = [{ ...PRODUCTS[0], price_cents: 990, selling_price_gross_cents: 990 }, { ...PRODUCTS[1], is_sold_out: true }];
  const k = await mountKiosk({ stored: keptCopies(), gate, products: fresh });
  try {
    assert.ok(k.$('.ki-start-btn'), 'the start screen before get_kiosk_v1 answered');
    await k.click(k.$('.ki-start-btn'));
    assert.ok(!k.text().includes('Einen Moment'), k.text());
    assert.ok(k.text().includes('Köfte im Brot') && k.text().includes('Ayran'), 'the kept products before the database answered');
    assert.ok(k.text().includes('8,90'));
    assert.ok(k.calls.some(c => c.url.includes('/rpc/get_storefront_menus_v1')), 'the assortment is read again in the background');
    open();
    await k.settle(); await k.settle();
    assert.ok(k.text().includes('9,90'), 'the fresh price');
    assert.ok(!k.button('Ayran'), 'a product sold out in the fresh data is gone');
    const kept = K.readKioskCatalog(TENANT, Date.now(), k.win.localStorage);
    assert.equal(kept.products[0].price_cents, 990, 'the fresh answer is kept for the next start');
  } finally { await k.done(); }
});

test('fast start: the very first start waits for the database with "Einen Moment" and keeps its answers', async () => {
  let open;
  const gate = new Promise(resolve => { open = resolve; });
  const k = await mountKiosk({ gate });
  try {
    assert.ok(k.text().includes('Einen Moment'));
    open();
    await k.settle(); await k.settle();
    assert.ok(k.$('.ki-start-btn'));
    assert.deepEqual(K.readKioskView(TOKEN, k.win.localStorage), VIEW);
    assert.deepEqual(K.readKioskCatalog(TENANT, Date.now(), k.win.localStorage)?.products.map(p => p.id), ['prod-1', 'prod-2']);
  } finally { await k.done(); }
});

test('fast start: a disconnected kiosk drops its kept copies and asks for a new code', async () => {
  const k = await mountKiosk({ view: null, stored: keptCopies() });
  try {
    assert.ok(k.text().includes('Kiosk koppeln'));
    assert.equal(k.win.localStorage.getItem(K.KIOSK_VIEW_STORAGE), null);
    assert.equal(k.win.localStorage.getItem(K.kioskCatalogKey(TENANT)), null);
  } finally { await k.done(); }
});

test('kiosk page (vite build output): kiosk.html loads only the kiosk, never the admin, the kitchen app or supabase-js', { timeout: 600000 }, async () => {
  const { build } = await import('vite');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const result = await build({ root, logLevel: 'silent', build: { write: false } });
  const output = (Array.isArray(result) ? result : [result]).flatMap(r => r.output);
  const file = name => output.find(o => o.fileName === name);
  const page = file('kiosk.html');
  assert.ok(page, 'dist/kiosk.html missing');
  const html = String(page.source);
  for (const meta of ['/kiosk.webmanifest', 'viewport-fit=cover', 'noindex']) assert.ok(html.includes(meta), meta);
  const src = html.match(/<script type="module"[^>]*src="\/([^"]+)"/)[1];
  const seen = new Set(); const walk = name => { if (seen.has(name)) return; seen.add(name); const f = file(name); for (const next of [...f.imports, ...f.dynamicImports]) walk(next); };
  walk(src);
  const modules = [...seen].flatMap(name => file(name).moduleIds.map(id => id.split('?')[0].replace(/\\/g, '/')));
  assert.ok(modules.some(id => id.endsWith('/src/Kiosk.tsx')), 'the kiosk is not bundled');
  for (const forbidden of ['/src/App.tsx', '/src/KitchenApp.tsx', '/src/Counter.tsx', '/src/main.tsx', '/src/worker.ts', '@supabase/supabase-js', '/src/sumupApi.ts'])
    assert.ok(!modules.some(id => id.includes(forbidden)), `the kiosk bundles ${forbidden}`);
});

// ---------------------------------------------------------------------------------------------
// Boards, Bestellungen, the Theke strip and the admin page
// ---------------------------------------------------------------------------------------------
const orderModel = await loadModule('../src/orderModel.ts');
const display = await loadModule('../src/orderDisplay.ts');

test('boards: a kiosk order is "Kiosk"; while it waits for the counter it is not in the kitchen; paid it is', () => {
  assert.equal(orderModel.typeLabel({ channel: 'kiosk', order_type: 'pickup' }), 'Kiosk');
  assert.ok(orderModel.ORDER_TYPE_FILTERS.some(f => f.value === 'kiosk' && f.label === 'Kiosk'));
  assert.ok(orderModel.matchesOrderType({ channel: 'kiosk', order_type: 'pickup' }, 'kiosk'));
  const open = { channel: 'kiosk', status: 'new', order_type: 'pickup', payment_method: 'card', payment_status: 'pending', order_items: [{ is_drink: false }] };
  assert.equal(display.awaitsKioskPayment(open), true);
  assert.equal(display.showsOnOpsBoard('kitchen', open), false, 'unpaid kiosk order in the kitchen');
  assert.equal(display.showsOnOpsBoard('kitchen', { ...open, payment_method: 'cash' }), false, 'whatever the method');
  const paid = { ...open, status: 'confirmed', payment_status: 'paid' };
  assert.equal(display.awaitsKioskPayment(paid), false);
  assert.equal(display.showsOnOpsBoard('kitchen', paid), true, 'paid kiosk order in the kitchen');
  assert.equal(display.kitchenChannelLabel(paid), 'Kiosk');
});

const OpenOrders = await loadModule('../src/KioskOpenOrders.tsx');
const Settings = await loadModule('../src/KioskSettings.tsx');

async function mountComponent(Component, props) {
  const { JSDOM } = require('jsdom');
  const win = new JSDOM('<!doctype html><body><div id="root"></div></body>', { url: 'https://admin.koefteman.example/', pretendToBeVisual: true }).window;
  const keys = ['window', 'document', 'localStorage', 'navigator', 'HTMLElement', 'Node', 'IS_REACT_ACT_ENVIRONMENT'];
  const saved = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) Object.defineProperty(globalThis, key, { value: key === 'IS_REACT_ACT_ENVIRONMENT' ? true : win[key], configurable: true, writable: true });
  const workerCalls = []; const prevFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => { workerCalls.push({ url: String(input), body: init.body ? JSON.parse(init.body) : null }); return ok({}); };
  const React = require('react'); const { createRoot } = require('react-dom/client');
  const root = createRoot(win.document.getElementById('root'));
  const settle = () => React.act(() => new Promise(resolve => setTimeout(resolve, 20)));
  await React.act(async () => { root.render(React.createElement(Component, props)); });
  await settle(); await settle();
  const button = text => [...win.document.querySelectorAll('button')].find(b => b.textContent.trim() === text || b.textContent.includes(text));
  const click = async el => { assert.ok(el, 'element to click'); await React.act(async () => { el.dispatchEvent(new win.MouseEvent('click', { bubbles: true })); }); await settle(); };
  return { win, settle, button, click, workerCalls, text: () => win.document.body.textContent,
    async done() { await React.act(async () => root.unmount()); globalThis.fetch = prevFetch; for (const [key, desc] of Object.entries(saved)) { if (desc) Object.defineProperty(globalThis, key, desc); else delete globalThis[key]; } win.close(); } };
}

test('Theke: open kiosk orders show with "Bar", "Karte", "Storno"; "Bar" takes the payment through the database', async () => {
  const rpcs = []; let open = [{ id: 'o-58', order_number: 58, total_cents: 1165, created_at: '2026-11-30T12:00:00Z' }];
  const query = { filters: [] };
  const db = {
    from(table) { const q = { select() { return q; }, eq(c, v) { query.filters.push([c, v]); return q; }, order() { return Promise.resolve({ data: table === 'orders' ? open : [], error: null }); } }; return q; },
    async rpc(name, args) { rpcs.push([name, args]); if (name === 'settle_kiosk_order_v1') open = []; return { data: { status: 'confirmed' }, error: null }; },
    auth: { async getSession() { return { data: { session: null } }; } },
  };
  const c = await mountComponent(OpenOrders.default, { db, tenantId: TENANT });
  try {
    assert.ok(c.text().includes('Kiosk · an der Kasse zahlen') && c.text().includes('Nr. 58') && c.text().includes('11,65'), c.text());
    assert.deepEqual(query.filters.slice(0, 4), [['tenant_id', TENANT], ['channel', 'kiosk'], ['status', 'new'], ['payment_status', 'pending']]);
    await c.click(c.button('Bar'));
    assert.deepEqual(rpcs.find(r => r[0] === 'settle_kiosk_order_v1')[1], { p_tenant_id: TENANT, p_order_id: 'o-58', p_payment_method: 'cash', p_source: 'admin_ui' });
    await c.settle();
    assert.equal(c.text(), '', 'nothing left to pay');
  } finally { await c.done(); }
});

test('Theke: a kiosk card payment left paid-but-unbooked or unclear shows with time, amount and lines; unclear is asked again with a back-off, "Buchen", "Erledigt" never for one still running at SumUp', async () => {
  const rpcs = [];
  const ISSUE_KEY = 'bbbbbbbb-0000-4000-8000-0000000000b2';
  const RUNNING_KEY = 'bbbbbbbb-0000-4000-8000-0000000000b3';
  const LOST_KEY = 'bbbbbbbb-0000-4000-8000-0000000000b4';
  let issues = [
    { id: 'kc-1', kioskId: KIOSK, idempotencyKey: IDEM, kioskName: 'Kiosk Eingang', createdAt: '2026-11-30T12:00:00Z', totalCents: 1165, state: 'paid', canHandle: true, unqueryable: false,
      lines: [{ name: 'Köfte im Brot', quantity: 1, options: ['Knoblauch'] }, { name: 'Ayran', quantity: 1, options: [] }] },
    { id: 'kc-2', kioskId: KIOSK, idempotencyKey: ISSUE_KEY, kioskName: 'Kiosk Eingang', createdAt: '2026-11-30T12:05:00Z', totalCents: 890, state: 'open', canHandle: true, unqueryable: false,
      lines: [{ name: 'Köfte im Brot', quantity: 1, options: [] }] },
    { id: 'kc-3', kioskId: KIOSK, idempotencyKey: RUNNING_KEY, kioskName: 'Kiosk Eingang', createdAt: '2026-11-30T12:06:00Z', totalCents: 250, state: 'open', canHandle: false, unqueryable: false,
      lines: [{ name: 'Ayran', quantity: 1, options: [] }] },
    { id: 'kc-4', kioskId: KIOSK, idempotencyKey: LOST_KEY, kioskName: 'Kiosk Eingang', createdAt: '2026-11-30T12:07:00Z', totalCents: 350, state: 'open', canHandle: true, unqueryable: true,
      lines: [{ name: 'Ayran', quantity: 1, options: [] }] },
  ];
  const db = {
    from() { const q = { select() { return q; }, eq() { return q; }, order() { return Promise.resolve({ data: [], error: null }); } }; return q; },
    async rpc(name, args) {
      rpcs.push([name, args]);
      if (name === 'list_kiosk_checkout_issues_v1') return { data: issues, error: null };
      if (name === 'kiosk_checkout_handled_v1') { issues = issues.filter(x => x.id !== args.p_checkout_id); return { data: true, error: null }; }
      return { data: null, error: null };
    },
    auth: { async getSession() { return { data: { session: { access_token: 'jwt' } } }; } },
  };
  const c = await mountComponent(OpenOrders.default, { db, tenantId: TENANT });
  try {
    const text = c.text();
    assert.ok(text.includes('Kartenzahlung bezahlt, nicht gebucht') && text.includes('11,65') && text.includes('Kiosk Eingang')
      && text.includes('1× Köfte im Brot (Knoblauch)') && text.includes('1× Ayran'), text);
    assert.ok(text.includes('Kartenzahlung unklar') && text.includes('8,90'), text);
    assert.deepEqual(rpcs.find(r => r[0] === 'list_kiosk_checkout_issues_v1')[1], { p_tenant_id: TENANT, p_source: 'admin_ui' });
    // The unclear one is asked at SumUp again by itself; the paid one only on "Buchen".
    const asked = c.workerCalls.filter(w => w.url === '/api/kiosk/checkout/resolve').map(w => w.body.idempotencyKey);
    assert.ok(asked.includes(ISSUE_KEY) && asked.includes(RUNNING_KEY) && !asked.includes(IDEM), JSON.stringify(asked));
    assert.ok(!asked.includes(LOST_KEY), 'a checkout SumUp no longer knows is not asked again');
    const lost = [...c.win.document.querySelectorAll('.theke-kiosk-issue')].find(e => e.textContent.includes('3,50'));
    assert.ok(lost.textContent.includes('Kartenzahlung nicht mehr prüfbar – bitte im SumUp-Konto prüfen'), lost.textContent);
    assert.ok([...lost.querySelectorAll('button')].some(b => b.textContent.includes('Erledigt')), '"Erledigt" once it can no longer be queried');
    const running = [...c.win.document.querySelectorAll('.theke-kiosk-issue')].find(e => e.textContent.includes('2,50'));
    assert.ok(running.textContent.includes('Kartenzahlung unklar – noch nicht bestätigt'), running.textContent);
    assert.ok(![...running.querySelectorAll('button')].some(b => b.textContent.includes('Erledigt')), 'no "Erledigt" while SumUp may still take the card');
    await c.click(c.button('Buchen'));
    const askedAgain = c.workerCalls.filter(w => w.url === '/api/kiosk/checkout/resolve' && w.body.idempotencyKey !== IDEM).length;
    assert.equal(askedAgain, 2, 'the next read does not ask SumUp again before the back-off');
    assert.deepEqual(c.workerCalls.find(w => w.url === '/api/kiosk/checkout/resolve' && w.body.idempotencyKey === IDEM)?.body,
      { tenantId: TENANT, kioskId: KIOSK, idempotencyKey: IDEM, source: 'admin_ui' });
    await c.click([...[...c.win.document.querySelectorAll('.theke-kiosk-issue')].find(e => e.textContent.includes('bezahlt'))
      .querySelectorAll('button')].find(b => b.textContent.includes('Erledigt')));
    assert.deepEqual(rpcs.find(r => r[0] === 'kiosk_checkout_handled_v1')[1], { p_tenant_id: TENANT, p_checkout_id: 'kc-1', p_source: 'admin_ui' });
    assert.ok(!c.text().includes('bezahlt, nicht gebucht'), 'gone after "Erledigt"');
  } finally { await c.done(); }
});

test('admin: Betrieb › Kiosk pairs a kiosk with a code, pairs its own Solo through the Worker and disconnects it', async () => {
  const rpcs = [];
  let kiosks = [{ id: KIOSK, name: 'Kiosk Eingang', createdAt: '2026-11-30T10:00:00Z', lastSeenAt: '2026-11-30T11:59:00Z', online: true,
    readerId: null, readerName: null, readerModel: null, cardReady: false }];
  const db = {
    async rpc(name, args) {
      rpcs.push([name, args]);
      if (name === 'list_kiosks_v1') return { data: kiosks, error: null };
      if (name === 'create_kiosk_pairing_v1') return { data: { code: '482913', expiresAt: '2026-11-30T12:10:00Z', name: args.p_name }, error: null };
      if (name === 'revoke_kiosk_v1') { kiosks = []; return { data: true, error: null }; }
      return { data: null, error: null };
    },
    auth: { async getSession() { return { data: { session: { access_token: 'jwt' } } }; } },
  };
  const c = await mountComponent(Settings.default, { db, tenantId: TENANT, role: 'owner' });
  try {
    assert.ok(c.text().includes('Kiosk Eingang') && c.text().includes('Online') && c.text().includes('Kein Solo'), c.text());
    await c.click(c.button('Code erzeugen'));
    assert.ok(c.text().includes('482913'));
    assert.equal(rpcs.find(r => r[0] === 'create_kiosk_pairing_v1')[1].p_tenant_id, TENANT);
    await c.click(c.button('Solo koppeln'));
    const React = require('react');
    const input = [...c.win.document.querySelectorAll('input')].find(i => i.placeholder === '8–9 Zeichen');
    await React.act(async () => { const setter = Object.getOwnPropertyDescriptor(c.win.HTMLInputElement.prototype, 'value').set; setter.call(input, 'ab12-cd34'); input.dispatchEvent(new c.win.Event('input', { bubbles: true })); });
    await c.click([...c.win.document.querySelectorAll('button')].find(b => b.textContent === 'Koppeln'));
    assert.deepEqual(c.workerCalls.at(-1), { url: '/api/kiosk/solo/pair', body: { tenantId: TENANT, kioskId: KIOSK, pairingCode: 'AB12CD34', source: 'admin_ui' } });
    await c.click(c.button('Kiosk trennen'));
    assert.ok(c.text().includes('trennen?'), 'asks first');
    await c.click([...c.win.document.querySelectorAll('button')].filter(b => b.textContent === 'Kiosk trennen').at(-1));
    assert.deepEqual(rpcs.find(r => r[0] === 'revoke_kiosk_v1')[1], { p_tenant_id: TENANT, p_kiosk_id: KIOSK, p_source: 'admin_ui' });
    assert.ok(c.text().includes('Noch kein Kiosk'));
  } finally { await c.done(); }
  const staff = await mountComponent(Settings.default, { db, tenantId: TENANT, role: 'staff' });
  try { assert.ok(staff.text().includes('nur Inhaber und Admins')); assert.equal(staff.button('Code erzeugen'), undefined); } finally { await staff.done(); }
});
