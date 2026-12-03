// Usta als App, the rules (src/ustaEvents.ts, docs/USTA_APP.md "Regeln"): each event kind from the facts of
// usta_owner_signals_v1, with the thresholds of the existing settings (operator alarm, opening hours, HACCP reminders)
// and the few constants of the feature; what resolves by itself and what stays; the push payload is never personal.
// Synthetic signals only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const ev=await loadModule('../src/ustaEvents.ts');

// Wednesday 02.12.2026; Berlin is UTC+1 in December.
const at=(local)=>new Date(`2026-12-02T${local}:00+01:00`);
const HOURS=[1,2,3,4,5,6,7].map(weekday=>({weekday,is_closed:weekday===1,opens_at:weekday===1?null:'11:00:00',closes_at:weekday===1?null:'22:00:00'}));
const DEVICES=[{id:'d1',name:'Kühlschrank Küche',kind:'cooling',max_celsius:7,is_active:true,sort_order:1,external_id:null,created_at:'2026-11-01T00:00:00Z'},
 {id:'d2',name:'Tiefkühltruhe',kind:'freezer',max_celsius:-18,is_active:true,sort_order:2,external_id:null,created_at:'2026-11-01T00:00:00Z'}];
function signals(over={}){
 return {generatedAt:'2026-12-02T12:00:00Z',timezone:'Europe/Berlin',today:'2026-12-02',
  thresholds:{ordersUnacknowledgedMinutes:20,checkoutStuckMinutes:30,checkoutStuckCount:1},
  ordersUnaccepted:[],ordersUnpaid:[],paymentAlerts:[],checkoutStuck:0,checkoutNeedsReview:0,
  sumup:{status:null,failedLastHour:0},kioskIssues:[],documents:[],
  hellocash:{status:null,failedJobs:0,failedReceipts:0,unclearReceipts:0,zReportErrorCode:null,zReportCheckedAt:null},
  haccp:{devices:[],settings:null,readings:[],outOfLimit:[]},openingHours:HOURS,
  revenue:[{date:'2026-12-02',cents:0,orders:0,cancelled:0},{date:'2026-12-01',cents:0,orders:0,cancelled:0}],...over};
}
const kinds=r=>r.events.map(e=>e.key);
const one=(r,key)=>r.events.find(e=>e.key===key);

test('an order not accepted: critical, per order, with the operator threshold in its reason and a link to it',()=>{
 const r=ev.deriveOwnerEvents(signals({ordersUnaccepted:[{id:'o1',number:512,createdAt:'2026-12-02T11:35:00Z'}]}),new Date('2026-12-02T12:00:00Z'));
 const e=one(r,'order_unaccepted:o1');
 assert.deepEqual({severity:e.severity,view:e.view,orderId:e.orderId,title:e.title},{severity:'critical',view:'orders',orderId:'o1',title:'Bestellung Nr. 512 wartet auf Annahme'});
 assert.equal(e.reason,'Seit 25 Min. nicht angenommen (Hinweis ab 20 Min.).');
 assert.ok(r.resolveKinds.includes('order_unaccepted'),'resolves once accepted');
});

test('handed over and not paid: only 30 minutes after the handover; cash or card in the reason',()=>{
 const now=new Date('2026-12-02T12:00:00Z');
 const r=ev.deriveOwnerEvents(signals({ordersUnpaid:[{id:'o1',number:7,totalCents:2150,paymentMethod:'cash',handedOverAt:'2026-12-02T11:20:00Z'},
  {id:'o2',number:8,totalCents:900,paymentMethod:'card',handedOverAt:'2026-12-02T11:45:00Z'}]}),now);
 assert.deepEqual(kinds(r),['order_unpaid:o1']);
 assert.match(one(r,'order_unpaid:o1').reason,/^21,50\s€ Barzahlung offen, übergeben um 12:20\.$/);
});

test('payments: late or on a cancelled order per order; attempts without end from the count threshold; reconciliation cases critical',()=>{
 const r=ev.deriveOwnerEvents(signals({paymentAlerts:[{id:'o3',number:9,kind:'on_cancelled',at:'2026-12-02T10:00:00Z'}],checkoutStuck:2,checkoutNeedsReview:1}),at('13:00'));
 assert.deepEqual(kinds(r).sort(),['payment_alert:o3','payment_pending:open','payment_review:open']);
 assert.equal(one(r,'payment_alert:o3').title,'Zahlung auf stornierte Bestellung Nr. 9');
 assert.equal(one(r,'payment_pending:open').count,2);
 assert.equal(one(r,'payment_review:open').severity,'critical');
 const below=ev.deriveOwnerEvents(signals({checkoutStuck:2,thresholds:{ordersUnacknowledgedMinutes:20,checkoutStuckMinutes:30,checkoutStuckCount:3}}),at('13:00'));
 assert.deepEqual(kinds(below),[],'below the operator count threshold');
});

