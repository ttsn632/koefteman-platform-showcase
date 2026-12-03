// Receipts in the admin Worker (docs/BELEGE_KASSE.md, docs/HELLOCASH.md "Belege"): the outbox run books a due receipt
// end to end, from the order's lines (menu M1, options, delivery fee) through HelloCash's invoice to the recorded
// receipt; the Worker's switch HELLOCASH_RECEIPTS holds receipts back; lines that do not add up are refused before
// HelloCash is asked; and POST /api/hellocash/receipts/run claims receipt jobs only and is open to the roles that
// accept, cancel and take cash.
// Plus the pure admin model (receiptModel.ts) and the job context (receiptContext.ts). Mocked Supabase and mocked
// HelloCash; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;
const model=await loadModule('../src/receiptModel.ts');
const {receiptContext}=await loadModule('../src/receiptContext.ts');
const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',ORDER='eeeeeeee-0000-4000-8000-00000000000e';
const MENU='11111111-1111-4111-8111-111111111111',KOEFTE='22222222-2222-4222-8222-222222222222',COLA='33333333-3333-4333-8333-333333333333';
const TOKEN='eyJhbGciOiJIUzI1NiJ9.eyJzY29wZXMiOltdfQ.hellocash-secret-token';
const env={PAYMENT_MODE:'live',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon',SUPABASE_SERVICE_ROLE_KEY:'service',ASSETS:{fetch:()=>new Response('asset')}};
const ok=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});
const page=data=>ok({data,pagination:{total:data.length,limit:250,offset:0,has_more:false}});

// Köfte Menü 11,50 € (Köfte 6,39 + Käse 1,00 / Pommes 2,98 / Cola 2,13) and a delivery fee of 2,50 €.
const ITEMS=[{id:'i1',productId:MENU,name:'Köfte Menü',quantity:1,unitPriceCents:1250,lineTotalCents:1250,taxRate:'7.00',isMenu:true,isReward:false,options:[
 {id:'s1',name:'Köfte Classic',group_id:'g1',product_id:KOEFTE,price_delta_cents:0,included_cents:639,tax_rate:7},
 {id:'k1',name:'Käse',group_id:'g2',parent_id:'s1',price_delta_cents:100,tax_rate:7},
 {id:'s2',name:'Pommes',group_id:'g3',price_delta_cents:0,included_cents:298,tax_rate:7},
 {id:'s3',name:'Cola',group_id:'g4',product_id:COLA,price_delta_cents:0,included_cents:213,tax_rate:19}]}];
const VAT={rates:[{rate:7,grossCents:1244,netCents:1163,vatCents:81},{rate:19,grossCents:256,netCents:215,vatCents:41}],grossCents:1500,netCents:1378,vatCents:122};
const SALE={id:'r-sale',kind:'sale',status:'pending',testMode:true,paymentMethod:'stripe',externalId:null,externalNumber:null,parkedId:null,request:null,
 grossCents:null,attemptedAt:null,reconcileCount:0,errorCode:null};
const CONTEXT={order:{id:ORDER,orderNumber:'47',status:'confirmed',paymentMethod:'stripe',paymentStatus:'paid',orderType:'delivery',totalCents:1500,deliveryFeeCents:250,discountCents:0},
 items:ITEMS,vat:VAT,articles:{[MENU]:'301',[KOEFTE]:'201',[COLA]:'202'},sale:SALE,cancellation:null,testMode:true};
const JOB={id:'job-1',tenantId:TENANT,provider:'hellocash',kind:'receipt.sale',subjectType:'order',subjectId:ORDER,payload:{},attempts:1,maxAttempts:8,leaseToken:'lease-1'};
const INVOICE={id:9001,type:'invoice',invoice_number:'RE-17',status:'completed',mode:'test',gross_total:15,note:'Online-Bestellung Nr. 47',
 taxes:[{rate:7,gross:12.44,net:11.63,tax:0.81},{rate:19,gross:2.56,net:2.15,tax:0.41}],
 signature:{qr_code_data:'V0;TSE',text:'TSE',additional_text:null,receipt_lines:[{label:'Transaktion',value:'17'}],cancellation:null},cancellation:null,created_at:'2026-10-23T10:00:05Z'};

