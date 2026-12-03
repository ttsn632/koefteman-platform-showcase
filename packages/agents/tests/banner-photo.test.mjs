// The banner image from OpenAI (src/bannerPhoto.ts, docs/MENU_BANNER.md "KI-Bild") against a mocked fetch: off unless
// BANNER_AI_PROVIDER=openai with OPENAI_API_KEY, only the pinned snapshot or the documented fallback, the exact request
// (images/edits, multipart, references in order, transparent PNG, n=1), one retry on 5xx or no answer and none on a 4xx,
// the billed tokens, and the checks of the returned image. No network, no real key (a placeholder string only).
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';
import {groupAlpha,makePng} from './png.mjs';

const b=await load('bannerPhoto.ts');
const W=1536,H=1152;

test('switch: off unless BANNER_AI_PROVIDER=openai with the key; only the pinned snapshot or the fallback',()=>{
 const outcome=env=>{const r=b.bannerAiConfig(env);return r.refused??r.config.model};
 assert.equal(outcome({}),'off');
 assert.equal(outcome({OPENAI_API_KEY:'test-key'}),'off','a key alone switches nothing on');
 assert.equal(outcome({BANNER_AI_PROVIDER:' off ',OPENAI_API_KEY:'test-key'}),'off');
 assert.equal(outcome({BANNER_AI_PROVIDER:'openai'}),'missing_key');
 assert.equal(outcome({BANNER_AI_PROVIDER:'openai',OPENAI_API_KEY:'  '}),'missing_key');
 for(const p of ['anthropic','vertex','dall-e'])assert.equal(outcome({BANNER_AI_PROVIDER:p,OPENAI_API_KEY:'test-key'}),'unknown_provider',p);
 assert.equal(outcome({BANNER_AI_PROVIDER:' OpenAI ',OPENAI_API_KEY:'test-key'}),'gpt-image-2.5-sunburst-2026-09-08','default: the pinned snapshot');
 assert.equal(outcome({BANNER_AI_PROVIDER:'openai',OPENAI_API_KEY:'test-key',BANNER_AI_MODEL:'gpt-image-1.5'}),'gpt-image-1.5');
 for(const m of ['gpt-image-2.5-sunburst','gpt-image-2.5-flare','gpt-image-1','dall-e-3'])
  assert.equal(outcome({BANNER_AI_PROVIDER:'openai',OPENAI_API_KEY:'test-key',BANNER_AI_MODEL:m}),'model_not_allowed',m);
 assert.deepEqual(b.BANNER_PHOTO_MODELS['gpt-image-2.5-sunburst-2026-09-08'],{size:'1536x1152',width:1536,height:1152,fields:{}});
 assert.deepEqual(b.BANNER_PHOTO_MODELS['gpt-image-1.5'],{size:'1536x1024',width:1536,height:1024,fields:{input_fidelity:'high'}});
});

const config=b.bannerAiConfig({BANNER_AI_PROVIDER:'openai',OPENAI_API_KEY:'test-key'}).config;
const refs=[{bytes:new Uint8Array([0xff,0xd8,0xff,1]),type:'image/jpeg',name:'ref-1.jpg'},{bytes:new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),type:'image/png',name:'ref-2.png'}];
const ok=(body,status=200,headers={})=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json',...headers}});
const image=png=>ok({created:1,data:[{b64_json:Buffer.from(png).toString('base64')}],usage:{input_tokens:5200,output_tokens:6240,total_tokens:11440,input_tokens_details:{text_tokens:480,image_tokens:4720}}},200,{'x-request-id':'req_abc123'});
function client(answers){
 const calls=[],sleeps=[];
 const options={clientRequestId:'banner-photo:11111111-0000-4000-8000-000000000001',sleep:async ms=>{sleeps.push(ms)},fetch:async(url,init)=>{
  calls.push({url,init,form:init.body});const a=answers[calls.length-1];if(a instanceof Error)throw a;return a;
 }};
 return {calls,sleeps,options};
}

