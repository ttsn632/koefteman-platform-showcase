// The kitchen page on kueche.koefteman.example (src/KitchenApp.tsx, docs/KUECHE_SUBDOMAIN.md): the tabs Übersicht, Bestellungen,
// Theke, Küche, Temperaturen and Stempeluhr, nothing else (no "Mein Personalbogen"); Küche is the default, the open tab is kept in the address hash,
// the links inside the pages lead only to these tabs, and the Theke there sends a card payment to the SumUp Solo when the
// Cloud API is on (theke-status: reader ready), otherwise it takes cards by hand.
// jsdom with a Supabase stub; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';
import {mountKitchen} from './mount-kitchen.mjs';

const model=await loadModule('../src/kitchenHostModel.ts');

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a';
const base={tenant_id:TENANT,created_at:new Date().toISOString(),order_type:'pickup',payment_method:'cash',payment_status:'pending',total_cents:900,
 delivery_fee_cents:0,customer_phone:null,customer_email:null,delivery_address:null,notes:null,channel:'online'};
const ORDERS=[{...base,id:'order-1',order_number:'48236',customer_name:'Deniz Kaya',status:'confirmed'},
 {...base,id:'order-2',order_number:'48235',customer_name:'Jörg Müller',status:'ready'},
 // A Theke order (never on the Küche board, so no kitchen step on this host either) and an unpaid phone order (on the
 // board as "Telefon · unbezahlt" since 13.11.2026).
 {...base,id:'order-3',order_number:'48234',customer_name:'Ayşe Yılmaz',status:'confirmed',channel:'counter'},
 {...base,id:'order-4',order_number:'48233',customer_name:'Murat Demir',status:'in_preparation',channel:'phone'}];
const CATEGORIES=[{id:'cat-1',name:'Köfte',slug:'koefte',sort_order:1}];
const PRODUCTS=[{id:'prod-1',category_id:'cat-1',name:'Köfte im Brot',description:null,price_cents:850,selling_price_gross_cents:850,image_url:null,
 image_square_path:null,is_available:true,is_sold_out:false,coming_soon:false,available_from:null,archived_at:null,sort_order:1,tax_rate:7,deposit_cents:0}];
const RESULTS={tenant_users:[{tenant_id:TENANT}],tenants:{name:'Köfteman'},orders:ORDERS,categories:CATEGORIES,products:PRODUCTS};
// The RPCs the page called (name and arguments), for the Theke's sale.
const rpcCalls=[];
const db={
 auth:{async getUser(){return {data:{user:{id:'u-kitchen',email:'kueche@example.test'}}}},
  onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}}},async signOut(){return {error:null}},
  async getSession(){return {data:{session:{access_token:'jwt-u-kitchen'}}}}},
 from(table){const q={};for(const m of ['select','eq','neq','in','order','limit','gte','lt','is','not','or','filter','range'])q[m]=()=>q;
  q.maybeSingle=async()=>({data:RESULTS[table]??null,error:null});q.single=q.maybeSingle;
  q.then=(resolve,reject)=>Promise.resolve({data:Array.isArray(RESULTS[table])?RESULTS[table]:[],error:null}).then(resolve,reject);return q},
 async rpc(name,args){rpcCalls.push({name,args});
  if(name==='get_tenant_access_v1')return {data:{role:'kitchen',tenantActive:true},error:null};
  // "Kasse heute" (get_kitchen_till_today_v1): today's aggregates only.
  if(name==='get_kitchen_till_today_v1')return {data:{day:'2026-12-02',since:'2026-12-01T23:00:00Z',cashCents:12350,cardCents:4800,onlineCents:2700,totalCents:19850,orders:14,cancelled:1},error:null};
  if(name==='get_product_options_v1')return {data:{groups:[],items:[]},error:null};
  // No orderId: the sale is booked, but the stub has no receipt to print (printing is the Worker test's part).
  if(name==='create_counter_order_v1')return {data:{orderId:'',orderNumber:48240,totalCents:args.p_context.expectedTotalCents},error:null};
  return {data:null,error:null}},
 channel(){const c={on:()=>c,subscribe:()=>c};return c},removeChannel(){},
};

const mount=(hash='',api)=>mountKitchen({db,hash,api});
const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});

