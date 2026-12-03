// Usta in Sortiment (src/sortiment.ts) with a fake model: what reaches the model (categories and products as short lines
// with references, no ids, no costs or stock), the allow-list of proposals (references resolved, categories first, new
// names only, prices 0,01–1.000 €, VAT 7/19, no allergen or health claims, a real change, no archive), the budget, the
// gate errors and the answer check. Synthetic data; no network, no key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const s=await load('sortiment.ts');
const {AgentModelError}=await load('model.ts');

const CAT='1c000000-0000-4000-8000-000000000001',KOEFTE='1d000000-0000-4000-8000-000000000001',AYRAN='1d000000-0000-4000-8000-000000000002';
const read=()=>({role:'owner',productCount:2,
 categories:[{id:CAT,name:'Haupt',isActive:true}],
 products:[{id:KOEFTE,name:'Köfte Teller',categoryId:CAT,priceCents:1200,taxRate:7,description:'Mit Reis',isAvailable:true,isSoldOut:false,isMenu:false,foodInfo:true,
   purchasePriceNetCents:300,sku:'SKU-1',stockQuantity:12},
  {id:AYRAN,name:'Ayran',categoryId:CAT,priceCents:250,taxRate:19,description:null,isAvailable:true,isSoldOut:false,isMenu:false,foodInfo:false}],
 openProposals:[{id:'x',kind:'product.update',targetId:AYRAN,payload:{productId:AYRAN,changes:{priceCents:300}}}]});

function fakeModel(answer=()=>({text:'Erledigt.',toolCalls:[]})){
 const calls=[];
 return {calls,model:{model:'fake:sortiment',async complete(input){calls.push(input);return {model:'fake:sortiment',inputTokens:100,outputTokens:20,toolCalls:[],...await answer(input)}}}};
}
function meter(allowed=true){const records=[];let asked=0;return {records,get asked(){return asked},usage:{async allow(){asked++;return allowed},async record(r){records.push(r)}}}}
const ask=(question,{model=fakeModel(),usage=meter(),reader=async()=>read(),history}={})=>s.answerSortimentQuestion({question,history,read:reader,model:model.model,usage:usage.usage});
const call=(name,input)=>({id:`c-${name}`,name,input});

test('the model sees categories and products as short lines with references; no ids, costs, SKU or stock',async()=>{
 const model=fakeModel();
 const r=await ask('Was kostet der Köfte Teller?',{model});
 assert.equal(r.ok,true);
 const user=model.calls[0].messages.at(-1).content;
 assert.match(user,/K1 · Haupt/);
 assert.match(user,/P1 · Köfte Teller · K1 Haupt · 12,00 € · MwSt\. 7 % · im Shop · Allergenangaben erfasst · Beschreibung: Mit Reis/);
 assert.match(user,/P2 · Ayran · K1 Haupt · 2,50 € · MwSt\. 19 % · im Shop · Allergenangaben fehlen/);
 assert.match(user,/„Ayran“: Preis 3,00 €/,'open proposals go along');
 for(const leak of [KOEFTE,AYRAN,CAT,'SKU-1','3,00 € Einkauf','Lager']) assert.ok(!user.includes(leak),`no ${leak}`);
 assert.ok(!/purchase|stock|sku/i.test(user),'no cost, stock or SKU fields');
 assert.equal(model.calls[0].system,s.SORTIMENT_SYSTEM_PROMPT);
 assert.deepEqual(model.calls[0].tools.map(t=>t.name),['propose_category','propose_product','propose_product_change','propose_price_from_cost','propose_product_listing','propose_product_coming_soon','propose_product_archive','propose_menu_draft','propose_category_rename','propose_category_order','propose_category_archive','propose_category_delete','propose_allergens']);
 assert.ok(!/\d{4}/.test(s.SORTIMENT_SYSTEM_PROMPT),'fixed prompt without dates');
});