test('request: POST images/edits from the key, multipart with the references in order and the fixed fields',async()=>{
 const png=makePng({width:W,height:H,alpha:groupAlpha(W,H)});
 const {calls,options}=client([image(png)]);
 const r=await b.requestBannerPhoto(config,'PROMPT',refs,options);
 assert.equal(calls.length,1);
 assert.equal(calls[0].url,'https://api.openai.com/v1/images/edits');
 assert.equal(calls[0].init.method,'POST');
 assert.equal(calls[0].init.headers.authorization,'Bearer test-key');
 assert.equal(calls[0].init.headers['x-client-request-id'],'banner-photo:11111111-0000-4000-8000-000000000001');
 assert.ok(calls[0].init.signal,'with a timeout');
 const f=calls[0].form;
 assert.deepEqual([...f.keys()],['model','image[]','image[]','prompt','size','quality','background','output_format','n','moderation']);
 assert.deepEqual(Object.fromEntries([...f.entries()].filter(([k])=>k!=='image[]')),
  {model:'gpt-image-2.5-sunburst-2026-09-08',prompt:'PROMPT',size:'1536x1152',quality:'high',background:'transparent',output_format:'png',n:'1',moderation:'auto'});
 const images=f.getAll('image[]');
 assert.deepEqual(images.map(i=>[i.name,i.type,i.size]),[['ref-1.jpg','image/jpeg',4],['ref-2.png','image/png',8]]);
 assert.deepEqual([...r.png],[...png]);
 assert.deepEqual(r.usage,{inputTokens:5200,outputTokens:6240,estimated:false});
 assert.equal(r.requestId,'req_abc123');assert.equal(r.attempts,1);
});

test('fallback model: input_fidelity high and 1536x1024',async()=>{
 const fallback=b.bannerAiConfig({BANNER_AI_PROVIDER:'openai',OPENAI_API_KEY:'test-key',BANNER_AI_MODEL:'gpt-image-1.5'}).config;
 const f=b.bannerEditForm(fallback,'P',refs);
 assert.equal(f.get('model'),'gpt-image-1.5');assert.equal(f.get('size'),'1536x1024');assert.equal(f.get('input_fidelity'),'high');
 assert.equal(b.bannerEditForm(config,'P',refs).get('input_fidelity'),null,'omitted for the 2.5 snapshot');
});

test('5xx or no answer: one more try after 5 s with the same request id; then openai_unavailable',async()=>{
 const png=makePng({width:W,height:H,alpha:groupAlpha(W,H)});
 let c=client([ok({error:{type:'server_error'}},503),image(png)]);
 const r=await b.requestBannerPhoto(config,'P',refs,c.options);
 assert.equal(r.attempts,2);assert.deepEqual(c.sleeps,[5000]);
 assert.equal(c.calls[1].init.headers['x-client-request-id'],c.calls[0].init.headers['x-client-request-id']);
 c=client([new Error('timeout'),new Error('timeout')]);
 await assert.rejects(b.requestBannerPhoto(config,'P',refs,c.options),e=>e.code==='openai_unavailable'&&e.status===0);
 assert.equal(c.calls.length,2);
 c=client([ok({},502),ok({},500)]);
 await assert.rejects(b.requestBannerPhoto(config,'P',refs,c.options),e=>e.code==='openai_unavailable'&&e.status===500);
});

test('4xx: never retried; moderation, key, limit and refusal apart; billed tokens only when OpenAI states them',async()=>{
 const cases=[
  [ok({error:{code:'moderation_blocked',message:'x'}},400),'openai_moderation'],
  [ok({error:{code:'invalid_image',message:'x'},usage:{input_tokens:100,output_tokens:0}},400),'openai_rejected'],
  [ok({error:{code:'invalid_api_key'}},401),'openai_auth'],
  [ok({error:{code:'billing_hard_limit_reached'}},429),'openai_rate_limited'],
 ];
 for(const [answer,code] of cases){
  const c=client([answer]);
  await assert.rejects(b.requestBannerPhoto(config,'P',refs,c.options),e=>{
   assert.equal(e.code,code);assert.equal(c.calls.length,1,`${code} retried`);
   if(code==='openai_rejected')assert.deepEqual(e.usage,{inputTokens:100,outputTokens:0,estimated:false});else assert.equal(e.usage,null);
   assert.ok(!String(e.message).includes('test-key'));return true;
  });
 }
});

