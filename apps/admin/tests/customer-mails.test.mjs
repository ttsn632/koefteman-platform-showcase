// Customer mails v2 in the admin: "Testmail an mich" through the koefteman-admin Worker (only to the caller's own login
// address, owners/admins only, the draft rendered with the shared skeleton and the tenant sender) and the pure model of
// the Benachrichtigungen page (draft → patch, placeholder chips).
// Mocked PostgREST and Resend; no network, synthetic data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;
const model=await loadModule('../src/notificationsModel.ts');

const TENANT_A='aaaaaaaa-0000-4000-8000-00000000000a';
const TENANT_B='bbbbbbbb-0000-4000-8000-00000000000b';
const env={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 RESEND_API_KEY:'re_mock',INVITATION_FROM:'Plattform <noreply@platform.example.invalid>',ASSETS:{fetch:()=>new Response('asset')}};
// The login address of each JWT, as auth.users holds it; begin_customer_mail_test_v1 returns it for auth.uid().
const USERS={'jwt-owner-a':{tenant:TENANT_A,role:'owner',email:'owner-a@example.invalid'},'jwt-admin-a':{tenant:TENANT_A,role:'admin',email:'admin-a@example.invalid'},
 'jwt-staff-a':{tenant:TENANT_A,role:'staff',email:'staff-a@example.invalid'},'jwt-owner-b':{tenant:TENANT_B,role:'owner',email:'owner-b@example.invalid'}};

function harness({rpcError=null,email={senderName:'Grill A',senderEmail:'bestellung@grill-a.invalid',replyToEmail:null,brandName:'Grill A',emailDomain:'grill-a.invalid',domainStatus:'verified',ordersLocalPart:null}}={}){
 const calls=[],mails=[];
 const ok=(v,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{'content-type':'application/json'}});
 const fetch=async(input,init={})=>{
  const url=new URL(String(input)),body=init.body?JSON.parse(init.body):null;
  calls.push({host:url.host,path:url.pathname,body,headers:init.headers});
  if(url.host==='api.resend.com'){mails.push({body,headers:init.headers});return ok({id:'mail_1'});}
  if(url.host!=='supabase.mock')throw new Error('unexpected host '+url.host);
  const bearer=String(init.headers?.authorization??'').replace(/^Bearer /,'');
  const u=USERS[bearer];
  if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1'){
   if(!u)return ok({code:'PGRST301'},401);
   return ok({tenantId:body.p_tenant_id,userId:`user-${bearer}`,role:u.tenant===body.p_tenant_id?u.role:null,tenantActive:true});
  }
  if(url.pathname==='/rest/v1/rpc/begin_customer_mail_test_v1'){
   assert.ok(u,'called with the caller JWT, never the service role');
   if(rpcError)return ok(rpcError,400);
   return ok({to:u.email,business:{name:'Grill A GmbH',brandName:'Grill A',currency:'EUR',timezone:'Europe/Berlin',phone:null,email:'hallo@grill-a.invalid',address:'Hauptstr. 1',logoUrl:null},email});
  }
  throw new Error('unexpected '+url.pathname);
 };
 return {fetch,calls,mails};
}
async function post(h,body,bearer='jwt-owner-a'){
 const original=globalThis.fetch;globalThis.fetch=h.fetch;
 try{
  const res=await worker.fetch(new Request('https://admin.koefteman.example/api/notifications/test-mail',{method:'POST',
   headers:{'content-type':'application/json',...(bearer?{authorization:`Bearer ${bearer}`}:{})},body:JSON.stringify(body)}),env);
  return {status:res.status,body:await res.json()};
 }finally{globalThis.fetch=original}
}
const draft={tenantId:TENANT_A,templateKey:'order_ready_pickup',subject:'Abholbereit: {{bestellnummer}}',body:'Hallo {{vorname}},\n\nbis gleich bei {{betrieb}}!',accent:'kupfer',showSummary:false,source:'admin_ui'};

