// Stamp cards in the admin (apps/admin/src/loyaltyModel.ts, loyaltyCostModel.ts, LoyaltyCostPreview.tsx,
// docs/TREUEPROGRAMM.md): the settings model talks to the audited RPCs with exactly the documented payload, validates
// like the database and explains refusals in German; templates for the owner's examples; the cost preview per card and
// the budget of all cards, checked against the scout report's worked tables (3.4) with the same synthetic products; the
// audit trail describes card changes. Mocked RPC client; no network. The RPCs themselves are tested in
// supabase/tests/loyalty.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const M=await loadModule('../src/loyaltyModel.ts');
const C=await loadModule('../src/loyaltyCostModel.ts');
const R=await loadModule('../src/roleModel.ts');
const {CostPreview}=await loadModule('../src/LoyaltyCostPreview.tsx');
const {DEFAULT_SETTINGS}=await loadModule('../src/calculationModel.ts');
const {createElement:h}=await import('react');
const {renderToStaticMarkup}=await import('react-dom/server');

// A card as get_loyalty_cards_v1 returns it (old rules: pieces of named products, no conditions).
const CARD={id:'card-1',name:'Köfte-Karte',description:null,countUnit:'item',stampsRequired:10,rewardProductId:'koefte',rewardChoiceProductIds:[],
 allProducts:false,qualifyingProductIds:['koefte','koefte-menue'],qualifyingCategories:[],orderTypes:null,paymentMethods:null,minOrderCents:null,
 oneOrderPerDay:false,timeFrom:null,timeUntil:null,plannedUnitsPerMonth:null,isActive:true,createdAt:'2026-10-19T10:00:00Z',redeemed:3};
const SETTINGS={plannedRedemptionRate:0.8,costBudgetPercent:2,termsText:null,plannedNetRevenueCents:null};
const client=(answer)=>{const calls=[];return{calls,rpc:async(name,args)=>{calls.push([name,args]);return answer}}};
const ok={...M.newCardForm(),rewardProductId:'koefte',qualifyingProductIds:['koefte']};

test('state: cards, settings and edit right from the RPC; malformed rows are dropped; an old card gets the old rules', () => {
 const s=M.toLoyaltyState({canEdit:true,settings:{plannedRedemptionRate:0.75,costBudgetPercent:1.5,termsText:'AGB',plannedNetRevenueCents:5219665},cards:[CARD,{name:'ohne id'}]});
 assert.equal(s.canEdit,true);
 assert.deepEqual(s.cards,[CARD]);
 assert.deepEqual(s.settings,{plannedRedemptionRate:0.75,costBudgetPercent:1.5,termsText:'AGB',plannedNetRevenueCents:5219665});
 assert.deepEqual(M.toLoyaltyState(null),{cards:[],canEdit:false,settings:SETTINGS},'defaults q = 0,8 and 2 %');
 const {description,countUnit,rewardChoiceProductIds,allProducts,qualifyingCategories,orderTypes,paymentMethods,minOrderCents,oneOrderPerDay,timeFrom,timeUntil,plannedUnitsPerMonth,...old}=CARD;
 assert.deepEqual(M.toLoyaltyState({cards:[old]}).cards,[CARD],'a card without the new keys counts pieces without conditions');
 const v2={...CARD,id:'v2',countUnit:'order',allProducts:true,qualifyingProductIds:[],qualifyingCategories:[{categoryId:'alk',exclude:true}],orderTypes:['delivery'],
  paymentMethods:['cash','paypal'],minOrderCents:1500,oneOrderPerDay:true,timeFrom:'06:00',timeUntil:'11:00',plannedUnitsPerMonth:405,rewardChoiceProductIds:['cola']};
 assert.deepEqual(M.toLoyaltyState({cards:[{...v2,orderTypes:['delivery','eat_in'],paymentMethods:['paypal','cash','card']}]}).cards,[v2],'unknown order types and methods are dropped');
});

