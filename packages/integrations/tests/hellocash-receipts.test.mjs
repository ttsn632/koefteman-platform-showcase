// HelloCash receipts (src/hellocashReceipts.ts, docs/HELLOCASH.md "Belege"): online payments as invoices, cash orders
// parked at acceptance and checked out with "Bar", cancellations, the platform switch, a register without TSE and,
// above all, exactly once: an unclear request is never sent again, it is searched in HelloCash. Fake store and fake
// HelloCash client; no database, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const {HelloCashError}=await load('hellocash.ts');
const {helloCashReceiptHandlers,invoiceItems,receiptText,parkedName,RECONCILE_WAITS}=await load('hellocashReceipts.ts');
const T='tenant-1',O='order-1',K='11111111-1111-4111-8111-111111111111',C='33333333-3333-4333-8333-333333333333';
const LINES=[{kind:'product',name:'Köfte Classic',quantity:2,unitCents:750,taxRate:7,productId:K,discountCents:0},
 {kind:'option',name:'Ohne Brot',quantity:2,unitCents:0,taxRate:7,productId:null,discountCents:0},
 {kind:'product',name:'Cola',quantity:1,unitCents:250,taxRate:19,productId:C,discountCents:50},
 {kind:'delivery',name:'Liefergebühr',quantity:1,unitCents:250,taxRate:7,productId:null,discountCents:0}];
const TOTAL=1950;
const row=(over={})=>({id:'sale-1',kind:'sale',status:'pending',testMode:true,paymentMethod:'stripe',externalId:null,externalNumber:null,parkedId:null,
 request:null,grossCents:null,attemptedAt:null,reconcileCount:0,errorCode:null,...over});
const invoice=(over={})=>({id:9001,number:'RE-17',status:'completed',mode:'test',grossTotal:19.5,note:receiptText('47'),
 taxes:[{rate:7,gross:17.5,net:16.36,tax:1.14},{rate:19,gross:2,net:1.68,tax:0.32}],signature:{qrCodeData:'V0;TSE',text:'TSE',lines:[{label:'TSE-Seriennummer',value:'abc'}]},
 cancellationSignature:null,cancellationNumber:null,createdAt:'2026-10-23T10:00:05Z',...over});
const OUTPUT={link:'https://myhellocash.com/r/abc',qr:'data:image/svg+xml;base64,PHN2Zz4='};

function setup({sale=row(),cancellation=null,order={},lines=LINES,gate='test',client:overrides={},connected=true,methods=['Bar','Kreditkarte'],employees=[{id:3,name:'Online-Shop'}],companyId='4711'}={}){
 const calls=[],rows={},rejected=[];
 if(sale)rows.sale={...sale};
 if(cancellation)rows.cancellation={...cancellation};
 const ord={id:O,orderNumber:'47',status:'confirmed',paymentMethod:sale?.paymentMethod??'stripe',paymentStatus:'paid',totalCents:TOTAL,...order};
 const client={
  listPaymentMethods:async()=>{calls.push(['methods']);return methods.map((name,i)=>({id:i+1,name,type:'other',status:'active'}))},
  createPaymentMethod:async input=>{calls.push(['createMethod',input]);return {id:99,name:input.name,type:input.type,status:'active'}},
  listEmployees:async()=>{calls.push(['employees']);return employees},
  createInvoice:async input=>{calls.push(['invoice',input]);return {invoice:invoice(),output:OUTPUT}},
  parkInvoice:async input=>{calls.push(['park',input]);return {id:501,name:input.name,totalGross:19.5}},
  listParkedInvoices:async()=>{calls.push(['parked']);return []},
  checkoutParkedInvoice:async(id,input)=>{calls.push(['checkout',String(id),input]);return {invoice:invoice({note:null}),output:OUTPUT}},
  discardParkedInvoice:async(id,input)=>{calls.push(['discard',String(id),input])},
  listInvoices:async query=>{calls.push(['list',query]);return []},
  getInvoice:async id=>{calls.push(['get',String(id)]);return invoice({id:Number(id)})},
  cancelInvoice:async(id,input)=>{calls.push(['cancel',String(id),input]);return invoice({id:Number(id),status:'cancelled',cancellationNumber:3,cancellationSignature:{qrCodeData:'C',text:'C',lines:[]}})},
  ...overrides};
 const store={
  context:async()=>({order:ord,lines:Array.isArray(lines)?lines:lines,articles:{[K]:'201',[C]:'202'},sale:rows.sale?{...rows.sale}:null,cancellation:rows.cancellation?{...rows.cancellation}:null,companyId}),
  record:async(id,from,status,data={})=>{
   const key=Object.keys(rows).find(k=>rows[k].id===id);
   if(!key||!from.includes(rows[key].status))return false;
   // As record_order_receipt_v1: a row bound to another company only takes steps that send nothing, and stays flagged.
   const elsewhere=!!rows[key].companyId&&rows[key].companyId!==companyId;
   if(elsewhere&&!['pending','failed','skipped'].includes(status))return false;
   const next={...rows[key],status};
   for(const [k,v] of Object.entries(data))next[k]=k==='attemptedAt'&&v==='now'?'2026-10-23T10:00:00Z':v;
   if(elsewhere)next.errorCode='company_changed';
   rows[key]=next;
   return true;
  },
  tokenRejected:async t=>{rejected.push(t)},
 };
 const handlersFor=g=>helloCashReceiptHandlers({clientFor:async()=>connected?client:null,store,gate:g});
 const handlers=handlersFor(gate);
 const job=(kind='receipt.sale',over={})=>({id:'job-1',tenantId:T,provider:'hellocash',kind,subjectType:'order',subjectId:O,payload:{},attempts:1,maxAttempts:8,leaseToken:'l',...over});
 return {handlers,calls,rows,rejected,job,ord,run:(kind='receipt.sale',over)=>handlers[kind](job(kind,over)),
  runWith:(g,kind='receipt.sale',over)=>handlersFor(g)[kind](job(kind,over))};
}
const posts=calls=>calls.filter(c=>['invoice','park','checkout','cancel'].includes(c[0]));

