// The admin's start page "Übersicht" (redesign stage 1, src/homeModel.ts): live orders without customer data, the
// "Usta · braucht dich" events most urgent first, the greeting's summary line and the small helpers. Pure, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const home=await loadModule('../src/homeModel.ts');
const now=Date.parse('2026-12-02T16:00:00Z');
const ago=min=>new Date(now-min*60000).toISOString();
let n=1000;
const order=(over={})=>({id:`o${++n}`,order_number:n,pickup_number:null,customer_name:'Sophie W.',customer_phone:'0170 1234567',order_type:'pickup',channel:'online',status:'confirmed',payment_method:'cash',payment_status:'pending',
 total_cents:1000,created_at:ago(5),payment_late_confirmed_at:null,payment_on_cancelled_at:null,payment_alert_acknowledged_at:null,delivery_seen_at:null,...over});

test('live orders: open ones first (oldest first), then finished ones (newest first); late after 20 minutes; no customer data',()=>{
 const rows=home.liveOrderRows([order({id:'done',status:'picked_up',created_at:ago(40)}),order({id:'young',created_at:ago(3)}),order({id:'old',created_at:ago(25)}),order({id:'done2',status:'picked_up',created_at:ago(10)})],now,{showPrices:true});
 assert.deepEqual(rows.map(r=>r.id),['old','young','done2','done']);
 assert.deepEqual(rows.map(r=>r.late),[true,false,false,false]);
 assert.equal(rows[0].tone,'confirmed');assert.equal(rows[2].tone,'done');
 assert.match(rows[0].amount,/10,00/);
 for(const r of rows)assert.doesNotMatch(JSON.stringify(r),/Sophie|0170/,'demo-safe: no name or phone');
 assert.equal(home.liveOrderRows([order()],now,{showPrices:false})[0].amount,null,'no prices for roles without revenue');
 const pending=home.liveOrderRows([order({id:'unpaid',status:'new',payment_method:'online',created_at:ago(30)})],now,{showPrices:true});
 assert.deepEqual(pending.map(r=>[r.id,r.open,r.late]),[['unpaid',false,false]],'an online order still waiting for payment is neither open nor late');
 assert.equal(home.liveOrderRows(Array.from({length:12},()=>order()),now,{showPrices:true,limit:8}).length,8);
});

test('Usta events: payment and accept, HelloCash, the due round, Belege, other todos, go-live checks',()=>{
 const todo=(kind,num,view='orders')=>({kind,orderId:`id${num}`,orderNumber:num,title:'',view,createdAt:ago(1),open:true});
 const events=home.ustaEvents({
  todos:[todo('payment',1),todo('accept',2),todo('prepare',3,'kitchen')],
  helloCash:{title:'HelloCash prüfen',detail:'x'},documents:{title:'2 Belege prüfen',detail:'y'},
  haccp:{due:{round:'opening'}},
  checklist:[{id:'legal',label:'Rechtstexte',done:false,detail:'d',action:'Ergänzen',view:'legal'},{id:'food',label:'Allergene',done:true,detail:'',action:'',view:'products'}],
 });
 assert.deepEqual(events.map(e=>e.id),['order-id1','order-id2','hellocash','haccp-due-opening','documents','order-id3','golive-legal']);
 assert.equal(events[0].tone,'danger');
 assert.deepEqual(events[0].target,{kind:'order',orderId:'id1'});
 assert.deepEqual(events[3].target,{kind:'view',view:'haccp'});
 assert.deepEqual(events[5].target,{kind:'view',view:'kitchen'});
 assert.deepEqual(home.ustaEvents({todos:[],helloCash:null,documents:null,haccp:null,checklist:[]}),[]);
});

test('live orders: finished ones only from today, open ones from any day',()=>{
 const morning=new Date(2026,11,2,8,0).getTime();
 const at=(h,m,d=2)=>new Date(2026,11,d,h,m).toISOString();
 const rows=home.liveOrderRows([order({id:'yesterday-done',status:'picked_up',created_at:at(21,30,1)}),order({id:'yesterday-open',created_at:at(22,0,1)}),
  order({id:'today-done',status:'picked_up',created_at:at(7,45)})],morning,{showPrices:true});
 assert.deepEqual(rows.map(r=>r.id),['yesterday-open','today-done']);
 assert.deepEqual(home.liveOrderRows([order({status:'delivered',created_at:at(21,30,1)})],morning,{showPrices:true}),[],'a quiet morning: no rows from last night');
});

test('greeting line, peak hour and average bill',()=>{
 assert.equal(home.daySummary({ordersToday:14,open:11,events:11,peakHour:17}),'Heute bisher 14 Bestellungen, am meisten um 17 Uhr, 11 offen. 11 Dinge warten auf dich.');
 assert.equal(home.daySummary({ordersToday:0,open:0,events:0,peakHour:null}),'Heute noch keine Bestellung. Nichts wartet auf deine Entscheidung.');
 assert.equal(home.daySummary({ordersToday:null,open:1,events:1,peakHour:null}),'1 Bestellung ist gerade offen. 1 Sache wartet auf dich.');
 const hourly=Array(24).fill(0);hourly[12]=500;hourly[17]=900;hourly[18]=900;
 assert.equal(home.peakHour(hourly),17);assert.equal(home.peakHour(Array(24).fill(0)),null);
 assert.match(home.averageBill(4254,14),/3,04/);assert.equal(home.averageBill(0,0),null);
});
