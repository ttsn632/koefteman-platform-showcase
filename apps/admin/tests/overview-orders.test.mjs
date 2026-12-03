// Overview (key figures, "Jetzt zu tun", go-live checklist) and the orders list (row states, which order the detail
// shows): the pure models overviewModel.ts, orderModel.ts and orderDisplay.ts, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

// Transpiles a module and, recursively, the local modules it imports (and the @koefteman/orders modules), so models
// that use other models load as data URLs.
const loaded=new Map();
function moduleUrl(file,base=new URL('../src/',import.meta.url)){
 const at=new URL(file,base);
 if(loaded.has(at.href))return loaded.get(at.href);
 const source=readFileSync(at,'utf8');
 let js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 js=js.replace(/from '\.\/([\w]+)'/g,(_,name)=>`from '${moduleUrl(`${name}.ts`,at)}'`)
  .replace(/from '@koefteman\/orders\/([\w]+)'/g,(_,name)=>`from '${moduleUrl(`${name}.ts`,new URL('../../../packages/orders/src/',import.meta.url))}'`);
 const url='data:text/javascript;base64,'+Buffer.from(js).toString('base64');
 loaded.set(at.href,url);
 return url;
}
const overview=await import(moduleUrl('overviewModel.ts'));
const model=await import(moduleUrl('orderModel.ts'));
const display=await import(moduleUrl('orderDisplay.ts'));
const roles=await import(moduleUrl('roleModel.ts'));

const now=Date.parse('2026-10-20T12:00:00Z');
const ago=min=>new Date(now-min*60000).toISOString();
let n=100;
const order=(over={})=>({id:`o${++n}`,order_number:n,customer_name:'Kunde',order_type:'pickup',status:'confirmed',payment_method:'cash',payment_status:'pending',
 total_cents:1000,created_at:ago(5),payment_late_confirmed_at:null,payment_on_cancelled_at:null,payment_alert_acknowledged_at:null,delivery_seen_at:null,...over});

test('open orders: everything not done yet, but no online order still waiting for its payment',()=>{
 assert.equal(overview.isOpenOrder(order({status:'new'})),true);
 assert.equal(overview.isOpenOrder(order({status:'new',payment_method:'stripe',payment_status:'pending'})),false);
 assert.equal(overview.isOpenOrder(order({status:'new',payment_method:'stripe',payment_status:'paid'})),true);
 for(const status of ['confirmed','in_preparation','ready'])assert.equal(overview.isOpenOrder(order({status})),true,status);
 // On its way is still open for a delivery; collected is done for a pickup.
 assert.equal(overview.isOpenOrder(order({status:'picked_up',order_type:'delivery'})),true);
 assert.equal(overview.isOpenOrder(order({status:'picked_up',order_type:'pickup'})),false);
 assert.equal(overview.isOpenOrder(order({status:'delivered',order_type:'delivery'})),false);
 assert.equal(overview.isOpenOrder(order({status:'cancelled'})),false);
});

test('key figures: open orders, new among them, average waiting time and how many wait over 20 minutes',()=>{
 const orders=[order({status:'new',created_at:ago(2)}),order({status:'confirmed',created_at:ago(25)}),order({status:'ready',created_at:ago(9)}),
  order({status:'delivered',order_type:'delivery',created_at:ago(120)}),order({status:'new',payment_method:'paypal',payment_status:'pending',created_at:ago(40)})];
 assert.deepEqual(overview.keyFigures(orders,'owner',now),{open:3,newCount:1,preparingCount:0,lateCount:1,averageWait:12,averageLate:false});
 assert.deepEqual(overview.keyFigures([order({created_at:ago(30)}),order({created_at:ago(20)})],'staff',now),{open:2,newCount:0,preparingCount:0,lateCount:2,averageWait:25,averageLate:true});
 assert.deepEqual(overview.keyFigures([],'owner',now),{open:0,newCount:0,preparingCount:0,lateCount:0,averageWait:null,averageLate:false});
 // A driver counts the deliveries only.
 assert.equal(overview.keyFigures([order({order_type:'pickup'}),order({order_type:'delivery',status:'ready'})],'driver',now).open,1);
});

