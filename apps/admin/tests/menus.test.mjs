// Menus / combos in the admin (src/menuModel.ts, docs/MENUES.md): the editor's form from saved rows (slots in their
// order with their products), new menus and slots, the checks of save_product_bundle_v1 in German, the exact RPC
// payload, the refusals, the slot rule, the price check, the nominal rate and sold-out products. Mocked RPC client; no
// network. The RPC itself is tested in supabase/tests/product_bundles/03_admin.sql.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const m=await loadModule('../src/menuModel.ts');
const og=await loadModule('../src/optionGroupModel.ts');
const product=(id,name,category_id,cents,tax_rate=7,more={})=>({id,name,description:null,category_id,price_cents:cents,selling_price_gross_cents:null,tax_rate,
 image_url:null,is_available:true,is_sold_out:false,...more});
const PRODUCTS=[product('classic','Köfte Classic','koefte',750),product('chili','Köfte Chili','koefte',800),product('pommes','Pommes','beilagen',350),
 product('reis','Reis','beilagen',300),product('salat','Salat','beilagen',400),product('cola','Cola','drinks',250,19),product('ayran','Ayran','drinks',200),
 product('kaese','Käse','extras',100,19),product('fleisch','Extra Fleisch','extras',300),product('menu','Köfte Menü','menus',1150,7,{description:'Mit Getränk',image_url:'/img/menu.png'}),
 product('mini','Mini Menü','menus',800)];
const MENUS=new Set(['menu','mini']);
const CATEGORIES=[{id:'koefte',name:'Köfte',is_active:true},{id:'menus',name:'Menüs',is_active:true}];
const group=(id,name,sort,more={})=>({id,name,description:null,min_selections:1,max_selections:1,is_required:true,is_active:true,sort_order:sort,free_selection_count:0,
 charge_additional_from_product:true,show_images:true,show_descriptions:false,source_category_id:null,kind:'bundle_slot',...more});
const item=(id,group_id,product,sort,more={})=>({id,group_id,name:product,linked_product_id:product,price_delta_cents:0,price_override_cents:null,max_quantity:1,
 default_selected:false,is_active:true,sort_order:sort,...more});
const GROUPS=[group('g-main','Hauptgericht',30),group('g-side','Beilage',10),group('g-drink','Getränk',20,{source_category_id:'drinks'}),
 group('g-extra','Extras',40,{is_required:false,min_selections:0,max_selections:3}),group('g-other','Andere',1),group('g-opt','Saucen',1,{kind:'options'})];
const ITEMS=[item('i1','g-main','chili',2),item('i2','g-main','classic',1),item('i3','g-side','pommes',1),item('i4','g-side','salat',2,{price_override_cents:100}),
 item('i5','g-drink','cola',1),item('i6','g-drink','ayran',2,{price_override_cents:50}),item('i7','g-extra','fleisch',1,{price_override_cents:300,max_quantity:3}),
 {...item('i8','g-extra',null,2),name:'Serviette'}];
const LINKS=[{group_id:'g-main',product_id:'menu',sort_order:0},{group_id:'g-side',product_id:'menu',sort_order:1},{group_id:'g-drink',product_id:'menu',sort_order:2},
 {group_id:'g-extra',product_id:'menu',sort_order:3},{group_id:'g-opt',product_id:'menu',sort_order:4},{group_id:'g-other',product_id:'mini',sort_order:0}];
const saved=()=>m.menuForm(PRODUCTS.find(p=>p.id==='menu'),GROUPS,ITEMS,LINKS,PRODUCTS);

test('form of a saved menu: its slots in link order (not other menus\' or option groups), products in their order, surcharges as text',()=>{
 const f=saved();
 assert.deepEqual([f.id,f.name,f.description,f.imageUrl,f.price,f.categoryId,f.isAvailable],['menu','Köfte Menü','Mit Getränk','/img/menu.png','11,50','menus',true]);
 assert.deepEqual(f.slots.map(s=>s.name),['Hauptgericht','Beilage','Getränk','Extras']);
 assert.deepEqual(f.slots[0].items.map(i=>i.productId),['classic','chili']);
 assert.deepEqual(f.slots[1].items.map(i=>[i.productId,i.surcharge]),[['pommes',''],['salat','1,00']]);
 assert.deepEqual([f.slots[2].source,f.slots[2].categoryId],['category','drinks']);
 assert.deepEqual([f.slots[3].multiple,f.slots[3].isRequired,f.slots[3].maxSelections],[true,false,3]);
 assert.deepEqual(f.slots[3].items,[{productId:'fleisch',surcharge:'3,00',maxQuantity:3,defaultSelected:false,isActive:true}],'options without a product are not edited');
 assert.equal(f.slots[0].key,'g-main');
});

