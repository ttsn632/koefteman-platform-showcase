// D1: confirmation view after the online payment return (guest token, success/pending/failed states).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {loadWorker} from './load-worker.mjs';

const requireApp=createRequire(new URL('../package.json',import.meta.url));
const dataUrl=code=>'data:text/javascript;base64,'+Buffer.from(code).toString('base64');
function transpile(file,rewrites={}){
 let js=ts.transpileModule(readFileSync(new URL(`../src/${file}`,import.meta.url),'utf8'),
  {compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 for(const [from,to] of Object.entries(rewrites))js=js.replaceAll(`from '${from}'`,`from '${to}'`).replaceAll(`from "${from}"`,`from "${to}"`);
 return js;
}
const logicUrl=dataUrl(transpile('checkoutReturn.ts'));
const logic=await import(logicUrl);
const resolved=name=>pathToFileURL(requireApp.resolve(name)).href;
const vatUrl=dataUrl(ts.transpileModule(readFileSync(new URL('../../../packages/orders/src/vat.ts',import.meta.url),'utf8'),
 {compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText);
const summaryUrl=dataUrl(transpile('VatSummary.tsx',{'@koefteman/orders/vat':vatUrl,'react/jsx-runtime':resolved('react/jsx-runtime')}));
const shared=file=>ts.transpileModule(readFileSync(new URL(`../../../packages/orders/src/${file}`,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const optionsUrl=dataUrl(shared('options.ts'));
const menusUrl=dataUrl(shared('menus.ts').replaceAll(`from './options'`,`from '${optionsUrl}'`));
const productOptionsUrl=dataUrl(transpile('productOptions.ts',{'@koefteman/orders/options':optionsUrl}));
const lineOptionsUrl=dataUrl(transpile('LineOptions.tsx',{'@koefteman/orders/menus':menusUrl,'./productOptions':productOptionsUrl,'react/jsx-runtime':resolved('react/jsx-runtime')}));
// The ad pixels of Werbe-Tracking (docs/WERBE_TRACKING.md); without consent they do nothing (consent.test.mjs).
const adPixelsUrl=dataUrl(transpile('adPixels.ts'));
const consentStubUrl=dataUrl('export const shopConsent={subscribe:()=>()=>{}};');
const shopStorageUrl=dataUrl(transpile('shopStorage.ts'));
// Freunde werben after a paid order has its own tests (referral.test.mjs).
const referralOfferStubUrl=dataUrl('export function ReferralAfterOrder(){return null}');
const view=await import(dataUrl(transpile('PaymentReturn.tsx',{'./ReferralOffer':referralOfferStubUrl,'./adPixels':adPixelsUrl,'./consent':consentStubUrl,'./shopStorage':shopStorageUrl,'./checkoutReturn':logicUrl,'@koefteman/orders/vat':vatUrl,'./VatSummary':summaryUrl,'./LineOptions':lineOptionsUrl,react:resolved('react'),'react/jsx-runtime':resolved('react/jsx-runtime')})));
const {renderToStaticMarkup}=requireApp('react-dom/server');
const {createElement}=requireApp('react');

const orderId='11111111-1111-4111-8111-111111111111',tenantId='22222222-2222-4222-8222-222222222222',token='a'.repeat(64);
const confirmation=(over={})=>({orderNumber:'48213',status:'new',paymentStatus:'paid',paymentMethod:'paypal',
 orderType:'pickup',totalCents:1550,currency:'EUR',estimatedReadyAt:null,items:[{name:'Köfte',quantity:2,lineTotalCents:1200}],...over});
function memoryStorage(){const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k),map:m}}
const render=(state,data=null)=>renderToStaticMarkup(createElement(view.PaymentReturnView,{state,data,tenantName:'Grill Zwei',onRetry(){},onBackToCart(){},onDone(){}}));

test('return URL parsing accepts only success/pending/failed/cancelled with an order id',()=>{
 assert.deepEqual(logic.parseReturn(`?payment=success&order=${orderId}&session_id=cs_test`),{kind:'success',orderId,reason:null});
 assert.deepEqual(logic.parseReturn(`?payment=cancelled&order=${orderId}`),{kind:'cancelled',orderId,reason:null});
 assert.deepEqual(logic.parseReturn(`?payment=pending&order=${orderId}`),{kind:'pending',orderId,reason:null});
 assert.deepEqual(logic.parseReturn(`?payment=failed&reason=declined&order=${orderId}`),{kind:'failed',orderId,reason:'declined'});
 assert.deepEqual(logic.parseReturn(`?payment=failed&reason=error&order=${orderId}`),{kind:'failed',orderId,reason:'error'});
 assert.deepEqual(logic.parseReturn(`?payment=failed&reason=<b>&order=${orderId}`),{kind:'failed',orderId,reason:null});
 assert.deepEqual(logic.parseReturn(`?payment=success&reason=declined&order=${orderId}`),{kind:'success',orderId,reason:null},'reason only applies to failed');
 for(const q of ['?payment=success','?payment=other&order='+orderId,'?payment=success&order=<script>','?payment=toString&order='+orderId,''])
  assert.equal(logic.parseReturn(q),null,q);
});

test('the guest token survives the redirect in sessionStorage and is only returned for the same order and tenant',()=>{
 const s=memoryStorage(),now=1_800_000_000_000;
 logic.saveCheckoutReturn(s,orderId,tenantId,null,now);
 assert.equal(s.map.size,0,'cash orders have no token to store');
 logic.saveCheckoutReturn(s,orderId,tenantId,token,now);
 assert.deepEqual(logic.readCheckoutReturn(s,orderId,tenantId,now+1000),{orderId,tenantId,token,savedAt:now});
 assert.equal(logic.readCheckoutReturn(s,'33333333-3333-4333-8333-333333333333',tenantId,now),null,'other order');
 assert.equal(logic.readCheckoutReturn(s,orderId,'44444444-4444-4444-8444-444444444444',now),null,'other tenant');
 assert.equal(logic.readCheckoutReturn(s,orderId,tenantId,now+25*3600_000),null,'older than 24 hours');
 s.setItem(logic.RETURN_STORAGE_KEY,'{broken');
 assert.equal(logic.readCheckoutReturn(s,orderId,tenantId,now),null,'corrupt entry');
 logic.clearCheckoutReturn(s);assert.equal(s.map.size,0);
 const throwing={getItem(){throw new Error('denied')},setItem(){throw new Error('denied')},removeItem(){throw new Error('denied')}};
 logic.saveCheckoutReturn(throwing,orderId,tenantId,token);assert.equal(logic.readCheckoutReturn(throwing,orderId,tenantId),null);logic.clearCheckoutReturn(throwing);
});

test('status is read through the token-scoped RPC only',async()=>{
 const calls=[];const supabase={rpc:async(name,args)=>{calls.push([name,args]);return {data:confirmation(),error:null}}};
 assert.equal(await logic.loadConfirmation(supabase,null),null);
 assert.equal(calls.length,0,'no token, no request');
 assert.equal((await logic.loadConfirmation(supabase,{orderId,tenantId,token,savedAt:0})).paymentStatus,'paid');
 assert.deepEqual(calls,[['get_public_order_confirmation_v1',{p_order_id:orderId,p_tenant_id:tenantId,p_token:token}]]);
 assert.equal(await logic.loadConfirmation({rpc:async()=>({data:null,error:{message:'x'}})},{orderId,tenantId,token,savedAt:0}),null);
});

test('state machine: paid, pending (until timeout), failed, cancelled, unknown',()=>{
 assert.equal(logic.deriveState('success',confirmation(),false),'paid');
 assert.equal(logic.deriveState('success',confirmation({paymentStatus:'pending'}),false),'pending');
 assert.equal(logic.deriveState('success',confirmation({paymentStatus:'authorized'}),true),'pending_timeout');
 assert.equal(logic.deriveState('success',confirmation({paymentStatus:'failed'}),false),'failed');
 assert.equal(logic.deriveState('success',confirmation({paymentStatus:'paid',status:'cancelled'}),false),'failed');
 assert.equal(logic.deriveState('cancelled',confirmation({paymentStatus:'pending'}),false),'cancelled');
 assert.equal(logic.deriveState('cancelled',confirmation(),false),'paid','a paid order wins over the cancel URL');
 assert.equal(logic.deriveState('cancelled',null,false),'cancelled');
 assert.equal(logic.deriveState('success',null,false),'unknown');
 assert.equal(logic.clearsCart('paid'),true);
 assert.deepEqual(['loading','pending','pending_timeout','unknown','failed','cancelled'].map(logic.clearsCart),[false,false,false,false,false,false],
  'the cart stays until the payment is confirmed, so a later failure still finds it');
});

test('an order without a visible number says it follows only while the server reports the payment open',()=>{
 const hidden=over=>confirmation({orderNumber:null,paymentStatus:'pending',paymentOpen:true,...over});
 for(const state of ['pending','pending_timeout','declined'])assert.match(render(state,hidden()),/BESTELLNUMMER FOLGT NACH ZAHLUNG/,state);
 for(const [state,data] of [['failed',hidden()],['interrupted',hidden()],['cancelled',hidden()],['pending',hidden({paymentOpen:false})],
   ['pending_timeout',hidden({paymentOpen:false})],['failed',hidden({paymentStatus:'failed',paymentOpen:false})],['failed',hidden({status:'cancelled',paymentOpen:false})]]){
  const html=render(state,data);
  assert.doesNotMatch(html,/BESTELLNUMMER|Nr\./,state+' '+JSON.stringify(data));
 }
 assert.match(render('failed',confirmation({status:'cancelled'})),/Nr\. (<!-- -->)?48213/,'a visible number stays visible');
});

test('view renders each state with the right message and actions',()=>{
 let html=render('paid',confirmation());
 assert.match(html,/BESTELLUNG EINGEGANGEN/);assert.match(html,/Nr\. (<!-- -->)?48213/);
 assert.match(html,/2 × <!-- -->Köfte|2 × Köfte/);assert.match(html,/15,50/);assert.match(html,/ZUR SPEISEKARTE/);
 html=render('pending',confirmation({paymentStatus:'pending',orderNumber:null,paymentOpen:true}));
 assert.match(html,/ZAHLUNG WIRD GEPRÜFT/);assert.match(html,/aria-busy="true"/);assert.doesNotMatch(html,/<button/,'no action while polling');
 assert.match(html,/BESTELLNUMMER FOLGT NACH ZAHLUNG/);assert.doesNotMatch(html,/Nr\./,'no number before payment');
 html=render('pending_timeout',confirmation({paymentStatus:'pending'}));
 assert.match(html,/ERNEUT PRÜFEN/);assert.match(html,/nicht noch einmal/);
 html=render('failed',confirmation({paymentStatus:'failed'}));
 assert.match(html,/ZAHLUNG NICHT ABGESCHLOSSEN/);assert.match(html,/ZURÜCK ZUM WARENKORB/);
 html=render('failed',confirmation({status:'cancelled'}));
 assert.match(html,/BESTELLUNG STORNIERT/);assert.match(html,/Grill Zwei/);
 html=render('cancelled');
 assert.match(html,/ZAHLUNG ABGEBROCHEN/);assert.match(html,/ZURÜCK ZUM WARENKORB/);assert.doesNotMatch(html,/BESTELLUNG <strong>/);
 html=render('unknown');
 assert.match(html,/Bestätigung per E-Mail/);assert.doesNotMatch(html,/DEINE BESTELLUNG/);
 for(const state of ['loading','paid','pending','pending_timeout','failed','cancelled','unknown'])
  assert.match(render(state,state==='unknown'||state==='cancelled'?null:confirmation()),new RegExp(`data-state="${state}"`));
});

test('view never renders the token or customer data',()=>{
 const html=render('paid',{...confirmation(),token,customerEmail:'ada@example.invalid',customerName:'Ada'});
 assert.ok(!html.includes(token)&&!html.includes('ada@example.invalid')&&!html.includes('Ada'));
});

// F-06: the PayPal return lands on payment=pending or payment=failed (reason=declined|error).
test('state machine: PayPal return outcomes, with the order status taking precedence',()=>{
 const pending=confirmation({paymentStatus:'pending'});
 assert.equal(logic.deriveState('pending',pending,false),'pending');
 assert.equal(logic.deriveState('pending',pending,true),'pending_timeout');
 assert.equal(logic.deriveState('pending',confirmation(),false),'paid');
 assert.equal(logic.deriveState('failed',pending,false,'declined'),'declined');
 assert.equal(logic.deriveState('failed',pending,false,'error'),'interrupted');
 assert.equal(logic.deriveState('failed',pending,false,null),'failed');
 assert.equal(logic.deriveState('failed',confirmation(),false,'declined'),'paid','a payment that arrived meanwhile wins');
 assert.equal(logic.deriveState('failed',confirmation({paymentStatus:'failed'}),false,'declined'),'failed');
 assert.equal(logic.deriveState('failed',null,false,'declined'),'declined');
 assert.equal(logic.deriveState('failed',null,false,null),'failed');
 assert.equal(logic.deriveState('pending',null,false),'unknown');
 assert.equal(logic.deriveState('success',pending,false,'declined'),'pending','reason is ignored outside failed');
 const retry=confirmation({paymentStatus:'pending',paymentRetryPossible:true});
 assert.equal(logic.deriveState('pending',retry,false),'declined','a released capture turns the pending page into a decline');
 assert.equal(logic.deriveState('pending',retry,true),'declined','also after the polling timed out');
 assert.equal(logic.deriveState('failed',retry,false,'error'),'interrupted');
 assert.equal(logic.deriveState('pending',confirmation({paymentRetryPossible:true}),false),'paid','paid takes precedence');
 assert.equal(logic.deriveState('pending',confirmation({paymentStatus:'failed',paymentRetryPossible:true}),false),'failed','failed takes precedence');
 assert.equal(logic.deriveState('cancelled',retry,false),'cancelled','cancelled takes precedence');
 assert.equal(logic.deriveState('pending',confirmation({paymentStatus:'pending',paymentRetryPossible:false}),false),'pending');
 for(const state of['declined','interrupted'])assert.equal(logic.clearsCart(state),false);
});

test('pay again is offered after a decline or interruption, only with this tab\'s guest token',()=>{
 const stored={orderId,tenantId,token,savedAt:0};
 assert.equal(logic.canPayAgain('declined',stored),true);
 assert.equal(logic.canPayAgain('interrupted',stored),true);
 assert.equal(logic.canPayAgain('declined',null),false);
 for(const state of['paid','pending','pending_timeout','failed','cancelled','unknown','loading'])assert.equal(logic.canPayAgain(state,stored),false,state);
});

test('pay again re-opens the stored PayPal approval through the token-checked checkout endpoint',async()=>{
 const stored={orderId,tenantId,token,savedAt:0},calls=[];
 const fetchWith=response=>async(input,init)=>{calls.push([input,init]);if(response instanceof Error)throw response;return response.clone()};
 const json=(v,status=200)=>new Response(JSON.stringify(v),{status});
 assert.deepEqual(await logic.restartPayPal(fetchWith(json({url:'https://www.sandbox.paypal.com/checkoutnow?token=PP'})),stored),
  {url:'https://www.sandbox.paypal.com/checkoutnow?token=PP'});
 assert.equal(calls[0][0],'/api/paypal/checkout');
 assert.equal(calls[0][1].method,'POST');
 assert.deepEqual(JSON.parse(calls[0][1].body),{orderId,tenantId,checkoutToken:token});
 const refused=await logic.restartPayPal(fetchWith(json({error:'Checkout nicht autorisiert oder abgelaufen.'},403)),stored);
 assert.match(refused.error,/Warenkorb neu/);assert.equal(refused.final,true,'a 403 cannot be restarted');
 for(const response of[json({error:'x'},503),json({error:'x'},502),json({url:'javascript:alert(1)'}),new Response('<html>'),new Error('offline')]){
  const transient=await logic.restartPayPal(fetchWith(response),stored);
  assert.match(transient.error,/noch einmal/);assert.equal(transient.final,false,'a transient failure keeps the pay-again button');
 }
 const before=calls.length;
 assert.ok('error' in await logic.restartPayPal(fetchWith(json({})),null));
 assert.equal(calls.length,before,'no token, no request');
});

test('view: declined and interrupted explain that nothing was charged and offer both ways forward',()=>{
 const renderWith=(state,props={})=>renderToStaticMarkup(createElement(view.PaymentReturnView,{state,data:confirmation({paymentStatus:'pending'}),
  tenantName:'Grill Zwei',onRetry(){},onBackToCart(){},onDone(){},...props}));
 let html=renderWith('declined',{canPay:true});
 assert.match(html,/ZAHLUNG ABGELEHNT/);assert.match(html,/nichts abgebucht/);assert.match(html,/anderen Zahlungsquelle/);
 assert.match(html,/ERNEUT MIT PAYPAL BEZAHLEN/);assert.match(html,/ZURÜCK ZUM WARENKORB/);assert.match(html,/data-state="declined"/);
 html=renderWith('interrupted',{canPay:true});
 assert.match(html,/ZAHLUNG NICHT ABGESCHLOSSEN/);assert.match(html,/nichts abgebucht/);assert.match(html,/ERNEUT MIT PAYPAL BEZAHLEN/);
 html=renderWith('declined',{canPay:true,paying:true});
 assert.match(html,/PAYPAL WIRD GEÖFFNET/);assert.match(html,/disabled=""/);
 html=renderWith('declined',{canPay:false,notice:'Diese Zahlung kann nicht mehr neu gestartet werden.'});
 assert.doesNotMatch(html,/ERNEUT MIT PAYPAL/);assert.match(html,/role="alert"/);assert.match(html,/ZURÜCK ZUM WARENKORB/);
 assert.doesNotMatch(render('failed',confirmation({paymentStatus:'failed'})),/ERNEUT MIT PAYPAL/,'a failed order is not paid again');
});

// F-06: a decline that ends while the browser already shows the pending page of an overlapping return.
const worker=await loadWorker();
const paypalFixture=name=>JSON.parse(readFileSync(new URL(`./fixtures/paypal/${name}.json`,import.meta.url),'utf8'));

test('overlapping returns: the decline of the first reaches the pending page of the second as a pay-again offer',async()=>{
 const REF='5O190127TN364715T',ATTEMPT='33333333-3333-4333-8333-333333333333',MERCHANT='MERCHANT1SANDBOX';
 const env={PAYMENT_MODE:'test',SUPABASE_URL:'https://supabase.mock',SUPABASE_SERVICE_ROLE_KEY:'mock',PAYPAL_CLIENT_ID:'client',
  PAYPAL_CLIENT_SECRET:'secret',PAYPAL_PARTNER_ATTRIBUTION_ID:'BN-CODE',ASSETS:{fetch:()=>new Response('asset')}};
 const ok=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});
 // The attempt as the database holds it; the confirmation derives paymentRetryPossible from it.
 const attempt={captureStarted:false,released:false,sequence:0};
 let captureReached,declineNow;
 const reached=new Promise(resolve=>{captureReached=resolve}),decline=new Promise(resolve=>{declineNow=resolve});
 const prev=globalThis.fetch,log=console.error,warn=console.warn,info=console.log;
 globalThis.fetch=async(input,init={})=>{
  const url=String(input),rpc=url.match(/\/rest\/v1\/rpc\/(\w+)$/)?.[1];
  if(rpc==='reserve_paypal_capture_v2'){
   if(attempt.captureStarted)return ok({outcome:'in_progress'});
   Object.assign(attempt,{captureStarted:true,sequence:attempt.sequence+1});
   return ok({outcome:'reserved',id:ATTEMPT,account:MERCHANT,amountCents:1500,currency:'EUR',sequence:attempt.sequence});
  }
  if(rpc==='release_paypal_capture_v1'){
   assert.deepEqual(JSON.parse(init.body),{p_attempt_id:ATTEMPT,p_sequence:1,p_reason:'instrument_declined'});
   Object.assign(attempt,{captureStarted:false,released:true});return ok(true);
  }
  if(url.endsWith('/v1/oauth2/token'))return ok({access_token:'token'});
  if(url.endsWith(`/v2/checkout/orders/${REF}/capture`)){captureReached();await decline;return ok(paypalFixture('capture-instrument-declined'),422)}
  if(url.endsWith(`/v2/checkout/orders/${REF}`))return ok(paypalFixture('order-approved'));
  if(url.endsWith('/rpc/paypal_direct_credentials_v1'))return ok(null);
  throw Error('unexpected request '+url);
 };
 console.error=()=>{};console.warn=()=>{};console.log=()=>{};
 const returnRequest=()=>new Request(`https://ordering.example/api/paypal/return?order=${orderId}&tenant=${tenantId}&token=${REF}&PayerID=QYR5Z8XDVJNXQ`);
 let first,second,releasedBeforeDecline;
 try{
  const firstPending=worker.fetch(returnRequest(),env);
  await reached;
  second=await worker.fetch(returnRequest(),env);
  releasedBeforeDecline=attempt.released;
  declineNow();
  first=await firstPending;
 }finally{globalThis.fetch=prev;console.error=log;console.warn=warn;console.log=info}
 assert.equal(first.headers.get('location'),`https://ordering.example/?payment=failed&reason=declined&order=${orderId}`);
 assert.equal(second.status,303);
 // The browser keeps the second navigation and drops the first one's redirect.
 const shown=logic.parseReturn(new URL(second.headers.get('location')).search);
 assert.deepEqual(shown,{kind:'pending',orderId,reason:null});
 const stored={orderId,tenantId,token,savedAt:0};
 const polled=()=>confirmation({paymentStatus:'pending',paymentRetryPossible:attempt.released&&!attempt.captureStarted});
 assert.equal(logic.deriveState(shown.kind,confirmation({paymentStatus:'pending',paymentRetryPossible:releasedBeforeDecline}),false),'pending',
  'while the first return still captures, the page keeps polling');
 assert.equal(attempt.released,true);
 const state=logic.deriveState(shown.kind,polled(),false,shown.reason);
 assert.equal(state,'declined');
 assert.equal(logic.canPayAgain(state,stored),true);
 const html=renderToStaticMarkup(createElement(view.PaymentReturnView,{state,data:polled(),tenantName:'Grill Zwei',
  onRetry(){},onBackToCart(){},onDone(){},canPay:logic.canPayAgain(state,stored)}));
 assert.match(html,/ZAHLUNG ABGELEHNT/);assert.match(html,/ERNEUT MIT PAYPAL BEZAHLEN/);assert.doesNotMatch(html,/nicht noch einmal/);
});

test('the confirmation lists the delivery fee and the VAT per rate from the order; without a breakdown only "inkl. MwSt."',()=>{
 const vatBreakdown={rates:[{rate:7,grossCents:1795,netCents:1678,vatCents:117},{rate:19,grossCents:505,netCents:424,vatCents:81}],grossCents:2300,netCents:2102,vatCents:198};
 const html=render('paid',confirmation({orderType:'delivery',totalCents:2300,deliveryFeeCents:250,vatBreakdown}));
 assert.match(html,/<strong>Liefergebühr<\/strong><\/div><strong>2,50\s€<\/strong>/);
 assert.match(html,/<dt>enthaltene MwSt\. 7\u00a0%<\/dt><dd>1,17\s€<\/dd>.*<dt>enthaltene MwSt\. 19\u00a0%<\/dt><dd>0,81\s€<\/dd>/);
 const plain=render('paid',confirmation({vatBreakdown:null}));
 assert.match(plain,/<p class="vat-summary vat-summary-plain">inkl\. MwSt\.<\/p>/);
 assert.ok(!plain.includes('Liefergebühr'),'pickup shows a delivery fee');
});

test('a menu item lists its components with their options under it (docs/MENUES.md); other items their options',()=>{
 const options=[{id:'s1',name:'Köfte Classic',price_delta_cents:0,included_cents:664,product_id:'p1'},{id:'o1',name:'Käse',parent_id:'s1',price_delta_cents:100},
  {id:'s2',name:'Salat',price_delta_cents:100,included_cents:265,product_id:'p2'}];
 const html=render('paid',confirmation({items:[{name:'Köfte Menü',quantity:1,lineTotalCents:1350,options},{name:'Köfte',quantity:1,lineTotalCents:800,options:[{id:'k',name:'Ketchup',price_delta_cents:50}]}]}));
 const text=html.replace(/<[^>]+>/g,'|').replace(/\|+/g,'|').replace(/\s/g,' ');
 assert.match(text,/Köfte Menü\|Köfte Classic\|\+ Käse · 1,00 €\|Salat · \+1,00 €\|/);
 assert.match(text,/Köfte\|\+ Ketchup · 0,50 €\|/);
 assert.equal(render('paid',confirmation()).includes('line-component'),false,'an item without options as before');
});

test('receipt (docs/BELEGE_KASSE.md): the paid page shows the digital receipt, or that it is on its way; nothing unsafe and nothing before payment',()=>{
 const qr='data:image/svg+xml;base64,PHN2Zz4=',url='https://myhellocash.com/r/abc';
 assert.deepEqual(logic.receiptView({status:'issued',number:'RE-17',url,qr,testMode:true}),{state:'issued',number:'RE-17',url,qr,testMode:true});
 assert.deepEqual(logic.receiptView({status:'issued',number:null,url:'javascript:alert(1)',qr:'data:text/html;base64,AAA=',testMode:false}),
  {state:'issued',number:null,url:null,qr:null,testMode:false});
 assert.deepEqual(logic.receiptView({status:'pending'}),{state:'pending'});
 assert.equal(logic.receiptView(null),null);
 assert.equal(logic.receiptView(undefined),null);
 const issued=render('paid',confirmation({receipt:{status:'issued',number:'RE-17',url,qr,testMode:true}}));
 assert.match(issued,/DEIN BELEG · NR\. RE-17/);
 assert.match(issued,/Testbeleg/);
 assert.match(issued,new RegExp(`src="${qr.replace(/[+/]/g,c=>'\\'+c)}"`));
 assert.match(issued,/href="https:\/\/myhellocash\.com\/r\/abc"/);
 assert.match(render('paid',confirmation({receipt:{status:'pending'}})),/wird erstellt und erscheint hier/);
 assert.doesNotMatch(render('paid',confirmation({receipt:null})),/DEIN BELEG/);
 assert.doesNotMatch(render('pending',confirmation({paymentStatus:'pending',receipt:{status:'pending'}})),/DEIN BELEG/);
 // Looked for again while paid and on its way, at most RECEIPT_POLL.maxPolls times.
 assert.equal(logic.waitsForReceipt('paid',confirmation({receipt:{status:'pending'}}),0),true);
 assert.equal(logic.waitsForReceipt('paid',confirmation({receipt:{status:'pending'}}),logic.RECEIPT_POLL.maxPolls),false);
 assert.equal(logic.waitsForReceipt('paid',confirmation({receipt:{status:'issued',number:'1',url,qr,testMode:false}}),0),false);
 assert.equal(logic.waitsForReceipt('pending',confirmation({receipt:{status:'pending'}}),0),false);
});
