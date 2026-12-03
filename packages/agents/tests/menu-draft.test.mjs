// Usta in Sortiment S2 (src/menuDraft.ts, src/catalogText.ts): a whole menu from the person's text as a draft. Checked
// here: prices only from the text, descriptions only word for word, owner-given names verbatim but no invented claims,
// VAT 7/19 or open with a question, sizes and extras as option groups, existing products changed instead of created
// twice (archived ones restored), "alte Produkte archivieren" per old category without the products still used as an
// option, the order and the limit of 250, and the whole question with a fake model. Synthetic data; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const s=await load('sortiment.ts');
const d=await load('menuDraft.ts');
const t=await load('catalogText.ts');

const ALT='1c000000-0000-4000-8000-000000000001',GETR='1c000000-0000-4000-8000-000000000002';
const KOEFTE='1d000000-0000-4000-8000-000000000001',DOENER='1d000000-0000-4000-8000-000000000002',PIZZA='1d000000-0000-4000-8000-000000000003',
 SAUCE='1d000000-0000-4000-8000-000000000004',COLA='1d000000-0000-4000-8000-000000000005',LOSE='1d000000-0000-4000-8000-000000000006';
const product=(id,name,categoryId,priceCents,extra={})=>({id,name,categoryId,priceCents,taxRate:7,description:null,isAvailable:false,isSoldOut:false,isMenu:false,
 foodInfo:false,isArchived:false,isOption:false,...extra});
const read=()=>({role:'owner',productCount:6,optionGroups:['Soße wählen'],
 categories:[{id:ALT,name:'Alt',isActive:true},{id:GETR,name:'Getränke',isActive:true}],
 products:[product(KOEFTE,'Köfte Teller',ALT,1200,{description:'Mit Reis'}),
  product(DOENER,'Döner',ALT,700,{isArchived:true,isSoldOut:true}),
  product(PIZZA,'Alte Pizza',ALT,900,{isAvailable:true}),
  product(SAUCE,'Knoblauchsoße',ALT,50,{isOption:true}),
  product(COLA,'Cola',GETR,250,{taxRate:19,isAvailable:true}),
  product(LOSE,'Lose Ware',null,100)]});
const context=()=>s.buildSortimentContext(read());

const MENU=`Unsere neue Karte, komplett:
GRILL
Adana Teller 14,50 – scharf, mit Bulgur und Salat
Köfte Teller 13,90
Döner 8,-
Vegetarische Pide klein 8 / groß 10,50
Extras: Extra Käse +1 €, Extra Fleisch +2,50
GETRÄNKE
Ayran 2,50
Cola 0,33 l 2,90`;

test('priceInText: the price must be written in the text, in the usual German forms',()=>{
 for(const [c,txt] of [[850,'Pide 8,50 €'],[850,'Pide 8.50'],[850,'Pide 8,5'],[800,'Döner 8,-'],[800,'Döner 8 €'],[50,'Soße 0,50'],[50,'Soße ,50'],[50,'Soße 50 ct'],[1450,'Teller 14,50']])
  assert.equal(t.priceInText(c,txt),true,`${c} in ${txt}`);
 for(const [c,txt] of [[850,'Pide 18,50'],[850,'Pide 8,505'],[800,'Döner 18'],[800,'Raum 800'],[1450,'Teller 4,50'],[1000,'Döner 10,50']])
  assert.equal(t.priceInText(c,txt),false,`${c} not in ${txt}`);
});