function harness({role='owner',context=CONTEXT,jobs=[JOB],invoice=INVOICE}={}){
 const calls=[];let claimed=false;
 const rpc={
  claim_integration_jobs_v1:()=>{if(claimed)return ok([]);claimed=true;return ok(jobs)},
  finish_integration_job_v1:()=>ok('succeeded'),
  hellocash_token_v1:()=>ok({token:TOKEN,companyId:'4711',testMode:true}),
  order_receipt_job_context_v1:()=>ok(context),
  record_order_receipt_v1:()=>ok(true),
  record_hellocash_token_rejected_v1:()=>ok(null),
 };
 const hellocash={
  'GET /api/v2/payment-methods':()=>page([{id:1,name:'Bar',type:'cash',status:'active'}]),
  'POST /api/v2/payment-methods':c=>ok({data:{id:9,name:JSON.parse(c.body).name,type:'other',status:'active'}},201),
  'GET /api/v2/employees':()=>page([{id:3,name:'Online-Shop',rank:'employee',updated_at:'x'}]),
  'POST /api/v2/invoices':()=>ok({data:invoice,output:{link:'https://myhellocash.com/r/abc',qr:'data:image/svg+xml;base64,PHN2Zz4=',text:null,pdf:null,html:null}},201),
 };
 const fetch=async(input,init={})=>{
  const url=new URL(String(input)),call={url,method:init.method??'GET',headers:init.headers??{},body:init.body};calls.push(call);
  if(url.host==='supabase.mock'){
   if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1')return ok({tenantId:TENANT,userId:'user-1',role,tenantActive:true});
   call.rpc=url.pathname.split('/').pop();call.args=JSON.parse(init.body);
   assert.equal(init.headers.authorization,'Bearer service');
   if(!rpc[call.rpc])throw Error('unexpected rpc '+call.rpc);
   return rpc[call.rpc](call);
  }
  assert.equal(url.host,'myhellocash.com');
  call.hc=`${call.method} ${url.pathname}`;
  if(!hellocash[call.hc])throw Error('unexpected HelloCash request '+call.hc);
  assert.equal(init.headers.authorization,`Bearer ${TOKEN}`);
  return hellocash[call.hc](call);
 };
 return {calls,fetch,rpcs:name=>calls.filter(c=>c.rpc===name).map(c=>c.args),hc:()=>calls.filter(c=>c.hc)};
}
async function send(h,extraEnv={},path='/api/hellocash/receipts/run'){
 const prev=globalThis.fetch,keep={log:console.log,warn:console.warn,error:console.error},logs=[];
 globalThis.fetch=h.fetch;for(const level of ['log','warn','error'])console[level]=(...a)=>logs.push(a.map(String).join(' '));
 try{
  const res=await worker.fetch(new Request(`https://admin.example${path}`,{method:'POST',headers:{authorization:'Bearer jwt','content-type':'application/json'},
   body:JSON.stringify({tenantId:TENANT,source:'admin_ui'})}),{...env,...extraEnv});
  const text=await res.text();
  assert.doesNotMatch(text+logs.join('\n'),/hellocash-secret-token/);
  return {status:res.status,body:JSON.parse(text)};
 }finally{globalThis.fetch=prev;Object.assign(console,keep)}
}

