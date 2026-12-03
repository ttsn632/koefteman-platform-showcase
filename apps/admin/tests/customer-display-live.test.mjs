// Kundendisplay, live mitschauen (docs/KUNDENDISPLAY.md "Live mitschauen", migration 202611302300): the product or menu
// open in the Theke's configurator goes to the display while it is chosen ("Wird zusammengestellt": picture, name, base
// price, each choice with its surcharge, the item's price, the subtotal), cleared on add or cancel; the queue keeps a
// series of taps to a few requests and always sends the last state; a display without the block works as before.
// jsdom with Supabase stubs; synthetic data only, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {loadModule} from './load-module.mjs';
import {mountKitchen} from './mount-kitchen.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const M=await loadModule('../src/customerDisplayModel.ts');
const D=await loadModule('../src/customerDisplayDraft.ts');

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a';
const PRODUCT_ID='aaaaaaaa-0000-4000-8000-000000000001';
const SQUARE=`${TENANT}/bbbbbbbb-0000-4000-8000-000000000001-square.webp`;
const CUSTOMER=['Max Mustermann','0170 1234567','Klingel defekt','ohne Zwiebeln bitte'];

const SAUCE={
 groups:[{id:'sauce',name:'Soße',minSelections:1,maxSelections:1,isRequired:true,freeSelectionCount:0},
  {id:'extras',name:'Extras',minSelections:0,maxSelections:null,isRequired:false,freeSelectionCount:0}],
 items:[{id:'knoblauch',groupId:'sauce',name:'Knoblauch',chargeCents:0,taxRate:7,maxQuantity:1},
  {id:'scharf',groupId:'sauce',name:'Scharf',chargeCents:0,taxRate:7,maxQuantity:1},
  {id:'kaese',groupId:'extras',name:'Extra Käse',chargeCents:50,taxRate:7,maxQuantity:3}],
};
const MENU={
 priceCents:1290,
 slots:{
  groups:[{id:'main',name:'Hauptgericht',minSelections:1,maxSelections:1,isRequired:true,freeSelectionCount:0},
   {id:'drink',name:'Getränk',minSelections:1,maxSelections:1,isRequired:true,freeSelectionCount:0}],
  items:[{id:'s-brot',groupId:'main',name:'Köfte im Brot',linkedProductId:'brot',chargeCents:0,taxRate:7,maxQuantity:1},
   {id:'s-ayran',groupId:'drink',name:'Ayran',linkedProductId:'ayran',chargeCents:0,taxRate:7,maxQuantity:1},
   {id:'s-cola',groupId:'drink',name:'Cola',linkedProductId:'cola',chargeCents:50,taxRate:19,maxQuantity:1}],
 },
 products:{brot:{priceCents:890,taxRate:7,options:SAUCE},ayran:{priceCents:250,taxRate:7,options:{groups:[],items:[]}},
  cola:{priceCents:290,taxRate:19,options:{groups:[],items:[]}}},
};
const draft=(over={})=>({product:{id:PRODUCT_ID,name:'Köfte im Brot'},basePriceCents:850,config:SAUCE,menu:null,optionIds:[],componentOptions:[],stepKey:'sauce',...over});

// ---------------------------------------------------------------------------------------------
// The block (pure)
// ---------------------------------------------------------------------------------------------
test('building: a product with its picture, base price, each choice with its surcharge (repeats together), price and step',()=>{
 const b=D.displayBuilding(draft({optionIds:['kaese','knoblauch','kaese'],stepKey:'extras'}),{kind:'photo',path:SQUARE});
 assert.deepEqual(b,{kind:'product',productId:PRODUCT_ID,name:'Köfte im Brot',image:{bucket:'product-images',path:SQUARE},
  baseCents:850,priceCents:950,step:'Extras',choices:[{group:'Soße',text:'Knoblauch',cents:0},{group:'Extras',text:'2× Extra Käse',cents:100}]});
 // Just opened: nothing chosen yet, the first step, the base price.
 assert.deepEqual(D.displayBuilding(draft(),null),{kind:'product',productId:PRODUCT_ID,name:'Köfte im Brot',baseCents:850,priceCents:850,step:'Soße',choices:[]});
});