test('an image without usage is recorded at the conservative estimate, an answer without image is invalid',async()=>{
 const png=makePng({width:W,height:H,alpha:groupAlpha(W,H)});
 let c=client([ok({data:[{b64_json:Buffer.from(png).toString('base64')}]})]);
 assert.deepEqual((await b.requestBannerPhoto(config,'P',refs,c.options)).usage,{inputTokens:16000,outputTokens:8000,estimated:true});
 c=client([ok({data:[{url:'https://example.invalid/x.png'}],usage:{input_tokens:1,output_tokens:2}})]);
 await assert.rejects(b.requestBannerPhoto(config,'P',refs,c.options),e=>e.code==='openai_invalid_response'&&e.usage.inputTokens===1);
});

test('sniffImage: by the bytes only',()=>{
 assert.equal(b.sniffImage(new Uint8Array([0xff,0xd8,0xff,0xe0])),'image/jpeg');
 assert.equal(b.sniffImage(makePng({width:2,height:2})),'image/png');
 assert.equal(b.sniffImage(new Uint8Array([...Buffer.from('RIFF'),0,0,0,0,...Buffer.from('WEBP')])),'image/webp');
 assert.equal(b.sniffImage(new Uint8Array(Buffer.from('<svg></svg>'))),null);
});

test('output checks: transparent cut-out with a free top-left quarter passes, in every filter and alpha format',async()=>{
 for(const filter of [0,1,2,3,4])for(const [colorType,depth] of [[6,8],[6,16],[4,8],[3,8],[3,1]]){
  const r=await b.checkBannerCutout(makePng({width:W,height:H,alpha:groupAlpha(W,H),colorType,depth,filter}),{width:W,height:H});
  assert.equal(r.ok,true,`filter ${filter} type ${colorType}/${depth}: ${r.code}`);
  assert.ok(Math.abs(r.opaqueShare-15/36)<0.01,`${r.opaqueShare}`);assert.ok(r.topLeftShare<0.01);
 }
});

test('output checks refuse: no alpha, nearly empty, busy top-left quarter, wrong size, not a PNG, interlaced',async()=>{
 const size={width:W,height:H};
 const check=async(png,code)=>{const r=await b.checkBannerCutout(png,size);assert.equal(r.ok,false);assert.equal(r.code,code)};
 await check(makePng({width:W,height:H,colorType:2}),'no_alpha');
 await check(makePng({width:W,height:H,alpha:(x,y)=>x>W-100&&y>H-100?255:0}),'too_empty');
 await check(makePng({width:W,height:H,alpha:()=>255}),'top_left_busy');
 await check(makePng({width:W,height:H,alpha:(x,y)=>(x<400&&y<300)||groupAlpha(W,H)(x,y)?255:0}),'top_left_busy');
 await check(makePng({width:1600,height:1152,alpha:groupAlpha(1600,1152)}),'wrong_size');
 await check(makePng({width:W,height:1024,alpha:groupAlpha(W,1024)}),'wrong_size');
 await check(new Uint8Array([0xff,0xd8,0xff,0xe0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]),'not_png');
 await check(makePng({width:W,height:H,alpha:groupAlpha(W,H),interlace:1}),'unsupported_png');
 const small=await b.checkBannerCutout(makePng({width:1536,height:1024,alpha:groupAlpha(1536,1024)}),{width:1536,height:1024});
 assert.equal(small.ok,true,'the fallback size passes against its own size');
});
