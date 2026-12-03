// Usta's price from the cost in Sortiment (src/sortiment.ts with src/priceFormula.ts), the owner's word of 03.11.2026:
// a price Usta suggests is gross cost × factor + payment costs, rounded up to ,00 / ,50 / ,90 (a net cost made gross
// first, the VAT never added twice: owner's finding of 04.11.2026), with the calculation
// on the card. The model never sees a cost amount: it sees "Kosten erfasst" / "Kosten fehlen" and the formula, asks with
// propose_price_from_cost (or propose_product with costEuro) and the code computes the price. Without a cost and
// without a purchase price in the person's words nothing is proposed (cost_missing / cost_not_in_text). Only a
// proposal (product.update / product.create), accepted by click. Fake model; synthetic data; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const s=await load('sortiment.ts');

const CAT='1c000000-0000-4000-8000-000000000001',KOEFTE='1d000000-0000-4000-8000-000000000001',AYRAN='1d000000-0000-4000-8000-000000000002',
 COLA='1d000000-0000-4000-8000-000000000003',PIDE='1d000000-0000-4000-8000-000000000004';
const product=(id,name,priceCents,taxRate)=>({id,name,categoryId:CAT,priceCents,taxRate,isAvailable:true,isSoldOut:false,isMenu:false,foodInfo:true});
const read=()=>({role:'owner',productCount:4,optionGroups:[],openProposals:[],categories:[{id:CAT,name:'Haupt',isActive:true}],
 products:[product(KOEFTE,'Köfte Teller',1200,7),product(AYRAN,'Ayran',250,7),product(COLA,'Cola',250,19),product(PIDE,'Pide',900,7)]});
// Köfte: own food cost 3,20 €; Ayran: purchase price 0,70 €; Cola: purchase price 0,70 €; Pide: no cost.
const basis=(over={})=>({priceFactor:3,priceFeePercent:7,costs:[{productId:KOEFTE,costNetCents:320,source:'food'},
 {productId:AYRAN,costNetCents:70,source:'purchase'},{productId:COLA,costNetCents:70,source:'purchase'}],...over});
function fakeModel(toolCalls=[]){
 const calls=[];
 return {calls,model:{model:'fake:price',async complete(input){calls.push(input);return {model:'fake:price',inputTokens:10,outputTokens:5,text:'Vorbereitet.',toolCalls}}}};
}
const usage={async allow(){return true},async record(){}};
const call=(name,input)=>({id:`c-${name}-${Math.random()}`,name,input});
const ask=(question,toolCalls=[],readPriceBasis=async()=>basis())=>{const m=fakeModel(toolCalls);
 return s.answerSortimentQuestion({question,read:async()=>read(),readPriceBasis,model:m.model,usage}).then(r=>({r,m}))};

