// SumUp Solo Cloud API in the admin Worker: connect/pair (managers), Theke checkout start/status/cancel
// (desk roles), webhook. Secrets never in responses or logs. Mocked Supabase + SumUp.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './load-module.mjs';

const worker = (await loadModule('../src/worker.ts')).default;

const TENANT = 'aaaaaaaa-0000-4000-8000-00000000000a';
const USER = 'user-1';
const API_KEY = 'sup_sk_test_secret_value_abcdef12';
const AFFILIATE = '00000000-0000-4000-8000-00000000a0f1';
const MERCHANT = 'MTEST00A';
const READER = 'rdr_3MSAFM23CK82VSTT4BN6RWSQ65';
const IDEM = 'bbbbbbbb-0000-4000-8000-0000000000b1';
const CLIENT_TX = 'cccccccc-0000-4000-8000-0000000000c1';
const CHECKOUT_ID = 'dddddddd-0000-4000-8000-0000000000d1';
const env = {
  PAYMENT_MODE: 'live',
  VITE_SUPABASE_URL: 'https://supabase.mock',
  VITE_SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'service',
  ASSETS: { fetch: () => new Response('asset') },
};
const ok = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

function harness({ role = 'owner', creds = null, checkout = null, sumup = {} } = {}) {
  const calls = [];
  let secrets = creds;
  let row = checkout;
  const fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const call = { url: String(input), path: url.pathname, host: url.host, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body };
    calls.push(call);
    if (url.host === 'supabase.mock') {
      if (url.pathname === '/rest/v1/rpc/get_tenant_access_v1') {
        return ok({ tenantId: TENANT, userId: USER, role, tenantActive: true });
      }
      const args = JSON.parse(init.body ?? '{}');
      call.rpc = url.pathname.split('/').pop();
      call.args = args;
      assert.equal(init.headers.authorization, 'Bearer service', 'service role for RPCs');
      if (call.rpc === 'sumup_credentials_v1') {
        return ok(secrets);
      }
      if (call.rpc === 'sumup_theke_status_v1') {
        const ready = !!(secrets?.readerId && secrets?.enabled === true && secrets?.apiKey);
        return ok({
          connected: !!secrets,
          enabled: secrets?.enabled === true,
          readerReady: ready,
          readerName: secrets?.readerName ?? null,
          readerModel: secrets?.readerModel ?? null,
        });
      }
      if (call.rpc === 'save_sumup_credentials_v1') {
        secrets = {
          merchantCode: args.p_merchant_code,
          apiKey: args.p_api_key,
          affiliateKey: args.p_affiliate_key,
          affiliateAppId: args.p_affiliate_app_id,
          readerId: secrets?.readerId ?? null,
          readerName: secrets?.readerName ?? null,
          readerModel: secrets?.readerModel ?? null,
          enabled: typeof args.p_enabled === 'boolean' ? args.p_enabled : (secrets?.enabled ?? false),
        };
        return ok({
          provider: 'sumup', status: 'connected', connected: true,
          merchantCode: secrets.merchantCode, enabled: secrets.enabled,
          affiliateAppId: secrets.affiliateAppId, readerId: secrets.readerId,
          readerName: secrets.readerName, readerReady: !!(secrets.readerId && secrets.enabled),
        });
      }
      if (call.rpc === 'clear_sumup_credentials_v1') {
        secrets = null; row = null;
        return ok({ provider: 'sumup', status: 'not_connected', connected: false, readerReady: false });
      }
      if (call.rpc === 'save_sumup_reader_v1') {
        if (!secrets) {
          return new Response(JSON.stringify({ code: 'P0002', message: 'SumUp not connected' }), { status: 404, headers: { 'content-type': 'application/json' } });
        }
        const id = args.p_reader_id || null;
        secrets = {
          ...secrets,
          readerId: id || null,
          readerName: id ? args.p_reader_name : null,
          readerModel: id ? args.p_reader_model : null,
          enabled: typeof args.p_enabled === 'boolean' ? args.p_enabled : secrets.enabled,
        };
        return ok({
          provider: 'sumup', status: 'connected', connected: true,
          merchantCode: secrets.merchantCode, enabled: secrets.enabled,
          affiliateAppId: secrets.affiliateAppId, readerId: secrets.readerId,
          readerName: secrets.readerName, readerModel: secrets.readerModel,
          readerReady: !!(secrets.readerId && secrets.enabled),
        });
      }
      if (call.rpc === 'sumup_claim_checkout_v1') {
        if (row && row.idempotencyKey === args.p_idempotency_key) {
          if (row.amountCents !== args.p_amount_cents) {
            return new Response(JSON.stringify({ code: '22023', hint: 'idempotency_mismatch', message: 'mismatch' }), {
              status: 400, headers: { 'content-type': 'application/json' },
            });
          }
          return ok({ ...row, created: false });
        }
        row = {
          id: 'chk-1', idempotencyKey: args.p_idempotency_key, amountCents: args.p_amount_cents,
          currency: args.p_currency, readerId: args.p_reader_id, clientTransactionId: null,
          checkoutId: null, status: 'pending', failureReason: null, created: true,
        };
        return ok(row);
      }
      if (call.rpc === 'sumup_bind_checkout_v1') {
        row = {
          ...row,
          clientTransactionId: args.p_client_transaction_id,
          checkoutId: args.p_checkout_id,
        };
        return ok(row);
      }
      if (call.rpc === 'sumup_checkout_by_idempotency_v1') {
        return ok(row && row.idempotencyKey === args.p_idempotency_key ? row : null);
      }
      if (call.rpc === 'sumup_checkout_by_client_tx_v1') {
        if (row && row.clientTransactionId === args.p_client_transaction_id) {
          return ok({ ...row, tenantId: TENANT });
        }
        return ok(null);
      }
      if (call.rpc === 'sumup_set_checkout_status_v1') {
        if (!row || row.idempotencyKey !== args.p_idempotency_key) {
          return new Response(JSON.stringify({ code: 'P0002' }), { status: 404, headers: { 'content-type': 'application/json' } });
        }
        if (row.status === 'successful' && args.p_status !== 'successful') {
          return ok({ ...row, changed: false });
        }
        row = {
          ...row,
          status: args.p_status,
          failureReason: args.p_status === 'successful' ? null : (args.p_failure_reason ?? row.failureReason),
        };
        return ok({ ...row, changed: true });
      }
      throw new Error('unexpected rpc ' + call.rpc);
    }
    if (url.host === 'api.sumup.com') {
      call.step = url.pathname.includes('/terminate') ? 'terminate'
        : url.pathname.includes('/checkout/') ? 'getCheckout'
          : url.pathname.endsWith('/checkout') ? 'checkout'
            : url.pathname.endsWith('/readers') && call.method === 'POST' ? 'pair'
              : url.pathname.endsWith('/readers') ? 'list'
                : url.pathname.includes('/readers/') && call.method === 'DELETE' ? 'deleteReader'
                  : 'other';
      const handler = sumup[call.step] ?? ({
        list: () => ok({ items: [] }),
        pair: () => ok({ id: READER, name: 'Theke', status: 'paired', device: { model: 'solo' } }),
        checkout: () => ok({ data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX } }),
        getCheckout: () => ok({ data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX, status: 'pending' } }),
        terminate: () => new Response(null, { status: 204 }),
        deleteReader: () => new Response(null, { status: 204 }),
      })[call.step];
      if (!handler) throw new Error('unexpected sumup ' + call.step + ' ' + url.pathname);
      return handler(call);
    }
    throw new Error('unexpected host ' + url.host);
  };
  return {
    calls, fetch,
    rpcs: (name) => calls.filter((c) => c.rpc === name).map((c) => c.args),
    steps: () => calls.filter((c) => c.step).map((c) => c.step),
    getRow: () => row,
    getSecrets: () => secrets,
  };
}

