// Epson Server Direct Print endpoint (docs/EPSON_NETZDRUCK.md): POST /api/print/sdp with HTTP Digest per printer,
// GetRequest hands over the oldest due job as ePOS-Print XML, SetResponse stores the printer's answer; rate limited.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadModule } from './load-module.mjs';

const worker = (await loadModule('../src/worker.ts')).default;
const sdp = await loadModule('../src/serverDirectPrint.ts');
const TENANT = 'aaaaaaaa-0000-4000-8000-00000000000a';
const PRINTER = 'bbbbbbbb-0000-4000-8000-00000000000b';
const SDP_ID = 'kp0123456789ab';
const PASSWORD = '0123456789abcdef01234567';
const env = {
  PAYMENT_MODE: 'live', VITE_SUPABASE_URL: 'https://supabase.mock', VITE_SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-secret-for-hmac', ASSETS: { fetch: () => new Response('asset') },
};
const ok = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const md5 = text => createHash('md5').update(text, 'utf8').digest('hex');

const INVOICE = {
  id: 8001, invoice_number: 'RE-99', status: 'completed', mode: 'test', gross_total: 2.5, currency: 'EUR', tax_total: 0.16, net_total: 2.34,
  note: 'Theke Nr. 12', taxes: [{ rate: 7, gross: 2.5, net: 2.34, tax: 0.16 }], payment_methods: [{ name: 'Bar', total: 2.5 }],
  company: { name: 'Köfteman', street: 'Testweg', house_number: '2', postal_code: '10115', city: 'Berlin', country: 'DE', uid_number: 'DE99' },
  items: [{ id: 1, name: 'Ayran', quantity: 1, unit_price: 2.34, gross_unit_price: 2.5, total: 2.34, tax_rate: 7, discount: { unit: 'absolute', value: 0 } }],
  signature: { qr_code_data: 'V0;TSE;1;Beleg^2.50;9;10;SIG;PK', text: 'TSE', receipt_lines: [{ label: 'TSE-Seriennummer', value: 'ser-1' }] },
  created_at: '2026-10-27T12:00:01Z',
};
const KITCHEN_JOB = {
  id: 'cccccccc-0000-4000-8000-00000000000c', tenantId: TENANT, receiptType: 'kitchen', orderId: 'dddddddd-0000-4000-8000-00000000000d',
  attempts: 1, maxAttempts: 5, printjobid: 'kp00000000000000000001', paperWidthMm: 80,
  context: {
    order: { order_number: 128, order_type: 'pickup', channel: 'online', payment_method: 'cash', notes: 'Bitte klingeln', created_at: '2026-10-28T11:04:00Z' },
    items: [{ product_name: 'Köfte Classic', quantity: 2, preparation_note: 'scharf', loyalty_reward: null,
      options: [{ id: 'o1', name: 'Knoblauch', price_delta_cents: 0 }, { id: 'o1', name: 'Knoblauch', price_delta_cents: 0 }] }],
  },
};

// A fake Supabase (and HelloCash) answering the endpoint's RPCs; claims are served from a queue.
function harness({ claims = [], printer = { printerId: PRINTER, tenantId: TENANT, paperWidthMm: 80, password: PASSWORD }, limited = false, invoice = INVOICE } = {}) {
  const calls = [];
  const queue = [...claims];
  const fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ path: url.pathname, body });
    if (url.host === 'supabase.mock') {
      assert.equal(init.headers.authorization, 'Bearer service-role-secret-for-hmac');
      if (url.pathname === '/rest/v1/rpc/consume_rate_limit_v1') {
        assert.equal(body.p_action, 'print_poll');
        return ok(limited ? { allowed: false, retryAfterSeconds: 42 } : { allowed: true, retryAfterSeconds: 0 });
      }
      if (url.pathname === '/rest/v1/rpc/sdp_printer_credentials_v1') return ok(body.p_sdp_id === SDP_ID ? printer : null);
      if (url.pathname === '/rest/v1/rpc/claim_print_job_v1') {
        assert.deepEqual(body, { p_printer_id: PRINTER, p_lease_seconds: 60 });
        return ok(queue.shift() ?? null);
      }
      if (url.pathname === '/rest/v1/rpc/finish_print_job_v1') return ok('printed');
      if (url.pathname === '/rest/v1/rpc/hellocash_token_v1') return ok({ token: 'hc-token', companyId: '4711' });
      throw new Error('unexpected rpc ' + url.pathname);
    }
    assert.equal(url.host, 'myhellocash.com');
    assert.equal(url.pathname, '/api/v2/invoices/8001');
    return invoice ? ok({ data: invoice }) : new Response('{"error":"down"}', { status: 503 });
  };
  return { calls, fetch, rpc: name => calls.filter(c => c.path === `/rest/v1/rpc/${name}`) };
}

