// Verwaltung -> Zutaten (docs/ZUTATEN.md, migration 202611052001): who sees the view, the model (parsing euros and
// quantities, the form checks, the RPC calls and German refusals, price per unit) and the page in jsdom with a fake
// database. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';
import {mountComponent} from './mount-shell.mjs';

const m=await loadModule('../src/ingredientModel.ts');
const R=await loadModule('../src/roleModel.ts');
const S=await loadModule('../src/sidebarModel.ts');
const {VIEW_LABELS}=await loadModule('../src/AdminShell.tsx');
const {ICONS}=await loadModule('../src/ui/Icon.tsx');

const T='2a700000-0000-4000-8000-000000000001';
const row=(id,name,unit,quantity,price,supplier=null)=>({id,name,purchase_unit:unit,purchase_quantity:quantity,gross_price_cents:price,supplier,updated_at:'2026-11-05T10:00:00Z'});

test('only owners and admins see Zutaten, in Betrieb after Sortiment; employees get it later',()=>{
 for(const role of ['owner','admin'])assert.ok(R.viewsForRole(role).includes('ingredients'),role);
 for(const role of ['staff','cashier','kitchen','driver',null])assert.ok(!R.viewsForRole(role).includes('ingredients'),String(role));
 const betrieb=S.NAV_GROUPS.find(g=>g.label==='Betrieb').views;
 assert.equal(betrieb[betrieb.indexOf('products')+1],'ingredients');
 assert.ok(!S.navGroups(R.viewsForRole('staff')).flatMap(g=>g.views).includes('ingredients'),'staff keep Sortiment only');
 assert.ok(S.navGroups(R.viewsForRole('staff')).flatMap(g=>g.views).includes('products'));
 assert.equal(S.navGroupOf('ingredients'),'Betrieb');
 assert.equal(VIEW_LABELS.ingredients,'Zutaten');
 assert.ok(ICONS.ingredients,'nav icon');
 assert.ok(R.isView('ingredients'));
 assert.ok(!S.isFullWidth('ingredients'));
});

test('euros and quantities as typed: comma or point, thousands, empty price = none',()=>{
 assert.equal(m.parseEuro('12,90'),1290);assert.equal(m.parseEuro('12.90'),1290);assert.equal(m.parseEuro(' 89 '),8900);
 assert.equal(m.parseEuro('1.290,50'),129050);assert.equal(m.parseEuro('0,5'),50);assert.equal(m.parseEuro('3 €'),300);
 assert.equal(m.parseEuro(''),null);assert.equal(m.parseEuro('   '),null);
 for(const bad of ['12,999','abc','-1','1,2,3','12.9.0'])assert.equal(m.parseEuro(bad),undefined,bad);
 assert.equal(m.parseQuantity('10'),10);assert.equal(m.parseQuantity('0,5'),0.5);assert.equal(m.parseQuantity('2.25'),2.25);assert.equal(m.parseQuantity('2.125'),2125);
 for(const [text,value] of [['1.000',1000],['2.500',2500],['5.000',5000],['1,5',1.5],['1.5',1.5],['1.000.000',undefined],['0.250',0.25],['0.500',0.5],['0.125',0.125]])assert.equal(m.parseQuantity(text),value,text);
 for(const bad of ['0','','-1','1,2345','100001','x'])assert.equal(m.parseQuantity(bad),undefined,bad);
});