async function send(h, path, body, { role } = {}) {
  if (role) h = harness({ ...h, role }); // won't work - harness already created
  const prev = globalThis.fetch; const logs = [];
  const log = console.log; const warn = console.warn; const error = console.error;
  globalThis.fetch = h.fetch;
  console.log = (l) => logs.push(l); console.warn = (l) => logs.push(l); console.error = (l) => logs.push(l);
  try {
    const response = await worker.fetch(new Request(`https://admin.example${path}`, {
      method: 'POST',
      headers: { authorization: 'Bearer jwt', 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: TENANT, source: 'admin_ui', ...body }),
    }), env);
    const text = await response.text();
    assert.doesNotMatch(text, new RegExp(API_KEY));
    assert.doesNotMatch(text, new RegExp(AFFILIATE));
    assert.doesNotMatch(logs.join('\n'), new RegExp(`${API_KEY}|${AFFILIATE}`));
    return { status: response.status, body: JSON.parse(text || '{}'), logs };
  } finally {
    globalThis.fetch = prev; console.log = log; console.warn = warn; console.error = error;
  }
}

const connectedSecrets = {
  merchantCode: MERCHANT, apiKey: API_KEY, affiliateKey: AFFILIATE,
  affiliateAppId: 'de.koefteman.admin', readerId: READER, readerName: 'Theke',
  readerModel: 'solo', enabled: true,
};

