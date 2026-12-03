// Pfand in Usta Sortiment (owner's decision of 04.11.2026, docs/PFAND.md, docs/USTA_SORTIMENT.md "Pfand"): a column
// "Pfand" of a menu table is each product's own deposit (never price or EK): a new product carries depositCents, an
// existing one gets a change of its deposit; a deposit the person names for one product goes through propose_product /
// propose_product_change (depositEuro), only when their text contains it. Invented rows only; no network, no key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const s=await load('sortiment.ts');
const d=await load('menuDraft.ts');
const t=await load('menuTable.ts');
const f=await load('priceFormula.ts');

const GETR='1c000000-0000-4000-8000-000000000002',LIMO='1d000000-0000-4000-8000-000000000005',SPRUDEL='1d000000-0000-4000-8000-000000000006';
const read=(limoDeposit=0)=>({role:'owner',productCount:2,optionGroups:[],categories:[{id:GETR,name:'Getränke',isActive:true}],
 products:[
  {id:LIMO,name:'Hauslimo',categoryId:GETR,priceCents:350,taxRate:19,description:null,isAvailable:true,isSoldOut:false,isMenu:false,foodInfo:true,isArchived:false,isOption:false,depositCents:limoDeposit},
  {id:SPRUDEL,name:'Sprudel',categoryId:GETR,priceCents:200,taxRate:19,description:null,isAvailable:true,isSoldOut:false,isMenu:false,foodInfo:true,isArchived:false,isOption:false}]});
const context=(limoDeposit=0)=>({...s.buildSortimentContext(read(limoDeposit),{priceFactor:3,priceFeePercent:7,costs:[]}),costBasis:'gross'});

test('Pfand column: "Pfand", "Pfand €", "Pfand (brutto)", "Flaschenpfand"; cells 0–100 €, "0" is none, empty or "-" says nothing',()=>{
 assert.deepEqual(['Pfand','Pfand €','Pfand (brutto)','Flaschenpfand','Pfandbetrag'].map(t.headerColumn),['deposit','deposit','deposit','deposit','deposit']);
 assert.deepEqual(['0,25','0,25 €','€ 0.15','25 ct','0','0,00','','-','8,00','120,00','0,10–0,25','frei'].map(t.depositCellCents),
  [25,25,15,25,0,0,undefined,undefined,800,undefined,undefined,undefined]);
 const table=t.menuTableIn('Kategorie | Produkt | KV (brutto) | Pfand €\nGetränke | Mango-Schorle | 0,90 | 0,25\nGetränke | Hausbrause | 0,70 |\nGetränke | Tee | 0,20 | 0');
 assert.deepEqual(table.rows.map(r=>[r.name,r.costCents,r.depositCents]),[['Mango-Schorle',90,25],['Hausbrause',70,undefined],['Tee',20,0]]);
 assert.equal(table.deposit,true);
});

test('Usta reads each product\'s Pfand (a line for the model); none without one',()=>{
 const c=context(25);
 assert.equal([...c.products.values()].find(p=>p.name==='Hauslimo').depositCents,25);
 assert.match(c.model.produkte.find(l=>l.includes('Hauslimo')),/Pfand 0,25 €/);
 assert.doesNotMatch(c.model.produkte.find(l=>l.includes('Sprudel')),/Pfand/);
 assert.match(s.SORTIMENT_SYSTEM_PROMPT,/depositEuro/);
});

test('menu draft: a new product carries its row\'s Pfand; an existing one gets a change of its deposit (0 removes it); price and EK never include it',()=>{
 // Existing products with their price as it is: only the Pfand can change.
 const said='Kategorie | Produkt | KV (brutto) | Preis | Pfand\nGetränke | Mango-Schorle | 0,90 | | 0,25\nGetränke | Hauslimo | | 3,50 | 0,25\nGetränke | Sprudel | | 2,00 | 0\nGetränke | Hausbrause | 0,70 | |';
 const table=t.menuTableIn(said);
 const draft={categories:[{name:'Getränke',products:[{name:'Mango-Schorle',costEuro:0.9,taxRate:19},{name:'Hauslimo',priceEuro:3.5,taxRate:19},{name:'Sprudel',priceEuro:2,taxRate:19},{name:'Hausbrause',costEuro:0.7,taxRate:19}]}]};
 const byName=(r,n)=>r.proposals.find(p=>p.payload.name===n||(n==='Hauslimo'&&p.payload.productId===LIMO)||(n==='Sprudel'&&p.payload.productId===SPRUDEL));
 const r=d.menuDraftFrom(draft,context(0),v=>v,said,table);
 assert.equal(byName(r,'Mango-Schorle').payload.depositCents,25);
 assert.equal(byName(r,'Mango-Schorle').payload.priceCents,f.suggestPrice(90,19,undefined,'EK brutto',true).priceCents,'the formula from the gross EK alone');
 assert.equal(byName(r,'Mango-Schorle').payload.costCents,76,'0,90 € brutto / 1,19, no Pfand in it');
 assert.equal(byName(r,'Hausbrause').payload.depositCents,undefined);
 assert.deepEqual(byName(r,'Hauslimo').payload.changes,{depositCents:25},'only the deposit changes');
 assert.equal(byName(r,'Sprudel'),undefined,'"0" on a product without a deposit is no change');
 // The same table again once Hauslimo has its deposit: nothing to change there; "0" on a product with one removes it.
 const again=d.menuDraftFrom(draft,context(25),v=>v,said,table);
 assert.equal(byName(again,'Hauslimo'),undefined);
 const remove=d.menuDraftFrom(draft,context(25),v=>v,said.replace('Hauslimo | | 3,50 | 0,25','Hauslimo | | 3,50 | 0'),t.menuTableIn(said.replace('Hauslimo | | 3,50 | 0,25','Hauslimo | | 3,50 | 0')));
 assert.deepEqual(byName(remove,'Hauslimo').payload.changes,{depositCents:0});
});

