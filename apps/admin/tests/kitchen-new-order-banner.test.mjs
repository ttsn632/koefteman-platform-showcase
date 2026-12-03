// The visual alert for new orders on kueche.koefteman.example (src/KitchenApp.tsx, NewOrderOverlay in useNewOrderAlerts.tsx):
// besides the sound, a big banner over whichever tab is open names each new order (number, Abholung/Lieferung) until
// someone taps an order (opens it under Bestellungen) or "Ausblenden"; several orders stack under one count; an order accepted
// anywhere leaves it by itself; the alarm settings' order types apply as for the sound. While the browser tab is in the
// background the title blinks and returns to the plain badge when the tab is in front again.
// jsdom with an in-memory Supabase stub; no network, no database.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mountKitchen} from './mount-kitchen.mjs';

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a';
const minutesAgo=m=>new Date(Date.now()-m*60000).toISOString();
const base={tenant_id:TENANT,order_type:'pickup',payment_method:'cash',payment_status:'pending',total_cents:900,delivery_fee_cents:0,
 customer_phone:null,customer_email:null,delivery_address:null,delivery_seen_at:null,notes:null,channel:'online'};
const order=(id,number,over={})=>({...base,id,order_number:number,customer_name:`Gast ${number}`,status:'new',created_at:minutesAgo(5),...over});
const IN_WORK=order('order-work',48230,{status:'confirmed',customer_name:'Deniz Kaya',created_at:minutesAgo(20)});

// The stub answers every orders query with the current list (the page filters actionable new orders itself) and the alarm
// settings RPC with `settings` (null: the defaults, sound on, Abholung + Lieferung).
function stubDb(){
 const state={orders:[IN_WORK],settings:null};
 const results=table=>table==='orders'?state.orders:table==='tenant_users'?[{tenant_id:TENANT}]:[];
 const db={
  auth:{async getUser(){return {data:{user:{id:'u-kitchen',email:'kueche@example.test'}}}},
   onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}}},async signOut(){return {error:null}},
   async getSession(){return {data:{session:{access_token:'jwt-u-kitchen'}}}}},
  from(table){const q={};for(const m of ['select','eq','neq','in','order','limit','gte','lt','is','not','or','filter','range'])q[m]=()=>q;
   q.maybeSingle=async()=>({data:table==='tenants'?{name:'Köfteman'}:null,error:null});q.single=q.maybeSingle;
   q.then=(resolve,reject)=>Promise.resolve({data:results(table).map(o=>({...o})),error:null}).then(resolve,reject);return q},
  async rpc(name){
   if(name==='get_tenant_access_v1')return {data:{role:'kitchen',tenantActive:true},error:null};
   if(name==='get_kitchen_alert_settings_v1')return {data:state.settings&&{tenant:state.settings,effective:state.settings,devices:[]},error:null};
   if(name==='get_product_options_v1')return {data:{groups:[],items:[]},error:null};
   return {data:null,error:null}},
  channel(){const c={on:()=>c,subscribe:()=>c};return c},removeChannel(){},
 };
 return {db,state};
}

async function open(hash,{settings=null}={}){
 const {db,state}=stubDb();state.settings=settings;
 const p=await mountKitchen({db,hash});
 // The browser tab is in front unless a test says otherwise.
 let focused=true;p.win.document.hasFocus=()=>focused;
 const banner=()=>p.win.document.querySelector('.new-order-overlay');
 return {...p,state,banner,
  setFocused(v){focused=v},
  // A change in the database: the page reloads on focus (as it does on realtime and its 3 s poll).
  async orders(list){state.orders=[IN_WORK,...list];await p.fire('focus')},
  bannerOrders:()=>[...(banner()?.querySelectorAll('.new-order-overlay-order')??[])].map(b=>b.querySelector('.new-order-overlay-number').textContent+' · '+b.querySelector('.new-order-overlay-type').textContent)};
}

test('banner over the Theke: a new order shows its number and Abholung/Lieferung; tapping it opens the order under Bestellungen',async()=>{
 const p=await open('#theke');
 try{
  assert.equal(p.banner(),null,'banner without a new order');
  assert.equal(p.win.document.title,'Küche');
  await p.orders([order('order-new',48240)]);
  assert.deepEqual(p.current(),['Theke'],'the tab changed by itself');
  assert.ok(p.main().querySelector('.theke-page'),'the Theke is no longer shown under the banner');
  const banner=p.banner();
  assert.ok(banner,'no banner over the Theke');
  assert.equal(banner.getAttribute('role'),'alert');
  assert.equal(banner.querySelector('.new-order-overlay-head').textContent,'Neue Bestellung');
  assert.deepEqual(p.bannerOrders(),['Nr. 48240 · Abholung']);
  assert.ok(banner.textContent.includes('Gast 48240'));
  assert.ok(banner.textContent.includes('Der Ton läuft weiter'),'sound hint missing while the sound is on');
  assert.equal(p.win.document.title,'(1) Neu · Küche');
  await p.click(banner.querySelector('.new-order-overlay-order'));
  assert.deepEqual(p.current(),['Bestellungen']);
  assert.equal(p.win.location.hash,'#bestellungen');
  assert.ok(p.win.document.querySelector('.order-detail-head')?.textContent.includes('48240'),'the order is not opened');
  assert.equal(p.banner(),null,'the banner stays after the tap');
  // Only the banner is gone: the order still waits, so the alarm chip and the title badge stay until it is accepted.
  assert.ok(p.win.document.querySelector('.kitchen-host-bar .alarm-pill'),'the alarm chip went away');
  assert.equal(p.win.document.title,'(1) Neu · Küche');
  // The poll does not bring a tapped order back.
  await p.fire('focus');
  assert.equal(p.banner(),null);
 }finally{await p.done()}
});

