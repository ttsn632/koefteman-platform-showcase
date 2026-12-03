// Gross or net purchase prices (src/costBasis.ts, src/menuDraft.ts, src/sortiment.ts), the owner's word of 04.11.2026:
// "du musst ... den bruttopreis nehmen für wareneinsatz, da wir die bruttopreise vom Zulieferer bekommen". A gross EK
// goes into the formula as given, no VAT added on top (owner's finding of 04.11.2026: the VAT was counted twice), the
// product stores the net purchase price
// (gross / 1,07 for food, / 1,19 for drinks); a net EK works as before; without a word on it Usta asks once. Fake model;
// invented menu rows only; no network, no key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const s=await load('sortiment.ts');
const d=await load('menuDraft.ts');
const t=await load('menuTable.ts');
const f=await load('priceFormula.ts');
// The price from a gross EK: no VAT on top.
const grossPrice=(cents,rate)=>f.suggestPrice(cents,rate,undefined,'EK brutto',true).priceCents;
const b=await load('costBasis.ts');

const GETR='1c000000-0000-4000-8000-000000000002',LIMO='1d000000-0000-4000-8000-000000000005';
const read=()=>({role:'owner',productCount:1,optionGroups:[],categories:[{id:GETR,name:'Getränke',isActive:true}],
 products:[{id:LIMO,name:'Hauslimo',categoryId:GETR,priceCents:350,taxRate:19,description:null,isAvailable:true,isSoldOut:false,isMenu:false,
  foodInfo:false,isArchived:false,isOption:false}]});
const basis=()=>({priceFactor:3,priceFeePercent:7,costs:[]});
const context=costBasis=>({...s.buildSortimentContext(read(),basis()),costBasis});
const usage=()=>({async allow(){return true},async record(){}});
function fakeModel(...answers){
 const calls=[];
 return {calls,model:{model:'fake:sortiment',async complete(input){calls.push(structuredClone(input));
  const a=answers[Math.min(calls.length,answers.length)-1];
  return {model:'fake:sortiment',inputTokens:100,outputTokens:20,text:'',toolCalls:[],replay:[{type:'tool_use'}],...a}}}};
}

// Invented rows: two dishes (7 %), a milk drink (7 %) and two drinks (19 %), one of them existing.
const ROWS=[['Hauptgerichte','Linsenpfanne',214,7],['Hauptgerichte','Gemüsereis',107,7],['Getränke','Buttermilch-Shake',150,7],
 ['Getränke','Hauslimo',119,19],['Getränke','Eistee',238,19]].map(([category,name,kv,rate])=>({category,name,kv,rate}));
const comma=c=>(c/100).toFixed(2).replace('.',',');
const table=header=>[`Kategorie | Produkt | ${header}`,...ROWS.map(r=>`${r.category} | ${r.name} | ${comma(r.kv)}`)].join('\n');
const draftOf=()=>{
 const categories=[];
 for(const r of ROWS){let c=categories.find(x=>x.name===r.category);if(!c)categories.push(c={name:r.category,products:[]});c.products.push({name:r.name,costEuro:r.kv/100,taxRate:r.rate})}
 return {categories};
};
const call=input=>({id:'tu_1',name:'propose_menu_draft',input});
const productOf=(r,name)=>r.proposals.find(p=>(p.payload.name??(p.payload.productId===LIMO?'Hauslimo':''))===name&&(p.kind==='product.create'||p.kind==='product.update')&&!p.optional);