test('form checks: name, unique name ignoring case, quantity, price; the payload is what save_ingredient_v1 takes',()=>{
 const list=[m.normalizeIngredient(row('a','Tomaten','kg',5,1290))];
 const form={...m.EMPTY_FORM,name:'  Rinder   hack ',quantity:'10',price:'89,90',supplier:' Metro '};
 assert.equal(m.ingredientFormProblem(form,list),'');
 assert.deepEqual(m.ingredientPayload(form),{name:'Rinder hack',purchaseUnit:'kg',purchaseQuantity:10,grossPriceCents:8990,supplier:'Metro'});
 assert.deepEqual(m.ingredientPayload({...form,price:'',supplier:'  '}),{name:'Rinder hack',purchaseUnit:'kg',purchaseQuantity:10,grossPriceCents:null,supplier:null});
 assert.equal(m.ingredientFormProblem({...form,name:' '},list),'Bitte einen Namen eingeben.');
 assert.equal(m.ingredientFormProblem({...form,name:'tomaten'},list),'„tomaten“ gibt es schon.');
 assert.equal(m.ingredientFormProblem({...form,name:'TOMATEN'},list,'a'),'','its own name in another case');
 assert.match(m.ingredientFormProblem({...form,quantity:'0'},list),/^Die Menge/);
 assert.match(m.ingredientFormProblem({...form,price:'12,999'},list),/^Der Bruttopreis/);
 assert.match(m.ingredientFormProblem({...form,price:'100000,01'},list),/^Der Bruttopreis/);
 assert.match(m.ingredientFormProblem({...form,name:'x'.repeat(121)},list),/höchstens 120/);
 for(const [quantity,unit,stored,perUnit] of [['1.000','g',1000,'12,90 €/kg'],['2.500','kg',2500,'0,01 €/kg'],['5.000','ml',5000,'2,58 €/l'],['1,5','kg',1.5,'8,60 €/kg'],['1.5','kg',1.5,'8,60 €/kg'],['0.250','kg',0.25,'51,60 €/kg'],['0.500','l',0.5,'25,80 €/l']]){
  const f={...form,purchaseUnit:unit,quantity,price:'12,90'};
  assert.equal(m.ingredientFormProblem(f,list),'',quantity);
  const p=m.ingredientPayload(f);
  assert.equal(p.purchaseQuantity,stored,quantity+' '+unit);
  assert.equal(m.unitPriceText(p).replace(/\s/g,' '),perUnit,quantity+' '+unit);
 }
});

test('display: purchase, price per kg / l / piece, form of a stored ingredient, count line',()=>{
 const meat=m.normalizeIngredient(row('a','Rinderhack','kg',10,8990,'Metro'));
 assert.equal(m.purchaseText(meat),'10 kg');
 assert.equal(m.unitPriceText(meat).replace(/\s/g,' '),'8,99 €/kg');
 const sumak=m.normalizeIngredient(row('b','Sumak','g',500,450));
 assert.equal(m.purchaseText(sumak),'500 g');assert.equal(m.unitPriceText(sumak).replace(/\s/g,' '),'9,00 €/kg');
 const sauce=m.normalizeIngredient(row('c','Knoblauchsoße','ml',250,199));
 assert.equal(m.unitPriceText(sauce).replace(/\s/g,' '),'7,96 €/l');
 const bread=m.normalizeIngredient(row('d','Fladenbrot','piece',0.5,null));
 assert.equal(m.purchaseText(bread),'0,5 Stück');assert.equal(m.unitPriceText(bread),null);
 assert.deepEqual(m.formOf(meat),{name:'Rinderhack',purchaseUnit:'kg',quantity:'10',price:'89,90',supplier:'Metro'});
 assert.deepEqual(m.formOf(bread),{name:'Fladenbrot',purchaseUnit:'piece',quantity:'0,5',price:'',supplier:''});
 assert.equal(m.ingredientCountText([meat,sumak,bread]),'3 Zutaten · 1 ohne Preis');
 assert.equal(m.ingredientCountText([meat]),'1 Zutat');
 assert.equal(m.normalizeIngredient({...row('e','X','tonne',1,1)}),null,'unknown unit');
 assert.deepEqual(m.filterIngredients([meat,sumak,bread],'met').map(i=>i.name),['Rinderhack'],'by supplier');
});