test('SumUp: a broken connection; three failed card payments within the hour; kiosk payments without an order',()=>{
 const r=ev.deriveOwnerEvents(signals({sumup:{status:'error',failedLastHour:3},kioskIssues:[{id:'k1',kioskName:'Kiosk Eingang',totalCents:1250,createdAt:'2026-12-02T11:00:00Z',state:'paid'},
  {id:'k2',kioskName:'Kiosk Eingang',totalCents:800,createdAt:'2026-12-02T11:10:00Z',state:'open'}]}),at('13:00'));
 assert.deepEqual(kinds(r).sort(),['kiosk_payment:k1','kiosk_payment:k2','sumup_problem:connection','sumup_problem:failed']);
 assert.equal(one(r,'kiosk_payment:k1').severity,'critical');
 assert.equal(one(r,'kiosk_payment:k2').severity,'warning');
 assert.equal(one(r,'kiosk_payment:k1').view,'theke');
 assert.deepEqual(kinds(ev.deriveOwnerEvents(signals({sumup:{status:'connected',failedLastHour:2}}),at('13:00'))),[],'two failures are no event');
});

test('Belege: a recognized document to review, without sender or text',()=>{
 const r=ev.deriveOwnerEvents(signals({documents:[{id:'b1',type:'invoice',date:'2026-12-01',totalCents:11900,createdAt:'2026-12-02T08:00:00Z'},
  {id:'b2',type:null,date:null,totalCents:null,createdAt:'2026-12-02T09:00:00Z'}]}),at('13:00'));
 assert.equal(one(r,'document_new:b1').title,'Neuer Beleg erkannt: Rechnung');
 assert.match(one(r,'document_new:b1').reason,/^Rechnung · vom 01\.12\.2026 · 119,00\s€, zu prüfen\.$/);
 assert.equal(one(r,'document_new:b2').reason,'Beleg, zu prüfen.');
 assert.equal(one(r,'document_new:b1').severity,'info');
});

test('Kasse (HelloCash): only when connected or broken; connection, failed and unclear receipts, a failed Z-Bericht of the last two days',()=>{
 const hc={status:'error',failedJobs:1,failedReceipts:2,unclearReceipts:1,zReportErrorCode:'hellocash_401',zReportCheckedAt:'2026-12-02T05:10:00Z'};
 const r=ev.deriveOwnerEvents(signals({hellocash:hc}),at('13:00'));
 assert.deepEqual(kinds(r).sort(),['register_problem:connection','register_problem:failed','register_problem:unclear','register_problem:zreport:2026-12-02']);
 assert.equal(one(r,'register_problem:failed').count,3);
 assert.equal(one(r,'register_problem:failed').reason,'2 Kassenbelege nicht gebucht, 1 Artikel-Übertragung fehlgeschlagen.');
 assert.deepEqual(kinds(ev.deriveOwnerEvents(signals({hellocash:{...hc,status:'not_connected'}}),at('13:00'))),[],'not connected: nothing');
 const old=ev.deriveOwnerEvents(signals({hellocash:{...hc,status:'connected',failedJobs:0,failedReceipts:0,unclearReceipts:0,zReportCheckedAt:'2026-11-29T05:10:00Z'}}),at('13:00'));
 assert.deepEqual(kinds(old),[],'an old Z-Bericht error');
});