test('connect: lists readers with API key, saves via service-role RPC, never returns secrets', async () => {
  const h = harness();
  const r = await send(h, '/api/sumup/connect', {
    merchantCode: MERCHANT, apiKey: API_KEY, affiliateKey: AFFILIATE, affiliateAppId: 'de.koefteman.admin',
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.connected, true);
  assert.equal(r.body.merchantCode, MERCHANT);
  assert.equal(r.body.apiKey, undefined);
  assert.deepEqual(h.steps(), ['list']);
  assert.equal(h.rpcs('save_sumup_credentials_v1')[0].p_api_key, API_KEY);
});

test('only managers may connect; desk may start checkout when reader ready', async () => {
  for (const role of ['staff', 'cashier', 'kitchen', 'driver', null]) {
    const h = harness({ role });
    assert.equal((await send(h, '/api/sumup/connect', {
      merchantCode: MERCHANT, apiKey: API_KEY, affiliateKey: AFFILIATE,
    })).status, 403, String(role));
  }
  const desk = harness({ role: 'staff', creds: connectedSecrets });
  const started = await send(desk, '/api/sumup/checkout', { idempotencyKey: IDEM, amountCents: 1500 });
  assert.equal(started.status, 200);
  assert.equal(started.body.status, 'pending');
  assert.equal(started.body.bound, true);
  assert.ok(desk.steps().includes('checkout'));
  // The cashier role (Kasse) works the Theke like staff; drivers may not start a checkout.
  const cashier = harness({ role: 'cashier', creds: connectedSecrets });
  const cashierStarted = await send(cashier, '/api/sumup/checkout', { idempotencyKey: IDEM, amountCents: 1500 });
  assert.equal(cashierStarted.status, 200);
  assert.equal(cashierStarted.body.status, 'pending');
  const forbidden = harness({ role: 'driver', creds: connectedSecrets });
  assert.equal((await send(forbidden, '/api/sumup/checkout', { idempotencyKey: IDEM, amountCents: 1500 })).status, 403);
});

test('checkout success via status poll; duplicate idempotency does not create a second SumUp checkout', async () => {
  let getCount = 0;
  const h = harness({
    role: 'staff',
    creds: connectedSecrets,
    sumup: {
      checkout: () => ok({ data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX } }),
      getCheckout: () => {
        getCount += 1;
        return ok({
          data: {
            checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX,
            status: getCount >= 1 ? 'successful' : 'pending',
          },
        });
      },
    },
  });
  const first = await send(h, '/api/sumup/checkout', { idempotencyKey: IDEM, amountCents: 1500 });
  assert.equal(first.body.status, 'pending');
  const status = await send(h, '/api/sumup/checkout/status', { idempotencyKey: IDEM });
  assert.equal(status.body.status, 'successful');
  const dup = await send(h, '/api/sumup/checkout', { idempotencyKey: IDEM, amountCents: 1500 });
  assert.equal(dup.body.status, 'successful');
  assert.equal(h.steps().filter((s) => s === 'checkout').length, 1);
});

test('unbound pending claim retry does not create a second SumUp checkout', async () => {
  // Pre-seed a claimed-but-unbound row (parallel second request after first claim, before bind).
  const seeded = harness({
    role: 'staff',
    creds: connectedSecrets,
    checkout: {
      id: 'chk-1', idempotencyKey: IDEM, amountCents: 1500, currency: 'EUR', readerId: READER,
      clientTransactionId: null, checkoutId: null, status: 'pending', failureReason: null,
    },
    sumup: {
      checkout: () => ok({
        data: { checkout_id: 'eeeeeeee-0000-4000-8000-0000000000e1', client_transaction_id: 'ffffffff-0000-4000-8000-0000000000f1' },
      }),
    },
  });
  const parallel = await send(seeded, '/api/sumup/checkout', { idempotencyKey: IDEM, amountCents: 1500 });
  assert.equal(parallel.status, 200);
  assert.equal(parallel.body.status, 'pending');
  assert.equal(seeded.steps().filter((s) => s === 'checkout').length, 0);
  assert.equal(seeded.getRow().clientTransactionId, null);
});