test('reading gross or net: table headers, sentences, short answers; the newest message wins; nothing said is null',()=>{
 for(const h of ['KV (brutto)','EK brutto','EK-Preis brutto','KV-Preis brutto','Brutto-EK','Bruttoeinkaufspreis','Einkaufspreis inkl. MwSt.','KV brutto in €'])
  assert.equal(b.messageCostBasis(`Produkt | ${h}\nA | 1,00\nB | 2,00`),'gross',h);
 for(const h of ['KV (netto)','EK netto','EK Preis (netto)','Netto-EK','Nettoeinkaufspreis','Einkauf zzgl. MwSt.','Kosten ohne MwSt'])
  assert.equal(b.messageCostBasis(`Produkt | ${h}\nA | 1,00\nB | 2,00`),'net',h);
 assert.equal(b.messageCostBasis('Hier ist unsere Karte. KV ist der Netto-Einkaufspreis, bitte alles anlegen:'),'net');
 assert.equal(b.messageCostBasis('Die Einkaufspreise sind brutto vom Lieferanten'),'gross');
 assert.equal(b.messageCostBasis('Die Einkaufspreise sind brutto, wie vom Lieferanten'),'gross');
 assert.equal(b.messageCostBasis('Unsere Einkaufspreise sind inkl. MwSt. vom Großhandel.'),'gross');
 assert.equal(b.messageCostBasis('Produkt  VK  KV brutto\nAyran  2,50  0,54'),'gross');
 for(const a of ['brutto','Brutto!','EK sind brutto','die sind brutto, wie vom Großhandel','EK: brutto','KV, brutto'])assert.equal(b.messageCostBasis(a),'gross',a);
 for(const a of ['netto','EK sind netto','Einkaufspreise: netto'])assert.equal(b.messageCostBasis(a),'net',a);
 for(const a of ['Neues Produkt Bananenbrot, EK 0,80 € netto.','Pide kostet mich im Einkauf 2,10 netto'])assert.equal(b.messageCostBasis(a),'net',a);
 // "Brutto" alone in a header is the selling price, no word on the KV; a question or a price is no answer.
 for(const m of ['Produkt | Brutto | KV\nA | 5,00 | 1,00','Produkt | KV\nA | 1,00','Sind die Verkaufspreise brutto?','Ayran brutto 2,50','brutto oder netto',
  'Produkt  Brutto  KV\nAyran  2,50  0,54','Produkt   Brutto   KV','Produkt | Brutto | KV','VK brutto 8,50, KV 2,00','KV 2,00 VK brutto 8,50',
  'Spalten: Name, EK, Preis brutto','KV, Preis (brutto)','VK brutto','Preis brutto'])
  assert.equal(b.messageCostBasis(m),null,m);
 assert.equal(b.costBasisIn(['EK netto: Ayran 0,50','Nein, EK sind brutto']),'gross');
 assert.equal(b.costBasisIn(['EK sind brutto','Und noch Cola 0,40']),'gross');
 assert.equal(b.costBasisIn(['Hallo']),null);
 // The table reads such headers as the cost column; "Brutto" stays the price.
 assert.deepEqual(['KV (brutto)','Bruttoeinkaufspreis','EK netto','Brutto','Bruttopreis'].map(t.headerColumn),['cost','cost','cost','price','price']);
});

test('net from gross: the VAT of the purchase taken out, half up; unusable input none',()=>{
 assert.deepEqual([[214,7],[107,7],[238,19],[119,19],[100,7],[1,7]].map(([c,r])=>f.netFromGross(c,r)),[200,100,200,100,93,1]);
 for(const [c,r] of [[0,7],[-5,7],[1.5,7],[200,0],[200,10]])assert.equal(f.netFromGross(c,r),null,`${c}/${r}`);
});