test('kitchen page: exactly the tabs Übersicht, Bestellungen, Theke, Küche, Temperaturen, Stempeluhr; Küche is open first; no Personalbogen',async()=>{
 const p=await mount();
 try{
  assert.deepEqual(p.tabs(),['Übersicht','Bestellungen','Theke','Küche','Temperaturen','Stempeluhr']);
  assert.deepEqual(p.current(),['Küche']);
  assert.equal(p.win.location.hash,'');
  assert.ok(p.button('Abmelden'),'sign-out missing');
  assert.ok(!p.win.document.body.textContent.includes('Personalbogen'),'Personalbogen shown on the kitchen page');
 }finally{await p.done()}
});

test('kitchen page: Übersicht and Bestellungen open in place and are kept in the address; nothing calls a Worker route',async()=>{
 const p=await mount();
 try{
  await p.click(p.button('Übersicht'));
  assert.deepEqual(p.current(),['Übersicht']);
  assert.equal(p.win.location.hash,'#uebersicht');
  assert.ok(p.main().querySelector('.overview-page'),'Übersicht not rendered');
  // The kitchen role sees no revenue on the Übersicht.
  assert.ok(!p.main().textContent.includes('Umsatz'),'Umsatz on the Übersicht');
  await p.click(p.button('Bestellungen'));
  assert.deepEqual(p.current(),['Bestellungen']);
  assert.equal(p.win.location.hash,'#bestellungen');
  assert.ok(p.main().textContent.includes('Deniz Kaya'),'Bestellungen list not rendered');
  await p.click(p.button('Küche'));
  assert.deepEqual(p.current(),['Küche']);
  assert.equal(p.win.location.hash,'');
  assert.deepEqual(p.fetched,[]);
 }finally{await p.done()}
});

test('kitchen page: a reload or the PassPRNT return opens the tab of the address; an unknown hash is the board',async()=>{
 for(const [hash,tab] of [['#bestellungen','Bestellungen'],['#uebersicht','Übersicht'],['#theke','Theke'],['#temperaturen','Temperaturen'],['#personalbogen','Küche'],['#myStaffForm','Küche']]){
  const p=await mount(hash);
  try{assert.deepEqual(p.current(),[tab],hash)}finally{await p.done()}
 }
});

test('kitchen page: links on the Übersicht lead only to the kitchen tabs (board tiles Küche and Theke, an order in Bestellungen)',async()=>{
 const p=await mount('#uebersicht');
 try{
  const tiles=()=>[...p.main().querySelectorAll('.board-tile')];
  assert.deepEqual(tiles().map(b=>b.querySelector('strong')?.textContent),['Küche','Theke']);
  await p.click(tiles()[1]);
  assert.deepEqual(p.current(),['Theke']);
  assert.equal(p.win.location.hash,'#theke');
  await p.click(p.button('Übersicht'));
  await p.click(p.button('Theke öffnen'));
  assert.deepEqual(p.current(),['Theke']);
  await p.click(p.button('Übersicht'));
  await p.click(tiles()[0]);
  assert.deepEqual(p.current(),['Küche']);
  await p.click(p.button('Übersicht'));
  // Jörg Müller's pickup is ready: its step opens that order in Bestellungen; Deniz Kaya's confirmed order opens the board.
  const handover=p.$$('.todo-row').find(r=>r.textContent.includes('Jörg Müller'))?.querySelector('button');
  await p.click(handover);
  assert.deepEqual(p.current(),['Bestellungen']);
  assert.ok(p.win.document.querySelector('.order-detail, .order-sheet')?.textContent.includes('Jörg Müller'),'the order is not opened');
  await p.click(p.button('Übersicht'));
  const prepare=p.$$('.todo-row').find(r=>r.textContent.includes('Deniz Kaya'))?.querySelector('button');
  await p.click(prepare);
  assert.deepEqual(p.current(),['Küche']);
 }finally{await p.done()}
});

test('kitchen page: Theke orders are no "zubereiten" step and not in the Küche tile, like the board; phone orders are on the board; Bestellungen lists all',async()=>{
 const p=await mount('#uebersicht');
 try{
  const todos=p.$$('.todo-row').map(r=>r.textContent);
  assert.ok(todos.some(t=>t.includes('Deniz Kaya')&&t.includes('zubereiten')),'the online order is not to prepare');
  for(const name of ['Ayşe Yılmaz','Murat Demir'])assert.ok(!todos.some(t=>t.includes(name)),`${name} in "Jetzt zu tun"`);
  const tile=p.main().querySelector('.board-tile');
  assert.equal(tile.querySelector('strong').textContent,'Küche');
  // The online order Deniz Kaya (confirmed) and the phone order Murat Demir (in preparation) are in work on the board;
  // the Theke order is not counted.
  assert.equal(tile.querySelector('span').textContent,'0 neu · 2 in Arbeit');
  await p.click(p.button('Küche'));
  const board=p.main().textContent;
  assert.ok(!board.includes('Ayşe Yılmaz'),'the Theke order on the Küche board');
  const phoneTicket=p.main().querySelector('[aria-label="Bestellung Nr. 48233"]');
  assert.ok(phoneTicket&&phoneTicket.textContent.includes('Murat Demir'),'the phone order is missing on the Küche board');
  assert.ok(phoneTicket.textContent.includes('Telefon · unbezahlt'),'phone order without the unpaid marker');
  await p.click(p.button('Bestellungen'));
  const list=p.main().textContent;
  for(const name of ['Deniz Kaya','Ayşe Yılmaz','Murat Demir'])assert.ok(list.includes(name),`${name} missing in Bestellungen`);
 }finally{await p.done()}
});