test('new menu: in the category "Menüs" when there is one, not yet in the shop, with a main dish slot',()=>{
 const f=m.newMenuForm(CATEGORIES);
 assert.deepEqual([f.id,f.categoryId,f.isAvailable,f.slots.length,f.slots[0].name,f.slots[0].isRequired,f.slots[0].maxSelections],[null,'menus',false,1,'Hauptgericht',true,1]);
 assert.equal(m.newMenuForm([CATEGORIES[0]]).categoryId,'','no "Menüs" category');
 const extras=m.newSlotForm(m.SLOT_PRESETS[3]);
 assert.deepEqual([extras.multiple,extras.isRequired,extras.minSelections,extras.maxSelections],[true,false,0,3]);
 assert.notEqual(m.newSlotForm().key,m.newSlotForm().key,'every new slot has its own key');
 assert.deepEqual(m.unusedPresets(f).map(p=>p.name),['Beilage','Getränk','Extras']);
});

test('slots: add (at most ten), move, remove, single choice caps at one; the option list helpers work on a slot',()=>{
 let f=saved();
 assert.deepEqual(m.moveSlot(f,'g-side',-1).slots.map(s=>s.name),['Beilage','Hauptgericht','Getränk','Extras']);
 assert.equal(m.moveSlot(f,'g-main',-1),f,'the first cannot move up');
 assert.deepEqual(m.removeSlot(f,'g-drink').slots.map(s=>s.name),['Hauptgericht','Beilage','Extras']);
 for(let n=0;n<10;n++)f=m.addSlot(f,m.newSlotForm({name:`S${n}`}));
 assert.equal(f.slots.length,m.MAX_SLOTS);
 const single=m.setSlotMultiple({...saved().slots[3],minSelections:2},false);
 assert.deepEqual([single.maxSelections,single.minSelections,single.items[0].maxQuantity],[1,1,1]);
 assert.equal(m.setSlotMultiple(m.newSlotForm(),true).maxSelections,2);
 const slot=og.toggleProduct(og.withCategory({...m.newSlotForm(),categoryId:'koefte'},'beilagen',PRODUCTS),'reis');
 assert.deepEqual(slot.items.map(i=>i.productId),['reis']);
 const cat=og.setSource({...slot,categoryId:'beilagen'},'category',m.slotProducts(PRODUCTS,MENUS));
 assert.deepEqual(cat.items.map(i=>i.productId),['reis','pommes','salat'],'the category\'s products, set ones first');
 assert.deepEqual(og.withCategory({...cat,source:'category'},'menus',m.slotProducts(PRODUCTS,MENUS)).items,[],'menus are never offered in a slot');
 assert.equal(m.updateSlot(saved(),'g-side',s=>({...s,name:'Seite'})).slots[1].name,'Seite');
});

test('checks mirror save_product_bundle_v1',()=>{
 const ok=saved();
 assert.equal(m.menuProblem(ok,PRODUCTS,MENUS),null);
 const p=over=>m.menuProblem({...ok,...over},PRODUCTS,MENUS);
 const s=(index,over)=>m.menuProblem(m.updateSlot(ok,ok.slots[index].key,x=>({...x,...over})),PRODUCTS,MENUS);
 assert.match(p({name:' '}),/Namen/);
 assert.match(p({price:''}),/Menüpreis/);
 assert.match(p({price:'11,5x'}),/Menüpreis/);
 assert.match(p({price:'1000,01'}),/Menüpreis/);
 assert.match(p({imageUrl:'javascript:alert(1)'}),/Bild-URL/);
 assert.match(p({imageUrl:'https://x.test/a b.png'}),/Bild-URL/);
 assert.equal(p({imageUrl:'https://cdn.example/menu.png'}),null);
 assert.match(p({slots:[]}),/mindestens einen Slot/);
 assert.match(p({slots:ok.slots.map(x=>({...x,isActive:false}))}),/aktiv/);
 assert.match(s(1,{name:''}),/^Slot 2: .*Namen/);
 assert.match(s(3,{minSelections:3,maxSelections:2}),/„Extras“: Die Mindestauswahl \(3\) ist größer/);
 assert.match(s(0,{source:'category',categoryId:''}),/Kategorie/);
 assert.match(s(0,{items:[]}),/mindestens ein Produkt/);
 assert.match(s(0,{items:[og.newItem('classic'),og.newItem('classic')]}),/doppelt/);
 assert.match(s(0,{items:[og.newItem('mini')]}),/selbst ein Menü/);
 assert.match(s(1,{items:[{...og.newItem('pommes'),surcharge:'1,2,3'}]}),/Pommes: Bitte gib den Aufpreis/);
 assert.match(s(3,{items:[{...og.newItem('fleisch'),maxQuantity:4}]}),/Mehr als 3×/);
 assert.match(s(0,{items:[{...og.newItem('classic'),isActive:false}]}),/aktiv sein/);
 assert.match(s(3,{items:[{...og.newItem('kaese'),defaultSelected:true},{...og.newItem('fleisch'),defaultSelected:true}],maxSelections:1,multiple:true}),/vorausgewählt/);
 assert.match(s(3,{isRequired:true,minSelections:3,items:[og.newItem('kaese')]}),/niemand 3 auswählen/);
});