test('a draft: categories, new products with VAT or an open VAT question, existing ones changed or restored, sizes and extras, archive of the old menu',()=>{
 const draft={replacesMenu:true,categories:[
  {name:'Grill',products:[
   {name:'Adana Teller',priceEuro:14.5,description:'scharf, mit Bulgur und Salat',taxRate:7,taxNote:'Speise zum Mitnehmen'},
   {name:'Köfte Teller',priceEuro:13.9},
   {name:'Döner',priceEuro:8},
   {name:'Vegetarische Pide',priceEuro:8,sizes:[{name:'klein',priceEuro:8},{name:'groß',priceEuro:10.5}]},
  ]},
  {name:'Getränke',products:[
   {name:'Ayran',priceEuro:2.5,taxNote:'Milchgetränk: 7 % oder 19 %?'},
   {name:'Cola',priceEuro:2.9,taxRate:19},
  ]},
 ],optionGroups:[{name:'Extras',required:false,items:[{name:'Extra Käse',priceEuro:1},{name:'Extra Fleisch',priceEuro:2.5}],products:['Adana Teller','Köfte Teller','P9']}],
 questions:['Gibt es die Pide auch mit Sucuk?']};
 const r=d.menuDraftFrom(draft,context(),v=>v,MENU);
 assert.deepEqual(r.proposals.map(p=>p.kind),['category.create','product.create','product.create','product.create','product.update','product.update','product.update',
  'option_group.create','option_group.create','product.archive','product.archive']);
 assert.deepEqual(r.proposals[0].payload,{name:'Grill'});
 assert.deepEqual(r.proposals[1].payload,{name:'Adana Teller',priceCents:1450,taxRate:7,taxNote:'Speise zum Mitnehmen',categoryName:'Grill',
  description:'scharf, mit Bulgur und Salat',isAvailable:true},'description word for word from the text');
 assert.deepEqual(r.proposals[2].payload,{name:'Vegetarische Pide',priceCents:800,taxUnclear:true,categoryName:'Grill',isAvailable:true},
  'owner-given name verbatim; smallest size is the price; VAT open');
 assert.deepEqual(r.proposals[3].payload,{name:'Ayran',priceCents:250,taxUnclear:true,taxNote:'Milchgetränk: 7 % oder 19 %?',categoryId:GETR,isAvailable:true});
 assert.deepEqual(r.proposals[4].payload,{productId:KOEFTE,changes:{priceCents:1390,categoryName:'Grill',isAvailable:true}},'existing: price, move, list');
 assert.deepEqual(r.proposals[5].payload,{productId:DOENER,changes:{priceCents:800,categoryName:'Grill',restore:true,isAvailable:true}},'archived: restored');
 assert.deepEqual(r.proposals[6].payload,{productId:COLA,changes:{priceCents:290}},'listed already, same category: price only');
 assert.deepEqual(r.proposals[7].payload,{name:'Größe Vegetarische Pide',isRequired:true,maxSelections:1,
  items:[{name:'Vegetarische Pide klein',priceCents:0},{name:'Vegetarische Pide groß',priceCents:250}],sizes:true,productNames:['Vegetarische Pide']},
  'sizes: one required choice, surcharge from the smallest; VAT open, so named per product');
 assert.deepEqual(r.proposals[8].payload,{name:'Extras',isRequired:false,items:[{name:'Extra Käse',priceCents:100},{name:'Extra Fleisch',priceCents:250}],
  productIds:[KOEFTE],productNames:['Adana Teller']});
 assert.deepEqual(r.proposals[9].payload,{productIds:[PIZZA],categoryName:'Alt'},'old products not in the new menu, per category');
 assert.deepEqual(r.proposals[10].payload,{productIds:[LOSE],categoryName:'Ohne Kategorie'});
 assert.ok(!r.proposals.some(p=>p.kind==='product.archive'&&p.payload.productIds.includes(SAUCE)),'an option product is not archived');
 assert.deepEqual(r.dropped,[{item:'Extras: P9',reason:'unknown_product'}]);
 assert.equal(r.replacesMenu,true);
 assert.match(r.questions[0],/MwSt\. offen bei 2 Produkten/);
 assert.ok(r.questions.some(q=>/„Knoblauchsoße“/.test(q)&&/als Option/.test(q)),'the kept option product is named');
 assert.ok(r.questions.includes('Gibt es die Pide auch mit Sucuk?'));
});