test('revenue today: cash/card and paid or authorised online payments; no cancellations, failed, refunded or pending online payments',()=>{
 const rows=[order({total_cents:1890}),order({payment_method:'card',payment_status:'pending',total_cents:1950}),order({payment_method:'stripe',payment_status:'paid',total_cents:2140}),order({payment_method:'paypal',payment_status:'authorized',total_cents:500}),
  order({status:'cancelled',total_cents:9999}),order({payment_method:'stripe',payment_status:'failed',total_cents:9999}),order({payment_status:'refunded',total_cents:9999}),
  order({payment_method:'stripe',payment_status:'pending',status:'new',total_cents:9999})];
 assert.deepEqual(overview.revenue(rows),{cents:6480,orders:4});
 assert.deepEqual(overview.revenue([]),{cents:0,orders:0});
 const start=overview.startOfDay(Date.parse('2026-10-20T15:30:00'));
 assert.equal(start.getHours(),0);assert.equal(start.getDate(),20);
});

test('revenue is shown to the roles that handle money only',()=>{
 assert.deepEqual(roles.ROLES.filter(overview.seesRevenue),['owner','admin','staff','seller'],'the seller sees revenue, read only (docs/VORFUEHRMODUS.md)');
});

test('to do: one entry per order with its most urgent step, most urgent kind first, oldest first within a kind',()=>{
 const owner=roles.viewsForRole('owner');
 const pay=order({status:'new',payment_method:'stripe',payment_status:'failed',payment_late_confirmed_at:ago(1),created_at:ago(6)});
 const accepted=order({status:'new',created_at:ago(3)}),older=order({status:'new',created_at:ago(9)});
 const delivery=order({status:'ready',order_type:'delivery',created_at:ago(30)}),prepare=order({status:'confirmed',created_at:ago(25)});
 const handover=order({status:'ready',created_at:ago(16)}),cash=order({status:'picked_up',created_at:ago(50)});
 const quiet=[order({status:'in_preparation'}),order({status:'picked_up',order_type:'delivery'}),order({status:'delivered',order_type:'delivery',payment_status:'paid'}),
  order({status:'cancelled'}),order({status:'new',payment_method:'paypal',payment_status:'pending'}),order({status:'ready',order_type:'delivery',delivery_seen_at:ago(1)})];
 const todos=overview.todoItems([...quiet,handover,cash,prepare,delivery,accepted,older,pay],'owner',owner);
 assert.deepEqual(todos.map(t=>[t.kind,t.orderId,t.view]),[['payment',pay.id,'orders'],['accept',older.id,'orders'],['accept',accepted.id,'orders'],
  ['delivery',delivery.id,'delivery'],['prepare',prepare.id,'kitchen'],['handover',handover.id,'orders'],['cash',cash.id,'orders']]);
 assert.deepEqual(todos.map(t=>t.title),['Zahlung prüfen','Bestellung annehmen','Bestellung annehmen','Lieferung abholbereit','Zubereitung starten','Abholung übergeben','Zahlung bestätigen']);
 assert.equal(todos.find(t=>t.kind==='cash').open,false);
});

test('to do: pending card on a completed order needs the same payment-confirm step as cash',()=>{
 const owner=roles.viewsForRole('owner');
 const card=order({status:'picked_up',payment_method:'card',payment_status:'pending',created_at:ago(40)});
 const todos=overview.todoItems([card],'owner',owner);
 assert.deepEqual(todos.map(t=>[t.kind,t.orderId,t.title]),[['cash',card.id,'Zahlung bestätigen']]);
});

test('to do: desk channels show the continuous order number, same as online',()=>{
 const owner=roles.viewsForRole('owner');
 const counter=order({status:'confirmed',channel:'counter',pickup_number:7,order_number:48213,created_at:ago(10)});
 const phone=order({status:'confirmed',channel:'phone',pickup_number:3,order_number:48214,created_at:ago(8)});
 const online=order({status:'confirmed',channel:'online',pickup_number:null,order_number:48215,created_at:ago(6)});
 const todos=overview.todoItems([counter,phone,online],'owner',owner);
 assert.deepEqual(todos.map(t=>[t.orderId,t.orderNumber]),[[counter.id,48213],[phone.id,48214],[online.id,48215]]);
});