test('form: a saved card round-trips through the form; ticked boxes and texts become the payload values', () => {
 const v2={...CARD,countUnit:'order',allProducts:true,qualifyingProductIds:[],qualifyingCategories:[{categoryId:'alk',exclude:true}],orderTypes:['delivery'],
  paymentMethods:['cash'],minOrderCents:1500,oneOrderPerDay:true,timeUntil:'11:00',plannedUnitsPerMonth:405,description:'10 Lieferungen'};
 for(const c of [CARD,v2]){const {createdAt,redeemed,...rest}=c;assert.deepEqual(M.formCard(M.cardForm(c)),rest)}
 const form=M.cardForm(v2);
 assert.deepEqual([form.orderTypes,form.paymentMethods,form.minOrderText,form.plannedUnitsText,form.timeFrom,form.timeUntil],[['delivery'],['cash'],'15,00','405','','11:00']);
 assert.deepEqual(M.cardForm(CARD).orderTypes,['pickup','delivery'],'no restriction = all boxes ticked');
 const all=M.formCard({...ok,orderTypes:['delivery','pickup'],paymentMethods:['paypal','stripe','cash'],minOrderText:'',plannedUnitsText:''});
 assert.deepEqual([all.orderTypes,all.paymentMethods,all.minOrderCents,all.plannedUnitsPerMonth],[null,null,null,null],'all ticked = no restriction');
 const some=M.formCard({...ok,paymentMethods:['paypal','cash'],minOrderText:'15',plannedUnitsText:'1.500',description:'  '});
 assert.deepEqual([some.paymentMethods,some.minOrderCents,some.plannedUnitsPerMonth,some.description],[['cash','paypal'],1500,1500,null]);
 const everything=M.formCard({...ok,allProducts:true,qualifyingProductIds:['koefte'],qualifyingCategories:[{categoryId:'k',exclude:false},{categoryId:'alk',exclude:true}],
  rewardChoiceProductIds:['koefte','cola']});
 assert.deepEqual([everything.qualifyingProductIds,everything.qualifyingCategories,everything.rewardChoiceProductIds],[[],[{categoryId:'alk',exclude:true}],['cola']],
  'all products: no named products or included categories (as the RPC requires); the reward is not its own choice');
});

test('validation mirrors save_loyalty_card_v1', () => {
 assert.equal(M.cardProblem(ok,[]),null);
 assert.match(M.cardProblem({...ok,name:'  '},[]),/Namen/);
 assert.match(M.cardProblem({...ok,description:'x'.repeat(201)},[]),/Beschreibung/);
 assert.match(M.cardProblem({...ok,stampsRequired:1},[]),/zwischen 2 und 100/);
 assert.match(M.cardProblem({...ok,stampsRequired:101},[]),/zwischen 2 und 100/);
 assert.match(M.cardProblem({...ok,stampsRequired:7.5},[]),/zwischen 2 und 100/);
 assert.match(M.cardProblem({...ok,qualifyingProductIds:[]},[]),/mindestens ein Produkt oder eine Kategorie/);
 assert.match(M.cardProblem({...ok,qualifyingProductIds:[],qualifyingCategories:[{categoryId:'alk',exclude:true}]},[]),/mindestens ein Produkt/,'an exclusion alone counts nothing');
 assert.equal(M.cardProblem({...ok,qualifyingProductIds:[],qualifyingCategories:[{categoryId:'k',exclude:false}]},[]),null,'a category is enough');
 assert.equal(M.cardProblem({...ok,qualifyingProductIds:[],allProducts:true},[]),null,'all products is enough');
 assert.match(M.cardProblem({...ok,rewardProductId:''},[]),/Prämie/);
 assert.match(M.cardProblem({...ok,rewardChoiceProductIds:Array.from({length:21},(_,i)=>`p${i}`)},[]),/20 weitere/);
 assert.match(M.cardProblem({...ok,orderTypes:[]},[]),/Bestellart/);
 assert.match(M.cardProblem({...ok,paymentMethods:[]},[]),/Zahlart/);
 for(const minOrderText of ['abc','15,555','1000,01','-1'])assert.match(M.cardProblem({...ok,minOrderText},[]),/Mindestwarenwert/,minOrderText);
 assert.equal(M.cardProblem({...ok,minOrderText:'1000,00'},[]),null);
 assert.match(M.cardProblem({...ok,timeUntil:'9:00'},[]),/HH:MM/);
 assert.match(M.cardProblem({...ok,timeFrom:'11:00',timeUntil:'11:00'},[]),/vor „bis“/);
 assert.equal(M.cardProblem({...ok,timeFrom:'06:00',timeUntil:'11:00'},[]),null);
 for(const plannedUnitsText of ['1,5','-3','zehn','1000001','900.0','900.5','90.0'])assert.match(M.cardProblem({...ok,plannedUnitsText},[]),/Planwert/,plannedUnitsText);
 assert.equal(M.cardProblem({...ok,plannedUnitsText:'0'},[]),null);
 assert.equal(M.parseCount('1.500'),1500);
 assert.equal(M.parseCount('900'),900);
 for(const text of ['900.0','900.5','90.0','1.50','1.0000'])assert.ok(Number.isNaN(M.parseCount(text)),text);
 const ten=Array.from({length:10},(_,i)=>({...CARD,id:`c${i}`}));
 assert.equal(M.cardProblem(ok,ten.slice(0,9)),null,'a tenth active card is allowed');
 assert.match(M.cardProblem(ok,ten),/Höchstens 10 Karten/);
 assert.equal(M.cardProblem({...ok,isActive:false},ten),null,'a disabled card does not count');
 assert.equal(M.cardProblem({...M.cardForm(ten[0]),name:'neu'},ten),null,'editing an active card keeps its own slot');
});

