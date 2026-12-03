// The kitchen host (docs/KUECHE_SUBDOMAIN.md): kueche.koefteman.example on the admin Worker without Cloudflare Access.
// Allowlist of paths and API routes, the kitchen-role gate, the sign-in with limiter, and the admin host left unchanged.
// Mocked Supabase (PostgREST, Auth) and asset server; no network, no credentials. The kitchen page is checked in the
// output of a real vite build (in memory, nothing written).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {loadModule} from './load-module.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {JSDOM}=require('jsdom');

const worker=(await loadModule('../src/worker.ts')).default;
const host=await loadModule('../src/kitchenHost.ts');
const model=await loadModule('../src/kitchenHostModel.ts');

const KITCHEN='https://kueche.koefteman.example';
const ADMIN='https://admin.koefteman.example';
const TENANT_A='aaaaaaaa-0000-4000-8000-00000000000a';
const TENANT_B='bbbbbbbb-0000-4000-8000-00000000000b';
const PASSWORD='richtig-geheim-123';

// Accounts: e-mail -> user id and its role per business. Tokens are 'jwt-<user>'.
const ACCOUNTS={
 'kueche@example.test':{id:'u-kitchen',roles:{[TENANT_A]:'kitchen'}},
 'chef@example.test':{id:'u-owner',roles:{[TENANT_A]:'owner'}},
 'kasse@example.test':{id:'u-cashier',roles:{[TENANT_A]:'cashier'}},
 'beides@example.test':{id:'u-mixed',roles:{[TENANT_A]:'kitchen',[TENANT_B]:'owner'}},
 'kunde@example.test':{id:'u-customer',roles:{}},
};
const byToken=token=>Object.values(ACCOUNTS).find(a=>`jwt-${a.id}`===token);

function harness({limiter=()=>({allowed:true,retryAfterSeconds:0}),auth=null,rolesFail=false}={}){
 const calls=[];const assets=[];
 const env={KITCHEN_HOSTS:'kueche.koefteman.example',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
  PAYMENT_MODE:'test',STRIPE_SECRET_KEY:'sk_test_mock',
  ASSETS:{fetch:async input=>{const url=new URL(input instanceof Request?input.url:String(input));assets.push(url.pathname);
   const etag=`"etag-${url.pathname}"`;
   if(input instanceof Request&&input.headers.get('if-none-match')===etag)return new Response(null,{status:304,headers:{etag}});
   if(url.pathname.startsWith('/assets/')&&url.pathname.endsWith('.js'))return new Response('js',{headers:{'content-type':'text/javascript'}});
   return new Response('<!doctype html>'+url.pathname,{headers:{'content-type':'text/html'}})}}};
 const fetch=async(input,init={})=>{
  const url=new URL(String(input)),method=init.method??'GET',headers=init.headers??{};
  const body=init.body?JSON.parse(init.body):null;
  calls.push({path:url.pathname,search:url.search,method,headers,body});
  const ok=(v,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{'content-type':'application/json'}});
  if(url.host!=='supabase.mock')return ok({message:'unexpected host'},500);
  if(url.pathname==='/rest/v1/rpc/consume_kitchen_login_limit_v1'){
   if(headers.authorization!=='Bearer service-mock')return ok({code:'42501'},403);
   const v=limiter(body);return v instanceof Response?v:ok(v);
  }
  if(url.pathname==='/auth/v1/token'){
   if(auth)return auth(body);
   const account=ACCOUNTS[String(body.email).toLowerCase()];
   if(!account||body.password!==PASSWORD)return ok({error:'invalid_grant',error_description:'Invalid login credentials'},400);
   return ok({access_token:`jwt-${account.id}`,refresh_token:`refresh-${account.id}`,expires_in:3600,user:{id:account.id}});
  }
  if(url.pathname==='/auth/v1/logout')return new Response(null,{status:204});
  const token=String(headers.authorization??'').replace(/^Bearer /,'');const account=byToken(token);
  if(!account)return ok({code:'PGRST301'},401);
  if(rolesFail)return ok({message:'down'},500);
  if(url.pathname==='/rest/v1/tenant_users')return ok(Object.keys(account.roles).map(tenant_id=>({tenant_id})));
  if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1'){const t=body.p_tenant_id;return ok({tenantId:t,userId:account.id,role:account.roles[t]??null,tenantActive:true})}
  return ok([],200);
 };
 return {env,calls,assets,fetch};
}