test('run: a due receipt is booked end to end: menu header at 0 €, components with their share and own rate, delivery fee per rate',async()=>{
 const h=harness();
 const r=await send(h,{HELLOCASH_RECEIPTS:'test'});
 assert.deepEqual(r,{status:200,body:{claimed:1}});
 assert.deepEqual(h.rpcs('claim_integration_jobs_v1')[0],{p_provider:'hellocash',p_limit:5,p_lease_seconds:120,p_tenant_id:TENANT,p_kinds:['receipt.sale','receipt.cancel']});
 assert.deepEqual(h.rpcs('order_receipt_job_context_v1'),[{p_tenant_id:TENANT,p_provider:'hellocash',p_order_id:ORDER}]);
 const body=JSON.parse(h.hc().find(c=>c.hc==='POST /api/v2/invoices').body);
 assert.deepEqual(body.items,[
  {name:'Köfte Menü',quantity:1,price:0,tax_rate:7,article_id:301},
  {name:'Köfte Classic',quantity:1,price:6.39,tax_rate:7,article_id:201},
  {name:'Käse',quantity:1,price:1,tax_rate:7},
  {name:'Pommes',quantity:1,price:2.98,tax_rate:7},
  {name:'Cola',quantity:1,price:2.13,tax_rate:19,article_id:202},
  {name:'Liefergebühr (7 %)',quantity:1,price:2.07,tax_rate:7},
  {name:'Liefergebühr (19 %)',quantity:1,price:0.43,tax_rate:19}]);
 assert.deepEqual([body.payment_method,body.text,body.test_mode,body.output_format,body.cashier_id],['Stripe (online)','Online-Bestellung Nr. 47',true,'digital',3]);
 const records=h.rpcs('record_order_receipt_v1');
 assert.deepEqual(records.map(r=>[r.p_receipt_id,r.p_from,r.p_status]),[['r-sale',['pending'],'sending'],['r-sale',['sending'],'issued']]);
 assert.equal(records[0].p_data.request,'invoice');
 assert.equal(records[0].p_data.attemptedAt,'now');
 assert.equal(records[0].p_data.lines.length,7);
 assert.deepEqual([records[1].p_data.externalNumber,records[1].p_data.receiptUrl,records[1].p_data.grossCents,records[1].p_data.errorCode],['RE-17','https://myhellocash.com/r/abc',1500,null]);
 assert.deepEqual(h.rpcs('finish_integration_job_v1')[0].p_outcome,'succeeded');
});

test('run: free options (standard ingredients left as they were) are not sent to HelloCash; the receipt costs the same',async()=>{
 // Captain's word 11.11.2026: options nobody chose stood on the receipt as 0,00. Same order as above, with the free
 // Tomate on the Köfte and the free Ketchup on the Pommes: the same invoice items, total and VAT split.
 const items=[{...ITEMS[0],options:[ITEMS[0].options[0],{id:'t1',name:'Tomate',group_id:'g5',parent_id:'s1',price_delta_cents:0,tax_rate:7},
  ...ITEMS[0].options.slice(1,3),{id:'m1',name:'Ketchup',group_id:'g6',parent_id:'s2',price_delta_cents:0,tax_rate:19},ITEMS[0].options[3]]}];
 const h=harness({context:{...CONTEXT,items}});
 await send(h,{HELLOCASH_RECEIPTS:'test'});
 const body=JSON.parse(h.hc().find(c=>c.hc==='POST /api/v2/invoices').body);
 assert.deepEqual(body.items.map(i=>i.name),['Köfte Menü','Köfte Classic','Käse','Pommes','Cola','Liefergebühr (7 %)','Liefergebühr (19 %)']);
 const plain=harness();
 await send(plain,{HELLOCASH_RECEIPTS:'test'});
 assert.deepEqual(body.items,JSON.parse(plain.hc().find(c=>c.hc==='POST /api/v2/invoices').body).items);
 assert.equal(body.items.reduce((sum,i)=>sum+Math.round(i.price*100)*i.quantity,0),1500);
 assert.deepEqual(h.rpcs('record_order_receipt_v1').map(r=>r.p_status),['sending','issued']);
});