test('kitchen page: with the Cloud API off the Theke books a card sale typed on the terminal by hand, starts no Solo checkout and offers no owner actions',async()=>{
 rpcCalls.length=0;
 const p=await mount('#theke',path=>path==='/api/sumup/theke-status'?json({readerReady:false,enabled:false,connected:true,readerName:null}):undefined);
 try{
  assert.deepEqual(p.current(),['Theke']);
  assert.equal(p.win.document.querySelector('.kitchen-host').dataset.tab,'theke');
  const page=p.main().querySelector('.theke-page');
  assert.ok(page,'the Theke is not rendered');
  // Owner/admin and till-only actions stay off: no free position, no cash drawer without a sale.
  for(const word of ['Freie Position','Lade öffnen'])assert.ok(!page.textContent.includes(word),`${word} on the kitchen host`);
  const tile=p.$$('.theke-tile').find(b=>b.textContent.includes('Köfte im Brot'));
  await p.click(tile);
  await p.click(p.$$('.theke-pay-btn').find(b=>b.textContent.includes('Karte')));
  // The manual card sheet: amount, type it on the terminal, then "Karte bezahlt" (no Solo checkout, no "Problem am Solo?").
  const sheet=p.win.document.body.textContent;
  assert.ok(sheet.includes('Betrag am Kartenterminal'),'card sheet not open');
  assert.ok(sheet.includes('Betrag am Kartenterminal eintippen'),'not the manual card flow');
  for(const word of ['Solo','Erneut an Solo'])assert.ok(!sheet.includes(word),`${word} on the kitchen host`);
  await p.click(p.$$('button').find(b=>b.textContent.trim()==='Karte bezahlt'));
  const sale=rpcCalls.find(c=>c.name==='create_counter_order_v1');
  assert.ok(sale,'the sale was not booked');
  assert.equal(sale.args.p_payment_method,'card');
  assert.equal(sale.args.p_mark_paid,true);
  assert.equal(sale.args.p_channel,'counter');
  assert.deepEqual(sale.args.p_free_items,[]);
  // The Worker routes the sale touched: whether the Solo is ready (no) and the receipt kick; no Solo checkout.
  assert.ok(p.fetched.every(path=>path==='/api/sumup/theke-status'||path==='/api/hellocash/receipts/run'),`unexpected Worker calls: ${p.fetched.join(', ')}`);
  assert.ok(p.fetched.includes('/api/sumup/theke-status'),'the Solo status was not asked');
 }finally{await p.done()}
});

test('kitchen page: with the Cloud API on the Theke sends the card payment to the Solo and books the sale once SumUp reports it paid',async()=>{
 rpcCalls.length=0;
 const bodies=[];
 const p=await mount('#theke',(path,body)=>{
  bodies.push({path,body});
  if(path==='/api/sumup/theke-status')return json({readerReady:true,enabled:true,connected:true,readerName:'Theke'});
  if(path==='/api/sumup/checkout')return json({idempotencyKey:body.idempotencyKey,status:'successful',amountCents:body.amountCents,currency:'EUR',failureReason:null,bound:true});
  return undefined;
 });
 try{
  const tile=p.$$('.theke-tile').find(b=>b.textContent.includes('Köfte im Brot'));
  await p.click(tile);
  await p.click(p.$$('.theke-pay-btn').find(b=>b.textContent.includes('Karte')));
  const start=bodies.find(b=>b.path==='/api/sumup/checkout');
  assert.ok(start,'no Solo checkout started');
  assert.equal(start.body.tenantId,TENANT);
  assert.equal(start.body.amountCents,850);
  assert.equal(start.body.currency,'EUR');
  assert.match(start.body.idempotencyKey,/^[0-9a-f-]{36}$/);
  const sale=rpcCalls.find(c=>c.name==='create_counter_order_v1');
  assert.ok(sale,'the paid sale was not booked');
  assert.equal(sale.args.p_payment_method,'card');
  assert.equal(sale.args.p_mark_paid,true);
  assert.equal(rpcCalls.filter(c=>c.name==='create_counter_order_v1').length,1);
  // Only the Theke's Solo routes and the receipt kick, all allowed on the kitchen host.
  const allowed=['/api/sumup/theke-status','/api/sumup/checkout','/api/sumup/checkout/status','/api/sumup/checkout/cancel','/api/hellocash/receipts/run'];
  assert.ok(p.fetched.every(path=>allowed.includes(path)),`unexpected Worker calls: ${p.fetched.join(', ')}`);
 }finally{await p.done()}
});

