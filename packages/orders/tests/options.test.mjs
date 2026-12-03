// Product options (src/options.ts, docs/OPTION_RULES.md). The shared cases are the ones supabase/tests/option_groups
// runs against public.option_selection, so the product dialog and the placed order check and price the same way.
// No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {load} from './load.mjs';

const o=await load('options.ts');
const {configs,cases}=JSON.parse(readFileSync(new URL('../../../supabase/tests/option_groups/cases.json',import.meta.url),'utf8'));

test('shared cases: the same results as the database check',()=>{
 assert.ok(cases.length>=25);
 for(const c of cases)assert.deepEqual(o.optionSelection(configs[c.config],c.selection),c.expected,c.name);
});

test('P-1 and P-2 regressions: a given selection has one price; repeats need permission',()=>{
 const saucen=configs.saucen;
 assert.equal(o.optionSelection(saucen,['ketchup','trueffel']).chargeCents,200);
 assert.equal(o.optionSelection(saucen,['ketchup','trueffel']).chargeCents,o.optionSelection(saucen,['ketchup','trueffel']).chargeCents);
 assert.deepEqual(o.optionSelection(saucen,['trueffel','trueffel']),{ok:false,error:'option_quantity',itemId:'trueffel'});
 const twice={...saucen,items:saucen.items.map(i=>i.id==='trueffel'?{...i,maxQuantity:2}:i)};
 assert.equal(o.optionSelection(twice,['trueffel','trueffel']).chargeCents,200,'allowed twice: the first unit is free');
 assert.deepEqual(o.optionSelection(twice,['trueffel','trueffel','ketchup']),{ok:false,error:'too_many',groupId:'sauce'});
});

test('the dialog: prices while incomplete, counts, the cost of one more unit',()=>{
 const k=configs.koefte;
 assert.deepEqual(o.optionSelection(k,['fleisch']),{ok:false,error:'too_few',groupId:'sauce'});
 assert.deepEqual(o.pricedUnits(k,['fleisch','nope','cola']).map(u=>[u.id,u.chargeCents]),[['fleisch',300],['cola',250]],'unknown ids are skipped');
 assert.equal(o.unitsOf(['fleisch','ketchup','fleisch'],'fleisch'),2);
 assert.equal(o.groupUnits(k,['fleisch','ketchup','kaese'],'extras'),2);
 assert.equal(o.nextUnitCharge(k,[],'ketchup'),0,'the first sauce is included');
 assert.equal(o.nextUnitCharge(k,['ketchup'],'knoblauch'),50);
 assert.equal(o.nextUnitCharge(k,['ketchup'],'fleisch'),300);
 assert.equal(o.nextUnitCharge(k,[],'nope'),0);
 const c=configs.chili;
 assert.equal(o.nextUnitCharge(c,['chili'],'ketchup'),0,'Chili-Öl (0 €) leaves the free sauce unused');
 assert.equal(o.nextUnitCharge(c,['ketchup'],'chili'),0,'Chili-Öl after the free sauce stays free');
 assert.equal(o.nextUnitCharge(c,['chili','ketchup'],'knoblauch'),30,'the second sauce costs');
 assert.equal(o.minimumUnits({isRequired:true,minSelections:0}),1);
 assert.equal(o.minimumUnits({isRequired:false,minSelections:2}),2);
});

const SQUARE_TENANT='b0a20000-0000-4000-8000-00000000000a',SQUARE=`${SQUARE_TENANT}/b0a20000-0000-4000-8000-00000000000b-square.webp`;
test('parse: the RPC answer, numeric rates as strings, malformed entries dropped',()=>{
 const raw={groups:[{id:'g',name:'Saucen',description:'',minSelections:0,maxSelections:2,isRequired:false,freeSelectionCount:1,showImages:true,showDescriptions:false},
   {id:'bad',minSelections:'0'}],
  items:[{id:'i',groupId:'g',name:'Ketchup',description:'Tomate',imageUrl:' ',linkedProductId:'p',chargeCents:50,taxRate:'7.00',maxQuantity:1,defaultSelected:true},
   {id:'s',groupId:'g',name:'Mayo',imagePath:SQUARE,linkedProductId:'q',chargeCents:0,taxRate:7,maxQuantity:1},
   {id:'t',groupId:'g',name:'Senf',imagePath:`${SQUARE_TENANT}/../x-square.webp`,chargeCents:0,taxRate:7,maxQuantity:1},
   {id:'j',groupId:'bad',name:'X',chargeCents:1,taxRate:7,maxQuantity:1},{id:'k',groupId:'g',name:'Y',chargeCents:1.5,taxRate:7,maxQuantity:1},
   {id:'l',groupId:'g',name:'Z',chargeCents:0,taxRate:null,maxQuantity:0}]};
 assert.deepEqual(o.parseOptionConfig(raw),{
  groups:[{id:'g',name:'Saucen',description:null,minSelections:0,maxSelections:2,isRequired:false,freeSelectionCount:1,showImages:true,showDescriptions:false}],
  items:[{id:'i',groupId:'g',name:'Ketchup',description:'Tomate',imageUrl:null,linkedProductId:'p',imagePath:null,chargeCents:50,taxRate:7,maxQuantity:1,defaultSelected:true},
   {id:'s',groupId:'g',name:'Mayo',description:null,imageUrl:null,linkedProductId:'q',imagePath:SQUARE,chargeCents:0,taxRate:7,maxQuantity:1,defaultSelected:false},
   {id:'t',groupId:'g',name:'Senf',description:null,imageUrl:null,linkedProductId:null,imagePath:null,chargeCents:0,taxRate:7,maxQuantity:1,defaultSelected:false}]},
  'the square photo of the linked product is kept only as an object name of product-images');
 assert.deepEqual(o.parseOptionConfig(null),{groups:[],items:[]});
 assert.equal(o.squareImagePath(SQUARE),SQUARE);
 for(const bad of [`${SQUARE_TENANT}/b0a20000-0000-4000-8000-00000000000b-wide.webp`,`https://evil.test/${SQUARE}`,`${SQUARE}.png`,'',null,42])
  assert.equal(o.squareImagePath(bad),null,String(bad));
});