test('kitchen host (kitchenBoardOnly): Theke orders are no "zubereiten" step and not in the Küche tile, phone orders are (13.11.2026); the admin keeps them',()=>{
 const kitchen=roles.viewsForRole('kitchen').filter(v=>['overview','orders','kitchen'].includes(v));
 const counter=order({status:'confirmed',channel:'counter',created_at:ago(10)});
 const phone=order({status:'confirmed',channel:'phone',created_at:ago(9)});
 const phonePreparing=order({status:'in_preparation',channel:'phone',created_at:ago(8)});
 const phoneNew=order({status:'new',channel:'phone',created_at:ago(7)});
 const online=order({status:'confirmed',channel:'online',created_at:ago(6)});
 const onlinePreparing=order({status:'in_preparation',channel:'online',created_at:ago(5)});
 const onlineNew=order({status:'new',channel:'online',created_at:ago(4)});
 const list=[counter,phone,phonePreparing,phoneNew,online,onlinePreparing,onlineNew];
 const steps=scope=>overview.todoItems(list,'kitchen',kitchen,scope).map(t=>[t.orderId,t.kind]);
 // Kitchen host: the phone and the online order are to prepare, the Theke order is not; accepting a new order stays a step.
 assert.deepEqual(steps({kitchenBoardOnly:true}),[[phoneNew.id,'accept'],[onlineNew.id,'accept'],[phone.id,'prepare'],[online.id,'prepare']]);
 assert.ok(!overview.todoItems(list,'kitchen',kitchen,{kitchenBoardOnly:true}).some(t=>t.kind==='prepare'&&t.orderId===counter.id));
 // Same counts as the Küche board (showsOnOpsBoard).
 const board=list.filter(o=>display.showsOnOpsBoard('kitchen',o));
 assert.deepEqual(board.map(o=>o.id),[phone.id,phonePreparing.id,phoneNew.id,online.id,onlinePreparing.id,onlineNew.id]);
 assert.deepEqual(overview.boardCounts(list,{kitchenBoardOnly:true}),{kitchenNew:2,kitchenWorking:4,deliveryReady:0});
 // admin.koefteman.example unchanged: without the option every order counts as before.
 assert.deepEqual(steps(),[[phoneNew.id,'accept'],[onlineNew.id,'accept'],[counter.id,'prepare'],[phone.id,'prepare'],[online.id,'prepare']]);
 assert.deepEqual(overview.boardCounts(list),{kitchenNew:2,kitchenWorking:5,deliveryReady:0});
 assert.deepEqual(overview.boardCounts(list,{}),overview.boardCounts(list));
});

test('to do: only steps the role may do, on boards it can open',()=>{
 const orders=[order({status:'new',payment_late_confirmed_at:ago(1)}),order({status:'new'}),order({status:'ready',order_type:'delivery'}),order({status:'confirmed'}),order({status:'ready'}),order({status:'picked_up'})];
 const kinds=role=>overview.todoItems(orders,role,roles.viewsForRole(role)).map(t=>t.kind);
 // The kitchen accepts and starts preparing, but does not touch payments or deliveries; a payment alert on a new order is then an accept.
 assert.deepEqual(kinds('kitchen'),['accept','accept','prepare','handover']);
 assert.deepEqual(kinds('driver'),['delivery']);
 assert.deepEqual(kinds('staff'),['payment','accept','delivery','prepare','handover','cash']);
 assert.deepEqual(overview.todoItems(orders,null,roles.viewsForRole(null)),[]);
});