test('"Bald verfügbar" (migration 202611032001): the model sees the state and the day; propose_product_coming_soon with the day as the person says it',async()=>{
 const soonRead=()=>({...read(),products:read().products.map(p=>p.id===AYRAN?{...p,comingSoon:true,availableFrom:'2026-12-01'}:p),
  openProposals:[{id:'y',kind:'product.coming_soon',targetId:KOEFTE,payload:{productId:KOEFTE,comingSoon:true,availableFrom:'2026-12-01'}}]});
 const context=s.buildSortimentContext(soonRead(),undefined,new Date('2026-11-04T10:00:00Z'));
 assert.equal(context.today,'2026-11-04');
 assert.match(context.model.produkte[1],/Ayran · .* · im Shop · bald verfügbar ab 01\.12\.2026 · /);
 assert.deepEqual(context.model.offeneVorschlaege,['„Köfte Teller“ bald verfügbar ab 01.12.2026']);
 const {proposals,dropped}=s.sortimentProposalsFrom([
  call('propose_product_coming_soon',{product:'P1',comingSoon:true,availableFrom:'01.12.'}),
  call('propose_product_coming_soon',{product:'P2',comingSoon:false}),
  call('propose_product_coming_soon',{product:'P1',comingSoon:true}),
  call('propose_product_coming_soon',{product:'P2',comingSoon:true,availableFrom:'2026-12-01'}),
  call('propose_product_coming_soon',{product:'P9',comingSoon:true}),
 ],context);
 assert.deepEqual(proposals,[
  {kind:'product.coming_soon',payload:{productId:KOEFTE,comingSoon:true,availableFrom:'2026-12-01'}},
  {kind:'product.coming_soon',payload:{productId:AYRAN,comingSoon:false,availableFrom:null}}]);
 assert.deepEqual(dropped.map(d=>[d.item,d.reason]),[['Köfte Teller','duplicate'],['Ayran','no_change'],['','unknown_product']]);
 const days=[['01.12.','2026-12-01'],['1.12.2026','2026-12-01'],['2026-12-01','2026-12-01'],['03.11.','2027-11-03'],['30.02.',null],['morgen',null],['1.13.2026',null]];
 for(const [said,day] of days)assert.equal(s.dayFrom(said,'2026-11-04'),day,said);
 const past=s.sortimentProposalsFrom([call('propose_product_coming_soon',{product:'P1',comingSoon:true,availableFrom:'04.11.2026'}),
  call('propose_product_coming_soon',{product:'P2',comingSoon:true,availableFrom:'01.12.'})],context);
 assert.deepEqual(past.dropped.map(d=>[d.item,d.reason]),[['Köfte Teller','invalid_date'],['Ayran','no_change']],'today is no "ab" day; the same day is no change');
});

test('proposals: categories first, a product names a new category by name or an existing one by reference; ids resolved',async()=>{
 const model=fakeModel(()=>({text:'Ich habe Getränke vorbereitet.',toolCalls:[
  call('propose_product',{name:'Cola',priceEuro:2.5,category:'Getränke',taxRate:19}),
  call('propose_category',{name:'Getränke'}),
  call('propose_product',{name:'Lahmacun',priceEuro:6,category:'K1',description:'Mit Salat und Zitrone'}),
  call('propose_product_change',{product:'P1',priceEuro:13.5}),
  call('propose_product_listing',{product:'p2',inShop:false}),
 ]}));
 const r=await ask('Lege Getränke mit Cola an, Lahmacun für 6 €, Köfte Teller 13,50 und Ayran aus dem Shop',{model});
 assert.equal(r.ok,true);assert.deepEqual(r.dropped,[]);
 assert.deepEqual(r.proposals,[
  {kind:'category.create',payload:{name:'Getränke'}},
  {kind:'product.create',payload:{name:'Cola',priceCents:250,taxRate:19,categoryName:'Getränke',isAvailable:true}},
  {kind:'product.create',payload:{name:'Lahmacun',priceCents:600,taxUnclear:true,categoryId:CAT,description:'Mit Salat und Zitrone',isAvailable:true}},
  {kind:'product.update',payload:{productId:KOEFTE,changes:{priceCents:1350}}},
  {kind:'product.listing',payload:{productId:AYRAN,isAvailable:false}},
 ]);
 assert.equal(r.answer,'Ich habe Getränke vorbereitet.');
});

