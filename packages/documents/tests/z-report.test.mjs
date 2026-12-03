// Z-Bericht PDF (docs/BELEGE.md "Z-Berichte aus HelloCash"): one A4 page from the figures of a HelloCash daily closing,
// with revenue, cancellations, VAT 7 %/19 %, payment methods and the receipt number range, never per-employee figures.
import test from 'node:test';
import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';
import {PDFDocument} from 'pdf-lib';
import {load} from './load.mjs';

const {buildZReportPdf,zReportLines,zReportText,zReportTitle,zReportFileName,zReportDate,toCents}=await load('zReport.ts');

// What the HelloCash client hands over, plus fields of the raw API answer that must never show up (per-employee
// turnover, the employee who closed, the cash book), in case a caller passes the raw object along.
const report=(over={})=>({
 number:123,closedAt:'2026-11-12T22:41:07+00:00',from:'2026-11-11T23:02:00+00:00',to:'2026-11-12T22:41:07+00:00',currency:'EUR',taxBenefitType:'none',
 invoiceCount:87,receiptNumbers:{from:4501,to:4586},
 totals:{gross:2345.6,subTotalGross:2401.1,discount:12.5,cancellationsGross:43},
 vat:[{rate:7,gross:1800.5,net:1682.71,tax:117.79},{rate:19,gross:545.1,net:458.07,tax:87.03}],
 payments:[{name:'Bar',count:52,sales:1300.6,tips:0,cancellationsGross:43},{name:'Karte',count:30,sales:900,tips:0,cancellationsGross:0},{name:'PayPal (online)',count:5,sales:145,tips:0,cancellationsGross:0}],
 cancellations:[{number:4510,gross:25},{number:4533,gross:18}],
 employees:[{name:'Ayşe Mitarbeiterin',receipt_count:40,sales:1200.4,tips:3},{name:'Murat Kassierer',receipt_count:47,sales:1145.2,tips:0}],
 employee:{id:7,name:'Murat Kassierer'},cashbook:{saldo:999.99},
 ...over,
});

// The text drawn on the pages: pdf-lib writes the content streams deflated, standard-font strings as hex (WinAnsi).
function pdfStrings(bytes){
 const raw=Buffer.from(bytes).toString('latin1'),out=[];
 for(const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)){
  let body=Buffer.from(m[1],'latin1');
  try{body=inflateSync(body)}catch{}
  for(const s of body.toString('latin1').matchAll(/<([0-9A-Fa-f]*)>\s*Tj/g))out.push(Buffer.from(s[1],'hex').toString('latin1').replace(/\x80/g,'€'));
 }
 return out.join('\n');
}

test('title, date and file name: Z-Bericht Nr. N with the Berlin date of the closing',()=>{
 assert.equal(zReportTitle(report()),'Z-Bericht Nr. 123, 12.11.2026');
 assert.equal(zReportDate(report()),'2026-11-12');
 // Closed after midnight Berlin time (23:30 UTC in winter is 00:30 Berlin): the next day.
 assert.equal(zReportDate(report({closedAt:'2026-11-12T23:30:00Z'})),'2026-11-13');
 assert.equal(zReportFileName(report()),'Z-Bericht 123 2026-11-12.pdf');
 assert.equal(toCents(2345.6),234560);
 assert.equal(toCents(0.1+0.2),30);
});

