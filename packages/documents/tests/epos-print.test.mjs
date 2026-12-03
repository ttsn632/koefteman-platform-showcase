// ePOS-Print XML for Epson network printers (docs/EPSON_NETZDRUCK.md): fiscal till receipt, kitchen ticket, test page,
// the Server Direct Print envelope and the printer's SetResponse.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load.mjs';

const epos = await load('eposPrint.ts');

const invoice = {
  number: 'RE-17', status: 'completed', mode: 'test', grossTotal: 19.5, netTotal: 18.07, taxTotal: 1.43, currency: 'EUR',
  note: 'Theke Nr. 47', createdAt: '2026-10-23T10:00:05Z',
  company: { name: 'Köfteman', street: 'Musterstr.', houseNumber: '1', postalCode: '12345', city: 'Berlin', country: 'DE', uidNumber: 'DE123' },
  items: [
    { name: 'Köfte', quantity: 2, grossUnitPrice: 7.5, taxRate: 7 },
    { name: 'Cola & <Zitrone>', quantity: 1, grossUnitPrice: 4.5, taxRate: 19 },
  ],
  taxes: [{ rate: 7, gross: 15, net: 14.02, tax: 0.98 }, { rate: 19, gross: 4.5, net: 3.78, tax: 0.72 }],
  paymentMethods: [{ name: 'Bar', total: 19.5 }],
  signature: {
    qrCodeData: 'V0;TSE;Kassenbeleg-V1;Beleg^19.50_0.00_0.00_0.00_0.00^19.50:Bar;1;2;2026-10-23T10:00:00.000Z;2026-10-23T10:00:01.000Z;ecdsa-plain-SHA256;utcTime;sig;pk',
    text: 'TSE-Signatur',
    lines: [{ label: 'TSE-Seriennummer', value: 'abc123' }, { label: 'Signatur', value: 'A'.repeat(100) }],
  },
};