test('building: a menu part by part (slot surcharge), the product\'s own options under it; the price as the sheet shows it',()=>{
 const b=D.displayBuilding(draft({product:{id:PRODUCT_ID,name:'Köfte Menü'},config:null,menu:MENU,optionIds:['s-cola','s-brot'],
  componentOptions:[[],['scharf','kaese']],stepKey:'slot:drink'}),{kind:'banner',path:`${TENANT}/card.webp`});
 assert.equal(b.kind,'menu');
 assert.deepEqual(b.image,{bucket:'menu-banners',path:`${TENANT}/card.webp`});
 assert.deepEqual(b.choices,[{group:'Hauptgericht',text:'Köfte im Brot',cents:0},{group:'Soße',text:'Scharf',cents:0,sub:true},
  {group:'Extras',text:'Extra Käse',cents:50,sub:true},{group:'Getränk',text:'Cola',cents:50}]);
 assert.equal(b.priceCents,1290+50+50);
 assert.equal(b.baseCents,1290);
 assert.equal(b.step,'Getränk');
});

// A menu priced as the sum of its chosen products (minus an amount or a percent): no base line, each product with its
// own single price, the discount as a line; the lines add up to the item price, which is what the cart line gets.
const Menus=await loadModule('../../../packages/orders/src/menus.ts');
const C=await loadModule('../src/counterModel.ts');
test('building: a sum-priced menu has no base line; each product shows its own price, the discount is a line, all add up',()=>{
 for(const [mode,extra] of [['sum_minus_amount',{pricingAmountCents:145}],['sum_minus_percent',{pricingPercent:10}]]){
  const menu={...MENU,pricingMode:mode,...extra};
  const optionIds=['s-cola','s-brot'],componentOptions=[[],['knoblauch','kaese']];
  const b=D.displayBuilding(draft({product:{id:PRODUCT_ID,name:'Spar-Menü'},config:null,menu,optionIds,componentOptions,stepKey:'slot:drink'}),null);
  const sel=Menus.menuSelection(menu,{optionIds,componentOptions});
  assert.ok(sel.ok,mode);
  assert.equal(b.priceCents,sel.menuPriceCents+sel.chargeCents,`${mode}: the price the cart line gets`);
  assert.equal(b.noBase,true,mode);
  assert.equal(b.baseCents,0,mode);
  const discount=mode==='sum_minus_amount'?-145:-118;
  assert.deepEqual(b.choices,[{group:'Hauptgericht',text:'Köfte im Brot',cents:890},{group:'Soße',text:'Knoblauch',cents:0,sub:true},
   {group:'Extras',text:'Extra Käse',cents:50,sub:true},
   {group:'Getränk',text:'Cola',cents:290},{group:'',text:D.MENU_DISCOUNT_TEXT,cents:discount}],mode);
  assert.equal(b.choices.reduce((s,c)=>s+c.cents,0),b.priceCents,`${mode}: the lines add up to the price`);
  // Just opened, nothing chosen: no lines, nothing to add up.
  const empty=D.displayBuilding(draft({product:{id:PRODUCT_ID,name:'Spar-Menü'},config:null,menu,optionIds:[],componentOptions:[],stepKey:'slot:main'}),null);
  assert.deepEqual([empty.priceCents,empty.choices,empty.noBase],[0,[],true],mode);
 }
 // A fixed-price menu keeps its base line and surcharges (unchanged).
 assert.equal(D.displayBuilding(draft({config:null,menu:MENU,optionIds:['s-brot'],componentOptions:[[]]}),null).noBase,undefined);
 // The cleaning keeps a negative discount line and noBase only as true.
 const kept=M.cleanBuilding({name:'X',noBase:true,choices:[{text:D.MENU_DISCOUNT_TEXT,cents:-145}]});
 assert.equal(kept.noBase,true);assert.equal(kept.choices[0].cents,-145);
 assert.equal(M.cleanBuilding({name:'X',noBase:'yes'}).noBase,undefined);
});