test('online payment: one signed test invoice with gross prices, our rates, article ids, the order number and the digital receipt',async()=>{
 const s=setup();
 const result=await s.run();
 assert.equal(result.outcome,'succeeded');
 const [,body]=s.calls.find(c=>c[0]==='invoice');
 assert.deepEqual(body,{items:[
  {name:'Köfte Classic',quantity:2,price:7.5,tax_rate:7,article_id:201},{name:'Ohne Brot',quantity:2,price:0,tax_rate:7},
  {name:'Cola',quantity:1,price:2.5,tax_rate:19,article_id:202,discount_unit:'absolute',discount_value:0.5},{name:'Liefergebühr',quantity:1,price:2.5,tax_rate:7}],
  payment_method:'Stripe (online)',text:'Online-Bestellung Nr. 47',test_mode:true,output_format:'digital',locale:'de_DE',cashier_id:3});
 // The payment method did not exist yet: created once as "Sonstige".
 assert.deepEqual(s.calls.find(c=>c[0]==='createMethod')[1],{name:'Stripe (online)',type:'other'});
 assert.equal(s.rows.sale.status,'issued');
 assert.equal(s.rows.sale.request,'invoice');
 assert.equal(s.rows.sale.externalId,'9001');
 assert.equal(s.rows.sale.externalNumber,'RE-17');
 assert.equal(s.rows.sale.receiptUrl,OUTPUT.link);
 assert.equal(s.rows.sale.receiptQr,OUTPUT.qr);
 assert.equal(s.rows.sale.grossCents,TOTAL);
 assert.deepEqual(s.rows.sale.taxes,[{rate:7,grossCents:1750,netCents:1636,vatCents:114},{rate:19,grossCents:200,netCents:168,vatCents:32}]);
 assert.equal(s.rows.sale.errorCode,null);
 // Done: a second run of the same job books nothing.
 const again=await s.run();
 assert.equal(again.outcome,'skipped');
 assert.equal(posts(s.calls).length,1);
});

test('PayPal uses its own payment method; an existing one is not created again',async()=>{
 const s=setup({sale:row({paymentMethod:'paypal'}),methods:['Bar','PayPal (online)']});
 await s.run();
 assert.equal(s.calls.find(c=>c[0]==='invoice')[1].payment_method,'PayPal (online)');
 assert.equal(s.calls.some(c=>c[0]==='createMethod'),false);
});

test('platform switch: a receipt it refuses is skipped for good (off: all, test: live ones); nothing is sent',async()=>{
 const off=setup({gate:'off'});
 const r1=await off.run();
 assert.deepEqual([r1.outcome,r1.errorCode],['skipped','receipts_off']);
 assert.equal(off.rows.sale.status,'skipped');
 assert.equal(off.rows.sale.errorCode,'receipts_off');
 assert.match(off.rows.sale.errorMessage,/auch nicht nachträglich/);
 assert.equal(off.calls.length,0);
 const live=setup({sale:row({testMode:false}),gate:'test'});
 const r2=await live.run();
 assert.deepEqual([r2.outcome,r2.errorCode],['skipped','live_receipts_off']);
 assert.equal(live.rows.sale.status,'skipped');
 assert.equal(live.calls.length,0);
 const open=setup({sale:row({testMode:false}),gate:'live'});
 assert.equal((await open.run()).outcome,'succeeded');
 assert.equal(open.calls.find(c=>c[0]==='invoice')[1].test_mode,false);
});

