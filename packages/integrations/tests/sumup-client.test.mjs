// SumUp Cloud API client (src/sumup.ts): pairing, checkout, terminate, webhook parse against a mocked SumUp.
// API key and affiliate key never appear in errors. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load.mjs';

const {
  createSumUpClient, SumUpError, sumupErrorMessage, parseSumUpWebhook, SUMUP_API_BASE,
} = await load('sumup.ts');

const API_KEY = 'sup_sk_test_secret_value_abcdef';
const AFFILIATE = '00000000-0000-4000-8000-00000000a0f1';
const MERCHANT = 'MTEST00A';
const READER = 'rdr_3MSAFM23CK82VSTT4BN6RWSQ65';
const ok = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

function client(handler) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const call = { url: new URL(String(url)), method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body };
    calls.push(call);
    return handler(call, calls.length);
  };
  return { calls, api: createSumUpClient({ apiKey: API_KEY, fetch }) };
}

async function failure(promise) {
  try { await promise; } catch (error) { return error; }
  assert.fail('expected an error');
}

test('list readers: Bearer auth, mapped device model', async () => {
  const { calls, api } = client(() => ok({ items: [{ id: READER, name: 'Theke', status: 'paired', device: { model: 'solo', identifier: 'U1' } }] }));
  const list = await api.listReaders(MERCHANT);
  assert.deepEqual(list, [{ id: READER, name: 'Theke', status: 'paired', deviceModel: 'solo', deviceIdentifier: 'U1' }]);
  assert.equal(String(calls[0].url), `${SUMUP_API_BASE}/v0.1/merchants/${MERCHANT}/readers`);
  assert.equal(calls[0].headers.authorization, `Bearer ${API_KEY}`);
});

test('create reader: pairing code body', async () => {
  const { calls, api } = client(() => ok({ id: READER, name: 'Theke', status: 'paired', device: { model: 'virtual-solo' } }));
  const reader = await api.createReader(MERCHANT, '4WLFDSBF', 'Theke');
  assert.equal(reader.deviceModel, 'virtual-solo');
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].body), { pairing_code: '4WLFDSBF', name: 'Theke' });
});

test('create checkout: amount, affiliate, return_url; secrets not in error', async () => {
  const { calls, api } = client(() => ok({
    data: { checkout_id: '0c0c0000-0000-4000-8000-000000000001', client_transaction_id: '0c0c0000-0000-4000-8000-000000000002' },
  }));
  const checkout = await api.createCheckout(MERCHANT, READER, {
    amountCents: 1500,
    affiliateAppId: 'de.koefteman.admin',
    affiliateKey: AFFILIATE,
    foreignTransactionId: 'aaaaaaaa-0000-4000-8000-000000000001',
    returnUrl: 'https://admin.example/api/sumup/webhook',
  });
  assert.equal(checkout.clientTransactionId, '0c0c0000-0000-4000-8000-000000000002');
  assert.equal(checkout.checkoutId, '0c0c0000-0000-4000-8000-000000000001');
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(body.total_amount, { currency: 'EUR', minor_unit: 2, value: 1500 });
  assert.equal(body.affiliate.key, AFFILIATE);
  assert.equal(body.return_url, 'https://admin.example/api/sumup/webhook');

  const err = await failure(client(() => ok({ title: `bad ${API_KEY}` }, 401)).api.listReaders(MERCHANT));
  assert.equal(err.kind, 'unauthorized');
  assert.doesNotMatch(String(err.message) + sumupErrorMessage(err), new RegExp(API_KEY));
});

test('get checkout + terminate + webhook parse', async () => {
  const { api } = client((call) => {
    if (call.url.pathname.endsWith('/terminate')) return new Response(null, { status: 204 });
    return ok({ status: 'failed', client_transaction_id: 'tx-1', payment_failure_reason: 'declined', checkout_id: 'c-1' });
  });
  const status = await api.getCheckout(MERCHANT, READER, 'c-1');
  assert.equal(status.status, 'failed');
  await api.terminateCheckout(MERCHANT, READER);
  assert.deepEqual(parseSumUpWebhook({
    event_type: 'solo.transaction.updated',
    payload: { client_transaction_id: 'tx-1', status: 'successful' },
  }), { clientTransactionId: 'tx-1', status: 'successful', failureReason: null });
  assert.equal(parseSumUpWebhook({ payload: { status: 'pending' } }), null);
});

test('conflict and network map to SumUpError kinds', async () => {
  const conflict = await failure(client(() => ok({ title: 'busy' }, 409)).api.createCheckout(MERCHANT, READER, {
    amountCents: 100, affiliateAppId: 'de.koefteman.admin', affiliateKey: AFFILIATE, foreignTransactionId: 'aaaaaaaa-0000-4000-8000-000000000002',
  }));
  assert.equal(conflict.kind, 'conflict');
  const net = await failure(client(() => { throw new Error('offline'); }).api.listReaders(MERCHANT));
  assert.equal(net.kind, 'network');
  assert.ok(net instanceof SumUpError);
});