test('tab model: the six tabs, their hashes and the default',()=>{
 assert.deepEqual(model.KITCHEN_TABS.map(t=>t.view),['overview','orders','theke','kitchen','haccp','timeClock']);
 assert.deepEqual([...model.KITCHEN_TAB_VIEWS],['overview','orders','theke','kitchen','haccp','timeClock']);
 assert.equal(model.kitchenTabFromHash('#stempeluhr'),'timeClock');
 assert.equal(model.kitchenTabHash('timeClock'),'#stempeluhr');
 assert.equal(model.KITCHEN_DEFAULT_TAB,'kitchen');
 assert.equal(model.kitchenTabFromHash('#uebersicht'),'overview');
 assert.equal(model.kitchenTabFromHash('#bestellungen'),'orders');
 assert.equal(model.kitchenTabFromHash('#theke'),'theke');
 assert.equal(model.kitchenTabFromHash('#temperaturen'),'haccp');
 assert.equal(model.kitchenTabHash('haccp'),'#temperaturen');
 for(const hash of ['','#','#myStaffForm','#kitchen','#Theke',null,undefined])assert.equal(model.kitchenTabFromHash(hash),'kitchen',String(hash));
 assert.equal(model.kitchenTabHash('orders'),'#bestellungen');
 assert.equal(model.kitchenTabHash('theke'),'#theke');
 assert.equal(model.kitchenTabHash('kitchen'),'');
 for(const view of ['myStaffForm','settings','delivery'])assert.equal(model.isKitchenTab(view),false,view);
 assert.equal(model.isKitchenTab('theke'),true);
});

test('kitchen page: the Übersicht shows "Kasse heute" from the narrow RPC (today only): cash large, card, online, paid orders without cancellations',async()=>{
 rpcCalls.length=0;
 const p=await mount('#uebersicht');
 try{
  const card=p.main().querySelector('.till-today');
  assert.ok(card,'"Kasse heute" missing on the kitchen Übersicht');
  assert.equal(card.querySelector('h2').textContent,'Kasse heute');
  const figures=[...card.querySelectorAll('.key-figure')].map(f=>[f.querySelector('.key-figure-label').textContent,f.querySelector('.key-figure-value').textContent]);
  assert.deepEqual(figures.map(f=>f[0]),['Bar in der Kasse','Karte (SumUp)','Online','Bestellungen']);
  assert.match(figures[0][1],/123,50/);
  assert.match(figures[1][1],/48,00/);
  assert.match(figures[2][1],/27,00/);
  assert.equal(figures[3][1],'14');
  assert.match(card.textContent,/1 storniert \(nicht mitgezählt\)/);
  // One call per read, with the business only: no day, no range, no order.
  const calls=rpcCalls.filter(c=>c.name==='get_kitchen_till_today_v1');
  assert.ok(calls.length>=1,'the RPC was not called');
  for(const c of calls)assert.deepEqual(Object.keys(c.args),['p_tenant_id']);
 }finally{await p.done()}
});

test('kitchen page: no sidebar; the tabs stand in the top bar (high contrast) with Abmelden on the right, the page below in the full width',async()=>{
 const p=await mount();
 try{
  const bar=p.win.document.querySelector('.kitchen-host-bar');
  assert.equal(bar.dataset.contrast,'high');
  assert.ok(bar.querySelector('.kitchen-host-tabs'),'the tabs are not in the top bar');
  assert.equal(p.$$('.kitchen-host-body > nav').length,0,'a sidebar beside the page');
  assert.equal(p.$$('.kitchen-host-tabs .kitchen-tab').length,6);
  assert.equal(bar.querySelector('.kitchen-host-actions .kitchen-host-signout')?.textContent,'Abmelden');
 }finally{await p.done()}
});