test('building: the Pfand of one unit, as the cart line gets it on add (product, linked options, menu units)',()=>{
 const deposits=new Map([[PRODUCT_ID,25],['cola',25],['ayran',15]]);
 assert.equal(D.displayBuilding(draft({optionIds:['knoblauch']}),null,deposits).depositCents,25,'the product\'s own');
 assert.equal(D.displayBuilding(draft(),null,new Map()).depositCents,undefined,'none: no field');
 // An option linked to a product with Pfand (e.g. a drink as an extra), chosen twice.
 const withDrink={...SAUCE,items:[...SAUCE.items,{id:'x-ayran',groupId:'extras',name:'Ayran',linkedProductId:'ayran',chargeCents:200,taxRate:7,maxQuantity:2}]};
 assert.equal(D.displayBuilding(draft({config:withDrink,optionIds:['x-ayran','knoblauch','x-ayran']}),null,deposits).depositCents,25+15+15);
 // A menu: its chosen units' products, as Counter.tsx confirmDraft counts them (menuSelection's options).
 const optionIds=['s-brot','s-cola'],componentOptions=[['knoblauch'],[]];
 const menuId='aaaaaaaa-0000-4000-8000-000000000002';
 const b=D.displayBuilding({product:{id:menuId,name:'Köfte Menü'},basePriceCents:0,config:null,menu:MENU,optionIds,componentOptions,stepKey:''},null,deposits);
 const sel=Menus.menuSelection(MENU,{optionIds,componentOptions});
 const onAdd=C.counterLineDeposit(menuId,sel.options.map(o=>'productId' in o?o.productId
  :Object.values(MENU.products).flatMap(p=>p.options.items).find(i=>i.id===o.id)?.linkedProductId),deposits);
 assert.equal(b.depositCents,onAdd);
 assert.equal(b.depositCents,25);
 assert.equal(M.cleanBuilding({name:'X',depositCents:-5}).depositCents,undefined,'a negative deposit is dropped');
});

test('building picture: only a public Storage object (bucket + path), never another address',()=>{
 assert.deepEqual(D.displayImage({kind:'url',url:`https://x.supabase.co/storage/v1/object/public/product-images/${SQUARE}?v=2`}),{bucket:'product-images',path:SQUARE});
 assert.equal(D.displayImage({kind:'url',url:'https://cdn.example/photo.jpg'}),undefined);
 assert.equal(D.displayImage({kind:'url',url:'https://x.supabase.co/storage/v1/object/public/customer-display-flyers/a/b.png'}),undefined);
 assert.equal(D.displayImage(null),undefined);
 // The model drops what the display may not load.
 assert.equal(M.cleanBuilding({name:'X',image:{bucket:'product-images',path:'https://evil.example/x.png'}}).image,undefined);
 assert.equal(M.cleanBuilding({name:'X',image:{bucket:'avatars',path:SQUARE}}).image,undefined);
});

// ---------------------------------------------------------------------------------------------
// The state
// ---------------------------------------------------------------------------------------------
const line={key:'c-1',productId:'p-1',name:'Ayran',quantity:1,optionIds:[],componentOptions:[],preparationNote:'ohne Zwiebeln bitte',unitCents:250,isMenu:false,isFree:false,taxRate:7};
test('state: the block on top of the cart; an empty cart with a block is "cart"; it ends "Danke"; a phone order shows nothing',()=>{
 const building=D.displayBuilding(draft({optionIds:['knoblauch']}),null);
 const s=M.displayStateFromCounter({cart:[line],when:'now',payOpen:null,thanksOrderNumber:null,building});
 assert.equal(s.phase,'cart');
 assert.equal(s.items.length,1);
 assert.equal(s.totalCents,250,'the cart total stays the cart\'s');
 assert.equal(s.building.name,'Köfte im Brot');
 for(const text of CUSTOMER)assert.ok(!JSON.stringify(s).includes(text),text);
 assert.deepEqual(M.displayStateFromCounter({cart:[],when:'now',payOpen:null,thanksOrderNumber:12,building}),
  {phase:'cart',items:[],totalCents:0,depositCents:0,building},'the next sale started: no more "Danke"');
 assert.deepEqual(M.displayStateFromCounter({cart:[],when:'later',payOpen:null,thanksOrderNumber:null,building}),{phase:'idle'});
 assert.deepEqual(M.displayStateFromCounter({cart:[],when:'now',payOpen:null,thanksOrderNumber:null,building:null}),{phase:'idle'});
 assert.ok(!('building' in M.displayStateFromCounter({cart:[line],when:'now',payOpen:null,thanksOrderNumber:null})),'no block without a draft');
 // The display: a block alone is a cart screen; without one an empty cart stays idle (as before).
 assert.equal(M.displayScreen({phase:'cart',items:[],building},0),'cart');
 assert.equal(M.displayScreen({phase:'cart',items:[]},0),'idle');
 const v=M.parseDisplayView({tenantId:TENANT,state:{phase:'cart',items:[],building:{name:'',priceCents:5}}});
 assert.equal(v.state.building,undefined,'a block without a name is dropped');
 assert.equal(M.parseDisplayView({tenantId:TENANT,state:{phase:'thanks',orderNumber:3,building}}).state.building,undefined,'never on "Danke"');
});

