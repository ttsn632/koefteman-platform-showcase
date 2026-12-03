// Theke Bondruck API: POST /api/hellocash/receipts/print returns a short-lived URL; GET print-file serves narrow
// HTML from HelloCash invoice JSON (never the digital customer page, never a second invoice).
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './load-module.mjs';

const worker = (await loadModule('../src/worker.ts')).default;
const TENANT = 'aaaaaaaa-0000-4000-8000-00000000000a';
const ORDER = 'eeeeeeee-0000-4000-8000-00000000000e';
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzY29wZXMiOltdfQ.hellocash-secret-token';
const env = {
  PAYMENT_MODE: 'live', VITE_SUPABASE_URL: 'https://supabase.mock', VITE_SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-secret-for-hmac', ASSETS: { fetch: () => new Response('asset') },
};
const ok = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

const INVOICE = {
  id: 222226009, type: 'invoice', invoice_number: 'RE-99', status: 'completed', mode: 'test',
  gross_total: 2.5, currency: 'EUR', tax_total: 0.16, net_total: 2.34, tip: 0, discount_amount: null,
  note: 'Theke Nr. 12', has_reference: false, small_business: false, differential_taxation: false,
  tax_benefit: { type: 'none', text: null },
  taxes: [{ rate: 7, gross: 2.5, net: 2.34, tax: 0.16 }],
  paid_amount: 2.5, outstanding_amount: 0, payment_status: 'paid', written_off: null, cancellation: null,
  cashier: { id: 3, name: 'Online-Shop' }, customer: null,
  company: {
    name: 'Köfteman', street: 'Testweg', house_number: '2', postal_code: '10115', city: 'Berlin',
    country: 'DE', email: null, website: null, phone_number: null, uid_number: 'DE99', iban: null, bic: null,
  },
  items: [{
    id: 1, name: 'Ayran', quantity: 1, unit_price: 2.34, gross_unit_price: 2.5, total: 2.34, tax_rate: 7,
    discount: { unit: 'absolute', value: 0 }, service_id: null, article_id: 10, foreign_company: null,
  }],
  payment_methods: [{ name: 'Bar', total: 2.5 }],
  signature: {
    qr_code_data: 'V0;TSE;1;Beleg^2.50;9;10;2026-10-27T12:00:00.000Z;2026-10-27T12:00:01.000Z;ecdsa-plain-SHA256;utcTime;SIG;PK',
    text: 'TSE', additional_text: null,
    receipt_lines: [
      { label: 'TSE-Seriennummer', value: 'ser-1' },
      { label: 'Signaturzähler', value: '10' },
      { label: 'Transaktion', value: '9' },
      { label: 'Start', value: '2026-10-27T12:00:00.000Z' },
      { label: 'Ende', value: '2026-10-27T12:00:01.000Z' },
      { label: 'Signatur', value: 'SIG' },
    ],
    cancellation: null,
  },
  created_at: '2026-10-27T12:00:01Z',
};

function harness() {
  const calls = [];
  const fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const call = { url, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body };
    calls.push(call);
    if (url.host === 'supabase.mock') {
      if (url.pathname === '/rest/v1/rpc/get_tenant_access_v1') {
        return ok({ tenantId: TENANT, userId: 'user-1', role: 'staff', tenantActive: true });
      }
      if (url.pathname === '/rest/v1/rpc/order_receipt_v1') {
        assert.equal(init.headers.authorization, 'Bearer jwt');
        return ok({
          enabled: true,
          receipts: [{ kind: 'sale', status: 'issued', externalId: '222226009', receiptUrl: 'https://myhellocash.com/r/digital' }],
        });
      }
      if (url.pathname === '/rest/v1/rpc/hellocash_token_v1') {
        assert.equal(init.headers.authorization, 'Bearer service-role-secret-for-hmac');
        return ok({ token: TOKEN, companyId: '4711', testMode: true });
      }
      throw new Error('unexpected rpc ' + url.pathname);
    }
    assert.equal(url.host, 'myhellocash.com');
    assert.equal(url.pathname, '/api/v2/invoices/222226009');
    assert.equal(init.headers.authorization, `Bearer ${TOKEN}`);
    return ok({ data: INVOICE });
  };
  return { calls, fetch };
}

test('receipts/print returns own print-file url; print-file serves HTML with fiscal fields; size=2 retained client-side', async () => {
  const h = harness();
  const prev = globalThis.fetch;
  const keep = { log: console.log, warn: console.warn, error: console.error };
  for (const level of ['log', 'warn', 'error']) console[level] = () => {};
  globalThis.fetch = h.fetch;
  try {
    const print = await worker.fetch(new Request('https://admin.example/api/hellocash/receipts/print', {
      method: 'POST',
      headers: { authorization: 'Bearer jwt', 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: TENANT, orderId: ORDER, source: 'admin_ui' }),
    }), env);
    assert.equal(print.status, 200);
    const body = await print.json();
    assert.match(body.url, /^https:\/\/admin\.example\/api\/hellocash\/receipts\/print-file\?t=/);
    assert.doesNotMatch(body.url, /myhellocash\.com/);

    const file = await worker.fetch(new Request(body.url), env);
    assert.equal(file.status, 200);
    assert.match(file.headers.get('content-type') ?? '', /^text\/html;\s*charset=utf-8$/i);
    const html = await file.text();
    assert.match(html, /charset="utf-8"/);
    assert.match(html, /Köfteman/);
    assert.doesNotMatch(html, /Koefteman/);
    assert.match(html, /RE-99/);
    assert.match(html, /Ayran/);
    assert.match(html, /Bar/);
    assert.match(html, /TSE-Seriennummer/);
    assert.match(html, /Signaturzähler/);
    assert.match(html, /Transaktion/);
    assert.match(html, /Signatur/);
    assert.match(html, /<svg /);
    assert.match(html, /width=384/);
    assert.match(html, /width:100%/);
    assert.ok(h.calls.some(c => c.url.pathname === '/api/v2/invoices/222226009'));
    assert.ok(!h.calls.some(c => c.url.pathname.endsWith('/pdf')));
  } finally {
    globalThis.fetch = prev;
    Object.assign(console, keep);
  }
});
