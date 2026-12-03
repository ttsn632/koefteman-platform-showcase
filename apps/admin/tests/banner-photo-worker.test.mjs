// The banner image in the admin Worker (src/bannerPhotoApi.ts, docs/MENU_BANNER.md "KI-Bild"): POST /api/banner/photo and
// /api/banner/photo/status. Off by default (no call without BANNER_AI_PROVIDER=openai and OPENAI_API_KEY), owners and
// admins only, never for Usta (source ai), the database's guard before OpenAI, exactly the product photos and the fixed
// prompt with menu and product names go out, the tokens are recorded as banner.photo, the output checks run before the
// image is stored in the private bucket, and the log line carries codes only. Mocked PostgREST, Storage and OpenAI
// (api.openai.com is never reached); synthetic data; no real key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';
import {groupAlpha,makePng} from '../../../packages/agents/tests/png.mjs';

const worker=(await loadModule('../src/worker.ts')).default;

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',USER='11111111-0000-4000-8000-000000000001',MENU='22222222-0000-4000-8000-000000000002';
const P1='33333333-0000-4000-8000-000000000003',P2='44444444-0000-4000-8000-000000000004',PHOTO='55555555-0000-4000-8000-000000000005';
const ANCHOR='66666666-0000-4000-8000-000000000006',M1='77777777-0000-4000-8000-000000000007',M2='88888888-0000-4000-8000-000000000008';
const base={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 ASSETS:{fetch:()=>new Response('asset')}};
const on={...base,BANNER_AI_PROVIDER:'openai',OPENAI_API_KEY:'sk-test-placeholder',BANNER_AI_MODEL:'gpt-image-2.5-sunburst-2026-09-08'};
const JPEG1=new Uint8Array([0xff,0xd8,0xff,0xe0,1,1,1]),JPEG2=new Uint8Array([0xff,0xd8,0xff,0xe0,2,2,2]);
const ANCHOR_PNG=makePng({width:4,height:4});
const GOOD=makePng({width:1536,height:1152,alpha:groupAlpha(1536,1152)});
const ok=(body,status=200,headers={})=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json',...headers}});
const items=[{productId:P1,name:'Köfte im Brot',mediaId:M1,path:`${TENANT}/${P1}-square.jpg`},{productId:P2,name:'Ayran',mediaId:M2,path:`${TENANT}/${P2}-square.jpg`}];
const day={usedTodayEur:0.3,dailyBudgetEur:3,imagesToday:1,dailyImages:10,usedEur:4,budgetEur:30};
const started=(extra={})=>ok({allowed:true,reason:null,...day,id:PHOTO,menuName:'Köfte Menü',items,anchorPath:null,...extra});
const imageAnswer=png=>ok({created:1,data:[{b64_json:Buffer.from(png).toString('base64')}],usage:{input_tokens:5200,output_tokens:6240}},200,{'x-request-id':'req_banner_1'});

async function call(env,body,{role='owner',path='/api/banner/photo',start=()=>started(),openai=()=>imageAnswer(GOOD),guard=()=>ok({allowed:true,...day}),upload=()=>ok({Key:'x'})}={}){
 const calls=[],logs=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(String(input));
  const entry={url:String(url),path:url.pathname,host:url.host,method:init.method??'GET',auth:init.headers?.authorization,body:init.body};
  calls.push(entry);
  if(url.host==='api.openai.com')return openai(init);
  if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1')return ok({tenantId:TENANT,userId:USER,role,tenantActive:true});
  if(url.pathname==='/rest/v1/rpc/banner_photo_budget_allows_v1')return guard();
  if(url.pathname==='/rest/v1/rpc/start_banner_photo_v1')return start(JSON.parse(init.body));
  if(url.pathname==='/rest/v1/rpc/record_ai_usage_v1')return ok({recorded:true,costEur:0.2288,usedEur:4.23,budgetEur:30,paused:false});
  if(url.pathname==='/rest/v1/rpc/finish_banner_photo_v1'){const a=JSON.parse(init.body);return ok({id:PHOTO,productId:MENU,status:a.p_status,path:a.p_status==='generated'?`${TENANT}/${PHOTO}.png`:null,errorCode:a.p_error_code})}
  if(url.pathname===`/storage/v1/object/authenticated/product-images/${TENANT}/${P1}-square.jpg`)return new Response(JPEG1);
  if(url.pathname===`/storage/v1/object/authenticated/product-images/${TENANT}/${P2}-square.jpg`)return new Response(JPEG2);
  if(url.pathname===`/storage/v1/object/authenticated/menu-banner-photos/${TENANT}/${ANCHOR}.png`)return new Response(ANCHOR_PNG);
  if(url.pathname===`/storage/v1/object/menu-banner-photos/${TENANT}/${PHOTO}.png`&&init.method==='POST')return upload(init);
  throw new Error('unexpected request '+url);
 };
 console.log=console.warn=console.error=line=>logs.push(String(line));
 try{
  const res=await worker.fetch(new Request(`https://admin.koefteman.example${path}`,{method:'POST',
   headers:{'content-type':'application/json',authorization:'Bearer user-jwt'},body:JSON.stringify({tenantId:TENANT,source:'admin_ui',...body})}),env);
  return {status:res.status,body:await res.json(),calls,logs,rpc:name=>calls.filter(c=>c.path===`/rest/v1/rpc/${name}`).map(c=>JSON.parse(c.body))};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}
