// D2 alerts: app-wide new-order alarm, per-board attention, actionability and connection indicator
// (apps/admin/src/newOrderAlerts.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const source=readFileSync(new URL('../src/newOrderAlerts.ts',import.meta.url),'utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const A=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
const order=(id,over={})=>({id,status:'new',order_type:'pickup',payment_method:'cash',payment_status:'pending',...over});
const settings=(over={})=>({...A.DEFAULT_ALERT_SETTINGS,...over});
// Drives the sound loop like the board's 1 s ticker and returns the seconds at which it played.
function ring(pendingAt,{seconds,soundEnabled=true,intervalMs=15000}){
 let step=A.INITIAL_ALERT_STEP;const played=[];
 for(let s=0;s<=seconds;s++){const r=A.nextAlertStep(step,{pending:pendingAt(s),soundEnabled,intervalMs,now:s*1000});step=r.step;if(r.play)played.push(s)}
 return played;
}

test('only actionable new orders alert: cash at once, online only once paid',()=>{
 const orders=[order('cash'),order('cash-paid',{payment_status:'paid'}),order('stripe-pending',{payment_method:'stripe'}),
  order('paypal-failed',{payment_method:'paypal',payment_status:'failed'}),order('stripe-paid',{payment_method:'stripe',payment_status:'paid'}),
  order('paypal-authorized',{payment_method:'paypal',payment_status:'authorized'}),order('cash-failed',{payment_status:'failed'}),
  order('accepted',{status:'confirmed'}),order('cancelled',{status:'cancelled'})];
 assert.deepEqual(A.alertableOrderIds(orders,settings()),['cash','cash-paid','stripe-paid']);
});

test('order types restrict which new orders alert',()=>{
 const orders=[order('p'),order('d',{order_type:'delivery'})];
 assert.deepEqual(A.alertableOrderIds(orders,settings({orderTypes:['delivery']})),['d']);
 assert.deepEqual(A.alertableOrderIds(orders,settings({orderTypes:['pickup']})),['p']);
});

test('nothing rings before the settings have settled',()=>{
 assert.deepEqual(A.alertableOrderIds([order('a')],null),[]);
 assert.deepEqual(ring(()=>A.alertableOrderIds([order('a')],null),{seconds:5}),[]);
});

test('an online order starts ringing when its payment is confirmed',()=>{
 const unpaid=[order('o',{payment_method:'stripe'})],paid=[order('o',{payment_method:'stripe',payment_status:'paid'})];
 assert.deepEqual(A.alertableOrderIds(unpaid,settings()),[]);
 assert.deepEqual(A.alertableOrderIds(paid,settings()),['o']);
});

test('arrival starts the alarm; it repeats every interval and has no stop path but acceptance',()=>{
 const pendingAt=s=>A.alertableOrderIds(s<10?[]:[order('a')],settings());
 assert.deepEqual(ring(pendingAt,{seconds:100}),[10,25,40,55,70,85,100]);
});

test('accepting the order ends the alarm, on this or any other device (status from the latest load)',()=>{
 const pendingAt=s=>A.alertableOrderIds([order('a',{status:s<20?'new':'confirmed'})],settings());
 assert.deepEqual(ring(pendingAt,{seconds:60}),[0,15]);
});

test('with several new orders the alarm runs until all of them are accepted',()=>{
 const status=(s,acceptedAt)=>s<acceptedAt?'new':'confirmed';
 const pendingAt=s=>A.alertableOrderIds([order('a',{status:status(s,20)}),order('b',{status:status(s,50)})],settings());
 assert.deepEqual(ring(pendingAt,{seconds:90}),[0,15,30,45]);
});

test('a second order arriving mid-interval rings immediately, then the shared interval continues',()=>{
 const pendingAt=s=>s<7?['a']:['a','b'];
 assert.deepEqual(ring(pendingAt,{seconds:40}),[0,7,22,37]);
});