test('go-live checklist: legal texts and allergens for the roles that fix them, hidden when everything is done',()=>{
 const owner=roles.viewsForRole('owner');
 const open=overview.goLiveChecklist({legal:{ready:false,missing:['AGB','Widerrufsbelehrung']},food:{ready:false,summary:'2 Produkte ohne Allergen- und Zusatzstoffangaben'},allowed:owner});
 assert.deepEqual(open.items.map(i=>[i.id,i.done,i.view]),[['legal',false,'legal'],['food',false,'products']]);
 assert.equal(open.items[0].detail,'Es fehlen: AGB, Widerrufsbelehrung.');
 assert.match(open.items[1].detail,/^2 Produkte ohne .*nicht bestellbar\.$/);
 assert.deepEqual([open.done,open.total,open.visible,open.complete],[0,2,true,false]);
 const half=overview.goLiveChecklist({legal:{ready:true,missing:[]},food:{ready:false,summary:'1 Option ohne Allergen- und Zusatzstoffangaben'},allowed:owner});
 assert.deepEqual([half.done,half.total,half.visible],[1,2,true]);
 const done=overview.goLiveChecklist({legal:{ready:true,missing:[]},food:{ready:true,summary:''},allowed:owner});
 assert.deepEqual([done.visible,done.complete],[false,true]);
 // A check that could not run stays open with the reason; unknown checks are left out.
 const failed=overview.goLiveChecklist({legal:null,food:{error:'Netzwerkfehler'},allowed:owner});
 assert.deepEqual(failed.items.map(i=>[i.id,i.done]),[['food',false]]);
 assert.match(failed.items[0].detail,/Netzwerkfehler/);
 assert.equal(overview.goLiveChecklist({legal:null,food:null,allowed:owner}).visible,false);
 // Service staff can open the assortment but not the legal texts.
 assert.deepEqual(overview.goLiveChecklist({legal:{ready:false,missing:['AGB']},food:{ready:false,summary:'x'},allowed:roles.viewsForRole('staff')}).items.map(i=>i.id),['food']);
});

test('orders list: payment tone and short labels for the compact rows',()=>{
 assert.equal(model.paymentTone('paid'),'ok');
 assert.equal(model.paymentTone('failed'),'danger');
 assert.equal(model.paymentTone('refunded'),'danger');
 assert.equal(model.paymentTone('pending'),'neutral');
 assert.equal(display.paymentMethodShortLabel('cash'),'Bar');
 assert.equal(display.paymentMethodShortLabel('card'),'Karte');
 assert.equal(display.paymentMethodShortLabel('stripe'),'Online');
 assert.equal(display.paymentMethodShortLabel('klarna'),'klarna');
 assert.equal(model.statusLabel({status:'picked_up',order_type:'pickup'}),'Abgeholt');
 assert.equal(model.statusLabel({status:'picked_up',order_type:'delivery'}),'Unterwegs');
 assert.equal(model.paymentAlert({payment_late_confirmed_at:ago(1),payment_on_cancelled_at:null,payment_alert_acknowledged_at:null}),'late');
 assert.equal(model.paymentAlert({payment_late_confirmed_at:ago(1),payment_on_cancelled_at:ago(1),payment_alert_acknowledged_at:null}),'cancelled');
 assert.equal(model.paymentAlert({payment_late_confirmed_at:ago(1),payment_on_cancelled_at:null,payment_alert_acknowledged_at:ago(0)}),null);
 assert.equal(model.baseProductTotal({quantity:2,line_total_cents:2050,options:[{price_delta_cents:0},{price_delta_cents:50}]}),1950);
});

