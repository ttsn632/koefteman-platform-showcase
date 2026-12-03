// Images of options at the Theke (src/Counter.tsx, docs/OPTION_RULES.md "Bilder der Optionen"), here at the Theke of the
// kitchen page (the admin's Theke is the same component): an option whose product has a photo shows its square crop on
// the option tile (from the config's imagePath, else from the product list), a quantity tile too; an option without a
// photo stays a text tile. Synthetic paths; jsdom with a Supabase stub, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mountKitchen} from './mount-kitchen.mjs';

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a';
const SQ=id=>`${TENANT}/bbbbbbbb-0000-4000-8000-0000000000${id}-square.webp`;
const product=(id,name,more={})=>({id,category_id:'cat-1',name,description:null,price_cents:50,selling_price_gross_cents:50,image_url:null,image_square_path:null,is_available:true,
 is_sold_out:false,coming_soon:false,available_from:null,archived_at:null,sort_order:1,tax_rate:7,deposit_cents:0,...more});
// Köfte im Brot with the sauces Knoblauchsoße (photo in the config), Ketchup (photo only on the product row) and Mayo
// (no photo), and Extra Fleisch up to 3x (photo in the config).
const PRODUCTS=[product('prod-1','Köfte im Brot',{price_cents:850,selling_price_gross_cents:850}),product('ketchup','Ketchup',{is_available:false,image_square_path:SQ('02')})];
const CONFIG={groups:[{id:'g-sauce',name:'Soßen',minSelections:0,maxSelections:2,isRequired:false,freeSelectionCount:1},
  {id:'g-extra',name:'Extras',minSelections:0,maxSelections:3,isRequired:false,freeSelectionCount:0}],
 items:[{id:'i-knobi',groupId:'g-sauce',name:'Knoblauchsoße',linkedProductId:'knobi',imagePath:SQ('01'),chargeCents:0,taxRate:7,maxQuantity:1},
  {id:'i-ketchup',groupId:'g-sauce',name:'Ketchup',linkedProductId:'ketchup',imagePath:null,chargeCents:0,taxRate:7,maxQuantity:1},
  {id:'i-mayo',groupId:'g-sauce',name:'Mayo',linkedProductId:'mayo',imagePath:null,chargeCents:0,taxRate:7,maxQuantity:1},
  {id:'i-fleisch',groupId:'g-extra',name:'Extra Fleisch',linkedProductId:'fleisch',imagePath:SQ('03'),chargeCents:300,taxRate:7,maxQuantity:3}]};
const RESULTS={tenant_users:[{tenant_id:TENANT}],tenants:{name:'Köfteman'},orders:[],categories:[{id:'cat-1',name:'Köfte',slug:'koefte',sort_order:1}],products:PRODUCTS};
const url=path=>`https://db.test/storage/v1/object/public/product-images/${path}`;
const db={
 auth:{async getUser(){return {data:{user:{id:'u-kitchen',email:'kueche@example.test'}}}},
  onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}}},async signOut(){return {error:null}},
  async getSession(){return {data:{session:{access_token:'jwt-u-kitchen'}}}}},
 from(table){const q={};for(const m of ['select','eq','neq','in','order','limit','gte','lt','is','not','or','filter','range'])q[m]=()=>q;
  q.maybeSingle=async()=>({data:RESULTS[table]??null,error:null});q.single=q.maybeSingle;
  q.then=(resolve,reject)=>Promise.resolve({data:Array.isArray(RESULTS[table])?RESULTS[table]:[],error:null}).then(resolve,reject);return q},
 async rpc(name){
  if(name==='get_tenant_access_v1')return {data:{role:'kitchen',tenantActive:true},error:null};
  if(name==='get_product_options_v1')return {data:CONFIG,error:null};
  return {data:null,error:null}},
 storage:{from:bucket=>({getPublicUrl:path=>({data:{publicUrl:`https://db.test/storage/v1/object/public/${bucket}/${path}`}})})},
 channel(){const c={on:()=>c,subscribe:()=>c};return c},removeChannel(){},
};
const status=path=>path==='/api/sumup/theke-status'?new Response(JSON.stringify({readerReady:false,enabled:false,connected:true}),{status:200}):undefined;

test('Theke (kitchen page): option tiles show the square photo of their product; without one a text tile',async()=>{
 const p=await mountKitchen({db,hash:'#theke',api:status});
 try{
  await p.click(p.$$('.theke-tile').find(b=>b.textContent.includes('Köfte im Brot')));
  // The option tiles of the step shown (src/ThekeConfigurator.tsx): the Extras (Zutaten) first, then the Soßen.
  const tile=name=>p.$$('.theke-opt').find(c=>c.querySelector('.theke-opt-name')?.textContent.includes(name));
  assert.equal(tile('Extra Fleisch').querySelector('.theke-opt-img img').getAttribute('src'),url(SQ('03')),'a quantity tile too');
  assert.ok(tile('Extra Fleisch').classList.contains('with-img'));
  assert.ok(tile('Extra Fleisch').querySelector('button[aria-label="Extra Fleisch hinzufügen"]'),'the stepper stays');
  await p.click(p.$$('.theke-cfg-step').find(b=>b.textContent.endsWith('Soßen')));
  assert.equal(tile('Knoblauchsoße').querySelector('.theke-opt-img img').getAttribute('src'),url(SQ('01')),'from the config');
  assert.ok(tile('Knoblauchsoße').classList.contains('with-img'));
  assert.equal(tile('Ketchup').querySelector('img').getAttribute('src'),url(SQ('02')),'from the product row of an option-only product');
  assert.equal(tile('Mayo').querySelector('img'),null,'no photo: text only');
  assert.ok(!tile('Mayo').classList.contains('with-img'));
 }finally{await p.done()}
});
