// Drinks-only orders skip the kitchen (owner's word 08.11.2026): detection by the "Getränke" category, the kitchen board
// once accepted, the tablet kitchen ticket, straight to "Fertig" on accept and at the Theke; mixed orders unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const M=await loadModule('../src/orderModel.ts');
const D=await loadModule('../src/orderDisplay.ts');
const P=await loadModule('../src/thekePrint.ts');
const A=await loadModule('../src/orderActions.ts');

const ID='11111111-1111-4111-8111-111111111111';
const drink={product_id:'p-cola',is_drink:true};
const food={product_id:'p-koefte',is_drink:false};
const order=(items,over={})=>({id:ID,status:'confirmed',order_type:'pickup',channel:'online',payment_method:'cash',payment_status:'pending',order_items:items,...over});

// A Supabase stub: every query resolves to the rows of its table; updates are recorded with their filters.
function fakeDb(tables,{fail=[]}={}){
 const updates=[];
 const db={updates,auth:{getSession:async()=>({data:{session:null}})},from(table){
  const q={table,filters:[],patch:null};
  const chain={select(){return chain},update(patch){q.patch=patch;return chain},eq(c,v){q.filters.push([c,v]);return chain},in(c,v){q.filters.push([c,v]);return chain},
   then(resolve,reject){
    if(fail.includes(table))return Promise.resolve({data:null,error:{message:'denied'}}).then(resolve,reject);
    if(q.patch){updates.push({table,patch:q.patch,filters:q.filters});return Promise.resolve({data:null,error:null}).then(resolve,reject)}
    let rows=tables[table]??[];
    for(const [c,v] of q.filters)rows=rows.filter(r=>!(c in r)||(Array.isArray(v)?v.includes(r[c]):r[c]===v));
    return Promise.resolve({data:rows,error:null}).then(resolve,reject);
   }};
  return chain;
 }};
 return db;
}
const catalogue={
 categories:[{id:'c-drinks',tenant_id:'t',name:'Getränke',slug:'getraenke'},{id:'c-food',tenant_id:'t',name:'Köfte',slug:'koefte'}],
 products:[{id:'p-cola',tenant_id:'t',category_id:'c-drinks'},{id:'p-ayran',tenant_id:'t',category_id:'c-drinks'},{id:'p-koefte',tenant_id:'t',category_id:'c-food'}],
};

test('drink category: only the slugs getraenke, heissgetraenke, kaltgetraenke in any umlaut spelling; names and look-alike slugs are food',()=>{
 for(const slug of ['getraenke','heissgetraenke','kaltgetraenke'])assert.equal(M.isDrinkCategory({name:'Drinks',slug}),true,slug);
 // Any umlaut spelling: production's slug is "getranke" (ä dropped), ä and ß as written count as well.
 for(const slug of ['getranke','getränke','heissgetranke','heißgetränke','heißgetraenke','kaltgetranke','kaltgetränke'])assert.equal(M.isDrinkCategory({name:'Drinks',slug}),true,slug);
 assert.equal(M.isDrinkCategory({name:'Menüs inkl. Getränk',slug:'menus-inkl-getrank'}),false);
 assert.equal(M.isDrinkCategory({name:'Getränke B',slug:'getranke-b'}),false);
 assert.equal(M.isDrinkCategory({name:'Menüs inkl. Getränk',slug:'menues-inkl-getraenk'}),false);
 assert.equal(M.isDrinkCategory({name:'Getränke'}),false);
 assert.equal(M.isDrinkCategory({name:'Getränke',slug:'GETRAENKE'}),false);
 assert.equal(M.isDrinkCategory({name:'Menüs',slug:'menues'}),false);
 assert.equal(M.isDrinkCategory(null),false);
 assert.deepEqual([...M.drinkProductIds(catalogue.products,catalogue.categories)].sort(),['p-ayran','p-cola']);
});

test('drinks only: every line a drink; mixed, empty, free or deleted-product lines stay kitchen orders',()=>{
 const drinks=new Set(['p-cola','p-ayran']);
 assert.equal(M.isDrinksOnlyLines(['p-cola','p-ayran'],drinks),true);
 assert.equal(M.isDrinksOnlyLines(['p-cola','p-koefte'],drinks),false);
 assert.equal(M.isDrinksOnlyLines([],drinks),false);
 assert.equal(M.isDrinksOnlyLines(['p-cola',null],drinks),false);
 assert.equal(M.isDrinksOnly(order([drink,drink])),true);
 assert.equal(M.isDrinksOnly(order([drink,food])),false);
 assert.equal(M.isDrinksOnly(order([])),false);
 assert.equal(M.isDrinksOnly(order([{product_id:'p-cola'}])),false);
});