test('createCheckout bind is retried until ids are persisted', async () => {
  let binds = 0;
  const h = harness({
    role: 'staff',
    creds: connectedSecrets,
    sumup: {
      checkout: () => ok({ data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX } }),
    },
  });
  const prevRpc = h.fetch;
  const fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.host === 'supabase.mock' && url.pathname.endsWith('/sumup_bind_checkout_v1')) {
      binds += 1;
      if (binds < 3) {
        return new Response(JSON.stringify({ message: 'temporary' }), {
          status: 503, headers: { 'content-type': 'application/json' },
        });
      }
    }
    return prevRpc(input, init);
  };
  h.fetch = fetch;
  const started = await send(h, '/api/sumup/checkout', { idempotencyKey: IDEM, amountCents: 1500 });
  assert.equal(started.status, 200);
  assert.equal(started.body.status, 'pending');
  assert.equal(h.steps().filter((s) => s === 'checkout').length, 1);
  assert.equal(h.getRow().clientTransactionId, CLIENT_TX);
  assert.equal(h.getRow().checkoutId, CHECKOUT_ID);
  assert.ok(binds >= 3);
});

test('permanent bind failure terminates reader and does not retry forever', async () => {
  let binds = 0;
  const h = harness({
    role: 'staff',
    creds: connectedSecrets,
    sumup: {
      checkout: () => ok({ data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX } }),
      terminate: () => new Response(null, { status: 204 }),
    },
  });
  const prevRpc = h.fetch;
  h.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.host === 'supabase.mock' && url.pathname.endsWith('/sumup_bind_checkout_v1')) {
      binds += 1;
      return new Response(JSON.stringify({ code: '22023', message: 'Invalid client transaction id' }), {
        status: 400, headers: { 'content-type': 'application/json' },
      });
    }
    return prevRpc(input, init);
  };
  const started = await send(h, '/api/sumup/checkout', { idempotencyKey: IDEM, amountCents: 1500 });
  assert.ok(started.status >= 400);
  assert.equal(binds, 1);
  assert.ok(h.steps().includes('terminate'));
  assert.equal(h.steps().filter((s) => s === 'checkout').length, 1);
  assert.equal(h.getRow().clientTransactionId, null);
  assert.equal(h.getRow().status, 'pending');
});

test('definitive createCheckout rejection (422 READER_BUSY / READER_OFFLINE) marks claim failed so a new key is allowed', async () => {
  for (const errors of ['READER_BUSY', 'READER_OFFLINE']) {
    const h = harness({
      role: 'staff',
      creds: connectedSecrets,
      sumup: { checkout: () => ok({ errors: { type: errors } }, 422) },
    });
    const started = await send(h, '/api/sumup/checkout', { idempotencyKey: IDEM, amountCents: 1500 });
    assert.equal(started.status, 400, errors);
    assert.equal(h.getRow().status, 'failed');
    assert.equal(h.getRow().clientTransactionId, null);
    assert.equal(h.steps().filter((s) => s === 'checkout').length, 1);
    assert.ok(!h.steps().includes('terminate'));
    const status = await send(h, '/api/sumup/checkout/status', { idempotencyKey: IDEM });
    assert.equal(status.body.status, 'failed');
  }
});

test('ambiguous createCheckout error (network, 5xx, unreadable 201) keeps the claim pending and unbound, never failed', async () => {
  const cases = {
    network: () => { throw new TypeError('fetch failed'); },
    unavailable: () => ok({ title: 'unavailable' }, 503),
    invalid_response: () => ok({ data: { checkout_id: CHECKOUT_ID } }, 201),
  };
  for (const [kind, checkout] of Object.entries(cases)) {
    const h = harness({ role: 'staff', creds: connectedSecrets, sumup: { checkout } });
    const started = await send(h, '/api/sumup/checkout', { idempotencyKey: IDEM, amountCents: 1500 });
    assert.equal(started.status, 200, kind);
    assert.equal(started.body.status, 'pending', kind);
    assert.equal(started.body.bound, false, kind);
    assert.equal(h.getRow().status, 'pending', kind);
    assert.equal(h.getRow().clientTransactionId, null, kind);
    assert.equal(h.rpcs('sumup_set_checkout_status_v1').length, 0, kind);
    assert.ok(h.steps().includes('terminate'), `${kind}: best-effort terminate`);
    const status = await send(h, '/api/sumup/checkout/status', { idempotencyKey: IDEM });
    assert.equal(status.body.status, 'pending', kind);
    assert.equal(status.body.bound, false, kind);
    const retry = await send(h, '/api/sumup/checkout', { idempotencyKey: IDEM, amountCents: 1500 });
    assert.equal(retry.body.status, 'pending', kind);
    assert.equal(h.steps().filter((s) => s === 'checkout').length, 1, `${kind}: no second SumUp checkout`);
  }
  const failingTerminate = harness({
    role: 'staff', creds: connectedSecrets,
    sumup: { checkout: () => ok({}, 502), terminate: () => { throw new TypeError('fetch failed'); } },
  });
  const started = await send(failingTerminate, '/api/sumup/checkout', { idempotencyKey: IDEM, amountCents: 1500 });
  assert.equal(started.body.status, 'pending');
  assert.equal(failingTerminate.getRow().status, 'pending');
});