// ---------------------------------------------------------------------------------------------
// The queue (fake clock)
// ---------------------------------------------------------------------------------------------
function clock(){
 let now=0;const timers=new Map();let id=0;
 return {
  timers:{setTimeout:(fn,ms)=>{timers.set(++id,{at:now+ms,fn});return id},clearTimeout:h=>timers.delete(h),now:()=>now},
  async advance(ms){
   const end=now+ms;
   for(;;){
    const next=[...timers.entries()].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
    if(!next)break;
    now=next[1].at;timers.delete(next[0]);next[1].fn();
    for(let i=0;i<5;i++)await Promise.resolve();
   }
   now=end;for(let i=0;i<5;i++)await Promise.resolve();
  },
 };
}

test('queue: a quick series of taps is one request with the last state; a long series still goes out every PUBLISH_MAX_WAIT_MS',async()=>{
 const c=clock();const sent=[];
 const q=D.publishQueue(async json=>{sent.push(json)},c.timers);
 for(const s of ['a','b','c','d'])  {q.push(s);await c.advance(50);}
 assert.deepEqual(sent,[],'nothing while the taps go on');
 await c.advance(D.PUBLISH_DELAY_MS);
 assert.deepEqual(sent,['d'],'one request, the last state');
 q.push('d');await c.advance(1000);
 assert.deepEqual(sent,['d'],'the same state again is not sent');
 // A tap every 150 ms for 3 seconds: at most one request per PUBLISH_MAX_WAIT_MS, and the last state at the end.
 sent.length=0;
 for(let i=0;i<20;i++){q.push(`t${i}`);await c.advance(150);}
 await c.advance(D.PUBLISH_DELAY_MS);
 assert.ok(sent.length>=3&&sent.length<=Math.ceil(20*150/D.PUBLISH_MAX_WAIT_MS)+1,`requests: ${sent.length}`);
 assert.equal(sent.at(-1),'t19','the final state');
 q.stop();q.push('x');await c.advance(1000);
 assert.equal(sent.at(-1),'t19','nothing after stop');
});

test('queue: one request at a time; a change meanwhile goes out after it, so an older state never overtakes a newer one',async()=>{
 const c=clock();const sent=[];let release;
 const q=D.publishQueue(json=>{sent.push(json);return new Promise(r=>{release=r})},c.timers);
 q.push('open');await c.advance(D.PUBLISH_DELAY_MS);
 assert.deepEqual(sent,['open']);
 q.push('sauce');await c.advance(D.PUBLISH_DELAY_MS);
 q.push('added');await c.advance(D.PUBLISH_DELAY_MS);
 assert.deepEqual(sent,['open'],'waits for the request in flight');
 release();await c.advance(0);
 assert.deepEqual(sent,['open','added'],'then the latest state only');
 release();await c.advance(0);
 // flush (heartbeat, "refresh") sends the current state again at once.
 q.flush();await c.advance(0);
 assert.deepEqual(sent,['open','added','added']);
 release();
 // A failed request does not stop the queue.
 const c2=clock();const sent2=[];
 const q2=D.publishQueue(async json=>{sent2.push(json);if(json==='a')throw new Error('offline')},c2.timers);
 q2.push('a');await c2.advance(D.PUBLISH_DELAY_MS);q2.push('b');await c2.advance(D.PUBLISH_DELAY_MS);
 assert.deepEqual(sent2,['a','b']);
});