test('an order that arrives after all earlier ones were accepted rings again at once',()=>{
 const pendingAt=s=>A.alertableOrderIds([order('a',{status:s<10?'new':'confirmed'}),...(s>=30?[order('b')]:[])],settings());
 assert.deepEqual(ring(pendingAt,{seconds:50}),[0,30,45]);
});

test('the alarm rings for new orders until accepted, on one schedule for every view',()=>{
 assert.deepEqual(A.ringingIds(['a','b'],[]),['a','b']);
 const pendingAt=s=>A.ringingIds(A.alertableOrderIds([order('a',{status:s<50?'new':'confirmed'})],settings()),[]);
 assert.deepEqual(ring(pendingAt,{seconds:80}),[0,15,30,45]);
});

test('every view shows the banner; each board hides its own link; boards keep their own connection state',()=>{
 assert.deepEqual(A.alertChrome('orders'),{ordersLink:false,deliveryLink:true,setupHints:true,connectionWarning:false});
 assert.deepEqual(A.alertChrome('kitchen'),{ordersLink:true,deliveryLink:true,setupHints:true,connectionWarning:false});
 assert.deepEqual(A.alertChrome('delivery'),{ordersLink:true,deliveryLink:false,setupHints:true,connectionWarning:false});
 assert.deepEqual(A.alertChrome('overview'),{ordersLink:true,deliveryLink:true,setupHints:false,connectionWarning:true});
});

test('Bestellungen: a new actionable order pulses until it is accepted',()=>{
 assert.equal(A.needsAttention('orders',order('a')),true);
 assert.equal(A.needsAttention('orders',order('a',{payment_method:'stripe'})),false,'unpaid online order is not actionable yet');
 assert.equal(A.needsAttention('orders',order('a',{status:'confirmed'})),false);
});

test('Küche: an accepted order pulses without sound until preparation starts; a new one pulses until accepted',()=>{
 const accepted=order('a',{status:'confirmed'});
 assert.equal(A.needsAttention('kitchen',accepted),true);
 assert.equal(A.needsAttention('kitchen',order('a',{status:'in_preparation'})),false);
 assert.equal(A.needsAttention('kitchen',order('a')),true,'an actionable new order waits for the kitchen to accept it');
 assert.equal(A.needsAttention('kitchen',order('a',{payment_method:'stripe'})),false,'unpaid online order is not actionable yet');
 assert.deepEqual(A.alertableOrderIds([accepted],settings()),[],'no second alarm when an accepted order reaches the kitchen');
 assert.deepEqual(ring(()=>A.ringingIds(A.alertableOrderIds([accepted],settings()),[]),{seconds:30}),[]);
});

test('Lieferung: a ready delivery pulses and rings until "Gesehen"; then it shows the eye and stays quiet',()=>{
 const ready=order('d',{order_type:'delivery',status:'ready'});const seen={...ready,delivery_seen_at:'2026-10-15T12:00:00Z'};
 assert.equal(A.isUnseenDelivery(ready),true);assert.equal(A.needsAttention('delivery',ready),true);
 assert.equal(A.isUnseenDelivery(seen),false);assert.equal(A.needsAttention('delivery',seen),false);
 assert.equal(A.isUnseenDelivery(order('p',{status:'ready'})),false,'pickup orders are not on the delivery board');
 assert.equal(A.isUnseenDelivery({...ready,status:'picked_up'}),false);
 const deliveryAt=s=>[s<40?ready:seen].filter(A.isUnseenDelivery).map(o=>o.id);
 assert.deepEqual(ring(s=>A.ringingIds([],deliveryAt(s)),{seconds:60}),[0,15,30]);
});

test('unseen deliveries share the loop with new orders: one alarm until both are handled',()=>{
 assert.deepEqual(A.ringingIds(['a'],['d','a']),['a','d']);
 const pendingAt=s=>A.ringingIds(s<20?['a']:[],s>=10&&s<50?['d']:[]);
 assert.deepEqual(ring(pendingAt,{seconds:80}),[0,10,25,40]);
});