// The printed text of an epos-print document, line by line (entities decoded, styles dropped).
function printed(xml) {
  const text = [...xml.matchAll(/<text>([^<]*)<\/text>/g)].map(m => m[1]).join('')
    .replace(/&#10;/g, '\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  return text.split('\n').filter(line => line !== '');
}

test('columns: 48 characters on 80 mm paper, 30 on 58 mm; text wraps at spaces, long words are cut, amounts stay right', () => {
  assert.equal(epos.eposColumns(80), 48);
  assert.equal(epos.eposColumns(58), 30);
  assert.deepEqual(epos.wrapText('Köfte Classic mit Knoblauch', 12), ['Köfte', 'Classic mit', 'Knoblauch']);
  assert.deepEqual(epos.wrapText('X'.repeat(25), 10), ['X'.repeat(10), 'X'.repeat(10), 'X'.repeat(5)]);
  const row = epos.columnRow('Köfte Classic', '15,00 EUR', 48);
  assert.equal(row.length, 1);
  assert.equal(row[0].length, 48);
  assert.ok(row[0].startsWith('Köfte Classic ') && row[0].endsWith(' 15,00 EUR'));
  const long = epos.columnRow('Ein sehr langer Artikelname mit vielen Wörtern darin', '1,00 EUR', 30);
  assert.ok(long.length > 1 && long[0].endsWith('1,00 EUR') && long.every(line => line.length <= 30), JSON.stringify(long));
});

test('fiscal receipt: header, lines, VAT, total, payment, TSE text and the QR code at 80 mm; no euro sign, XML escaped', () => {
  const xml = epos.buildFiscalReceiptEpos(invoice, 80);
  assert.match(xml, /^<epos-print xmlns="http:\/\/www\.epson-pos\.com\/schemas\/2011\/03\/epos-print">/);
  assert.match(xml, /<text lang="en" smooth="true"\/>/);
  assert.match(xml, /<cut type="feed"\/><\/epos-print>$/);
  const lines = printed(xml);
  assert.equal(lines[0], '*** TEST-BELEG ***');
  assert.ok(lines.includes('Köfteman') && lines.includes('Musterstr. 1') && lines.includes('12345 Berlin') && lines.includes('USt-IdNr. DE123'));
  assert.ok(lines.some(l => /^Beleg +RE-17$/.test(l)));
  assert.ok(lines.some(l => /^Datum +23\.10\.2026, 12:00:05$/.test(l)), 'Berlin time');
  assert.ok(lines.some(l => /^Köfte +15,00 EUR$/.test(l)));
  assert.ok(lines.includes('  2 x 7,50 EUR, MwSt 7 %'));
  assert.ok(lines.some(l => /^Cola & <Zitrone> +4,50 EUR$/.test(l)));
  assert.match(xml, /Cola &amp; &lt;Zitrone&gt;/);
  assert.ok(lines.some(l => /^MwSt 19 % +0,72 EUR$/.test(l)));
  assert.ok(lines.some(l => /^Summe +19,50 EUR$/.test(l)));
  assert.ok(lines.some(l => /^Bar +19,50 EUR$/.test(l)));
  assert.ok(lines.includes('TSE') && lines.includes('TSE-Seriennummer') && lines.includes('  abc123'));
  assert.ok(lines.includes('  ' + 'A'.repeat(46)) && lines.includes('  ' + 'A'.repeat(46)) && lines.includes('  ' + 'A'.repeat(8)), 'signature wraps');
  assert.ok(lines.every(l => l.length <= 48), 'a line is wider than the paper');
  assert.ok(!xml.includes('€'), 'euro sign is not in the printer code page');
  const qr = /<symbol type="qrcode_model_2" level="level_m" width="4" height="0" size="0">([^<]*)<\/symbol>/.exec(xml);
  assert.equal(qr?.[1], invoice.signature.qrCodeData.replace(/&/g, '&amp;'));
  assert.match(xml, /<text em="true" dw="true" dh="true" reverse="false"\/><text>Köfteman&#10;<\/text><text em="false" dw="false" dh="false" reverse="false"\/>/);
});

test('fiscal receipt at 58 mm: 30 columns, a smaller QR module; a live receipt has no test mark', () => {
  const xml = epos.buildFiscalReceiptEpos({ ...invoice, mode: 'live' }, 58);
  const lines = printed(xml);
  assert.ok(lines.every(l => l.length <= 30), lines.find(l => l.length > 30));
  assert.ok(!lines.some(l => l.includes('TEST-BELEG')));
  assert.match(xml, /<symbol type="qrcode_model_2" level="level_m" width="3"/);
});

test('kitchen ticket: mark, number, meta, items with components, options and notes; no prices', () => {
  const xml = epos.buildKitchenTicketEpos({
    number: '128', meta: 'Abholung - Bar - 12:04', orderNote: 'Bitte klingeln',
    items: [
      { title: '2x Köfte Menü', reward: null, lines: [{ text: 'Köfte Classic', level: 1 }, { text: 'Knoblauch', level: 2 }], note: 'ohne Zwiebeln' },
      { title: '1x Ayran', reward: 'Stempelkarte', lines: [], note: null },
    ],
  }, 80);
  const lines = printed(xml);
  assert.deepEqual(lines.slice(0, 3), ['Küchenbon - kein Beleg', 'Nr. 128', 'Abholung - Bar - 12:04']);
  assert.ok(lines.includes('2x Köfte Menü') && lines.includes('  Köfte Classic') && lines.includes('    Knoblauch') && lines.includes('  Hinweis: ohne Zwiebeln'));
  assert.ok(lines.includes('1x Ayran') && lines.includes('  Treueprämie: Stempelkarte'));
  assert.equal(lines.at(-1), 'Bestellhinweis: Bitte klingeln');
  assert.ok(!lines.some(l => /EUR/.test(l)));
  assert.match(xml, /reverse="true"/);
});

test('PC437: multiplication sign becomes ASCII x on every ePOS text path', () => {
  assert.deepEqual(epos.wrapText('2× Knoblauch', 48), ['2x Knoblauch']);
  assert.ok(epos.columnRow('2× Extra Fleisch', '1,00 EUR', 48)[0].startsWith('2x Extra Fleisch'));
  const kitchen = printed(epos.buildKitchenTicketEpos({
    number: '1', meta: 'Abholung', orderNote: null,
    items: [{ title: '2x Köfte', reward: null, lines: [{ text: '2× Knoblauch', level: 1 }, { text: '2× Extra Fleisch', level: 1 }], note: null }],
  }, 80));
  assert.ok(kitchen.includes('  2x Knoblauch') && kitchen.includes('  2x Extra Fleisch'));
  assert.ok(!kitchen.some(l => l.includes('×')));
  const fiscal = epos.buildFiscalReceiptEpos({ ...invoice, items: [{ name: '2× Köfte', quantity: 2, grossUnitPrice: 7.5, taxRate: 7 }], note: '2× Theke' }, 80);
  const fiscalLines = printed(fiscal);
  assert.ok(!fiscal.includes('×') && fiscalLines.some(l => l.startsWith('2x Köfte ')) && fiscalLines.includes('2x Theke'));
});

test('test page: tenant, printer, paper width ruler, umlauts, QR', () => {
  const xml = epos.buildTestPrintEpos({ tenantName: 'Köfteman', printerLabel: 'Theke', paperWidthMm: 80, printedAt: '2026-10-28T09:00:00Z' });
  const lines = printed(xml);
  assert.ok(lines.includes('Testdruck') && lines.includes('Köfteman'));
  assert.ok(lines.some(l => /^Drucker +Theke$/.test(l)) && lines.some(l => /^Papier +80 mm$/.test(l)));
  assert.ok(lines.includes('123456789012345678901234567890123456789012345678'));
  assert.ok(lines.includes('Umlaute: ÄÖÜ äöü ß'));
  assert.match(xml, /<symbol type="qrcode_model_2"[^>]*>Testdruck OK<\/symbol>/);
});

test('SDP envelope: one job as PrintRequestInfo with devid local_printer and the printjobid; printjobid is checked', () => {
  const body = epos.buildTestPrintEpos({ tenantName: 'A', printerLabel: 'B', paperWidthMm: 80, printedAt: '2026-10-28T09:00:00Z' });
  const xml = epos.sdpPrintRequest('kp0123456789abcdef0123', body);
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="utf-8"?><PrintRequestInfo Version="2.00"><ePOSPrint><Parameter><devid>local_printer</devid>'));
  assert.ok(xml.includes('<printjobid>kp0123456789abcdef0123</printjobid></Parameter><PrintData><epos-print '));
  assert.ok(xml.endsWith('</epos-print></PrintData></ePOSPrint></PrintRequestInfo>'));
  assert.throws(() => epos.sdpPrintRequest('kp-<x>', body));
  assert.throws(() => epos.sdpPrintRequest('k'.repeat(31), body));
});

test('SetResponse: success, failure code and status per printjobid; junk codes and blocks without a job are dropped', () => {
  const file = `<?xml version="1.0" encoding="UTF-8"?><PrintResponseInfo Version="2.00">
<ePOSPrint><Parameter><devid>local_printer</devid><printjobid>kp0123456789abcdef0123</printjobid></Parameter>
<PrintResponse><response success="true" code="" status="251658262" battery="0" xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print"></response></PrintResponse></ePOSPrint>
<ePOSPrint><Parameter><devid>local_printer</devid><printjobid>kpfedcba98765432100000</printjobid></Parameter>
<PrintResponse><response success='false' code='EPTR_REC_EMPTY' status='252313624'/></PrintResponse></ePOSPrint>
<ePOSPrint><Parameter><printjobid>kpaaaa</printjobid></Parameter><PrintResponse><response success="false" code="&lt;script&gt;"/></PrintResponse></ePOSPrint>
<ePOSPrint><Parameter><devid>local_printer</devid></Parameter><PrintResponse><response success="true"/></PrintResponse></ePOSPrint>
</PrintResponseInfo>`;
  assert.deepEqual(epos.parseSdpResponse(file), [
    { printjobid: 'kp0123456789abcdef0123', success: true, code: '', status: '251658262' },
    { printjobid: 'kpfedcba98765432100000', success: false, code: 'EPTR_REC_EMPTY', status: '252313624' },
    { printjobid: 'kpaaaa', success: false, code: 'unknown', status: null },
  ]);
  assert.deepEqual(epos.parseSdpResponse(''), []);
});
