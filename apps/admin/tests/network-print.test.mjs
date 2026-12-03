// Receipts on the Epson network printer from the Theke and Bestellungen (apps/admin/src/networkPrint.ts, thekePrint.ts,
// docs/EPSON_NETZDRUCK.md): the receipt is queued where PassPRNT opened before; PassPRNT prints only without an
// assigned printer or after the fallback window, claimed once; a receipt never prints twice and printing never books
// a second sale. No network: the database and the Worker are stubs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './load-module.mjs';

const net = await loadModule('../src/networkPrint.ts');
const thekePrint = await loadModule('../src/thekePrint.ts');

const TENANT = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const FAST = { fallbackMs: 30, pollMs: 5, leaseWaitMs: 60 };
let orderSeq = 0;
const nextOrderId = () => `dddddddd-0000-4000-8000-${String(++orderSeq).padStart(12, '0')}`;
const job = (over = {}) => ({ id: 'j1', status: 'pending', lastErrorCode: null, lastError: null, fallbackAt: null, ...over });
const ISSUED = { enabled: true, receipts: [{ kind: 'sale', status: 'issued', externalId: '9001' }] };

// A database stub: request_order_print_v1 answers `request`; order_print_job_v1 answers from `reads` in turn (the last
// one repeats), a fallback claim from `claim`. Every call is recorded.
function stubDb({ request = { status: 'no_printer', queued: false, job: null }, reads = [], claim = null, receipt = ISSUED } = {}) {
  const calls = [];
  let read = 0;
  return {
    calls,
    auth: { getSession: async () => ({ data: { session: { access_token: 'jwt' } } }) },
    async rpc(name, args) {
      calls.push({ name, args });
      if (name === 'request_order_print_v1') return typeof request === 'function' ? request(args) : { data: request, error: null };
      if (name === 'order_receipt_v1') return { data: receipt, error: null };
      if (name === 'order_print_job_v1') {
        if (args.p_fallback) return claim ?? { data: { status: 'cancelled', fallback: true, job: job({ status: 'cancelled', fallbackAt: 'now' }) }, error: null };
        const answer = reads[Math.min(read++, reads.length - 1)];
        return { data: { status: answer.status, fallback: false, job: answer }, error: null };
      }
      return { data: null, error: null };
    },
  };
}