test('HACCP: a round is missing one hour after its window opened (opening 11:30, closing 22:30); complete rounds are resolved by key',()=>{
 const haccp={devices:DEVICES,settings:null,readings:[],outOfLimit:[]};
 assert.deepEqual(kinds(ev.deriveOwnerEvents(signals({haccp}),at('11:29'))).filter(k=>k.startsWith('haccp')),['haccp_missing:2026-12-01:opening','haccp_missing:2026-12-01:closing'],'yesterday unentered, today not yet');
 const noon=ev.deriveOwnerEvents(signals({haccp:{...haccp,readings:[{device_id:'d1',round:'opening',business_date:'2026-12-02',kind:'device'}]}}),at('11:31'));
 const e=one(noon,'haccp_missing:2026-12-02:opening');
 assert.equal(e.reason,'Öffnungsrunde vom 02.12.2026 ist nicht vollständig: 1 von 2 Geräten erfasst.');
 assert.equal(e.count,1);
 assert.equal(e.occurredAt,at('11:30').toISOString(),'when it became missing');
 const done=ev.deriveOwnerEvents(signals({haccp:{...haccp,readings:['d1','d2'].flatMap(d=>['opening','closing'].flatMap(round=>['2026-12-01','2026-12-02'].map(date=>({device_id:d,round,business_date:date,kind:'device'}))))}}),at('23:00'));
 assert.deepEqual(kinds(done).filter(k=>k.startsWith('haccp')),[]);
 assert.deepEqual(done.resolveKeys.sort(),['haccp_missing:2026-12-01:closing','haccp_missing:2026-12-01:opening','haccp_missing:2026-12-02:closing','haccp_missing:2026-12-02:opening']);
 assert.ok(!done.resolveKinds.includes('haccp_missing'),'never resolved by absence');
 const off=ev.deriveOwnerEvents(signals({haccp:{...haccp,settings:{remindOpening:false,remindClosing:false}}}),at('23:00'));
 assert.deepEqual(kinds(off).filter(k=>k.startsWith('haccp')),[],'reminders off');
 const monday=ev.deriveOwnerEvents(signals({haccp}),new Date('2026-12-07T15:00:00+01:00'));
 assert.deepEqual(kinds(monday).filter(k=>k.startsWith('haccp_missing:2026-12-07')),[],'Ruhetag');
});

test('HACCP: a reading out of limit, per reading, with device and limit, without initials or the action text; it stays',()=>{
 const r=ev.deriveOwnerEvents(signals({haccp:{devices:[],settings:null,readings:[],outOfLimit:[
  {id:'r1',deviceName:'Kühlschrank Küche',kind:'device',celsius:9.5,limitType:'max',limitCelsius:7,enteredAt:'2026-12-02T10:05:00Z',businessDate:'2026-12-02'},
  {id:'r2',deviceName:'koefte',kind:'core',celsius:68,limitType:'min',limitCelsius:72,enteredAt:'2026-12-02T10:10:00Z',businessDate:'2026-12-02'}]}}),at('13:00'));
 assert.equal(one(r,'haccp_over_limit:r1').reason,'Kühlschrank Küche: 9,5 °C (Grenzwert höchstens 7 °C) am 02.12.2026, 11:05. Eine Maßnahme ist eingetragen.');
 assert.equal(one(r,'haccp_over_limit:r2').title,'Temperatur unter Grenzwert');
 assert.ok(!r.resolveKinds.includes('haccp_over_limit'));
});

test('day summary: 30 min after closing (22:30), revenue and orders against the same weekday a week before; none on a Ruhetag',()=>{
 const revenue=[{date:'2026-12-02',cents:123450,orders:87,cancelled:2},{date:'2026-11-25',cents:110000,orders:80,cancelled:0}];
 assert.deepEqual(kinds(ev.deriveOwnerEvents(signals({revenue}),at('22:29'))),[]);
 const r=ev.deriveOwnerEvents(signals({revenue}),at('22:31'));
 const e=one(r,'day_summary:2026-12-02');
 assert.equal(e.title,'Tagesabschluss Mi, 02.12.');
 assert.match(e.reason,/^Umsatz 1\.234,50\s€ aus 87 Bestellungen · Vorwoche 1\.100,00\s€ \(\+12 %\) · 2 storniert\.$/);
 assert.equal(e.view,'overview');
 assert.ok(!r.resolveKinds.includes('day_summary'));
 // After midnight, yesterday's summary is still made (until 12 hours after it was due).
 assert.ok(kinds(ev.deriveOwnerEvents(signals({revenue:[{date:'2026-12-01',cents:500,orders:1,cancelled:0}]}),at('00:10'))).includes('day_summary:2026-12-01'));
 assert.ok(!kinds(ev.deriveOwnerEvents(signals({revenue:[{date:'2026-12-01',cents:500,orders:1,cancelled:0}]}),at('11:00'))).includes('day_summary:2026-12-01'),'too late');
 const monday=ev.deriveOwnerEvents(signals({revenue:[{date:'2026-12-07',cents:0,orders:0,cancelled:0}]}),new Date('2026-12-07T23:00:00+01:00'));
 assert.deepEqual(kinds(monday),[]);
});

test('summary time: closing after midnight counts on the day it started; without opening hours 22:00',()=>{
 assert.equal(ev.summaryMinute([{weekday:3,is_closed:false,opens_at:'17:00',closes_at:'02:00'}],'2026-12-02'),26*60+30);
 assert.equal(ev.summaryMinute([],'2026-12-02'),22*60);
 assert.equal(ev.summaryMinute([{weekday:3,is_closed:true,opens_at:null,closes_at:null}],'2026-12-02'),null);
});

