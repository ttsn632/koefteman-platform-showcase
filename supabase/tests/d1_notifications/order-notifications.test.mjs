// D1: order-notifications function with mocked Supabase and Resend (no live traffic).
// Run: node --test supabase/tests/d1_notifications/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadFunction} from '../load-function.mjs';

const fn=await loadFunction('order-notifications/notifications.ts');
const env={supabaseUrl:'https://supabase.mock',serviceRoleKey:'mock-service',resendApiKey:'re_mock'};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const ids={outbox_id:'row-1',dispatch_token:'tok-1'};

function payload(over={}){
 const base={event:'order_paid',
  template:{key:'order_paid',subject:'Deine Bestellung ist eingegangen – Nr. {{order_number}}',
   body:'Hallo {{customer_name}},\n\nBestellung Nr. {{order_number}} ({{order_name}}) bei {{brand_name}}\n{{order_items}}\nGesamt: {{order_total}}\n\nViele Grüße\n{{brand_name}}',enabled:true},
  order:{id:'o-1',orderNumber:'48213',customerOrderNumber:'48213',customerName:'Ada <b>',customerEmail:'ada@example.invalid',orderType:'pickup',
   paymentMethod:'stripe',totalCents:1550,estimatedReadyAt:null,items:[{name:'Köfte',quantity:2,lineTotalCents:1200},{name:'Ayran',quantity:1,lineTotalCents:350}]},
  tenant:{name:'Tenant Zwei',currency:'EUR',timezone:'Europe/Berlin',phone:'+49 1',email:'info@tenant.invalid',address:'Hauptstr. 1, 97070 Würzburg'},
  email:{senderName:'Grill Zwei',senderEmail:'orders@tenant.invalid',replyToEmail:null,brandName:'Grill Zwei',restaurantEmail:'kitchen@tenant.invalid',
   emailDomain:'tenant.invalid',domainStatus:'verified',ordersLocalPart:'bestellung'}};
 return {...base,...over,order:over.order===null?null:{...base.order,...over.order},tenant:{...base.tenant,...over.tenant},
  email:{...base.email,...over.email},template:over.template===null?null:{...base.template,...over.template}};
}

// Routes Supabase RPCs by name and Resend; records everything.
// locale: what message_locale_for_v1 answers for the restaurant address (a value or a function returning a Response).
async function run({claim=[{id:'row-1',order_id:'o-1',event:'order_paid'}],data=payload(),resend=()=>ok({id:'email_1'}),method='POST',body=ids,envOver={},
 locale='de',outbox=()=>ok([{tenant_id:'tenant-2'}])}={}){
 const calls=[],warnings=[],warn=console.warn;
 const fetcher=async(url,init={})=>{
  const u=String(url),parsed=init.body?JSON.parse(init.body):null;calls.push({url:u,init,body:parsed});
  if(u.endsWith('/rpc/claim_order_notification'))return typeof claim==='function'?claim():ok(claim);
  if(u==='https://supabase.mock/rest/v1/order_notification_outbox?select=tenant_id&id=eq.row-1'&&!init.method){
   assert.equal(init.headers.authorization,'Bearer mock-service');return outbox();
  }
  if(u.endsWith('/rpc/message_locale_for_v1'))return typeof locale==='function'?locale():ok(locale);
  if(u.endsWith('/rpc/get_order_notification_payload_v1'))return typeof data==='function'?data():ok(data);
  if(u.endsWith('/rpc/record_order_notification_result_v1'))return ok(true);
  if(u==='https://api.resend.com/emails')return resend(parsed,init);
  throw new Error('unexpected '+u);
 };
 console.warn=line=>warnings.push(JSON.parse(line));
 let res;
 try{res=await fn.handle(new Request('https://fn.mock/order-notifications',{method,body:method==='POST'?JSON.stringify(body):undefined}),{...env,...envOver},fetcher)}
 finally{console.warn=warn}
 const recorded=calls.filter(c=>c.url.endsWith('/rpc/record_order_notification_result_v1')).map(c=>[c.body.p_outcome,c.body.p_detail]);
 const sent=calls.filter(c=>c.url==='https://api.resend.com/emails');
 return {res,calls,recorded,sent,warnings};
}

