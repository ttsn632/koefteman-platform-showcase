// Star PassPRNT URI builder and Theke print wait/open helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './load-module.mjs';

const passprnt = await loadModule('../src/passprnt.ts');
const thekePrint = await loadModule('../src/thekePrint.ts');

const TENANT_A = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const TENANT_B = 'bbbbbbbb-0000-4000-8000-0000000000b1';

function mockSessionStorage() {
  const store = new Map();
  return {
    store,
    api: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    },
  };
}

test('buildStarPassPrntUri encodes url payload and back', () => {
  const uri = passprnt.buildStarPassPrntUri(
    { kind: 'url', url: 'https://admin.koefteman.example/api/hellocash/receipts/print-file?t=abc' },
    'https://admin.koefteman.example/theke',
  );
  assert.ok(uri.startsWith('starpassprnt://v1/print/nopreview?'));
  assert.ok(uri.includes('back=' + encodeURIComponent('https://admin.koefteman.example/theke')));
  assert.ok(uri.includes('url=' + encodeURIComponent('https://admin.koefteman.example/api/hellocash/receipts/print-file?t=abc')));
  assert.ok(uri.includes('size=2'));
  assert.ok(!uri.includes('size=2w7'));
  assert.equal(passprnt.PASSPRNT_SIZE_MPOP, '2');
  assert.ok(!uri.includes('html='));
  assert.ok(!uri.includes('pdf='));
});

test('currentAdminPassPrntBackUrl is window.location.href without prior passprnt callback params', () => {
  const original = globalThis.window;
  globalThis.window = {
    location: { href: 'https://admin.koefteman.example/?passprnt_code=0&passprnt_message=Success&x=1' },
  };
  try {
    const back = passprnt.currentAdminPassPrntBackUrl();
    assert.equal(back, 'https://admin.koefteman.example/?x=1');
  } finally {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  }
});

test('readPassPrntCallback parses code and message', () => {
  assert.deepEqual(
    passprnt.readPassPrntCallback('https://admin.koefteman.example/?passprnt_code=0&passprnt_message=SUCCESS'),
    { code: 0, message: 'SUCCESS' },
  );
  assert.deepEqual(
    passprnt.readPassPrntCallback('https://admin.koefteman.example/'),
    { code: null, message: null },
  );
});

test('isPassPrntPaperEmpty / passPrntPaperEmptyHint only for explicit paper messages', () => {
  assert.equal(passprnt.isPassPrntPaperEmpty({ code: 0, message: 'SUCCESS' }), false);
  assert.equal(passprnt.passPrntPaperEmptyHint({ code: 0, message: 'SUCCESS' }), null);
  // Generic offline (paper empty is one of several causes) must not claim Rolle leer.
  assert.equal(passprnt.isPassPrntPaperEmpty({
    code: 5, message: 'ERROR_DEVICE_OFFLINE_BEGINCHECKEDBLOCK',
  }), false);
  assert.equal(passprnt.passPrntPaperEmptyHint({
    code: 5, message: 'The device is offline',
  }), null);
  assert.equal(passprnt.isPassPrntPaperEmpty({ code: 7, message: 'paper empty' }), true);
  assert.match(passprnt.passPrntPaperEmptyHint({ code: null, message: 'Rolle leer' }) ?? '', /Rolle leer/);
  assert.match(passprnt.passPrntPaperEmptyHint({ code: null, message: 'Paper end detected' }) ?? '', /Rolle leer/);
});

test('clearPassPrntCallbackFromLocation strips passprnt_* via replaceState', () => {
  const original = globalThis.window;
  let href = 'https://admin.koefteman.example/?passprnt_code=5&passprnt_message=paper%20empty&x=1';
  const replaced = [];
  globalThis.window = {
    location: { get href() { return href; } },
    history: {
      state: null,
      replaceState(_s, _t, url) {
        replaced.push(String(url));
        href = String(url);
      },
    },
  };
  try {
    passprnt.clearPassPrntCallbackFromLocation();
    assert.equal(replaced.length, 1);
    assert.equal(href, 'https://admin.koefteman.example/?x=1');
  } finally {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  }
});