test('gate mismatch: database gate live, secret test or unset: the live receipt is skipped and not booked once the secret is live',async()=>{
 for(const gate of ['test','off']){
  const s=setup({sale:row({testMode:false}),gate});
  assert.equal((await s.run()).outcome,'skipped',gate);
  assert.equal(s.rows.sale.status,'skipped');
  const later=await s.runWith('live');
  assert.equal(later.outcome,'skipped',gate);
  assert.equal(posts(s.calls).length,0,'never booked later');
  assert.equal(s.rows.sale.status,'skipped');
 }
});

test('platform switch closed meanwhile: a parked sale and the cancellation of a booked receipt wait, nothing is dropped',async()=>{
 const parked=setup({sale:row({paymentMethod:'cash',testMode:false,status:'parked',parkedId:'601'}),order:{paymentMethod:'cash'},gate:'test'});
 const r1=await parked.run();
 assert.deepEqual([r1.outcome,r1.errorCode],['deferred','live_receipts_off']);
 assert.equal(parked.rows.sale.status,'parked');
 assert.equal(posts(parked.calls).length,0);
 const cancel=setup({sale:row({status:'issued',externalId:'9001'}),cancellation:row({id:'r-cancel',kind:'cancellation'}),order:{status:'cancelled'},gate:'off'});
 const r2=await cancel.run('receipt.cancel');
 assert.deepEqual([r2.outcome,r2.errorCode],['deferred','receipts_off']);
 assert.equal(cancel.rows.cancellation.status,'pending');
 assert.equal(posts(cancel.calls).length,0);
});

test('cash in live mode: parked when accepted, checked out with "Bar" when paid',async()=>{
 const s=setup({sale:row({paymentMethod:'cash',testMode:false}),order:{paymentMethod:'cash',paymentStatus:'pending'},gate:'live'});
 const parked=await s.run();
 assert.equal(parked.outcome,'succeeded');
 assert.deepEqual(s.calls.find(c=>c[0]==='park')[1].name,parkedName('47'));
 assert.equal(s.calls.find(c=>c[0]==='park')[1].items.length,4);
 assert.equal(s.rows.sale.status,'parked');
 assert.equal(s.rows.sale.parkedId,'501');
 // Not paid yet: nothing more.
 assert.equal((await s.run()).outcome,'skipped');
 s.ord.paymentStatus='paid';
 const done=await s.run();
 assert.equal(done.outcome,'succeeded');
 const [,id,body]=s.calls.find(c=>c[0]==='checkout');
 assert.equal(id,'501');
 assert.deepEqual(body,{payment_method:'Bar',output_format:'digital',cashier_id:3});
 assert.equal(s.calls.some(c=>c[0]==='createMethod'),false);
 assert.equal(s.rows.sale.status,'issued');
 assert.equal(posts(s.calls).length,2);
});

test('cash in test mode is not parked (parking has no test mode); booked as a test invoice when paid',async()=>{
 const waiting=setup({sale:row({paymentMethod:'cash'}),order:{paymentMethod:'cash',paymentStatus:'pending'}});
 assert.equal((await waiting.run()).outcome,'skipped');
 assert.equal(waiting.calls.length,0);
 const paid=setup({sale:row({paymentMethod:'cash'}),order:{paymentMethod:'cash'}});
 await paid.run();
 const body=paid.calls.find(c=>c[0]==='invoice')[1];
 assert.equal(body.payment_method,'Bar');
 assert.equal(body.test_mode,true);
});