async function run(h,url,init={}){
 const logs=[];const prev={fetch:globalThis.fetch,log:console.log,warn:console.warn,error:console.error};
 globalThis.fetch=h.fetch;console.log=console.warn=console.error=line=>logs.push(String(line));
 try{const res=await worker.fetch(new Request(url,init),h.env);return {res,logs,text:await res.clone().text()}}
 finally{globalThis.fetch=prev.fetch;console.log=prev.log;console.warn=prev.warn;console.error=prev.error}
}
const login=(h,email,password=PASSWORD,ip='198.51.100.7')=>run(h,KITCHEN+'/api/kitchen/login',{method:'POST',
 headers:{'content-type':'application/json','cf-connecting-ip':ip},body:JSON.stringify({email,password})});

test('allowlist: only the kitchen page, build files, icons, config, sign-in, the receipt kick, the receipt reprint, the Theke\'s Solo checkout and the kiosk\'s card payment exist on the kitchen host',()=>{
 const r=host.kitchenRouteOf;
 assert.equal(r('GET','/'),'page');
 assert.equal(r('HEAD','/'),'page');
 assert.equal(r('GET','/assets/main-abc123.js'),'asset');
 assert.equal(r('GET','/icons/icon-180.png'),'icon');
 assert.equal(r('GET','/favicon.ico'),'icon');
 assert.equal(r('GET','/api/config'),'config');
 assert.equal(r('POST','/api/kitchen/login'),'login');
 assert.equal(r('POST','/api/hellocash/receipts/run'),'kitchenApi');
 assert.equal(r('POST','/api/hellocash/receipts/print'),'kitchenApi');
 assert.equal(r('GET','/api/hellocash/receipts/print-file'),'printFile');
 for(const path of ['/api/sumup/theke-status','/api/sumup/checkout','/api/sumup/checkout/status','/api/sumup/checkout/cancel'])assert.equal(r('POST',path),'kitchenSumUp',path);
 assert.deepEqual(Object.keys(host.KITCHEN_API_ROUTES).sort(),['/api/config','/api/hellocash/receipts/print','/api/hellocash/receipts/print-file','/api/hellocash/receipts/run',
  '/api/kiosk/checkout','/api/kiosk/checkout/cancel','/api/kiosk/checkout/status','/api/kitchen/login',
  '/api/sumup/checkout','/api/sumup/checkout/cancel','/api/sumup/checkout/status','/api/sumup/theke-status']);
 // The kiosk (docs/KIOSK.md): its card payment, by its token; pairing its Solo stays in the admin.
 for(const path of ['/api/kiosk/checkout','/api/kiosk/checkout/status','/api/kiosk/checkout/cancel'])assert.equal(r('POST',path),'kioskCheckout',path);
 for(const path of ['/api/kiosk/solo/pair','/api/kiosk/solo/unpair'])assert.equal(r('POST',path),null,path);
 for(const [method,path] of [['POST','/'],['GET','/index.html'],['GET','/kueche'],['GET','/kueche.html'],['GET','/plattform'],['GET','/passwort-neu'],
  ['GET','/ocr/worker.min.js'],['GET','/scan/opencv.js'],['GET','/assets/../index.html'],['GET','/assets/sub/dir.js'],['GET','/api/kitchen/login'],
  ['POST','/api/config'],['GET','/api/hellocash/receipts/run'],['GET','/api/hellocash/receipts/print'],['POST','/api/hellocash/receipts/print-file'],
  ['HEAD','/api/hellocash/receipts/print-file'],['GET','/api/sumup/checkout'],['GET','/api/sumup/theke-status'],['POST','/api/sumup/status'],['POST','/api/sumup/connect'],
  ['POST','/api/sumup/disconnect'],['POST','/api/sumup/pair'],['POST','/api/sumup/unpair'],['POST','/api/sumup/enabled'],['POST','/api/sumup/webhook'],
  ['POST','/api/staff/mine'],['POST','/api/search'],
  ['POST','/api/print/sdp'],['POST','/api/stripe/status'],['POST','/api/team/invitations'],['POST','/api/platform/tenants'],
  ['POST','/api/agent/kitchen/chat'],['POST','/api/documents/upload'],['POST','/api/staff/list'],['POST','/api/__proto__'],['POST','/api/constructor']])
  assert.equal(r(method,path),null,`${method} ${path} must not exist on the kitchen host`);
});