// ---------------------------------------------------------------------------------------------
// The Theke (kitchen host, jsdom): open, each choice, add, cancel
// ---------------------------------------------------------------------------------------------
const CATEGORIES=[{id:'cat-1',name:'Köfte',slug:'koefte',sort_order:1}];
const PRODUCTS=[{id:PRODUCT_ID,category_id:'cat-1',name:'Köfte im Brot',description:null,price_cents:850,selling_price_gross_cents:850,image_url:null,
 image_square_path:SQUARE,is_available:true,is_sold_out:false,coming_soon:false,available_from:null,archived_at:null,sort_order:1,tax_rate:7,deposit_cents:25}];
const RESULTS={tenant_users:[{tenant_id:TENANT}],tenants:{name:'Köfteman'},orders:[],categories:CATEGORIES,products:PRODUCTS};
const rpcCalls=[];
const db={
 auth:{async getUser(){return {data:{user:{id:'u-kitchen',email:'kueche@example.test'}}}},
  onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}}},async signOut(){return {error:null}},
  async getSession(){return {data:{session:{access_token:'jwt-u-kitchen'}}}}},
 from(table){const q={};for(const m of ['select','eq','neq','in','order','limit','gte','lt','is','not','or','filter','range'])q[m]=()=>q;
  q.maybeSingle=async()=>({data:RESULTS[table]??null,error:null});q.single=q.maybeSingle;
  q.then=(resolve,reject)=>Promise.resolve({data:Array.isArray(RESULTS[table])?RESULTS[table]:[],error:null}).then(resolve,reject);return q},
 async rpc(name,args){rpcCalls.push({name,args:structuredClone(args)});
  if(name==='get_tenant_access_v1')return {data:{role:'kitchen',tenantActive:true},error:null};
  if(name==='get_product_options_v1')return {data:SAUCE,error:null};
  if(name==='publish_customer_display_v1')return {data:1,error:null};
  return {data:null,error:null}},
 channel(){const c={on:()=>c,subscribe:()=>c};return c},removeChannel(){},
 storage:{from(){return {createSignedUrl:async()=>({data:null,error:null}),getPublicUrl:()=>({data:{publicUrl:''}})}}},
};
const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});
const published=()=>rpcCalls.filter(c=>c.name==='publish_customer_display_v1');
const lastState=()=>published().at(-1)?.args.p_state;
const settle=p=>p.wait(D.PUBLISH_DELAY_MS+250);

async function type(p,input,value){
 const {act}=require('react');
 await act(async()=>{
  const setter=Object.getOwnPropertyDescriptor(p.win.HTMLInputElement.prototype,'value').set;
  setter.call(input,value);input.dispatchEvent(new p.win.Event('input',{bubbles:true}));
 });
 await p.wait(50);
}