test('decline and cancel leave no successful checkout; terminate is called on cancel', async () => {
  const decline = harness({
    role: 'kitchen',
    creds: connectedSecrets,
    sumup: {
      checkout: () => ok({ data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX } }),
      getCheckout: () => ok({
        data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX, status: 'failed', payment_failure_reason: 'declined' },
      }),
    },
  });
  await send(decline, '/api/sumup/checkout', { idempotencyKey: IDEM, amountCents: 900 });
  const failed = await send(decline, '/api/sumup/checkout/status', { idempotencyKey: IDEM });
  assert.equal(failed.body.status, 'failed');

  const cancelH = harness({
    role: 'staff',
    creds: connectedSecrets,
    sumup: {
      checkout: () => ok({ data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX } }),
      terminate: () => new Response(null, { status: 204 }),
      getCheckout: () => ok({
        data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX, status: 'cancelled' },
      }),
    },
  });
  await send(cancelH, '/api/sumup/checkout', { idempotencyKey: 'bbbbbbbb-0000-4000-8000-0000000000b2', amountCents: 500 });
  const cancelled = await send(cancelH, '/api/sumup/checkout/cancel', { idempotencyKey: 'bbbbbbbb-0000-4000-8000-0000000000b2' });
  assert.equal(cancelled.body.status, 'cancelled');
  assert.ok(cancelH.steps().includes('terminate'));
  assert.ok(cancelH.steps().includes('getCheckout'));
});

test('cancel with terminate conflict keeps pending and does not write cancelled', async () => {
  const h = harness({
    role: 'staff',
    creds: connectedSecrets,
    sumup: {
      checkout: () => ok({ data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX } }),
      terminate: () => ok({ title: 'conflict' }, 409),
    },
  });
  await send(h, '/api/sumup/checkout', { idempotencyKey: IDEM, amountCents: 1500 });
  const cancelled = await send(h, '/api/sumup/checkout/cancel', { idempotencyKey: IDEM });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.status, 'pending');
  assert.equal(h.getRow().status, 'pending');
  assert.equal(h.rpcs('sumup_set_checkout_status_v1').length, 0);
});

test('cancel of unbound pending does not write cancelled', async () => {
  const h = harness({
    role: 'staff',
    creds: connectedSecrets,
    checkout: {
      id: 'chk-1', idempotencyKey: IDEM, amountCents: 1500, currency: 'EUR', readerId: READER,
      clientTransactionId: null, checkoutId: null, status: 'pending', failureReason: null,
    },
    sumup: {
      terminate: () => new Response(null, { status: 204 }),
    },
  });
  const cancelled = await send(h, '/api/sumup/checkout/cancel', { idempotencyKey: IDEM });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.status, 'pending');
  assert.equal(h.getRow().status, 'pending');
  assert.equal(h.getRow().checkoutId, null);
  assert.ok(h.steps().includes('terminate'));
  assert.equal(h.rpcs('sumup_set_checkout_status_v1').length, 0);
});

test('status masks unbound cancelled as pending; create_failed stays failed', async () => {
  const masked = harness({
    role: 'staff',
    creds: connectedSecrets,
    checkout: {
      id: 'chk-1', idempotencyKey: IDEM, amountCents: 1500, currency: 'EUR', readerId: READER,
      clientTransactionId: null, checkoutId: null, status: 'cancelled', failureReason: 'cancelled_by_desk',
    },
  });
  const pending = await send(masked, '/api/sumup/checkout/status', { idempotencyKey: IDEM });
  assert.equal(pending.body.status, 'pending');
  // Unbound: the Theke marks it "unklar" after the grace time instead of waiting forever.
  assert.equal(pending.body.bound, false);
  assert.equal(masked.getRow().status, 'cancelled');
  assert.equal(masked.steps().filter((s) => s === 'getCheckout').length, 0);

  const failed = harness({
    role: 'staff',
    creds: connectedSecrets,
    checkout: {
      id: 'chk-1', idempotencyKey: IDEM, amountCents: 1500, currency: 'EUR', readerId: READER,
      clientTransactionId: null, checkoutId: null, status: 'failed', failureReason: 'create_failed',
    },
  });
  const status = await send(failed, '/api/sumup/checkout/status', { idempotencyKey: IDEM });
  assert.equal(status.body.status, 'failed');
});