test('a customer mail of an order whose number is not shown yet says the number follows after payment',async()=>{
 const {sent,recorded}=await run({data:payload({order:{customerOrderNumber:null}})});
 assert.equal(sent.length,1);
 const mail=sent[0].body;
 assert.equal(mail.subject,'Deine Bestellung ist eingegangen – Nr. folgt nach Zahlung');
 assert.match(mail.text,/Bestellung Nr\. folgt nach Zahlung \(folgt nach Zahlung\) bei Grill Zwei/);
 assert.ok(!JSON.stringify(mail).includes('48213'),'hidden number leaked');
 assert.deepEqual(recorded,[['sent',null]]);
});

test('order_paid mail uses tenant sender, brand and template, with an idempotency key per outbox row',async()=>{
 const {res,sent,recorded,calls}=await run();
 assert.equal(res.status,200);
 assert.equal(sent.length,1);
 const mail=sent[0].body;
 assert.equal(mail.from,'"Grill Zwei" <orders@tenant.invalid>');
 assert.deepEqual(mail.to,['ada@example.invalid']);
 assert.equal(mail.reply_to,'info@tenant.invalid');
 assert.equal(mail.subject,'Deine Bestellung ist eingegangen – Nr. 48213');
 assert.match(mail.text,/^Hallo Ada <b>,\n\nBestellung Nr. 48213 \(48213\) bei Grill Zwei\n2× Köfte – 12,00\s€\n1× Ayran – 3,50\s€\nGesamt: 15,50\s€/);
 assert.match(mail.html,/<td class="km-accent"[^>]*>GRILL ZWEI<\/td>/,"wordmark of the brand without a logo");
 assert.ok(mail.html.includes('Ada &lt;b&gt;')&&!mail.html.includes('<b>'),'customer input is escaped in HTML');
 assert.equal(sent[0].init.headers['Idempotency-Key'],'order-notification/row-1');
 assert.deepEqual(recorded,[['sent',null]]);
 assert.deepEqual(calls.filter(c=>c.url.includes('/rpc/')).map(c=>c.body.p_dispatch_token),['tok-1','tok-1','tok-1']);
 assert.ok(!JSON.stringify(mail).includes('Köfteman'));
});

test('sender falls back to a verified tenant domain, then the platform sender, else fails visibly',async()=>{
 const verified=payload({email:{senderEmail:null,emailDomain:'grill.invalid',domainStatus:'verified',ordersLocalPart:'order'}});
 assert.equal(fn.sender(verified).from,'"Grill Zwei" <order@grill.invalid>');
 const pending=payload({email:{senderEmail:null,senderName:null,brandName:null,emailDomain:'grill.invalid',domainStatus:'pending'}});
 assert.equal(fn.sender(pending,'Platform <noreply@platform.invalid>').from,'Platform <noreply@platform.invalid>');
 assert.equal(fn.sender(pending),null);
 assert.equal(fn.sender(payload({email:{senderName:null,brandName:null}})).from,'"Tenant Zwei" <orders@tenant.invalid>','tenant name is the brand fallback');
 const {res,sent,recorded}=await run({data:pending});
 assert.equal(res.status,422);assert.equal(sent.length,0);
 assert.deepEqual(recorded,[['failed','sender_not_configured']]);
});