test('exactly once: a timeout is never sent again; the next run finds the invoice by order number and amount',async()=>{
 let sent=0;
 const s=setup({client:{createInvoice:async input=>{sent++;throw new HelloCashError('network',0,'timeout')},
  listInvoices:async query=>{s.calls.push(['list',query]);return [{id:7,number:'RE-1',status:'completed',grossTotal:19.5,createdAt:'2026-10-23T09:00:00Z'},
   {id:9001,number:'RE-17',status:'completed',grossTotal:19.5,createdAt:'2026-10-23T10:00:03Z'},{id:9002,number:'RE-18',status:'completed',grossTotal:3,createdAt:'2026-10-23T10:00:04Z'}]},
  getInvoice:async id=>{s.calls.push(['get',String(id)]);return invoice({id:Number(id),note:Number(id)===9001?receiptText('47'):receiptText('46')})}}});
 const first=await s.run();
 assert.equal(first.outcome,'retry');
 assert.equal(first.retryAfterSeconds,RECONCILE_WAITS[0]);
 assert.equal(s.rows.sale.status,'unknown');
 const second=await s.run();
 assert.equal(second.outcome,'succeeded');
 assert.equal(sent,1);
 assert.deepEqual(s.calls.find(c=>c[0]==='list')[1],{from:'2026-10-22',to:'2026-10-24'});
 // Only candidates with our amount, booked after the attempt (minus a margin), are read in full.
 assert.deepEqual(s.calls.filter(c=>c[0]==='get').map(c=>c[1]),['9001']);
 assert.equal(s.rows.sale.status,'issued');
 assert.equal(s.rows.sale.externalNumber,'RE-17');
 // The digital receipt link cannot be issued again.
 assert.equal(s.rows.sale.receiptUrl,null);
});

test('exactly once: an unclear invoice that HelloCash does not show is searched three times, then a human decides',async()=>{
 let sent=0;
 const s=setup({client:{createInvoice:async()=>{sent++;throw new HelloCashError('unavailable',503,'http_503')}}});
 await s.run();
 const results=[];
 for(let i=0;i<RECONCILE_WAITS.length;i++)results.push(await s.run());
 assert.deepEqual(results.map(r=>r.outcome),['retry','retry','failed']);
 assert.equal(results[2].errorCode,'receipt_unclear');
 assert.equal(s.rows.sale.status,'unknown');
 assert.match(s.rows.sale.errorMessage,/Erneut buchen/);
 assert.equal(sent,1);
 // A run after that (e.g. another payment event) still does not send.
 await s.run();
 assert.equal(sent,1);
});

test('exactly once: a run that stopped after "sending" is cleared up by searching, not by sending',async()=>{
 const s=setup({sale:row({status:'sending',request:'invoice',attemptedAt:'2026-10-23T10:00:00Z'}),
  client:{listInvoices:async()=>[{id:9001,number:'RE-17',status:'completed',grossTotal:19.5,createdAt:'2026-10-23T10:00:05Z'}]}});
 await s.run();
 assert.equal(posts(s.calls).length,0);
 assert.equal(s.rows.sale.status,'issued');
});

test('found twice in HelloCash: the receipt is recorded with a warning for a human',async()=>{
 const s=setup({sale:row({status:'unknown',request:'invoice',attemptedAt:'2026-10-23T10:00:00Z'}),
  client:{listInvoices:async()=>[{id:1,number:'A',status:'completed',grossTotal:19.5,createdAt:null},{id:2,number:'B',status:'completed',grossTotal:19.5,createdAt:null}]}});
 await s.run();
 assert.equal(s.rows.sale.status,'issued');
 assert.equal(s.rows.sale.errorCode,'duplicate_receipts');
 assert.match(s.rows.sale.errorMessage,/2 Belege/);
});

test('an unclear park is found by its name; a checkout that stayed parked is sent again (a second checkout answers 409)',async()=>{
 const park=setup({sale:row({paymentMethod:'cash',testMode:false,status:'unknown',request:'park',attemptedAt:'2026-10-23T10:00:00Z'}),
  order:{paymentMethod:'cash',paymentStatus:'pending'},gate:'live',client:{listParkedInvoices:async()=>[{id:600,name:'Online Nr. 46',totalGross:5},{id:601,name:'Online Nr. 47',totalGross:19.5}]}});
 assert.equal((await park.run()).outcome,'succeeded');
 assert.equal(park.rows.sale.status,'parked');
 assert.equal(park.rows.sale.parkedId,'601');
 assert.equal(posts(park.calls).length,0);
 const checkout=setup({sale:row({paymentMethod:'cash',testMode:false,status:'unknown',request:'checkout',parkedId:'601',attemptedAt:'2026-10-23T10:00:00Z'}),
  order:{paymentMethod:'cash'},gate:'live',client:{listParkedInvoices:async()=>[{id:601,name:'Online Nr. 47',totalGross:19.5}]}});
 await checkout.run();
 assert.deepEqual(posts(checkout.calls).map(c=>c[0]),['checkout']);
 assert.equal(checkout.rows.sale.status,'issued');
});