test('the draft never makes things up: prices and descriptions only from the text, no invented claims; everything left out is named',()=>{
 const draft={categories:[
  {name:'Grill',products:[
   {name:'Lahmacun',priceEuro:6.5},
   {name:'Adana Teller',priceEuro:14.5,description:'Feurig und gesund'},
   {name:'Köfte Teller',priceEuro:13.9,description:'Hausgemacht nach Omas Rezept'},
   {name:'Glutenfreier Döner',priceEuro:8},
   {name:'Ayran',priceEuro:2.5},{name:'ayran',priceEuro:2.5},
   {name:'Pide',priceEuro:8,sizes:[{name:'klein',priceEuro:8},{name:'groß',priceEuro:12}]},
   {name:'Gold',priceEuro:5000},
  ]},
  {name:'Vegane Ecke',products:[{name:'Falafel',priceEuro:2.5}]},
 ],optionGroups:[{name:'Soße wählen',required:true,items:[{name:'Knoblauch',priceEuro:0}],products:['Lahmacun']},
  {name:'Extras',required:false,items:[{name:'Extra Käse',priceEuro:1.5}],products:['Ayran']}]};
 const r=d.menuDraftFrom(draft,context(),v=>v,MENU);
 assert.deepEqual(r.proposals.map(p=>[p.kind,p.payload.name??p.payload.productId]),[['category.create','Grill'],['product.create','Adana Teller'],
  ['product.create','Ayran'],['product.update',KOEFTE]],'only what the text carries');
 assert.ok(!('description' in r.proposals[1].payload)&&!('description' in r.proposals[3].payload.changes),'descriptions left out');
 assert.deepEqual(r.dropped,[
  {item:'Lahmacun',reason:'price_not_in_text'},
  {item:'Adana Teller',reason:'claim',field:'description'},
  {item:'Köfte Teller',reason:'not_in_text',field:'description'},
  {item:'Glutenfreier Döner',reason:'claim'},
  {item:'ayran',reason:'duplicate'},
  {item:'Pide',reason:'price_not_in_text'},
  {item:'Gold',reason:'invalid_price'},
  {item:'Vegane Ecke',reason:'claim'},
  {item:'Falafel',reason:'unknown_category'},
  {item:'Soße wählen',reason:'option_group_exists'},
  {item:'Extras',reason:'price_not_in_text'},
 ]);
 assert.equal(r.replacesMenu,false);
 assert.ok(!r.proposals.some(p=>p.kind==='product.archive'),'no archive unless the text is the complete new menu');
});

test('a VAT suggestion differing from an existing product becomes a question, not a change',()=>{
 const r=d.menuDraftFrom({categories:[{name:'Getränke',products:[{name:'Cola',priceEuro:2.9,taxRate:7}]}]},context(),v=>v,'Cola 2,90');
 assert.deepEqual(r.proposals,[{kind:'product.update',payload:{productId:COLA,changes:{priceCents:290}}}]);
 assert.deepEqual(r.questions,['„Cola“: im Sortiment 19 % MwSt., Vorschlag 7 % – bitte im Produkt prüfen.']);
});

test('archive on its own: references of the catalog, not archived yet, per category; malformed calls named',()=>{
 const r=d.archiveFrom([{input:{products:['P3','P6','P2','P99']}},{input:{product:'P1'}}],context());
 assert.deepEqual(r.proposals,[{kind:'product.archive',payload:{productIds:[PIZZA],categoryName:'Alt'}},{kind:'product.archive',payload:{productIds:[LOSE],categoryName:'Ohne Kategorie'}}]);
 assert.deepEqual(r.dropped,[{item:'Döner',reason:'no_change'},{item:'P99',reason:'unknown_product'},{item:'',reason:'invalid_proposal'}]);
});

