// VAT breakdown (src/vat.ts, docs/MWST_AUSWEIS.md). The shared cases are the ones supabase/tests/vat_display runs
// against public.vat_breakdown, so the cart preview and the placed order compute the same numbers. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {load} from './load.mjs';

const v=await load('vat.ts');
const cases=JSON.parse(readFileSync(new URL('../../../supabase/tests/vat_display/cases.json',import.meta.url),'utf8'));

test('shared cases: the same results as the database calculation',()=>{
 assert.ok(cases.length>=20);
 for(const c of cases)assert.deepEqual(v.vatBreakdown(c.parts,c.deliveryFeeCents),c.expected,c.name);
});

test('every rate adds up: net + VAT = gross, and the rates add up to goods plus delivery fee',()=>{
 for(const c of cases.filter(c=>c.expected)){
  const b=v.vatBreakdown(c.parts,c.deliveryFeeCents);
  for(const r of b.rates)assert.equal(r.netCents+r.vatCents,r.grossCents,c.name);
  assert.equal(b.grossCents,c.parts.reduce((s,p)=>s+p.grossCents,0)+c.deliveryFeeCents,c.name);
 }
});

test('line parts: the product share at the line rate, each option surcharge at its own rate, times the quantity',()=>{
 // Köfte 7.50 € at 7 % with Cheddar (linked product, 19 %) 1.00 € and a free sauce, twice.
 assert.deepEqual(v.lineVatParts({quantity:2,unitTotalCents:850,rate:7,options:[{chargeCents:100,rate:19},{chargeCents:0,rate:19}]}),
  [{rate:7,grossCents:1500},{rate:19,grossCents:200},{rate:19,grossCents:0}]);
 // An option without a rate of its own takes the line's rate.
 assert.deepEqual(v.lineVatParts({quantity:1,unitTotalCents:800,rate:7,options:[{chargeCents:50}]}),[{rate:7,grossCents:750},{rate:7,grossCents:50}]);
 // A loyalty reward: the product is free (unit total = options only).
 assert.deepEqual(v.lineVatParts({quantity:1,unitTotalCents:100,rate:7,options:[{chargeCents:100,rate:19}]}),[{rate:7,grossCents:0},{rate:19,grossCents:100}]);
 const b=v.vatBreakdown([
  ...v.lineVatParts({quantity:2,unitTotalCents:850,rate:7,options:[{chargeCents:100,rate:19}]}),
  ...v.lineVatParts({quantity:1,unitTotalCents:250,rate:19,options:[]})],300);
 assert.deepEqual(b.rates.map(r=>[r.rate,r.grossCents,r.vatCents]),[[7,1731,113],[19,519,83]]);
 assert.equal(b.grossCents,2250);
 assert.equal(v.vatBreakdown(v.lineVatParts({quantity:1,unitTotalCents:850,rate:null,options:[]})),null,'unknown product rate');
});

test('line parts of a menu: each component\'s share of the menu price at its own rate, the menu itself keeps nothing',()=>{
 // Köfte Menü 11.50 € (7 %): Köfte 6.39 € with cheese +1.00 € (19 %), Pommes 2.98 €, Cola 2.13 € (19 %), twice (docs/MENUES.md).
 const parts=v.lineVatParts({quantity:2,unitTotalCents:1250,rate:7,options:[{chargeCents:0,includedCents:639,rate:7},{chargeCents:100,rate:19},
  {chargeCents:0,includedCents:298,rate:7},{chargeCents:0,includedCents:213,rate:19}]});
 assert.deepEqual(parts,[{rate:7,grossCents:0},{rate:7,grossCents:1278},{rate:19,grossCents:200},{rate:7,grossCents:596},{rate:19,grossCents:426}]);
 assert.deepEqual(v.vatBreakdown(parts).rates.map(r=>[r.rate,r.grossCents]),[[7,1874],[19,626]]);
});

test('parse: the RPC answer is taken as is; null and malformed answers are unknown',()=>{
 const ok={rates:[{rate:7,grossCents:750,netCents:701,vatCents:49}],grossCents:750,netCents:701,vatCents:49};
 assert.deepEqual(v.parseVatBreakdown(ok),ok);
 assert.equal(v.parseVatBreakdown(null),null);
 assert.equal(v.parseVatBreakdown({rates:'x',grossCents:1,netCents:1,vatCents:0}),null);
 assert.equal(v.parseVatBreakdown({...ok,rates:[{rate:'7',grossCents:750,netCents:701,vatCents:49}]}),null);
 assert.equal(v.parseVatBreakdown({...ok,vatCents:4.9}),null);
});

test('labels: German rate format',()=>{
 assert.equal(v.formatVatRate(7),'7 %');
 assert.equal(v.formatVatRate(5.5),'5,5 %');
 assert.equal(v.vatRateLabel(19),'enthaltene MwSt. 19 %');
});