test('the PDF is one A4 page with revenue, cancellations, VAT 7 %/19 %, payment methods and the receipt number range',async()=>{
 const bytes=await buildZReportPdf(report(),{businessName:'Köfteman'});
 assert.equal(Buffer.from(bytes.slice(0,5)).toString(),'%PDF-');
 const doc=await PDFDocument.load(bytes);
 assert.equal(doc.getPageCount(),1);
 assert.deepEqual(doc.getPage(0).getSize(),{width:595.28,height:841.89});
 assert.equal(doc.getTitle(),'Z-Bericht Nr. 123, 12.11.2026');
 const text=pdfStrings(bytes);
 for(const expected of ['Z-Bericht Nr. 123, 12.11.2026','Köfteman','Umsatz brutto (nach Stornos)','2.345,60 €','Stornos brutto','-43,00 €',
  '7 %','19 %','1.682,71 €','117,79 €','458,07 €','87,03 €','Bar','1.300,60 €','Karte','900,00 €','PayPal (online)',
  'Belegnummern','4501 bis 4586','Stornobelege Nr. 4510, 4533.','Anzahl Stornobelege'])assert.ok(text.includes(expected),`PDF shows ${expected}`);
});

test('no per-employee figures: no employee name, no per-employee turnover, no cash book, in the PDF and in the text',async()=>{
 const r=report();
 const bytes=await buildZReportPdf(r,{businessName:'Köfteman'});
 const shown=[pdfStrings(bytes),zReportText(r,{businessName:'Köfteman'}),JSON.stringify(zReportLines(r,{businessName:'Köfteman'})),Buffer.from(bytes).toString('latin1')];
 for(const s of shown){
  assert.doesNotMatch(s,/Ayşe|Ay\?e|Murat|Kassierer|Mitarbeiterin/,'no employee name');
  assert.doesNotMatch(s,/1\.200,40|1\.145,20|999,99/,'no per-employee turnover, no cash book');
 }
 assert.match(shown[1],/ohne Umsätze je Mitarbeiter/);
});

test('the same closing gives the same bytes; the text is the lines of the PDF',async()=>{
 const a=await buildZReportPdf(report(),{businessName:'Köfteman'}),b=await buildZReportPdf(report(),{businessName:'Köfteman'});
 assert.deepEqual(Buffer.from(a),Buffer.from(b));
 const text=zReportText(report(),{businessName:'Köfteman'});
 assert.match(text,/^Z-Bericht Nr\. 123, 12\.11\.2026\nKöfteman\nZeitraum: 12\.11\.2026 00:02 bis 12\.11\.2026 23:41\n/);
 assert.match(text,/Umsatz brutto \(nach Stornos\): 2\.345,60 €/);
 assert.match(text,/19 %  458,07 €  87,03 €  545,10 €/);
});

test('an empty day, odd payment names and many payment methods still give one readable page',async()=>{
 const empty=report({totals:{gross:0,subTotalGross:0,discount:0,cancellationsGross:0},vat:[],payments:[],cancellations:[],receiptNumbers:{from:null,to:null},invoiceCount:0});
 const text=pdfStrings(await buildZReportPdf(empty,{businessName:'Köfteman'}));
 assert.ok(text.includes('keine Umsätze')&&text.includes('keine Zahlungen'));
 assert.match(text,/Belegnummern[\s\S]*keine/);
 const many=report({payments:Array.from({length:20},(_,i)=>({name:i===0?'Gutschein 🎁':`Zahlart ${i}`,count:1,sales:20-i,tips:i===1?2:0,cancellationsGross:0})),
  cancellations:Array.from({length:40},(_,i)=>({number:5000+i,gross:1}))});
 const bytes=await buildZReportPdf(many,{businessName:'Köfteman'});
 assert.equal((await PDFDocument.load(bytes)).getPageCount(),1);
 const shown=pdfStrings(bytes);
 assert.ok(shown.includes('Gutschein ?'),'characters the PDF font cannot draw become ?');
 assert.ok(shown.includes('6 weitere Zahlarten'));
 assert.ok(shown.includes('Trinkgeld'));
 assert.ok(shown.includes('und 10 weitere'));
});

test('a regime other than standard taxation is named',()=>{
 assert.match(zReportText(report({taxBenefitType:'small_business'}),{businessName:'X'}),/Kleinunternehmerregelung/);
 assert.doesNotMatch(zReportText(report(),{businessName:'X'}),/Steuerregelung/);
});