// The configurator's steps and tile prices (docs/OPTION_RULES.md "Schritte und Kacheln").
const g=(id,name,more={})=>({id,name,minSelections:0,maxSelections:null,isRequired:false,freeSelectionCount:0,...more});
const it=(id,groupId,chargeCents=30,more={})=>({id,groupId,name:id,chargeCents,taxRate:7,maxQuantity:1,...more});
const BROT={groups:[g('sauce','Soße',{maxSelections:3,isRequired:true,freeSelectionCount:1}),g('drink','Getränk dazu',{maxSelections:1}),
  g('zutaten','Zutaten'),g('size','Größe',{maxSelections:1,isRequired:true})],
 items:[it('knoblauch','sauce'),it('samurai','sauce'),it('cola','drink',250),it('petersilie','zutaten',0),it('jalapeno','zutaten'),it('normal','size',0),it('gross','size',150)]};

test('steps: the product\'s own choice, then Zutaten, then Soße, a drink last; one step per group',()=>{
 assert.deepEqual(o.optionSteps(BROT).map(s=>[s.groupId,s.kind]),[['size','auswahl'],['zutaten','zutaten'],['sauce','sosse'],['drink','getraenk']]);
 assert.deepEqual(['Pommes-Soße','Saucen','Dips','Sauce wählen','Extras','Belag','Getränk dazu','Fleisch','Teig','Dipl'].map(o.optionStepKind),
  ['sosse','sosse','sosse','sosse','zutaten','zutaten','getraenk','auswahl','auswahl','auswahl']);
 const two={groups:[g('a','Extras'),g('b','Zutaten')],items:[]};
 assert.deepEqual(o.optionSteps(two).map(s=>s.groupId),['a','b'],'one kind keeps its config order');
});

test('steps: a step checks only its own group; the first failing step',()=>{
 assert.equal(o.stepSelection(BROT,[],'zutaten').ok,true);
 assert.deepEqual(o.stepSelection(BROT,['petersilie'],'sauce'),{ok:false,error:'too_few',groupId:'sauce'});
 assert.equal(o.stepSelection(BROT,['samurai','petersilie'],'sauce').ok,true,'the other groups do not count');
 assert.deepEqual(o.configPart(BROT,['size']).items.map(i=>i.id),['normal','gross']);
 assert.deepEqual(o.selectionPart(BROT,['samurai','normal','knoblauch'],['sauce']),['samurai','knoblauch'],'in selection order');
 assert.equal(o.failingStep(BROT,['normal']),2,'the Soße step');
 assert.equal(o.failingStep(BROT,['normal','knoblauch']),null);
});

test('tile price: what a chosen option costs, what one more would cost; a single choice swaps at no extra',()=>{
 assert.equal(o.optionTileCharge(BROT,[],'knoblauch'),0,'1 Soße inklusive');
 assert.equal(o.optionTileCharge(BROT,['samurai'],'knoblauch'),30,'each further sauce +0,30');
 assert.equal(o.optionTileCharge(BROT,['samurai'],'samurai'),0,'the chosen first sauce stays inklusive');
 assert.equal(o.optionTileCharge(BROT,['samurai','knoblauch'],'knoblauch'),30);
 assert.equal(o.optionTileCharge(BROT,['normal'],'gross'),150,'single choice: its own price, not "full"');
 assert.equal(o.optionTileCharge(BROT,[],'petersilie'),0);
 assert.equal(o.optionTileCharge(BROT,[],'nope'),0);
});

