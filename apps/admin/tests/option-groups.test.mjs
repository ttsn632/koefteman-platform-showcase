// Option groups in the admin (src/optionGroupModel.ts, docs/OPTION_RULES.md): the editor's form from saved rows, single
// and multiple choice, category as source, the checks of save_option_group_v1 in German, the exact RPC payload, the
// refusals and the list text. Mocked RPC client; no network. The RPC itself is tested in supabase/tests/option_groups.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const m=await loadModule('../src/optionGroupModel.ts');
const product=(id,name,category_id,cents,is_available=true)=>({id,name,category_id,price_cents:cents,selling_price_gross_cents:null,image_url:null,is_available});
const PRODUCTS=[product('ketchup','Ketchup','saucen',50,false),product('trueffel','Trüffel-Mayo','saucen',200),product('knoblauch','Knoblauch','saucen',50),
 product('cola','Cola','drinks',250),product('ayran','Ayran','drinks',200),product('koefte','Köfte im Brot','koefte',750)];
const ROW={id:'g1',name:'Saucen',description:null,min_selections:0,max_selections:2,is_required:false,is_active:true,sort_order:0,free_selection_count:1,
 charge_additional_from_product:true,show_images:false,show_descriptions:true,source_category_id:null};
const ITEM=(id,product,sort,more={})=>({id,group_id:'g1',name:product,linked_product_id:product,price_delta_cents:0,price_override_cents:null,max_quantity:1,default_selected:false,is_active:true,sort_order:sort,...more});
const ITEMS=[ITEM('i2','trueffel',2,{price_override_cents:150}),ITEM('i1','ketchup',1,{default_selected:true}),{...ITEM('i3',null,3),name:'Extra scharf'},ITEM('x','cola',0,{group_id:'g2'})];

test('form of a saved group: product options in their order, surcharge as text, products it is offered with',()=>{
 const f=m.groupForm(ROW,ITEMS,[{group_id:'g1',product_id:'koefte',show_in_menus:true},{group_id:'g1',product_id:'toast',show_in_menus:false},
  {group_id:'g2',product_id:'cola',show_in_menus:true}],PRODUCTS);
 assert.equal(f.multiple,true);
 assert.equal(f.source,'products');
 assert.equal(f.categoryId,'saucen','the category of the first option');
 assert.deepEqual(f.items,[{productId:'ketchup',surcharge:'',maxQuantity:1,defaultSelected:true,isActive:true},{productId:'trueffel',surcharge:'1,50',maxQuantity:1,defaultSelected:false,isActive:true}],
  'options without a product are not edited here');
 assert.deepEqual(f.productIds,['koefte','toast']);
 assert.deepEqual(f.menuProductIds,['koefte'],'the Toast shows the group only when bought on its own');
 assert.equal(m.groupForm({...ROW,max_selections:1,source_category_id:'drinks'},[],[],PRODUCTS).multiple,false);
 assert.equal(m.groupForm({...ROW,source_category_id:'drinks'},[],[],PRODUCTS).source,'category');
});

test('single choice caps everything at one; category as source lists the category\'s products and keeps settings',()=>{
 let f={...m.newGroupForm(),multiple:true,maxSelections:4,minSelections:2,freeSelectionCount:2,items:[{...m.newItem('ketchup'),maxQuantity:3}]};
 f=m.setMultiple(f,false);
 assert.deepEqual([f.maxSelections,f.minSelections,f.freeSelectionCount,f.items[0].maxQuantity],[1,1,1,1]);
 assert.equal(m.setMultiple(f,true).maxSelections,2,'back to multiple: at least 2');
 let c=m.setSource({...m.newGroupForm(),categoryId:'drinks',items:[{...m.newItem('ayran'),surcharge:'1,00'},m.newItem('ketchup')]},'category',PRODUCTS);
 assert.deepEqual(c.items.map(i=>[i.productId,i.surcharge]),[['ayran','1,00'],['cola','']],'Ketchup is not a drink; Cola added');
 c=m.withCategory(c,'saucen',PRODUCTS);
 assert.deepEqual(c.items.map(i=>i.productId),['ketchup','trueffel','knoblauch']);
 assert.deepEqual(m.withCategory({...m.newGroupForm(),items:[m.newItem('cola')]},'saucen',PRODUCTS).items.map(i=>i.productId),['cola'],'a list only changes the picker');
 const t=m.toggleProduct(m.toggleProduct(m.newGroupForm(),'cola'),'ayran');
 assert.deepEqual(t.items.map(i=>i.productId),['cola','ayran']);
 assert.deepEqual(m.moveItem(t,'ayran',-1).items.map(i=>i.productId),['ayran','cola']);
 assert.equal(m.moveItem(t,'cola',-1),t,'the first cannot move up');
 assert.deepEqual(m.toggleProduct(t,'cola').items.map(i=>i.productId),['ayran']);
 assert.equal(m.updateItem(t,'cola',{surcharge:'0'}).items[0].surcharge,'0');
});

