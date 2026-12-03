// DEV-003 negative tests for the order-notifications Edge Function, run under Node against handle() in
// notifications.ts with a mocked fetch (Supabase RPCs and Resend); no network, no credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadFunction} from '../load-function.mjs';

const fn=await loadFunction('order-notifications/notifications.ts');
const env={supabaseUrl:'https://supabase.mock',serviceRoleKey:'service-role-mock',resendApiKey:'re_mock'};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});

function payload(customerName){
 return {event:'order_confirmed',
  template:{key:'order_confirmed',subject:'Bestellung #{{order_number}}',body:'Hallo {{customer_name}}',enabled:true},
  order:{id:'ord',orderNumber:'10001',customerOrderNumber:'10001',customerName,customerEmail:'guest@example.invalid',orderType:'pickup',
   paymentMethod:'cash',totalCents:1000,estimatedReadyAt:null,items:[]},
  tenant:{name:'Tenant',currency:'EUR',timezone:'Europe/Berlin',phone:null,email:'info@tenant.invalid',address:null},
  email:{senderName:'Tenant',senderEmail:'orders@tenant.invalid',replyToEmail:null,brandName:'Tenant',restaurantEmail:'kitchen@tenant.invalid',
   emailDomain:'tenant.invalid',domainStatus:'verified',ordersLocalPart:'bestellung'}};
}

async function invoke(req,{claimed=[],data=null,resend=()=>ok({id:'email_1'})}={}){
 const calls=[],sent=[];
 const fetcher=async(url,init={})=>{
  const u=String(url);calls.push(u);
  if(u.endsWith('/rpc/claim_order_notification'))return ok(claimed);
  if(u.endsWith('/rpc/get_order_notification_payload_v1'))return ok(data);
  if(u.endsWith('/rpc/record_order_notification_result_v1'))return ok(true);
  if(u==='https://api.resend.com/emails'){sent.push(JSON.parse(init.body));return resend();}
  throw new Error(`unexpected ${u}`);
 };
 const res=await fn.handle(req,env,fetcher);
 return {res,body:await res.json(),sent,calls};
}
const post=(body)=>new Request('https://fn.example/functions/v1/order-notifications',{method:'POST',headers:{'content-type':'application/json'},body:typeof body==='string'?body:JSON.stringify(body)});

test('control: non-POST is 405 before any database access',async()=>{
 const {res,calls}=await invoke(new Request('https://fn.example/',{method:'GET'}));
 assert.equal(res.status,405);assert.equal(calls.length,0);
});
test('control: missing outbox_id/dispatch_token is 400 without a service-role call',async()=>{
 for(const body of [{},{outbox_id:'x'},{dispatch_token:'y'},'not json']){
  const {res,calls}=await invoke(post(body));assert.equal(res.status,400);assert.equal(calls.length,0);
 }
});
test('control: a guessed dispatch token claims nothing, reads no order and sends no email',async()=>{
 const {res,body,sent,calls}=await invoke(post({outbox_id:'00000000-0000-4000-8000-000000000001',dispatch_token:'00000000-0000-4000-8000-000000000002'}),{claimed:[]});
 assert.equal(res.status,200);assert.deepEqual(body,{duplicate:true});assert.equal(sent.length,0);
 assert.deepEqual(calls,['https://supabase.mock/rest/v1/rpc/claim_order_notification']);
});
test('control: a claimed job mails only the order\'s customer and HTML-escapes the customer name',async()=>{
 const {sent}=await invoke(post({outbox_id:'o',dispatch_token:'t'}),{claimed:[{id:'job',order_id:'ord',event:'order_confirmed'}],
  data:payload('<img src=x onerror=alert(1)>')});
 assert.equal(sent.length,1);assert.deepEqual(sent[0].to,['guest@example.invalid']);
 assert.ok(!sent[0].html.includes('<img'));assert.ok(sent[0].html.includes('&lt;img'));
});
test('control: provider error bodies are not returned to the caller',async()=>{
 const {res,body}=await invoke(post({outbox_id:'o',dispatch_token:'t'}),{claimed:[{id:'job',order_id:'ord',event:'order_confirmed'}],
  data:payload('A'),resend:()=>ok({message:'API key re_live_secret is invalid'},401)});
 assert.equal(res.status,502);assert.ok(!JSON.stringify(body).includes('re_live'));
});