test('checkout answered 409 (checked out at the register meanwhile): the invoice is searched, not booked again',async()=>{
 const s=setup({sale:row({paymentMethod:'cash',testMode:false,status:'parked',parkedId:'601'}),order:{paymentMethod:'cash'},gate:'live',
  client:{checkoutParkedInvoice:async id=>{s.calls.push(['checkout',String(id)]);throw new HelloCashError('conflict',409,'http_409')},
   listInvoices:async()=>[{id:777,number:'RE-9',status:'completed',grossTotal:19.5,createdAt:'2026-10-23T10:00:01Z'}],
   getInvoice:async id=>invoice({id:Number(id),number:'RE-9',note:null})}});
 const first=await s.run();
 assert.equal(first.outcome,'retry');
 assert.equal(s.rows.sale.status,'unknown');
 await s.run();
 assert.equal(s.rows.sale.status,'issued');
 assert.equal(s.rows.sale.externalNumber,'RE-9');
 assert.equal(posts(s.calls).length,1);
});

test('unclear checkout: an invoice with our total but another split per rate (a counter sale) is not taken; a human decides',async()=>{
 const s=setup({sale:row({paymentMethod:'cash',testMode:false,status:'unknown',request:'checkout',parkedId:'601',attemptedAt:'2026-10-23T10:00:00Z',reconcileCount:RECONCILE_WAITS.length}),
  order:{paymentMethod:'cash'},gate:'live',
  client:{listInvoices:async()=>[{id:778,number:'RE-10',status:'completed',grossTotal:19.5,createdAt:'2026-10-23T10:00:01Z'}],
   getInvoice:async id=>invoice({id:Number(id),number:'RE-10',note:null,taxes:[{rate:7,gross:9.5,net:8.88,tax:0.62},{rate:19,gross:10,net:8.4,tax:1.6}]})}});
 await s.run();
 assert.equal(s.rows.sale.status,'unknown');
 assert.equal(s.rows.sale.externalId,null);
 assert.equal(s.rows.sale.errorCode,'receipt_unclear');
 assert.equal(posts(s.calls).length,0);
});

test('company changed: a receipt bound to the previous company is never sent to the new one, whatever its error code says',async()=>{
 const parked=setup({sale:row({paymentMethod:'cash',testMode:false,status:'parked',parkedId:'601',companyId:'4711'}),order:{paymentMethod:'cash'},gate:'live',companyId:'4712'});
 assert.deepEqual([(await parked.run()).errorCode,parked.rows.sale.status],['company_changed','parked']);
 assert.equal(parked.calls.length,0);
 const late=setup({sale:row({status:'pending',companyId:'4711',errorCode:'rate_limited'}),companyId:'4712'});
 assert.equal((await late.run()).errorCode,'company_changed');
 assert.deepEqual([late.rows.sale.status,late.rows.sale.errorCode],['pending','company_changed'],'flagged again for a human');
 assert.equal(late.calls.length,0);
 const unclear=setup({sale:row({status:'unknown',request:'invoice',attemptedAt:'2026-10-23T10:00:00Z',companyId:'4711'}),companyId:'4712'});
 assert.equal((await unclear.run()).errorCode,'company_changed');
 assert.equal(unclear.calls.length,0,'not searched in the new company');
 // "Geprüft" cleared the warning on the issued sale; the order is refunded afterwards.
 const cancel=setup({sale:row({status:'issued',externalId:'9001',companyId:'4711',errorCode:null}),cancellation:row({id:'r-cancel',kind:'cancellation',companyId:'4711'}),
  order:{paymentStatus:'refunded'},gate:'live',companyId:'4712'});
 assert.equal((await cancel.run('receipt.cancel')).errorCode,'company_changed');
 assert.deepEqual([cancel.rows.cancellation.status,cancel.rows.cancellation.errorCode],['failed','company_changed']);
 assert.equal(cancel.calls.length,0);
 const same=setup({sale:row({status:'issued',externalId:'9001',companyId:'4711'}),cancellation:row({id:'r-cancel',kind:'cancellation',companyId:'4711'}),order:{status:'cancelled'}});
 assert.equal((await same.run('receipt.cancel')).outcome,'succeeded');
 assert.deepEqual(posts(same.calls).map(c=>c[0]),['cancel']);
});

test('451 tse_required: refused cleanly, nothing booked, the tenant waits; the receipt can be booked again later',async()=>{
 const s=setup({client:{createInvoice:async()=>{throw new HelloCashError('tse_required',451,'tse_required')}}});
 const result=await s.run();
 assert.equal(result.outcome,'failed');
 assert.equal(result.errorCode,'tse_required');
 assert.equal(result.pauseTenant,true);
 assert.equal(s.rows.sale.status,'failed');
 assert.match(s.rows.sale.errorMessage,/keine TSE aktiv/);
});

