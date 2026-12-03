// A menu draft from net purchase prices (EK), the owner's word of 03.11.2026: the menu may name the EK instead of the
// selling price; the draft carries costEuro (verbatim from the text) and the code computes the gross price with the
// tenant's price formula (src/priceFormula.ts: the net EK + VAT by the rule, × factor, + payment costs, rounded up to ,00/,50/,90),
// each row with its calculation line. Without EK and without a price the product stays in the draft as "Preis offen"
// with a question; a number the text does not contain is never used and is named. Fake model; synthetic data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const s=await load('sortiment.ts');
const d=await load('menuDraft.ts');
const f=await load('priceFormula.ts');

const GETR='1c000000-0000-4000-8000-000000000002',COLA='1d000000-0000-4000-8000-000000000005',PIDE='1d000000-0000-4000-8000-000000000006';
const product=(id,name,categoryId,priceCents,taxRate,extra={})=>({id,name,categoryId,priceCents,taxRate,description:null,isAvailable:true,isSoldOut:false,
 isMenu:false,foodInfo:false,isArchived:false,isOption:false,...extra});
const read=()=>({role:'owner',productCount:2,optionGroups:[],categories:[{id:GETR,name:'Getränke',isActive:true}],
 products:[product(COLA,'Cola',GETR,250,19),product(PIDE,'Alte Pide',null,900,7)]});
const basis=(over={})=>({priceFactor:3,priceFeePercent:7,costs:[],...over});
const context=(over)=>s.buildSortimentContext(read(),basis(over));
const line=(cents,rate,formula)=>f.suggestPrice(cents,rate,formula).line;

const EK_MENU=`Neue Karte, nur Einkaufspreise netto:
KÖFTE IM BROT
Köfte im Brot EK 2,00
Falafel im Brot EK 1,80
GETRÄNKE
Ayran EK 0,60
Cola EK 0,55`;

test('EK only: every product priced by the formula, with its calculation line; the model gave no price',()=>{
 const draft={categories:[
  {name:'Köfte im Brot',products:[{name:'Köfte im Brot',costEuro:2,taxRate:7},{name:'Falafel im Brot',costEuro:1.8,taxRate:7}]},
  {name:'Getränke',products:[{name:'Ayran',costEuro:0.6,taxRate:7,taxNote:'Milchgetränk'},{name:'Cola',costEuro:0.55,taxRate:19}]},
 ]};
 const r=d.menuDraftFrom(draft,context(),v=>v,EK_MENU);
 assert.deepEqual(r.dropped,[]);
 assert.deepEqual(r.open,[]);
 assert.deepEqual(r.proposals.map(p=>[p.kind,p.payload.name??p.payload.productId,p.payload.priceCents??p.payload.changes?.priceCents,p.calculation]),[
  ['category.create','Köfte im Brot',undefined,undefined],
  ['product.create','Köfte im Brot',690,'EK 2,00 € + 7 % MwSt. = 2,14 € × 3 = 6,42 € + 7 % = 6,87 € → 6,90 €'],
  ['product.create','Falafel im Brot',650,line(180,7)],
  ['product.create','Ayran',250,line(60,7)],
  // the existing Cola: its own 19 %, price 2,50 → from EK 0,55: 2,11 → 2,50 is no price change; its EK is kept as the
  // purchase price (migration 202611031401), so the only change is the EK
  ['product.update',COLA,undefined,undefined],
 ]);
 assert.deepEqual(r.proposals.at(-1).payload.changes,{costCents:55});
 assert.equal(r.proposals[1].payload.costCents,200,'a new product keeps its EK');
 assert.equal(line(180,7),'EK 1,80 € + 7 % MwSt. = 1,93 € × 3 = 5,79 € + 7 % = 6,20 € → 6,50 €');
 assert.equal(r.proposals[1].payload.taxRate,7);
 assert.ok(!r.questions.some(q=>/Preis offen/.test(q)));
});

test('the tenant\'s own formula and the stored VAT of an existing product; its price from the EK is an optional proposal with the line',()=>{
 const said='Cola EK 0,90\nAyran EK 0,60';
 const r=d.menuDraftFrom({categories:[{name:'Getränke',products:[{name:'Cola',costEuro:0.9,taxRate:7},{name:'Ayran',costEuro:0.6,taxRate:7}]}]},
  context({priceFactor:'2.50',priceFeePercent:'0'}),v=>v,said);
 const formula={factor:2.5,feePercent:0};
 // Cola is a drink in the catalog at 19 %: the formula uses 19 %, never the model's 7 %.
 assert.deepEqual(r.proposals.map(p=>[p.kind,p.payload.changes?.priceCents??p.payload.priceCents,p.calculation,p.optional]),[
  ['product.create',f.suggestPrice(60,7,formula).priceCents,line(60,7,formula),undefined],
  ['product.update',undefined,undefined,undefined],
  ['product.update',f.suggestPrice(90,19,formula).priceCents,line(90,19,formula),true],
 ]);
 assert.deepEqual(r.proposals[1].payload.changes,{costCents:90},'the EK is filled in, the price stays');
 assert.match(r.proposals[2].calculation,/^EK 0,90 € \+ 19 % MwSt\. = 1,07 € × 2,5 = 2,68 €/);
});