test('a gross table: priced from the gross EK without VAT on top, net stored (food / 1,07, drinks / 1,19), the card names both',()=>{
 const said=table('KV (brutto)');
 const gross=d.menuDraftFrom(call(draftOf()).input,context('gross'),v=>v,said,t.menuTableIn(said));
 const net=d.menuDraftFrom(call(draftOf()).input,context('net'),v=>v,said,t.menuTableIn(said));
 assert.deepEqual(gross.open,[]);
 assert.deepEqual(gross.dropped,[]);
 for(const r of ROWS){
  const g=productOf(gross,r.name),n=productOf(net,r.name);
  const cost=g.payload.costCents??g.payload.changes?.costCents;
  assert.equal(cost,Math.round(r.kv*100/(100+r.rate)),`${r.name}: net stored`);
  assert.equal(g.costGrossCents,r.kv,`${r.name}: gross kept for the card`);
  assert.equal(n.costGrossCents,undefined);
  assert.equal(n.payload.costCents??n.payload.changes?.costCents,r.kv,`${r.name}: net input stored as given`);
 }
 // New products: the selling price from the gross EK (no VAT added); the same number as net gets its VAT first.
 for(const r of ROWS.filter(r=>r.name!=='Hauslimo')){
  const g=productOf(gross,r.name),n=productOf(net,r.name);
  assert.equal(g.payload.priceCents,grossPrice(r.kv,r.rate),r.name);
  assert.equal(n.payload.priceCents,f.suggestPrice(r.kv,r.rate).priceCents,r.name);
  assert.ok(g.payload.priceCents<=n.payload.priceCents,r.name);
  assert.equal(g.calculation,f.suggestPrice(r.kv,r.rate,undefined,'EK brutto',true).line);
  assert.match(g.calculation,/^EK brutto /);
  assert.match(n.calculation,/^EK \d/);
 }
 assert.equal(productOf(gross,'Linsenpfanne').payload.costCents,200,'2,14 € brutto, 7 % → 2,00 € netto');
 assert.equal(productOf(gross,'Eistee').payload.costCents,200,'2,38 € brutto, 19 % → 2,00 € netto');
 assert.equal(productOf(gross,'Buttermilch-Shake').payload.costCents,140,'a milk drink at 7 %: 1,50 / 1,07');
 // The existing drink keeps its 19 %: its EK change is net with the gross alongside; the database gets both (the gross
 // next to costCents, migration 202611032402), the card mark stays off the payload.
 const limo=productOf(gross,'Hauslimo');
 assert.deepEqual(limo.payload.changes,{costCents:100});
 assert.equal(limo.costGrossCents,119);
 assert.deepEqual(s.withoutCalculation(limo),{kind:'product.update',payload:{productId:limo.payload.productId,changes:{costCents:100,costGrossCents:119}}});
 const linse=productOf(gross,'Linsenpfanne');
 assert.deepEqual([s.withoutCalculation(linse).payload.costCents,s.withoutCalculation(linse).payload.costGrossCents,s.withoutCalculation(linse).costGrossCents],[200,214,undefined]);
 assert.equal(s.withoutCalculation(productOf(net,'Linsenpfanne')).payload.costGrossCents,undefined,'a net EK: no gross');
});

test('an existing product with that net EK: the gross is proposed when it is not the stored one (saved net before), not again when it is',()=>{
 const said=table('KV (brutto)');
 const withCost=gross=>({...s.buildSortimentContext(read(),{priceFactor:3,priceFeePercent:7,costs:[{productId:LIMO,costNetCents:100,source:'purchase',costGrossCents:gross}]}),costBasis:'gross'});
 const limoOf=gross=>productOf(d.menuDraftFrom(call(draftOf()).input,withCost(gross),v=>v,said,t.menuTableIn(said)),'Hauslimo');
 const fromNet=limoOf(null);
 assert.deepEqual(s.withoutCalculation(fromNet).payload.changes,{costCents:100,costGrossCents:119},'net 1,00 € stored without gross: 1,19 € brutto proposed');
 assert.equal(limoOf(119),undefined,'the same gross stored: nothing to change');
 assert.deepEqual(s.withoutCalculation(limoOf(120)).payload.changes,{costCents:100,costGrossCents:119},'another gross stored: the table\'s');
});

test('without a word on gross or net: one question, the EK products wait as "Preis offen", stated prices still go',()=>{
 const said='Neue Produkte:\nLinsenpfanne EK 2,14\nGemüsereis 6,50 €';
 const r=d.menuDraftFrom({categories:[{name:'Hauptgerichte',products:[{name:'Linsenpfanne',costEuro:2.14,taxRate:7},{name:'Gemüsereis',priceEuro:6.5,taxRate:7}]}]},
  context('unknown'),v=>v,said);
 assert.deepEqual(r.open,[{name:'Linsenpfanne',category:'Hauptgerichte',reason:'cost_basis_needed'}]);
 assert.deepEqual(r.proposals.filter(p=>p.kind==='product.create').map(p=>[p.payload.name,p.payload.priceCents]),[['Gemüsereis',650]]);
 assert.equal(r.questions.filter(q=>q===b.COST_BASIS_QUESTION).length,1,'asked once');
 assert.equal(r.questions[0],b.COST_BASIS_QUESTION);
 assert.ok(!r.questions.some(q=>/^Preis offen/.test(q)),'no price is asked for an EK that is there');
});