const request={menuId:MENU,productIds:[P1,P2]};
const line=r=>JSON.parse(r.logs.find(l=>l.includes('api_request')));
const noOpenAi=r=>assert.ok(!r.calls.some(c=>c.host==='api.openai.com'),'OpenAI was called');

test('off by default: the status says what the owner has to set; generating is refused before any database or OpenAI call',async()=>{
 for(const env of [base,{...base,OPENAI_API_KEY:'sk-test-placeholder'},{...base,BANNER_AI_PROVIDER:'off',OPENAI_API_KEY:'sk-test-placeholder'}]){
  const s=await call(env,{},{path:'/api/banner/photo/status'});
  assert.equal(s.status,200);assert.equal(s.body.enabled,false);assert.equal(s.body.setup,'off');
  assert.match(s.body.message,/OPENAI_API_KEY/);assert.match(s.body.message,/BANNER_AI_PROVIDER=openai/);
  assert.deepEqual(s.body.day,{...day,allowed:true,reason:null,message:null});
  noOpenAi(s);
  const r=await call(env,request);
  assert.equal(r.status,503);assert.equal(r.body.code,'banner_ai_off');assert.match(r.body.error,/OPENAI_API_KEY/);
  assert.deepEqual(r.calls.map(c=>c.path),['/rest/v1/rpc/get_tenant_access_v1']);
  assert.deepEqual([line(r).errorClass,line(r).reason],['config_missing','off']);
 }
 const missing=await call({...base,BANNER_AI_PROVIDER:'openai'},request);
 assert.equal(missing.status,503);assert.equal(missing.body.setup,'missing_key');noOpenAi(missing);
 const model=await call({...on,BANNER_AI_MODEL:'dall-e-3'},request);
 assert.equal(model.status,503);assert.equal(model.body.setup,'model_not_allowed');noOpenAi(model);
});

test('status when on: enabled, the pinned model, prompt v1, the estimate and the day cap',async()=>{
 const s=await call(on,{},{path:'/api/banner/photo/status'});
 assert.equal(s.status,200);
 assert.deepEqual({...s.body,day:undefined},{enabled:true,setup:null,message:null,model:'gpt-image-2.5-sunburst-2026-09-08',promptVersion:'banner-photo-v1',estimateEur:0.3,day:undefined});
 assert.equal(s.body.day.dailyBudgetEur,3);assert.equal(s.body.day.dailyImages,10);
 noOpenAi(s);
});

test('staff, cashier, kitchen and driver are refused before anything; Usta (source ai) too',async()=>{
 for(const role of ['staff','cashier','kitchen','driver']){
  const r=await call(on,request,{role});
  assert.equal(r.status,403);assert.equal(r.calls.length,1);
 }
 const ai=await call(on,{...request,source:'ai'});
 assert.equal(ai.status,403);assert.equal(ai.body.code,'ai_not_allowed');assert.match(ai.body.error,/nicht Usta/);
 assert.deepEqual(ai.calls.map(c=>c.path),['/rest/v1/rpc/get_tenant_access_v1']);
 const status=await call(on,{source:'ai'},{path:'/api/banner/photo/status'});
 assert.equal(status.body.enabled,false,'Usta is never offered the button');
});

test('bad input is refused before the database: menu, 1-4 different photos, anchor id',async()=>{
 for(const body of [{productIds:[P1]},{menuId:'x',productIds:[P1]},{menuId:MENU,productIds:[]},{menuId:MENU,productIds:[P1,P1]},
  {menuId:MENU,productIds:[P1,P2,M1,M2,ANCHOR]},{menuId:MENU,productIds:['https://example.invalid/x.jpg']},{menuId:MENU,productIds:[P1],styleAnchorId:'x'}]){
  const r=await call(on,body);
  assert.equal(r.status,400,JSON.stringify(body));assert.equal(r.calls.length,1);
 }
});

