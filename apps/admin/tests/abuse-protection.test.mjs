// Abuse protection in the admin (docs/MISSBRAUCHSSCHUTZ.md): invitation preview and accept count against the limit per
// client address before the token is looked up or an account is created, an outage of the limiter never locks an
// invitee out, the address is never logged, and the settings model talks to the audited RPCs. Mocked PostgREST and
// Supabase Auth; no network. The limits themselves are tested in supabase/tests/abuse_protection.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadModule} from './load-module.mjs';

const load=loadModule;
const worker=(await load('../src/worker.ts')).default;
const model=await load('../src/abuseProtectionModel.ts');

const env={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 RESEND_API_KEY:'re_mock',INVITATION_FROM:'Plattform <team@platform.example.invalid>',ASSETS:{fetch:()=>new Response('asset')}};
const TOKEN='7'.repeat(64),IP='2001:db8:5:6::17';
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const RATE_LIMITED='Zu viele Versuche in kurzer Zeit. Bitte warte ein paar Minuten und versuche es dann erneut.';

async function call(path,body,{limiter=()=>ok({allowed:true,retryAfterSeconds:0}),ip=IP}={}){
 const calls=[],logs=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(String(input)),name=url.pathname.replace('/rest/v1/rpc/','');
  calls.push({path:url.pathname,body:init.body?JSON.parse(init.body):null});
  if(name==='consume_rate_limit_v1')return limiter();
  if(name==='get_tenant_invitation_v1')return ok({status:'pending',email:'new.cook@example.invalid',role:'kitchen',expiresAt:'2026-10-22T10:00:00Z',tenantName:'Restaurant A'});
  if(url.pathname==='/auth/v1/admin/users')return ok({id:'22222222-0000-4000-8000-000000000002'});
  if(name==='accept_tenant_invitation_for_user_v1')return ok({tenantId:'aaaaaaaa-0000-4000-8000-00000000000a',tenantName:'Restaurant A',role:'kitchen',alreadyMember:false});
  throw new Error('unexpected request '+url);
 };
 console.log=console.warn=console.error=line=>logs.push(String(line));
 try{
  const res=await worker.fetch(new Request(`https://admin.koefteman.example${path}`,{method:'POST',
   headers:{'content-type':'application/json',...(ip?{'cf-connecting-ip':ip}:{})},body:JSON.stringify(body)}),env);
  return {status:res.status,retryAfter:res.headers.get('retry-after'),body:await res.json(),calls,logs};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}

for(const [path,action,body] of [['/api/invitations/preview','invitation_preview',{token:TOKEN}],
 ['/api/invitations/accept','invitation_accept',{token:TOKEN,password:'ein-langes-passwort',source:'admin_ui'}]]){
 test(`${path}: over the limit the request is refused with 429 before the token is looked up or an account is created`,async()=>{
  const r=await call(path,body,{limiter:()=>ok({allowed:false,retryAfterSeconds:120})});
  assert.equal(r.status,429);assert.equal(r.retryAfter,'120');
  assert.deepEqual(r.body,{error:RATE_LIMITED,code:'rate_limited',retryAfterSeconds:120});
  assert.deepEqual(r.calls,[{path:'/rest/v1/rpc/consume_rate_limit_v1',body:{p_action:action,p_client_ip:IP}}]);
  const line=JSON.parse(r.logs.find(l=>l.includes('api_request')));
  assert.deepEqual([line.status,line.errorClass,line.reason],[429,'rate_limited',action]);
  assert.ok(!r.logs.some(l=>l.includes(IP)||l.includes(TOKEN)),'address or token logged');
 });

 test(`${path}: within the limit, without an address or with the limiter down the invitee goes on`,async()=>{
  for(const [options,limited] of [[{},true],[{ip:null},false],[{limiter:()=>ok({message:'down'},503)},true],[{limiter:()=>{throw new TypeError('down')}},true]]){
   const r=await call(path,body,options);
   assert.equal(r.status,200,JSON.stringify(r.body));
   assert.equal(r.calls[0].path===`/rest/v1/rpc/consume_rate_limit_v1`,limited);
   assert.ok(r.calls.some(c=>c.path==='/rest/v1/rpc/get_tenant_invitation_v1'),'token not looked up');
   assert.ok(!r.logs.some(l=>l.includes(IP)),'client address logged');
  }
 });
}