test('a table without a word on gross or net: Usta asks before any model call; the answer drafts the table, priced and stored net',async()=>{
 const said=table('KV');
 const none=fakeModel({text:'nie'});
 const first=await s.answerSortimentQuestion({question:said,read:async()=>read(),readPriceBasis:async()=>basis(),model:none.model,usage:usage()});
 assert.equal(first.ok,true);
 assert.equal(none.calls.length,0,'no tokens for a draft that would wait anyway');
 assert.equal(first.answer,b.COST_BASIS_QUESTION);
 assert.equal(first.costBasisAsked,true);
 assert.equal(first.costBasis,undefined);
 assert.deepEqual([first.proposals,first.open],[[],[]]);
 // The person answers with one click; the table is the earlier turn.
 const m=fakeModel({text:'Entwurf.',toolCalls:[call(draftOf())]});
 const history=[{role:'user',content:said},{role:'assistant',content:b.COST_BASIS_QUESTION}];
 const r=await s.answerSortimentQuestion({question:b.COST_BASIS_REPLIES[0],history,read:async()=>read(),readPriceBasis:async()=>basis(),model:m.model,usage:usage()});
 assert.equal(r.ok,true);
 assert.equal(r.costBasis,'gross');
 assert.equal(r.costBasisAsked,undefined);
 assert.match(m.calls[0].messages.at(-1).content,/Hinweis des Systems: Die Person sagt, ihre Einkaufspreise \(EK\) sind brutto\. Ruf propose_menu_draft mit den Produkten ihrer Tabelle \(5 Zeilen/);
 assert.deepEqual(r.coverage,{rows:5,taken:5,missing:[]});
 assert.equal(productOf(r,'Linsenpfanne').payload.costCents,200);
 assert.equal(productOf(r,'Linsenpfanne').payload.priceCents,grossPrice(214,7));
 assert.equal(productOf(r,'Eistee').payload.costCents,200);
 // Later in the chat the admin sends the basis it kept: a new table without a header word is priced the same way.
 const later=fakeModel({text:'Entwurf.',toolCalls:[call(draftOf())]});
 const again=await s.answerSortimentQuestion({question:said,costBasis:'gross',read:async()=>read(),readPriceBasis:async()=>basis(),model:later.model,usage:usage()});
 assert.equal(later.calls.length,1);
 assert.equal(again.costBasis,'gross');
 assert.equal(productOf(again,'Eistee').payload.costCents,200);
});

test('a header that says it: no question; "KV (netto)" works as before, "KV (brutto)" stores net',async()=>{
 for(const [header,basisOf,limo]of [['KV (netto)','net',119],['KV (brutto)','gross',100]]){
  const m=fakeModel({text:'Entwurf.',toolCalls:[call(draftOf())]});
  const r=await s.answerSortimentQuestion({question:table(header),read:async()=>read(),readPriceBasis:async()=>basis(),model:m.model,usage:usage()});
  assert.equal(m.calls.length,1,header);
  assert.equal(r.costBasis,basisOf);
  assert.deepEqual(r.open,[]);
  assert.equal(productOf(r,'Hauslimo').payload.changes.costCents,limo,header);
  assert.equal(productOf(r,'Gemüsereis').payload.priceCents,f.suggestPrice(107,7,undefined,'EK',basisOf==='gross').priceCents,header);
 }
});

test('a text menu without a word on it: the draft asks once and says so; a single price from an EK just names it gross',async()=>{
 const m=fakeModel({text:'',toolCalls:[call({categories:[{name:'Hauptgerichte',products:[{name:'Linsenpfanne',costEuro:2.14,taxRate:7}]}]})]});
 const r=await s.answerSortimentQuestion({question:'Linsenpfanne EK 2,14',read:async()=>read(),readPriceBasis:async()=>basis(),model:m.model,usage:usage()});
 assert.equal(r.costBasisAsked,true);
 assert.deepEqual(r.open.map(o=>o.reason),['cost_basis_needed']);
 assert.equal(r.questions[0],b.COST_BASIS_QUESTION);
 const one=fakeModel({text:'Vorbereitet.',toolCalls:[{id:'p1',name:'propose_product',input:{name:'Linsenpfanne',costEuro:2.14,taxRate:7}}]});
 const single=await s.answerSortimentQuestion({question:'Linsenpfanne, EK brutto 2,14',read:async()=>read(),readPriceBasis:async()=>basis(),model:one.model,usage:usage()});
 assert.equal(single.proposals[0].payload.priceCents,grossPrice(214,7));
 assert.match(single.proposals[0].calculation,/^EK brutto 2,14 €/);
 assert.equal(single.proposals[0].payload.costCents,undefined,'a single proposal stores no EK, as before');
});

// Owner's word of 04.11.2026 (the menu gets 23 drinks): a "Fester Preis" is the selling price, the formula is not
// applied, the gross EK is still stored net; a Pfand column is never price or cost but each product's own deposit
// (owner's decision of 04.11.2026, docs/PFAND.md). Drinks 19 %, Ayran 7 % (milk drink). Invented rows.
const DRINKS=[['Wasser 0,5 l','0,60','1,50','0,25',19],['Çay','0,30','1,50','',19],['Red Bull','1,19','3,50','0,25',19],['Ayran','0,54','','',7],['Cola 0,33 l','0,95','','0,25',19]];
const DRINK_TABLE=['Kategorie | Produkt | KV (brutto) | Fester Preis | Pfand',...DRINKS.map(([n,kv,fix,pfand])=>`Getränke | ${n} | ${kv} | ${fix} | ${pfand}`)].join('\n');

test('"Fester Preis" and "Pfand" columns: the fixed price stays (no formula), the EK is stored net, Pfand is the product\'s own deposit',()=>{
 assert.deepEqual(['Fester Preis','Festpreis','fixer Preis','Pfand','Pfand (brutto)','Pfand €'].map(t.headerColumn),['price','price','price','deposit','deposit','deposit']);
 const drinks=t.menuTableIn(DRINK_TABLE);
 assert.equal(drinks.deposit,true);
 assert.deepEqual(drinks.rows.map(r=>[r.name,r.costCents,r.priceCents,r.depositCents]),
  [['Wasser 0,5 l',60,150,25],['Çay',30,150,undefined],['Red Bull',119,350,25],['Ayran',54,undefined,undefined],['Cola 0,33 l',95,undefined,25]]);
 assert.equal(b.messageCostBasis(DRINK_TABLE),'gross');
 // The model even folds the Pfand into a price: the row decides.
 const draft={categories:[{name:'Getränke',products:DRINKS.map(([n,kv,,,rate])=>({name:n,taxRate:rate,
  ...(n==='Wasser 0,5 l'?{priceEuro:1.75}:{costEuro:Number(kv.replace(',','.'))})}))}]};
 const r=d.menuDraftFrom(draft,context('gross'),v=>v,DRINK_TABLE,drinks);
 assert.deepEqual(r.open,[]);
 assert.deepEqual(r.dropped,[]);
 const row=n=>productOf(r,n);
 const net=(c,rate)=>Math.round(c*100/(100+rate));
 assert.deepEqual(['Wasser 0,5 l','Çay','Red Bull'].map(n=>[row(n).payload.priceCents,row(n).calculation]),[[150,undefined],[150,undefined],[350,undefined]],'fixed prices, no formula');
 assert.equal(row('Wasser 0,5 l').payload.costCents,net(60,19));
 assert.equal(row('Çay').payload.costCents,net(30,19));
 assert.equal(row('Red Bull').payload.costCents,100,'1,19 € brutto / 1,19 → 1,00 €');
 assert.equal(row('Wasser 0,5 l').costGrossCents,60);
 // Ayran: milk drink at 7 %, priced by the formula from the gross EK, stored / 1,07.
 assert.equal(row('Ayran').payload.taxRate,7);
 assert.equal(row('Ayran').payload.priceCents,grossPrice(54,7));
 assert.equal(row('Ayran').payload.costCents,50,'0,54 € brutto / 1,07 → 0,50 €');
 // Cola: the formula from the EK alone; the 0,25 € Pfand is its own field, in neither price nor EK.
 assert.equal(row('Cola 0,33 l').payload.priceCents,grossPrice(95,19));
 assert.equal(row('Cola 0,33 l').payload.costCents,80);
 assert.deepEqual(['Wasser 0,5 l','Çay','Red Bull','Ayran','Cola 0,33 l'].map(n=>row(n).payload.depositCents),[25,undefined,25,undefined,25]);
 assert.ok(!r.questions.includes(d.DEPOSIT_NOTE),'a Pfand column needs no note');
 // A table without Pfand says nothing about it; Pfand only in the text: said once where it goes.
 const plain=table0=>d.menuDraftFrom(call(draftOf()).input,context('gross'),v=>v,table0,t.menuTableIn(table0));
 assert.ok(!plain(table('KV (brutto)')).questions.includes(d.DEPOSIT_NOTE));
 const said=`${table('KV (brutto)')}\nAlle Getränke zzgl. 0,25 Pfand`;
 assert.equal(d.menuDraftFrom(call(draftOf()).input,context('gross'),v=>v,said,t.menuTableIn(said)).questions.filter(q=>q===d.DEPOSIT_NOTE).length,1);
});