test('the model sees whether a cost is known and the formula, never a cost amount; the tool is offered',async()=>{
 const {m}=await ask('Was soll Pide kosten?');
 const user=m.calls[0].messages.at(-1).content;
 assert.match(user,/P1 · Köfte Teller · [^"]*Kosten erfasst/);
 assert.match(user,/P4 · Pide · [^"]*Kosten fehlen/);
 assert.match(user,/"preisformel":"Einkaufspreis brutto \(inkl\. MwSt\.; ein Netto-EK zuerst plus MwSt\. des Produkts\) × 3, plus 7 % Zahlungskosten, aufgerundet auf ,00 \/ ,50 \/ ,90 \(keine MwSt\. obendrauf\)"/);
 for(const leak of ['3,20','0,70','320','"70"','food','purchase']) assert.ok(!user.includes(leak),`no ${leak} to the model`);
 assert.ok(m.calls[0].tools.some(t=>t.name==='propose_price_from_cost'));
 assert.match(m.calls[0].system,/propose_price_from_cost/);
 assert.match(m.calls[0].system,/„Kosten fehlen“.*frag nach dem Einkaufspreis \(EK\)/);
 assert.ok(!/\d{4}/.test(s.SORTIMENT_SYSTEM_PROMPT),'the prompt stays fixed (formula numbers go with the catalog)');
});

test('a tenant\'s own factor and fee go into the formula line and the price',async()=>{
 const {r,m}=await ask('Preis für Ayran nach Kalkulation',[call('propose_price_from_cost',{product:'P2'})],async()=>basis({priceFactor:'4.00',priceFeePercent:'2.50'}));
 assert.match(m.calls[0].messages.at(-1).content,/Einkaufspreis brutto \(inkl\. MwSt\.; ein Netto-EK zuerst plus MwSt\. des Produkts\) × 4, plus 2,5 % Zahlungskosten/);
 // 0,70 + 7 % = 0,75; × 4 = 3,00; + 2,5 % = 3,08 → 3,50
 assert.deepEqual(r.proposals,[{kind:'product.update',payload:{productId:AYRAN,changes:{priceCents:350}},
  calculation:'EK 0,70 € + 7 % MwSt. = 0,75 € × 4 = 3,00 € + 2,5 % = 3,08 € → 3,50 €'}]);
});

test('existing products: the recorded cost and the product\'s own VAT (7 % food, 19 % drink); food cost named as Wareneinsatz',async()=>{
 const {r}=await ask('Rechne die Preise für Köfte Teller, Ayran und Cola nach Kalkulation',[
  call('propose_price_from_cost',{product:'P1'}),call('propose_price_from_cost',{product:'P2'}),call('propose_price_from_cost',{product:'P3'})]);
 assert.deepEqual(r.proposals.map(p=>[p.kind,p.payload.productId,p.payload.changes.priceCents,p.calculation]),[
  // 3,20 + 7 % = 3,42; × 3 = 10,26; + 7 % = 10,98 → 11,00
  ['product.update',KOEFTE,1100,'Wareneinsatz 3,20 € + 7 % MwSt. = 3,42 € × 3 = 10,26 € + 7 % = 10,98 € → 11,00 €'],
  // the same cost as Ayran, but 19 %: 0,83 × 3 + 7 % = 2,66 → 2,90
  ['product.update',COLA,290,'EK 0,70 € + 19 % MwSt. = 0,83 € × 3 = 2,49 € + 7 % = 2,66 € → 2,90 €'],
 ]);
 // Ayran (0,70 €, 7 %: 2,41 → 2,50) costs 2,50 € already: nothing to change.
 assert.deepEqual(r.dropped,[{item:'Ayran',reason:'no_change'}]);
});

test('a stored gross EK (purchase_price_gross_cents) is priced as it is, no VAT on top; the net one only without it',async()=>{
 const withGross=async()=>basis({costs:[{productId:COLA,costNetCents:100,source:'purchase',costGrossCents:119},
  {productId:AYRAN,costNetCents:100,source:'purchase'},{productId:KOEFTE,costNetCents:320,source:'food',costGrossCents:999}]});
 const {r}=await ask('Preise für Cola, Ayran und Köfte Teller nach Kalkulation',[call('propose_price_from_cost',{product:'P3'}),
  call('propose_price_from_cost',{product:'P2'}),call('propose_price_from_cost',{product:'P1'})],withGross);
 assert.deepEqual(r.proposals.map(p=>[p.payload.productId,p.payload.changes.priceCents,p.calculation]),[
  // 1,19 € brutto × 3 = 3,57 + 7 % = 3,82 → 3,90 (before: + 19 % MwSt. on top = 4,55 → 4,90)
  [COLA,390,'EK brutto 1,19 € × 3 = 3,57 € + 7 % = 3,82 € → 3,90 €'],
  [AYRAN,350,'EK 1,00 € + 7 % MwSt. = 1,07 € × 3 = 3,21 € + 7 % = 3,43 € → 3,50 €'],
  // a food cost is net: a gross next to it does not count
  [KOEFTE,1100,'Wareneinsatz 3,20 € + 7 % MwSt. = 3,42 € × 3 = 10,26 € + 7 % = 10,98 € → 11,00 €'],
 ]);
});

test('no cost known: nothing proposed, the person is asked for the purchase price; a named purchase price is used',async()=>{
 const none=await ask('Was soll Pide kosten?',[call('propose_price_from_cost',{product:'P4'})]);
 assert.deepEqual(none.r.proposals,[]);
 assert.deepEqual(none.r.dropped,[{item:'Pide',reason:'cost_missing'}]);
 const named=await ask('Pide kostet mich im Einkauf 2,10 netto, was soll sie kosten?',[call('propose_price_from_cost',{product:'P4',costEuro:2.1})]);
 // 2,10 + 7 % = 2,25; × 3 = 6,75; + 7 % = 7,22 → 7,50
 assert.deepEqual(named.r.proposals,[{kind:'product.update',payload:{productId:PIDE,changes:{priceCents:750}},
  calculation:'EK 2,10 € + 7 % MwSt. = 2,25 € × 3 = 6,75 € + 7 % = 7,22 € → 7,50 €'}]);
});

test('a purchase price the person did not write is never used (the model must not guess one)',async()=>{
 const {r}=await ask('Was soll Pide kosten?',[call('propose_price_from_cost',{product:'P4',costEuro:2.1}),
  call('propose_product',{name:'Lahmacun',costEuro:1.5,taxRate:7,category:'K1'})]);
 assert.deepEqual(r.proposals,[]);
 assert.deepEqual(r.dropped,[{item:'Pide',reason:'cost_not_in_text'},{item:'Lahmacun',reason:'cost_not_in_text'}]);
});

test('the cost read failed: no cost is known, the model is told to ask, the formula still works with a named price',async()=>{
 const {r,m}=await ask('Pide EK 2,10 €, Köfte Teller nach Kalkulation',[call('propose_price_from_cost',{product:'P4',costEuro:2.1}),call('propose_price_from_cost',{product:'P1'})],
  async()=>{throw new Error('down')});
 const user=m.calls[0].messages.at(-1).content;
 assert.match(user,/die Kosten konnten gerade nicht gelesen werden: frag nach dem Einkaufspreis \(EK\)/);
 assert.ok(!/Kosten erfasst|Kosten fehlen/.test(user),'no cost flags when the read failed');
 assert.deepEqual(r.proposals.map(p=>p.payload.changes.priceCents),[690]);
 assert.deepEqual(r.dropped,[{item:'Köfte Teller',reason:'cost_missing'}]);
});

test('new product: the price from the named purchase price (gross unless said netto) and the proposed VAT; without a VAT the person is asked',async()=>{
 const {r}=await ask('Neu: Lahmacun, Einkauf 1,50 €, und Fanta, Einkauf 0,60 €; Kakao Einkauf 0,80',[
  call('propose_product',{name:'Lahmacun',costEuro:1.5,taxRate:7,taxNote:'Speise',category:'K1'}),
  call('propose_product',{name:'Fanta',costEuro:0.6,taxRate:19,category:'K1'}),
  call('propose_product',{name:'Kakao',costEuro:0.8,taxNote:'Milchanteil?',category:'K1'})]);
 assert.deepEqual(r.proposals.map(p=>[p.kind,p.payload.name,p.payload.priceCents,p.payload.taxRate,p.calculation]),[
  // not said gross or net: gross (supplier EKs are), no VAT on top: 1,50 × 3 = 4,50; + 7 % = 4,82 → 4,90
  ['product.create','Lahmacun',490,7,'EK brutto 1,50 € × 3 = 4,50 € + 7 % = 4,82 € → 4,90 €'],
  // 0,60 × 3 = 1,80; + 7 % = 1,93 → 2,00
  ['product.create','Fanta',200,19,'EK brutto 0,60 € × 3 = 1,80 € + 7 % = 1,93 € → 2,00 €'],
 ]);
 assert.deepEqual(r.dropped,[{item:'Kakao',reason:'tax_needed'}]);
});

test('a new product with an EK the person says is netto: made gross first',async()=>{
 const {r}=await ask('Neu: Lahmacun, EK netto 1,50 €',[call('propose_product',{name:'Lahmacun',costEuro:1.5,taxRate:7,category:'K1'})]);
 assert.deepEqual(r.proposals.map(p=>[p.payload.priceCents,p.calculation]),[[550,'EK 1,50 € + 7 % MwSt. = 1,61 € × 3 = 4,83 € + 7 % = 5,17 € → 5,50 €']]);
});

test('a price the person names wins over the formula and carries no calculation; one target once',async()=>{
 const {r}=await ask('Köfte Teller kostet jetzt 13,50',[call('propose_product_change',{product:'P1',priceEuro:13.5}),call('propose_price_from_cost',{product:'P1'})]);
 assert.deepEqual(r.proposals,[{kind:'product.update',payload:{productId:KOEFTE,changes:{priceCents:1350}}}]);
 assert.deepEqual(r.dropped,[{item:'Köfte Teller',reason:'duplicate'}]);
 const created=await ask('Leg Börek für 4,50 an',[call('propose_product',{name:'Börek',priceEuro:4.5,taxRate:7})]);
 assert.equal(created.r.proposals[0].payload.priceCents,450);
 assert.equal(created.r.proposals[0].calculation,undefined);
});

test('the calculation never reaches the database payload (withoutCalculation)',()=>{
 const p={kind:'product.update',payload:{productId:KOEFTE,changes:{priceCents:1150}},calculation:'…'};
 assert.deepEqual(s.withoutCalculation(p),{kind:'product.update',payload:{productId:KOEFTE,changes:{priceCents:1150}}});
 assert.ok('calculation' in p,'the original stays for the card');
});

test('a formula price above 1.000 € is refused, never capped',async()=>{
 const {r}=await ask('Pide Einkauf 400 €',[call('propose_price_from_cost',{product:'P4',costEuro:400})]);
 assert.deepEqual(r.proposals,[]);
 assert.deepEqual(r.dropped,[{item:'Pide',reason:'invalid_price'}]);
});