test('kitchen board: a new actionable drinks-only order shows to be accepted, never once accepted; a mixed order as before',()=>{
 assert.equal(D.showsOnOpsBoard('kitchen',order([drink],{status:'new'})),true);
 assert.equal(D.showsOnOpsBoard('kitchen',order([drink],{status:'new',payment_method:'stripe',payment_status:'pending'})),D.showsOnOpsBoard('kitchen',order([food],{status:'new',payment_method:'stripe',payment_status:'pending'})));
 for(const status of ['confirmed','in_preparation','ready'])assert.equal(D.showsOnOpsBoard('kitchen',order([drink],{status})),false,status);
 for(const status of ['new','confirmed','in_preparation','ready'])
  assert.equal(D.showsOnOpsBoard('kitchen',order([drink,food],{status})),D.showsOnOpsBoard('kitchen',order([food],{status})),status);
 assert.equal(D.showsOnOpsBoard('kitchen',order([drink,food])),true);
 // The delivery board is not the kitchen: a ready drinks-only delivery is still delivered.
 assert.equal(D.showsOnOpsBoard('delivery',order([drink],{status:'ready',order_type:'delivery'})),true);
});

test('tablet kitchen ticket: none for an online drinks-only cash order; a mixed one still prints',()=>{
 assert.equal(P.onlineAutoPrintKind(order([drink],{status:'new'})),null);
 assert.equal(P.onlineAutoPrintKind(order([drink,food],{status:'new'})),'kitchen');
 assert.equal(P.onlineAutoPrintKind(order([food],{status:'new'})),'kitchen');
});

test('accept: a drinks-only order is accepted and then moved on to ready (only while still confirmed)',async()=>{
 const db=fakeDb({...catalogue,order_items:[{order_id:ID,product_id:'p-cola'},{order_id:ID,product_id:'p-ayran'}]});
 assert.deepEqual(await A.acceptOrder(db,'t',ID),{error:null});
 assert.deepEqual(db.updates.map(u=>[u.patch.status,u.filters.find(([c])=>c==='status')?.[1]]),[['confirmed','new'],['ready','confirmed']]);
});

test('accept: a mixed order is only accepted, as today',async()=>{
 const db=fakeDb({...catalogue,order_items:[{order_id:ID,product_id:'p-cola'},{order_id:ID,product_id:'p-koefte'}]});
 assert.deepEqual(await A.acceptOrder(db,'t',ID),{error:null});
 assert.deepEqual(db.updates.map(u=>u.patch.status),['confirmed']);
});

test('accept: when the catalogue cannot be read, nothing counts as a drink and the order stays a kitchen order',async()=>{
 const db=fakeDb({...catalogue,order_items:[{order_id:ID,product_id:'p-cola'}]},{fail:['categories']});
 assert.deepEqual(await A.acceptOrder(db,'t',ID),{error:null});
 assert.deepEqual(db.updates.map(u=>u.patch.status),['confirmed']);
 assert.equal((await A.loadDrinkProductIds(db,'t',['p-cola'])).size,0);
 assert.equal(await A.fetchDrinkProductIds(db,'t',['p-cola']),null);
});

test('accept: a menu category that merely names a drink stays a kitchen order',async()=>{
 const db=fakeDb({categories:[{id:'c-menu',tenant_id:'t',name:'Menüs inkl. Getränk',slug:'menues-inkl-getraenk'}],products:[{id:'p-menu',tenant_id:'t',category_id:'c-menu'}],order_items:[{order_id:ID,product_id:'p-menu'}]});
 assert.deepEqual(await A.acceptOrder(db,'t',ID),{error:null});
 assert.deepEqual(db.updates.map(u=>u.patch.status),['confirmed']);
});

test('after a Usta accept (afterOrderAccepted): a drinks-only order goes on to ready, a mixed one stays accepted',async()=>{
 const drinks=fakeDb({...catalogue,order_items:[{order_id:ID,product_id:'p-cola'}]});
 await A.afterOrderAccepted(drinks,'t',ID);
 assert.deepEqual(drinks.updates.map(u=>[u.patch.status,u.filters.find(([c])=>c==='status')?.[1]]),[['ready','confirmed']]);
 const mixed=fakeDb({...catalogue,order_items:[{order_id:ID,product_id:'p-cola'},{order_id:ID,product_id:'p-koefte'}]});
 await A.afterOrderAccepted(mixed,'t',ID);
 assert.deepEqual(mixed.updates,[]);
});

test('drinksOnlyOrderIds picks the drinks-only orders among several',async()=>{
 const db=fakeDb({...catalogue,order_items:[{order_id:'a',product_id:'p-cola'},{order_id:'b',product_id:'p-cola'},{order_id:'b',product_id:'p-koefte'},{order_id:'c',product_id:null}]});
 assert.deepEqual([...await A.drinksOnlyOrderIds(db,'t',['a','b','c','d'])],['a']);
});