async function withHarness(h, run) {
  const prev = globalThis.fetch;
  const keep = { log: console.log, warn: console.warn, error: console.error };
  const lines = [];
  for (const level of ['log', 'warn', 'error']) console[level] = line => lines.push(String(line));
  globalThis.fetch = h.fetch;
  try { return await run(lines); } finally { globalThis.fetch = prev; Object.assign(console, keep); }
}

const URL_SDP = 'https://admin.example/api/print/sdp';
const post = (form, headers = {}) => worker.fetch(new Request(URL_SDP, {
  method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': '203.0.113.9', ...headers }, body: new URLSearchParams(form).toString(),
}), env);

// The printer's side of Digest: ask, read the challenge, answer it.
async function login({ user = SDP_ID, password = PASSWORD, uri = '/api/print/sdp' } = {}) {
  const challenge = await post({ ConnectionType: 'GetRequest', ID: user });
  assert.equal(challenge.status, 401);
  const header = challenge.headers.get('www-authenticate');
  const nonce = /nonce="([^"]+)"/.exec(header)[1];
  const nc = '00000001', cnonce = '0a4f113b';
  const response = md5(`${md5(`${user}:koefteman-print:${password}`)}:${nonce}:${nc}:${cnonce}:auth:${md5(`POST:${uri}`)}`);
  return `Digest username="${user}", realm="koefteman-print", nonce="${nonce}", uri="${uri}", algorithm=MD5, response="${response}", qop=auth, nc=${nc}, cnonce="${cnonce}"`;
}

test('md5 and Digest: test vectors, RFC 2617 example, constant-time match, malformed headers refused', () => {
  for (const text of ['', 'abc', 'message digest', 'Köfte ß €', 'x'.repeat(1000)]) assert.equal(sdp.md5Hex(text), md5(text), text);
  const auth = sdp.parseDigest('Digest username="Mufasa", realm="testrealm@host.com", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", uri="/dir/index.html", qop=auth, nc=00000001, cnonce="0a4f113b", response="6629fae49393a05397450978507c4ef1", opaque="5ccc069c403ebaf9f0171e9517f40e41"');
  assert.equal(auth.username, 'Mufasa');
  assert.equal(sdp.digestMatches(auth, 'GET', 'Circle Of Life'), true);
  assert.equal(sdp.digestMatches(auth, 'GET', 'Circle Of Lies'), false);
  assert.equal(sdp.digestMatches({ ...auth, algorithm: 'SHA-256' }, 'GET', 'Circle Of Life'), false);
  assert.equal(sdp.parseDigest('Basic dXNlcjpwYXNz'), null);
  assert.equal(sdp.parseDigest('Digest username="a", realm="b", nonce="c", uri="/", response="nothex"'), null);
  assert.equal(sdp.parseDigest('Digest username="a", realm="b", nonce="c", uri="/", response="6629fae49393a05397450978507c4ef1", qop=auth'), null, 'qop without nc/cnonce');
  assert.equal(sdp.parseDigest(null), null);
});