// The Köfteman rule (captain decision A3, 28.11.2026): Petersilie, Sumak-Zwiebel, Eisbergsalat, Tomate gratis; 1 Soße
// gratis (Pommes and Nuggets 2); Chili-Öl always gratis and never uses the free sauce; every further Zutat or Soße +0,30 €.
const ZUTATEN=g('zutaten','Zutaten');
const SOSSE=g('sosse','Soße',{freeSelectionCount:1});
const POMMES_SOSSE=g('psosse','Soßen zu Pommes',{freeSelectionCount:2});
const KOEFTE={groups:[ZUTATEN,SOSSE],items:[...['Petersilie','Sumak-Zwiebel','Eisbergsalat','Tomate'].map(n=>it(n,'zutaten',0,{name:n})),
 it('Jalapeño','zutaten',30,{name:'Jalapeño'}),it('Hummus','zutaten',30,{name:'Hummus'}),
 ...['Knoblauch','Joghurt','Samurai','Ketchup'].map(n=>it(n,'sosse',30,{name:n})),it('Chili-Öl','sosse',0,{name:'Chili-Öl'})]};
const POMMES={groups:[POMMES_SOSSE],items:[...['Ketchup','Mayo','Samurai','Knoblauch'].map(n=>it(n,'psosse',30,{name:n})),it('Chili-Öl','psosse',0,{name:'Chili-Öl'})]};
const labels=(config,selection,groupId)=>config.items.filter(i=>i.groupId===groupId).map(i=>[i.id,o.optionTileCharge(config,selection,i.id)]);

test('tile price, live: once the free sauce is chosen every other sauce says +0,30 €; Chili-Öl stays gratis and keeps the free sauce',()=>{
 assert.deepEqual(labels(KOEFTE,[],'sosse'),[['Knoblauch',0],['Joghurt',0],['Samurai',0],['Ketchup',0],['Chili-Öl',0]]);
 assert.deepEqual(labels(KOEFTE,['Samurai'],'sosse'),[['Knoblauch',30],['Joghurt',30],['Samurai',0],['Ketchup',30],['Chili-Öl',0]],'1 Soße gratis: the rest at once +0,30 €');
 assert.deepEqual(labels(KOEFTE,['Chili-Öl'],'sosse'),[['Knoblauch',0],['Joghurt',0],['Samurai',0],['Ketchup',0],['Chili-Öl',0]],'Chili-Öl first uses no free sauce');
 assert.deepEqual(labels(KOEFTE,['Chili-Öl','Ketchup','Knoblauch'],'sosse'),[['Knoblauch',30],['Joghurt',30],['Samurai',30],['Ketchup',0],['Chili-Öl',0]]);
 assert.deepEqual(labels(KOEFTE,['Petersilie','Tomate'],'zutaten').map(([,c])=>c),[0,0,0,0,30,30],'the free Zutaten cost nothing, the others +0,30 € from the first');
});

test('tile price, live: Pommes have 2 free sauces; after two the others say +0,30 €, Chili-Öl gratis',()=>{
 assert.deepEqual(labels(POMMES,['Ketchup'],'psosse').map(([,c])=>c),[0,0,0,0,0],'one chosen, one free sauce left');
 assert.deepEqual(labels(POMMES,['Ketchup','Mayo'],'psosse'),[['Ketchup',0],['Mayo',0],['Samurai',30],['Knoblauch',30],['Chili-Öl',0]],'both free sauces used');
 assert.deepEqual(labels(POMMES,['Ketchup','Chili-Öl','Mayo'],'psosse').map(([,c])=>c),[0,0,30,30,0],'Chili-Öl in between changes nothing');
 assert.equal(o.optionSelection(POMMES,['Ketchup','Mayo','Samurai']).chargeCents,30,'the labels say what the rule charges');
});

test('price rule in words: the same wording in the shop and at the Theke, from the data',()=>{
 const euro=c=>`${(c/100).toFixed(2).replace('.',',')} €`;
 const hint=(config,groupId)=>o.optionPriceHint(config.groups.find(x=>x.id===groupId),config.items.filter(i=>i.groupId===groupId),euro);
 assert.equal(hint(KOEFTE,'zutaten'),'Petersilie, Sumak-Zwiebel, Eisbergsalat, Tomate gratis · jede weitere Zutat +0,30 €');
 assert.equal(hint(KOEFTE,'sosse'),'1 Soße gratis · Chili-Öl immer gratis · jede weitere Soße +0,30 €');
 assert.equal(hint(POMMES,'psosse'),'2 Soßen gratis · Chili-Öl immer gratis · jede weitere Soße +0,30 €');
 assert.equal(hint(BROT,'size'),'','a single choice: each tile says its price');
 assert.equal(hint({groups:[g('x','Extras')],items:[it('a','x',100),it('b','x',250)]},'x'),'je Zutat ab +1,00 €','different prices: from the cheapest');
 assert.equal(hint({groups:[g('x','Soße')],items:[it('a','x',0)]},'x'),'','nothing costs extra');
 for(const text of [hint(KOEFTE,'zutaten'),hint(KOEFTE,'sosse'),hint(POMMES,'psosse')])assert.doesNotMatch(text,/0,20|mit Aufpreis|ohne Aufpreis/);
});