test('payload: key for key as the RPC checks it; empty surcharge = included, single choice sends max 1 and once per product',()=>{
 const f=m.updateSlot(saved(),'g-main',s=>({...s,isRequired:true,minSelections:0}));
 const payload=m.menuPayload({...f,description:'  ',imageUrl:' ',categoryId:''});
 assert.deepEqual(Object.keys(payload),['id','name','description','imageUrl','priceCents','categoryId','isAvailable','slots']);
 assert.deepEqual([payload.priceCents,payload.description,payload.imageUrl,payload.categoryId],[1150,null,null,null]);
 assert.deepEqual(payload.slots[0],{id:'g-main',name:'Hauptgericht',description:null,isRequired:true,minSelections:1,maxSelections:1,isActive:true,sourceCategoryId:null,
  items:[{productId:'classic',priceOverrideCents:null,maxQuantity:1,defaultSelected:false,isActive:true},{productId:'chili',priceOverrideCents:null,maxQuantity:1,defaultSelected:false,isActive:true}]});
 assert.equal(payload.slots[1].items[1].priceOverrideCents,100);
 assert.equal(payload.slots[2].sourceCategoryId,'drinks');
 assert.deepEqual([payload.slots[3].maxSelections,payload.slots[3].items[0].maxQuantity],[3,3]);
 assert.equal(m.menuPayload(m.newMenuForm(CATEGORIES)).slots[0].id,null);
});

test('save: one call of the audited RPC as admin_ui; its refusals in German',async()=>{
 const calls=[];
 const db={rpc:async(name,args)=>{calls.push([name,args]);return{data:{savedId:'menu'},error:null}}};
 assert.equal(await m.saveMenu(db,'t1',saved()),'menu');
 assert.deepEqual(calls,[['save_product_bundle_v1',{p_tenant_id:'t1',p_menu:m.menuPayload(saved()),p_source:'admin_ui'}]]);
 const refused=message=>m.saveMenu({rpc:async()=>({data:null,error:{message}})},'t1',saved()).then(()=>'saved',e=>e.message);
 assert.match(await refused('Only owners and admins of an active restaurant may do this'),/Nur Inhaber und Admins/);
 assert.match(await refused('menu in menu'),/kein Menü enthalten/);
 assert.match(await refused('slot minimum not reachable'),/Mindestauswahl/);
 assert.match(await refused('menu not found'),/lade die Seite neu/);
 assert.equal(await refused('something else'),'something else');
});

test('menus may go "Im Shop" (the shop has its menu dialog): a new menu starts unlisted, an existing one keeps its switch; no refusal is translated any more',()=>{
 assert.equal(m.menuPayload({...m.newMenuForm(CATEGORIES),name:'Köfte Menü',price:'11,50'}).isAvailable,false,'switched on when the menu is ready');
 assert.equal(m.menuPayload({...m.newMenuForm(CATEGORIES),name:'Köfte Menü',price:'11,50',isAvailable:true}).isAvailable,true);
 assert.equal(m.menuError({message:'menus not in shop yet'}),'menus not in shop yet','no longer a known refusal');
});