test('offered with: a product ticked on also shows in menus until that box is unticked; ticked off it loses both',()=>{
 let f=m.toggleOffered(m.toggleOffered(m.newGroupForm(),'koefte'),'toast');
 assert.deepEqual([f.productIds,f.menuProductIds],[['koefte','toast'],['koefte','toast']],'the second box starts ticked');
 f=m.toggleInMenus(f,'toast');
 assert.deepEqual([f.productIds,f.menuProductIds],[['koefte','toast'],['koefte']],'drinks at the Toast, not in its menus');
 assert.deepEqual(m.toggleInMenus(f,'toast').menuProductIds,['koefte','toast']);
 f=m.toggleOffered(f,'koefte');
 assert.deepEqual([f.productIds,f.menuProductIds],[['toast'],[]]);
 assert.deepEqual(m.toggleOffered(f,'koefte').menuProductIds,['koefte'],'ticked on again: shown in menus again');
 assert.deepEqual(m.newGroupForm().menuProductIds,[]);
});

test('checks mirror save_option_group_v1',()=>{
 const ok={...m.newGroupForm(),name:'Saucen',multiple:true,maxSelections:2,freeSelectionCount:1,items:[m.newItem('ketchup'),m.newItem('trueffel')]};
 assert.equal(m.groupProblem(ok,PRODUCTS),null);
 const p=over=>m.groupProblem({...ok,...over},PRODUCTS);
 assert.match(p({name:'  '}),/Namen/);
 assert.match(p({name:'x'.repeat(81)}),/80 Zeichen/);
 assert.match(p({minSelections:3}),/Mindestauswahl \(3\) ist größer als die Höchstauswahl \(2\)/);
 assert.match(p({maxSelections:0}),/zwischen 1 und 20/);
 assert.match(p({maxSelections:21}),/zwischen 1 und 20/);
 assert.match(p({freeSelectionCount:3}),/höchstens 2 Auswahlen inklusive/);
 assert.match(p({freeSelectionCount:-1}),/Inklusive/);
 assert.match(p({items:[]}),/mindestens ein Produkt/);
 assert.match(p({source:'category',categoryId:''}),/Kategorie/);
 assert.match(p({items:[{...m.newItem('ketchup'),surcharge:'1,5x'}]}),/Ketchup: Bitte gib den Aufpreis/);
 assert.match(p({items:[{...m.newItem('ketchup'),surcharge:'-1'}]}),/Aufpreis/);
 assert.equal(p({items:[{...m.newItem('ketchup'),surcharge:'1,5'}]}),null);
 assert.match(p({items:[{...m.newItem('ketchup'),maxQuantity:3}]}),/Mehr als 2× passt nicht/);
 assert.match(p({items:[{...m.newItem('ketchup'),maxQuantity:1.5}]}),/Max. pro Option/);
 assert.match(p({items:[{...m.newItem('ketchup'),isActive:false}]}),/aktiv/);
 assert.match(p({items:[{...m.newItem('ketchup'),defaultSelected:true},{...m.newItem('trueffel'),defaultSelected:true},{...m.newItem('knoblauch'),defaultSelected:true}]}),/höchstens 2 Optionen vorausgewählt/);
 assert.match(p({isRequired:true,minSelections:2,items:[m.newItem('ketchup')]}),/niemand 2 Auswahlen/);
 assert.equal(p({isRequired:true,minSelections:0,maxSelections:null,items:[m.newItem('ketchup')]}),null,'required means at least one');
 assert.equal(m.groupProblem({...ok,multiple:false,maxSelections:5,freeSelectionCount:1},PRODUCTS),null,'single choice uses max 1');
});

test('payload: exactly the keys of the RPC; required means at least one; surcharge in cents; single choice once per option',async()=>{
 const form={...m.newGroupForm(),id:'g1',name:' Saucen ',description:' ',isRequired:true,multiple:true,maxSelections:2,freeSelectionCount:1,showImages:true,
  items:[{...m.newItem('ketchup'),surcharge:'0,80',maxQuantity:2},m.newItem('trueffel')],productIds:['koefte'],menuProductIds:['koefte']};
 const payload=m.groupPayload(form);
 assert.deepEqual(payload,{id:'g1',name:'Saucen',description:null,isRequired:true,minSelections:1,maxSelections:2,freeSelectionCount:1,chargeAdditional:true,
  showImages:true,showDescriptions:false,isActive:true,sourceCategoryId:null,
  items:[{productId:'ketchup',priceOverrideCents:80,maxQuantity:2,defaultSelected:false,isActive:true},{productId:'trueffel',priceOverrideCents:null,maxQuantity:1,defaultSelected:false,isActive:true}],
  productIds:['koefte'],menuProductIds:['koefte']});
 assert.deepEqual(m.groupPayload({...form,productIds:['koefte','toast'],menuProductIds:['toast','gone']}).menuProductIds,['toast'],'only offered products, in their order');
 assert.equal(m.groupPayload({...form,multiple:false}).maxSelections,1);
 assert.equal(m.groupPayload({...form,multiple:false}).items[0].maxQuantity,1);
 assert.equal(m.groupPayload({...form,source:'category',categoryId:'saucen'}).sourceCategoryId,'saucen');
 const calls=[];
 const id=await m.saveOptionGroup({rpc:async(name,args)=>{calls.push([name,args]);return{data:{savedId:'g9'},error:null}}},'t1',form);
 assert.equal(id,'g9');
 assert.deepEqual(calls,[['save_option_group_v1',{p_tenant_id:'t1',p_group:payload,p_source:'admin_ui'}]]);
 await assert.rejects(m.saveOptionGroup({rpc:async()=>({data:null,error:{message:'Only owners and admins of an active restaurant may do this'}})},'t1',form),/Nur Inhaber und Admins/);
});