test('a parked sale that cannot be checked out stays parked (never replaced by a second invoice)',async()=>{
 const s=setup({sale:row({paymentMethod:'cash',testMode:false,status:'parked',parkedId:'601'}),order:{paymentMethod:'cash'},gate:'live',
  client:{checkoutParkedInvoice:async()=>{throw new HelloCashError('tse_required',451,'tse_required')}}});
 await s.run();
 assert.equal(s.rows.sale.status,'parked');
 assert.equal(s.rows.sale.errorCode,'tse_required');
});

test('refusals: a rejected value fails with the reason, a rate limit and a rejected token wait with the row as it was',async()=>{
 const invalid=setup({client:{createInvoice:async()=>{throw new HelloCashError('validation',422,'tax_rate_not_found',null,['items.0.tax_rate'])}}});
 const r1=await invalid.run();
 assert.equal(r1.errorCode,'validation:tax_rate_not_found');
 assert.equal(invalid.rows.sale.status,'failed');
 const limited=setup({client:{createInvoice:async()=>{throw new HelloCashError('rate_limited',429,'rate_limited',30)}}});
 const r2=await limited.run();
 assert.deepEqual([r2.outcome,r2.retryAfterSeconds,r2.pauseTenant],['deferred',30,true]);
 assert.equal(limited.rows.sale.status,'pending');
 const token=setup({client:{createInvoice:async()=>{throw new HelloCashError('unauthorized',401,'unauthorized')}}});
 await token.run();
 assert.deepEqual(token.rejected,[T]);
 assert.equal(token.rows.sale.status,'pending');
 // A missing scope before anything is sent: written to the receipt, the job waits.
 const scope=setup({client:{listPaymentMethods:async()=>{throw new HelloCashError('forbidden',403,'forbidden')}}});
 const r4=await scope.run();
 assert.equal(r4.outcome,'deferred');
 assert.equal(scope.rows.sale.status,'pending');
 assert.equal(scope.rows.sale.errorCode,'forbidden');
 assert.match(scope.rows.sale.errorMessage,/payment_methods:read/);
 assert.equal(posts(scope.calls).length,0);
});

test('lines the core refused: failed with the explanation, nothing sent',async()=>{
 const s=setup({lines:{error:'vat_mismatch',message:'Die Belegzeilen passen nicht zur MwSt.-Aufteilung.'}});
 const result=await s.run();
 assert.equal(result.outcome,'failed');
 assert.equal(s.rows.sale.status,'failed');
 assert.equal(s.rows.sale.errorCode,'lines:vat_mismatch');
 assert.equal(s.calls.length,0);
});

test('another amount booked than ordered (e.g. prices read as net) is flagged on the issued receipt',async()=>{
 const s=setup({client:{createInvoice:async()=>({invoice:invoice({grossTotal:21.4}),output:OUTPUT})}});
 await s.run();
 assert.equal(s.rows.sale.status,'issued');
 assert.equal(s.rows.sale.errorCode,'amount_mismatch');
 assert.match(s.rows.sale.errorMessage,/21,40 €.*19,50 €/);
});

test('not paid, cancelled, not connected: nothing happens',async()=>{
 assert.equal((await setup({order:{paymentStatus:'pending'}}).run()).detail.action,'waiting');
 assert.equal((await setup({order:{status:'cancelled'}}).run()).outcome,'skipped');
 const off=setup({connected:false});
 assert.equal((await off.run()).errorCode,'not_connected');
});

test('cancellation: an issued receipt is cancelled in HelloCash with its number recorded',async()=>{
 const s=setup({sale:row({status:'issued',externalId:'9001'}),cancellation:row({id:'cancel-1',kind:'cancellation'}),order:{status:'cancelled'}});
 const result=await s.run('receipt.cancel');
 assert.equal(result.outcome,'succeeded');
 assert.deepEqual(s.calls.find(c=>c[0]==='cancel').slice(1),['9001',{reason:'Bestellung storniert',cashier_id:3}]);
 assert.equal(s.rows.cancellation.status,'issued');
 assert.equal(s.rows.cancellation.externalNumber,'3');
 assert.equal(s.rows.cancellation.grossCents,-TOTAL);
 // A refund says so.
 const refund=setup({sale:row({status:'issued',externalId:'9001'}),cancellation:row({id:'cancel-1',kind:'cancellation'}),order:{paymentStatus:'refunded'}});
 await refund.run('receipt.cancel');
 assert.equal(refund.calls.find(c=>c[0]==='cancel')[2].reason,'Zahlung erstattet');
});