test('buildStarPassPrntUri keeps the cash drawer shut unless asked to open it after printing', () => {
  const url = { kind: 'url', url: 'https://admin.koefteman.example/api/hellocash/receipts/print-file?t=abc' };
  const drawer = (uri) => new URLSearchParams(uri.split('?')[1]).getAll('drawer');
  assert.deepEqual(drawer(passprnt.buildStarPassPrntUri(url, 'https://admin.koefteman.example/theke')), ['off']);
  assert.deepEqual(drawer(passprnt.buildStarPassPrntUri({ kind: 'html', html: '<p>x</p>' }, 'https://admin.koefteman.example/')), ['off']);
  assert.deepEqual(drawer(passprnt.buildStarPassPrntUri(url, 'https://admin.koefteman.example/theke', undefined, 'after')), ['after']);
  assert.deepEqual(drawer(passprnt.buildStarPassPrntUri(url, 'https://admin.koefteman.example/theke', undefined, 'ahead')), ['off']);
  assert.equal(thekePrint.receiptDrawer('cash'), 'after');
  assert.equal(thekePrint.receiptDrawer('cash', true), 'off');
  for (const method of ['card', 'stripe', 'paypal', '', null, undefined]) assert.equal(thekePrint.receiptDrawer(method), 'off');
});

test('buildStarPassPrntUri rejects non-https url', () => {
  assert.throws(() => passprnt.buildStarPassPrntUri({ kind: 'url', url: 'http://evil.example/r' }, 'https://admin.koefteman.example/'));
});

test('buildStarPassPrntUri encodes html payload for kitchen tickets', () => {
  const html = '<html><body><div class="mark">Küchenbon – kein Beleg</div></body></html>';
  const uri = passprnt.buildStarPassPrntUri({ kind: 'html', html }, 'https://admin.koefteman.example/orders');
  assert.ok(uri.startsWith('starpassprnt://v1/print/nopreview?'));
  assert.ok(uri.includes('html=' + encodeURIComponent(html)));
  assert.ok(uri.includes('size=2'));
  assert.ok(!uri.includes('size=2w7'));
  assert.ok(!uri.includes('url='));
});

test('buildStarPassPrntUri rejects empty html', () => {
  assert.throws(() => passprnt.buildStarPassPrntUri({ kind: 'html', html: '   ' }, 'https://admin.koefteman.example/'));
});

test('waitForIssuedSale returns externalId when sale is issued', async () => {
  let rounds = 0;
  const db = {
    auth: { getSession: async () => ({ data: { session: null } }) },
    rpc: async () => {
      rounds += 1;
      return {
        data: {
          enabled: true,
          receipts: [{
            id: 'r1', kind: 'sale', status: 'issued', testMode: true, paymentMethod: 'cash',
            externalId: '222226009', externalNumber: '1', receiptUrl: 'https://myhellocash.com/r/test', receiptQr: null,
            signature: null, grossCents: 100, issuedAt: 'now', errorCode: null, errorMessage: null, updatedAt: 'now',
          }],
        },
        error: null,
      };
    },
  };
  const result = await thekePrint.waitForIssuedSale(db, TENANT_A, 'o1', { kick: false, rounds: 3, intervalMs: 1 });
  assert.equal(result.externalId, '222226009');
  assert.equal(result.reason, null);
  assert.equal(rounds, 1);
});

test('waitForIssuedSale fails closed when receipts disabled', async () => {
  const db = {
    auth: { getSession: async () => ({ data: { session: null } }) },
    rpc: async () => ({ data: { enabled: false, receipts: [] }, error: null }),
  };
  const result = await thekePrint.waitForIssuedSale(db, TENANT_A, 'o1', { kick: false, rounds: 2, intervalMs: 1 });
  assert.equal(result.externalId, null);
  assert.match(result.reason ?? '', /ausgeschaltet/);
  assert.equal(result.retryable, false);
});

test('waitForIssuedSale marks pending timeout as retryable', async () => {
  const db = {
    auth: { getSession: async () => ({ data: { session: null } }) },
    rpc: async () => ({
      data: {
        enabled: true,
        receipts: [{
          id: 'r1', kind: 'sale', status: 'pending', testMode: true, paymentMethod: 'stripe',
          externalId: null, externalNumber: null, receiptUrl: null, receiptQr: null,
          signature: null, grossCents: 100, issuedAt: null, errorCode: 'forbidden', errorMessage: 'payment_methods',
          updatedAt: 'now',
        }],
      },
      error: null,
    }),
  };
  const result = await thekePrint.waitForIssuedSale(db, TENANT_A, 'o1', { kick: false, rounds: 2, intervalMs: 1 });
  assert.equal(result.externalId, null);
  assert.match(result.reason ?? '', /noch nicht bereit/);
  assert.equal(result.retryable, true);
});