test('generated: guard and reservation first, exactly the product photos and the fixed prompt go out, usage recorded, PNG stored privately',async()=>{
 let form;
 const r=await call(on,request,{openai:init=>{form=init.body;return imageAnswer(GOOD)}});
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(r.body.photo.status,'generated');assert.equal(r.body.photo.path,`${TENANT}/${PHOTO}.png`);
 assert.equal(r.body.costEur,0.2288);assert.equal(r.body.usageRecorded,true);
 const order=r.calls.map(c=>c.host==='api.openai.com'?'openai':c.path.replace('/rest/v1/rpc/','rpc:').replace(/\/storage\/v1\/object\/(authenticated\/)?/,'storage:'));
 assert.deepEqual(order,['rpc:get_tenant_access_v1','rpc:start_banner_photo_v1',`storage:product-images/${TENANT}/${P1}-square.jpg`,
  `storage:product-images/${TENANT}/${P2}-square.jpg`,'openai','rpc:record_ai_usage_v1',`storage:menu-banner-photos/${TENANT}/${PHOTO}.png`,
  'rpc:finish_banner_photo_v1','rpc:banner_photo_budget_allows_v1']);
 const [start]=r.rpc('start_banner_photo_v1');
 assert.deepEqual(start,{p_actor_user_id:USER,p_tenant_id:TENANT,p_menu_id:MENU,p_product_ids:[P1,P2],p_style_anchor_id:null,p_prompt_version:'banner-photo-v1',
  p_prompt_sha256:'8a9d345bbd3e31aa4a9cd338be769b3ed999da5c512209b0d55e60f269edcfb1',p_model:'gpt-image-2.5-sunburst-2026-09-08',p_size:'1536x1152',p_quality:'high',p_source:'admin_ui'});
 // The request: the key only in the header to OpenAI, the two product photos in order, the prompt with names only.
 const openai=r.calls.find(c=>c.host==='api.openai.com');
 assert.equal(openai.url,'https://api.openai.com/v1/images/edits');assert.equal(openai.auth,'Bearer sk-test-placeholder');
 for(const c of r.calls.filter(c=>c.host!=='api.openai.com'))assert.ok(!String(c.auth).includes('sk-test'),'key left for '+c.url);
 const images=form.getAll('image[]');
 assert.deepEqual(await Promise.all(images.map(async i=>[...new Uint8Array(await i.arrayBuffer())])),[[...JPEG1],[...JPEG2]]);
 assert.deepEqual(Object.fromEntries([...form.entries()].filter(([k])=>!['image[]','prompt'].includes(k))),
  {model:'gpt-image-2.5-sunburst-2026-09-08',size:'1536x1152',quality:'high',background:'transparent',output_format:'png',n:'1',moderation:'auto'});
 const prompt=form.get('prompt');
 assert.match(prompt,/^\[banner-photo v1 · fixed block/);
 assert.ok(prompt.endsWith('Menu, for orientation only (never write it into the image): Köfte Menü. Items: Köfte im Brot, Ayran.\n'));
 assert.ok(!/€|\d+,\d\d|EUR|price/i.test(prompt.replace('price tags','')),'no price in the prompt');
 // Recorded as banner.photo at the pinned model, the PNG stored in the private bucket without overwrite, then finished.
 assert.deepEqual(r.rpc('record_ai_usage_v1'),[{p_tenant_id:TENANT,p_feature:'banner.photo',p_model:'openai:gpt-image-2.5-sunburst-2026-09-08',
  p_input_tokens:5200,p_output_tokens:6240,p_request_id:`banner-photo:${PHOTO}`}]);
 const upload=r.calls.find(c=>c.path.startsWith('/storage/v1/object/menu-banner-photos/'));
 assert.equal(upload.auth,'Bearer service-mock');assert.deepEqual([...upload.body],[...GOOD]);
 assert.deepEqual(r.rpc('finish_banner_photo_v1'),[{p_tenant_id:TENANT,p_id:PHOTO,p_status:'generated',p_error_code:null,p_openai_request_id:'req_banner_1',
  p_input_tokens:5200,p_output_tokens:6240,p_cost_eur:0.2288}]);
 assert.equal(line(r).status,200);assert.ok(!r.logs.join('\n').includes('Köfte'),'no names in the log');
});

test('style anchor: prompt v1.1 and the approved image attached last',async()=>{
 let form;
 const r=await call(on,{...request,styleAnchorId:ANCHOR},{start:()=>started({anchorPath:`${TENANT}/${ANCHOR}.png`}),openai:init=>{form=init.body;return imageAnswer(GOOD)}});
 assert.equal(r.status,200,JSON.stringify(r.body));
 const [start]=r.rpc('start_banner_photo_v1');
 assert.equal(start.p_prompt_version,'banner-photo-v1.1');assert.equal(start.p_style_anchor_id,ANCHOR);
 assert.equal(start.p_prompt_sha256,'090ad965f9b007dff9392f74a774308a7c81d58264be0b2e92fc2468d11e45ca');
 const images=form.getAll('image[]');
 assert.deepEqual(images.map(i=>i.name),['reference-1.jpg','reference-2.jpg','style-anchor.png']);
 assert.match(form.get('prompt'),/The last attached image is an approved earlier result/);
});

test('the guard refuses (month, day cap in EUR or images): 429 with its message, nothing sent to OpenAI',async()=>{
 const refused=ok({allowed:false,reason:'daily_images_exhausted',message:'Tageslimit für KI-Bilder erreicht: heute 10 von 10 Bildern erzeugt. Morgen geht es weiter.',...day,imagesToday:10});
 const r=await call(on,request,{start:()=>refused});
 assert.equal(r.status,429);assert.equal(r.body.code,'daily_images_exhausted');assert.match(r.body.error,/10 von 10 Bildern/);
 assert.equal(r.body.day.imagesToday,10);noOpenAi(r);
 assert.ok(!r.calls.some(c=>c.path.startsWith('/storage/')),'photos read');
 assert.deepEqual([line(r).errorClass,line(r).reason],['budget_exhausted','daily_images_exhausted']);
});

test('the database refuses foreign photos or the menu: German message, nothing sent',async()=>{
 const r=await call(on,request,{start:()=>ok({code:'22023',message:'x',hint:'not_own_photo'},400)});
 assert.equal(r.status,400);assert.equal(r.body.code,'not_own_photo');assert.match(r.body.error,/eigene Produktfotos/);noOpenAi(r);
 const menu=await call(on,request,{start:()=>ok({code:'P0002',message:'x',hint:'menu_not_found'},404)});
 assert.equal(menu.status,404);noOpenAi(menu);
});

test('output check fails: 422 "Bild passt nicht in den Rahmen", counted and recorded, nothing stored',async()=>{
 const full=makePng({width:1536,height:1152,alpha:()=>255});
 const r=await call(on,request,{openai:()=>imageAnswer(full)});
 assert.equal(r.status,422);assert.equal(r.body.code,'output_rejected');assert.equal(r.body.reason,'top_left_busy');
 assert.match(r.body.error,/^Bild passt nicht in den Rahmen \(.*oben links.*\)\. „Neu erzeugen“/);
 assert.equal(r.rpc('record_ai_usage_v1').length,1,'the paid call is recorded');
 assert.deepEqual(r.rpc('finish_banner_photo_v1').map(f=>[f.p_status,f.p_error_code]),[['rejected','top_left_busy']]);
 assert.ok(!r.calls.some(c=>c.path.startsWith('/storage/v1/object/menu-banner-photos/')),'stored');
 const flat=await call(on,request,{openai:()=>imageAnswer(makePng({width:1536,height:1152,colorType:2}))});
 assert.equal(flat.body.reason,'no_alpha');
});

test('OpenAI refuses (moderation): 422 with the reason, not retried, recorded only when billed, the attempt failed',async()=>{
 const r=await call(on,request,{openai:()=>ok({error:{code:'moderation_blocked',message:'Your request was rejected'}},400)});
 assert.equal(r.status,422);assert.equal(r.body.code,'openai_moderation');assert.match(r.body.error,/OpenAI hat das Bild abgelehnt/);
 assert.equal(r.calls.filter(c=>c.host==='api.openai.com').length,1);
 assert.equal(r.rpc('record_ai_usage_v1').length,0);
 assert.deepEqual(r.rpc('finish_banner_photo_v1').map(f=>[f.p_status,f.p_error_code]),[['failed','openai_moderation']]);
 assert.equal(line(r).reason,'openai_moderation:moderation_blocked');
 const auth=await call(on,request,{openai:()=>ok({error:{code:'invalid_api_key'}},401)});
 assert.equal(auth.status,503);assert.equal(auth.body.code,'openai_auth');
 assert.ok(!auth.logs.join('\n').includes('sk-test'),'key in the log');
});

test('a product photo cannot be read: the attempt fails without a call to OpenAI',async()=>{
 const r=await call(on,{...request,productIds:[P1,P2]},{start:()=>started({items:[items[0],{...items[1],path:'https://example.invalid/x.jpg'}]})});
 assert.equal(r.status,502);assert.equal(r.body.code,'photo_unreadable');noOpenAi(r);
 assert.deepEqual(r.rpc('finish_banner_photo_v1').map(f=>[f.p_status,f.p_error_code]),[['failed','photo_unreadable']]);
});

test('storing fails: 502, the attempt failed with the cost kept',async()=>{
 const r=await call(on,request,{upload:()=>ok({error:'x'},500)});
 assert.equal(r.status,502);assert.equal(r.body.code,'storage_failed');assert.equal(r.body.costEur,0.2288);
 assert.deepEqual(r.rpc('finish_banner_photo_v1').map(f=>[f.p_status,f.p_error_code,f.p_cost_eur]),[['failed','storage_failed',0.2288]]);
});