test('Theke: opening a product shows it at once; each choice follows with its surcharge; add or cancel clears it; never the note',async()=>{
 rpcCalls.length=0;
 const p=await mountKitchen({db,hash:'#theke',api:path=>path==='/api/sumup/theke-status'?json({readerReady:false,enabled:false,connected:true,readerName:null}):undefined});
 try{
  await settle(p);
  assert.deepEqual(lastState(),{phase:'idle'});
  const field=label=>p.$$('.theke-field').find(f=>f.textContent.startsWith(label))?.querySelector('input');
  await type(p,field('Name'),'Max Mustermann');
  const tile=()=>p.$$('.theke-tile').find(b=>b.textContent.includes('Köfte im Brot'));
  await p.click(tile());
  await settle(p);
  let s=lastState();
  assert.equal(s.phase,'cart','an empty cart with the product being put together');
  assert.deepEqual(s.items,[]);
  assert.deepEqual(s.building,{kind:'product',productId:PRODUCT_ID,name:'Köfte im Brot',image:{bucket:'product-images',path:SQUARE},
   baseCents:850,priceCents:850,depositCents:25,step:'Extras',choices:[]});
  // Each choice as it is tapped, several taps quickly: few requests, the last state.
  const before=published().length;
  const opt=name=>p.$$('.theke-sheet .theke-opt').find(b=>b.textContent.includes(name));
  await p.click(p.$$('.theke-sheet button').find(b=>b.getAttribute('aria-label')==='Extra Käse hinzufügen'));
  await p.click(p.$$('.theke-sheet button').find(b=>b.getAttribute('aria-label')==='Extra Käse hinzufügen'));
  await p.click(p.$$('.theke-sheet .theke-cfg-step').find(b=>b.textContent.includes('Soße')));
  await p.click(opt('Knoblauch'));
  await settle(p);
  s=lastState();
  assert.deepEqual(s.building.choices.map(c=>[c.group,c.text,c.cents]).sort(),[['Extras','2× Extra Käse',100],['Soße','Knoblauch',0]]);
  assert.equal(s.building.priceCents,950);
  assert.equal(s.building.step,'Soße');
  assert.ok(published().length-before<=3,`requests for four quick taps: ${published().length-before}`);
  // The sheet's kitchen note never leaves the Theke.
  await type(p,p.win.document.querySelector('.theke-note-field input'),'ohne Zwiebeln bitte');
  await settle(p);
  // What the display adds up while choosing: cart + price + Pfand of the product being configured.
  const before_=lastState();
  const shownBefore=before_.totalCents+before_.building.priceCents+(before_.building.depositCents??0);
  assert.equal(before_.building.depositCents,25,'the product\'s Pfand');
  // Add: the line is in the cart, the block is gone.
  await p.click(p.$$('.theke-sheet button').find(b=>/^Hinzufügen/.test(b.textContent.trim())));
  await settle(p);
  s=lastState();
  assert.equal(s.items.length,1);
  assert.equal(s.items[0].unitCents,950);
  assert.ok(!('building' in s),'the block stays after adding');
  assert.equal(s.depositCents,25);
  assert.equal(s.totalCents,shownBefore,'the subtotal shown while choosing is the total after adding (no jump by the Pfand)');
  // Open again and cancel: on top of the cart while open, gone after "Abbrechen"; the cart stays.
  await p.click(tile());
  await settle(p);
  assert.equal(lastState().building?.name,'Köfte im Brot');
  assert.equal(lastState().items.length,1,'the cart stays visible');
  await p.click(p.$$('.theke-sheet button').find(b=>b.textContent.trim()==='Abbrechen'));
  await settle(p);
  s=lastState();
  assert.ok(!('building' in s),'cancel leaves the block');
  assert.equal(s.items.length,1);
  for(const c of published())for(const text of CUSTOMER)assert.ok(!JSON.stringify(c.args).includes(text),`${text} was sent to the display`);
 }finally{await p.done()}
});