test('kitchen host: GET / serves the kitchen page (kueche.html) with frame and index protection, never the admin page',async()=>{
 const h=harness();
 const {res,text}=await run(h,KITCHEN+'/');
 assert.equal(res.status,200);
 assert.deepEqual(h.assets,['/kueche']);
 assert.match(text,/\/kueche$/);
 assert.equal(res.headers.get('x-frame-options'),'DENY');
 assert.match(res.headers.get('content-security-policy'),/frame-ancestors 'none'/);
 assert.match(res.headers.get('x-robots-tag'),/noindex/);
});

test('kitchen host: every admin page path is a 404 and never reaches the asset server',async()=>{
 for(const path of ['/index.html','/plattform','/plattform/tenants','/passwort-neu','/kueche','/kueche.html','/ocr/worker.min.js','/scan/opencv.js','/robots.txt','/x']){
  const h=harness();
  const {res}=await run(h,KITCHEN+path);
  assert.equal(res.status,404,path);
  assert.deepEqual(h.assets,[],path);
 }
});

test('kitchen host: a build file is served; a missing one is a 404, not the admin page of the SPA fallback',async()=>{
 let h=harness();
 assert.equal((await run(h,KITCHEN+'/assets/main-abc.js')).res.status,200);
 h=harness();
 assert.equal((await run(h,KITCHEN+'/assets/missing.css')).res.status,404);
 for(const path of ['/assets/x','/assets/index.html']){
  h=harness();
  const {res,text}=await run(h,KITCHEN+path,{headers:{accept:'text/html','sec-fetch-mode':'navigate','sec-fetch-dest':'document'}});
  assert.equal(res.status,404,path);
  assert.ok(!(res.headers.get('content-type')??'').includes('text/html'),path);
  assert.ok(!text.includes('<!doctype html>'),path);
 }
 h=harness();
 const admin=await run(h,ADMIN+'/assets/x',{headers:{accept:'text/html'}});
 assert.equal(admin.res.status,200);
 assert.deepEqual(h.assets,['/assets/x']);
});

test('kitchen host: a reload (If-None-Match) of the kitchen page or a build file is passed on as 304, not turned into 404',async()=>{
 let h=harness();
 let {res,text}=await run(h,KITCHEN+'/',{headers:{'if-none-match':'"etag-/kueche"'}});
 assert.equal(res.status,304);
 assert.equal(text,'');
 assert.equal(res.headers.get('x-frame-options'),'DENY');
 assert.equal(res.headers.get('cache-control'),'no-cache');
 assert.deepEqual(h.assets,['/kueche']);
 h=harness();
 ({res,text}=await run(h,KITCHEN+'/assets/main-abc.js',{headers:{'if-none-match':'"etag-/assets/main-abc.js"'}}));
 assert.equal(res.status,304);
 assert.equal(text,'');
 h=harness();
 assert.equal((await run(h,KITCHEN+'/',{headers:{'if-none-match':'"stale"'}})).res.status,200);
});