test('test mail goes only to the login address of the caller, whatever the request says',async()=>{
 const h=harness();
 const r=await post(h,{...draft,to:'victim@example.invalid',email:'victim@example.invalid',recipient:'victim@example.invalid'});
 assert.equal(r.status,200);
 assert.deepEqual(r.body,{sent:true,to:'owner-a@example.invalid'});
 assert.equal(h.mails.length,1);
 assert.deepEqual(h.mails[0].body.to,['owner-a@example.invalid']);
 assert.ok(!JSON.stringify(h.mails[0].body).includes('victim'),'the address in the request is never used');
 const rpc=h.calls.find(c=>c.path==='/rest/v1/rpc/begin_customer_mail_test_v1');
 assert.deepEqual(rpc.body,{p_tenant_id:TENANT_A,p_template_key:'order_ready_pickup',p_channel:'admin_ui'});
 assert.equal(rpc.headers.authorization,'Bearer jwt-owner-a');
 const admin=await post(harness(),draft,'jwt-admin-a');
 assert.equal(admin.body.to,'admin-a@example.invalid');
});

test('the test mail is the designed draft with the tenant sender and the sample order',async()=>{
 const h=harness();
 await post(h,draft);
 const mail=h.mails[0].body;
 assert.equal(mail.from,'"Grill A" <bestellung@grill-a.invalid>');
 assert.equal(mail.reply_to,'hallo@grill-a.invalid');
 assert.equal(mail.subject,'Test: Abholbereit: 48236');
 assert.equal(mail.text,'Hallo Lena,\n\nbis gleich bei Grill A!');
 assert.match(mail.html,/border-top:4px solid #b4530a/,'accent of the draft');
 assert.match(mail.html,/<td class="km-accent"[^>]*>GRILL A<\/td>/);
 const fallback=harness({email:{senderName:null,senderEmail:null,replyToEmail:null,brandName:null,emailDomain:null,domainStatus:'not_configured',ordersLocalPart:null}});
 await post(fallback,draft);
 assert.equal(fallback.mails[0].body.from,'Plattform <noreply@platform.example.invalid>','platform sender without a verified domain');
});

test('only owners and admins of the tenant; invalid drafts are refused before anything is sent',async()=>{
 for(const [bearer,status] of [['jwt-staff-a',403],['jwt-owner-b',403],['',401],['jwt-unknown',401]]){
  const h=harness();const r=await post(h,draft,bearer);
  assert.equal(r.status,status,bearer);assert.equal(h.mails.length,0);
 }
 for(const bad of [{subject:'A\r\nBcc: x@evil.invalid'},{body:'Hallo {{kunde}}'},{accent:'#00ff00'},{templateKey:'newsletter'},{subject:''},{showSummary:'ja'}]){
  const h=harness();const r=await post(h,{...draft,...bad});
  assert.equal(r.status,400,JSON.stringify(bad));assert.equal(h.mails.length,0);
  assert.ok(!h.calls.some(c=>c.path==='/rest/v1/rpc/begin_customer_mail_test_v1'),'no RPC for an invalid draft');
 }
});

test('the RPC refusals reach the operator in German: limit, no login address',async()=>{
 const limit=await post(harness({rpcError:{code:'P0001',message:'too many test mails',hint:'test_mail_limit'}}),draft);
 assert.equal(limit.status,429);
 assert.match(limit.body.error,/viele Testmails/);
 const none=await post(harness({rpcError:{code:'22023',message:'no login e-mail address',hint:'no_login_email'}}),draft);
 assert.equal(none.status,400);
});

test('model: v2 order, draft from the row, patch stores defaults as null',()=>{
 const row={key:'order_confirmed',mandatory:false,enabled:true,subject:null,body:'Eigener Text',defaultSubject:'Angenommen',defaultBody:'Standard',accent:null,showSummary:null,defaultShowSummary:false,updatedAt:null};
 assert.deepEqual(model.sortTemplates([{...row,key:'delivered'},{...row,key:'order_placed'},row,{...row,key:'unknown'}]).map(r=>r.key),['order_placed','order_confirmed','delivered']);
 const d=model.draftOf(row);
 assert.deepEqual(d,{subject:'Angenommen',body:'Eigener Text',accent:'rot',showSummary:false});
 assert.equal(model.draftChanged(row,d),false);
 assert.deepEqual(model.draftPatch(row,{...d,body:' Standard '}),{subject:null,body:null,accent:null,showSummary:null});
 assert.deepEqual(model.draftPatch(row,{subject:'Neu',body:'Neu',accent:'kupfer',showSummary:true}),{subject:'Neu',body:'Neu',accent:'kupfer',showSummary:true});
 assert.equal(model.templateMeta({...row,mandatory:true}),'Wird gesendet · Pflicht');
 assert.equal(model.templateMeta({...row,enabled:false}),'Aus · optional');
 assert.deepEqual(model.insertToken('Hallo !',6,6,'vorname'),{value:'Hallo {{vorname}}!',cursor:17});
});
