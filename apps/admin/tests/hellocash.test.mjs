// HelloCash in the admin Worker (docs/HELLOCASH.md): owners and admins connect the cash register's API token (checked
// with GET /company and read-scope probes, stored only through the service-role RPC), import the catalog read-only,
// link, create or unlink articles one by one or all at once (bulk link, bulk create) and run the outbox; the cron runs
// it for every restaurant and reconciles each catalog. The token never reaches a response or a log line. Mocked
// Supabase and mocked HelloCash (myhellocash.com); no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;
const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',PRODUCT='bbbbbbbb-0000-4000-8000-00000000000b',CATEGORY='cccccccc-0000-4000-8000-00000000000c';
const TOKEN='eyJhbGciOiJIUzI1NiJ9.eyJzY29wZXMiOltdfQ.hellocash-secret-token';
const env={PAYMENT_MODE:'live',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon',SUPABASE_SERVICE_ROLE_KEY:'service',ASSETS:{fetch:()=>new Response('asset')}};
const ok=(v,status=200,headers={})=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json',...headers}});
const pg=(code,status=400)=>ok({code,message:'db detail with owner@example.invalid'},status);
const ARTICLE={id:101,name:'Köfte im Brot',short_name:'',code:'K1',ean_code:'',unit:'',tax_rate:19,net_selling_price:8.32,gross_selling_price:9.9,purchase_price:0,
 status:'active',sort:1,category_id:7,take_away_price_differs:true,take_away_net_selling_price:7.94,take_away_gross_selling_price:8.5,take_away_tax_rate:7,
 updated_at:'2026-10-20T08:00:00Z'};
const page=data=>ok({data,pagination:{total:data.length,limit:250,offset:0,has_more:false}});
const COMPANY={data:{id:4711,name:'Köfteman GmbH',email:'shop@example.invalid',country_code:'DE',currency:'EUR'}};
const CONNECTED={external_account_id:'4711',status:'connected',configuration:{test_mode:true,company_name:'Köfteman GmbH',verified_at:'2026-10-20T08:00:00Z',missing_scopes:[]},last_error:null};

const CALM={tokenRejected:false,failedJobs:0,heldJobs:0,deviations:0};
const SYNC={linked:1,deviations:0,failed:0,pending:0,inSync:1,products:2,categories:1,unlinkedProducts:1,unlinkedCategories:0,openJobs:0,failedJobs:0,heldJobs:0,
 lastPushAt:'2026-10-20T08:00:00Z',reconcile:{at:'2026-10-20T09:00:00Z',articles:2,linked:1,missing:0,deviations:0,drift:0,checked:0}};

function harness({role='owner',integration=CONNECTED,rpc={},hellocash={},token=TOKEN,attention=CALM,sync=SYNC}={}){
 const calls=[];
 const defaults={
  hellocash_token_v1:()=>ok(token?{token,companyId:'4711',testMode:true}:null),
  save_hellocash_connection_v1:()=>ok({provider:'hellocash',status:'connected',connected:true,testMode:true}),
  clear_hellocash_connection_v1:()=>ok({status:'not_connected'}),
  save_tenant_integration_v1:()=>ok({status:'connected'}),
  store_integration_remote_items_v1:()=>ok({counts:{article:1}}),
  hellocash_catalog_state_v1:()=>ok({products:[{id:PRODUCT,name:'Köfte im Brot',sku:'k1',ean:null,grossCents:850,taxRate:7,categoryId:CATEGORY,isAvailable:true},
   {id:'dddddddd-0000-4000-8000-00000000000d',name:'Ayran',sku:null,ean:null,grossCents:250,taxRate:19,categoryId:null,isAvailable:true}],
   categories:[{id:CATEGORY,name:'Köfte',isActive:true}],productMappings:[],categoryMappings:[],
   remote:[{type:'article',id:'101',data:{name:'Köfte Brot',code:'K1',ean:'',grossCents:990,taxRate:19,status:'active'}},
    {type:'article',id:'102',data:{name:'Kaffee',code:'',ean:'',grossCents:250,taxRate:19,status:'active'}},
    {type:'category',id:'7',data:{name:'köfte',status:'active'}},{type:'tax_rate',id:'1',data:{taxRate:19,status:'active'}}],importedAt:'2026-10-20T09:00:00Z'}),
  link_hellocash_article_v1:c=>ok({productId:c.args.p_product_id,externalId:c.args.p_external_id,syncStatus:c.args.p_direction==='push'?'pending':'synced'}),
  unlink_hellocash_article_v1:()=>ok({productId:PRODUCT,externalId:null}),
  link_hellocash_category_v1:c=>ok({categoryId:c.args.p_category_id,externalId:c.args.p_external_id}),
  hellocash_article_job_context_v1:()=>ok({product:{id:PRODUCT,name:'Köfte im Brot',grossCents:850,taxRate:'7.00',categoryId:CATEGORY,sku:'K1',ean:null},
   category:{id:CATEGORY,name:'Köfte'},categoryExternalId:'7',mapping:null}),
  record_hellocash_category_v1:c=>ok(c.args.p_external_id),
  record_hellocash_article_sync_v1:()=>ok(true),
  record_hellocash_token_rejected_v1:()=>ok(null),
  claim_integration_jobs_v1:()=>ok([]),
  get_platform_receipt_gate_v1:()=>ok('off'),
  finish_integration_job_v1:c=>ok(c.args.p_outcome==='succeeded'||c.args.p_outcome==='skipped'?'succeeded':'pending'),
  hellocash_mappings_due_v1:()=>ok([]),
  hellocash_reconcile_due_v1:()=>ok([]),
  hellocash_reconcile_state_v1:()=>ok([]),
  record_hellocash_reconcile_v1:()=>ok({recorded:true,missingMarked:0,queued:0}),
  record_hellocash_reconcile_attempt_v1:()=>ok(true),
  start_hellocash_batch_v1:c=>ok({batchId:'batch-1',kind:c.args.p_kind,categories:0,products:c.args.p_links.length,linkedCategories:c.args.p_category_links.length,ignored:0}),
  hellocash_category_job_context_v1:()=>ok({category:{id:CATEGORY,name:'Köfte'},externalId:null}),
 };
 const hcDefaults={
  'GET /api/v2/company':()=>ok(COMPANY),
  'GET /api/v2/articles':()=>page([ARTICLE]),
  'GET /api/v2/article-categories':()=>page([{id:7,name:'Köfte',status:'active',sort:1}]),
  'GET /api/v2/tax-rates':()=>page([{id:1,tax_rate:19,is_custom:false,is_default:true,status:'active',sort:1},{id:2,tax_rate:7,is_custom:false,is_default:false,status:'active',sort:2}]),
  'GET /api/v2/articles/101':()=>ok({data:ARTICLE}),
  'PUT /api/v2/articles/101':c=>ok({data:{...ARTICLE,...JSON.parse(c.body),updated_at:'2026-10-20T12:00:00Z'}}),
  'POST /api/v2/articles':c=>ok({data:{...ARTICLE,id:150,...JSON.parse(c.body),updated_at:'2026-10-20T12:00:00Z'}},201),
  'POST /api/v2/article-categories':c=>ok({data:{id:30,name:JSON.parse(c.body).name,status:'active',sort:9}},201),
 };
 let row=integration;
 const fetch=async(input,init={})=>{
  const url=new URL(String(input)),call={url,host:url.host,path:url.pathname,method:init.method??'GET',headers:init.headers??{},body:init.body};calls.push(call);
  if(url.host==='supabase.mock'){
   if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1')return ok({tenantId:TENANT,userId:'user-1',role,tenantActive:true});
   if(url.pathname==='/rest/v1/tenant_integrations')return ok(row?[row]:[]);
   if(url.pathname==='/rest/v1/rpc/hellocash_attention_v1'){
    assert.equal(init.headers.authorization,'Bearer jwt','the alarm is read under the caller\'s role');
    assert.deepEqual(JSON.parse(init.body),{p_tenant_id:TENANT});
    return ok(attention);
   }
   if(url.pathname==='/rest/v1/rpc/hellocash_sync_status_v1'){
    assert.equal(init.headers.authorization,'Bearer jwt','the sync status is read under the caller\'s role');
    return ok(sync);
   }
   call.rpc=url.pathname.split('/').pop();call.args=JSON.parse(init.body);
   assert.equal(init.headers.authorization,'Bearer service','writes go through the service role');
   if(call.rpc==='save_hellocash_connection_v1'||call.rpc==='save_tenant_integration_v1')row={...CONNECTED,...(call.args.p_status==='error'?{status:'error',last_error:'token_invalid'}:{})};
   const handler=rpc[call.rpc]??defaults[call.rpc];
   if(!handler)throw Error('unexpected rpc '+call.rpc);
   return handler(call);
  }
  assert.equal(url.host,'myhellocash.com','only HelloCash besides Supabase');
  const key=`${call.method} ${url.pathname}`;call.hc=key;
  const handler=hellocash[key]??hcDefaults[key];
  if(!handler)throw Error('unexpected HelloCash request '+key);
  return handler(call);
 };
 return {calls,fetch,rpcs:name=>calls.filter(c=>c.rpc===name).map(c=>c.args),hc:()=>calls.filter(c=>c.hc).map(c=>c.hc+(c.url.search?c.url.search:'')),
  hcCalls:()=>calls.filter(c=>c.hc)};
}
async function capture(h,fn){
 const prev=globalThis.fetch,logs=[],keep={log:console.log,warn:console.warn,error:console.error};
 globalThis.fetch=h.fetch;for(const level of ['log','warn','error'])console[level]=(...a)=>logs.push(a.map(String).join(' '));
 try{return {result:await fn(),logs}}finally{globalThis.fetch=prev;Object.assign(console,keep)}
}
async function send(h,path,body={}){
 const {result,logs}=await capture(h,async()=>{
  const response=await worker.fetch(new Request(`https://admin.example${path}`,{method:'POST',headers:{authorization:'Bearer jwt','content-type':'application/json'},
   body:JSON.stringify({tenantId:TENANT,source:'admin_ui',...body})}),env);
  return {status:response.status,text:await response.text(),headers:response.headers};
 });
 assert.doesNotMatch(result.text,/hellocash-secret-token/,'the token is never returned');
 assert.doesNotMatch(logs.join('\n'),/hellocash-secret-token|example\.invalid/,'neither the token nor a provider or database body is logged');
 for(const c of h.hcCalls())assert.equal(c.headers.authorization,`Bearer ${TOKEN}`,'HelloCash gets the tenant token as Bearer');
 return {status:result.status,body:JSON.parse(result.text),headers:result.headers,logs};
}
const ROUTES=['status','connect','check','disconnect','catalog','import','link','create','unlink','category','sync','bulk'].map(r=>'/api/hellocash/'+r);

test('only owners and admins reach any HelloCash route; nothing reaches HelloCash or an RPC otherwise',async()=>{
 for(const role of ['staff','cashier','kitchen','driver',null])for(const route of ROUTES){
  const h=harness({role});
  const r=await send(h,route,{token:TOKEN,productId:PRODUCT,externalId:'101',direction:'push',categoryId:CATEGORY,kind:'create'});
  assert.equal(r.status,403,`${role} ${route}`);
  assert.equal(h.calls.filter(c=>c.rpc||c.hc).length,0,`${role} ${route}`);
 }
 for(const role of ['owner','admin'])assert.equal((await send(harness({role}),'/api/hellocash/status')).status,200,role);
});

test('connect: GET /company and the read-scope probes with the pasted token, then the audited service-role save; the answer has no token',async()=>{
 const h=harness({integration:null,hellocash:{'GET /api/v2/tax-rates':()=>ok({error:{code:'forbidden',message:'no scope'}},403)}});
 const r=await send(h,'/api/hellocash/connect',{token:`  ${TOKEN} `});
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.deepEqual(h.hc(),['GET /api/v2/company','GET /api/v2/articles?limit=1','GET /api/v2/article-categories?limit=1','GET /api/v2/tax-rates?limit=1']);
 assert.deepEqual(h.rpcs('save_hellocash_connection_v1'),[{p_actor_user_id:'user-1',p_tenant_id:TENANT,p_token:TOKEN,p_company_id:'4711',
  p_company_name:'Köfteman GmbH',p_test_mode:null,p_missing_scopes:['tax_rates:read'],p_source:'admin_ui'}]);
 assert.deepEqual([r.body.connected,r.body.companyId,r.body.testMode,r.body.verified],[true,'4711',true,true]);
 const live=harness({integration:null});
 await send(live,'/api/hellocash/connect',{token:TOKEN,testMode:false});
 assert.equal(live.rpcs('save_hellocash_connection_v1')[0].p_test_mode,false);
});

test('connect: malformed input, a rejected token, an outage or a company of another restaurant save nothing',async()=>{
 for(const body of [{token:'short'},{token:'has spaces in the middle of the token value'},{},{token:TOKEN,testMode:'yes'}]){
  const h=harness({integration:null});
  assert.equal((await send(h,'/api/hellocash/connect',body)).status,400,JSON.stringify(body));
  assert.equal(h.calls.filter(c=>c.hc||c.rpc).length,0);
 }
 const cases=[
  [{'GET /api/v2/company':()=>ok({error:{code:'unauthorized',message:'bad'}},401)},400,'invalid_token'],
  [{'GET /api/v2/company':()=>ok({error:{code:'forbidden',message:'not in plan'}},403)},400,'forbidden'],
  [{'GET /api/v2/company':()=>ok({error:{code:'internal_error'}},500)},502,undefined],
  [{'GET /api/v2/company':()=>ok({error:{code:'rate_limited'}},429,{'retry-after':'9'})},429,'rate_limited'],
 ];
 for(const [hellocash,status,code] of cases){
  const h=harness({integration:null,hellocash});
  const r=await send(h,'/api/hellocash/connect',{token:TOKEN});
  assert.equal(r.status,status,JSON.stringify(r.body));
  assert.equal(r.body.code,code);
  assert.equal(h.rpcs('save_hellocash_connection_v1').length,0);
  if(status===429)assert.equal(r.headers.get('retry-after'),'9');
 }
 const taken=harness({integration:null,rpc:{save_hellocash_connection_v1:()=>pg('23505',409)}});
 const r=await send(taken,'/api/hellocash/connect',{token:TOKEN});
 assert.deepEqual([r.status,r.body.code],[409,'already_connected']);
});

test('status and disconnect: no HelloCash call for status; what needs a human and the sync status come along; disconnect goes through the audited RPC',async()=>{
 let h=harness();
 const r=await send(h,'/api/hellocash/status');
 assert.deepEqual(r.body,{status:'connected',connected:true,companyId:'4711',companyName:'Köfteman GmbH',testMode:true,verifiedAt:'2026-10-20T08:00:00Z',missingScopes:[],lastError:null,
  attention:CALM,sync:SYNC,background:false,receiptsEnabled:false,receiptGate:'off'});
 // Receipts: the restaurant's switch and what the platform lets through, the stricter of the database gate
 // (get_platform_receipt_gate_v1) and HELLOCASH_RECEIPTS (off unless test or live); off when the gate cannot be read.
 for(const [stored,value,gate] of [['test','test','test'],['live','live','live'],['live','test','test'],['test','live','test'],['off','live','off'],['live','on','off'],[null,'live','off']]){
  const rpc={get_platform_receipt_gate_v1:()=>stored===null?ok({message:'down'},500):ok(stored)};
  const s=await capture(harness({rpc}),()=>worker.fetch(new Request('https://admin.example/api/hellocash/status',{method:'POST',headers:{authorization:'Bearer jwt'},
   body:JSON.stringify({tenantId:TENANT,source:'admin_ui'})}),{...env,HELLOCASH_RECEIPTS:value}).then(res=>res.json()));
  assert.equal(s.result.receiptGate,gate,`${stored}/${value}`);
 }
 const background=await capture(harness(),()=>worker.fetch(new Request('https://admin.example/api/hellocash/status',{method:'POST',headers:{authorization:'Bearer jwt'},
  body:JSON.stringify({tenantId:TENANT,source:'admin_ui'})}),{...env,INTEGRATION_SYNC_ENABLED:'true'}).then(res=>res.json()));
 assert.equal(background.result.background,true,'the page says whether the scheduled run keeps going without it');
 const alarm={tokenRejected:false,failedJobs:2,heldJobs:1,deviations:1};
 assert.deepEqual((await send(harness({attention:alarm}),'/api/hellocash/status')).body.attention,alarm);
 assert.deepEqual((await send(harness({attention:alarm}),'/api/hellocash/disconnect')).body.attention,alarm);
 assert.equal(h.hcCalls().length,0);
 assert.deepEqual((await send(harness({integration:null}),'/api/hellocash/status')).body.status,'not_connected');
 h=harness();
 assert.equal((await send(h,'/api/hellocash/disconnect')).status,200);
 assert.deepEqual(h.rpcs('clear_hellocash_connection_v1'),[{p_actor_user_id:'user-1',p_tenant_id:TENANT,p_source:'admin_ui'}]);
});

test('check: tests the stored token again (also a rejected one) and records connected or token_invalid',async()=>{
 let h=harness();
 let r=await send(h,'/api/hellocash/check');
 assert.equal(r.status,200);
 assert.deepEqual(h.rpcs('hellocash_token_v1'),[{p_tenant_id:TENANT,p_include_rejected:true}]);
 const saved=h.rpcs('save_tenant_integration_v1')[0];
 assert.deepEqual([saved.p_provider,saved.p_status,saved.p_external_account_id,saved.p_configuration.test_mode,saved.p_configuration.company_name],['hellocash','connected',null,true,'Köfteman GmbH']);
 h=harness({hellocash:{'GET /api/v2/company':()=>ok({error:{code:'unauthorized'}},401)}});
 r=await send(h,'/api/hellocash/check');
 assert.deepEqual([r.status,r.body.code],[400,'invalid_token']);
 assert.deepEqual([h.rpcs('save_tenant_integration_v1')[0].p_status,h.rpcs('save_tenant_integration_v1')[0].p_last_error],['error','token_invalid']);
 h=harness({hellocash:{'GET /api/v2/company':()=>ok({data:{...COMPANY.data,id:9999}})}});
 assert.deepEqual((await send(h,'/api/hellocash/check')).body.code,'company_changed');
 assert.equal(h.rpcs('save_tenant_integration_v1').length,0);
 assert.equal((await send(harness({integration:null}),'/api/hellocash/check')).status,409);
});

test('import: reads articles, categories and tax rates (read only), stores the snapshot, answers with proposals',async()=>{
 const h=harness();
 const r=await send(h,'/api/hellocash/import');
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.deepEqual(h.hc(),['GET /api/v2/articles?status=all&limit=250&offset=0','GET /api/v2/article-categories?status=all&limit=250&offset=0','GET /api/v2/tax-rates?status=all&limit=250&offset=0']);
 assert.ok(!h.hcCalls().some(c=>c.method!=='GET'),'the import writes nothing to HelloCash');
 const items=h.rpcs('store_integration_remote_items_v1')[0].p_items;
 assert.deepEqual(items[0],{type:'article',id:'101',data:{name:'Köfte im Brot',code:'K1',ean:'',grossCents:990,taxRate:19,status:'active'}});
 assert.deepEqual(items.map(i=>i.type),['article','category','tax_rate','tax_rate']);
 assert.deepEqual(r.body.imported,{articles:1,categories:1,taxRates:2});
 const missing=harness({hellocash:{'GET /api/v2/tax-rates':()=>ok({error:{code:'forbidden'}},403)}});
 assert.equal((await send(missing,'/api/hellocash/import')).status,200,'tax rates are optional');
 const denied=harness({hellocash:{'GET /api/v2/articles':()=>ok({error:{code:'forbidden'}},403)}});
 const d=await send(denied,'/api/hellocash/import');
 assert.deepEqual([d.status,d.body.scope],[400,'articles:read']);
 assert.equal(denied.rpcs('store_integration_remote_items_v1').length,0);
 const off=harness({token:null});
 assert.deepEqual([(await send(off,'/api/hellocash/import')).status,off.hcCalls().length],[409,0]);
});

test('catalog: proposals by article number, linked categories by name, articles that stay at the counter, missing tax rates',async()=>{
 const h=harness();
 const r=await send(h,'/api/hellocash/catalog');
 assert.equal(h.hcCalls().length,0,'the matching screen does not ask HelloCash');
 const [koefte,ayran]=r.body.products;
 assert.deepEqual([koefte.match.status,koefte.match.externalId,koefte.match.reason],['proposal','101','sku']);
 assert.equal(ayran.match.status,'none');
 assert.deepEqual([r.body.categories[0].match.status,r.body.categories[0].match.externalId],['proposal','7']);
 assert.equal(r.body.counterOnlyCount,1,'Kaffee stays at the counter only');
 assert.deepEqual(r.body.missingTaxRates,[7]);
});

test('link: reads the article first and stores its take-away state as baseline with the chosen direction',async()=>{
 const h=harness();
 const r=await send(h,'/api/hellocash/link',{productId:PRODUCT,externalId:'101',direction:'push'});
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.deepEqual(h.hc(),['GET /api/v2/articles/101']);
 assert.deepEqual(h.rpcs('link_hellocash_article_v1'),[{p_actor_user_id:'user-1',p_tenant_id:TENANT,p_product_id:PRODUCT,p_external_id:'101',p_external_code:'K1',
  p_remote:{name:'Köfte im Brot',takeAwayGrossCents:850,takeAwayTaxRate:7,categoryId:'7',status:'active'},p_remote_updated_at:'2026-10-20T08:00:00Z',p_direction:'push',p_source:'admin_ui'}]);
 for(const body of [{productId:PRODUCT,externalId:'101',direction:'sideways'},{productId:'x',externalId:'101',direction:'push'},{productId:PRODUCT,externalId:'1;2',direction:'pull'}]){
  const bad=harness();assert.equal((await send(bad,'/api/hellocash/link',body)).status,400);assert.equal(bad.hcCalls().length,0);
 }
 const gone=harness({hellocash:{'GET /api/v2/articles/101':()=>ok({error:{code:'not_found'}},404)}});
 assert.equal((await send(gone,'/api/hellocash/link',{productId:PRODUCT,externalId:'101',direction:'push'})).status,404);
 assert.equal(gone.rpcs('link_hellocash_article_v1').length,0);
 const inactive=harness({hellocash:{'GET /api/v2/articles/101':()=>ok({data:{...ARTICLE,status:'inactive'}})}});
 const refused=await send(inactive,'/api/hellocash/link',{productId:PRODUCT,externalId:'101',direction:'pull'});
 assert.deepEqual([refused.status,refused.body.code],[400,'article_inactive']);
 assert.equal(inactive.rpcs('link_hellocash_article_v1').length,0,'an inactive article was taken over');
 assert.equal((await send(inactive,'/api/hellocash/link',{productId:PRODUCT,externalId:'101',direction:'push'})).status,200,'push brings it back to active');
 const twice=harness({rpc:{link_hellocash_article_v1:()=>pg('23505',409)}});
 assert.deepEqual((await send(twice,'/api/hellocash/link',{productId:PRODUCT,externalId:'101',direction:'pull'})).body.code,'already_linked');
});

test('create: a menu becomes its own article without stock tracking (decision M1)',async()=>{
 const h=harness({rpc:{hellocash_article_job_context_v1:()=>ok({product:{id:PRODUCT,name:'Köfte Menü',grossCents:1150,taxRate:7,categoryId:null,sku:null,ean:null,isMenu:true},
  category:null,categoryExternalId:null,mapping:null})}});
 const r=await send(h,'/api/hellocash/create',{productId:PRODUCT});
 assert.equal(r.status,200,JSON.stringify(r.body));
 const post=JSON.parse(h.hcCalls().find(c=>c.hc==='POST /api/v2/articles').body);
 assert.deepEqual([post.name,post.take_away_gross_selling_price,post.take_away_tax_rate,post.stock_status],['Köfte Menü',11.5,7,2]);
});

test('create: new article from our product (take-away = online, article number), linked as in sync; failures say what happened',async()=>{
 const h=harness();
 const r=await send(h,'/api/hellocash/create',{productId:PRODUCT});
 assert.equal(r.status,200,JSON.stringify(r.body));
 const post=h.hcCalls().find(c=>c.hc==='POST /api/v2/articles');
 assert.deepEqual(JSON.parse(post.body),{name:'Köfte im Brot',tax_rate:7,gross_selling_price:8.5,net_selling_price:7.9439,take_away_price_differs:true,
  take_away_gross_selling_price:8.5,take_away_tax_rate:7,take_away_net_selling_price:7.9439,category_id:7,status:'active',code:'K1'});
 const link=h.rpcs('link_hellocash_article_v1')[0];
 assert.deepEqual([link.p_external_id,link.p_direction],['150','none']);
 const linked=harness({rpc:{hellocash_article_job_context_v1:()=>ok({product:{id:PRODUCT,name:'x',grossCents:1,taxRate:7,categoryId:null},category:null,categoryExternalId:null,mapping:{externalId:'101'}})}});
 assert.equal((await send(linked,'/api/hellocash/create',{productId:PRODUCT})).status,409);
 assert.equal(linked.hcCalls().length,0);
 const newCategory=harness({rpc:{hellocash_article_job_context_v1:()=>ok({product:{id:PRODUCT,name:'Linsensuppe',grossCents:450,taxRate:7,categoryId:CATEGORY},
  category:{id:CATEGORY,name:'Suppen'},categoryExternalId:null,mapping:null})}});
 await send(newCategory,'/api/hellocash/create',{productId:PRODUCT});
 assert.deepEqual(newCategory.hc(),['GET /api/v2/article-categories?status=all&limit=250&offset=0','POST /api/v2/article-categories','POST /api/v2/articles']);
 assert.equal(newCategory.rpcs('record_hellocash_category_v1')[0].p_external_id,'30');
 const unlinked=harness({rpc:{link_hellocash_article_v1:()=>pg('XX000',500)}});
 const u=await send(unlinked,'/api/hellocash/create',{productId:PRODUCT});
 assert.deepEqual([u.status,u.body.code,u.body.externalId],[500,'created_not_linked','150']);
 const rejected=harness({hellocash:{'POST /api/v2/articles':()=>ok({error:{code:'ean_code_taken',details:{ean_code:['taken']}}},422)}});
 const x=await send(rejected,'/api/hellocash/create',{productId:PRODUCT});
 assert.deepEqual([x.status,x.body.fields],[422,['ean_code']]);
 assert.equal(rejected.rpcs('link_hellocash_article_v1').length,0);
});

test('unlink and categories go through the audited RPCs; a category link is checked against HelloCash',async()=>{
 let h=harness();
 await send(h,'/api/hellocash/unlink',{productId:PRODUCT});
 assert.deepEqual(h.rpcs('unlink_hellocash_article_v1'),[{p_actor_user_id:'user-1',p_tenant_id:TENANT,p_product_id:PRODUCT,p_source:'admin_ui'}]);
 h=harness();
 await send(h,'/api/hellocash/category',{categoryId:CATEGORY,externalId:'7'});
 assert.deepEqual([h.rpcs('link_hellocash_category_v1')[0].p_external_id,h.rpcs('link_hellocash_category_v1')[0].p_external_name],['7','Köfte']);
 h=harness();
 assert.equal((await send(h,'/api/hellocash/category',{categoryId:CATEGORY,externalId:null})).status,400,'a category link cannot be removed');
 assert.equal(h.rpcs('link_hellocash_category_v1').length+h.hcCalls().length,0);
 h=harness();
 assert.equal((await send(h,'/api/hellocash/category',{categoryId:CATEGORY,externalId:'99'})).status,404);
 assert.equal(h.rpcs('link_hellocash_category_v1').length,0);
 h=harness();
 await send(h,'/api/hellocash/category',{categoryId:CATEGORY,create:true});
 assert.deepEqual(h.hc(),['POST /api/v2/article-categories']);
 assert.equal(h.rpcs('link_hellocash_category_v1')[0].p_external_id,'30');
});

test('bulk link: reads all HelloCash articles, links same-named categories at once and queues links for article number or EAN matches only',async()=>{
 const h=harness();
 const r=await send(h,'/api/hellocash/bulk',{kind:'link'});
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.deepEqual(h.hc(),['GET /api/v2/articles?status=all&limit=250&offset=0','GET /api/v2/article-categories?status=all&limit=250&offset=0','GET /api/v2/tax-rates?status=all&limit=250&offset=0']);
 assert.ok(!h.hcCalls().some(c=>c.method!=='GET'),'linking in bulk writes nothing to HelloCash');
 assert.equal(h.rpcs('store_integration_remote_items_v1').length,1,'the snapshot is refreshed first');
 assert.deepEqual(h.rpcs('start_hellocash_batch_v1'),[{p_actor_user_id:'user-1',p_tenant_id:TENANT,p_kind:'link',
  p_links:[{productId:PRODUCT,externalId:'101',reason:'sku'}],p_category_links:[{categoryId:CATEGORY,externalId:'7',externalName:'köfte'}],p_source:'admin_ui'}]);
 assert.deepEqual([r.body.batchId,r.body.products,r.body.linkedCategories,r.body.imported.articles],['batch-1',1,1,1]);
 const byName=harness({rpc:{hellocash_catalog_state_v1:()=>ok({products:[{id:PRODUCT,name:'Kaffee',sku:null,ean:null,grossCents:250,taxRate:19,categoryId:null,isAvailable:true}],
  categories:[],productMappings:[],categoryMappings:[],remote:[{type:'article',id:'102',data:{name:'Kaffee',code:'',ean:'',grossCents:250,taxRate:19,status:'active'}}],importedAt:null})}});
 await send(byName,'/api/hellocash/bulk',{kind:'link'});
 assert.deepEqual(byName.rpcs('start_hellocash_batch_v1')[0].p_links,[],'a match by name stays a proposal for a human');
});

test('bulk create: one audited start for every category and product without a link; HelloCash is not asked yet; bad input is refused',async()=>{
 const h=harness();
 const r=await send(h,'/api/hellocash/bulk',{kind:'create'});
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.deepEqual(h.rpcs('start_hellocash_batch_v1'),[{p_actor_user_id:'user-1',p_tenant_id:TENANT,p_kind:'create',p_links:[],p_category_links:[],p_source:'admin_ui'}]);
 assert.equal(h.hcCalls().length,0,'the jobs do the work');
 for(const body of [{},{kind:'everything'}]){
  const bad=harness();
  assert.equal((await send(bad,'/api/hellocash/bulk',body)).status,400);
  assert.equal(bad.rpcs('start_hellocash_batch_v1').length,0);
 }
 const off=harness({token:null});
 assert.deepEqual([(await send(off,'/api/hellocash/bulk',{kind:'create'})).status,off.rpcs('start_hellocash_batch_v1').length],[409,0]);
 const notConnected=harness({rpc:{start_hellocash_batch_v1:()=>pg('P0002',404)}});
 assert.equal((await send(notConnected,'/api/hellocash/bulk',{kind:'create'})).status,404);
});

const BULK=(kind,subjectId,payload={})=>({id:`job-${kind}`,tenantId:TENANT,provider:'hellocash',kind,subjectType:kind==='category.create'?'category':'product',subjectId,
 payload:{actorUserId:'aaaaaaaa-0000-4000-8000-0000000000ff',source:'admin_ui',...payload},attempts:1,maxAttempts:8,leaseToken:`lease-${kind}`});
const unlinkedContext=(product={},over={})=>ok({product:{id:PRODUCT,name:'Linsensuppe',grossCents:450,taxRate:'7.00',categoryId:CATEGORY,sku:null,ean:null,...product},
 category:{id:CATEGORY,name:'Köfte'},categoryExternalId:'7',mapping:null,categoryJobOpen:false,linkedExternalIds:[],...over});

test('bulk jobs through sync: categories first by name or created; articles found by number are linked, new ones created once and linked in the starter\'s name',async()=>{
 const h=harness({rpc:{claim_integration_jobs_v1:()=>ok([BULK('category.create',CATEGORY),BULK('article.create',PRODUCT)]),hellocash_article_job_context_v1:()=>unlinkedContext()}});
 const r=await send(h,'/api/hellocash/sync',{limit:8});
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.deepEqual(h.rpcs('claim_integration_jobs_v1')[0].p_limit,8,'the admin drives a bulk action in small steps');
 assert.deepEqual(h.hc(),['GET /api/v2/article-categories?status=all&limit=250&offset=0','GET /api/v2/articles?status=all&limit=250&offset=0','POST /api/v2/articles']);
 assert.deepEqual(h.rpcs('record_hellocash_category_v1').map(c=>c.p_external_id),['7'],'the category of the same name was linked, not created again');
 const link=h.rpcs('link_hellocash_article_v1')[0];
 assert.deepEqual([link.p_actor_user_id,link.p_external_id,link.p_direction,link.p_source,link.p_deviation],['aaaaaaaa-0000-4000-8000-0000000000ff','150','none','admin_ui',null]);
 assert.deepEqual(h.rpcs('finish_integration_job_v1').map(f=>[f.p_outcome,f.p_detail.action]),[['succeeded','linked'],['succeeded','created']]);

 const found=harness({rpc:{claim_integration_jobs_v1:()=>ok([BULK('article.create',PRODUCT)]),hellocash_article_job_context_v1:()=>unlinkedContext({name:'Köfte im Brot',grossCents:850,sku:'k1'})}});
 await send(found,'/api/hellocash/sync');
 assert.deepEqual(found.hc(),['GET /api/v2/articles?status=all&limit=250&offset=0','GET /api/v2/articles/101'],'an article with our number is never created again');
 assert.deepEqual(found.rpcs('link_hellocash_article_v1').map(l=>[l.p_external_id,l.p_direction]),[['101','none']]);

 const differs=harness({rpc:{claim_integration_jobs_v1:()=>ok([BULK('article.link',PRODUCT,{externalId:'101',reason:'ean'})]),
  hellocash_article_job_context_v1:()=>unlinkedContext({name:'Köfte im Brot',grossCents:990})}});
 await send(differs,'/api/hellocash/sync');
 const review=differs.rpcs('link_hellocash_article_v1')[0];
 assert.deepEqual([review.p_direction,review.p_deviation.fields,review.p_deviation.origin],['review',['takeAwayGrossCents'],'link']);
 assert.ok(!differs.hcCalls().some(c=>c.method!=='GET'),'differing values are never overwritten by a bulk link');

 const sameName=harness({rpc:{claim_integration_jobs_v1:()=>ok([BULK('article.create',PRODUCT)]),hellocash_article_job_context_v1:()=>unlinkedContext({name:'Köfte im Brot'})}});
 await send(sameName,'/api/hellocash/sync');
 assert.ok(!sameName.hcCalls().some(c=>c.method==='POST'),'a same-named article is left to a human');
 assert.deepEqual([sameName.rpcs('finish_integration_job_v1')[0].p_outcome,sameName.rpcs('finish_integration_job_v1')[0].p_detail.action],['skipped','unclear']);

 const lostRole=harness({rpc:{claim_integration_jobs_v1:()=>ok([BULK('article.create',PRODUCT)]),hellocash_article_job_context_v1:()=>unlinkedContext(),
  link_hellocash_article_v1:()=>pg('42501',403)}});
 await send(lostRole,'/api/hellocash/sync');
 const stopped=lostRole.rpcs('finish_integration_job_v1')[0];
 assert.deepEqual([stopped.p_outcome,stopped.p_error_code],['failed','refused:forbidden']);
 assert.match(stopped.p_message,/angelegt \(ID 150\), aber nicht verknüpft/);
});

test('reconcile ("Jetzt abgleichen"): reads the whole catalog, marks a deleted article, queues unsent changes, refreshes the snapshot; nothing is written to HelloCash',async()=>{
 const BASE={name:'Köfte im Brot',takeAwayGrossCents:850,takeAwayTaxRate:7,categoryId:'7',status:'active'};
 const GONE='ffffffff-0000-4000-8000-00000000000f';
 const h=harness({rpc:{hellocash_reconcile_due_v1:()=>ok([TENANT]),hellocash_reconcile_state_v1:()=>ok([
   {productId:PRODUCT,externalId:'101',syncStatus:'synced',baseline:BASE,remoteUpdatedAt:'2026-10-20T08:00:00Z',
    product:{id:PRODUCT,name:'Köfte im Brot',grossCents:900,taxRate:'7.00',categoryId:CATEGORY},categoryExternalId:'7',pushOpen:false,pushStopped:false},
   {productId:GONE,externalId:'555',syncStatus:'synced',baseline:BASE,remoteUpdatedAt:null,product:{id:GONE,name:'Alt',grossCents:100,taxRate:7,categoryId:null},
    categoryExternalId:null,pushOpen:false,pushStopped:false}])},
  hellocash:{'GET /api/v2/articles/555':()=>ok({error:{code:'not_found'}},404)}});
 const r=await send(h,'/api/hellocash/sync',{check:true});
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.deepEqual(h.rpcs('hellocash_reconcile_due_v1'),[{p_limit:1,p_min_age_seconds:0,p_tenant_id:TENANT}]);
 assert.ok(!h.hcCalls().some(c=>c.method!=='GET'),'the reconcile only reads');
 const recorded=h.rpcs('record_hellocash_reconcile_v1')[0];
 assert.deepEqual(recorded.p_missing,[{productId:GONE,externalId:'555'}]);
 assert.deepEqual(recorded.p_drift,[PRODUCT],'a price change that never reached HelloCash is queued');
 assert.deepEqual(recorded.p_items.map(i=>i.type),['article','category','tax_rate','tax_rate']);
 assert.deepEqual(recorded.p_result,{articles:1,linked:2,missing:1,deviations:0,drift:1,checked:0});
 assert.deepEqual(r.body.reconcile,{reconciled:1,failed:0,missing:1,deviations:0,drift:1});
 assert.equal(h.rpcs('record_hellocash_reconcile_attempt_v1').length,0,'a successful reconcile records its time with the result');

 const renamed=harness({rpc:{hellocash_reconcile_due_v1:()=>ok([TENANT]),hellocash_reconcile_state_v1:()=>ok([
   {productId:PRODUCT,externalId:'101',syncStatus:'synced',baseline:{...BASE,name:'Köfte'},remoteUpdatedAt:'2026-10-20T07:00:00Z',
    product:{id:PRODUCT,name:'Köfte',grossCents:850,taxRate:'7.00',categoryId:CATEGORY},categoryExternalId:'7',pushOpen:false,pushStopped:false}])}});
 await send(renamed,'/api/hellocash/sync',{check:true});
 assert.deepEqual(renamed.rpcs('record_hellocash_article_sync_v1').map(c=>[c.p_state,c.p_deviation?.fields]),[['deviation',['name']]],'renamed in HelloCash: a deviation, not overwritten');
 assert.deepEqual(renamed.rpcs('record_hellocash_reconcile_v1')[0].p_drift,[]);

 const down=harness({rpc:{hellocash_reconcile_due_v1:()=>ok([TENANT])},hellocash:{'GET /api/v2/articles':()=>ok({error:{code:'internal_error'}},500)}});
 const d=await send(down,'/api/hellocash/sync',{check:true});
 assert.deepEqual([d.status,d.body.reconcile.failed],[200,1],'HelloCash down: the jobs still run, the reconcile tries again next time');
 assert.equal(down.rpcs('record_hellocash_reconcile_v1').length,0);
 assert.deepEqual(down.rpcs('record_hellocash_reconcile_attempt_v1'),[{p_tenant_id:TENANT,p_error_code:'hellocash_unavailable'}],'the failed attempt is recorded, so it waits like the others');
 const forbidden=harness({rpc:{hellocash_reconcile_due_v1:()=>ok([TENANT])},hellocash:{'GET /api/v2/articles':()=>ok({error:{code:'forbidden'}},403)}});
 await send(forbidden,'/api/hellocash/sync',{check:true});
 assert.deepEqual(forbidden.rpcs('record_hellocash_reconcile_attempt_v1'),[{p_tenant_id:TENANT,p_error_code:'hellocash_forbidden'}],'a missing read scope');
 const unrecorded=harness({rpc:{hellocash_reconcile_due_v1:()=>ok([TENANT]),record_hellocash_reconcile_attempt_v1:()=>pg('57014',503),
  claim_integration_jobs_v1:()=>ok([PUSH]),hellocash_article_job_context_v1:()=>linkedContext()},hellocash:{'GET /api/v2/articles':()=>ok({error:{code:'internal_error'}},500)}});
 const u=await send(unrecorded,'/api/hellocash/sync',{check:true});
 assert.deepEqual([u.status,u.body.reconcile.failed,u.body.jobs.claimed],[200,1,1],'an attempt that cannot be recorded does not stop the jobs');
 assert.equal(unrecorded.rpcs('finish_integration_job_v1').length,1);
 assert.equal(unrecorded.rpcs('hellocash_mappings_due_v1').length,1,'the deviation check still runs');
 const note=u.logs.map(l=>JSON.parse(l)).find(l=>l.outcome==='attempt_not_recorded');
 assert.deepEqual([note.event,note.job,note.tenantId,note.reason],['cron_job','integration_reconcile',TENANT,'57014']);
 const rejected=harness({rpc:{hellocash_reconcile_due_v1:()=>ok([TENANT]),record_hellocash_token_rejected_v1:()=>{throw new TypeError('fetch failed')},
  claim_integration_jobs_v1:()=>ok([PUSH]),hellocash_article_job_context_v1:()=>linkedContext()},hellocash:{'GET /api/v2/articles':()=>ok({error:{code:'unauthorized'}},401)}});
 const j=await send(rejected,'/api/hellocash/sync',{check:true});
 assert.deepEqual([j.status,j.body.reconcile.failed,j.body.jobs.claimed],[200,1,1],'a token rejection that cannot be recorded does not stop the jobs');
 assert.deepEqual(rejected.rpcs('record_hellocash_reconcile_attempt_v1'),[{p_tenant_id:TENANT,p_error_code:'hellocash_unauthorized'}],'the attempt is still recorded');
 assert.equal(rejected.rpcs('hellocash_mappings_due_v1').length,1,'the deviation check still runs');
 const rejectedNote=j.logs.map(l=>JSON.parse(l)).find(l=>l.outcome==='token_rejection_not_recorded');
 assert.deepEqual([rejectedNote.event,rejectedNote.job,rejectedNote.tenantId,rejectedNote.reason],['cron_job','integration_reconcile',TENANT,'unknown']);
 const tokenless=harness({token:null,rpc:{hellocash_reconcile_due_v1:()=>ok([TENANT])}});
 const t=await send(tokenless,'/api/hellocash/sync',{check:true});
 assert.deepEqual([t.body.reconcile.failed,tokenless.rpcs('record_hellocash_reconcile_attempt_v1')],[1,[{p_tenant_id:TENANT,p_error_code:'not_connected'}]]);
 assert.equal((await send(harness(),'/api/hellocash/sync',{limit:99})).status,400);
});

const PUSH={id:'job-1',tenantId:TENANT,provider:'hellocash',kind:'article.push',subjectType:'product',subjectId:PRODUCT,payload:{},attempts:1,maxAttempts:8,leaseToken:'lease-1'};
const linkedContext=(product={})=>ok({product:{id:PRODUCT,name:'Köfte XL',grossCents:950,taxRate:'7.00',categoryId:CATEGORY,...product},category:{id:CATEGORY,name:'Köfte'},categoryExternalId:'7',
 mapping:{externalId:'101',syncStatus:'pending',metadata:{baseline:{name:'Köfte im Brot',takeAwayGrossCents:850,takeAwayTaxRate:7,categoryId:'7',status:'active'},remoteUpdatedAt:'2026-10-20T08:00:00Z'}}});

test('sync now: claims the jobs of this restaurant, pushes only the changes, records and finishes; then the deviation check',async()=>{
 const h=harness({rpc:{claim_integration_jobs_v1:()=>ok([PUSH]),hellocash_article_job_context_v1:()=>linkedContext()}});
 const r=await send(h,'/api/hellocash/sync',{check:true});
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.deepEqual(h.rpcs('claim_integration_jobs_v1'),[{p_provider:'hellocash',p_limit:25,p_lease_seconds:120,p_tenant_id:TENANT,p_kinds:null}]);
 const put=h.hcCalls().find(c=>c.method==='PUT');
 assert.deepEqual(JSON.parse(put.body),{name:'Köfte XL',take_away_price_differs:true,take_away_gross_selling_price:9.5,take_away_tax_rate:7,take_away_net_selling_price:8.8785});
 assert.equal(h.rpcs('record_hellocash_article_sync_v1')[0].p_state,'synced');
 const finish=h.rpcs('finish_integration_job_v1')[0];
 assert.deepEqual([finish.p_job_id,finish.p_lease_token,finish.p_outcome],['job-1','lease-1','succeeded']);
 assert.deepEqual(h.rpcs('hellocash_mappings_due_v1'),[{p_limit:100,p_min_age_seconds:0,p_tenant_id:TENANT}]);
 assert.deepEqual(r.body.jobs,{claimed:1,outcomes:{succeeded:1}});
});

test('sync: a deviation is held without writing; a rate limit defers the job with Retry-After and pauses the restaurant',async()=>{
 let h=harness({rpc:{claim_integration_jobs_v1:()=>ok([PUSH]),hellocash_article_job_context_v1:()=>linkedContext()},
  hellocash:{'GET /api/v2/articles/101':()=>ok({data:{...ARTICLE,take_away_gross_selling_price:8.9,updated_at:'2026-10-20T10:00:00Z'}})}});
 await send(h,'/api/hellocash/sync');
 assert.ok(!h.hcCalls().some(c=>c.method==='PUT'),'a change made in HelloCash was overwritten');
 assert.equal(h.rpcs('record_hellocash_article_sync_v1')[0].p_state,'deviation');
 assert.deepEqual(h.rpcs('record_hellocash_article_sync_v1')[0].p_deviation.fields,['takeAwayGrossCents']);
 assert.deepEqual([h.rpcs('finish_integration_job_v1')[0].p_outcome,h.rpcs('finish_integration_job_v1')[0].p_error_code],['held','deviation']);
 h=harness({rpc:{claim_integration_jobs_v1:()=>ok([PUSH,{...PUSH,id:'job-2',leaseToken:'lease-2',subjectId:'eeeeeeee-0000-4000-8000-00000000000e'}]),hellocash_article_job_context_v1:()=>linkedContext()},
  hellocash:{'GET /api/v2/articles/101':()=>ok({error:{code:'rate_limited'}},429,{'retry-after':'42'})}});
 await send(h,'/api/hellocash/sync');
 assert.equal(h.hcCalls().length,1,'the second job waited');
 assert.deepEqual(h.rpcs('finish_integration_job_v1').map(f=>[f.p_job_id,f.p_outcome,f.p_retry_after_seconds]),[['job-1','deferred',42],['job-2','deferred',42]]);
});

test('cron: off unless INTEGRATION_SYNC_ENABLED is "true"; one pass over all restaurants and one clean log line',async()=>{
 const run=async(flag,h)=>{
  const waits=[];
  const {logs}=await capture(h,async()=>{await worker.scheduled({},{...env,INTEGRATION_SYNC_ENABLED:flag},{waitUntil:p=>waits.push(p)});await Promise.all(waits)});
  return {waits,logs};
 };
 let h=harness();
 assert.equal((await run(undefined,h)).waits.length,0);
 assert.equal(h.calls.length,0);
 h=harness({rpc:{claim_integration_jobs_v1:()=>ok([PUSH]),hellocash_article_job_context_v1:()=>linkedContext()}});
 const {logs}=await run('true',h);
 assert.deepEqual(h.rpcs('claim_integration_jobs_v1')[0],{p_provider:'hellocash',p_limit:25,p_lease_seconds:120,p_tenant_id:null,p_kinds:null});
 assert.deepEqual(h.rpcs('hellocash_mappings_due_v1')[0],{p_limit:20,p_min_age_seconds:900,p_tenant_id:null});
 assert.deepEqual(h.rpcs('hellocash_reconcile_due_v1')[0],{p_limit:3,p_min_age_seconds:900,p_tenant_id:null},'each catalog is reconciled every 15 minutes');
 const line=JSON.parse(logs.at(-1));
 assert.deepEqual([line.event,line.job,line.outcome,line.count],['cron_job','integration_sync','ok',1]);
 assert.doesNotMatch(logs.join('\n'),/hellocash-secret-token/);
 h=harness({rpc:{claim_integration_jobs_v1:()=>pg('57014',500)}});
 const failed=JSON.parse((await run('true',h)).logs.at(-1));
 assert.deepEqual([failed.outcome,failed.reason],['failed','57014']);
});