test('save sends the documented payload from the admin UI and returns the new state', async () => {
 const db=client({data:{canEdit:true,cards:[CARD],savedId:'card-1'},error:null});
 const state=await M.saveLoyaltyCard(db,'tenant-1',{...M.cardForm(CARD),name:' Köfte-Karte '});
 assert.deepEqual(db.calls,[['save_loyalty_card_v1',{p_tenant_id:'tenant-1',p_source:'admin_ui',p_card:{id:'card-1',name:'Köfte-Karte',description:null,countUnit:'item',
  stampsRequired:10,rewardProductId:'koefte',rewardChoiceProductIds:[],allProducts:false,qualifyingProductIds:['koefte','koefte-menue'],qualifyingCategories:[],
  orderTypes:null,paymentMethods:null,minOrderCents:null,oneOrderPerDay:false,timeFrom:null,timeUntil:null,plannedUnitsPerMonth:null,isActive:true}}]]);
 assert.deepEqual(state.cards,[CARD]);
 const created=client({data:{canEdit:true,cards:[]},error:null});
 await M.saveLoyaltyCard(created,'tenant-1',{...M.templateForm('morning'),rewardProductId:'latte',qualifyingProductIds:['latte'],plannedUnitsText:'120'});
 assert.deepEqual(created.calls[0][1].p_card,{id:null,name:'Latte vor 11',description:'5× Latte vor 11 Uhr, 1× Latte gratis',countUnit:'item',stampsRequired:5,
  rewardProductId:'latte',rewardChoiceProductIds:[],allProducts:false,qualifyingProductIds:['latte'],qualifyingCategories:[],orderTypes:null,paymentMethods:null,
  minOrderCents:null,oneOrderPerDay:false,timeFrom:null,timeUntil:'11:00',plannedUnitsPerMonth:120,isActive:true},'a new card is sent without id, with every key');
});

test('templates: the owner\'s examples K1-K5 and "Latte vor 11", with rules but without products, so none brings alcohol', () => {
 assert.deepEqual(M.CARD_TEMPLATES.map(t=>t.key),['product','drinks','webshop','delivery','cash','morning']);
 const card=key=>M.formCard(M.templateForm(key));
 const rule=key=>{const c=card(key);return[c.countUnit,c.stampsRequired,c.allProducts,c.orderTypes,c.paymentMethods,c.minOrderCents,c.oneOrderPerDay,c.timeFrom,c.timeUntil]};
 assert.deepEqual(rule('product'),['item',10,false,null,null,null,false,null,null],'K1 10 Köfte');
 assert.deepEqual(rule('drinks'),['item',25,false,null,null,null,false,null,null],'K2 25 Getränke');
 assert.deepEqual(rule('webshop'),['order',10,true,null,null,1500,true,null,null],'K3 10 Webshop-Bestellungen ab 15 €, 1 pro Tag');
 assert.deepEqual(rule('delivery'),['order',10,true,['delivery'],null,1500,true,null,null],'K4 10 Lieferungen ab 15 €, 1 pro Tag');
 assert.deepEqual(rule('cash'),['order',20,true,null,['cash'],1500,true,null,null],'K5 20× bar ab 15 €, 1 pro Tag');
 assert.deepEqual(rule('morning'),['item',5,false,null,null,null,false,null,'11:00'],'Latte vor 11: 5× → 1 Latte gratis');
 for(const t of M.CARD_TEMPLATES){
  const c=card(t.key);
  assert.deepEqual([c.qualifyingProductIds,c.qualifyingCategories,c.rewardProductId,c.rewardChoiceProductIds,c.plannedUnitsPerMonth],[[],[],'',[],null],`${t.key} picks nothing`);
  assert.doesNotMatch(`${t.label} ${t.form.name} ${t.form.description}`,/bier|wein|sekt|schnaps|rak[iı]|alkohol(?!frei)/i,`${t.key} names no alcohol`);
  const chosen={...M.templateForm(t.key),rewardProductId:'p',qualifyingProductIds:c.allProducts?[]:['p']};
  assert.equal(M.cardProblem(chosen,[]),null,`${t.key} is valid once products are chosen`);
 }
 assert.deepEqual(M.templateForm('nope'),M.newCardForm());
});

// Two catalogue products share the name "Köfte Classic" (two sizes); both earn stamps, the cheaper one is the reward.
const CLASSIC=[
 {id:'small',name:'Köfte Classic',is_available:true,price_cents:750,selling_price_gross_cents:null,categories:{name:'Brot'}},
 {id:'large',name:'Köfte Classic',is_available:true,price_cents:900,selling_price_gross_cents:1050,categories:{name:'Brot'}},
 {id:'cola',name:'Cola',is_available:false,price_cents:250,selling_price_gross_cents:null,categories:null}];