test('RPC calls carry the admin channel; refusals in German',async()=>{
 const calls=[];
 const db=answer=>({from(){throw new Error('no read')},async rpc(name,args){calls.push([name,args]);return answer(name,args)}});
 const saved=await m.saveIngredient(db(()=>({data:{id:'n',name:'Sumak',purchaseUnit:'pack',purchaseQuantity:1,grossPriceCents:null,supplier:null},error:null})),
  T,null,{...m.EMPTY_FORM,name:'Sumak',purchaseUnit:'pack'});
 assert.deepEqual(calls.at(-1),['save_ingredient_v1',{p_tenant_id:T,p_ingredient_id:null,p_ingredient:{name:'Sumak',purchaseUnit:'pack',purchaseQuantity:1,grossPriceCents:null,supplier:null},p_source:'admin_ui'}]);
 assert.equal(saved.name,'Sumak');assert.equal(saved.grossPriceCents,null);
 await m.deleteIngredient(db(()=>({data:{id:'n',deleted:true},error:null})),T,'n');
 assert.deepEqual(calls.at(-1),['delete_ingredient_v1',{p_tenant_id:T,p_ingredient_id:'n',p_source:'admin_ui'}]);
 const refuse=error=>m.saveIngredient(db(()=>({data:null,error})),T,'n',{...m.EMPTY_FORM,name:'X'});
 await assert.rejects(refuse({code:'23505',hint:'duplicate_name'}),/Diese Zutat gibt es schon/);
 await assert.rejects(refuse({code:'42501'}),/nur Inhaber und Admins/);
 await assert.rejects(refuse({code:'42501',hint:'ai_not_allowed'}),/Inhaber und Admins selbst/);
 await assert.rejects(refuse({code:'P0002',hint:'not_found'}),/gibt es nicht mehr/);
 await assert.rejects(refuse({code:'22023',hint:'invalid_ingredient'}),/Bitte Name, Einheit, Menge und Preis prüfen/);
});

// ---------------------------------------------------------------------------------------------
// The page (jsdom, fake database)
// ---------------------------------------------------------------------------------------------
function fakeDb(rows){
 const calls=[];let list=[...rows];
 return {calls,from(table){
  calls.push(['from',table]);
  const q={select:()=>q,eq:(k,v)=>{calls.push(['eq',k,v]);return q},order:()=>q,then:(resolve,reject)=>Promise.resolve({data:table==='ingredients'?list:[],error:null}).then(resolve,reject)};
  return q},
  async rpc(name,args){calls.push([name,args]);
   if(name==='save_ingredient_v1'){const i=args.p_ingredient;const saved={id:args.p_ingredient_id??`new-${calls.length}`,...i,updatedAt:'2026-11-05T12:00:00Z'};
    list=[...list.filter(r=>r.id!==saved.id),row(saved.id,i.name,i.purchaseUnit,i.purchaseQuantity,i.grossPriceCents,i.supplier)];return {data:saved,error:null}}
   if(name==='delete_ingredient_v1'){list=list.filter(r=>r.id!==args.p_ingredient_id);return {data:{id:args.p_ingredient_id,deleted:true},error:null}}
   return {data:null,error:{code:'42501'}}}};
}
const text=el=>el?.textContent.replace(/\s+/g,' ').trim();
async function typeInto(page,el,value){
 const {act}=await import('react');
 await act(async()=>{Object.getOwnPropertyDescriptor(page.win.HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new page.win.Event('input',{bubbles:true}))});
 await act(()=>new Promise(r=>setTimeout(r,0)));
}
const fieldOf=(page,label)=>{const l=page.$$('.sheet label.field-label').find(x=>x.textContent===label);return l&&page.doc.getElementById(l.htmlFor)};
const rows=page=>page.$$('.ingredients-tbl tbody tr').map(tr=>[...tr.querySelectorAll('td')].slice(0,5).map(td=>text(td)));

test('page: the list with purchase, gross price, price per unit and supplier; a missing price is flagged',async()=>{
 const db=fakeDb([row('a','Tomaten','kg',5,1290,'Metro'),row('b','Fladenbrot','piece',50,null),row('c','Ayran','pack',20,1180)]);
 const page=await mountComponent('Ingredients.tsx',{db,tenantId:T,role:'owner'});
 try{
  assert.equal(text(page.$('.page-header h1')),'Zutaten');
  assert.deepEqual(rows(page).map(r=>r.map(c=>c.replace(/\s/g,' '))),[
   ['Ayran','20 Packung','11,80 €','0,59 €/Packung','—'],
   ['Fladenbrot','50 Stück','Preis fehlt','—','—'],
   ['Tomaten','5 kg','12,90 €','2,58 €/kg','Metro']]);
  assert.equal(text(page.$('.tbl-foot')),'3 Zutaten · 1 ohne Preis');
  assert.ok(db.calls.some(c=>c[0]==='eq'&&c[1]==='tenant_id'&&c[2]===T),'scoped to the business');
  await typeInto(page,page.$('.tbl-search input'),'metro');
  assert.deepEqual(rows(page).map(r=>r[0]),['Tomaten'],'search by supplier');
  assert.equal(text(page.$('.tbl-foot')),'1 von 3 Zutaten · 1 ohne Preis');
 }finally{await page.done()}
});