test('push payload: one event its generic title and id; several only a count; nothing personal ever',()=>{
 assert.equal(ev.pushPayload([]),null);
 assert.deepEqual(ev.pushPayload([{id:'e1',severity:'critical',kind:'order_unaccepted'}]),{t:'Usta: Bitte ansehen',id:'e1'});
 assert.deepEqual(ev.pushPayload([{id:'e1',severity:'info',kind:'day_summary'}]),{t:'Usta: Tagesabschluss',id:'e1'});
 assert.deepEqual(ev.pushPayload([{id:'e1',severity:'warning',kind:'document_new'},{id:'e2',severity:'info',kind:'document_new'}]),{t:'Usta: 2 neue Ereignisse'});
});

test('every event has the fields the database checks: key starts with its kind, title and reason within limits, an admin page',()=>{
 const r=ev.deriveOwnerEvents(signals({ordersUnaccepted:[{id:'o1',number:null,createdAt:'2026-12-02T11:00:00Z'}],checkoutStuck:1,checkoutNeedsReview:1,
  sumup:{status:'error',failedLastHour:5},documents:[{id:'b1',type:'letter',date:null,totalCents:null,createdAt:'2026-12-02T08:00:00Z'}],
  hellocash:{status:'connected',failedJobs:0,failedReceipts:1,unclearReceipts:1,zReportErrorCode:null,zReportCheckedAt:null},
  haccp:{devices:DEVICES,settings:null,readings:[],outOfLimit:[]},revenue:[{date:'2026-12-02',cents:100,orders:1,cancelled:0}]}),at('23:00'));
 assert.ok(r.events.length>=8);
 for(const e of r.events){
  assert.match(e.key,/^[a-z_]{1,40}:[A-Za-z0-9_.:-]{1,120}$/,e.key);
  assert.equal(e.key.split(':')[0],e.kind);
  assert.ok(e.title.length>=1&&e.title.length<=120,e.title);
  assert.ok(e.reason.length>=1&&e.reason.length<=300,e.reason);
  assert.match(e.view,/^[a-zA-Z]{1,40}$/);
  assert.ok(!Number.isNaN(new Date(e.occurredAt).getTime()),e.key);
 }
 assert.equal(one(r,'order_unaccepted:o1').title,'Bestellung ohne Nummer wartet auf Annahme');
});

test('a letter Usta read: its deadline in the feed (the nearer the more urgent), the kind of letter only, resolved once answered',()=>{
 const now=new Date('2026-12-02T12:00:00Z');
 const L='0b000000-0000-4000-8000-0000000000b1';
 const letters=[{id:L,kind:'reply',category:'Behörde',deadline:'2026-12-03',readAt:'2026-12-01T09:00:00Z'},
  {id:'l2',kind:'file',category:'Versicherung',deadline:'2026-12-08',readAt:'2026-12-01T09:00:00Z'},
  {id:'l3',kind:'file',category:null,deadline:'2027-01-20',readAt:'2026-12-01T09:00:00Z'},
  {id:'l4',kind:'reply',category:'Kunde',deadline:null,readAt:'2026-12-01T09:00:00Z'},
  {id:'l5',kind:'reply',category:'Vermieter',deadline:'2026-11-30',readAt:'2026-11-20T09:00:00Z'}];
 const r=ev.deriveOwnerEvents(signals({letters}),now);
 const e=one(r,`letter_due:${L}`);
 assert.deepEqual({kind:e.kind,severity:e.severity,view:e.view,title:e.title},{kind:'letter_due',severity:'critical',view:'documents',title:'Brief beantworten bis 03.12.2026'});
 assert.equal(e.reason,'Behörde · Frist 03.12.2026 (noch 1 Tag) · Antwort nötig: Usta hat einen Entwurf im Chat.');
 assert.equal(one(r,'letter_due:l2').severity,'warning');
 assert.equal(one(r,'letter_due:l2').title,'Frist aus Brief: 08.12.2026');
 assert.equal(one(r,'letter_due:l3').severity,'info');
 assert.match(one(r,'letter_due:l3').reason,/^Brief · /);
 assert.equal(one(r,'letter_due:l4').severity,'warning');
 assert.equal(one(r,'letter_due:l4').title,'Brief beantworten');
 assert.match(one(r,'letter_due:l5').reason,/Frist 30\.11\.2026 ist vorbei/);
 assert.equal(one(r,'letter_due:l5').severity,'critical');
 assert.ok(r.resolveKinds.includes('letter_due'),'resolves once answered or done');
 assert.deepEqual(ev.deriveOwnerEvents(signals(),now).events.filter(x=>x.kind==='letter_due'),[],'no letters, no event');
});