test('rule: a product name shared by two products is told apart by price and each label appears once', () => {
 assert.equal(M.cardRuleText({stampsRequired:10,qualifyingProductIds:['small','large'],rewardProductId:'small'},CLASSIC),
  '10× Köfte Classic (7,50 €), Köfte Classic (10,50 €) = 1× Köfte Classic (7,50 €) gratis');
 assert.equal(M.cardRuleText({stampsRequired:5,qualifyingProductIds:['small','cola'],rewardProductId:'cola'},CLASSIC),'5× Köfte Classic, Cola = 1× Cola gratis');
 assert.equal(M.cardRuleText({stampsRequired:5,qualifyingProductIds:['small','gone'],rewardProductId:'gone'},CLASSIC),'5× Köfte Classic, Unbekanntes Produkt = 1× Unbekanntes Produkt gratis');
 const lower=[...CLASSIC,{id:'lower',name:'Köfte classic',is_available:true,price_cents:750,selling_price_gross_cents:null,categories:{name:'Brot'}}];
 assert.equal(M.cardRuleText({stampsRequired:5,qualifyingProductIds:['small','lower'],rewardProductId:'lower'},lower),'5× Köfte Classic, Köfte classic = 1× Köfte classic gratis');
});

test('rule: count unit, categories, exclusions, conditions, time window and rewards to choose from', () => {
 const latte=[{id:'latte',name:'Latte',is_available:true,price_cents:350,selling_price_gross_cents:null,categories:{name:'Kaffee'}},...CLASSIC];
 const cats=[{id:'drinks',name:'Getränke',parent_id:null},{id:'alk',name:'Alkohol',parent_id:'drinks'}];
 assert.equal(M.cardRuleText(M.formCard({...M.templateForm('morning'),rewardProductId:'latte',qualifyingProductIds:['latte']}),latte),'5× Latte (vor 11:00 Uhr) = 1× Latte gratis');
 assert.equal(M.cardRuleText(M.formCard({...M.templateForm('delivery'),rewardProductId:'small'}),latte),'10 Bestellungen (nur Lieferung, ab 15,00 €, höchstens 1 pro Tag) = 1× Köfte Classic gratis');
 assert.equal(M.cardRuleText(M.formCard({...M.templateForm('webshop'),rewardProductId:'cola',rewardChoiceProductIds:['latte'],qualifyingCategories:[{categoryId:'alk',exclude:true}]}),latte,cats),
  '10 Bestellungen mit alle Produkte ohne Alkohol (ab 15,00 €, höchstens 1 pro Tag) = 1× Cola oder Latte gratis');
 assert.equal(M.cardRuleText({...CARD,qualifyingProductIds:['small'],qualifyingCategories:[{categoryId:'drinks',exclude:false},{categoryId:'alk',exclude:true}],
  paymentMethods:['cash','stripe'],timeFrom:'11:00',timeUntil:'14:00',rewardProductId:'cola'},latte,cats),
  '10× Köfte Classic, Getränke ohne Alkohol (nur bar oder Karte online (Stripe), 11:00–14:00 Uhr) = 1× Cola gratis');
 assert.equal(M.timeWindowText('06:00',null),'ab 06:00 Uhr');
 assert.equal(M.timeWindowText(null,null),null);
});

test('refusals are explained in German', async () => {
 for(const[code,pattern]of[['42501',/Nur Inhaber und Admins/],['23514',/Höchstens 10/],['P0002',/gibt es nicht mehr/],['22023',/ungültig/]]){
  await assert.rejects(M.saveLoyaltyCard(client({data:null,error:{code}}),'t',M.newCardForm()),pattern);
 }
 assert.equal(await M.loadLoyaltyCards(client({data:null,error:{code:'42501'}}),'t'),null);
 const db=client({data:{canEdit:false,cards:[CARD]},error:null});
 assert.equal((await M.loadLoyaltyCards(db,'tenant-1')).canEdit,false);
 assert.deepEqual(db.calls,[['get_loyalty_cards_v1',{p_tenant_id:'tenant-1'}]]);
});