test('a sender address off the tenant\'s verified domain is ignored; the seeded sender stays valid',async()=>{
 const spoof={senderEmail:'bestellung@koefteman.example',senderName:'Köfteman'};
 assert.equal(fn.sender(payload({email:spoof})).from,'"Köfteman" <bestellung@tenant.invalid>','falls back to the verified-domain address');
 const unverified=payload({email:{...spoof,domainStatus:'pending'}});
 assert.equal(fn.sender(unverified,'Platform <noreply@platform.invalid>').from,'Platform <noreply@platform.invalid>');
 const {sent,recorded}=await run({data:unverified});
 assert.equal(sent.length,0);assert.deepEqual(recorded,[['failed','sender_not_configured']]);
 assert.equal(fn.sender(payload({email:{senderEmail:'Orders@Tenant.INVALID'}})).from,'"Grill Zwei" <Orders@Tenant.INVALID>','domain match ignores case');
 assert.equal(fn.sender(payload({email:{senderEmail:'x@sub.tenant.invalid'}})).from,'"Grill Zwei" <bestellung@tenant.invalid>','subdomain is another domain');
 const seeded=payload({email:{senderName:'Köfteman',brandName:'Köfteman',senderEmail:'bestellung@koefteman.example',emailDomain:'koefteman.de',domainStatus:'verified'}});
 assert.equal(fn.sender(seeded).from,'"Köfteman" <bestellung@koefteman.example>');
});

test('a display name with commas is quoted so the From header stays one mailbox',async()=>{
 const p=payload({email:{senderName:null,brandName:null},tenant:{name:'Köfte, Grill & Bar'}});
 assert.equal(fn.sender(p).from,'"Köfte, Grill & Bar" <orders@tenant.invalid>');
 assert.equal(fn.sender(payload({email:{senderName:'A\\"B\r\nC'}})).from,'"ABC" <orders@tenant.invalid>');
 const {sent}=await run({data:p});
 assert.equal(sent[0].body.from,'"Köfte, Grill & Bar" <orders@tenant.invalid>');
 const restaurant=fn.renderRestaurantMail({...p,event:'payment_late_confirmed'});
 assert.equal(restaurant.mail.from,'"Köfte, Grill & Bar" <orders@tenant.invalid>');
});

test('preparation time is rendered in the tenant timezone',()=>{
 const p=payload({event:'preparation_started',template:{key:'preparation_started',subject:'fertig ca. {{ready_time}} Uhr',body:'{{ready_time}}'},
  order:{estimatedReadyAt:'2026-10-09T10:15:00Z'},tenant:{timezone:'America/New_York'}});
 const r=fn.renderCustomerMail(p);
 assert.ok(r.ok);assert.equal(r.mail.subject,'fertig ca. 06:15 Uhr');
 const missing=fn.renderCustomerMail(payload({event:'preparation_started',order:{estimatedReadyAt:null}}));
 assert.deepEqual(missing,{ok:false,outcome:'failed',detail:'missing_eta'});
});

test('skips without customer e-mail or with a disabled template; unknown events fail',async()=>{
 let r=await run({data:payload({order:{customerEmail:null}})});
 assert.deepEqual(r.recorded,[['skipped','no_customer_email']]);assert.equal(r.sent.length,0);assert.equal(r.res.status,200);
 r=await run({data:payload({template:{enabled:false}})});
 assert.deepEqual(r.recorded,[['skipped','disabled_by_tenant']]);assert.equal(r.sent.length,0);
 r=await run({data:payload({template:null})});
 assert.deepEqual(r.recorded,[['failed','unknown_event']]);
 r=await run({data:payload({order:null})});
 assert.deepEqual(r.recorded,[['failed','order_not_found']]);
});