test('a malformed token is answered before the limiter is asked',async()=>{
 const r=await call('/api/invitations/preview',{token:'nope'},{limiter:()=>{throw new Error('limiter asked')}});
 assert.equal(r.status,200);assert.deepEqual(r.body,{status:'invalid'});assert.equal(r.calls.length,0);
});

test('the invitation page explains a refused preview instead of calling the link invalid',async()=>{
 const roleModel=readFileSync(new URL('../src/roleModel.ts',import.meta.url),'utf8');
 assert.match(roleModel,/if \(r\.status === 429\) return \{ status: 'rate_limited' \};/);
 const page=readFileSync(new URL('../src/InvitationAccept.tsx',import.meta.url),'utf8');
 assert.match(page,/preview\.status === 'rate_limited'\s*\?\s*'Zu viele Versuche in kurzer Zeit\./);
});

// Settings model: the same audited RPCs the admin UI, an API client or an AI agent call.
const raw={orderCreate:{custom:false,rules:[{subject:'ip',maxHits:15,windowSeconds:600,source:'platform'},{subject:'ip',maxHits:60,windowSeconds:86400,source:'platform'}],
 defaults:[{subject:'ip',maxHits:15,windowSeconds:600},{subject:'ip',maxHits:60,windowSeconds:86400}]},
 denied:{last24h:3,last7d:9},expiredUnpaidOrders7d:2,canEdit:true};

test('settings: the RPC answer becomes the editable state',()=>{
 const state=model.toAbuseProtectionState(raw);
 assert.deepEqual(state,{custom:false,rules:[{subject:'ip',maxHits:15,windowSeconds:600},{subject:'ip',maxHits:60,windowSeconds:86400}],
  defaults:[{subject:'ip',maxHits:15,windowSeconds:600},{subject:'ip',maxHits:60,windowSeconds:86400}],
  denied:{last24h:3,last7d:9},expiredUnpaidOrders7d:2,canEdit:true});
 assert.deepEqual(model.toAbuseProtectionState(null).rules,[]);
 for(const subject of ['device','email'])
  assert.equal(model.toAbuseProtectionState({orderCreate:{rules:[{subject,maxHits:1,windowSeconds:60}]}}).rules.length,0,subject);
});

test('settings: rules are checked with the bounds of set_abuse_protection_v1, in German',()=>{
 const r=(subject,maxHits,windowSeconds)=>({subject,maxHits,windowSeconds});
 assert.equal(model.ruleProblem([r('ip',15,600),r('ip',60,86400),r('ip',30,3600)]),null);
 assert.equal(model.ruleProblem([r('ip',0,600)]),'Die Anzahl muss zwischen 1 und 1000 liegen.');
 assert.equal(model.ruleProblem([r('ip',1001,600)]),'Die Anzahl muss zwischen 1 und 1000 liegen.');
 assert.equal(model.ruleProblem([r('ip',Number(''),600)]),'Die Anzahl muss zwischen 1 und 1000 liegen.');
 assert.equal(model.ruleProblem([r('ip',5,30)]),'Der Zeitraum muss zwischen 1 Minute und 24 Stunden liegen.');
 assert.equal(model.ruleProblem([r('ip',5,600),r('ip',9,600)]),'Jeder Zeitraum darf nur einmal vorkommen.');
 assert.equal(model.ruleProblem([r('ip',1,600),r('ip',2,1800),r('ip',3,3600),r('ip',4,86400)]),'Höchstens 3 Regeln.');
});

test('settings: saving writes only edited rules; no rule left returns to the platform default',()=>{
 const onDefaults=model.toAbuseProtectionState(raw);
 const r=(maxHits,windowSeconds)=>({subject:'ip',maxHits,windowSeconds});
 assert.equal(model.rulesToSave(onDefaults,onDefaults.rules),undefined,'unedited defaults would be copied into tenant rules');
 assert.equal(model.rulesToSave(onDefaults,[r(60,86400),r(15,600)]),undefined,'order of the rules is no edit');
 assert.deepEqual(model.rulesToSave(onDefaults,[r(20,600),r(60,86400)]),[r(20,600),r(60,86400)]);
 assert.equal(model.rulesToSave(onDefaults,[]),null);
 const custom=model.toAbuseProtectionState({...raw,orderCreate:{...raw.orderCreate,custom:true,rules:[{subject:'ip',maxHits:2,windowSeconds:600,source:'tenant'}]}});
 assert.equal(model.rulesToSave(custom,[r(2,600)]),undefined);
 assert.equal(model.rulesToSave(custom,[]),null,'removing every own rule must return to the platform default');
 assert.deepEqual(model.rulesToSave(custom,[r(15,600),r(60,86400)]),[r(15,600),r(60,86400)]);
});

test('settings: window labels and choices',()=>{
 assert.deepEqual([600,1800,3600,21600,86400,90,172800].map(model.windowLabel),['10 Min.','30 Min.','1 Std.','6 Std.','24 Std.','90 Sek.','2 Tage']);
 assert.deepEqual(model.windowChoices(600),[600,1800,3600,21600,86400]);
 assert.deepEqual(model.windowChoices(7200),[600,1800,3600,7200,21600,86400]);
});

test('settings: load and save call the audited RPCs with source admin_ui; null returns to the defaults',async()=>{
 const calls=[];
 const db={rpc:async(name,args)=>{calls.push([name,args]);return {data:raw,error:null}}};
 assert.equal((await model.loadAbuseProtection(db,'t-1')).denied.last7d,9);
 await model.saveAbuseProtection(db,'t-1',[{subject:'ip',maxHits:20,windowSeconds:600,extra:true}]);
 await model.saveAbuseProtection(db,'t-1',null);
 assert.deepEqual(calls,[['get_abuse_protection_v1',{p_tenant_id:'t-1'}],
  ['set_abuse_protection_v1',{p_tenant_id:'t-1',p_settings:{orderCreate:[{subject:'ip',maxHits:20,windowSeconds:600}]},p_source:'admin_ui'}],
  ['set_abuse_protection_v1',{p_tenant_id:'t-1',p_settings:{orderCreate:null},p_source:'admin_ui'}]]);
 const refused={rpc:async()=>({data:null,error:{code:'42501',message:'Only owners'}})};
 assert.equal(await model.loadAbuseProtection(refused,'t-1'),null);
 await assert.rejects(model.saveAbuseProtection(refused,'t-1',null),/Nur Inhaber und Admins/);
 const invalid={rpc:async()=>({data:null,error:{code:'22023',message:'invalid rate limit rule'}})};
 await assert.rejects(model.saveAbuseProtection(invalid,'t-1',[]),/Die Regeln sind ungültig/);
});

test('settings: the section sits on the settings page next to the other restaurant settings',async()=>{
 const {SETTINGS_SECTIONS,isSettingsSection}=await load('../src/settingsModel.ts');
 assert.deepEqual(SETTINGS_SECTIONS.find(s=>s.id==='abuse'),{id:'abuse',label:'Missbrauchsschutz',icon:'shield'});
 assert.ok(SETTINGS_SECTIONS.some(s=>s.id==='delivery')&&SETTINGS_SECTIONS.some(s=>s.id==='alarm'));
 assert.equal(isSettingsSection('abuse'),true);
 assert.equal(isSettingsSection('unknown'),false);
});
