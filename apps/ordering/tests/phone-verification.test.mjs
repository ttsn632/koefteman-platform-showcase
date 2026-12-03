// Mobile number verification by SMS code (docs/HANDYNUMMER_BESTAETIGUNG.md): the ordering Worker sends the code for a
// signed-in customer (POST /api/phone/send-code) after start_phone_verification_v1 allowed it; without SMS_PROVIDER and
// SMS_API_KEY nothing is sent; the number and the code never reach a log or the answer. The shop's client module and
// views. Mocked Supabase and SMS provider (seven); no network, no real SMS.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {loadWorker} from './load-worker.mjs';

const worker=await loadWorker();
// The client module and the views, transpiled into a temp dir like tests/address-autocomplete.test.mjs.
const require=createRequire(new URL('../package.json',import.meta.url));
const dir=mkdtempSync(join(tmpdir(),'phone-verification-'));
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}));
for(const [file,out] of [['PhoneVerificationViews.tsx','PhoneVerificationViews.mjs'],['phoneVerification.ts','phoneVerification.mjs']]){
 const js=ts.transpileModule(readFileSync(new URL(`../src/${file}`,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
  .replace(/from ["']\.\/([A-Za-z]+)["']/g,"from './$1.mjs'")
  .replace(/from ["']lucide-react["']/g,`from '${pathToFileURL(require.resolve('lucide-react')).href}'`)
  .replace(/from ["']react\/jsx-runtime["']/g,`from '${pathToFileURL(require.resolve('react/jsx-runtime')).href}'`)
  .replace(/from ["']react["']/g,`from '${pathToFileURL(require.resolve('react')).href}'`);
 writeFileSync(join(dir,out),js);
}
const client=await import(pathToFileURL(join(dir,'phoneVerification.mjs')).href);
const views=await import(pathToFileURL(join(dir,'PhoneVerificationViews.mjs')).href);
const {createElement:h}=require('react');
const {renderToStaticMarkup}=require('react-dom/server');

const SMS_KEY='seven-mock-api-key-0123456789';
const base={PAYMENT_MODE:'test',SUPABASE_URL:'https://supabase.mock',SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',ASSETS:{fetch:()=>new Response('asset')}};
const env={...base,SMS_PROVIDER:'seven',SMS_API_KEY:SMS_KEY,SMS_SENDER:'Koefteman'};
const TENANT='22222222-2222-4222-8222-222222222222';
const USER='33333333-3333-4333-8333-333333333333';
const TOKEN='eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIzMzMzIn0.c2lnbmF0dXJlLW1vY2s';
const IP='198.51.100.77';
const SHOP='https://koefteman.example';
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const started=(over={})=>ok({status:'ok',code:'482915',phone:'+4915123456789',tenantName:'Köfteman',expiresInSeconds:600,...over});
const accepted=()=>ok({success:'100',total_price:0.075,messages:[{success:true}]});

// Runs one request against the Worker. replies maps 'user' (Supabase Auth), an rpc name or 'sms' to a Response factory.
async function call(path,{method='POST',body={tenantId:TENANT,phone:'0151 23456789'},headers={},environment=env,replies={}}={}){
 const calls=[],logs=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(String(input)),hdrs=Object.fromEntries(new Headers(init.headers).entries());
  const entry={url,method:init.method??'GET',headers:hdrs,raw:init.body};calls.push(entry);
  let key;
  if(url.host==='supabase.mock')key=url.pathname==='/auth/v1/user'?'user':url.pathname.startsWith('/rest/v1/rpc/')?url.pathname.slice('/rest/v1/rpc/'.length):url.pathname;
  else if(url.host==='gateway.seven.io')key='sms';
  else throw new Error('unexpected host '+url.host);
  entry.key=key;
  if(key!=='sms'&&init.body)entry.body=JSON.parse(init.body);
  if(key==='sms')entry.form=Object.fromEntries(new URLSearchParams(String(init.body)));
  const reply=replies[key]??(key==='user'?()=>ok({id:USER}):key==='start_phone_verification_v1'?started:key==='sms'?accepted:null);
  if(!reply)throw new Error('unexpected request '+key);
  return reply(entry);
 };
 console.log=console.warn=console.error=line=>logs.push(String(line));
 try{
  const init={method,headers:{'cf-ray':'8b1c2d3e4f5a6b7c-FRA','cf-connecting-ip':IP,origin:SHOP,'content-type':'application/json',authorization:`Bearer ${TOKEN}`,...headers}};
  if(body!==undefined&&method!=='GET')init.body=typeof body==='string'?body:JSON.stringify(body);
  const res=await worker.fetch(new Request(`${SHOP}${path}`,init),environment);
  return {status:res.status,headers:res.headers,body:await res.json(),calls,logs,sms:calls.filter(c=>c.key==='sms')};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}
const send=opts=>call('/api/phone/send-code',opts);
// The answer may name the customer's own number; it never carries the code, and the log carries neither.
const noSecrets=r=>{
 const body=JSON.stringify(r.body),logs=r.logs.join('\n');
 for(const secret of ['482915',SMS_KEY,TOKEN])assert.ok(!body.includes(secret),`answer leaks ${secret}`);
 for(const secret of ['482915','4915123456789','151 23456789','0151',SMS_KEY,TOKEN])assert.ok(!logs.includes(secret),`log leaks ${secret}`);
};

// ---------- switched off ----------
test('without SMS_PROVIDER=seven and SMS_API_KEY nothing is sent and the status says off',async()=>{
 for(const environment of [base,{...base,SMS_PROVIDER:'seven'},{...base,SMS_API_KEY:SMS_KEY},{...base,SMS_PROVIDER:'twilio',SMS_API_KEY:SMS_KEY}]){
  const status=await call('/api/phone/status',{method:'GET',environment});
  assert.equal(status.status,200);assert.deepEqual(status.body,{enabled:false});assert.equal(status.calls.length,0);
  assert.equal(status.headers.get('cache-control'),'no-store');
  const r=await send({environment});
  assert.equal(r.status,503);assert.equal(r.body.enabled,false);assert.equal(r.calls.length,0,'no Auth, database or SMS call while off');
 }
 const on=await call('/api/phone/status',{method:'GET'});
 assert.deepEqual(on.body,{enabled:true});assert.ok(!JSON.stringify(on.body).includes(SMS_KEY));
 assert.equal((await call('/api/phone/status',{method:'POST'})).status,405);
 assert.equal((await send({method:'GET'})).status,405);
});

// ---------- sending ----------
test('a code: the user from the access token, the database decides, one SMS through seven with the code',async()=>{
 const r=await send({body:{tenantId:TENANT,phone:' 0151 23456789 '}});
 assert.equal(r.status,200);
 assert.deepEqual(r.body,{enabled:true,sent:true,phone:'+4915123456789',expiresInSeconds:600});
 assert.equal(r.headers.get('cache-control'),'no-store');
 assert.deepEqual(r.calls.map(c=>c.key),['user','start_phone_verification_v1','sms']);
 const [auth,rpc,sms]=r.calls;
 assert.equal(auth.headers.authorization,`Bearer ${TOKEN}`);assert.equal(auth.headers.apikey,'anon-mock');
 assert.deepEqual(rpc.body,{p_tenant_id:TENANT,p_auth_user_id:USER,p_phone:' 0151 23456789 ',p_client_ip:IP});
 assert.equal(rpc.headers.authorization,'Bearer service-mock');
 assert.equal(sms.method,'POST');assert.equal(sms.url.href,'https://gateway.seven.io/api/sms');
 assert.equal(sms.headers['x-api-key'],SMS_KEY);assert.equal(sms.headers['content-type'],'application/x-www-form-urlencoded');
 assert.deepEqual(Object.keys(sms.form).sort(),['from','text','to']);
 assert.equal(sms.form.to,'4915123456789');assert.equal(sms.form.from,'Koefteman');
 assert.equal(sms.form.text,'482915 ist dein Bestätigungscode für Köfteman. Er gilt 10 Minuten. Gib ihn nicht weiter.');
 // The browser's address, user agent or cookies never go to the provider.
 assert.deepEqual(Object.keys(sms.headers).sort(),['accept','content-type','x-api-key']);
 noSecrets(r);
 const line=JSON.parse(r.logs.find(l=>l.includes('"api_request"')));
 assert.equal(line.route,'/api/phone/send-code');assert.equal(line.status,200);assert.equal(line.tenantId,TENANT);
});

test('without a usable sender or restaurant name the SMS still goes out, without from',async()=>{
 const r=await send({environment:{...env,SMS_SENDER:'Köfteman Restaurant'},replies:{start_phone_verification_v1:()=>started({tenantName:''})}});
 assert.equal(r.status,200);
 assert.equal(r.sms[0].form.from,undefined);
 assert.equal(r.sms[0].form.text,'482915 ist dein Bestätigungscode für den Shop. Er gilt 10 Minuten. Gib ihn nicht weiter.');
 const long=await send({replies:{start_phone_verification_v1:()=>started({tenantName:'Restaurant '.repeat(12)})}});
 assert.equal(long.status,200);
 assert.ok(!long.sms[0].form.text.includes('\n')&&long.sms[0].form.text.split('482915').length===2,'the code once, one line');
});

// GSM 03.38: the basic alphabet is one septet a character, the extension set two; anything else makes the SMS UCS-2.
const GSM_BASIC='@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXTENSION='\f^{}\\[~]|€';
const septets=text=>[...text].reduce((n,c)=>GSM_BASIC.includes(c)?n+1:GSM_EXTENSION.includes(c)?n+2:Infinity,0);
test('every SMS is one GSM-7 segment: letters outside GSM-7 in the restaurant name are replaced or dropped',async()=>{
 const cases=[['Döner Paşa','Döner Pasa'],['Çiğköfte İstanbul','Çigköfte Istanbul'],['🍕 Pizza 🍕 Ćevapi','Pizza Cevapi'],
  ['🍕🌯','den Shop'],['Köfte [Haus] {Mitte} €','Köfte [Haus] {Mitte} €'],['Lokanta '.repeat(8).trim(),null],['€'.repeat(60),null]];
 for(const [tenantName,shown] of cases){
  const r=await send({replies:{start_phone_verification_v1:()=>started({tenantName})}});
  assert.equal(r.status,200,tenantName);
  const text=r.sms[0].form.text;
  assert.ok(septets(text)<=160,`${tenantName}: ${septets(text)} septets`);
  if(shown)assert.equal(text,`482915 ist dein Bestätigungscode für ${shown}. Er gilt 10 Minuten. Gib ihn nicht weiter.`,tenantName);
 }
});

// ---------- cron: expired codes ----------
// The newsletter and tracking consent purges of the same run (newsletter.test.mjs, consent.test.mjs) are answered and left out.
async function cron(environment,purge){
 const calls=[],logs=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=async(input,init={})=>{
  if(String(input)==='https://supabase.mock/rest/v1/rpc/purge_newsletter_v1')return ok({subscribers:0,accessEvents:0});
  if(String(input)==='https://supabase.mock/rest/v1/rpc/purge_tracking_consent_v1')return ok({events:0});
  if(String(input)==='https://supabase.mock/rest/v1/rpc/purge_student_data_v1')return ok({statuses:0,raffleEntries:0});
  calls.push({url:String(input),headers:Object.fromEntries(new Headers(init.headers).entries()),body:init.body});
  if(String(input)==='https://supabase.mock/rest/v1/rpc/purge_phone_verification_codes_v1')return purge();
  throw new Error('unexpected request '+input);
 };
 console.log=console.warn=console.error=line=>logs.push(JSON.parse(String(line)));
 try{
  const pending=[];await worker.scheduled({},environment,{waitUntil:p=>pending.push(p)});await Promise.all(pending);
  return {calls,lines:logs.filter(l=>l.event==='cron_job'&&l.job!=='newsletter_purge'&&l.job!=='tracking_consent_purge'&&l.job!=='student_purge')};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}

test('every cron run purges expired codes, without any job flag or SMS secret, and logs the count only',async()=>{
 for(const environment of [base,env]){
  const r=await cron(environment,()=>ok({deleted:4}));
  assert.equal(r.calls.length,1);
  assert.equal(r.calls[0].headers.authorization,'Bearer service-mock');assert.equal(r.calls[0].body,'{}');
  assert.deepEqual(r.lines.map(l=>[l.job,l.outcome,l.counts]),[['phone_code_purge','ok',{deleted:4}]]);
 }
 for(const purge of [()=>ok({message:'down'},503),()=>new Response('not json'),()=>Promise.reject(new TypeError('network down'))]){
  const r=await cron(base,purge);
  assert.deepEqual(r.lines.map(l=>[l.job,l.outcome,l.errorClass,l.level]),[['phone_code_purge','error','db_unavailable','error']]);
  assert.ok(!JSON.stringify(r.lines).includes('down'),'no details of the failure');
 }
});

test('refusals of the database answer in German and send nothing',async()=>{
 const cases=[['invalid_phone',400,/deutsche Handynummer/],['no_customer',404,/Kundenkonto wurde nicht gefunden/],
  ['already_verified',409,/bereits bestätigt/],['phone_taken',409,/bereits mit einem anderen Kundenkonto bestätigt\. Pro Person ist nur ein Kundenkonto möglich/]];
 for(const [status,code,text] of cases){
  const r=await send({replies:{start_phone_verification_v1:()=>ok({status,phone:'+4915123456789'})}});
  assert.equal(r.status,code,status);assert.match(r.body.error,text);assert.equal(r.body.code,status);assert.equal(r.sms.length,0,status);
  noSecrets(r);
 }
 const limited=await send({replies:{start_phone_verification_v1:()=>ok({status:'rate_limited',retryAfterSeconds:420})}});
 assert.equal(limited.status,429);assert.equal(limited.headers.get('retry-after'),'420');
 assert.equal(limited.body.code,'rate_limited');assert.equal(limited.body.retryAfterSeconds,420);assert.equal(limited.sms.length,0);
 for(const reply of [()=>ok({status:'ok',code:'12345',phone:'+4915123456789'}),()=>ok({status:'weird'}),()=>ok(null),()=>new Response('x',{status:500})]){
  const r=await send({replies:{start_phone_verification_v1:reply}});
  assert.equal(r.status,503);assert.equal(r.sms.length,0);assert.match(r.body.error,/gerade nicht verfügbar/);
 }
});

test('no session, a foreign website or bad input: refused before the database is asked',async()=>{
 for(const headers of [{authorization:''},{authorization:'Bearer x'},{authorization:'Basic abc'}]){
  const r=await send({headers});
  assert.equal(r.status,401);assert.match(r.body.error,/melde dich an/);assert.equal(r.calls.length,0);
 }
 const revoked=await send({replies:{user:()=>ok({message:'invalid JWT'},401)}});
 assert.equal(revoked.status,401);assert.deepEqual(revoked.calls.map(c=>c.key),['user']);
 const authDown=await send({replies:{user:()=>new Response('x',{status:502})}});
 assert.equal(authDown.status,503);assert.deepEqual(authDown.calls.map(c=>c.key),['user']);
 for(const headers of [{origin:'https://evil.example'},{origin:'',
  'sec-fetch-site':'cross-site'}]){
  const r=await send({headers});
  assert.equal(r.status,403);assert.equal(r.calls.length,0);
 }
 for(const body of [{tenantId:'nope',phone:'0151 23456789'},{tenantId:TENANT},{tenantId:TENANT,phone:'   '},{tenantId:TENANT,phone:'0'.repeat(41)},'{not json']){
  const r=await send({body});
  assert.equal(r.status,400,JSON.stringify(body));assert.equal(r.calls.length,0);
 }
});

test('the provider refuses or is down: 502, the reason code in the log, never the number, code or key',async()=>{
 const refused=await send({replies:{sms:()=>ok({success:'202',messages:[]})}});
 assert.equal(refused.status,502);assert.match(refused.body.error,/SMS konnte nicht verschickt werden/);
 const line=JSON.parse(refused.logs.find(l=>l.includes('"sms_send_failed"')));
 assert.deepEqual({provider:line.provider,status:line.status,reason:line.reason},{provider:'seven',status:200,reason:'code_202'});
 noSecrets(refused);
 const down=await send({replies:{sms:()=>{throw new TypeError('network down')}}});
 assert.equal(down.status,502);assert.ok(down.logs.some(l=>l.includes('"sms_send_failed"')&&l.includes('TypeError')));
 const http=await send({replies:{sms:()=>new Response('unauthorized',{status:401})}});
 assert.equal(http.status,502);noSecrets(http);
});

// ---------- the shop's client module ----------
const fakeFetch=handler=>{const calls=[];const f=async(path,init={})=>{calls.push({path,init,body:init.body?JSON.parse(init.body):undefined});return handler(path,init)};f.calls=calls;return f};
const rpcClient=reply=>{const calls=[];return {calls,rpc:async(name,args)=>{calls.push({name,args});return reply(name,args)}}};

test('client: German mobile numbers like the database (normalize_mobile_e164), shown in groups',()=>{
 for(const [input,e164] of [['0151 23456789','+4915123456789'],['+49 151 23456789','+4915123456789'],['0049-151-2345678','+491512345678'],
  ['+49 (0) 170 1234567','+491701234567'],['0176/123.456.78','+4917612345678'],['01512 3456789','+4915123456789']])
  assert.equal(client.normalizeMobile(input),e164,input);
 for(const input of ['030 1234567','+43 664 1234567','0151 123','0151 234567890123','0151 2345abc','','151 23456789','0151 '.repeat(20)])
  assert.equal(client.normalizeMobile(input),null,input);
 assert.equal(client.formatMobile('+4915123456789'),'+49 1512 3456789');
 assert.equal(client.formatMobile('+4917012345678'),'+49 1701 2345678');
});

test('client: a send goes to the shop\'s own route with the access token; refusals keep the Worker\'s text and wait',async()=>{
 const f=fakeFetch(()=>ok({enabled:true,sent:true,phone:'+4915123456789',expiresInSeconds:600}));
 assert.deepEqual(await client.sendPhoneCode(TENANT,'0151 23456789',TOKEN,f),{ok:true,phone:'+4915123456789',expiresInSeconds:600});
 assert.equal(f.calls[0].path,'/api/phone/send-code');assert.equal(f.calls[0].init.method,'POST');
 assert.equal(f.calls[0].init.headers.authorization,`Bearer ${TOKEN}`);assert.deepEqual(f.calls[0].body,{tenantId:TENANT,phone:'0151 23456789'});
 const none=fakeFetch(()=>ok({}));
 const bad=await client.sendPhoneCode(TENANT,'030 1234567',TOKEN,none);
 assert.equal(bad.ok,false);assert.match(bad.message,/deutsche Handynummer/);assert.equal(none.calls.length,0,'checked before asking');
 const limited=await client.sendPhoneCode(TENANT,'0151 23456789',TOKEN,fakeFetch(()=>new Response(JSON.stringify({error:'Zu viele Codes.',code:'rate_limited'}),{status:429,headers:{'retry-after':'300'}})));
 assert.deepEqual(limited,{ok:false,message:'Zu viele Codes.',retryAfterSeconds:300});
 const offline=await client.sendPhoneCode(TENANT,'0151 23456789',TOKEN,async()=>{throw new TypeError('offline')});
 assert.deepEqual(offline,{ok:false,message:client.PHONE_UNAVAILABLE,retryAfterSeconds:null});
});

test('client: checking a code, its answers in German; the status is asked once per page',async()=>{
 const verified=rpcClient(()=>({data:{status:'verified',phone:'+4915123456789'},error:null}));
 assert.deepEqual(await client.verifyPhoneCode(verified,TENANT,' 482 915 '),{ok:true,phone:'+4915123456789'});
 assert.deepEqual(verified.calls,[{name:'verify_phone_code_v1',args:{p_tenant_id:TENANT,p_code:'482915'}}]);
 const unused=rpcClient(()=>{throw new Error('not asked')});
 assert.equal((await client.verifyPhoneCode(unused,TENANT,'12345')).ok,false);assert.equal(unused.calls.length,0);
 const answer=status=>rpcClient(()=>({data:{status,attemptsLeft:status==='wrong_code'?3:undefined},error:null}));
 assert.deepEqual(await client.verifyPhoneCode(answer('wrong_code'),TENANT,'000000'),{ok:false,message:'Der Code stimmt nicht. Du hast noch 3 Versuche.',codeEnded:false});
 for(const status of ['too_many_attempts','no_code','phone_taken'])
  assert.equal((await client.verifyPhoneCode(answer(status),TENANT,'000000')).codeEnded,true,status);
 assert.equal(client.verifyText('wrong_code',1),'Der Code stimmt nicht. Du hast noch einen Versuch.');
 assert.match(client.verifyText('phone_taken',null),/Pro Person ist nur ein Kundenkonto möglich/);
 const failing=rpcClient(()=>({data:null,error:{message:'boom'}}));
 assert.deepEqual(await client.verifyPhoneCode(failing,TENANT,'000000'),{ok:false,message:'Der Code konnte nicht geprüft werden. Bitte versuche es erneut.',codeEnded:false});
 const status=rpcClient(()=>({data:{required:true,verified:false,phone:null,pendingPhone:'+4915123456789',pendingExpiresAt:'2026-10-24T18:10:00Z'},error:null}));
 assert.deepEqual(await client.loadPhoneVerification(status,TENANT),{required:true,verified:false,phone:null,pendingPhone:'+4915123456789',pendingExpiresAt:Date.parse('2026-10-24T18:10:00Z')});
 assert.equal(await client.loadPhoneVerification(rpcClient(()=>({data:null,error:{}})),TENANT),null);
 client.resetPhoneVerificationStatus();
 const f=fakeFetch(()=>ok({enabled:true}));
 assert.equal(await client.phoneVerificationEnabled(f),true);assert.equal(await client.phoneVerificationEnabled(f),true);
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].path,'/api/phone/status');
 client.resetPhoneVerificationStatus();
 assert.equal(await client.phoneVerificationEnabled(async()=>new Response('<html>',{status:200})),false,'no Worker (vite dev): off');
});

test('cart and checkout hint: a new-customer offer waiting for the confirmed number says where to confirm it',()=>{
 assert.equal(client.phoneOfferHint([{reason:'min_order',label:'X',source:'automatic'}]),null);
 assert.equal(client.phoneOfferHint(undefined),null);
 assert.equal(client.phoneOfferHint([{reason:'needs_verified_phone',label:'Willkommen',source:'coupon'},{reason:'needs_verified_phone',label:'Neukunden 20 %',source:'automatic'}]),
  '„Neukunden 20 %“ gibt es mit bestätigter Handynummer: Mein Konto → Daten → Handynummer bestätigen.');
});

test('views: a confirmed number is shown and cannot be changed by the customer; the notice only while required and missing',()=>{
 const status={required:true,verified:true,phone:'+4915123456789',pendingPhone:null,pendingExpiresAt:null};
 const html=renderToStaticMarkup(h(views.PhoneVerificationSection,{supabase:rpcClient(()=>({})),tenantId:TENANT,accessToken:TOKEN,status,initialPhone:'',onVerified(){}}));
 assert.match(html,/HANDYNUMMER/);assert.match(html,/Bestätigt:<\/strong> \+49 1512 3456789/);assert.doesNotMatch(html,/<input/);
 const notice=s=>renderToStaticMarkup(h(views.PhoneVerificationNotice,{status:s,onOpen(){}}));
 assert.equal(notice(status),'');
 assert.equal(notice(null),'');
 assert.equal(notice({...status,required:false,verified:false,phone:null}),'');
 assert.match(notice({...status,verified:false,phone:null}),/Bestätige deine Handynummer.*JETZT BESTÄTIGEN/);
});

// The whole step in a browser (jsdom): number, SMS, code, confirmed; and a number another account already confirmed.
async function mountSection(replies,verifyReply){
 const {JSDOM}=require('jsdom');
 const dom=new JSDOM('<!doctype html><body><div id="root"></div></body>',{pretendToBeVisual:true});
 const saved={};
 for(const key of ['window','document','navigator','HTMLElement','HTMLInputElement','Node','Event','MouseEvent','getComputedStyle','requestAnimationFrame','cancelAnimationFrame','fetch','IS_REACT_ACT_ENVIRONMENT']){
  saved[key]=Object.getOwnPropertyDescriptor(globalThis,key);
  const value=key==='fetch'?undefined:key==='IS_REACT_ACT_ENVIRONMENT'?true:dom.window[key];
  if(value!==undefined)Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
 }
 const calls=[];
 globalThis.fetch=async(path,init={})=>{calls.push({path:String(path),init,body:init.body?JSON.parse(init.body):undefined});const reply=replies[String(path)];if(!reply)throw new TypeError('offline');return reply()};
 client.resetPhoneVerificationStatus();
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const verified=[];const supabase=rpcClient(verifyReply);
 const status={required:true,verified:false,phone:null,pendingPhone:null,pendingExpiresAt:null};
 const root=createRoot(dom.window.document.getElementById('root'));
 await act(async()=>{root.render(h(views.PhoneVerificationSection,{supabase,tenantId:TENANT,accessToken:TOKEN,status,initialPhone:'0151 23456789',onVerified:p=>verified.push(p)}))});
 await act(()=>new Promise(resolve=>setTimeout(resolve,0)));
 const $=selector=>dom.window.document.querySelector(selector);
 return {dom,calls,verified,supabase,$,
  text:()=>dom.window.document.getElementById('root').textContent,
  async type(input,text){await act(async()=>{Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value').set.call(input,text);input.dispatchEvent(new dom.window.Event('input',{bubbles:true}))})},
  async submit(){await act(async()=>{$('form').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true}))});await act(()=>new Promise(resolve=>setTimeout(resolve,0)))},
  async unmount(){await act(async()=>root.unmount());for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}client.resetPhoneVerificationStatus();dom.window.close()},
 };
}

test('the step: send a code to the number, enter it, the account is confirmed',async()=>{
 const section=await mountSection({'/api/phone/status':()=>ok({enabled:true}),'/api/phone/send-code':()=>ok({enabled:true,sent:true,phone:'+4915123456789',expiresInSeconds:600})},
  ()=>({data:{status:'verified',phone:'+4915123456789'},error:null}));
 try{
  assert.match(section.text(),/HANDYNUMMER BESTÄTIGEN/);assert.match(section.text(),/Neukunden-Angebote und Prämien/);
  assert.equal(section.$('input').value,'0151 23456789');assert.equal(section.$('input').getAttribute('type'),'tel');
  await section.submit();
  assert.deepEqual(section.calls.map(c=>c.path),['/api/phone/status','/api/phone/send-code']);
  assert.equal(section.calls[1].init.headers.authorization,`Bearer ${TOKEN}`);
  assert.match(section.text(),/Code an \+49 1512 3456789 geschickt/);
  const code=section.$('input');
  assert.equal(code.getAttribute('autocomplete'),'one-time-code');assert.equal(code.getAttribute('inputmode'),'numeric');
  assert.match(section.text(),/Neuen Code senden \(60 s\)/,'resend waits a minute');
  await section.type(code,'48 29a15');
  assert.equal(section.$('input').value,'482915');
  await section.submit();
  assert.deepEqual(section.supabase.calls,[{name:'verify_phone_code_v1',args:{p_tenant_id:TENANT,p_code:'482915'}}]);
  assert.deepEqual(section.verified,['+4915123456789']);
 }finally{await section.unmount()}
});

test('the step: a number confirmed for another account is refused with the reason; a wrong code says how many tries are left',async()=>{
 const taken=await mountSection({'/api/phone/status':()=>ok({enabled:true}),
  '/api/phone/send-code':()=>ok({enabled:true,error:'Diese Handynummer ist bereits mit einem anderen Kundenkonto bestätigt. Pro Person ist nur ein Kundenkonto möglich.',code:'phone_taken'},409)},()=>({}));
 try{
  await taken.submit();
  assert.match(taken.text(),/bereits mit einem anderen Kundenkonto bestätigt/);
  assert.equal(taken.$('input').getAttribute('type'),'tel','still on the number');
 }finally{await taken.unmount()}
 const wrong=await mountSection({'/api/phone/status':()=>ok({enabled:true}),'/api/phone/send-code':()=>ok({enabled:true,sent:true,phone:'+4915123456789',expiresInSeconds:600})},
  ()=>({data:{status:'wrong_code',attemptsLeft:4},error:null}));
 try{
  await wrong.submit();await wrong.type(wrong.$('input'),'000000');await wrong.submit();
  assert.match(wrong.text(),/Der Code stimmt nicht\. Du hast noch 4 Versuche\./);assert.deepEqual(wrong.verified,[]);
 }finally{await wrong.unmount()}
 const off=await mountSection({'/api/phone/status':()=>ok({enabled:false})},()=>({}));
 try{assert.match(off.text(),/gerade nicht verfügbar/);assert.equal(off.$('input'),null,'required but switched off: no form')}finally{await off.unmount()}
});