test('sound off never plays; turning it back on rings at once',()=>{
 assert.deepEqual(ring(()=>['a'],{seconds:60,soundEnabled:false}),[]);
 let step=A.INITIAL_ALERT_STEP;
 step=A.nextAlertStep(step,{pending:['a'],soundEnabled:false,intervalMs:15000,now:0}).step;
 assert.equal(A.nextAlertStep(step,{pending:['a'],soundEnabled:true,intervalMs:15000,now:1000}).play,true);
});

test('repeat interval comes from the settings',()=>{
 assert.deepEqual(ring(()=>['a'],{seconds:25,intervalMs:5000}),[0,5,10,15,20,25]);
});

test('settings are normalised and fall back to defaults',()=>{
 assert.deepEqual(A.normalizeAlertSettings(null),A.DEFAULT_ALERT_SETTINGS);
 assert.deepEqual(A.normalizeAlertSettings({soundEnabled:false,orderTypes:['delivery','bogus'],repeatIntervalSeconds:2,volumePercent:250}),
  {soundEnabled:false,orderTypes:['delivery'],repeatIntervalSeconds:5,volumePercent:100});
 assert.deepEqual(A.normalizeAlertSettings({orderTypes:[],repeatIntervalSeconds:'30'}).orderTypes,['pickup','delivery']);
 assert.equal(A.normalizeAlertSettings({repeatIntervalSeconds:'30'}).repeatIntervalSeconds,15);
});

test('connection indicator: live, polling fallback and stale after 10 s',()=>{
 const now=100_000;const mountedAt=0;
 assert.equal(A.connectionHealth({realtimeStatus:'SUBSCRIBED',lastPollOkAt:now-2000,lastPollFailedAt:null,mountedAt,now}),'live');
 assert.equal(A.connectionHealth({realtimeStatus:'CHANNEL_ERROR',lastPollOkAt:now-2000,lastPollFailedAt:null,mountedAt,now}),'polling');
 assert.equal(A.connectionHealth({realtimeStatus:null,lastPollOkAt:now-10_000,lastPollFailedAt:null,mountedAt,now}),'polling');
 assert.equal(A.connectionHealth({realtimeStatus:'TIMED_OUT',lastPollOkAt:now-10_001,lastPollFailedAt:null,mountedAt,now}),'stale');
 assert.equal(A.connectionHealth({realtimeStatus:'SUBSCRIBED',lastPollOkAt:now-30_000,lastPollFailedAt:null,mountedAt,now}),'stale','realtime alone does not keep the board current');
 assert.equal(A.connectionHealth({realtimeStatus:'SUBSCRIBED',lastPollOkAt:null,lastPollFailedAt:null,mountedAt,now}),'stale','no successful poll 10 s after mount');
});

test('connection indicator: a freshly mounted board is connecting, not stale, until 10 s have passed',()=>{
 const mountedAt=100_000;
 assert.equal(A.connectionHealth({realtimeStatus:null,lastPollOkAt:null,lastPollFailedAt:null,mountedAt,now:mountedAt}),'connecting');
 assert.equal(A.connectionHealth({realtimeStatus:'SUBSCRIBED',lastPollOkAt:null,lastPollFailedAt:null,mountedAt,now:mountedAt+10_000}),'connecting');
 assert.equal(A.connectionHealth({realtimeStatus:'SUBSCRIBED',lastPollOkAt:null,lastPollFailedAt:null,mountedAt,now:mountedAt+10_001}),'stale');
 assert.equal(A.connectionHealth({realtimeStatus:'SUBSCRIBED',lastPollOkAt:mountedAt+500,lastPollFailedAt:null,mountedAt,now:mountedAt+1000}),'live');
});