test('a menu line (docs/MENUES.md): components indented with their options, no flat option list, the menu price as its own price',()=>{
 // As the order RPC stores a Köfte Menü (supabase/tests/product_bundles M-04), plus Extra Fleisch twice in the extras.
 const menu={quantity:2,line_total_cents:4000,options:[
  {id:'s1',name:'Köfte Classic',product_id:'p1',price_delta_cents:0,included_cents:664},
  {id:'o1',name:'Knoblauch',parent_id:'s1',price_delta_cents:0},{id:'o2',name:'Ketchup',parent_id:'s1',price_delta_cents:50},
  {id:'o3',name:'Käse',parent_id:'s1',price_delta_cents:100},
  {id:'s2',name:'Salat',product_id:'p2',price_delta_cents:100,included_cents:265},
  {id:'s3',name:'Cola',product_id:'p3',price_delta_cents:0,included_cents:221},
  {id:'s4',name:'Extra Fleisch',product_id:'p4',price_delta_cents:300,included_cents:0},
  {id:'s4',name:'Extra Fleisch',product_id:'p4',price_delta_cents:300,included_cents:0}]};
 assert.deepEqual(model.itemComponents(menu).map(c=>[c.component.name,c.component.price_delta_cents,c.options.map(o=>`${o.name}:${o.price_delta_cents}`)]),[
  ['Köfte Classic',0,['Knoblauch:0','Ketchup:50','Käse:100']],['Salat',100,[]],['Cola',0,[]],['2× Extra Fleisch',600,[]]]);
 assert.deepEqual(model.namedOptions(menu),[],'a menu has no plain options');
 assert.equal(model.baseProductTotal(menu),2300,'the menu price (11.50 €) per unit, surcharges listed apart');
 const plain={quantity:1,line_total_cents:800,options:[{id:'o1',name:'Knoblauch',price_delta_cents:0},{id:'o2',name:'Ketchup',price_delta_cents:50}]};
 assert.deepEqual(model.itemComponents(plain),[]);
 assert.deepEqual(model.namedOptions(plain).map(o=>o.name),['Knoblauch','Ketchup']);
 // The same component twice with options of its own stays two rows.
 const twice={options:[{id:'s1',name:'Köfte',included_cents:400},{id:'o1',name:'Knoblauch',parent_id:'s1'},{id:'s1',name:'Köfte',included_cents:400},{id:'o2',name:'Ketchup',parent_id:'s1'}]};
 assert.deepEqual(model.itemComponents(twice).map(c=>[c.component.name,c.options.map(o=>o.name)]),[['Köfte',['Knoblauch']],['Köfte',['Ketchup']]]);
});

test('orders detail: side by side it always shows an order of the list, as a sheet only the one someone opened',()=>{
 const a={id:'a'},b={id:'b'},c={id:'c'};
 // Desktop and iPad: the chosen order while it is listed, otherwise the pinned one, otherwise the first.
 assert.equal(model.selectedOrder([a,b],[a,b,c],'b',null,true),b);
 assert.equal(model.selectedOrder([a,b],[a,b,c],null,null,true),a);
 assert.equal(model.selectedOrder([a,b],[a,b,c],'c',null,true),a);
 assert.equal(model.selectedOrder([],[c],'c',null,true),null);
 // The pane pins the order it fell back to, so a newer order arriving on top does not swap it.
 const fallback=model.selectedOrder([a,b],[a,b],null,null,true);
 assert.equal(model.selectedOrder([c,a,b],[c,a,b],null,fallback.id,true),a);
 assert.equal(model.selectedOrder([c,b],[c,b],null,'a',true),c);
 // A pin never outranks a chosen order: an order opened from the overview but hidden by the filter shows once the filter widens.
 assert.equal(model.selectedOrder([b],[a,b],'a','b',true),b);
 assert.equal(model.selectedOrder([a,b],[a,b],'a','b',true),a);
 // Phone: nothing opens by itself, not even a pinned order; the opened order stays (with its new state) after an action hides it from the list.
 assert.equal(model.selectedOrder([a,b],[a,b,c],null,null,false),null);
 assert.equal(model.selectedOrder([a,b],[a,b,c],null,'a',false),null);
 assert.equal(model.selectedOrder([a,b],[a,b,c],'c','a',false),c);
 assert.equal(model.selectedOrder([a,b],[a,b],'gone',null,false),null);
});