test('Resend outages and rate limits are retried; rejected mails fail; network errors retry',async()=>{
 for(const [status,outcome] of [[500,'retry'],[503,'retry'],[429,'retry'],[409,'retry'],[422,'failed'],[403,'failed']]){
  const {recorded,res}=await run({resend:()=>ok({message:'x'},status)});
  assert.deepEqual(recorded,[[outcome,`resend_${status}`]],`status ${status}`);
  assert.equal(res.status,502);
 }
 const {recorded}=await run({resend:()=>{throw new TypeError('fetch failed')}});
 assert.deepEqual(recorded,[['retry','resend_unreachable']]);
 const payloadDown=await run({data:()=>ok({message:'down'},503)});
 assert.deepEqual(payloadDown.recorded,[['retry','payload_unavailable']]);
 assert.equal(payloadDown.sent.length,0);
});

test('a row that cannot be claimed (duplicate dispatch, failed or processed) sends nothing',async()=>{
 const {res,sent,recorded,calls}=await run({claim:[]});
 assert.equal(res.status,200);assert.deepEqual(await res.json(),{duplicate:true});
 assert.equal(sent.length,0);assert.deepEqual(recorded,[]);assert.equal(calls.length,1);
 const outage=await run({claim:()=>ok({message:'down'},503)});
 assert.equal(outage.res.status,503);assert.equal(outage.sent.length,0);
});

test('payment alerts (late, on cancelled order) go to the restaurant address with the tenant sender',async()=>{
 const {sent,recorded}=await run({claim:[{id:'row-1',order_id:'o-1',event:'payment_late_confirmed'}],data:payload({event:'payment_late_confirmed',template:null})});
 assert.deepEqual(sent[0].body.to,['kitchen@tenant.invalid']);
 assert.equal(sent[0].body.from,'"Grill Zwei" <orders@tenant.invalid>');
 assert.match(sent[0].body.subject,/Bestellung Nr\. 48213 /);
 assert.deepEqual(recorded,[['sent',null]]);
 const none=await run({claim:[{id:'row-1',order_id:'o-1',event:'payment_late_confirmed'}],data:payload({event:'payment_late_confirmed',template:null,email:{restaurantEmail:null}})});
 assert.deepEqual(none.recorded,[['failed','no_restaurant_email']]);
 const cancelled=await run({claim:[{id:'row-1',order_id:'o-1',event:'payment_on_cancelled_order'}],data:payload({event:'payment_on_cancelled_order',template:null})});
 assert.deepEqual(cancelled.sent[0].body.to,['kitchen@tenant.invalid']);
 assert.match(cancelled.sent[0].body.subject,/stornierte Bestellung Nr\. 48213 /);
 assert.match(cancelled.sent[0].body.text,/erstatten/);
 assert.deepEqual(cancelled.recorded,[['sent',null]]);
});

test('request validation happens before any database call',async()=>{
 for(const opts of [{method:'GET'},{body:{outbox_id:'row-1'}},{envOver:{resendApiKey:undefined}}]){
  const {calls,res}=await run(opts);
  assert.equal(calls.length,0);assert.ok(res.status>=400);
 }
});