test('cancellation of a parked sale discards it; without the employee "Online-Shop" it waits with an explanation',async()=>{
 const s=setup({sale:row({paymentMethod:'cash',testMode:false,status:'parked',parkedId:'601'}),cancellation:row({id:'cancel-1',kind:'cancellation',testMode:false}),
  order:{status:'cancelled',paymentMethod:'cash',paymentStatus:'pending'},gate:'live'});
 await s.run('receipt.cancel');
 assert.deepEqual(s.calls.find(c=>c[0]==='discard').slice(1),['601',{employee_id:3,reason:'Bestellung storniert'}]);
 assert.equal(s.rows.sale.status,'discarded');
 assert.equal(s.rows.cancellation.status,'skipped');
 const missing=setup({sale:row({paymentMethod:'cash',testMode:false,status:'parked',parkedId:'601'}),cancellation:row({id:'cancel-1',kind:'cancellation',testMode:false}),
  order:{status:'cancelled'},gate:'live',employees:[{id:1,name:'Chef'}]});
 const r=await missing.run('receipt.cancel');
 assert.equal(r.errorCode,'employee_missing');
 assert.match(missing.rows.cancellation.errorMessage,/Online-Shop/);
 assert.equal(missing.calls.some(c=>c[0]==='discard'),false);
});

test('cancellation before anything was booked needs nothing; an unclear sale is waited for',async()=>{
 const s=setup({sale:row(),cancellation:row({id:'cancel-1',kind:'cancellation'}),order:{status:'cancelled'}});
 await s.run('receipt.cancel');
 assert.equal(s.rows.sale.status,'skipped');
 assert.equal(s.rows.cancellation.status,'skipped');
 assert.equal(s.calls.length,0);
 const unclear=setup({sale:row({status:'unknown'}),cancellation:row({id:'cancel-1',kind:'cancellation'}),order:{status:'cancelled'}});
 const r=await unclear.run('receipt.cancel');
 assert.equal(r.outcome,'deferred');
 assert.equal(unclear.calls.length,0);
});

test('an unclear cancellation is checked on the invoice before it is sent again',async()=>{
 const done=setup({sale:row({status:'issued',externalId:'9001'}),cancellation:row({id:'cancel-1',kind:'cancellation',status:'unknown',request:'cancel'}),order:{status:'cancelled'},
  client:{getInvoice:async id=>invoice({id:Number(id),status:'cancelled',cancellationNumber:4})}});
 await done.run('receipt.cancel');
 assert.equal(done.rows.cancellation.status,'issued');
 assert.equal(done.calls.some(c=>c[0]==='cancel'),false);
 const notYet=setup({sale:row({status:'issued',externalId:'9001'}),cancellation:row({id:'cancel-1',kind:'cancellation',status:'unknown',request:'cancel'}),order:{status:'cancelled'}});
 await notYet.run('receipt.cancel');
 assert.equal(notYet.calls.filter(c=>c[0]==='cancel').length,1);
 assert.equal(notYet.rows.cancellation.status,'issued');
});

test('invoiceItems: unlinked products have no article id, euros keep two decimals',()=>{
 assert.deepEqual(invoiceItems([{kind:'component',name:'Cola',quantity:3,unitCents:213,taxRate:19,productId:'x',discountCents:0}],{}),
  [{name:'Cola',quantity:3,price:2.13,tax_rate:19}]);
});

test('counter channel labels use Theke / Telefon and continuous order number', () => {
  assert.equal(receiptText('48213', 'counter'), 'Theke Nr. 48213');
  assert.equal(parkedName('48213', 'counter'), 'Theke Nr. 48213');
  assert.equal(receiptText('48213', 'phone'), 'Telefon-Bestellung Nr. 48213');
  assert.equal(parkedName('48213', 'phone'), 'Telefon Nr. 48213');
  assert.equal(receiptText('47'), 'Online-Bestellung Nr. 47');
  assert.equal(parkedName('47'), 'Online Nr. 47');
});

test('kiosk channel label (docs/KIOSK.md): "Kiosk Nr." with the continuous order number', () => {
  assert.equal(receiptText('48215', 'kiosk'), 'Kiosk Nr. 48215');
  assert.equal(parkedName('48215', 'kiosk'), 'Kiosk Nr. 48215');
});