test('connection indicator: a failed load is stale at once, before and after the first successful poll',()=>{
 const mountedAt=100_000;
 assert.equal(A.connectionHealth({realtimeStatus:'SUBSCRIBED',lastPollOkAt:null,lastPollFailedAt:mountedAt+300,mountedAt,now:mountedAt+500}),'stale','first load failed');
 assert.equal(A.connectionHealth({realtimeStatus:'SUBSCRIBED',lastPollOkAt:mountedAt+1000,lastPollFailedAt:mountedAt+4000,mountedAt,now:mountedAt+4500}),'stale','latest poll failed');
 assert.equal(A.connectionHealth({realtimeStatus:'SUBSCRIBED',lastPollOkAt:mountedAt+7000,lastPollFailedAt:mountedAt+4000,mountedAt,now:mountedAt+7500}),'live','recovered after a failure');
});

test('title badge shows waiting orders',()=>{
 assert.equal(A.alertTitle('Admin',0),'Admin');
 assert.equal(A.alertTitle('Admin',2),'(2) Neu · Admin');
 assert.equal(A.alertTitle('(2) Neu · Admin',3),'(3) Neu · Admin');
 assert.equal(A.alertTitle('(2) Neu · Admin',0),'Admin');
});

test('blinking title (kitchen host, browser tab in the background): the second state names the new orders; no badge ever stacks',()=>{
 assert.equal(A.flashTitle('Küche',1),'🔔 (1) Neue Bestellung · Küche');
 assert.equal(A.flashTitle('Küche',3),'🔔 (3) Neue Bestellungen · Küche');
 assert.equal(A.flashTitle('(2) Neu · Küche',2),'🔔 (2) Neue Bestellungen · Küche');
 assert.equal(A.flashTitle('Küche',0),'Küche');
 for(const t of ['🔔 (1) Neue Bestellung · Küche','🔔 (4) Neue Bestellungen · Küche','(1) Neu · Küche'])assert.equal(A.alertTitle(t,0),'Küche',t);
 assert.equal(A.alertTitle(A.flashTitle('Küche',2),2),'(2) Neu · Küche');
});

test('kitchen banner: the alarming new orders not tapped away on this device, newest first; dismissals of accepted orders are dropped',()=>{
 assert.deepEqual(A.overlayOrderIds(['a','b','c'],new Set()),['c','b','a']);
 assert.deepEqual(A.overlayOrderIds(['a','b','c'],new Set(['b'])),['c','a']);
 assert.deepEqual(A.overlayOrderIds(['a'],new Set(['a'])),[]);
 const dismissed=new Set(['a','b']);
 assert.equal(A.pruneDismissed(dismissed,['a','b','c']),dismissed,'unchanged set kept (no re-render)');
 assert.deepEqual([...A.pruneDismissed(dismissed,['b','c'])],['b']);
 assert.deepEqual([...A.pruneDismissed(dismissed,[])],[]);
});

test('one alarm chip (UX v2): new orders and ready deliveries in one text, the total as the short form (phones and a narrow header)',()=>{
 assert.deepEqual(A.alarmChipText(1,0),{label:'Neue Bestellung',short:'1'});
 assert.deepEqual(A.alarmChipText(2,0),{label:'2 neue Bestellungen',short:'2'});
 assert.deepEqual(A.alarmChipText(0,1),{label:'Lieferung abholbereit',short:'1'});
 assert.deepEqual(A.alarmChipText(0,3),{label:'3 Lieferungen abholbereit',short:'3'});
 assert.deepEqual(A.alarmChipText(1,1),{label:'1 neue Bestellung · 1 Lieferung abholbereit',short:'2'});
 assert.deepEqual(A.alarmChipText(2,1),{label:'2 neue Bestellungen · 1 Lieferung abholbereit',short:'3'});
 assert.deepEqual(A.alarmChipText(0,0),{label:'',short:'0'});
});