// v2 overview (gap report C5, C11, C12): greeting, the day's figures, revenue by hour and trend, the to-do steps, boards.
const at=(h,m=0)=>{const d=new Date(now);d.setHours(h,m,0,0);return d.getTime()};
test('overview v2: greeting with the first name when the e-mail plainly carries one',()=>{
 assert.equal(overview.greeting('deniz.kaya@koefteman.example',at(12)),'Guten Tag, Deniz');
 assert.equal(overview.greeting('özge_yılmaz@example.com',at(9)),'Guten Morgen, Özge');
 assert.equal(overview.greeting('info@koefteman.de',at(19)),'Guten Abend');
 for(const email of [null,'','deniz@x.de','d.k@x.de','team1.koefteman@x.de'])assert.equal(overview.greeting(email,at(14)),'Guten Tag',String(email));
});

test('overview v2: day figures count like the revenue, by type (most first) and by hour; trend against last week',()=>{
 const iso=(h,m=0)=>new Date(at(h,m)).toISOString();
 const rows=[
  {status:'confirmed',payment_method:'cash',payment_status:'pending',total_cents:1000,created_at:iso(11,30),order_type:'pickup',channel:'online'},
  {status:'ready',payment_method:'stripe',payment_status:'paid',total_cents:2000,created_at:iso(12,10),order_type:'delivery',channel:'online'},
  {status:'picked_up',payment_method:'card',payment_status:'paid',total_cents:500,created_at:iso(12,40),order_type:'pickup',channel:'counter'},
  {status:'new',payment_method:'paypal',payment_status:'pending',total_cents:9900,created_at:iso(12,50),order_type:'delivery',channel:'online'},
  {status:'cancelled',payment_method:'cash',payment_status:'pending',total_cents:9900,created_at:iso(13),order_type:'pickup',channel:'online'},
  {status:'confirmed',payment_method:'cash',payment_status:'pending',total_cents:700,created_at:iso(13,5),order_type:'delivery',channel:'online'},
 ];
 const day=overview.dayStats(rows);
 assert.equal(day.cents,4200);assert.equal(day.orders,4);
 assert.deepEqual(day.byType,[{label:'Lieferung',count:2},{label:'Abholung',count:1},{label:'Theke',count:1}]);
 assert.equal(day.hourly[11],1000);assert.equal(day.hourly[12],2500);assert.equal(day.hourly[13],700);assert.equal(day.hourly.length,24);
 // Twelve hours up to now, back to the first hour with revenue if earlier; never past the day.
 const hours=overview.chartHours(day.hourly,at(14));
 assert.deepEqual([hours[0].hour,hours.at(-1).hour,hours.length],[3,14,12]);
 const early=Array(24).fill(0);early[1]=100;
 assert.deepEqual(overview.chartHours(early,at(20)).map(h=>h.hour),Array.from({length:20},(_,i)=>i+1));
 assert.deepEqual(overview.chartHours(Array(24).fill(0),at(5)).map(h=>h.hour),[0,1,2,3,4,5]);
 assert.equal(overview.revenueTrend(10800,10000),8);assert.equal(overview.revenueTrend(9000,10000),-10);
 assert.equal(overview.revenueTrend(5000,0),null);assert.equal(overview.revenueTrend(5000,null),null);
});

test('overview v2: each to-do reads "Nr. … step" with one button, primary only for accepting; preparing counts; board tiles',()=>{
 const step=kind=>overview.todoStep({kind,orderNumber:48236});
 assert.deepEqual(step('accept'),{headline:'Nr. 48236 annehmen',action:'Annehmen',tone:'new',primary:true});
 assert.deepEqual(['payment','delivery','prepare','handover','cash'].map(k=>[step(k).headline,step(k).action,step(k).tone,step(k).primary]),[
  ['Nr. 48236: Zahlung prüfen','Prüfen','danger',false],['Nr. 48236 an Fahrer','Öffnen','ready',false],['Nr. 48236 zubereiten','Öffnen','neutral',false],
  ['Nr. 48236 übergeben','Übergeben','ready',false],['Nr. 48236: Zahlung bestätigen','Öffnen','warn',false]]);
 const list=[order({status:'new'}),order({status:'confirmed'}),order({status:'in_preparation'}),order({status:'in_preparation'}),order({status:'ready',order_type:'delivery'}),order({status:'ready'}),order({status:'new',payment_method:'stripe',payment_status:'pending'})];
 assert.equal(overview.keyFigures(list,'owner',now).preparingCount,2);
 assert.deepEqual(overview.boardCounts(list),{kitchenNew:1,kitchenWorking:3,deliveryReady:1});
});