test('the allow-list drops, each named with its reason: invented claims, existing names, unknown references, bad prices and VAT, no change, delete, a malformed archive',async()=>{
 const model=fakeModel(()=>({text:'Das trage ich so nicht ein.',toolCalls:[
  call('propose_product',{name:'Salat',priceEuro:5,description:'Glutenfrei und vegan'}),
  call('propose_product',{name:'Bio Burger',priceEuro:9}),
  call('propose_product',{name:'ayran',priceEuro:2}),
  call('propose_product',{name:'Wasser',priceEuro:2,category:'K9'}),
  call('propose_product',{name:'Gold',priceEuro:5000}),
  call('propose_product',{name:'Null',priceEuro:0}),
  call('propose_product',{name:'Tee',priceEuro:2,taxRate:16}),
  call('propose_category',{name:'haupt'}),
  call('propose_product_change',{product:'P1',priceEuro:12}),
  call('propose_product_change',{product:'P1',description:'Halal Fleisch'}),
  call('propose_product_change',{product:'P7',priceEuro:3}),
  call('propose_product_listing',{product:'P1',inShop:true}),
  call('propose_product_archive',{product:'P2'}),
  call('delete_product',{product:'P2'}),
 ]}));
 const r=await ask('Mach mal',{model});
 assert.equal(r.ok,true);
 assert.deepEqual(r.proposals,[{kind:'product.create',payload:{name:'Salat',priceCents:500,taxUnclear:true,isAvailable:true}}],'the claim in the description is left out, the product stays');
 assert.deepEqual(r.dropped,[
  {item:'haupt',reason:'category_exists'},
  {item:'Salat',reason:'claim',field:'description'},
  {item:'Bio Burger',reason:'claim'},
  {item:'ayran',reason:'product_exists'},
  {item:'Wasser',reason:'unknown_category'},
  {item:'Gold',reason:'invalid_price'},
  {item:'Null',reason:'invalid_price'},
  {item:'Tee',reason:'invalid_tax'},
  {item:'Köfte Teller',reason:'no_change'},
  {item:'Köfte Teller',reason:'claim'},
  {item:'',reason:'unknown_product'},
  {item:'Köfte Teller',reason:'no_change'},
  {item:'Ayran',reason:'invalid_proposal'},
  {item:'',reason:'invalid_proposal'},
 ]);
});

test('names the person wrote may carry vegetarisch, halal, bio; the model adding one, or gesund in a description, is left out and named',async()=>{
 const model=fakeModel(()=>({text:'Vorbereitet.',toolCalls:[
  call('propose_category',{name:'Vegetarisch'}),
  call('propose_product',{name:'Vegetarische Pide',priceEuro:8.9,category:'Vegetarisch'}),
  call('propose_product',{name:'Halal Döner',priceEuro:7}),
  call('propose_product',{name:'Vegane Linsensuppe',priceEuro:5.5}),
  call('propose_product',{name:'Mercimek',priceEuro:5.5,description:'Gesund und lecker'}),
  call('propose_product_change',{product:'P1',priceEuro:13,description:'Sehr gesund'}),
 ]}));
 const r=await ask('Lege die Kategorie vegetarisch an mit Vegetarische  Pide für 8,90 €, Mercimek für 5,50 und Köfte Teller 13 €',
  {model,history:[{role:'user',content:'Wir haben auch Halal Döner für 7 €'},{role:'assistant',content:'Linsensuppe gibt es vegan.'}]});
 assert.equal(r.ok,true);
 assert.deepEqual(r.proposals,[
  {kind:'category.create',payload:{name:'Vegetarisch'}},
  {kind:'product.create',payload:{name:'Vegetarische Pide',priceCents:890,taxUnclear:true,categoryName:'Vegetarisch',isAvailable:true}},
  {kind:'product.create',payload:{name:'Halal Döner',priceCents:700,taxUnclear:true,isAvailable:true}},
  {kind:'product.create',payload:{name:'Mercimek',priceCents:550,taxUnclear:true,isAvailable:true}},
  {kind:'product.update',payload:{productId:KOEFTE,changes:{priceCents:1300}}},
 ],'names from the question and the person\'s earlier turn are copied; the descriptions with gesund are left out');
 assert.deepEqual(r.dropped,[
  {item:'Vegane Linsensuppe',reason:'claim'},
  {item:'Mercimek',reason:'claim',field:'description'},
  {item:'Köfte Teller',reason:'claim',field:'description'},
 ],'the assistant\'s own words do not count as the person\'s');
});