test('run: a discounted order (20 % coupon on the menu) is booked with each line\'s share as its discount; the receipt costs what was paid',async()=>{
 // The menu line carries 2,50 € (order_items.discount_cents): 0,43 € at 19 %, 2,07 € at 7 %; the VAT breakdown is
 // public.order_vat_breakdown's for this order. Total 12,50 € = 15,00 € less 2,50 €.
 const vat={rates:[{rate:7,grossCents:1037,netCents:969,vatCents:68},{rate:19,grossCents:213,netCents:179,vatCents:34}],grossCents:1250,netCents:1148,vatCents:102};
 const context={...CONTEXT,order:{...CONTEXT.order,totalCents:1250,discountCents:250},items:[{...ITEMS[0],discountCents:250}],vat};
 const invoice={...INVOICE,gross_total:12.5,taxes:[{rate:7,gross:10.37,net:9.69,tax:0.68},{rate:19,gross:2.13,net:1.79,tax:0.34}]};
 const h=harness({context,invoice});
 await send(h,{HELLOCASH_RECEIPTS:'test'});
 const body=JSON.parse(h.hc().find(c=>c.hc==='POST /api/v2/invoices').body);
 assert.deepEqual(body.items,[
  {name:'Köfte Menü',quantity:1,price:0,tax_rate:7,article_id:301},
  {name:'Köfte Classic',quantity:1,price:6.39,tax_rate:7,article_id:201,discount_unit:'absolute',discount_value:1.28},
  {name:'Käse',quantity:1,price:1,tax_rate:7,discount_unit:'absolute',discount_value:0.2},
  {name:'Pommes',quantity:1,price:2.98,tax_rate:7,discount_unit:'absolute',discount_value:0.59},
  {name:'Cola',quantity:1,price:2.13,tax_rate:19,article_id:202,discount_unit:'absolute',discount_value:0.43},
  {name:'Liefergebühr (7 %)',quantity:1,price:2.07,tax_rate:7},
  {name:'Liefergebühr (19 %)',quantity:1,price:0.43,tax_rate:19}]);
 const paid=body.items.reduce((sum,i)=>sum+Math.round(i.price*100)*i.quantity-Math.round((i.discount_value??0)*100),0);
 assert.equal(paid,1250);
 const records=h.rpcs('record_order_receipt_v1');
 assert.deepEqual(records.map(r=>r.p_status),['sending','issued']);
 assert.deepEqual([records[1].p_data.grossCents,records[1].p_data.errorCode],[1250,null]);
 assert.equal(h.rpcs('finish_integration_job_v1')[0].p_outcome,'succeeded');
 // A context without the lines' shares (from before they were read) cannot place the discount: refused, nothing booked.
 const old=harness({context:{...context,items:ITEMS}});
 await send(old,{HELLOCASH_RECEIPTS:'test'});
 assert.equal(old.hc().filter(c=>c.method==='POST').length,0);
 assert.deepEqual(old.rpcs('record_order_receipt_v1')[0].p_data.errorCode,'lines:invalid_item');
});

test('run: a receipt HELLOCASH_RECEIPTS refuses is skipped for good, never booked later; nothing goes to HelloCash',async()=>{
 for(const value of [undefined,'off','yes']){
  const h=harness();
  await send(h,value===undefined?{}:{HELLOCASH_RECEIPTS:value});
  assert.equal(h.hc().length,0);
  const record=h.rpcs('record_order_receipt_v1')[0];
  assert.deepEqual([record.p_from,record.p_status,record.p_data.errorCode],[['pending'],'skipped','receipts_off']);
  const finish=h.rpcs('finish_integration_job_v1')[0];
  assert.deepEqual([finish.p_outcome,finish.p_error_code],['skipped','receipts_off']);
 }
 // The database gate let a live receipt through, the secret is still test: skipped; once the secret is live, the
 // skipped row is not booked.
 const live=harness({context:{...CONTEXT,sale:{...SALE,testMode:false}}});
 await send(live,{HELLOCASH_RECEIPTS:'test'});
 assert.equal(live.hc().length,0);
 assert.deepEqual([live.rpcs('record_order_receipt_v1')[0].p_status,live.rpcs('finish_integration_job_v1')[0].p_error_code],['skipped','live_receipts_off']);
 const later=harness({context:{...CONTEXT,sale:{...SALE,testMode:false,status:'skipped',errorCode:'live_receipts_off'}}});
 await send(later,{HELLOCASH_RECEIPTS:'live'});
 assert.equal(later.hc().length,0);
 assert.equal(later.rpcs('finish_integration_job_v1')[0].p_outcome,'skipped');
});