test('banner: several new orders stack newest first under one count; "Ausblenden" or opening one hides them, the next new order shows again',async()=>{
 const p=await open('#uebersicht');
 try{
  const four=[order('o1',48241,{created_at:minutesAgo(4)}),order('o2',48242,{created_at:minutesAgo(3),order_type:'delivery'}),
   order('o3',48243,{created_at:minutesAgo(2)}),order('o4',48244,{created_at:minutesAgo(1),payment_method:'stripe',payment_status:'paid'})];
  await p.orders(four);
  assert.deepEqual(p.current(),['Übersicht']);
  assert.equal(p.banner().querySelector('.new-order-overlay-head').textContent,'4 neue Bestellungen');
  assert.deepEqual(p.bannerOrders(),['Nr. 48244 · Abholung','Nr. 48243 · Abholung','Nr. 48242 · Lieferung']);
  assert.equal(p.banner().querySelector('.new-order-overlay-more').textContent,'und 1 weitere unter „Bestellungen“');
  await p.click(p.button('Ausblenden'));
  assert.equal(p.banner(),null);
  assert.equal(p.win.document.title,'(4) Neu · Küche','the badge counts what still waits');
  await p.orders([...four,order('o5',48245,{created_at:minutesAgo(0)})]);
  assert.equal(p.banner().querySelector('.new-order-overlay-head').textContent,'Neue Bestellung');
  assert.deepEqual(p.bannerOrders(),['Nr. 48245 · Abholung']);
  // Opening one of several: the banner goes away with all of them, so it does not cover the opened order.
  await p.orders([...four,order('o5',48245,{created_at:minutesAgo(0)}),order('o6',48246,{created_at:minutesAgo(0),order_type:'delivery'})]);
  assert.deepEqual(p.bannerOrders(),['Nr. 48246 · Lieferung','Nr. 48245 · Abholung']);
  await p.click(p.banner().querySelectorAll('.new-order-overlay-order')[1]);
  assert.deepEqual(p.current(),['Bestellungen']);
  assert.ok(p.win.document.querySelector('.order-detail-head')?.textContent.includes('48245'),'the tapped order is not opened');
  assert.equal(p.banner(),null,'the rest of the banner covers the opened order');
 }finally{await p.done()}
});

test('banner: an order accepted on another device leaves it by itself; unpaid online orders and not alarmed order types never show',async()=>{
 const p=await open('#bestellungen');
 try{
  await p.orders([order('o1',48251),order('unpaid',48252,{payment_method:'stripe',payment_status:'pending'})]);
  assert.deepEqual(p.bannerOrders(),['Nr. 48251 · Abholung'],'shown on Bestellungen too, without the unpaid online order');
  await p.orders([order('o1',48251,{status:'confirmed'})]);
  assert.equal(p.banner(),null,'an accepted order still on the banner');
  assert.equal(p.win.document.title,'Küche');
 }finally{await p.done()}
 // Alarm only for Lieferung, sound off: a pickup shows nothing, a delivery shows the banner (without the sound hint).
 const q=await open('#theke',{settings:{soundEnabled:false,orderTypes:['delivery'],repeatIntervalSeconds:15,volumePercent:80}});
 try{
  await q.orders([order('p1',48261)]);
  assert.equal(q.banner(),null,'a pickup shows although only Lieferung alarms');
  await q.orders([order('p1',48261),order('d1',48262,{order_type:'delivery'})]);
  assert.deepEqual(q.bannerOrders(),['Nr. 48262 · Lieferung']);
  assert.ok(!q.banner().textContent.includes('Der Ton läuft weiter'),'sound hint although the sound is off');
 }finally{await q.done()}
});

test('title: blinks while the browser tab is in the background and shows the plain badge again once it is in front',async()=>{
 const p=await open('#theke');
 try{
  p.setFocused(false);
  await p.fire('blur');
  assert.equal(p.win.document.title,'Küche','blinks without a new order');
  await p.orders([order('o1',48271)]);
  // The focus event that loaded the order came while the tab is still in the background (hasFocus false).
  assert.equal(p.win.document.title,'🔔 (1) Neue Bestellung · Küche');
  await p.wait(1100);
  assert.equal(p.win.document.title,'(1) Neu · Küche','the title does not alternate');
  await p.wait(1000);
  assert.equal(p.win.document.title,'🔔 (1) Neue Bestellung · Küche');
  p.setFocused(true);
  await p.fire('focus');
  assert.equal(p.win.document.title,'(1) Neu · Küche');
  await p.wait(1100);
  assert.equal(p.win.document.title,'(1) Neu · Küche','still blinking with the tab in front');
  await p.orders([order('o1',48271,{status:'confirmed'})]);
  assert.equal(p.win.document.title,'Küche');
 }finally{await p.done()}
});