test('kitchen host: every other admin API route is refused with 404 before any database, provider or handler call',async()=>{
 // The SumUp routes other than the Theke's Solo checkout (credentials, pairing, the on/off switch, the detailed status,
 // the webhook; kitchen-host-sumup.test.mjs), the staff form ("Mein Personalbogen") and Usta stay admin-only
 // (docs/KUECHE_SUBDOMAIN.md).
 const routes=['/api/stripe/connect','/api/stripe/status','/api/paypal/connect','/api/paypal/status','/api/hellocash/status','/api/hellocash/connect',
  '/api/hellocash/bulk','/api/print/sdp','/api/sumup/status','/api/sumup/connect','/api/sumup/disconnect','/api/sumup/pair','/api/sumup/unpair',
  '/api/sumup/enabled','/api/sumup/webhook','/api/documents/status','/api/documents/upload',
  '/api/team/invitations','/api/platform/tenants','/api/invitations/accept','/api/knowledge/chat','/api/agent/kitchen/status','/api/agent/kitchen/chat',
  '/api/agent/sortiment/status','/api/agent/sortiment/chat','/api/agent/sortiment/import','/api/notifications/test-mail','/api/staff/list',
  '/api/staff/mine-status','/api/staff/mine','/api/staff/save-self','/api/staff/export','/api/banner-photo/generate','/api/legal/itrk','/api/search','/api/unknown'];
 for(const path of routes){
  const h=harness();
  const {res,logs}=await run(h,KITCHEN+path,{method:'POST',headers:{authorization:'Bearer jwt-u-owner','content-type':'application/json'},body:JSON.stringify({tenantId:TENANT_A})});
  assert.equal(res.status,404,path);
  assert.deepEqual(h.calls,[],`${path} reached ${JSON.stringify(h.calls)}`);
  assert.deepEqual(h.assets,[],path);
  assert.ok(logs.some(l=>/"event":"api_request"/.test(l)&&/"status":404/.test(l)),`${path} not logged`);
  // A kitchen session opens none of them either.
  const k=harness();
  assert.equal((await run(k,KITCHEN+path,{method:'POST',headers:{authorization:'Bearer jwt-u-kitchen','content-type':'application/json'},body:JSON.stringify({tenantId:TENANT_A})})).res.status,404,`${path} (kitchen)`);
  assert.deepEqual(k.calls,[],`${path} (kitchen) reached ${JSON.stringify(k.calls)}`);
 }
});

test('kitchen host: the public configuration is served',async()=>{
 const h=harness();
 const {res,text}=await run(h,KITCHEN+'/api/config');
 assert.equal(res.status,200);
 assert.deepEqual(JSON.parse(text),{supabaseUrl:'https://supabase.mock',supabaseAnonKey:'anon-mock'});
});

test('kitchen host: the receipt kick runs for a kitchen session only; owner, cashier and strangers are refused on this host',async()=>{
 for(const token of ['jwt-u-owner','jwt-u-cashier','jwt-u-customer']){
  const h=harness();
  const {res}=await run(h,KITCHEN+'/api/hellocash/receipts/run',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({tenantId:TENANT_A,source:'admin_ui'})});
  assert.equal(res.status,403,token);
  assert.deepEqual(h.calls.map(c=>c.path),['/rest/v1/rpc/get_tenant_access_v1'],token);
 }
 const h=harness();
 const {res}=await run(h,KITCHEN+'/api/hellocash/receipts/run',{method:'POST',headers:{authorization:'Bearer jwt-u-kitchen','content-type':'application/json'},body:JSON.stringify({tenantId:TENANT_A,source:'admin_ui'})});
 assert.notEqual(res.status,403);assert.notEqual(res.status,404);
 // The host gate, then the route's own gate (RECEIPT_RUNNERS) on the unread body.
 assert.deepEqual(h.calls.slice(0,2).map(c=>c.path),['/rest/v1/rpc/get_tenant_access_v1','/rest/v1/rpc/get_tenant_access_v1']);
 const noToken=harness();
 assert.equal((await run(noToken,KITCHEN+'/api/hellocash/receipts/run',{method:'POST',body:'{}'})).res.status,401);
});