test('run: lines that do not match the order\'s VAT are refused before HelloCash is asked',async()=>{
 const h=harness({context:{...CONTEXT,vat:{...VAT,rates:[{rate:7,grossCents:1500,netCents:1402,vatCents:98}]}}});
 await send(h,{HELLOCASH_RECEIPTS:'test'});
 assert.equal(h.hc().filter(c=>c.method==='POST').length,0);
 const record=h.rpcs('record_order_receipt_v1')[0];
 assert.deepEqual([record.p_status,record.p_data.errorCode],['failed','lines:vat_mismatch']);
 assert.equal(h.rpcs('finish_integration_job_v1')[0].p_outcome,'failed');
});

test('run: receipt jobs only; no article transfer, catalog reconcile or deviation check',async()=>{
 const h=harness({jobs:[]});
 assert.deepEqual(await send(h,{HELLOCASH_RECEIPTS:'test'}),{status:200,body:{claimed:0}});
 assert.deepEqual(h.calls.filter(c=>c.rpc).map(c=>c.rpc),['claim_integration_jobs_v1']);
 assert.deepEqual(h.rpcs('claim_integration_jobs_v1')[0].p_kinds,['receipt.sale','receipt.cancel']);
});

test('run: owners, admins, staff, the cashier and the kitchen (they accept, cancel or take cash) may start it; drivers and strangers may not, and nothing runs then',async()=>{
 for(const role of ['owner','admin','staff','cashier','kitchen'])assert.equal((await send(harness({role,jobs:[]}))).status,200,role);
 for(const role of ['driver',null]){
  const h=harness({role});
  assert.equal((await send(h)).status,403,String(role));
  assert.equal(h.calls.filter(c=>c.rpc||c.hc).length,0);
 }
});

test('job context: lines from the order, or the reason they were refused',()=>{
 const ctx=receiptContext(CONTEXT);
 assert.equal(ctx.lines.length,7);
 assert.equal(ctx.sale.id,'r-sale');
 const refused=receiptContext({...CONTEXT,items:[{...ITEMS[0],taxRate:null}]});
 assert.equal(refused.lines.error,'missing_rate');
 assert.match(refused.lines.message,/Steuersatz/);
 assert.deepEqual(receiptContext({order:null}).lines,[]);
});