test('proposals of one answer: categories first, then products, changes, option groups, archives; at most 250',()=>{
 const c=context();
 const products=Array.from({length:260},(_,i)=>({name:`Gericht ${i+1}`,priceEuro:5}));
 const r=s.proposalsOfAnswer([{name:'propose_menu_draft',input:{categories:[{name:'Grill',products}]}},{name:'propose_category',input:{name:'Desserts'}}],c,v=>v,'Alles 5 €');
 assert.equal(r.proposals.length,250);
 assert.deepEqual(r.proposals.slice(0,2).map(p=>p.payload.name),['Desserts','Grill']);
 assert.equal(r.dropped.filter(x=>x.reason==='limit').length,12);
 assert.equal(r.draft,true);
});

function fakeModel(answer){
 const calls=[];
 return {calls,model:{model:'fake:sortiment',async complete(input){calls.push(input);return {model:'fake:sortiment',inputTokens:900,outputTokens:400,toolCalls:[],...await answer(input)}}}};
}
const usage={async allow(){return true},async record(){}};

test('the whole question: a long menu text reaches the model pseudonymised, the draft comes back checked with its questions',async()=>{
 const menu=`${MENU}\nAli Nazik 15,50`;
 const model=fakeModel(input=>{
  const user=input.messages.at(-1).content;
  // "Ali Nazik" (a dish) may reach the model as a person placeholder; the model writes what it sees.
  const dish=(user.match(/(\S+(?: Nazik)?) 15,50/)??[])[1];
  assert.ok(!/Ali Nazik/.test(user)||dish==='Ali Nazik');
  return {text:'Hier ist der Entwurf deiner Karte.',toolCalls:[{id:'c1',name:'propose_menu_draft',input:{replacesMenu:true,categories:[
   {name:'Grill',products:[{name:dish,priceEuro:15.5,taxRate:7},{name:'Adana Teller',priceEuro:14.5}]}]}}]};
 });
 const r=await s.answerSortimentQuestion({question:menu,read:async()=>read(),model:model.model,usage});
 assert.equal(r.ok,true);
 assert.equal(model.calls[0].maxTokens,s.SORTIMENT_MAX_TOKENS);
 assert.equal(r.draft,true);
 assert.deepEqual(r.proposals.filter(p=>p.kind==='product.create').map(p=>p.payload.name),['Ali Nazik','Adana Teller'],'names back in clear');
 assert.ok(r.questions[0].startsWith('MwSt. offen bei 1 Produkt'));
 assert.ok(r.proposals.some(p=>p.kind==='product.archive'));
 const long=await s.answerSortimentQuestion({question:'x'.repeat(s.MAX_SORTIMENT_QUESTION_LENGTH+1),read:async()=>read(),model:model.model,usage});
 assert.deepEqual(long,{ok:false,code:'invalid_question'});
});