// ---------------------------------------------------------------------------------------------
// The display page
// ---------------------------------------------------------------------------------------------
const Display=await loadModule('../src/CustomerDisplay.tsx');
const TOKEN='ab'.repeat(32);
async function mountDisplay(answer){
 const {JSDOM}=require('jsdom');
 const win=new JSDOM('<!doctype html><body><div id="root"></div></body>',{url:'https://kueche.koefteman.example/kundendisplay',pretendToBeVisual:true}).window;
 win.HTMLElement.prototype.scrollIntoView=()=>{};
 win.localStorage.setItem(M.DISPLAY_TOKEN_STORAGE,TOKEN);
 const keys=['window','document','localStorage','navigator','HTMLElement','Node','IS_REACT_ACT_ENVIRONMENT'];
 const saved=Object.fromEntries(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of keys)Object.defineProperty(globalThis,key,{value:key==='IS_REACT_ACT_ENVIRONMENT'?true:win[key],configurable:true,writable:true});
 const prevFetch=globalThis.fetch;
 globalThis.fetch=async input=>json(await answer(String(input).split('/').pop()));
 const React=require('react');const {createRoot}=require('react-dom/client');
 const root=createRoot(win.document.getElementById('root'));
 const settleDisplay=()=>React.act(()=>new Promise(resolve=>setTimeout(resolve,20)));
 await React.act(async()=>{root.render(React.createElement(Display.default,{config:{supabaseUrl:'https://supabase.mock/rest/v1/',anonKey:'anon-mock'}}))});
 await settleDisplay();await settleDisplay();
 return {win,settle:settleDisplay,text:()=>win.document.body.textContent,
  async done(){await React.act(async()=>root.unmount());globalThis.fetch=prevFetch;for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()}};
}
const VIEW=state=>({tenantId:TENANT,tenantName:'Köfteman',hints:[],state,ageSeconds:1,signup:null});
const BUILDING={kind:'menu',productId:PRODUCT_ID,name:'Köfte Menü',image:{bucket:'product-images',path:SQUARE},baseCents:1290,priceCents:1390,step:'Getränk',
 choices:[{group:'Hauptgericht',text:'Köfte im Brot',cents:0},{group:'Extras',text:'Extra Käse',cents:50,sub:true},{group:'Getränk',text:'Cola',cents:50}]};

test('display: "Wird zusammengestellt" on top with picture, base price, each choice and surcharge, the item price; subtotal with the cart',async()=>{
 let state={phase:'cart',items:[{name:'Ayran',details:[],quantity:1,unitCents:250,lineCents:250}],totalCents:250,depositCents:0,building:BUILDING};
 const d=await mountDisplay(name=>name==='get_customer_display_v1'?VIEW(state):{});
 try{
  const doc=d.win.document;
  const card=doc.querySelector('.cd-building');
  assert.ok(card,'no building card');
  assert.ok(doc.querySelector('.cd-list').firstElementChild===card,'the block is not on top of the cart');
  assert.match(card.textContent,/Wird zusammengestellt · Getränk/);
  assert.equal(card.querySelector('.cd-building-name').textContent,'Köfte Menü');
  assert.equal(card.querySelector('.cd-building-base').textContent,'12,90 €');
  assert.equal(card.querySelector('.cd-building-price').textContent,'13,90 €');
  assert.equal(card.querySelector('.cd-building-photo').getAttribute('src'),`https://supabase.mock/storage/v1/object/public/product-images/${SQUARE}`);
  const choices=[...card.querySelectorAll('.cd-choice')];
  assert.deepEqual(choices.map(li=>li.textContent),['HauptgerichtKöfte im Brot','ExtrasExtra Käse+0,50 €','GetränkCola+0,50 €']);
  assert.ok(choices[1].classList.contains('sub'),'a product\'s own option is not under it');
  assert.ok(d.text().includes('Ayran'),'the cart is not visible');
  assert.match(doc.querySelector('.cd-sum-label').textContent,/^Zwischensumme/);
  assert.equal(doc.querySelector('.cd-total').textContent,'16,40 €');
  // Added: the block is gone, the line is in the list, the total is the "Summe" again.
  state={phase:'cart',items:[...state.items,{name:'Köfte Menü',details:['Köfte im Brot (Extra Käse)','Cola'],quantity:1,unitCents:1390,lineCents:1390}],totalCents:1640,depositCents:0};
  await new Promise(r=>setTimeout(r,M.DISPLAY_POLL_MS+50));await d.settle();
  assert.equal(doc.querySelector('.cd-building'),null);
  assert.match(doc.querySelector('.cd-sum-label').textContent,/^Summe/);
  assert.equal(doc.querySelector('.cd-total').textContent,'16,40 €');
  // The first product of a sale, the cart still empty: the cart screen with the block, not the slideshow.
  state={phase:'cart',items:[],totalCents:0,depositCents:0,building:{...BUILDING,image:undefined,choices:[]}};
  await new Promise(r=>setTimeout(r,M.DISPLAY_POLL_MS+50));await d.settle();
  assert.ok(doc.querySelector('.cd-cart .cd-building'),'an empty cart with a block shows no cart screen');
  assert.equal(doc.querySelector('.cd-building-photo'),null,'a picture without one');
  // Cancelled: back to the slideshow.
  state={phase:'idle'};
  await new Promise(r=>setTimeout(r,M.DISPLAY_POLL_MS+50));await d.settle();
  assert.ok(doc.querySelector('.cd-idle'),'not idle after cancel');
 }finally{await d.done()}
});