test('model: badges, what needs a human, the decisions per state and the platform switch',()=>{
 assert.deepEqual(model.receiptBadge({status:'issued',errorCode:null}),{label:'Gebucht',tone:'ok'});
 assert.deepEqual(model.receiptBadge({status:'issued',errorCode:'amount_mismatch'}),{label:'Gebucht, prüfen',tone:'warn'});
 assert.deepEqual(model.receiptBadge({status:'pending',error_code:'employee_missing'}),{label:'Braucht Hilfe',tone:'danger'});
 assert.deepEqual(model.receiptBadge({status:'pending',errorCode:'receipts_off'}),{label:'Wartet',tone:'neutral'});
 assert.deepEqual(model.receiptBadge({status:'unknown'}),{label:'Unklar',tone:'danger'});
 assert.deepEqual(model.receiptBadge({status:'skipped',error_code:'receipts_off'}),{label:'Kein Beleg (Plattform aus)',tone:'neutral'});
 assert.deepEqual(model.receiptBadge({status:'skipped',errorCode:'live_receipts_off'}),{label:'Kein Beleg (Plattform aus)',tone:'neutral'});
 assert.deepEqual(model.receiptBadge({status:'skipped',errorCode:'order_cancelled'}),{label:'Nicht nötig',tone:'neutral'});
 assert.equal(model.needsHuman({status:'skipped',errorCode:'live_receipts_off'}),false);
 assert.deepEqual(model.receiptBadge({status:'skipped',errorCode:'company_changed'}),{label:'Kein Beleg (Firma gewechselt)',tone:'neutral'});
 for(const status of ['parked','pending','sending'])assert.equal(model.needsHuman({status,errorCode:'company_changed'}),true,status);
 assert.deepEqual(model.receiptBadge({status:'parked',errorCode:'company_changed'}),{label:'Braucht Hilfe',tone:'danger'});
 assert.equal(model.needsHuman({status:'issued',errorCode:'company_changed'}),true);
 assert.equal(model.needsHuman({status:'skipped',errorCode:'company_changed'}),false);
 assert.deepEqual(model.receiptActions({status:'unknown',company_id:'4711'},'4712'),['dismiss']);
 assert.deepEqual(model.receiptActions({status:'failed',company_id:'4711'},'4712'),['dismiss']);
 assert.deepEqual(model.receiptActions({status:'unknown',company_id:'4712'},'4712'),['reconcile','reissue','dismiss']);
 assert.deepEqual(model.receiptActions({status:'issued',error_code:'company_changed',company_id:'4711'},'4712'),['acknowledge']);
 const skipped={id:'s',provider:'hellocash',kind:'sale',status:'skipped',testMode:false,paymentMethod:'stripe',externalNumber:null,receiptUrl:null,receiptQr:null,
  signature:null,grossCents:null,issuedAt:null,errorCode:'live_receipts_off',errorMessage:'x',updatedAt:'x'};
 assert.deepEqual(model.orderReceiptView({enabled:true,receipts:[skipped]}).lines[0].badge,{label:'Kein Beleg (Plattform aus)',tone:'neutral'});
 assert.equal(model.needsHuman({status:'failed'}),true);
 assert.equal(model.needsHuman({status:'pending',errorCode:'live_receipts_off'}),false);
 assert.equal(model.needsHuman({status:'parked',errorCode:'tse_required'}),true);
 assert.deepEqual(model.receiptActions({status:'unknown'}),['reconcile','reissue','dismiss']);
 assert.deepEqual(model.receiptActions({status:'failed'}),['reissue','dismiss']);
 assert.deepEqual(model.receiptActions({status:'issued',errorCode:'duplicate_receipts'}),['acknowledge']);
 assert.deepEqual(model.receiptActions({status:'issued'}),[]);
 assert.deepEqual(model.receiptActions({status:'pending'}),[]);
 assert.ok(model.ACTION_CONFIRM.reissue.includes('zweiter signierter Beleg'));
 assert.ok(model.ACTION_CONFIRM.reissue.includes('Theke Nr.'));
 assert.equal(model.PAYMENT_LABELS.card,'Karte');
 assert.equal(model.PAYMENT_LABELS.cash,'Bar');
 assert.equal(model.gateNotice('off',true).title,'Plattformseitig noch aus');
 assert.equal(model.gateNotice('test',false).title,'Live-Belege noch nicht freigegeben');
 assert.equal(model.gateNotice('live',false).title,'Live-Belege');
});

test('model: the order detail shows the sale with link and QR, not after a cancellation',()=>{
 const sale={id:'s',provider:'hellocash',kind:'sale',status:'issued',testMode:true,paymentMethod:'cash',externalNumber:'RE-17',receiptUrl:'https://myhellocash.com/r/abc',
  receiptQr:'data:image/svg+xml;base64,PHN2Zz4=',signature:{qrCodeData:'x',text:'x',lines:[{label:'Transaktion',value:'17'}]},grossCents:1500,issuedAt:'x',errorCode:null,errorMessage:null,updatedAt:'x'};
 const view=model.orderReceiptView({enabled:true,receipts:[sale]});
 assert.deepEqual(view.lines,[{id:'s',title:'Beleg HelloCash',badge:{label:'Gebucht',tone:'ok'},facts:'Nr. RE-17 · Testbeleg · 15,00 €',message:null}]);
 assert.equal(view.link,sale.receiptUrl);
 assert.equal(view.qr,sale.receiptQr);
 const cancelled=model.orderReceiptView({enabled:true,receipts:[sale,{...sale,id:'c',kind:'cancellation',externalNumber:'3',grossCents:-1500}]});
 assert.equal(cancelled.link,null);
 assert.equal(cancelled.qr,null);
 assert.equal(cancelled.lines[1].facts,'Nr. 3 · Testbeleg · 15,00 €');
 assert.equal(model.orderReceiptView({enabled:true,receipts:[{...sale,receiptQr:'data:text/html;base64,AAA='}]}).qr,null);
 assert.equal(model.orderReceiptView({enabled:false,receipts:[]}),null);
});