test('status masks local cancelled as pending when getCheckout is unreachable', async () => {
  const h = harness({
    role: 'staff',
    creds: connectedSecrets,
    checkout: {
      id: 'chk-1', idempotencyKey: IDEM, amountCents: 1500, currency: 'EUR', readerId: READER,
      clientTransactionId: CLIENT_TX, checkoutId: CHECKOUT_ID, status: 'cancelled', failureReason: 'cancelled_by_desk',
    },
    sumup: {
      getCheckout: () => ok({ title: 'unavailable' }, 503),
    },
  });
  const status = await send(h, '/api/sumup/checkout/status', { idempotencyKey: IDEM });
  assert.equal(status.body.status, 'pending');
  assert.equal(h.getRow().status, 'cancelled');
});

test('webhook marks successful only after SumUp getCheckout confirms; sticky successful ignores later failed', async () => {
  const h = harness({
    creds: connectedSecrets,
    checkout: {
      id: 'chk-1', idempotencyKey: IDEM, amountCents: 1500, currency: 'EUR', readerId: READER,
      clientTransactionId: CLIENT_TX, checkoutId: CHECKOUT_ID, status: 'pending', failureReason: null,
    },
    sumup: {
      getCheckout: () => ok({
        data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX, status: 'successful' },
      }),
    },
  });
  const prev = globalThis.fetch; globalThis.fetch = h.fetch;
  try {
    const res = await worker.fetch(new Request('https://admin.example/api/sumup/webhook', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event_type: 'solo.transaction.updated',
        payload: { client_transaction_id: CLIENT_TX, status: 'successful' },
      }),
    }), env);
    assert.equal(res.status, 200);
    assert.equal(h.getRow().status, 'successful');
    assert.ok(h.steps().includes('getCheckout'));
    const res2 = await worker.fetch(new Request('https://admin.example/api/sumup/webhook', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event_type: 'solo.transaction.updated',
        payload: { client_transaction_id: CLIENT_TX, status: 'failed', failure_reason: 'late' },
      }),
    }), env);
    assert.equal(res2.status, 200);
    assert.equal(h.getRow().status, 'successful');
  } finally { globalThis.fetch = prev; }
});

test('forged successful webhook is ignored when SumUp getCheckout is not successful', async () => {
  const h = harness({
    creds: connectedSecrets,
    checkout: {
      id: 'chk-1', idempotencyKey: IDEM, amountCents: 1500, currency: 'EUR', readerId: READER,
      clientTransactionId: CLIENT_TX, checkoutId: CHECKOUT_ID, status: 'pending', failureReason: null,
    },
    sumup: {
      getCheckout: () => ok({
        data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX, status: 'pending' },
      }),
    },
  });
  const prev = globalThis.fetch; globalThis.fetch = h.fetch;
  try {
    const res = await worker.fetch(new Request('https://admin.example/api/sumup/webhook', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event_type: 'solo.transaction.updated',
        payload: { client_transaction_id: CLIENT_TX, status: 'successful' },
      }),
    }), env);
    assert.equal(res.status, 200);
    assert.equal(h.getRow().status, 'pending');
    assert.ok(h.steps().includes('getCheckout'));
  } finally { globalThis.fetch = prev; }
});