test('kitchen host: the receipt print URL (Bestellungen, "Bon drucken") is created for a kitchen session only',async()=>{
 const ORDER='cccccccc-0000-4000-8000-00000000000c';
 const post=(h,headers)=>run(h,KITCHEN+'/api/hellocash/receipts/print',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify({tenantId:TENANT_A,orderId:ORDER,source:'admin_ui'})});
 for(const token of ['jwt-u-owner','jwt-u-cashier','jwt-u-customer']){
  const h=harness();
  const {res}=await post(h,{authorization:`Bearer ${token}`});
  assert.equal(res.status,403,token);
  assert.deepEqual(h.calls.map(c=>c.path),['/rest/v1/rpc/get_tenant_access_v1'],token);
 }
 const noToken=harness();
 assert.equal((await post(noToken,{})).res.status,401);
 assert.deepEqual(noToken.calls,[]);
 const h=harness();
 const {res}=await post(h,{authorization:'Bearer jwt-u-kitchen'});
 assert.notEqual(res.status,403);assert.notEqual(res.status,404);
 // The host gate, then the route's own gate (RECEIPT_RUNNERS), then the booked receipt of the order under the kitchen's own token.
 assert.deepEqual(h.calls.slice(0,2).map(c=>c.path),['/rest/v1/rpc/get_tenant_access_v1','/rest/v1/rpc/get_tenant_access_v1']);
 assert.equal(h.calls[2]?.path,'/rest/v1/rpc/order_receipt_v1');
 assert.equal(h.calls[2].headers.authorization,'Bearer jwt-u-kitchen');
});