test('settings: q, budget and planned net sales parse German input; the terms stay as they are', async () => {
 assert.deepEqual(M.settingsForm({...SETTINGS,plannedNetRevenueCents:5219665}),{rateText:'0,8',budgetText:'2',revenueText:'52.196,65'});
 assert.deepEqual(M.settingsForm(SETTINGS).revenueText,'');
 for(const [text,cents] of [['52.196,65',5219665],['52196,65',5219665],['52196.65',5219665],['52196',5219600],['1.000.000',100000000],['',null],[' 52.196,65 € ',5219665]])
  assert.equal(M.parseRevenue(text),cents,text);
 for(const text of ['52,196.65','abc','1.00.000','52196,655'])assert.ok(Number.isNaN(M.parseRevenue(text)),text);
 const current={...SETTINGS,termsText:'Teilnahme ab 16 Jahren.'};
 assert.deepEqual(M.settingsPayload({rateText:'0,75',budgetText:'1,5',revenueText:'52.196,65'},current),
  {ok:true,payload:{plannedRedemptionRate:0.75,costBudgetPercent:1.5,termsText:'Teilnahme ab 16 Jahren.',plannedNetRevenueCents:5219665}});
 assert.equal(M.settingsPayload({rateText:'1',budgetText:'0',revenueText:''},current).payload.plannedNetRevenueCents,null);
 for(const [form,pattern] of [[{rateText:'0,05',budgetText:'2',revenueText:''},/Einlösequote/],[{rateText:'1,01',budgetText:'2',revenueText:''},/Einlösequote/],
  [{rateText:'0,805',budgetText:'2',revenueText:''},/Einlösequote/],[{rateText:'0,8',budgetText:'20,01',revenueText:''},/Kostenbudget/],
  [{rateText:'0,8',budgetText:'-1',revenueText:''},/Kostenbudget/],[{rateText:'0,8',budgetText:'2',revenueText:'10.000.000,01'},/Netto-Umsatz/],
  [{rateText:'0,8',budgetText:'2',revenueText:'0'},/größer als 0/],[{rateText:'0,8',budgetText:'2',revenueText:'0,00'},/größer als 0/]])
  assert.match(M.settingsPayload(form,current).error,pattern,JSON.stringify(form));
 const db=client({data:{canEdit:true,cards:[],settings:{plannedRedemptionRate:0.75,costBudgetPercent:1.5,termsText:'Teilnahme ab 16 Jahren.',plannedNetRevenueCents:5219665}},error:null});
 const state=await M.saveLoyaltySettings(db,'tenant-1',M.settingsPayload({rateText:'0,75',budgetText:'1,5',revenueText:'52.196,65'},current).payload);
 assert.deepEqual(db.calls,[['save_loyalty_settings_v1',{p_tenant_id:'tenant-1',p_source:'admin_ui',
  p_settings:{plannedRedemptionRate:0.75,costBudgetPercent:1.5,termsText:'Teilnahme ab 16 Jahren.',plannedNetRevenueCents:5219665}}]]);
 assert.equal(state.settings.plannedNetRevenueCents,5219665);
 await assert.rejects(M.saveLoyaltySettings(client({data:null,error:{code:'22023'}}),'t',{}),/Ungültige Werte/);
});

test('audit trail describes created and changed cards', () => {
 const base={id:'e',created_at:'2026-10-19T10:00:00Z',actor_role:'owner',source:'ai',target:'card-1'};
 assert.equal(R.describeAuditEvent({...base,action:'loyalty_card.created',previous:null,next:{name:'Köfte-Karte'}}),'Stempelkarte „Köfte-Karte“ angelegt (Inhaber via KI)');
 assert.equal(R.describeAuditEvent({...base,action:'loyalty_card.updated',previous:{name:'Alt'},next:{name:'Neu'}}),'Stempelkarte „Neu“ geändert (Inhaber via KI)');
});

test('pickers: name, category and price, so same-named products differ', () => {
 assert.deepEqual(CLASSIC.map(M.productPickerLabel),['Köfte Classic · Brot · 7,50 €','Köfte Classic · Brot · 10,50 €','Cola · 2,50 € (nicht verfügbar)']);
});

// The scout report's synthetic products (3.3) with their variable costs; Menü XXL is a menu of Teller XXL, Pommes and
// Getränk 0,5 l at a fixed 16,90 € (net 15,55 €, cost 5,60 € + 0,60 €).
const product=(id,name,gross,tax_rate,category_id,more={})=>({id,name,category_id,price_cents:gross,selling_price_gross_cents:gross,tax_rate,sort_order:0,
 purchase_price_net_cents:null,food_cost_net_cents:null,packaging_cost_net_cents:null,...more});
const slot=(id,name,sort_order)=>({id,name,description:null,min_selections:1,max_selections:1,is_required:true,is_active:true,sort_order,free_selection_count:0,
 charge_additional_from_product:true,show_images:true,show_descriptions:false,source_category_id:null,kind:'bundle_slot'});
const item=(id,group_id,linked_product_id)=>({id,group_id,name:linked_product_id,linked_product_id,price_delta_cents:0,price_override_cents:null,
 max_quantity:1,default_selected:false,is_active:true,sort_order:1});
const INPUT={
 products:[
  product('brot','Köfte im Brot',750,7,'koefte',{food_cost_net_cents:220,packaging_cost_net_cents:20}),
  product('teller','Köfte-Teller',1290,7,'koefte-teller',{food_cost_net_cents:380,packaging_cost_net_cents:45}),
  product('pommes','Pommes',350,7,'beilagen',{food_cost_net_cents:60,packaging_cost_net_cents:15}),
  product('soft','Softdrink 0,33 l',250,19,'softdrinks',{purchase_price_net_cents:70}),
  product('bier','Bier 0,5 l',390,19,'alkohol',{purchase_price_net_cents:120}),
  product('xxl','Menü XXL',1690,7,'menues'),
  product('tellerxxl','Teller XXL',1450,7,'menues',{food_cost_net_cents:410,packaging_cost_net_cents:45}),
  product('drink05','Getränk 0,5 l',320,19,'softdrinks',{purchase_price_net_cents:90}),
  product('spiess','Spießbraten',1390,7,'hauptgerichte',{food_cost_net_cents:460,packaging_cost_net_cents:40}),
  product('neu','Neues Produkt',500,7,'hauptgerichte'),
 ],
 menus:[{product_id:'xxl',pricing_mode:'fixed_plus_surcharges',pricing_percent:null,pricing_amount_cents:null}],
 slots:[slot('s-main','Hauptgericht',1),slot('s-side','Beilage',2),slot('s-drink','Getränk',3)],
 slotLinks:[{group_id:'s-main',product_id:'xxl',sort_order:0},{group_id:'s-side',product_id:'xxl',sort_order:1},{group_id:'s-drink',product_id:'xxl',sort_order:2}],
 slotItems:[item('i-teller','s-main','tellerxxl'),item('i-pommes','s-side','pommes'),item('i-drink','s-drink','drink05')],
 settings:DEFAULT_SETTINGS,
};
const CATEGORIES=[{id:'koefte',name:'Köfte',parent_id:null},{id:'koefte-teller',name:'Teller',parent_id:'koefte'},{id:'getraenke',name:'Getränke',parent_id:null},
 {id:'softdrinks',name:'Alkoholfrei',parent_id:'getraenke'},{id:'alkohol',name:'Alkohol',parent_id:'getraenke'},{id:'beilagen',name:'Beilagen',parent_id:null},
 {id:'menues',name:'Menüs',parent_id:null},{id:'hauptgerichte',name:'Hauptgerichte',parent_id:null}];