test('failed webhook is ignored without writing DB; only getCheckout via status may mark failed', async () => {
  const h = harness({
    role: 'staff',
    creds: connectedSecrets,
    checkout: {
      id: 'chk-1', idempotencyKey: IDEM, amountCents: 1500, currency: 'EUR', readerId: READER,
      clientTransactionId: CLIENT_TX, checkoutId: CHECKOUT_ID, status: 'pending', failureReason: null,
    },
    sumup: {
      getCheckout: () => ok({
        data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX, status: 'pending' },
      }),
    },
  });
  const prev = globalThis.fetch; globalThis.fetch = h.fetch;
  try {
    const res = await worker.fetch(new Request('https://admin.example/api/sumup/webhook', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event_type: 'solo.transaction.updated',
        payload: { client_transaction_id: CLIENT_TX, status: 'failed', failure_reason: 'forged' },
      }),
    }), env);
    assert.equal(res.status, 200);
    assert.equal(h.getRow().status, 'pending');
    assert.equal(h.steps().filter((s) => s === 'getCheckout').length, 0);
    assert.equal(h.rpcs('sumup_set_checkout_status_v1').length, 0);
  } finally { globalThis.fetch = prev; }

  const declined = harness({
    role: 'staff',
    creds: connectedSecrets,
    checkout: {
      id: 'chk-1', idempotencyKey: IDEM, amountCents: 1500, currency: 'EUR', readerId: READER,
      clientTransactionId: CLIENT_TX, checkoutId: CHECKOUT_ID, status: 'pending', failureReason: null,
    },
    sumup: {
      getCheckout: () => ok({
        data: {
          checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX,
          status: 'failed', payment_failure_reason: 'declined',
        },
      }),
    },
  });
  const failed = await send(declined, '/api/sumup/checkout/status', { idempotencyKey: IDEM });
  assert.equal(failed.body.status, 'failed');
  assert.ok(declined.steps().includes('getCheckout'));
});

test('status promotes remote successful over local cancelled and masks remote-pending', async () => {
  const promote = harness({
    role: 'staff',
    creds: connectedSecrets,
    checkout: {
      id: 'chk-1', idempotencyKey: IDEM, amountCents: 1500, currency: 'EUR', readerId: READER,
      clientTransactionId: CLIENT_TX, checkoutId: CHECKOUT_ID, status: 'cancelled', failureReason: 'cancelled_by_desk',
    },
    sumup: {
      getCheckout: () => ok({
        data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX, status: 'successful' },
      }),
    },
  });
  const okStatus = await send(promote, '/api/sumup/checkout/status', { idempotencyKey: IDEM });
  assert.equal(okStatus.body.status, 'successful');

  const masked = harness({
    role: 'staff',
    creds: connectedSecrets,
    checkout: {
      id: 'chk-1', idempotencyKey: IDEM, amountCents: 1500, currency: 'EUR', readerId: READER,
      clientTransactionId: CLIENT_TX, checkoutId: CHECKOUT_ID, status: 'cancelled', failureReason: 'cancelled_by_desk',
    },
    sumup: {
      getCheckout: () => ok({
        data: { checkout_id: CHECKOUT_ID, client_transaction_id: CLIENT_TX, status: 'pending' },
      }),
    },
  });
  const pending = await send(masked, '/api/sumup/checkout/status', { idempotencyKey: IDEM });
  assert.equal(pending.body.status, 'pending');
  assert.equal(masked.getRow().status, 'cancelled');
});

test('pair stores reader id; theke-status reports readerReady', async () => {
  const h = harness({
    creds: {
      merchantCode: MERCHANT, apiKey: API_KEY, affiliateKey: AFFILIATE,
      affiliateAppId: 'de.koefteman.admin', readerId: null, enabled: true,
    },
  });
  const paired = await send(h, '/api/sumup/pair', { pairingCode: '4WLFDSBF', name: 'Theke' });
  assert.equal(paired.status, 200);
  assert.equal(paired.body.readerReady, true);
  assert.equal(paired.body.readerId, READER);
  const desk = harness({ role: 'staff', creds: h.getSecrets() });
  const theke = await send(desk, '/api/sumup/theke-status', {});
  assert.equal(theke.body.readerReady, true);
});

test('Cloud API stays off after connect and pair until the owner switches it on', async () => {
  const h = harness();
  const connected = await send(h, '/api/sumup/connect', {
    merchantCode: MERCHANT, apiKey: API_KEY, affiliateKey: AFFILIATE, affiliateAppId: 'de.koefteman.admin',
  });
  assert.equal(connected.body.enabled, false);
  assert.equal(h.rpcs('save_sumup_credentials_v1')[0].p_enabled, undefined, 'saving credentials never sets enabled');
  const paired = await send(h, '/api/sumup/pair', { pairingCode: '4WLFDSBF', name: 'Theke' });
  assert.equal(paired.body.readerId, READER);
  assert.equal(paired.body.enabled, false);
  assert.equal(paired.body.readerReady, false);
  const desk = harness({ role: 'staff', creds: h.getSecrets() });
  assert.equal((await send(desk, '/api/sumup/theke-status', {})).body.readerReady, false);
  const refused = await send(desk, '/api/sumup/checkout', { idempotencyKey: IDEM, amountCents: 1500 });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, 'reader_not_ready');
  assert.ok(!desk.steps().includes('checkout'));

  const enabled = await send(h, '/api/sumup/enabled', { enabled: true });
  assert.equal(enabled.body.enabled, true);
  assert.equal(enabled.body.readerReady, true);
  const reconnected = await send(h, '/api/sumup/connect', {
    merchantCode: MERCHANT, apiKey: API_KEY, affiliateKey: AFFILIATE, affiliateAppId: 'de.koefteman.admin',
  });
  assert.equal(reconnected.body.enabled, true, 're-saving credentials keeps the switch');
  const deskOn = harness({ role: 'staff', creds: h.getSecrets() });
  assert.equal((await send(deskOn, '/api/sumup/theke-status', {})).body.readerReady, true);
});