test('the "Im Shop" switch of a menu (Menüs / Combos and Sortiment → Produkte) flips like any product, without "Nur als Option"; "Ausverkauft" stays; other products unchanged',async()=>{
 const s=await loadModule('../src/productStatus.ts');
 const menu={is_available:false,is_sold_out:false};
 assert.deepEqual(s.listingToggle(menu,true),{label:'Nicht im Shop',on:false,title:'Nicht im Shop. Klicken: im Shop listen.',update:{is_available:true}});
 assert.deepEqual(s.listingToggle({...menu,is_available:true},true),{label:'Im Shop',on:true,title:'Im Shop gelistet. Klicken: aus dem Shop nehmen.',update:{is_available:false}});
 assert.deepEqual([s.soldOutToggle(menu).update,s.soldOutToggle(menu).disabled],[{is_sold_out:true},undefined]);
 assert.deepEqual([s.listingToggle(menu).label,s.listingToggle(menu).update],['Nur als Option',{is_available:true}]);
});

test('slot rule, price check, nominal rate',()=>{
 const f=saved();
 assert.deepEqual(f.slots.map(m.slotRule),['Pflicht · 1 wählen','Pflicht · 1 wählen','Pflicht · 1 wählen','Optional · bis zu 3']);
 assert.equal(m.slotRule({isRequired:true,minSelections:1,maxSelections:2,multiple:true}),'Pflicht · 1 bis 2');
 assert.equal(m.slotRule({isRequired:false,minSelections:0,maxSelections:null,multiple:true}),'Optional · beliebig viele');
 // Per slot the lowest surcharge, then the lowest single price: Classic 7,50, Pommes 3,50, Cola 2,50 = 13,50 € vs 11,50 €.
 assert.deepEqual(m.cheapestChoice(f,PRODUCTS),{menuCents:1150,singleCents:1350});
 assert.deepEqual(m.priceCheck(f,PRODUCTS),{tone:'info',text:'Günstigste Wahl: 11,50 € statt einzeln 13,50 €, der Kunde spart 2,00 €.'});
 assert.equal(m.priceCheck({...f,price:'14,00'},PRODUCTS).tone,'warn');
 const soldOut=PRODUCTS.map(p=>p.id==='pommes'?{...p,is_sold_out:true}:p);
 assert.deepEqual(m.cheapestChoice(f,soldOut),{menuCents:1250,singleCents:1400},'Pommes sold out: Salat for 1 € more');
 const gone=PRODUCTS.map(p=>['pommes','salat'].includes(p.id)?{...p,is_sold_out:true}:p);
 assert.equal(m.cheapestChoice(f,gone),null);
 assert.equal(m.priceCheck(f,gone).tone,'warn');
 assert.equal(m.mainDish(f,PRODUCTS).id,'classic');
 assert.equal(m.mainDish({...f,slots:[f.slots[2],...f.slots]},PRODUCTS).id,'cola','the first slot decides');
 assert.equal(m.mainDish({...f,slots:[{...f.slots[0],isActive:false},f.slots[1]]},PRODUCTS).id,'pommes','inactive slots do not count');
});

test('sold out: listed per slot; a required slot without an available product blocks the menu',()=>{
 const f=saved();
 assert.deepEqual(m.soldOutState(f,PRODUCTS),{slots:[],blocked:false});
 const cola=PRODUCTS.map(p=>p.id==='cola'?{...p,is_sold_out:true}:p);
 assert.deepEqual(m.soldOutState(f,cola),{slots:[{name:'Getränk',soldOut:['Cola'],blocked:false}],blocked:false});
 const drinks=PRODUCTS.map(p=>['cola','ayran'].includes(p.id)?{...p,is_sold_out:true}:p);
 assert.deepEqual(m.soldOutState(f,drinks),{slots:[{name:'Getränk',soldOut:['Cola','Ayran'],blocked:true}],blocked:true});
 const extras=PRODUCTS.map(p=>p.id==='fleisch'?{...p,is_sold_out:true}:p);
 assert.deepEqual(m.soldOutState(f,extras),{slots:[{name:'Extras',soldOut:['Extra Fleisch'],blocked:false}],blocked:false},'an optional slot never blocks');
});