test('"Höchstens" above 1 while every option is once: the editor says so',()=>{
 const f={...m.newGroupForm(),multiple:true,maxSelections:3,items:[m.newItem('fleisch'),m.newItem('kaese')]};
 assert.equal(m.onceEach(f),true);
 assert.equal(m.onceEach({...f,maxSelections:null}),true,'any number, still once each');
 assert.equal(m.onceEach(m.updateItem(f,'fleisch',{maxQuantity:3})),false);
 assert.equal(m.onceEach(m.setMultiple(f,false)),false,'single choice');
 assert.equal(m.onceEach({...f,items:[]}),false);
 assert.equal(m.onceEach({...f,items:[...f.items,{...m.newItem('doener'),maxQuantity:3,isActive:false}]}),true,'an inactive option does not count');
});

test('refusals in German, list text, prices',()=>{
 assert.match(m.optionGroupError({message:'unknown product'}),/Produkt gibt es/);
 assert.match(m.optionGroupError({message:'product not in source category'}),/Kategorie/);
 assert.match(m.optionGroupError({message:'option group minimum not reachable'}),/Mindestauswahl/);
 assert.match(m.optionGroupError({message:'option group not found'}),/Menü-Slots änderst du unter Sortiment → Menüs \/ Combos/,'a menu slot is refused there');
 assert.equal(m.optionGroupError({message:'boom'}),'boom');
 assert.equal(m.optionGroupError(null),'Speichern fehlgeschlagen.');
 assert.equal(m.ruleSummary(ROW),'Optional · bis zu 2 · 1 inklusive · weitere mit Aufpreis');
 assert.equal(m.ruleSummary({...ROW,is_required:true,max_selections:1,free_selection_count:0}),'Pflicht · Einfachauswahl · mit Aufpreis');
 assert.equal(m.ruleSummary({...ROW,min_selections:2,max_selections:2,charge_additional_from_product:false}),'Optional · genau 2 · 1 inklusive · ohne Aufpreis');
 assert.equal(m.ruleSummary({...ROW,max_selections:null,free_selection_count:0}),'Optional · beliebig viele · mit Aufpreis');
 assert.deepEqual([m.parseEuro(''),m.parseEuro('1,50'),m.parseEuro('2'),m.parseEuro('0.5'),m.parseEuro('1,50 €')],[null,150,200,50,150]);
 assert.ok(Number.isNaN(m.parseEuro('abc')));
 assert.equal(m.centsText(150),'1,50');
 assert.equal(m.centsText(null),'');
 assert.equal(m.euro(250),'2,50 €');
 const cola=PRODUCTS.find(p=>p.id==='cola');
 assert.equal(m.optionCharge({chargeAdditional:true},{surcharge:''},cola),250,'the product price');
 assert.equal(m.optionCharge({chargeAdditional:true},{surcharge:'1'},cola),100,'the surcharge');
 assert.equal(m.optionCharge({chargeAdditional:false},{surcharge:'1'},cola),0,'a free group');
});

test('product status: "Im Shop" and "Ausverkauft" are two switches; the editor marks sold-out and option-only products',async()=>{
 const s=await loadModule('../src/productStatus.ts');
 const listed={is_available:true,is_sold_out:false},optionOnly={is_available:false,is_sold_out:false},soldOut={is_available:true,is_sold_out:true};
 assert.deepEqual([s.listingToggle(listed).label,s.listingToggle(listed).on,s.listingToggle(listed).update],['Im Shop',true,{is_available:false}]);
 assert.deepEqual([s.listingToggle(optionOnly).label,s.listingToggle(optionOnly).update],['Nur als Option',{is_available:true}]);
 assert.deepEqual([s.soldOutToggle(listed).label,s.soldOutToggle(listed).on,s.soldOutToggle(listed).update],['Lieferbar',true,{is_sold_out:true}],'one click marks it sold out');
 assert.deepEqual([s.soldOutToggle(soldOut).label,s.soldOutToggle(soldOut).on,s.soldOutToggle(soldOut).update],['Ausverkauft',false,{is_sold_out:false}]);
 assert.equal(s.listingToggle(soldOut).label,'Im Shop','sold out does not change the listing');
 assert.equal(s.optionProductNote(listed),'');
 assert.equal(s.optionProductNote(optionOnly),' · nicht einzeln im Shop');
 assert.equal(s.optionProductNote({is_available:false,is_sold_out:true}),' · ausverkauft, im Shop nicht wählbar');
 assert.equal(s.optionProductNote(undefined),'');
});