test('invalid credentials never reach save RPC', async () => {
  const h = harness({ sumup: { list: () => ok({ title: 'unauthorized' }, 401) } });
  const r = await send(h, '/api/sumup/connect', {
    merchantCode: MERCHANT, apiKey: API_KEY, affiliateKey: AFFILIATE,
  });
  assert.equal(r.status, 400);
  assert.equal(h.rpcs('save_sumup_credentials_v1').length, 0);
});

// Current SumUp keys: Secret API Key "sup_sk_…", Affiliate Key "sup_afk_…" (owner 27.11.2026). Synthetic values only.
const PREFIXED_API_KEY = 'sup_sk_TESTxxxxxxxxxxxxxxxxxxxxxxxx';
const PREFIXED_AFFILIATE = 'sup_afk_TESTxxxxxxxx_xxxx-xxxxxxxxxxxx';

test('connect accepts sup_sk_/sup_afk_ keys and the older formats, trims surrounding whitespace before check and save', async () => {
  for (const [apiKey, affiliateKey] of [
    [PREFIXED_API_KEY, PREFIXED_AFFILIATE],
    [PREFIXED_API_KEY, AFFILIATE],
    ['TESTxxxxxxxxxxxxxxxx.xx~xx+xx/xx=', PREFIXED_AFFILIATE],
  ]) {
    const h = harness();
    const r = await send(h, '/api/sumup/connect', {
      merchantCode: ` ${MERCHANT}\n`, apiKey: `  ${apiKey}\t`, affiliateKey: `\n${affiliateKey} `, affiliateAppId: ' de.koefteman.admin ',
    });
    assert.equal(r.status, 200, `${apiKey} / ${affiliateKey}: ${JSON.stringify(r.body)}`);
    assert.deepEqual(h.steps(), ['list']);
    const saved = h.rpcs('save_sumup_credentials_v1')[0];
    assert.equal(saved.p_merchant_code, MERCHANT);
    assert.equal(saved.p_api_key, apiKey);
    assert.equal(saved.p_affiliate_key, affiliateKey);
    assert.equal(saved.p_affiliate_app_id, 'de.koefteman.admin');
  }
});

test('connect names the invalid field without echoing its value and never calls SumUp', async () => {
  const valid = { merchantCode: MERCHANT, apiKey: PREFIXED_API_KEY, affiliateKey: PREFIXED_AFFILIATE, affiliateAppId: 'de.koefteman.admin' };
  for (const [field, value, label] of [
    ['merchantCode', 'MK-10', 'Merchant Code'],
    ['apiKey', 'sup_sk_TESTxxxxx', 'API-Schlüssel'],
    ['apiKey', 'sup_sk_TESTxxxxxxxxxxxx xxxxxxxxxxx', 'API-Schlüssel'],
    ['apiKey', `sup_sk_${'x'.repeat(506)}`, 'API-Schlüssel'],
    ['affiliateKey', 'sup_afk_short', 'Affiliate Key'],
    ['affiliateKey', 'sup_afk_TEST.xxxxxxxxxxxx', 'Affiliate Key'],
    ['affiliateKey', `sup_afk_${'x'.repeat(121)}`, 'Affiliate Key'],
    ['affiliateKey', 'TESTxxxx-not-hex', 'Affiliate Key'],
    ['affiliateAppId', 'de koefteman', 'Affiliate App-ID'],
  ]) {
    const h = harness();
    const r = await send(h, '/api/sumup/connect', { ...valid, [field]: value });
    assert.equal(r.status, 400, `${field}=${value}`);
    assert.equal(r.body.code, 'invalid_input');
    assert.equal(r.body.error, `${label} hat ein ungültiges Format.`);
    assert.ok(!JSON.stringify(r.body).includes(value), 'value not echoed');
    assert.deepEqual(h.steps(), []);
    assert.equal(h.rpcs('save_sumup_credentials_v1').length, 0);
  }
});
