// Narrow HTML fiscal receipt for PassPRNT url= (docs/THEKE.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load.mjs';

const { buildReceiptHtml, RECEIPT_PRINT_WIDTH_CSS } = await load('receiptPrint.ts');

const invoice = {
  number: 'RE-17',
  status: 'completed',
  mode: 'test',
  grossTotal: 19.5,
  netTotal: 18.07,
  taxTotal: 1.43,
  currency: 'EUR',
  note: 'Theke Nr. 47',
  createdAt: '2026-10-23T10:00:05Z',
  company: {
    name: 'Köfteman',
    street: 'Musterstr.',
    houseNumber: '1',
    postalCode: '12345',
    city: 'Berlin',
    country: 'DE',
    uidNumber: 'DE123',
  },
  items: [
    { name: 'Köfte', quantity: 2, grossUnitPrice: 7.5, taxRate: 7 },
    { name: 'Cola', quantity: 1, grossUnitPrice: 4.5, taxRate: 19 },
  ],
  taxes: [
    { rate: 7, gross: 15, net: 14.02, tax: 0.98 },
    { rate: 19, gross: 4.5, net: 3.78, tax: 0.72 },
  ],
  paymentMethods: [{ name: 'Bar', total: 19.5 }],
  signature: {
    qrCodeData: 'V0;TSE;Kassenbeleg-V1;Beleg^19.50_0.00_0.00_0.00_0.00^19.50:Bar;1;2;2026-10-23T10:00:00.000Z;2026-10-23T10:00:01.000Z;ecdsa-plain-SHA256;utcTime;sig;pk',
    text: 'TSE-Signatur',
    lines: [
      { label: 'TSE-Seriennummer', value: 'abc123' },
      { label: 'Signaturzähler', value: '2' },
      { label: 'Transaktion', value: '1' },
      { label: 'Start', value: '2026-10-23T10:00:00.000Z' },
      { label: 'Ende', value: '2026-10-23T10:00:01.000Z' },
      { label: 'Signatur', value: 'sig' },
    ],
  },
};

test('buildReceiptHtml is text/html-shaped with fiscal fields and receipt width', () => {
  assert.equal(RECEIPT_PRINT_WIDTH_CSS, '384px');
  const html = buildReceiptHtml(invoice);
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /charset="utf-8"/);
  assert.match(html, /width=384/);
  assert.match(html, /html,body\{margin:0;padding:0;width:100%;\}/);
  assert.match(html, /body\{padding:6px;width:100%;/);
  assert.match(html, /\.row\{display:flex;justify-content:space-between;gap:8px;width:100%;\}/);
  assert.match(html, /table\{width:100%;/);
  assert.doesNotMatch(html, /max-width:384px/);
  assert.match(html, /font-size:24px/);
  assert.match(html, /line-height:1\.25/);
  assert.match(html, /\.order-no,\.total\{font-size:32px;font-weight:700;\}/);
  assert.match(html, /\.tse\{font-size:18px;word-break:break-all;width:100%;\}/);
  assert.match(html, /max-width:280px/);
  assert.match(html, /padding:6px/);
  assert.match(html, /Köfteman/);
  assert.match(html, /RE-17/);
  assert.match(html, /Köfte/);
  assert.match(html, /Cola/);
  assert.match(html, /Bar/);
  assert.match(html, /TSE-Seriennummer/);
  assert.match(html, /Signaturzähler/);
  assert.match(html, /Transaktion/);
  assert.match(html, /TEST-BELEG/);
  assert.match(html, /class="row order-no"/);
  assert.match(html, /class="row total"/);
  assert.match(html, /<svg /);
  assert.doesNotMatch(html, /<(?:link|script|img)\b/i);
  assert.doesNotMatch(html, /\bsrc=["']https?:/i);
});

test('buildReceiptHtml keeps UTF-8 umlauts from company name (no ASCII fallback)', () => {
  const html = buildReceiptHtml(invoice);
  assert.match(html, /Köfteman/);
  assert.doesNotMatch(html, /Koefteman/);
  assert.match(html, /Köfte/);
});

test('buildReceiptHtml escapes HTML in labels and omits QR when missing', () => {
  const html = buildReceiptHtml({
    ...invoice,
    company: { ...invoice.company, name: 'A <B> & "C"' },
    signature: { qrCodeData: null, text: null, lines: [{ label: 'X <y>', value: '1 & 2' }] },
  });
  assert.match(html, /A &lt;B&gt; &amp; &quot;C&quot;/);
  assert.match(html, /X &lt;y&gt;/);
  assert.match(html, /1 &amp; 2/);
  assert.doesNotMatch(html, /<svg /);
});