// Window, fetch and sessionStorage stubs for one print run; returns what PassPRNT opened and which URLs were fetched.
async function withBrowser(fn) {
  const opened = [];
  const fetched = [];
  const store = new Map();
  let href = 'https://admin.koefteman.example/theke';
  const saved = { window: globalThis.window, fetch: globalThis.fetch, sessionStorage: globalThis.sessionStorage };
  globalThis.window = { location: { get href() { return href; }, set href(v) { opened.push(String(v)); href = String(v); } } };
  globalThis.sessionStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
  globalThis.fetch = async (input) => {
    fetched.push(String(input));
    if (String(input) === '/api/hellocash/receipts/print') {
      return new Response(JSON.stringify({ url: 'https://admin.koefteman.example/api/hellocash/receipts/print-file?t=signed' }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  };
  try {
    return await fn({ opened, fetched, store });
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
}

const kitchenOrder = id => ({
  id, order_number: 41, order_type: 'pickup', channel: 'online', payment_method: 'cash', notes: null, total_cents: 750,
  order_items: [{ id: 'i1', order_id: id, product_name: 'Köfte', quantity: 1, options: [], line_total_cents: 750, preparation_note: null }],
});

test('request: receipt kind, reprint and source go to request_order_print_v1; no printer, an error or an odd answer mean PassPRNT', async () => {
  const db = stubDb();
  assert.deepEqual(await net.requestNetworkPrint(db, TENANT, 'o1', 'fiscal'), { kind: 'passprnt' });
  assert.deepEqual(db.calls[0], { name: 'request_order_print_v1', args: { p_tenant_id: TENANT, p_order_id: 'o1', p_kind: 'fiscal', p_reprint: false, p_source: 'admin_ui' } });
  await net.requestNetworkPrint(db, TENANT, 'o1', 'kitchen', true);
  assert.equal(db.calls[1].args.p_kind, 'kitchen');
  assert.equal(db.calls[1].args.p_reprint, true);
  for (const request of [
    () => ({ data: null, error: { message: 'function request_order_print_v1 does not exist' } }),
    () => { throw new Error('offline'); },
    { enabled: true, receipts: [] },
    { status: 'pending', job: { id: 7 } },
  ]) assert.deepEqual(await net.requestNetworkPrint(stubDb({ request }), TENANT, 'o1', 'fiscal'), { kind: 'passprnt' });
});

test('job states: waiting or held = queued, printed, taken over elsewhere, outcome unknown = failed, printer error = handover', () => {
  assert.equal(net.networkJobState(job()).kind, 'queued');
  assert.equal(net.networkJobState(job({ status: 'leased' })).kind, 'queued');
  assert.equal(net.networkJobState(job({ status: 'printed' })).kind, 'printed');
  assert.equal(net.networkJobState(job({ status: 'cancelled', fallbackAt: '2026-10-28T12:00:00Z' })).kind, 'elsewhere');
  const unknown = net.networkJobState(job({ status: 'failed', lastErrorCode: 'outcome_unknown', lastError: 'Bitte am Drucker prüfen.' }));
  assert.deepEqual(unknown, { kind: 'failed', message: 'Bitte am Drucker prüfen.' });
  assert.equal(net.networkJobState(job({ status: 'failed', lastErrorCode: 'EPTR_REC_EMPTY' })).kind, 'handover');
  assert.equal(net.networkJobState(job({ status: 'cancelled', lastErrorCode: 'printer_disabled' })).kind, 'handover');
  assert.equal(net.NETWORK_PRINT_FALLBACK_MS, 15000);
});

test('wait: printed within the window never claims PassPRNT', async () => {
  const db = stubDb({ reads: [job(), job({ status: 'leased' }), job({ status: 'printed' })] });
  assert.deepEqual(await net.awaitNetworkPrint(db, TENANT, job(), FAST), { kind: 'printed' });
  assert.ok(!db.calls.some(c => c.args.p_fallback), 'claimed a fallback');
});

test('wait: still waiting after the window -> one fallback claim, PassPRNT for the winner only', async () => {
  const db = stubDb({ reads: [job()] });
  assert.deepEqual(await net.awaitNetworkPrint(db, TENANT, job(), FAST), { kind: 'passprnt' });
  assert.equal(db.calls.filter(c => c.args.p_fallback).length, 1);
  const lost = stubDb({ reads: [job()], claim: { data: { status: 'cancelled', fallback: false, job: job({ status: 'cancelled', fallbackAt: 'now' }) }, error: null } });
  assert.deepEqual(await net.awaitNetworkPrint(lost, TENANT, job(), FAST), { kind: 'elsewhere' });
});

test('wait: the printer took the job just before the claim -> wait for its outcome, never PassPRNT on top', async () => {
  const db = stubDb({
    reads: [job({ status: 'leased' }), job({ status: 'printed' })],
    claim: { data: { status: 'leased', fallback: false, job: job({ status: 'leased' }) }, error: null },
  });
  assert.deepEqual(await net.awaitNetworkPrint(db, TENANT, job(), FAST), { kind: 'printed' });
  const held = stubDb({ reads: [job({ status: 'leased' })] });
  const outcome = await net.awaitNetworkPrint(held, TENANT, job({ status: 'leased' }), FAST);
  assert.equal(outcome.kind, 'failed');
  assert.match(outcome.message, /am Drucker prüfen/);
  assert.ok(!held.calls.some(c => c.args.p_fallback), 'claimed a job the printer holds');
});

test('wait: a printer error hands over at once; an unreadable claim fails instead of risking a second print', async () => {
  const db = stubDb();
  assert.deepEqual(await net.awaitNetworkPrint(db, TENANT, job({ status: 'failed', lastErrorCode: 'EPTR_REC_EMPTY' }), FAST), { kind: 'passprnt' });
  const broken = stubDb({ reads: [job()], claim: { data: null, error: { message: 'offline' } } });
  const outcome = await net.awaitNetworkPrint(broken, TENANT, job(), FAST);
  assert.equal(outcome.kind, 'failed');
});

test('Theke receipt with a network printer: printed there, no PassPRNT, no print URL, no second sale', async () => {
  const orderId = nextOrderId();
  await withBrowser(async ({ opened, fetched }) => {
    const db = stubDb({ request: { status: 'pending', queued: true, job: job() }, reads: [job({ status: 'printed' })] });
    const result = await thekePrint.printThekeReceipt(db, TENANT, orderId, { orderNumber: 5, totalCents: 750, pay: 'cash' }, { timing: FAST });
    assert.equal(result.status, 'printed');
    assert.deepEqual(opened, []);
    assert.ok(!fetched.includes('/api/hellocash/receipts/print'), fetched.join());
    assert.deepEqual([...new Set(db.calls.map(c => c.name))].sort(), ['order_print_job_v1', 'order_receipt_v1', 'request_order_print_v1']);
    assert.equal(thekePrint.readThekeLastPrint(TENANT)?.status, 'printed');
    assert.equal(thekePrint.printSuccessText('printed'), 'Bon am Netzwerkdrucker gedruckt.');
  });
});

test('Theke receipt the printer has not printed in time: PassPRNT once with the booked invoice', async () => {
  const orderId = nextOrderId();
  await withBrowser(async ({ opened, fetched }) => {
    const db = stubDb({ request: { status: 'pending', queued: true, job: job() }, reads: [job()] });
    const result = await thekePrint.printThekeReceipt(db, TENANT, orderId, { orderNumber: 6, totalCents: 750, pay: 'card' }, { timing: FAST });
    assert.equal(result.status, 'sent');
    assert.equal(opened.length, 1);
    assert.ok(opened[0].startsWith('starpassprnt://') && opened[0].includes(encodeURIComponent('print-file?t=signed')), opened[0]);
    assert.equal(fetched.filter(u => u === '/api/hellocash/receipts/print').length, 1);
    assert.equal(db.calls.filter(c => c.args.p_fallback).length, 1);
  });
});

test('Theke receipt already printed or taken over: an automatic run (reload, resume) prints nothing again', async () => {
  for (const [answer, status] of [[job({ status: 'printed' }), 'printed'], [job({ status: 'cancelled', fallbackAt: 'now' }), 'sent']]) {
    const orderId = nextOrderId();
    await withBrowser(async ({ opened }) => {
      const db = stubDb({ request: { status: answer.status, queued: false, job: answer } });
      const result = await thekePrint.printThekeReceipt(db, TENANT, orderId, undefined, { timing: FAST });
      assert.equal(result.status, status);
      assert.deepEqual(opened, []);
      assert.ok(!db.calls.some(c => c.name === 'order_receipt_v1' || c.name === 'order_print_job_v1'), db.calls.map(c => c.name).join());
    });
  }
});

test('Theke receipt: concurrent runs for one order share one job; "Erneut drucken" asks for a reprint', async () => {
  const orderId = nextOrderId();
  await withBrowser(async ({ opened }) => {
    const db = stubDb({ request: { status: 'pending', queued: true, job: job() }, reads: [job({ status: 'printed' })] });
    const [a, b] = await Promise.all([
      thekePrint.printThekeReceipt(db, TENANT, orderId, undefined, { timing: FAST }),
      thekePrint.printThekeReceipt(db, TENANT, orderId, undefined, { timing: FAST, reprint: true }),
    ]);
    assert.equal(a, b);
    assert.equal(db.calls.filter(c => c.name === 'request_order_print_v1').length, 1);
    await thekePrint.printThekeReceipt(db, TENANT, orderId, undefined, { timing: FAST, reprint: true });
    assert.equal(db.calls.filter(c => c.name === 'request_order_print_v1').at(-1).args.p_reprint, true);
    assert.deepEqual(opened, []);
  });
});

test('Theke receipt skipped terminally: queued job is released via p_fallback so Erneut can enqueue fresh', async () => {
  const orderId = nextOrderId();
  await withBrowser(async ({ opened }) => {
    const db = stubDb({ request: { status: 'pending', queued: true, job: job() }, receipt: { enabled: true, receipts: [{ kind: 'sale', status: 'skipped', externalId: null, errorMessage: 'aus' }] } });
    const result = await thekePrint.printThekeReceipt(db, TENANT, orderId, undefined, { timing: FAST });
    assert.equal(result.status, 'skipped');
    assert.ok(!result.retryable);
    assert.deepEqual(opened, []);
    assert.equal(db.calls.filter(c => c.name === 'order_print_job_v1' && c.args.p_fallback).length, 1);
  });
});

test('Theke receipt soft-failed (retryable): queued job stays for reissue, no PassPRNT', async () => {
  const orderId = nextOrderId();
  await withBrowser(async ({ opened }) => {
    const db = stubDb({
      request: { status: 'pending', queued: true, job: job() },
      receipt: { enabled: true, receipts: [{ kind: 'sale', status: 'failed', externalId: null, errorMessage: 'payment_type' }] },
    });
    const result = await thekePrint.printThekeReceipt(db, TENANT, orderId, undefined, { timing: FAST });
    assert.equal(result.status, 'failed');
    assert.equal(result.retryable, true);
    assert.deepEqual(opened, []);
    assert.ok(!db.calls.some(c => c.args?.p_fallback), 'handed a job over');
  });
});

test('Theke receipt issued without HelloCash id: queued job released via p_fallback, no PassPRNT', async () => {
  const orderId = nextOrderId();
  await withBrowser(async ({ opened }) => {
    const db = stubDb({
      request: { status: 'pending', queued: true, job: job() },
      receipt: { enabled: true, receipts: [{ kind: 'sale', status: 'issued', externalId: null }] },
    });
    const result = await thekePrint.printThekeReceipt(db, TENANT, orderId, undefined, { timing: FAST });
    assert.equal(result.status, 'failed');
    assert.ok(!result.retryable);
    assert.deepEqual(opened, []);
    assert.equal(db.calls.filter(c => c.name === 'order_print_job_v1' && c.args.p_fallback).length, 1);
  });
});

test('Theke receipt whose outcome is unknown: failed with the hint to check the printer, no PassPRNT', async () => {
  const orderId = nextOrderId();
  await withBrowser(async ({ opened }) => {
    const db = stubDb({ request: { status: 'pending', queued: true, job: job() }, reads: [job({ status: 'leased' }), job({ status: 'failed', lastErrorCode: 'outcome_unknown', lastError: 'Bitte am Drucker prüfen.' })] });
    const result = await thekePrint.printThekeReceipt(db, TENANT, orderId, undefined, { timing: FAST });
    assert.equal(result.status, 'failed');
    assert.equal(result.message, 'Bitte am Drucker prüfen.');
    assert.ok(!result.retryable, 'an unknown outcome must not auto-retry');
    assert.deepEqual(opened, []);
  });
});

test('kitchen ticket with a network printer: printed there; without one or after the window via PassPRNT html= once', async () => {
  await withBrowser(async ({ opened }) => {
    const printed = stubDb({ request: { status: 'pending', queued: true, job: job() }, reads: [job({ status: 'printed' })] });
    assert.equal((await thekePrint.printKitchenTicket(printed, TENANT, kitchenOrder(nextOrderId()), { timing: FAST })).status, 'printed');
    assert.deepEqual(opened, []);
    const late = stubDb({ request: { status: 'pending', queued: true, job: job() }, reads: [job()] });
    assert.equal((await thekePrint.printKitchenTicket(late, TENANT, kitchenOrder(nextOrderId()), { timing: FAST })).status, 'sent');
    assert.equal(opened.length, 1);
    assert.ok(opened[0].includes('html='));
    const none = stubDb();
    assert.equal((await thekePrint.printKitchenTicket(none, TENANT, kitchenOrder(nextOrderId()))).status, 'sent');
    assert.equal(opened.length, 2);
    assert.equal(thekePrint.readThekeLastPrint(TENANT)?.kind, 'kitchen');
  });
});

// Without an open tablet the database queues the online receipts itself (202610291401_epson_server_print.sql). A
// tablet that opens Bestellungen later asks as before and gets the server's job back (queued false): it watches that
// job, never queues a second one, and keeps the PassPRNT fallback only while it is open.
const serverJob = (over = {}) => job({ id: 'server-job', ...over });

test('Bestellungen adopts the server job of a prepaid order: printed at the printer, no second job, no PassPRNT', async () => {
  const orderId = nextOrderId();
  await withBrowser(async ({ opened, fetched }) => {
    const db = stubDb({ request: { status: 'pending', queued: false, job: serverJob() }, reads: [serverJob({ status: 'printed' })] });
    const result = await thekePrint.printThekeReceipt(db, TENANT, orderId, undefined, { timing: FAST });
    assert.equal(result.status, 'printed');
    assert.deepEqual(opened, []);
    assert.ok(!fetched.includes('/api/hellocash/receipts/print'), fetched.join());
    assert.equal(db.calls.filter(c => c.name === 'request_order_print_v1').length, 1);
    assert.ok(db.calls.filter(c => c.name === 'order_print_job_v1').every(c => c.args.p_job_id === 'server-job' && !c.args.p_fallback));
  });
});

test('Bestellungen opened after the server printed: kitchen ticket and till receipt are not printed again', async () => {
  await withBrowser(async ({ opened }) => {
    const kitchen = stubDb({ request: { status: 'printed', queued: false, job: serverJob({ status: 'printed' }) } });
    assert.equal((await thekePrint.printKitchenTicket(kitchen, TENANT, kitchenOrder(nextOrderId()), { timing: FAST })).status, 'printed');
    const fiscal = stubDb({ request: { status: 'printed', queued: false, job: serverJob({ status: 'printed' }) } });
    assert.equal((await thekePrint.printThekeReceipt(fiscal, TENANT, nextOrderId(), undefined, { timing: FAST })).status, 'printed');
    assert.deepEqual(opened, []);
    for (const db of [kitchen, fiscal]) {
      assert.deepEqual(db.calls.map(c => c.name), ['request_order_print_v1']);
      assert.equal(db.calls[0].args.p_reprint, false);
    }
  });
});

test('Bestellungen open while the printer does not print the server job: the tablet takes it over to PassPRNT once', async () => {
  await withBrowser(async ({ opened }) => {
    const kitchen = stubDb({ request: { status: 'pending', queued: false, job: serverJob() }, reads: [serverJob()] });
    assert.equal((await thekePrint.printKitchenTicket(kitchen, TENANT, kitchenOrder(nextOrderId()), { timing: FAST })).status, 'sent');
    assert.equal(opened.length, 1);
    assert.ok(opened[0].includes('html='));
    const claims = kitchen.calls.filter(c => c.args.p_fallback);
    assert.equal(claims.length, 1);
    assert.equal(claims[0].args.p_job_id, 'server-job');
    // Another tablet took the server job over first: nothing opens here.
    const lost = stubDb({
      request: { status: 'pending', queued: false, job: serverJob() }, reads: [serverJob()],
      claim: { data: { status: 'cancelled', fallback: false, job: serverJob({ status: 'cancelled', fallbackAt: 'now' }) }, error: null },
    });
    assert.equal((await thekePrint.printThekeReceipt(lost, TENANT, nextOrderId(), undefined, { timing: FAST })).status, 'sent');
    assert.equal(opened.length, 1);
  });
});

// The mPOP cash drawer: PassPRNT gets drawer=after only for a till receipt whose booked sale was paid in cash; card,
// Stripe, PayPal and kitchen tickets print with drawer=off (without the parameter PassPRNT's own setting opens it).
test('PassPRNT opens the cash drawer only for a cash till receipt, never for card, online or kitchen tickets', async () => {
  const sale = paymentMethod => ({ enabled: true, receipts: [{ kind: 'sale', status: 'issued', externalId: '9001', paymentMethod }] });
  for (const [paymentMethod, drawer] of [['cash', 'after'], ['card', 'off'], ['stripe', 'off'], ['paypal', 'off']]) {
    await withBrowser(async ({ opened }) => {
      const db = stubDb({ receipt: sale(paymentMethod) });
      const pay = paymentMethod === 'cash' || paymentMethod === 'card' ? paymentMethod : undefined;
      const result = await thekePrint.printThekeReceipt(db, TENANT, nextOrderId(), { orderNumber: 8, totalCents: 750, pay });
      assert.equal(result.status, 'sent');
      assert.equal(opened.length, 1);
      const params = new URLSearchParams(opened[0].split('?')[1]);
      assert.deepEqual(params.getAll('drawer'), [drawer], `${paymentMethod}: ${opened[0]}`);
    });
  }
  await withBrowser(async ({ opened }) => {
    for (const payment_method of ['cash', 'card']) {
      const result = await thekePrint.printKitchenTicket(stubDb(), TENANT, { ...kitchenOrder(nextOrderId()), payment_method });
      assert.equal(result.status, 'sent');
    }
    assert.equal(opened.length, 2);
    for (const uri of opened) assert.deepEqual(new URLSearchParams(uri.split('?')[1]).getAll('drawer'), ['off'], uri);
  });
});

test('"Erneut drucken" of a cash till receipt keeps the cash drawer shut; the first (resumed) print opens it', async () => {
  const sale = { enabled: true, receipts: [{ kind: 'sale', status: 'issued', externalId: '9001', paymentMethod: 'cash' }] };
  for (const [opts, drawer] of [[{ reprint: true }, 'off'], [{}, 'after']]) {
    await withBrowser(async ({ opened }) => {
      const result = await thekePrint.printThekeReceipt(stubDb({ receipt: sale }), TENANT, nextOrderId(), { orderNumber: 8, totalCents: 750, pay: 'cash' }, opts);
      assert.equal(result.status, 'sent');
      assert.equal(opened.length, 1);
      assert.deepEqual(new URLSearchParams(opened[0].split('?')[1]).getAll('drawer'), [drawer], opened[0]);
    });
  }
});