const ROWS=C.costRows(INPUT);
// K1-K5 of the report (2.9) with the planned counted units per month of 3.4 (750 registered website orders).
const costCard=(id,key,over)=>({...M.formCard(M.templateForm(key)),id,...over});
const K={
 K1:costCard('K1','product',{qualifyingCategories:[{categoryId:'koefte',exclude:false}],rewardProductId:'brot',plannedUnitsPerMonth:900}),
 K2:costCard('K2','drinks',{qualifyingCategories:[{categoryId:'softdrinks',exclude:false}],rewardProductId:'xxl',plannedUnitsPerMonth:600}),
 K3:costCard('K3','webshop',{rewardProductId:'soft',plannedUnitsPerMonth:675}),
 K4:costCard('K4','delivery',{rewardProductId:'xxl',plannedUnitsPerMonth:405}),
 K5:costCard('K5','cash',{rewardProductId:'spiess',plannedUnitsPerMonth:270}),
};
const round=(n,d=2)=>Math.round(n*10**d)/10**d;

test('cost preview: reward at its variable cost, cost per counted unit and per month match the report (3.4)', () => {
 // [reward cost, reward net price, % of the reward's net price, ct per counted unit at q = 1, rewards per month at q = 0,8, month at q = 0,6 / 0,8 / 1,0]
 const table={K1:[240,701,34,24.0,72.0,129.60,172.80,216.00],K2:[620,1555,40,24.8,19.2,89.28,119.04,148.80],K3:[70,210,33,7.0,54.0,28.35,37.80,47.25],
  K4:[620,1555,40,62.0,32.4,150.66,200.88,251.10],K5:[500,1299,38,25.0,10.8,40.50,54.00,67.50]};
 for(const [key,[c,net,share,unit,rewards,m06,m08,m10]] of Object.entries(table)){
  const at=q=>C.cardCost(K[key],ROWS,CATEGORIES,q);
  const cost=at(0.8);
  assert.deepEqual([cost.rewardCostCents,cost.rewardNetCents,Math.round(cost.rewardSharePercent),round(cost.perUnitFullCents,1),round(cost.rewardsPerMonth,1)],[c,net,share,unit,rewards],key);
  assert.deepEqual([at(0.6).monthCents,cost.monthCents,at(1).monthCents].map(x=>round(x/100)),[m06,m08,m10],`${key} month`);
  assert.equal(round(cost.monthFullCents/100),m10,`${key} month at q = 1`);
 }
 const sum=q=>round(Object.values(K).reduce((s,k)=>s+C.cardCost(k,ROWS,CATEGORIES,q).monthCents,0)/100);
 assert.deepEqual([sum(0.6),sum(0.8),sum(1)],[438.39,584.52,730.65],'Summe');
});