test('nonce: issued and checked by the Worker key; stale after 5 minutes; forged or foreign nonces are invalid', async () => {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('k1'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const other = await crypto.subtle.importKey('raw', new TextEncoder().encode('k2'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const now = 1793200000;
  const nonce = await sdp.issueNonce(key, now);
  assert.match(nonce, /^1793200000-[0-9a-f]{32}$/);
  assert.equal(await sdp.checkNonce(key, nonce, now + 299), 'ok');
  assert.equal(await sdp.checkNonce(key, nonce, now + 301), 'stale');
  assert.equal(await sdp.checkNonce(other, nonce, now), 'invalid');
  assert.equal(await sdp.checkNonce(key, nonce.replace(/.$/, c => c === '0' ? '1' : '0'), now), 'invalid');
  assert.equal(await sdp.checkNonce(key, `1793200100-${nonce.split('-')[1]}`, now), 'invalid');
  assert.equal(await sdp.checkNonce(key, 'garbage', now), 'invalid');
});

test('login: no or wrong credentials get a Digest challenge, never a job; GET is refused; logs carry no login', async () => {
  const h = harness({ claims: [KITCHEN_JOB] });
  await withHarness(h, async lines => {
    const first = await post({ ConnectionType: 'GetRequest' });
    assert.equal(first.status, 401);
    assert.match(first.headers.get('www-authenticate'), /^Digest realm="koefteman-print", qop="auth", algorithm=MD5, nonce="\d{10}-[0-9a-f]{32}"$/);
    assert.equal(await first.text(), '');
    for (const header of [await login({ password: 'wrong-password-000000000' }), await login({ user: 'kp999999999999' }), await login({ uri: '/api/other' })]) {
      const res = await post({ ConnectionType: 'GetRequest' }, { authorization: header });
      assert.equal(res.status, 401, header);
    }
    const stale = (await login()).replace(/nonce="\d{10}-/, `nonce="${Math.floor(Date.now() / 1000) - 600}-`);
    assert.equal((await post({ ConnectionType: 'GetRequest' }, { authorization: stale })).status, 401, 'forged old nonce');
    assert.equal(h.rpc('claim_print_job_v1').length, 0, 'a job was claimed without login');
    const get = await worker.fetch(new Request(URL_SDP), env);
    assert.equal(get.status, 405);
    const logged = lines.join('\n');
    assert.ok(!logged.includes(SDP_ID) && !logged.includes(PASSWORD), logged);
    assert.ok(lines.some(l => l.includes('"route":"/api/print/sdp"') && l.includes('"reason":"sdp_auth_failed"')));
  });
});

test('GetRequest: the kitchen ticket comes as PrintRequestInfo with its printjobid; nothing to print is an empty 200', async () => {
  const h = harness({ claims: [KITCHEN_JOB] });
  await withHarness(h, async () => {
    const res = await post({ ConnectionType: 'GetRequest', ID: SDP_ID }, { authorization: await login() });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/xml; charset=utf-8');
    const xml = await res.text();
    assert.ok(xml.startsWith('<?xml version="1.0" encoding="utf-8"?><PrintRequestInfo Version="2.00">'));
    assert.ok(xml.includes('<printjobid>kp00000000000000000001</printjobid>'));
    for (const text of ['Küchenbon - kein Beleg', 'Nr. 128', 'Abholung - Bar - 12:04', '2x Köfte Classic', '  2x Knoblauch', '  Hinweis: scharf', 'Bestellhinweis: Bitte klingeln']) {
      assert.ok(xml.includes(text), text);
    }
    assert.equal(h.rpc('sdp_printer_credentials_v1')[0].body.p_sdp_id, SDP_ID);
    const empty = await post({ ConnectionType: 'GetRequest' }, { authorization: await login() });
    assert.equal(empty.status, 200);
    assert.equal(await empty.text(), '');
    assert.equal(h.rpc('finish_print_job_v1').length, 0);
  });
});

test('GetRequest: the fiscal receipt is rendered from the booked HelloCash invoice at the printer width; the test page too', async () => {
  const fiscal = { ...KITCHEN_JOB, receiptType: 'theke_fiscal', printjobid: 'kp00000000000000000002', paperWidthMm: 58, context: { provider: 'hellocash', saleExternalId: '8001' } };
  const testPage = { ...KITCHEN_JOB, receiptType: 'test', orderId: null, printjobid: 'kp00000000000000000003', context: { tenantName: 'Köfteman', printerLabel: 'Theke' } };
  const h = harness({ claims: [fiscal, testPage] });
  await withHarness(h, async () => {
    const xml = await (await post({ ConnectionType: 'GetRequest' }, { authorization: await login() })).text();
    assert.ok(xml.includes('<printjobid>kp00000000000000000002</printjobid>'));
    assert.ok(xml.includes('*** TEST-BELEG ***') && xml.includes('RE-99') && xml.includes('TSE-Seriennummer') && xml.includes('2,50 EUR'));
    assert.match(xml, /<symbol type="qrcode_model_2" level="level_m" width="3"[^>]*>V0;TSE;1;Beleg\^2\.50;9;10;SIG;PK<\/symbol>/);
    const page = await (await post({ ConnectionType: 'GetRequest' }, { authorization: await login() })).text();
    assert.ok(page.includes('<printjobid>kp00000000000000000003</printjobid>') && page.includes('Testdruck') && page.includes('Theke'));
  });
});

test('GetRequest: a job the Worker cannot render goes back to the queue (retry with code) and the next job is printed', async () => {
  const fiscal = { ...KITCHEN_JOB, receiptType: 'online_fiscal', printjobid: 'kp00000000000000000004', context: { provider: 'hellocash', saleExternalId: '8001' } };
  const h = harness({ claims: [fiscal, KITCHEN_JOB], invoice: null });
  await withHarness(h, async () => {
    const xml = await (await post({ ConnectionType: 'GetRequest' }, { authorization: await login() })).text();
    assert.ok(xml.includes('<printjobid>kp00000000000000000001</printjobid>'), xml);
    const [retry] = h.rpc('finish_print_job_v1');
    assert.equal(retry.body.p_printjobid, 'kp00000000000000000004');
    assert.equal(retry.body.p_outcome, 'retry');
    assert.match(retry.body.p_error_code, /^hellocash_/);
    assert.ok(retry.body.p_message.length > 0 && !retry.body.p_message.includes('hc-token'));
  });
});

test('SetResponse: printed and failed answers are stored per printjobid with the ePOS code and German text', async () => {
  const h = harness();
  const file = `<PrintResponseInfo Version="2.00"><ePOSPrint><Parameter><devid>local_printer</devid><printjobid>kp00000000000000000001</printjobid></Parameter>
<PrintResponse><response success="true" code="" status="251658262"/></PrintResponse></ePOSPrint><ePOSPrint><Parameter><printjobid>kp00000000000000000002</printjobid></Parameter>
<PrintResponse><response success="false" code="EPTR_COVER_OPEN" status="1"/></PrintResponse></ePOSPrint></PrintResponseInfo>`;
  await withHarness(h, async () => {
    const res = await post({ ConnectionType: 'SetResponse', ID: SDP_ID, ResponseFile: file }, { authorization: await login() });
    assert.equal(res.status, 200);
    assert.deepEqual(h.rpc('finish_print_job_v1').map(c => c.body), [
      { p_printer_id: PRINTER, p_printjobid: 'kp00000000000000000001', p_outcome: 'printed', p_error_code: null, p_message: null },
      { p_printer_id: PRINTER, p_printjobid: 'kp00000000000000000002', p_outcome: 'failed', p_error_code: 'EPTR_COVER_OPEN', p_message: 'Der Deckel des Druckers ist offen.' },
    ]);
    const empty = await post({ ConnectionType: 'SetResponse', ResponseFile: '<x/>' }, { authorization: await login() });
    assert.equal(empty.status, 400);
    const unknown = await post({ ConnectionType: 'Hello' }, { authorization: await login() });
    assert.equal(unknown.status, 400);
  });
});

test('rate limit: a client network over print_poll gets 429 with retry-after before any login check', async () => {
  const h = harness({ limited: true });
  await withHarness(h, async () => {
    const res = await post({ ConnectionType: 'GetRequest' });
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('retry-after'), '42');
    assert.equal(h.rpc('sdp_printer_credentials_v1').length, 0);
  });
});