test('waitForIssuedSale rejects issued sale without externalId', async () => {
  const db = {
    auth: { getSession: async () => ({ data: { session: null } }) },
    rpc: async () => ({
      data: {
        enabled: true,
        receipts: [{
          id: 'r1', kind: 'sale', status: 'issued', testMode: true, paymentMethod: 'cash',
          externalId: null, externalNumber: '1', receiptUrl: 'https://myhellocash.com/r/test', receiptQr: null,
          signature: null, grossCents: 100, issuedAt: 'now', errorCode: null, errorMessage: null, updatedAt: 'now',
        }],
      },
      error: null,
    }),
  };
  const result = await thekePrint.waitForIssuedSale(db, TENANT_A, 'o1', { kick: false, rounds: 2, intervalMs: 1 });
  assert.equal(result.externalId, null);
  assert.match(result.reason ?? '', /Rechnungs-ID/);
});

test('printThekeReceipt opens PassPRNT with own print-file url, not HelloCash digital page', async () => {
  const opened = [];
  let href = 'https://admin.koefteman.example/theke';
  const orderId = 'cccccccc-0000-4000-8000-000000000003';
  const { api } = mockSessionStorage();
  const original = globalThis.window;
  const originalFetch = globalThis.fetch;
  const originalStorage = globalThis.sessionStorage;
  globalThis.window = {
    location: {
      get href() { return href; },
      set href(v) { opened.push(v); href = v; },
    },
  };
  globalThis.sessionStorage = api;
  globalThis.fetch = async (input) => {
    assert.equal(String(input), '/api/hellocash/receipts/print');
    return new Response(JSON.stringify({
      url: 'https://admin.koefteman.example/api/hellocash/receipts/print-file?t=signed',
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const db = {
      auth: { getSession: async () => ({ data: { session: { access_token: 'jwt' } } }) },
      rpc: async () => ({
        data: {
          enabled: true,
          receipts: [{
            id: 'r1', kind: 'sale', status: 'issued', testMode: true, paymentMethod: 'cash',
            externalId: '9001', externalNumber: '1', receiptUrl: 'https://myhellocash.com/r/ok', receiptQr: null,
            signature: null, grossCents: 100, issuedAt: 'now', errorCode: null, errorMessage: null, updatedAt: 'now',
          }],
        },
        error: null,
      }),
    };
    const result = await thekePrint.printThekeReceipt(db, TENANT_A, orderId, {
      orderNumber: 12, totalCents: 990, pay: 'card',
    });
    assert.equal(result.status, 'sent');
    assert.equal(result.orderId, orderId);
    assert.ok(opened[0]?.startsWith('starpassprnt://'));
    assert.ok(opened[0].includes(encodeURIComponent('https://admin.koefteman.example/api/hellocash/receipts/print-file?t=signed')));
    assert.ok(opened[0].includes('back=' + encodeURIComponent('https://admin.koefteman.example/theke')));
    assert.ok(!opened[0].includes(encodeURIComponent('https://myhellocash.com/r/ok')));
    const stored = thekePrint.readThekeLastPrint(TENANT_A);
    assert.equal(stored?.tenantId, TENANT_A);
    assert.equal(stored?.orderId, orderId);
    assert.equal(stored?.orderNumber, 12);
    assert.equal(stored?.pay, 'card');
    assert.equal(stored?.status, 'sent');
    assert.equal(stored?.message, null);
  } finally {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
    if (originalStorage === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = originalStorage;
    globalThis.fetch = originalFetch;
  }
});

test('printThekeReceipt persists last print with failed status when sale is not ready', async () => {
  const { api } = mockSessionStorage();
  const originalStorage = globalThis.sessionStorage;
  globalThis.sessionStorage = api;
  try {
    const orderId = 'dddddddd-0000-4000-8000-000000000004';
    const db = {
      auth: { getSession: async () => ({ data: { session: { access_token: 'jwt' } } }) },
      rpc: async () => ({ data: { enabled: false, receipts: [] }, error: null }),
    };
    const result = await thekePrint.printThekeReceipt(db, TENANT_A, orderId, {
      orderNumber: 1, totalCents: 100, pay: 'cash',
    });
    assert.equal(result.status, 'failed');
    const stored = thekePrint.readThekeLastPrint(TENANT_A);
    assert.equal(stored?.tenantId, TENANT_A);
    assert.equal(stored?.orderId, orderId);
    assert.equal(stored?.orderNumber, 1);
    assert.equal(stored?.totalCents, 100);
    assert.equal(stored?.pay, 'cash');
    assert.equal(stored?.status, 'failed');
    assert.equal(stored?.message, 'Belege an HelloCash sind ausgeschaltet.');
  } finally {
    if (originalStorage === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = originalStorage;
  }
});

test('printThekeReceipt writes waiting before polling finishes', async () => {
  const { api, store } = mockSessionStorage();
  const originalStorage = globalThis.sessionStorage;
  globalThis.sessionStorage = api;
  try {
    const orderId = 'eeeeeeee-0000-4000-8000-000000000005';
    let sawWaiting = false;
    const db = {
      auth: { getSession: async () => ({ data: { session: { access_token: 'jwt' } } }) },
      rpc: async () => {
        const mid = thekePrint.readThekeLastPrint(TENANT_A);
        if (mid?.status === 'waiting' && mid.orderId === orderId) sawWaiting = true;
        return { data: { enabled: false, receipts: [] }, error: null };
      },
    };
    await thekePrint.printThekeReceipt(db, TENANT_A, orderId, {
      orderNumber: 3, totalCents: 200, pay: 'cash',
    });
    assert.equal(sawWaiting, true);
    assert.ok(store.has(thekePrint.THEKE_LAST_PRINT_KEY));
  } finally {
    if (originalStorage === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = originalStorage;
  }
});

test('writeThekeLastPrint / readThekeLastPrint round-trip order reference only', () => {
  const { api } = mockSessionStorage();
  const original = globalThis.sessionStorage;
  globalThis.sessionStorage = api;
  try {
    thekePrint.writeThekeLastPrint({
      tenantId: TENANT_A,
      orderId: 'aaaaaaaa-0000-4000-8000-000000000001', orderNumber: 7, totalCents: 1250, pay: 'cash',
      status: 'failed', message: 'Beleg noch nicht bereit',
    });
    const read = thekePrint.readThekeLastPrint(TENANT_A);
    assert.equal(read?.tenantId, TENANT_A);
    assert.equal(read?.orderId, 'aaaaaaaa-0000-4000-8000-000000000001');
    assert.equal(read?.orderNumber, 7);
    assert.equal(read?.status, 'failed');
    assert.equal(read?.message, 'Beleg noch nicht bereit');
    assert.ok(!JSON.stringify(read).includes('token'));
    thekePrint.writeThekeLastPrint({
      tenantId: TENANT_A, orderId: 'aaaaaaaa-0000-4000-8000-000000000001', status: 'sent', message: null,
    });
    const merged = thekePrint.readThekeLastPrint(TENANT_A);
    assert.equal(merged?.orderNumber, 7);
    assert.equal(merged?.totalCents, 1250);
    assert.equal(merged?.pay, 'cash');
    assert.equal(merged?.status, 'sent');
    assert.equal(merged?.message, null);
    assert.equal(thekePrint.writeThekeLastPrint({
      tenantId: TENANT_A, orderId: 'bbbbbbbb-0000-4000-8000-000000000002', status: 'sent',
    }), 'superseded');
    assert.equal(thekePrint.readThekeLastPrint(TENANT_A)?.orderId, 'aaaaaaaa-0000-4000-8000-000000000001');
    assert.equal(thekePrint.writeThekeLastPrint({
      tenantId: TENANT_A, orderId: 'bbbbbbbb-0000-4000-8000-000000000002', status: 'waiting',
    }), 'applied');
    const replaced = thekePrint.readThekeLastPrint(TENANT_A);
    assert.equal(replaced?.orderId, 'bbbbbbbb-0000-4000-8000-000000000002');
    assert.equal(replaced?.orderNumber, undefined);
    assert.equal(replaced?.status, 'waiting');
  } finally {
    if (original === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = original;
  }
});

test('readThekeLastPrint ignores pickupNumber and only reads orderNumber', () => {
  const { api, store } = mockSessionStorage();
  const original = globalThis.sessionStorage;
  globalThis.sessionStorage = api;
  try {
    store.set(thekePrint.THEKE_LAST_PRINT_KEY, JSON.stringify({
      tenantId: TENANT_A,
      orderId: 'aaaaaaaa-0000-4000-8000-000000000001',
      pickupNumber: 42, totalCents: 300, pay: 'cash', status: 'sent', message: null,
    }));
    const withoutOrderNumber = thekePrint.readThekeLastPrint(TENANT_A);
    assert.equal(withoutOrderNumber?.orderNumber, undefined);
    assert.equal(withoutOrderNumber?.orderId, 'aaaaaaaa-0000-4000-8000-000000000001');
    store.set(thekePrint.THEKE_LAST_PRINT_KEY, JSON.stringify({
      tenantId: TENANT_A,
      orderId: 'aaaaaaaa-0000-4000-8000-000000000001',
      orderNumber: 7, pickupNumber: 42, totalCents: 300, pay: 'cash', status: 'sent', message: null,
    }));
    assert.equal(thekePrint.readThekeLastPrint(TENANT_A)?.orderNumber, 7);
  } finally {
    if (original === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = original;
  }
});

test('printThekeReceipt opens PassPRNT when sessionStorage write fails', async () => {
  const opened = [];
  let href = 'https://admin.koefteman.example/theke';
  const orderId = 'dddddddd-0000-4000-8000-000000000004';
  const original = globalThis.window;
  const originalFetch = globalThis.fetch;
  const originalStorage = globalThis.sessionStorage;
  globalThis.window = {
    location: {
      get href() { return href; },
      set href(v) { opened.push(v); href = v; },
    },
  };
  globalThis.sessionStorage = {
    getItem: () => null,
    setItem: () => { throw new Error('QuotaExceededError'); },
    removeItem: () => {},
  };
  globalThis.fetch = async () => new Response(JSON.stringify({
    url: 'https://admin.koefteman.example/api/hellocash/receipts/print-file?t=signed',
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  const db = {
    auth: { getSession: async () => ({ data: { session: { access_token: 'jwt' } } }) },
    rpc: async (name) => {
      if (name === 'order_receipt_v1') {
        return {
          data: {
            enabled: true,
            receipts: [{
              id: 'r1', kind: 'sale', status: 'issued', testMode: true, paymentMethod: 'cash',
              externalId: '9002', externalNumber: '1', receiptUrl: 'https://myhellocash.com/r/ok', receiptQr: null,
              signature: null, grossCents: 100, issuedAt: 'now', errorCode: null, errorMessage: null, updatedAt: 'now',
            }],
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
  };
  try {
    const result = await thekePrint.printThekeReceipt(db, TENANT_A, orderId, {
      orderNumber: 4, totalCents: 100, pay: 'cash',
    });
    assert.equal(result.status, 'sent');
    assert.equal(opened.length, 1);
    assert.ok(String(opened[0]).startsWith('starpassprnt://'));
    assert.ok(String(opened[0]).includes(encodeURIComponent('https://admin.koefteman.example/api/hellocash/receipts/print-file?t=signed')));
  } finally {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
    if (originalStorage === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = originalStorage;
    globalThis.fetch = originalFetch;
  }
});

test('readThekeLastPrint ignores another tenant\'s stored print context', () => {
  const { api } = mockSessionStorage();
  const original = globalThis.sessionStorage;
  globalThis.sessionStorage = api;
  try {
    thekePrint.writeThekeLastPrint({
      tenantId: TENANT_A,
      orderId: 'aaaaaaaa-0000-4000-8000-000000000001',
      orderNumber: 9, totalCents: 500, pay: 'cash', status: 'sent', message: null,
    });
    assert.equal(thekePrint.readThekeLastPrint(TENANT_A)?.orderId, 'aaaaaaaa-0000-4000-8000-000000000001');
    assert.equal(thekePrint.readThekeLastPrint(TENANT_B), null);
  } finally {
    if (original === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = original;
  }
});

test('isPrepaidOnlineAutoPrintCandidate only Stripe/PayPal paid new online', () => {
  const base = {
    id: 'aaaaaaaa-0000-4000-8000-000000000001',
    status: 'new', channel: 'online', payment_method: 'stripe', payment_status: 'paid',
  };
  assert.equal(thekePrint.isPrepaidOnlineAutoPrintCandidate(base), true);
  assert.equal(thekePrint.isPrepaidOnlineAutoPrintCandidate({ ...base, payment_method: 'paypal' }), true);
  assert.equal(thekePrint.isPrepaidOnlineAutoPrintCandidate({ ...base, payment_method: 'cash' }), false);
  assert.equal(thekePrint.isPrepaidOnlineAutoPrintCandidate({ ...base, payment_method: 'card' }), false);
  assert.equal(thekePrint.isPrepaidOnlineAutoPrintCandidate({ ...base, payment_status: 'pending' }), false);
  assert.equal(thekePrint.isPrepaidOnlineAutoPrintCandidate({ ...base, status: 'confirmed' }), false);
  assert.equal(thekePrint.isPrepaidOnlineAutoPrintCandidate({ ...base, channel: 'counter' }), false);
  assert.equal(thekePrint.isPrepaidOnlineAutoPrintCandidate({ ...base, channel: 'phone' }), false);
  assert.equal(thekePrint.isPrepaidOnlineAutoPrintCandidate({ ...base, channel: null }), false);
  assert.equal(thekePrint.isPrepaidOnlineAutoPrintCandidate({ ...base, channel: undefined }), false);
});

test('isKitchenOnlineAutoPrintCandidate only unpaid cash/card new online with items', () => {
  const item = {
    id: 'item-1', order_id: 'aaaaaaaa-0000-4000-8000-000000000001', product_name: 'Köfte',
    quantity: 1, options: [], line_total_cents: 800, preparation_note: null,
  };
  const base = {
    id: 'aaaaaaaa-0000-4000-8000-000000000001',
    status: 'new', channel: 'online', payment_method: 'cash', payment_status: 'pending',
    order_items: [item],
  };
  assert.equal(thekePrint.isKitchenOnlineAutoPrintCandidate(base), true);
  assert.equal(thekePrint.isKitchenOnlineAutoPrintCandidate({ ...base, payment_method: 'card' }), true);
  assert.equal(thekePrint.isKitchenOnlineAutoPrintCandidate({ ...base, payment_method: 'stripe' }), false);
  assert.equal(thekePrint.isKitchenOnlineAutoPrintCandidate({ ...base, payment_status: 'paid' }), false);
  assert.equal(thekePrint.isKitchenOnlineAutoPrintCandidate({ ...base, payment_status: 'failed' }), false);
  assert.equal(thekePrint.isKitchenOnlineAutoPrintCandidate({ ...base, status: 'confirmed' }), false);
  assert.equal(thekePrint.isKitchenOnlineAutoPrintCandidate({ ...base, channel: 'counter' }), false);
  assert.equal(thekePrint.isKitchenOnlineAutoPrintCandidate({ ...base, channel: null }), false);
  assert.equal(thekePrint.isKitchenOnlineAutoPrintCandidate({ ...base, order_items: [] }), false);
  assert.equal(thekePrint.onlineAutoPrintKind(base), 'kitchen');
  assert.equal(thekePrint.onlineAutoPrintKind({
    id: base.id, status: 'new', channel: 'online', payment_method: 'stripe', payment_status: 'paid',
  }), 'fiscal');
});

test('buildKitchenTicketHtml marks non-fiscal and lists items/options/notes', () => {
  const html = thekePrint.buildKitchenTicketHtml({
    order_number: 47,
    order_type: 'pickup',
    channel: 'online',
    payment_method: 'cash',
    notes: 'Klingel defekt',
    order_items: [{
      id: 'i1', order_id: 'o1', product_name: 'Köfte Classic', quantity: 2,
      options: [{ id: 'o', name: 'Knoblauch', price_delta_cents: 0 }],
      line_total_cents: 1600, preparation_note: 'ohne Zwiebeln',
    }],
  });
  assert.match(html, /Küchenbon – kein Beleg/);
  assert.match(html, /Nr\. 47/);
  assert.match(html, /2× Köfte Classic/);
  assert.match(html, /Knoblauch/);
  assert.match(html, /Hinweis: ohne Zwiebeln/);
  assert.match(html, /Bestellhinweis: Klingel defekt/);
  assert.doesNotMatch(html, /€|1[68],00/);
});

test('printKitchenTicket opens PassPRNT with html= and stores kitchen kind', async () => {
  const opened = [];
  let href = 'https://admin.koefteman.example/orders';
  const orderId = 'cccccccc-0000-4000-8000-000000000003';
  const { api } = mockSessionStorage();
  const original = globalThis.window;
  const originalStorage = globalThis.sessionStorage;
  globalThis.window = {
    location: {
      get href() { return href; },
      set href(v) { opened.push(v); href = v; },
    },
  };
  globalThis.sessionStorage = api;
  try {
    // No network printer assigned to kitchen tickets: PassPRNT as before.
    const db = { rpc: async (name) => ({ data: name === 'request_order_print_v1' ? { status: 'no_printer', queued: false, job: null } : null, error: null }) };
    const result = await thekePrint.printKitchenTicket(db, TENANT_A, {
      id: orderId,
      order_number: 9,
      order_type: 'delivery',
      channel: 'online',
      payment_method: 'card',
      notes: null,
      total_cents: 2200,
      order_items: [{
        id: 'i1', order_id: orderId, product_name: 'Menü', quantity: 1,
        options: [], line_total_cents: 2200, preparation_note: null,
      }],
    });
    assert.equal(result.status, 'sent');
    assert.ok(opened[0]?.startsWith('starpassprnt://'));
    assert.ok(opened[0].includes('html='));
    assert.ok(opened[0].includes(encodeURIComponent('Küchenbon – kein Beleg')));
    assert.ok(opened[0].includes('back=' + encodeURIComponent('https://admin.koefteman.example/orders')));
    assert.ok(!opened[0].includes('url='));
    const stored = thekePrint.readThekeLastPrint(TENANT_A);
    assert.equal(stored?.kind, 'kitchen');
    assert.equal(stored?.orderId, orderId);
    assert.equal(stored?.pay, 'card');
    assert.equal(stored?.status, 'sent');
  } finally {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
    if (originalStorage === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = originalStorage;
  }
});

test('claimOnlineAutoPrint is once per order per tenant tab session; release allows reclaim', () => {
  const { api } = mockSessionStorage();
  const original = globalThis.sessionStorage;
  globalThis.sessionStorage = api;
  const orderA = 'aaaaaaaa-0000-4000-8000-000000000001';
  const orderB = 'bbbbbbbb-0000-4000-8000-000000000002';
  try {
    assert.equal(thekePrint.hasOnlineAutoPrintClaim(TENANT_A, orderA), false);
    assert.equal(thekePrint.claimOnlineAutoPrint(TENANT_A, orderA), 'claimed');
    assert.equal(thekePrint.hasOnlineAutoPrintClaim(TENANT_A, orderA), true);
    assert.equal(thekePrint.claimOnlineAutoPrint(TENANT_A, orderA), 'duplicate');
    assert.equal(thekePrint.claimOnlineAutoPrint(TENANT_A, orderB), 'claimed');
    assert.equal(thekePrint.claimOnlineAutoPrint(TENANT_B, orderA), 'claimed');
    assert.equal(thekePrint.hasOnlineAutoPrintClaim(TENANT_B, orderA), true);
    assert.equal(thekePrint.hasOnlineAutoPrintClaim(TENANT_A, orderA), true);
    assert.equal(thekePrint.hasOnlineAutoPrintClaim(TENANT_A, orderB), true);
    thekePrint.releaseOnlineAutoPrintClaim(TENANT_A, orderA);
    assert.equal(thekePrint.hasOnlineAutoPrintClaim(TENANT_A, orderA), false);
    assert.equal(thekePrint.hasOnlineAutoPrintClaim(TENANT_A, orderB), true);
    assert.equal(thekePrint.claimOnlineAutoPrint(TENANT_A, orderA), 'claimed');
    const keyA = `${thekePrint.ONLINE_AUTO_PRINTED_KEY}:${TENANT_A}`;
    const keyB = `${thekePrint.ONLINE_AUTO_PRINTED_KEY}:${TENANT_B}`;
    assert.ok(api.getItem(keyA));
    assert.ok(api.getItem(keyB));
    assert.notEqual(keyA, keyB);
  } finally {
    if (original === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = original;
  }
});

test('claimOnlineAutoPrint still prints when sessionStorage unavailable', () => {
  const original = globalThis.sessionStorage;
  const orderA = 'aaaaaaaa-0000-4000-8000-0000000000aa';
  const orderB = 'bbbbbbbb-0000-4000-8000-0000000000bb';
  globalThis.sessionStorage = {
    getItem() { throw new Error('quota'); },
    setItem() { throw new Error('quota'); },
    removeItem() {},
    clear() {},
    key() { return null; },
    length: 0,
  };
  try {
    assert.equal(thekePrint.claimOnlineAutoPrint(TENANT_A, orderA), 'unprotected');
    assert.equal(thekePrint.hasOnlineAutoPrintClaim(TENANT_A, orderA), true);
    assert.equal(thekePrint.claimOnlineAutoPrint(TENANT_A, orderA), 'duplicate');
    assert.equal(thekePrint.claimOnlineAutoPrint(TENANT_A, orderB), 'unprotected');
  } finally {
    if (original === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = original;
  }
});

test('stale printThekeReceipt does not overwrite newer waiting order or open PassPRNT', async () => {
  const opened = [];
  let href = 'https://admin.koefteman.example/theke';
  const orderA = 'aaaaaaaa-0000-4000-8000-0000000000a1';
  const orderB = 'bbbbbbbb-0000-4000-8000-0000000000b1';
  const { api } = mockSessionStorage();
  const original = globalThis.window;
  const originalFetch = globalThis.fetch;
  const originalStorage = globalThis.sessionStorage;
  globalThis.window = {
    location: {
      get href() { return href; },
      set href(v) { opened.push(v); href = v; },
    },
  };
  globalThis.sessionStorage = api;
  globalThis.fetch = async () => new Response(JSON.stringify({
    url: 'https://admin.koefteman.example/api/hellocash/receipts/print-file?t=signed',
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  let releaseA;
  const holdA = new Promise((resolve) => { releaseA = resolve; });
  const issued = {
    enabled: true,
    receipts: [{
      id: 'r1', kind: 'sale', status: 'issued', testMode: true, paymentMethod: 'cash',
      externalId: '9001', externalNumber: '1', receiptUrl: 'https://myhellocash.com/r/ok', receiptQr: null,
      signature: null, grossCents: 100, issuedAt: 'now', errorCode: null, errorMessage: null, updatedAt: 'now',
    }],
  };
  try {
    const dbA = {
      auth: { getSession: async () => ({ data: { session: { access_token: 'jwt' } } }) },
      rpc: async () => { await holdA; return { data: issued, error: null }; },
    };
    const dbB = {
      auth: { getSession: async () => ({ data: { session: { access_token: 'jwt' } } }) },
      rpc: async () => ({ data: issued, error: null }),
    };
    const runA = thekePrint.printThekeReceipt(dbA, TENANT_A, orderA, {
      orderNumber: 1, totalCents: 100, pay: 'cash',
    });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(thekePrint.readThekeLastPrint(TENANT_A)?.orderId, orderA);
    assert.equal(thekePrint.readThekeLastPrint(TENANT_A)?.status, 'waiting');
    const resultB = await thekePrint.printThekeReceipt(dbB, TENANT_A, orderB, {
      orderNumber: 2, totalCents: 200, pay: 'cash',
    });
    assert.equal(resultB.status, 'sent');
    assert.equal(thekePrint.readThekeLastPrint(TENANT_A)?.orderId, orderB);
    assert.equal(thekePrint.readThekeLastPrint(TENANT_A)?.status, 'sent');
    assert.equal(opened.length, 1);
    releaseA();
    const resultA = await runA;
    assert.equal(resultA.status, 'failed');
    assert.equal(resultA.message, 'Druck durch neueren Auftrag ersetzt.');
    assert.equal(thekePrint.readThekeLastPrint(TENANT_A)?.orderId, orderB);
    assert.equal(thekePrint.readThekeLastPrint(TENANT_A)?.orderNumber, 2);
    assert.equal(thekePrint.readThekeLastPrint(TENANT_A)?.status, 'sent');
    assert.equal(opened.length, 1);
  } finally {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
    if (originalStorage === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = originalStorage;
    globalThis.fetch = originalFetch;
  }
});

test('concurrent printThekeReceipt for same orderId opens PassPRNT once', async () => {
  const opened = [];
  let href = 'https://admin.koefteman.example/theke';
  const orderId = 'cccccccc-0000-4000-8000-0000000000c1';
  const { api } = mockSessionStorage();
  const original = globalThis.window;
  const originalFetch = globalThis.fetch;
  const originalStorage = globalThis.sessionStorage;
  globalThis.window = {
    location: {
      get href() { return href; },
      set href(v) { opened.push(v); href = v; },
    },
  };
  globalThis.sessionStorage = api;
  let printUrlFetches = 0;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes('/api/hellocash/receipts/print') && !url.includes('print-file') && !url.includes('/run')) {
      printUrlFetches += 1;
      return new Response(JSON.stringify({
        url: 'https://admin.koefteman.example/api/hellocash/receipts/print-file?t=signed',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  let release;
  const hold = new Promise((resolve) => { release = resolve; });
  let receiptRpcCount = 0;
  const db = {
    auth: { getSession: async () => ({ data: { session: { access_token: 'jwt' } } }) },
    rpc: async (name) => {
      if (name === 'order_receipt_v1') {
        receiptRpcCount += 1;
        await hold;
        return {
          data: {
            enabled: true,
            receipts: [{
              id: 'r1', kind: 'sale', status: 'issued', testMode: true, paymentMethod: 'cash',
              externalId: '9003', externalNumber: '1', receiptUrl: 'https://myhellocash.com/r/ok', receiptQr: null,
              signature: null, grossCents: 100, issuedAt: 'now', errorCode: null, errorMessage: null, updatedAt: 'now',
            }],
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
  };
  try {
    const ctx = { orderNumber: 5, totalCents: 500, pay: 'cash' };
    const first = thekePrint.printThekeReceipt(db, TENANT_A, orderId, ctx);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(thekePrint.readThekeLastPrint(TENANT_A)?.status, 'waiting');
    const second = thekePrint.printThekeReceipt(db, TENANT_A, orderId, ctx);
    assert.equal(first, second);
    release();
    const [resultA, resultB] = await Promise.all([first, second]);
    assert.equal(resultA.status, 'sent');
    assert.equal(resultB.status, 'sent');
    assert.equal(opened.length, 1);
    assert.ok(String(opened[0]).startsWith('starpassprnt://'));
    assert.equal(printUrlFetches, 1);
    assert.equal(receiptRpcCount, 1);
    // After settle, a deliberate reprint may open PassPRNT again.
    const third = await thekePrint.printThekeReceipt(db, TENANT_A, orderId, ctx);
    assert.equal(third.status, 'sent');
    assert.equal(opened.length, 2);
    assert.equal(printUrlFetches, 2);
  } finally {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
    if (originalStorage === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = originalStorage;
    globalThis.fetch = originalFetch;
  }
});