test('mixed: a selling price as written stays as it is (no line); an EK is computed; both given: the written price wins',()=>{
 const said='GRILL\nAdana Teller 14,50\nKöfte Teller EK 3,10\nLahmacun 6,50 (EK 1,20)';
 const r=d.menuDraftFrom({categories:[{name:'Grill',products:[
  {name:'Adana Teller',priceEuro:14.5,taxRate:7},{name:'Köfte Teller',costEuro:3.1,taxRate:7},{name:'Lahmacun',priceEuro:6.5,costEuro:1.2,taxRate:7}]}]},context(),v=>v,said);
 assert.deepEqual(r.proposals.map(p=>[p.payload.name,p.payload.priceCents,p.calculation]),[
  ['Grill',undefined,undefined],['Adana Teller',1450,undefined],['Köfte Teller',f.suggestPrice(310,7).priceCents,line(310,7)],['Lahmacun',650,undefined]]);
 assert.deepEqual(r.dropped,[]);
});

test('sizes from EK: each size computed, the surcharge from the smallest, every size in the line',()=>{
 const said='Pide klein EK 1,00 / groß EK 1,50';
 const r=d.menuDraftFrom({categories:[{name:'Pide',products:[{name:'Pide',taxRate:7,sizes:[{name:'klein',costEuro:1},{name:'groß',costEuro:1.5}]}]}]},context(),v=>v,said);
 const small=f.suggestPrice(100,7).priceCents,big=f.suggestPrice(150,7).priceCents;
 const create=r.proposals.find(p=>p.kind==='product.create');
 assert.equal(create.payload.priceCents,small);
 assert.equal(create.calculation,`klein: ${line(100,7)} · groß: ${line(150,7)}`);
 const group=r.proposals.find(p=>p.kind==='option_group.create');
 assert.deepEqual(group.payload.items.map(i=>i.priceCents),[0,big-small]);
 assert.equal(group.calculation,create.calculation);
});

test('sizes from EK of an existing product whose smallest size keeps its price: the size group carries the line, optional (sizes by formula)',()=>{
 const said='Cola klein EK 0,65 / groß EK 0,90';
 assert.equal(f.suggestPrice(65,19).priceCents,250);
 const r=d.menuDraftFrom({categories:[{name:'Getränke',products:[{name:'Cola',sizes:[{name:'klein',costEuro:0.65},{name:'groß',costEuro:0.9}]}]}]},context(),v=>v,said);
 assert.deepEqual(r.proposals.map(p=>p.kind),['option_group.create']);
 assert.deepEqual(r.proposals[0].payload.productIds,[COLA]);
 assert.equal(r.proposals[0].optional,true);
 assert.equal(r.proposals[0].calculation,`klein: ${line(65,19)} · groß: ${line(90,19)}`);
});

test('neither price nor EK: the product stays in the draft as "Preis offen" with a question, never dropped; a category of open products only is not created',()=>{
 const said='Das ist die komplette neue Karte:\nBROT\nKöfte im Brot EK 2,00\nSucuk im Brot\nTOAST\nKäsetoast\nAlte Pide';
 const r=d.menuDraftFrom({replacesMenu:true,categories:[
  {name:'Brot',products:[{name:'Köfte im Brot',costEuro:2,taxRate:7},{name:'Sucuk im Brot',taxRate:7}]},
  {name:'Toast',products:[{name:'Käsetoast',taxRate:7},{name:'Alte Pide',taxRate:7}]},
 ]},context(),v=>v,said);
 assert.deepEqual(r.open,[
  {name:'Sucuk im Brot',category:'Brot',reason:'price_missing'},
  {name:'Käsetoast',category:'Toast',reason:'price_missing'},
  {name:'Alte Pide',category:'Toast',reason:'price_missing',currentCents:900},
 ]);
 assert.deepEqual(r.dropped,[],'a missing price is asked for, not a dropped proposal');
 assert.match(r.questions[0],/^Preis offen: „Sucuk im Brot“, „Käsetoast“, „Alte Pide“ – bitte nenne je Produkt den Verkaufspreis oder den Einkaufspreis \(EK\)/);
 assert.ok(r.questions[0].length<=240);
 const kinds=r.proposals.map(p=>[p.kind,p.payload.name??p.payload.categoryName]);
 assert.deepEqual(kinds.filter(k=>k[0]==='category.create'),[['category.create','Brot']],'no bare category "Toast"');
 // the existing "Alte Pide" is named in the new menu (price open): never archived
 const archived=r.proposals.filter(p=>p.kind==='product.archive').flatMap(p=>p.payload.productIds);
 assert.ok(!archived.includes(PIDE));
 assert.ok(archived.includes(COLA),'Cola is not on the new menu');
});