test('cost preview: shares of the counted products (2.6: 24,8 ct per drink, at q = 0,8 19,8 ct = 9,4 % of its net price)', () => {
 const k2=C.cardCost(K.K2,ROWS,CATEGORIES,0.8);
 assert.deepEqual([round(k2.perUnitFullCents,1),round(k2.perUnitCents,1)],[24.8,19.8]);
 assert.deepEqual(C.countedProductIds(K.K2,ROWS,CATEGORIES).sort(),['drink05','soft'],'the soft drinks category, not the beer');
 assert.equal(round(k2.unitSharePercent.max,1),9.4,'the cheapest drink (2,10 € net) carries the highest share');
 assert.equal(round(k2.unitSharePercent.min,1),7.4,'Getränk 0,5 l (2,69 € net)');
 // K1 counts Köfte im Brot and the Köfte-Teller of the subcategory: 19,2 ct is 2,7 % of 7,01 € and 1,6 % of 12,06 €.
 const k1=C.cardCost(K.K1,ROWS,CATEGORIES,0.8);
 assert.deepEqual(C.countedProductIds(K.K1,ROWS,CATEGORIES).sort(),['brot','teller']);
 assert.deepEqual([round(k1.unitSharePercent.min,1),round(k1.unitSharePercent.max,1)],[1.6,2.7]);
 // Order cards: the cost of a counted order against the minimum goods value; no product share.
 const k4=C.cardCost(K.K4,ROWS,CATEGORIES,0.8);
 assert.deepEqual([k4.unitSharePercent,round(k4.minOrderSharePercent,2)],[null,3.31],'49,6 ct of 15,00 €');
 assert.equal(C.cardCost({...K.K4,minOrderCents:null},ROWS,CATEGORIES,0.8).minOrderSharePercent,null);
 // An excluded subcategory wins over its included parent and over "all products".
 assert.deepEqual(C.countedProductIds({allProducts:false,qualifyingProductIds:['brot'],qualifyingCategories:[{categoryId:'getraenke',exclude:false},{categoryId:'alkohol',exclude:true}]},ROWS,CATEGORIES).sort(),['brot','drink05','soft']);
 assert.ok(!C.countedProductIds({allProducts:true,qualifyingProductIds:[],qualifyingCategories:[{categoryId:'alkohol',exclude:true}]},ROWS,CATEGORIES).includes('bier'));
 assert.deepEqual(C.countedProductIds({allProducts:false,qualifyingProductIds:['bier'],qualifyingCategories:[{categoryId:'alkohol',exclude:true}]},ROWS,CATEGORIES),[],'exclusion wins over a named product');
});

test('cost preview: the dearest reward to choose from, missing costs, no plan', () => {
 const choice=C.cardCost({...K.K3,rewardChoiceProductIds:['drink05','pommes']},ROWS,CATEGORIES,0.8);
 assert.deepEqual([choice.rewardProductId,choice.rewardCostCents],['drink05',90],'Getränk 0,5 l costs more than the soft drink and the fries');
 const missing=C.cardCost({...K.K3,rewardChoiceProductIds:['neu']},ROWS,CATEGORIES,0.8);
 assert.deepEqual([missing.rewardCostCents,missing.perUnitCents,missing.monthCents,missing.missing],[null,null,null,['Neues Produkt']]);
 assert.match(C.costLines(K.K3,missing,0.8)[0],/Wareneinsatz fehlt bei Neues Produkt/);
 assert.deepEqual(C.costLines({...K.K3,rewardProductId:''},C.cardCost({...K.K3,rewardProductId:''},ROWS,CATEGORIES,0.8),0.8),['Kostenvorschau: erst die Prämie wählen.']);
 const unplanned=C.cardCost({...K.K1,plannedUnitsPerMonth:null},ROWS,CATEGORIES,0.8);
 assert.deepEqual([round(unplanned.perUnitCents,1),unplanned.monthCents],[19.2,null]);
 assert.match(C.costLines(K.K1,unplanned,0.8)[2],/Planwert/);
 // Emptying the stamps field sets 0; stamps outside 2..100 must not crash the live preview.
 for(const stampsRequired of [0,1,101]){
  const bad={...K.K1,stampsRequired};
  const cost=C.cardCost(bad,ROWS,CATEGORIES,0.8);
  assert.deepEqual([cost.rewardCostCents,cost.perUnitFullCents,cost.perUnitCents],[240,null,null],String(stampsRequired));
  assert.deepEqual(C.costLines(bad,cost,0.8),['Kostenvorschau: bitte eine Anzahl zwischen 2 und 100 eingeben.']);
 }
});

test('cost preview: the sentences of the form', () => {
 assert.deepEqual(C.costLines(K.K2,C.cardCost(K.K2,ROWS,CATEGORIES,0.8),0.8),[
  'Prämie zu variablen Kosten: 6,20 €, das sind 39,9 % ihres Netto-Preises von 15,55 €.',
  'Kosten je gezähltem Stück: 24,8 ct (bei q = 0,80: 19,8 ct), das sind 7,4 bis 9,4 % vom Netto-Preis des gezählten Produkts.',
  'Pro Monat bei 600 Stück: 19,2 Prämien, 119,04 € (q = 1: 148,80 €).']);
 assert.deepEqual(C.costLines(K.K4,C.cardCost(K.K4,ROWS,CATEGORIES,0.8),0.8).slice(1),[
  'Kosten je gezählter Bestellung: 62,0 ct (bei q = 0,80: 49,6 ct), höchstens 3,3 % einer Bestellung ab 15,00 € (brutto).',
  'Pro Monat bei 405 Bestellungen: 32,4 Prämien, 200,88 € (q = 1: 251,10 €).']);
 assert.match(C.costLines({...K.K3,rewardChoiceProductIds:['drink05']},C.cardCost({...K.K3,rewardChoiceProductIds:['drink05']},ROWS,CATEGORIES,0.8),0.8)[0],/die teuerste Prämie zur Wahl/);
});