test('the German payment alarms are byte-identical to today: subject, text and HTML',async()=>{
 const frame=t=>`<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#111"><p>${t}</p></div>`;
 const late=(await run({claim:[{id:'row-1',order_id:'o-1',event:'payment_late_confirmed'}],data:payload({event:'payment_late_confirmed',template:null,
  order:{orderNumber:'A&B<1>',discounts:[{label:'Mittag',code:null,discountCents:100},{label:'3 € <Gutschein>',code:'DREI',discountCents:300}]}})})).sent[0].body;
 const lateText='Die Zahlung für Bestellung Nr. A&B<1> wurde vom Zahlungsanbieter bestätigt, nachdem sie bereits als fehlgeschlagen galt. '
  +'Bitte im Admin-Bereich entscheiden: zubereiten oder erstatten. Angewendete Rabatte: Mittag, Gutschein DREI · 3 € <Gutschein>.';
 assert.deepEqual([late.subject,late.text,late.html],['Zahlung verspätet bestätigt – Bestellung Nr. A&B<1> prüfen',lateText,
  frame('Die Zahlung für Bestellung Nr. A&amp;B&lt;1&gt; wurde vom Zahlungsanbieter bestätigt, nachdem sie bereits als fehlgeschlagen galt. '
   +'Bitte im Admin-Bereich entscheiden: zubereiten oder erstatten. Angewendete Rabatte: Mittag, Gutschein DREI · 3 € &lt;Gutschein&gt;.')]);
 const plain=(await run({claim:[{id:'row-1',order_id:'o-1',event:'payment_late_confirmed'}],data:payload({event:'payment_late_confirmed',template:null,order:{discounts:[]}})})).sent[0].body;
 assert.equal(plain.text,'Die Zahlung für Bestellung Nr. 48213 wurde vom Zahlungsanbieter bestätigt, nachdem sie bereits als fehlgeschlagen galt. Bitte im Admin-Bereich entscheiden: zubereiten oder erstatten.');
 const cancelled=(await run({claim:[{id:'row-1',order_id:'o-1',event:'payment_on_cancelled_order'}],data:payload({event:'payment_on_cancelled_order',template:null})})).sent[0].body;
 const cancelledText='Für die bereits stornierte Bestellung Nr. 48213 hat der Zahlungsanbieter eine Zahlung bestätigt. Die Bestellung bleibt storniert. '
  +'Bitte die Zahlung erstatten und im Admin-Bereich als erledigt markieren.';
 assert.deepEqual([cancelled.subject,cancelled.text,cancelled.html],['Zahlung für stornierte Bestellung Nr. 48213 – bitte erstatten',cancelledText,frame(cancelledText)]);
});

const late={claim:[{id:'row-1',order_id:'o-1',event:'payment_late_confirmed'}],data:payload({event:'payment_late_confirmed',template:null})};

test('a payment alarm asks for the language of the restaurant address of the row\'s business; customer mails never do',async()=>{
 const {calls,sent,warnings}=await run(late);
 const resolver=calls.find(c=>c.url.endsWith('/rpc/message_locale_for_v1'));
 assert.deepEqual(resolver.body,{p_tenant_id:'tenant-2',p_email:'kitchen@tenant.invalid'});
 assert.equal(resolver.init.headers.authorization,'Bearer mock-service');
 assert.match(sent[0].body.subject,/^Zahlung verspätet bestätigt/);assert.deepEqual(warnings,[]);
 const customer=await run();
 assert.ok(!customer.calls.some(c=>/message_locale_for_v1|order_notification_outbox/.test(c.url)));
 const noAddress=await run({...late,data:payload({event:'payment_late_confirmed',template:null,email:{restaurantEmail:null}})});
 assert.ok(!noAddress.calls.some(c=>/message_locale_for_v1/.test(c.url)));
});

test('a language without a catalog yet sends the payment alarm in German and logs the fallback without content',async()=>{
 const german=(await run(late)).sent[0].body;
 const {sent,warnings,recorded}=await run({...late,locale:'tr'});
 assert.deepEqual([sent[0].body.subject,sent[0].body.text,sent[0].body.html],[german.subject,german.text,german.html]);
 assert.deepEqual(warnings,[{event:'message_fallback',level:'warn',key:'payment.late',locale:'tr',reason:'unsupported_locale'}]);
 assert.deepEqual(recorded,[['sent',null]]);
});

test('when the language cannot be resolved the payment alarm still goes out in German',async()=>{
 const german=(await run(late)).sent[0].body;
 for(const over of [{locale:()=>ok({message:'down'},503)},{outbox:()=>ok([])},{outbox:()=>ok({message:'x'},500)},{locale:null}]){
  const {sent,warnings,recorded}=await run({...late,...over});
  assert.equal(sent[0].body.text,german.text);assert.deepEqual(recorded,[['sent',null]]);
  assert.deepEqual(warnings.map(w=>w.event),['message_locale_unavailable']);
  assert.ok(!JSON.stringify(warnings).includes('@'));
 }
});