test('a number the text does not contain is never used: rejected with a visible note, the product stays "Preis offen"',()=>{
 const said='Adana Teller\nKöfte Teller EK 3,10';
 const r=d.menuDraftFrom({categories:[{name:'Grill',products:[
  {name:'Adana Teller',priceEuro:13.9,taxRate:7},
  {name:'Köfte Teller',costEuro:3.2,taxRate:7},
  {name:'Iskender',priceEuro:2000,taxRate:7},
 ]}]},context(),v=>v,`${said}\nIskender 2000`);
 assert.deepEqual(r.dropped,[{item:'Adana Teller',reason:'price_not_in_text'},{item:'Köfte Teller',reason:'cost_not_in_text'},{item:'Iskender',reason:'invalid_price'}]);
 assert.deepEqual(r.open.map(o=>[o.name,o.reason]),[['Adana Teller','price_not_in_text'],['Köfte Teller','cost_not_in_text'],['Iskender','invalid_price']]);
 assert.deepEqual(r.proposals,[]);
});

test('an EK whose VAT is open (milk share unclear): no guessed rate, "Preis offen" with the VAT question',()=>{
 const said='Kakao EK 0,80';
 const r=d.menuDraftFrom({categories:[{name:'Getränke',products:[{name:'Kakao',costEuro:0.8,taxNote:'Wie viel Milch ist im Kakao (mindestens 75 %)?'}]}]},context(),v=>v,said);
 assert.deepEqual(r.open,[{name:'Kakao',category:'Getränke',reason:'tax_needed',taxNote:'Wie viel Milch ist im Kakao (mindestens 75 %)?'}]);
 assert.deepEqual(r.proposals,[]);
 assert.match(r.questions[0],/^Preis offen, weil die MwSt\. fehlt: „Kakao“ \(Wie viel Milch.*\) – bitte 7 % oder 19 % nennen/);
});

test('many open products: the question names what fits in 240 characters and counts the rest',()=>{
 const names=Array.from({length:30},(_,i)=>`Spezialität Nummer ${i+1}`);
 const r=d.menuDraftFrom({categories:[{name:'Spezial',products:names.map(name=>({name,taxRate:7}))}]},context(),v=>v,names.join('\n'));
 assert.equal(r.open.length,30);
 assert.ok(r.questions[0].length<=240,r.questions[0]);
 assert.match(r.questions[0],/und \d+ weitere – bitte nenne/);
});

test('the schema: price or EK per product and size, only the name required',()=>{
 const item=d.PROPOSE_MENU_DRAFT_TOOL.inputSchema.properties.categories.items.properties.products.items;
 assert.deepEqual(item.required,['name']);
 assert.ok(item.properties.costEuro);
 assert.deepEqual(item.properties.sizes.items.required,['name']);
 assert.ok(item.properties.sizes.items.properties.costEuro);
});

test('the whole question: an EK menu becomes a priced draft with the tenant formula; open prices come back for the draft',async()=>{
 const draft={categories:[{name:'Köfte im Brot',products:[{name:'Köfte im Brot',costEuro:2,taxRate:7},{name:'Sucuk im Brot',taxRate:7}]}]};
 const calls=[];
 const model={model:'fake:ek',async complete(input){calls.push(input);return {model:'fake:ek',inputTokens:10,outputTokens:5,text:'',toolCalls:[{id:'c1',name:'propose_menu_draft',input:draft}]}}};
 const r=await s.answerSortimentQuestion({question:'Köfte im Brot EK 2,00\nSucuk im Brot',costBasis:'net',read:async()=>read(),readPriceBasis:async()=>basis(),model,
  usage:{async allow(){return true},async record(){}}});
 assert.equal(r.ok,true);
 assert.equal(r.draft,true);
 assert.deepEqual(r.proposals.map(p=>[p.kind,p.payload.name,p.calculation]),[['category.create','Köfte im Brot',undefined],
  ['product.create','Köfte im Brot','EK 2,00 € + 7 % MwSt. = 2,14 € × 3 = 6,42 € + 7 % = 6,87 € → 6,90 €']]);
 assert.deepEqual(r.open,[{name:'Sucuk im Brot',category:'Köfte im Brot',reason:'price_missing'}]);
 assert.match(r.answer,/Entwurf/);
 assert.ok(!calls[0].messages.at(-1).content.includes('6,90'),'the model never gets a computed price');
 assert.match(calls[0].system,/Du rechnest nie selbst: Gib den Einkaufspreis \(EK\) genau wie genannt als costEuro \(brutto oder netto: das System liest selbst, welches, und fragt sonst einmal nach\) oder den genannten Preis als priceEuro an, das System rechnet/);
 assert.match(calls[0].system,/Fehlen Preis und EK eines Produkts im Text, behalte es im Entwurf/);
 assert.doesNotMatch(calls[0].system,/lass das Produkt weg/);
});

test('0 or null as a price or EK is "no price" (a placeholder), not a free product and not an invented number',()=>{
 const r=d.menuDraftFrom({categories:[{name:'Brot',products:[{name:'Sucuk im Brot',priceEuro:0,taxRate:7},{name:'Käsetoast',costEuro:null,priceEuro:null,taxRate:7}]}]},context(),v=>v,'Sucuk im Brot\nKäsetoast');
 assert.deepEqual(r.open.map(o=>o.reason),['price_missing','price_missing']);
 assert.deepEqual(r.dropped,[]);
});