test('a kiosk order paid on its Solo is booked in live mode with "Karte" and its kiosk label', async () => {
  const s = setup({ sale: row({ testMode: false, paymentMethod: 'card' }), order: { orderNumber: '48215', paymentMethod: 'card', paymentStatus: 'paid', channel: 'kiosk' }, gate: 'live', methods: ['Bar', 'Karte'] });
  const result = await s.run();
  assert.equal(result.outcome, 'succeeded');
  const created = s.calls.find(c => c[0] === 'create' || c[0] === 'createInvoice');
  const parked = s.calls.find(c => c[0] === 'park');
  const text = JSON.stringify(created ?? parked ?? s.calls);
  assert.match(text, /Kiosk Nr\. 48215/);
  assert.notEqual(s.rows.sale.status, 'failed');
});

test('counter card payment parks in live mode like cash', async () => {
  const s = setup({ sale: row({ testMode: false, paymentMethod: 'card' }), order: { orderNumber: '48213', paymentMethod: 'card', paymentStatus: 'pending', channel: 'counter' }, gate: 'live', methods: ['Bar', 'Karte'] });
  const result = await s.run();
  assert.equal(result.outcome, 'succeeded');
  assert.equal(s.calls.find(c => c[0] === 'park')[1].name, 'Theke Nr. 48213');
  assert.equal(s.rows.sale.status, 'parked');
});

test('parked card checkout creates missing payment method "Karte" before checkout', async () => {
  const s = setup({
    sale: row({ paymentMethod: 'card', testMode: false, status: 'parked', parkedId: '601' }),
    order: { orderNumber: '48214', paymentMethod: 'card', paymentStatus: 'paid', channel: 'phone' },
    gate: 'live',
    methods: ['Bar'],
  });
  const result = await s.run();
  assert.equal(result.outcome, 'succeeded');
  assert.deepEqual(s.calls.find(c => c[0] === 'createMethod')[1], { name: 'Karte', type: 'other' });
  const [, id, body] = s.calls.find(c => c[0] === 'checkout');
  assert.equal(id, '601');
  assert.equal(body.payment_method, 'Karte');
  assert.equal(s.rows.sale.status, 'issued');
});

test('reconcile finds counter invoice by continuous order number in note', async () => {
  let sent = 0;
  const note = receiptText('48213', 'counter');
  const s = setup({
    sale: row({ paymentMethod: 'cash', testMode: true }),
    order: { orderNumber: '48213', paymentMethod: 'cash', channel: 'counter' },
    client: {
      createInvoice: async () => { sent++; throw new HelloCashError('network', 0, 'timeout'); },
      listInvoices: async query => {
        s.calls.push(['list', query]);
        return [{ id: 9001, number: 'RE-17', status: 'completed', grossTotal: 19.5, createdAt: '2026-10-23T10:00:03Z' }];
      },
      getInvoice: async id => {
        s.calls.push(['get', String(id)]);
        return invoice({ id: Number(id), note });
      },
    },
  });
  const first = await s.run();
  assert.equal(first.outcome, 'retry');
  assert.equal(s.rows.sale.status, 'unknown');
  const second = await s.run();
  assert.equal(second.outcome, 'succeeded');
  assert.equal(sent, 1);
  assert.equal(s.rows.sale.status, 'issued');
  assert.equal(s.rows.sale.externalNumber, 'RE-17');
});

test('reconcile does not bind a counter sale to an Online or Telefon note with the same Nr. N', async () => {
  let sent = 0;
  const s = setup({
    sale: row({ paymentMethod: 'cash', testMode: true }),
    order: { orderNumber: '48213', paymentMethod: 'cash', channel: 'counter' },
    client: {
      createInvoice: async () => { sent++; throw new HelloCashError('network', 0, 'timeout'); },
      listInvoices: async query => {
        s.calls.push(['list', query]);
        return [
          { id: 9001, number: 'RE-online', status: 'completed', grossTotal: 19.5, createdAt: '2026-10-23T10:00:03Z' },
          { id: 9002, number: 'RE-phone', status: 'completed', grossTotal: 19.5, createdAt: '2026-10-23T10:00:04Z' },
        ];
      },
      getInvoice: async id => {
        s.calls.push(['get', String(id)]);
        const note = Number(id) === 9001 ? receiptText('48213') : receiptText('48213', 'phone');
        return invoice({ id: Number(id), note });
      },
    },
  });
  assert.equal((await s.run()).outcome, 'retry');
  assert.equal(s.rows.sale.status, 'unknown');
  const second = await s.run();
  assert.equal(second.outcome, 'retry');
  assert.equal(sent, 1);
  assert.equal(s.rows.sale.status, 'unknown');
  assert.equal(s.rows.sale.externalId, null);
});