test('orders list v2: status filter with "Neu", "In Arbeit", "Fertig"; type by the row label; search by number, name or phone',()=>{
 const o=over=>order({customer_phone:null,channel:'online',...over});
 const neu=o({status:'new'}),work=o({status:'in_preparation'}),ready=o({status:'ready'}),done=o({status:'picked_up'}),late=o({status:'cancelled',payment_on_cancelled_at:ago(1)});
 const pick=f=>[neu,work,ready,done,late].filter(x=>model.matchesOrderStatus(x,f)).map(x=>x.id);
 assert.deepEqual(pick('open'),[neu.id,work.id,ready.id,late.id]);
 assert.deepEqual(pick('new'),[neu.id]);assert.deepEqual(pick('work'),[work.id]);assert.deepEqual(pick('ready'),[ready.id]);assert.equal(pick('all').length,5);
 assert.deepEqual(model.ORDER_STATUS_FILTERS.map(f=>f.label),['Offen','Neu','In Arbeit','Fertig','Alle']);
 const counter=o({channel:'counter'}),phone=o({channel:'phone',order_type:'delivery'}),delivery=o({order_type:'delivery'});
 const type=f=>[neu,counter,phone,delivery].filter(x=>model.matchesOrderType(x,f)).map(x=>x.id);
 assert.deepEqual(type('pickup'),[neu.id]);assert.deepEqual(type('counter'),[counter.id]);assert.deepEqual(type('phone'),[phone.id]);
 assert.deepEqual(type('delivery'),[delivery.id]);assert.equal(type('all').length,4);
 const anna=o({order_number:48236,customer_name:'Anna Becker',customer_phone:'+49 171 2345678'});
 for(const q of ['','48236','anna','BECKER','0171 234','171234'])assert.equal(model.matchesOrderSearch(anna,q),true,q);
 for(const q of ['48299','bernd','12'])assert.equal(model.matchesOrderSearch(anna,q),false,q);
});

test('overview v2: last week runs from midnight to the same wall-clock time on the same weekday, across a DST change',()=>{
 const tz=process.env.TZ;process.env.TZ='Europe/Berlin';
 try{
  // 31.10.2026 is winter time (CET), 24.10.2026 still summer time (CEST).
  const w=overview.lastWeekWindow(Date.parse('2026-10-31T14:00:00Z'));
  assert.equal(new Date(w.from).toISOString(),'2026-10-23T22:00:00.000Z');
  assert.equal(new Date(w.until).toISOString(),'2026-10-24T13:00:00.000Z');
  const plain=overview.lastWeekWindow(Date.parse('2026-10-20T10:30:00Z'));
  assert.equal(new Date(plain.from).toISOString(),'2026-10-12T22:00:00.000Z');
  assert.equal(new Date(plain.until).toISOString(),'2026-10-13T10:30:00.000Z');
 }finally{if(tz===undefined)delete process.env.TZ;else process.env.TZ=tz}
});

test('orders list v2: today\'s count follows the overview (no cancellations or failed payments) and shows + when the live list is full of today',()=>{
 const yesterday=new Date(overview.startOfDay(now).getTime()-60000).toISOString();
 const list=[order(),order({status:'cancelled'}),order({payment_method:'stripe',payment_status:'failed'}),order({payment_method:'stripe',payment_status:'paid'}),order({created_at:yesterday})];
 assert.deepEqual(overview.ordersToday(list,now),{count:2,more:false});
 assert.equal(overview.ordersToday(list,now).count,overview.dayStats(list.filter(o=>o.created_at!==yesterday)).orders);
 assert.deepEqual(overview.ordersToday(list.slice(0,4),now,4),{count:2,more:true});
 assert.deepEqual(overview.ordersToday(list,now,5),{count:2,more:false});
});