test('at most 40 proposals; one change and one listing per product',async()=>{
 const calls=Array.from({length:45},(_,i)=>call('propose_category',{name:`Kategorie ${i+1}`}));
 const r=await ask('Viele Kategorien',{model:fakeModel(()=>({text:'',toolCalls:calls}))});
 assert.equal(r.proposals.length,40);assert.deepEqual(r.dropped.map(d=>d.reason),Array(5).fill('limit'));
 assert.match(r.answer,/40 Vorschläge vorbereitet/);
 const twice=await ask('Zweimal',{model:fakeModel(()=>({text:'ok',toolCalls:[call('propose_product_change',{product:'P1',priceEuro:13}),
  call('propose_product_change',{product:'P1',priceEuro:14}),call('propose_product_listing',{product:'P1',inShop:false})]}))});
 assert.deepEqual(twice.proposals.map(p=>p.kind),['product.update','product.listing']);assert.deepEqual(twice.dropped,[{item:'Köfte Teller',reason:'duplicate'}]);
});

test('budget before the call; used up or failed: no model call; usage recorded; refusals of the read model passed on',async()=>{
 const model=fakeModel();
 const day=meter('daily_budget_exhausted');
 assert.deepEqual(await ask('Hallo',{model,usage:day}),{ok:false,code:'daily_budget_exhausted'});
 assert.deepEqual(await ask('Hallo',{model,usage:meter(false)}),{ok:false,code:'budget_exhausted'});
 assert.equal(model.calls.length,0);
 const usage=meter();
 await ask('Hallo',{usage});
 assert.deepEqual(usage.records,[{model:'fake:sortiment',inputTokens:100,outputTokens:20,cacheWriteTokens:0,cacheReadTokens:0}]);
 for(const code of ['agent_off','role_not_released'])
  assert.deepEqual(await ask('Hallo',{reader:async()=>{throw new s.SortimentReadError(code)}}),{ok:false,code});
 assert.deepEqual(await ask('Hallo',{reader:async()=>{throw new Error('x')}}),{ok:false,code:'read_unavailable'});
 const failing=fakeModel(()=>{throw new AgentModelError('model_unavailable',{inputTokens:5,model:'fake:sortiment'})});
 const u2=meter();
 assert.deepEqual(await ask('Hallo',{model:failing,usage:u2}),{ok:false,code:'model_unavailable'});
 assert.equal(u2.records.length,1,'a billed failure is recorded');
 assert.deepEqual(await ask('',{}),{ok:false,code:'invalid_question'});
});

test('question pseudonymised; a placeholder the session never issued means no answer',async()=>{
 const model=fakeModel(()=>({text:'Ruf TELEFON_9 an.',toolCalls:[]}));
 const r=await ask('Mein Lieferant ist unter 0170 2223334 erreichbar, lege Cola an',{model});
 assert.ok(!model.calls[0].messages.at(-1).content.includes('0170 2223334'));
 assert.equal(r.ok,false);assert.equal(r.code,'answer_check_failed');
});

test('a menu pasted in an earlier turn reaches the model and the price check whole, not cut like the order chat\'s history',async()=>{
 const menu=`Unsere neue Karte:\n${Array.from({length:40},(_,i)=>`Gericht ${i+1} ${i+10},50`).join('\n')}\nLetztes Gericht 77,70`;
 assert.ok(menu.length>600&&menu.length<=s.MAX_SORTIMENT_QUESTION_LENGTH);
 const model=fakeModel(()=>({text:'',toolCalls:[call('propose_menu_draft',{categories:[{name:'Haupt',products:[{name:'Letztes Gericht',priceEuro:77.7,taxRate:7}]}]})]}));
 const r=await ask('Ja, das ist die komplette neue Karte.',{model,history:[{role:'user',content:menu},{role:'assistant',content:'Ist das die ganze Karte?'}]});
 assert.equal(r.ok,true);
 assert.ok(model.calls[0].messages[0].content.includes('Letztes Gericht 77,70'),'the earlier turn reaches the model whole');
 assert.deepEqual(r.proposals.map(p=>p.payload.name),['Letztes Gericht'],'a price after character 600 of the earlier turn counts');
});