test('price modes (set_menu_pricing_v1): read from the bundle row, checked, sent only when changed; the price check and the nominal price follow the mode',async()=>{
 const fixed=saved();
 assert.deepEqual([fixed.pricingMode,fixed.pricingValue],['fixed_plus_surcharges',''],'no row: the fixed price');
 const percent=m.menuForm(PRODUCTS.find(p=>p.id==='menu'),GROUPS,ITEMS,LINKS,PRODUCTS,{pricing_mode:'sum_minus_percent',pricing_percent:'12.50',pricing_amount_cents:null});
 assert.deepEqual([percent.pricingMode,percent.pricingValue],['sum_minus_percent','12,5']);
 const amount=m.menuForm(PRODUCTS.find(p=>p.id==='menu'),GROUPS,ITEMS,LINKS,PRODUCTS,{pricing_mode:'sum_minus_amount',pricing_percent:null,pricing_amount_cents:200});
 assert.deepEqual([amount.pricingMode,amount.pricingValue],['sum_minus_amount','2,00']);
 assert.deepEqual(m.menuPricingPayload(percent),{mode:'sum_minus_percent',percent:12.5,amountCents:null});
 assert.deepEqual(m.menuPricingPayload(amount),{mode:'sum_minus_amount',percent:null,amountCents:200});
 assert.deepEqual(m.menuPricingPayload(fixed),{mode:'fixed_plus_surcharges',percent:null,amountCents:null});
 assert.deepEqual([m.pricingLabel(fixed),m.pricingLabel(percent),m.pricingLabel(amount)],['11,50 €','Summe −12,5 %','Summe −2,00 €']);
 // Checks: a sum mode needs its value, not a menu price.
 assert.equal(m.menuProblem({...percent,price:''},PRODUCTS,MENUS),null);
 assert.match(m.menuProblem({...percent,pricingValue:''},PRODUCTS,MENUS),/Prozent/);
 assert.match(m.menuProblem({...percent,pricingValue:'100,5'},PRODUCTS,MENUS),/Prozent/);
 assert.match(m.menuProblem({...percent,pricingValue:'0'},PRODUCTS,MENUS),/Prozent/);
 assert.match(m.menuProblem({...amount,pricingValue:'abc'},PRODUCTS,MENUS),/Betrag/);
 assert.match(m.menuProblem({...amount,pricingValue:'0,00'},PRODUCTS,MENUS),/Betrag/);
 // Cheapest choice without surcharges: Classic 7,50 + Pommes 3,50 + Ayran 2,00 (its +0,50 does not apply) = 13,00 €, less 12,5 % (1,63 €) or 2,00 €.
 assert.deepEqual(m.cheapestChoice(percent,PRODUCTS),{menuCents:1137,singleCents:1300});
 assert.deepEqual(m.cheapestChoice(amount,PRODUCTS),{menuCents:1100,singleCents:1300});
 assert.equal(m.cheapestChoice({...amount,pricingValue:''},PRODUCTS),null);
 assert.equal(m.menuPayload(percent,PRODUCTS).priceCents,1137,'the nominal price is the cheapest choice');
 assert.equal(m.menuPayload(percent).priceCents,1150,'without products the price as loaded');
 // Saving: the pricing RPC only when the mode changed, after the menu.
 const calls=[];
 const db={rpc:async(name,args)=>{calls.push([name,args]);return{data:name==='save_product_bundle_v1'?{savedId:'menu'}:{},error:null}}};
 assert.equal(await m.saveMenu(db,'t1',percent,PRODUCTS),'menu');
 assert.deepEqual(calls.map(c=>c[0]),['save_product_bundle_v1'],'unchanged mode: no second call');
 calls.length=0;
 await m.saveMenu(db,'t1',{...percent,pricingValue:'10'},PRODUCTS);
 assert.deepEqual(calls[1],['set_menu_pricing_v1',{p_tenant_id:'t1',p_product_id:'menu',p_pricing:{mode:'sum_minus_percent',percent:10,amountCents:null},p_source:'admin_ui'}]);
 calls.length=0;
 await m.saveMenu(db,'t1',{...m.newMenuForm(CATEGORIES),name:'Neu',price:'9,00'});
 assert.deepEqual(calls.map(c=>c[0]),['save_product_bundle_v1'],'a new menu with the fixed price needs no pricing call');
 const failing={rpc:async name=>name==='set_menu_pricing_v1'?{data:null,error:{message:'invalid menu pricing'}}:{data:{savedId:'menu'},error:null}};
 await assert.rejects(m.saveMenu(failing,'t1',{...fixed,pricingMode:'sum_minus_amount',pricingValue:'2,00'},PRODUCTS),/Menü gespeichert, den Preis-Modus aber nicht: Der Preis-Modus passt nicht/);
});