// A print-file token as the Worker signs it (HMAC-SHA256 over tenant.order.externalId.exp with the service-role key).
async function printToken(key,{tenant=TENANT_A,order='cccccccc-0000-4000-8000-00000000000c',externalId='4711',exp=Math.floor(Date.now()/1000)+120}={}){
 const payload=`${tenant}.${order}.${externalId}.${exp}`;
 const k=await crypto.subtle.importKey('raw',new TextEncoder().encode(key),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const sig=Buffer.from(await crypto.subtle.sign('HMAC',k,new TextEncoder().encode(payload))).toString('base64url');
 return `${payload}.${sig}`;
}

test('kitchen host: the receipt HTML for PassPRNT needs its valid short-lived token, nothing else; without it nothing is read',async()=>{
 const get=(h,t)=>run(h,KITCHEN+'/api/hellocash/receipts/print-file'+(t===undefined?'':`?t=${encodeURIComponent(t)}`));
 for(const t of [undefined,'',await printToken('other-key'),await printToken('service-mock',{exp:Math.floor(Date.now()/1000)-1}),'jwt-u-kitchen']){
  const h=harness();
  const {res,text}=await get(h,t);
  assert.equal(res.status,401,String(t).slice(0,20));
  assert.equal(JSON.parse(text).code,'print_token_invalid');
  assert.deepEqual(h.calls,[],String(t).slice(0,20));
 }
 // A valid token passes the host and reaches the handler (here: HelloCash is not connected in the mock, so 409).
 const h=harness();
 const {res}=await get(h,await printToken('service-mock'));
 assert.notEqual(res.status,401);assert.notEqual(res.status,404);
 assert.ok(h.calls.length>0,'the handler did not run');
});

test('sign-in: a kitchen account gets its session; the attempt was counted per address and e-mail first, nothing personal logged',async()=>{
 const h=harness();
 const {res,text,logs}=await login(h,'  Kueche@Example.test ');
 assert.equal(res.status,200);
 assert.deepEqual(JSON.parse(text),{accessToken:'jwt-u-kitchen',refreshToken:'refresh-u-kitchen'});
 assert.equal(res.headers.get('cache-control'),'no-store');
 assert.equal(h.calls[0].path,'/rest/v1/rpc/consume_kitchen_login_limit_v1');
 assert.deepEqual(h.calls[0].body,{p_client_ip:'198.51.100.7',p_email:'kueche@example.test'});
 assert.equal(h.calls[1].path,'/auth/v1/token');
 assert.equal(h.calls[1].search,'?grant_type=password');
 assert.equal(h.calls[1].headers.apikey,'anon-mock');
 assert.ok(!h.calls.some(c=>c.path==='/auth/v1/logout'));
 const all=logs.join('\n');
 for(const secret of [PASSWORD,'kueche@example','Kueche@','198.51.100.7','jwt-u-kitchen','refresh-u-kitchen'])assert.ok(!all.includes(secret),`log contains ${secret}`);
 assert.ok(logs.some(l=>/"route":"\/api\/kitchen\/login"/.test(l)));
});

test('sign-in: owner, cashier, an account with kitchen in one business but owner in another, and a customer are refused; the new session is revoked',async()=>{
 for(const email of ['chef@example.test','kasse@example.test','beides@example.test','kunde@example.test']){
  const h=harness();
  const {res,text}=await login(h,email);
  assert.equal(res.status,403,email);
  assert.equal(JSON.parse(text).error,model.KITCHEN_LOGIN_TEXTS.refused);
  assert.ok(!/jwt-|refresh-/.test(text),`${email}: token in the refusal`);
  const logout=h.calls.find(c=>c.path==='/auth/v1/logout');
  assert.ok(logout,`${email}: session not revoked`);
  assert.equal(logout.headers.authorization,`Bearer jwt-${ACCOUNTS[email].id}`);
 }
});

test('sign-in: wrong password is 401 with one message for unknown and known addresses',async()=>{
 for(const [email,password] of [['kueche@example.test','falsch'],['niemand@example.test',PASSWORD]]){
  const h=harness();
  const {res,text}=await login(h,email,password);
  assert.equal(res.status,401);
  assert.equal(JSON.parse(text).error,model.KITCHEN_LOGIN_TEXTS.wrongCredentials);
 }
});

test('sign-in: a locked address or network gets 429 with the wait; the password never reaches Supabase Auth',async()=>{
 const h=harness({limiter:()=>({allowed:false,retryAfterSeconds:600})});
 const {res,text}=await login(h,'kueche@example.test');
 assert.equal(res.status,429);
 assert.equal(res.headers.get('retry-after'),'600');
 const body=JSON.parse(text);
 assert.equal(body.retryAfterSeconds,600);
 assert.equal(body.error,'Zu viele Anmeldeversuche. Die Anmeldung ist für 10 Minuten gesperrt.');
 assert.deepEqual(h.calls.map(c=>c.path),['/rest/v1/rpc/consume_kitchen_login_limit_v1']);
});

test('sign-in: lockout after repeated failures (limiter counts every attempt, refuses the sixth for one address)',async()=>{
 const counts=new Map();
 const h=harness({limiter:({p_email})=>{const n=(counts.get(p_email)??0)+1;counts.set(p_email,n);return n>5?{allowed:false,retryAfterSeconds:840}:{allowed:true,retryAfterSeconds:0}}});
 const statuses=[];
 for(let i=0;i<6;i++)statuses.push((await login(h,'kueche@example.test','falsch'+i)).res.status);
 assert.deepEqual(statuses,[401,401,401,401,401,429]);
 // Even the right password waits until the lockout is over.
 assert.equal((await login(h,'kueche@example.test')).res.status,429);
 assert.equal(h.calls.filter(c=>c.path==='/auth/v1/token').length,5);
});

test('sign-in: the limiter fails closed; Supabase Auth\'s own limit and outages are passed on without a session',async()=>{
 let h=harness({limiter:()=>new Response('{}',{status:500})});
 let r=await login(h,'kueche@example.test');
 assert.equal(r.res.status,503);
 assert.ok(!h.calls.some(c=>c.path==='/auth/v1/token'),'password sent without the limiter');
 h=harness({limiter:()=>({})});
 assert.equal((await login(h,'kueche@example.test')).res.status,503);
 h=harness({auth:()=>new Response('{"code":"over_request_rate_limit"}',{status:429})});
 r=await login(h,'kueche@example.test');
 assert.equal(r.res.status,429);
 h=harness({auth:()=>new Response('{}',{status:500})});
 assert.equal((await login(h,'kueche@example.test')).res.status,502);
 h=harness({rolesFail:true});
 r=await login(h,'kueche@example.test');
 assert.equal(r.res.status,503);
 assert.ok(h.calls.some(c=>c.path==='/auth/v1/logout'),'session kept although its roles could not be read');
});

test('sign-in: invalid input is 400 and counts nothing; GET does not exist',async()=>{
 for(const body of [{},{email:'kueche@example.test'},{email:'kein-at',password:'x'},{email:'a@b',password:'x'.repeat(257)},{email:'x'.repeat(250)+'@b.de',password:'x'}]){
  const h=harness();
  const {res}=await run(h,KITCHEN+'/api/kitchen/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal(res.status,400,JSON.stringify(body).slice(0,40));
  assert.deepEqual(h.calls,[]);
 }
 const h=harness();
 assert.equal((await run(h,KITCHEN+'/api/kitchen/login')).res.status,404);
});

test('admin host unchanged: pages go to the assets as before, the kitchen sign-in does not exist there, admin routes still run',async()=>{
 let h=harness();
 await run(h,ADMIN+'/');await run(h,ADMIN+'/plattform');await run(h,ADMIN+'/ocr/worker.min.js');
 assert.deepEqual(h.assets,['/','/plattform','/ocr/worker.min.js']);
 // The kitchen entry's page paths open the admin page there, as any unknown path did before.
 h=harness();
 for(const path of ['/kueche','/kueche.html','/kueche/'])await run(h,ADMIN+path);
 assert.deepEqual(h.assets,['/','/','/']);
 h=harness();
 const {res}=await run(h,ADMIN+'/api/kitchen/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'kueche@example.test',password:PASSWORD})});
 assert.ok(!h.calls.some(c=>c.path==='/auth/v1/token'||c.path.includes('kitchen_login')),'kitchen sign-in ran on the admin host');
 // Unknown there, like any unknown /api path before: the asset server answers.
 assert.deepEqual(h.assets,['/api/kitchen/login']);
 assert.ok(!/jwt-/.test(await res.text()));
 h=harness();
 const owner=await run(h,ADMIN+'/api/hellocash/receipts/run',{method:'POST',headers:{authorization:'Bearer jwt-u-owner','content-type':'application/json'},body:JSON.stringify({tenantId:TENANT_A,source:'admin_ui'})});
 assert.notEqual(owner.res.status,403,'admin route refused an owner on the admin host');
 // Without KITCHEN_HOSTS no host is the kitchen host.
 h=harness();delete h.env.KITCHEN_HOSTS;
 await run(h,KITCHEN+'/plattform');
 assert.deepEqual(h.assets,['/plattform']);
});

test('host match: exact host names from KITCHEN_HOSTS, case-insensitive; no suffix or prefix tricks',()=>{
 const env={KITCHEN_HOSTS:' kueche.koefteman.example , test-kueche.koefteman.example '};
 assert.equal(host.isKitchenHost(env,new URL('https://KUECHE.koefteman.example/')),true);
 assert.equal(host.isKitchenHost(env,new URL('https://test-kueche.koefteman.example/')),true);
 for(const h of ['admin.koefteman.example','kueche.koefteman.example.evil.test','x.kueche.koefteman.example','koefteman.de'])
  assert.equal(host.isKitchenHost(env,new URL(`https://${h}/`)),false,h);
 assert.equal(host.isKitchenHost({},new URL('https://kueche.koefteman.example/')),false);
 assert.equal(host.isKitchenHost({KITCHEN_HOSTS:''},new URL('https://kueche.koefteman.example/')),false);
});

test('role gate model: kitchen in every business, at least one',()=>{
 assert.equal(model.kitchenOnly(['kitchen']),true);
 assert.equal(model.kitchenOnly(['kitchen','kitchen']),true);
 assert.equal(model.kitchenOnly([]),false);
 for(const role of ['owner','admin','staff','cashier','driver',null])assert.equal(model.kitchenOnly(['kitchen',role]),false,String(role));
});

test('sign-in messages of the kitchen page',()=>{
 assert.equal(model.kitchenLoginMessage(429,{retryAfterSeconds:61}),'Zu viele Anmeldeversuche. Die Anmeldung ist für 2 Minuten gesperrt.');
 assert.equal(model.kitchenLoginMessage(429,{retryAfterSeconds:30}),'Zu viele Anmeldeversuche. Die Anmeldung ist für 1 Minute gesperrt.');
 assert.equal(model.kitchenLoginMessage(429,null),'Zu viele Anmeldeversuche. Die Anmeldung ist für 1 Minute gesperrt.');
 assert.equal(model.kitchenLoginMessage(401,null),model.KITCHEN_LOGIN_TEXTS.wrongCredentials);
 assert.equal(model.kitchenLoginMessage(403,null),model.KITCHEN_LOGIN_TEXTS.refused);
 assert.equal(model.kitchenLoginMessage(400,null),model.KITCHEN_LOGIN_TEXTS.invalid);
 assert.equal(model.kitchenLoginMessage(503,null),model.KITCHEN_LOGIN_TEXTS.unavailable);
});

test('config: kueche host in production, test-kueche on staging, admin not a kitchen host; every page path runs the Worker first',()=>{
 const text=readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8').replace(/^\s*\/\/.*$/gm,'');
 const config=JSON.parse(text);
 assert.equal(config.vars.KITCHEN_HOSTS,'kueche.koefteman.example');
 assert.equal(config.env.staging.vars.KITCHEN_HOSTS,'test-kueche.koefteman.example');
 for(const hosts of [config.vars.KITCHEN_HOSTS,config.env.staging.vars.KITCHEN_HOSTS])assert.ok(!/admin/.test(hosts));
 assert.equal(config.assets.run_worker_first,true);
 assert.equal(config.assets.not_found_handling,'single-page-application');
 assert.equal(config.workers_dev,false);
 assert.equal(config.routes,undefined);
});

test('kitchen page (vite build output): dist/kueche.html is the kitchen page, and the kitchen app it starts bundles the kitchen tabs (with the Theke) but never the admin app, its shell or the staff form',{timeout:600000},async()=>{
 const {build}=await import('vite');
 const root=fileURLToPath(new URL('..',import.meta.url));
 const result=await build({root,logLevel:'silent',build:{write:false}});
 const output=(Array.isArray(result)?result:[result]).flatMap(r=>r.output);
 const file=name=>output.find(o=>o.fileName===name);
 const page=file('kueche.html');
 assert.ok(page,'dist/kueche.html missing');
 const doc=new JSDOM(String(page.source)).window.document;
 assert.equal(doc.documentElement.dataset.app,'kitchen');
 // main.tsx is shared by index.html and kueche.html (and React with kundendisplay.html), so Rollup may emit it as a shared
 // (non-entry) chunk and the page may load more than one module script (the shared chunk first): follow all of them.
 const scripts=[...doc.querySelectorAll('script[type="module"]')].map(s=>file(s.getAttribute('src').replace(/^\//,'')));
 assert.ok(scripts.length&&scripts.every(s=>s?.type==='chunk'),'kueche.html does not load a JS chunk');
 const closure=(name,seen)=>{if(!seen.has(name)){seen.add(name);for(const next of file(name).imports)closure(next,seen)}return seen};
 const modules=names=>[...names].flatMap(name=>file(name).moduleIds.map(id=>id.split('?')[0].replace(/\\/g,'/')));
 const loaded=scripts.reduce((seen,s)=>closure(s.fileName,seen),new Set());
 const lazy=[...loaded].flatMap(name=>file(name).dynamicImports).map(file);
 const kitchenApp=lazy.find(c=>c.facadeModuleId?.endsWith('/src/KitchenApp.tsx'));
 assert.ok(kitchenApp,'the entry does not load KitchenApp');
 assert.ok(lazy.some(c=>c.facadeModuleId?.endsWith('/src/App.tsx')),'the entry does not load App for the admin page');
 const kitchenModules=modules(closure(kitchenApp.fileName,new Set(loaded)));
 assert.ok(kitchenModules.some(id=>id.endsWith('/src/Operations.tsx')),'the kitchen board is not bundled');
 assert.ok(kitchenModules.some(id=>id.endsWith('/src/Overview.tsx')),'the Übersicht is not bundled');
 assert.ok(kitchenModules.some(id=>id.endsWith('/src/Counter.tsx')),'the Theke is not bundled');
 for(const forbidden of ['App.tsx','AdminShell.tsx','MyStaffForm.tsx','SettingsPage.tsx','PlatformConsole.tsx','useKitchenAgent.ts'])
  assert.ok(!kitchenModules.some(id=>id.endsWith('/src/'+forbidden)),`the kitchen app bundles ${forbidden}`);
});