test('display: a sum-priced menu shows no base line, each product\'s own price and the discount; the subtotal and Pfand hold the product being configured',async()=>{
 const building={kind:'menu',name:'Spar-Menü',baseCents:0,priceCents:1085,depositCents:25,noBase:true,step:'Getränk',
  choices:[{group:'Hauptgericht',text:'Köfte im Brot',cents:890},{group:'Extras',text:'Extra Käse',cents:50,sub:true},
   {group:'Getränk',text:'Cola',cents:290},{group:'',text:'Menü-Rabatt',cents:-145}]};
 let state={phase:'cart',items:[{name:'Ayran',details:[],quantity:1,unitCents:250,lineCents:250}],totalCents:265,depositCents:15,building};
 const d=await mountDisplay(name=>name==='get_customer_display_v1'?VIEW(state):{});
 try{
  const doc=d.win.document;
  const card=doc.querySelector('.cd-building');
  assert.equal(card.querySelector('.cd-building-base'),null,'a base line for a sum-priced menu');
  assert.equal(card.querySelector('.cd-building-price').textContent,'10,85 €');
  assert.deepEqual([...card.querySelectorAll('.cd-choice-price')].map(e=>e.textContent),['8,90 €','+0,50 €','2,90 €','−1,45 €']);
  assert.ok(card.querySelectorAll('.cd-choice-price')[3].classList.contains('minus'));
  // Zwischensumme: cart 2,65 € (with its 0,15 € Pfand) + 10,85 € + 0,25 € Pfand of the menu; the note holds both deposits.
  assert.equal(doc.querySelector('.cd-total').textContent,'13,75 €');
  assert.match(doc.querySelector('.cd-sum-label').textContent,/^Zwischensumme.*inkl\. 0,40 € Pfand/);
  // Added: the same total and the same Pfand, now as "Summe".
  state={phase:'cart',items:[...state.items,{name:'Spar-Menü',details:[],quantity:1,unitCents:1085,lineCents:1085}],totalCents:1375,depositCents:40};
  await new Promise(r=>setTimeout(r,M.DISPLAY_POLL_MS+50));await d.settle();
  assert.equal(doc.querySelector('.cd-total').textContent,'13,75 €');
  assert.match(doc.querySelector('.cd-sum-label').textContent,/^Summe.*inkl\. 0,40 € Pfand/);
  // A fixed-price menu keeps its base line and "+" surcharges.
  state={phase:'cart',items:[],totalCents:0,depositCents:0,building:BUILDING};
  await new Promise(r=>setTimeout(r,M.DISPLAY_POLL_MS+50));await d.settle();
  assert.equal(doc.querySelector('.cd-building-base').textContent,'12,90 €');
  assert.deepEqual([...doc.querySelectorAll('.cd-choice-price')].map(e=>e.textContent),['+0,50 €','+0,50 €']);
 }finally{await d.done()}
});

test('display: a state without the block (an older Theke or database) shows the cart exactly as before; a bad block is ignored',async()=>{
 const state={phase:'cart',items:[{name:'Ayran',details:[],quantity:1,unitCents:250,lineCents:250}],totalCents:250,depositCents:0,
  building:{name:42,image:{bucket:'product-images',path:'javascript:alert(1)'}}};
 const d=await mountDisplay(name=>name==='get_customer_display_v1'?VIEW(state):{});
 try{
  assert.equal(d.win.document.querySelector('.cd-building'),null);
  assert.match(d.win.document.querySelector('.cd-sum-label').textContent,/^Summe/);
  assert.equal(d.win.document.querySelector('.cd-total').textContent,'2,50 €');
 }finally{await d.done()}
});