test('sizes are taxed at their product\'s rate: a free size name for that rate, never an unrelated product of that name',()=>{
 const id=n=>`1d000000-0000-4000-8000-0000000000${n}`;
 const base=read();
 const ctx=s.buildSortimentContext({...base,products:[...base.products,
  product(id(11),'klein',null,0,{isOption:true}),
  product(id(12),'groß',null,0,{taxRate:19,isOption:true}),
  product(id(13),'0,5 l',null,350,{taxRate:19,isAvailable:true}),
  product(id(14),'Bier 0,5 l',null,400,{taxRate:19,isAvailable:true}),
  product(id(15),'Fanta klein',null,250,{taxRate:19,isAvailable:true}),
  product(id(16),'Fanta klein (Größe)',null,0,{isOption:true})]});
 const menu='Pommes klein 3,00 / groß 4,50\nFanta klein 2,50 / groß 3,50\nAyran klein 2,00 / groß 3,00\nBier 0,3 l 3,00 / 0,5 l 4,00\nCola klein 2,50 / groß 3,50';
 const r=d.menuDraftFrom({categories:[{name:'Getränke',products:[
  {name:'Pommes',priceEuro:3,taxRate:7,sizes:[{name:'klein',priceEuro:3},{name:'groß',priceEuro:4.5}]},
  {name:'Fanta',priceEuro:2.5,taxRate:19,sizes:[{name:'klein',priceEuro:2.5},{name:'groß',priceEuro:3.5}]},
  {name:'Ayran',priceEuro:2,taxRate:7,sizes:[{name:'klein',priceEuro:2},{name:'groß',priceEuro:3}]},
  {name:'Bier',priceEuro:3,taxRate:19,sizes:[{name:'0,3 l',priceEuro:3},{name:'0,5 l',priceEuro:4}]},
  {name:'Cola',priceEuro:2.5,taxRate:7,sizes:[{name:'klein',priceEuro:2.5},{name:'groß',priceEuro:3.5}]},
 ]}]},ctx,v=>v,menu);
 const sizes=Object.fromEntries(r.proposals.filter(p=>p.kind==='option_group.create').map(p=>[p.payload.name,[p.payload.sizes,'taxRate' in p.payload,...p.payload.items.map(i=>i.name)]]));
 assert.deepEqual(sizes,{
  'Größe Pommes':[true,false,'klein','Pommes groß'],
  'Größe Fanta':[true,false,'Fanta klein (Größe 2)','groß'],
  'Größe Ayran':[true,false,'klein','Ayran groß'],
  'Größe Bier':[true,false,'0,3 l','Bier 0,5 l (Größe)'],
  'Größe Cola':[true,false,'Cola klein','groß'],
 },'reused only option-only products at the product\'s own rate (Cola stays at its 19 %, not the suggested 7 %); taken names get the next free one');
});

test('a size name is taken by a product whose slug matches (as on accept), even with another spelling',()=>{
 const id=n=>`1d000000-0000-4000-8000-0000000000${n}`;
 const base=read();
 const ctx=s.buildSortimentContext({...base,products:[...base.products,
  product(id(21),'Gros',null,0,{taxRate:19,isOption:true}),
  product(id(22),'Cola-Groß',null,350,{taxRate:19,isAvailable:true}),
  product(id(23),'Klein',null,0,{isOption:true,slug:'cola-klein'})]});
 const menu='Cola klein 2,50 / groß 3,50\nPommes klein 3,00 / groß 4,50';
 const r=d.menuDraftFrom({categories:[{name:'Getränke',products:[
  {name:'Cola',priceEuro:2.5,sizes:[{name:'klein',priceEuro:2.5},{name:'groß',priceEuro:3.5}]},
  {name:'Pommes',priceEuro:3,taxRate:7,sizes:[{name:'klein',priceEuro:3},{name:'Groß',priceEuro:4.5}]},
 ]}]},ctx,v=>v,menu);
 const sizes=Object.fromEntries(r.proposals.filter(p=>p.kind==='option_group.create').map(p=>[p.payload.name,p.payload.items.map(i=>i.name)]));
 assert.deepEqual(sizes,{
  'Größe Cola':['Cola klein (Größe)','Cola groß (Größe)'],
  'Größe Pommes':['klein','Pommes Groß'],
 },'"Cola groß" is held by Cola-Groß (same slug), "Cola klein" by a product with that slug, bare "groß" by the option-only Gros at 19 % (same slug gros, other name); Pommes reuses its Klein');
});

test('a size name is never the name of a product later in the draft',()=>{
 const menu='Ayran klein 2,00 / groß 3,00\nAyran groß 3,50';
 const r=d.menuDraftFrom({categories:[{name:'Getränke',products:[
  {name:'Ayran',priceEuro:2,sizes:[{name:'klein',priceEuro:2},{name:'groß',priceEuro:3}]},
  {name:'Ayran groß',priceEuro:3.5},
 ]}]},context(),v=>v,menu);
 assert.ok(r.proposals.some(p=>p.kind==='product.create'&&p.payload.name==='Ayran groß'),'the separate product stays');
 assert.deepEqual(r.proposals.find(p=>p.kind==='option_group.create').payload.items.map(i=>i.name),['Ayran klein','Ayran groß (Größe)']);
});