test('budget: all active cards against the planned net sales (3.5: 584,52 € = 1,12 % of 52.196,65 €) and the warning', () => {
 const s={...SETTINGS,plannedNetRevenueCents:5219665};
 const within=C.budget(Object.values(K),ROWS,CATEGORIES,s);
 assert.deepEqual([round(within.monthCents/100),within.cards,within.withoutPlan,round(within.sharePercent),within.overBudget],[584.52,5,[],1.12,false]);
 assert.equal(C.budgetLines(within).warning,null);
 const over=C.budget(Object.values(K),ROWS,CATEGORIES,{...s,costBudgetPercent:1});
 assert.equal(over.overBudget,true);
 assert.match(C.budgetLines(over).warning,/Über dem Budget: Die Treuekosten liegen bei 1,1 % vom Netto-Umsatz, erlaubt sind 1,0 %\. Nötiger Aufschlag etwa 1,1 % auf alle Netto-Preise/);
 // Without the planned net sales there is no share; cards without a plan or cost are named, inactive cards ignored.
 const open=C.budget([K.K1,{...K.K2,plannedUnitsPerMonth:null},{...K.K3,rewardProductId:'neu'},{...K.K4,isActive:false}],ROWS,CATEGORIES,SETTINGS);
 assert.deepEqual([round(open.monthCents/100),open.cards,open.withoutPlan,open.sharePercent,open.overBudget],[172.80,1,['Getränke-Karte','Webshop-Karte'],null,false]);
 assert.equal(C.budgetHint(open),'Budget 2,0 % · Umsatz fehlt · ohne Planwert oder Kosten: Getränke-Karte, Webshop-Karte');
 assert.equal(C.budgetHint(within),'1,1 % vom Netto-Umsatz · Budget 2,0 %');
 assert.deepEqual(C.budgetLines(open).lines,['Alle aktiven Karten zusammen: 172,80 € je Monat (1 Karte mit Planwert).',
  'Ohne Planwert oder Kosten nicht eingerechnet: Getränke-Karte, Webshop-Karte.','Für die Budget-Prüfung den Netto-Umsatz je Monat eintragen.']);
 // q from the settings: at q = 1 the same cards cost 730,65 € (1,40 %).
 assert.equal(round(C.budget(Object.values(K),ROWS,CATEGORIES,{...s,plannedRedemptionRate:1}).sharePercent),1.4);
 // Planned net sales of 0 is not a share (no division by zero); settings refuse saving 0.
 const zeroRevenue=C.budget(Object.values(K),ROWS,CATEGORIES,{...SETTINGS,plannedNetRevenueCents:0});
 assert.deepEqual([round(zeroRevenue.monthCents/100),zeroRevenue.sharePercent,zeroRevenue.overBudget],[584.52,null,false]);
});

test('budget while editing: the form replaces its saved card, a new card is added, a card switched off drops out', () => {
 const saved=[K.K1,K.K2];
 assert.deepEqual(C.cardsAfterSave(saved,{...K.K2,plannedUnitsPerMonth:1200}).map(c=>[c.id,c.plannedUnitsPerMonth]),[['K1',900],['K2',1200]]);
 assert.deepEqual(C.cardsAfterSave(saved,{...K.K3,id:null}).map(c=>c.id),['K1','K2',null]);
 assert.deepEqual(C.cardsAfterSave(saved,{...K.K1,isActive:false}).map(c=>c.id),['K2']);
 assert.deepEqual(C.cardsAfterSave([...saved,{...K.K5,isActive:false}],null).map(c=>c.id),['K1','K2']);
});

test('the preview as rendered: per card, the total and the budget warning', () => {
 const html=s=>renderToStaticMarkup(h(CostPreview,{card:K.K4,activeCards:Object.values(K),rows:ROWS,categories:CATEGORIES,settings:s}));
 const within=html({...SETTINGS,plannedNetRevenueCents:5219665});
 assert.match(within,/Kostenvorschau/);
 assert.match(within,/Kosten je gezählter Bestellung: 62,0 ct/);
 assert.match(within,/Alle aktiven Karten zusammen: 584,52 € je Monat \(5 Karten mit Planwert\), das sind 1,1 % vom geplanten Netto-Umsatz \(Budget 2,0 %\)\./);
 assert.doesNotMatch(within,/Über dem Budget/);
 assert.match(html({...SETTINGS,plannedNetRevenueCents:5219665,costBudgetPercent:1}),/notice-warn[^>]*>.*Über dem Budget/);
});

test('legal review reminder: only in the admin; it names the drafts the shop shows (terms only without own terms)', () => {
 const draft=M.loyaltyDraftNotice({termsText:null});
 assert.match(draft,/^ENTWURF – vor dem Livegang rechtlich prüfen lassen\./);
 assert.match(draft,/die Teilnahmebedingungen und den Datenschutzabschnitt als Entwurf/);
 const own=M.loyaltyDraftNotice({termsText:'Eigene Bedingungen'});
 assert.match(own,/den Datenschutzabschnitt als Entwurf/);
 assert.doesNotMatch(own,/Teilnahmebedingungen/);
});