test('page: add an ingredient with a gross price in euros, edit it, delete it after a confirmation',async()=>{
 const db=fakeDb([row('a','Tomaten','kg',5,1290,'Metro')]);
 const page=await mountComponent('Ingredients.tsx',{db,tenantId:T,role:'admin'});
 try{
  await page.click(page.button('Zutat'));
  assert.equal(text(page.$('.sheet h2')),'Neue Zutat');
  await typeInto(page,fieldOf(page,'Name'),'tomaten');
  await page.click(page.button('Speichern'));
  assert.equal(text(page.$('.sheet-error')),'„tomaten“ gibt es schon.');
  assert.equal(db.calls.filter(c=>c[0]==='save_ingredient_v1').length,0,'refused before the call');
  await typeInto(page,fieldOf(page,'Name'),'Rinderhack');
  await typeInto(page,fieldOf(page,'Menge'),'10');
  await typeInto(page,fieldOf(page,'Bruttopreis in €'),'89,90');
  await typeInto(page,fieldOf(page,'Lieferant'),'Metro');
  await page.click(page.button('Speichern'));
  const save=db.calls.find(c=>c[0]==='save_ingredient_v1');
  assert.deepEqual(save[1],{p_tenant_id:T,p_ingredient_id:null,p_ingredient:{name:'Rinderhack',purchaseUnit:'kg',purchaseQuantity:10,grossPriceCents:8990,supplier:'Metro'},p_source:'admin_ui'});
  assert.equal(page.$('.sheet'),null,'closed after saving');
  assert.match(text(page.doc.body),/„Rinderhack“ angelegt\./);
  assert.deepEqual(rows(page).map(r=>r[0]),['Rinderhack','Tomaten']);

  await page.click(page.$('button[aria-label="„Tomaten“ bearbeiten"]'));
  assert.equal(text(page.$('.sheet h2')),'Zutat bearbeiten');
  assert.equal(fieldOf(page,'Bruttopreis in €').value,'12,90');
  await typeInto(page,fieldOf(page,'Bruttopreis in €'),'13,50');
  await page.click(page.button('Speichern'));
  const update=db.calls.filter(c=>c[0]==='save_ingredient_v1').at(-1);
  assert.equal(update[1].p_ingredient_id,'a');assert.equal(update[1].p_ingredient.grossPriceCents,1350);
  assert.equal(rows(page).find(r=>r[0]==='Tomaten')[2].replace(/\s/g,' '),'13,50 €');

  await page.click(page.$('button[aria-label="„Tomaten“ bearbeiten"]'));
  await page.click(page.button('Löschen'));
  assert.match(text(page.$('.sheet-foot')),/„Tomaten“ wirklich löschen\?/);
  assert.equal(db.calls.filter(c=>c[0]==='delete_ingredient_v1').length,0,'not before the confirmation');
  await page.click(page.$$('.sheet-foot button').find(b=>text(b)==='Löschen'));
  assert.deepEqual(db.calls.filter(c=>c[0]==='delete_ingredient_v1').at(-1),['delete_ingredient_v1',{p_tenant_id:T,p_ingredient_id:'a',p_source:'admin_ui'}]);
  assert.deepEqual(rows(page).map(r=>r[0]),['Rinderhack']);
 }finally{await page.done()}
});

test('page: employees see no list and no database read',async()=>{
 for(const role of ['staff','cashier','kitchen','driver']){
  const db=fakeDb([row('a','Tomaten','kg',5,1290)]);
  const page=await mountComponent('Ingredients.tsx',{db,tenantId:T,role});
  try{
   assert.match(text(page.doc.body),/Zutaten pflegen nur Inhaber und Admins/,role);
   assert.equal(page.$('.ingredients-tbl'),null,role);
   assert.equal(db.calls.length,0,`${role}: no read`);
  }finally{await page.done()}
 }
});