test('single proposals: depositEuro only as the person wrote it; a new product keeps going without an unnamed deposit',()=>{
 const said='Neu: Fanta 2,50 € zzgl. 0,25 Pfand. Hauslimo hat jetzt 0,15 € Pfand.';
 const r=s.sortimentProposalsFrom([
  {name:'propose_product',input:{name:'Fanta',priceEuro:2.5,taxRate:19,depositEuro:0.25}},
  {name:'propose_product',input:{name:'Sprite',priceEuro:2.5,taxRate:19,depositEuro:0.3}},
  {name:'propose_product_change',input:{product:'P1',depositEuro:0.15}},
  {name:'propose_product_change',input:{product:'P2',depositEuro:0}},
 ],context(0),v=>v,said);
 assert.deepEqual(r.proposals.map(p=>[p.kind,p.payload.name??p.payload.productId,p.payload.depositCents??p.payload.changes?.depositCents]),
  [['product.create','Fanta',25],['product.create','Sprite',undefined],['product.update',LIMO,15]]);
 assert.equal(r.proposals[0].payload.priceCents,250,'price without the deposit');
 assert.deepEqual(r.dropped,[{item:'Sprite',reason:'deposit_not_in_text'},{item:'Sprudel',reason:'no_change'}]);
 const bad=s.sortimentProposalsFrom([{name:'propose_product_change',input:{product:'P1',depositEuro:150}}],context(0),v=>v,'Hauslimo 150 Pfand');
 assert.deepEqual(bad.dropped,[{item:'Hauslimo',reason:'invalid_deposit'}]);
});

test('a depositEuro of 0 removes a Pfand only when the current message says so; otherwise the deposit stays',()=>{
 // Hauslimo is P1 with 0,25 € Pfand.
 const price=s.sortimentProposalsFrom([{name:'propose_product_change',input:{product:'P1',priceEuro:2.8,depositEuro:0}}],context(25),v=>v,'Hauslimo kostet jetzt 2,80');
 assert.deepEqual(price.proposals.map(p=>p.payload.changes),[{priceCents:280}]);
 const only=s.sortimentProposalsFrom([{name:'propose_product_change',input:{product:'P1',depositEuro:0}}],context(25),v=>v,'Hauslimo kostet jetzt 3,50');
 assert.deepEqual([only.proposals,only.dropped],[[],[{item:'Hauslimo',reason:'no_change'}]]);
 for(const said of ['Hauslimo ohne Pfand','Hauslimo: kein Pfand mehr','Hauslimo Pfand 0','Hauslimo Pfand 0,00','Bei Hauslimo Pfand entfernen','Hauslimo Pfand weg']){
  const r=s.sortimentProposalsFrom([{name:'propose_product_change',input:{product:'P1',depositEuro:0}}],context(25),v=>v,said);
  assert.deepEqual(r.proposals.map(p=>p.payload.changes),[{depositCents:0}],said);
 }
 // An earlier message that removed a Pfand does not count for this one.
 const earlier=s.sortimentProposalsFrom([{name:'propose_product_change',input:{product:'P1',priceEuro:2.8,depositEuro:0}}],context(25),v=>v,'Sprudel ohne Pfand\nHauslimo kostet jetzt 2,80','Hauslimo kostet jetzt 2,80');
 assert.deepEqual(earlier.proposals.map(p=>p.payload.changes),[{priceCents:280}]);
 const notZero=s.sortimentProposalsFrom([{name:'propose_product_change',input:{product:'P1',depositEuro:0}}],context(25),v=>v,'Hauslimo Pfand 0,15');
 assert.deepEqual(notZero.proposals,[]);
});
