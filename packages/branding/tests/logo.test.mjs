// The restaurant's logo in its shop (src/logo.ts, docs/SHOP_DESIGN.md): /brand/logo answers for the host's active
// restaurant with its uploaded file from the private bucket, a redirect to its own logo address, or 404 (the shop then
// shows the name). Only real images of the stored type; caching by the file's uuid. Mocked PostgREST and Storage.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const {logoResponse,LOGO_ROUTE}=await load('logo.ts');
const T='cafe0000-0000-4000-8000-00000000f00d';
const F='f00d0000-0000-4000-8000-0000000001c0';
const PNG=new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1,2,3,4]);
const WEBP=new Uint8Array([...'RIFF'].map(c=>c.charCodeAt(0)).concat([0,0,0,0],[...'WEBP'].map(c=>c.charCodeAt(0))));
const config={supabaseUrl:'https://supabase.mock/',serviceRoleKey:'service-mock'};

async function call(path,{tenants=[{logo_path:`${T}/${F}.png`,logo_url:null}],file=PNG,storageType='image/png',restStatus=200,
 method='GET',headers={},host='bestellen.example',cfg={}}={}){
 const calls=[],previous=globalThis.fetch;
 globalThis.fetch=async(url,init={})=>{
  url=String(url);calls.push({url,headers:init.headers});
  if(url.includes('/rest/v1/'))return new Response(JSON.stringify(tenants),{status:restStatus,headers:{'content-type':'application/json'}});
  return new Response(file,{headers:{'content-type':storageType}});
 };
 try{
  const response=await logoResponse(new Request(`https://${host}${path}`,{method,headers}),{...config,...cfg});
  return {response,calls,body:response?.status===200&&method==='GET'?new Uint8Array(await response.arrayBuffer()):null};
 }finally{globalThis.fetch=previous}
}

test('only /brand/logo; only GET and HEAD',async()=>{
 assert.equal(LOGO_ROUTE,'/brand/logo');
 assert.equal((await call('/brand/logo.png')).response,null);
 assert.equal((await call('/')).response,null);
 assert.equal((await call('/brand/logo',{method:'POST'})).response.status,405);
});

test('uploaded logo: the host\'s active restaurant, read with the service role, served with its type; immutable only for the current uuid',async()=>{
 const {response,calls,body}=await call(`/brand/logo?v=${F}`);
 assert.equal(response.status,200);
 assert.deepEqual([...body],[...PNG]);
 assert.equal(response.headers.get('content-type'),'image/png');
 assert.equal(response.headers.get('x-content-type-options'),'nosniff');
 assert.equal(response.headers.get('cache-control'),'public, max-age=31536000, immutable');
 assert.equal(response.headers.get('etag'),`"${F}"`);
 assert.match(calls[0].url,/tenants\?domain=eq\.bestellen\.example&is_active=eq\.true&select=logo_path,logo_url&limit=1$/);
 assert.equal(calls[0].headers.authorization,'Bearer service-mock');
 assert.equal(calls[1].url,`https://supabase.mock/storage/v1/object/authenticated/tenant-logos/${T}/${F}.png`);
 assert.equal((await call('/brand/logo')).response.headers.get('cache-control'),'public, max-age=300');
 assert.equal((await call('/brand/logo?v=old')).response.headers.get('cache-control'),'public, max-age=300');
 const notModified=await call('/brand/logo',{headers:{'if-none-match':`W/"${F}"`}});
 assert.equal(notModified.response.status,304);
 const head=await call('/brand/logo',{method:'HEAD'});
 assert.equal(head.response.status,200);assert.equal(await head.response.text(),'');
 const webp=await call('/brand/logo',{tenants:[{logo_path:`${T}/${F}.webp`,logo_url:null}],file:WEBP,storageType:'image/webp'});
 assert.equal(webp.response.headers.get('content-type'),'image/webp');
});

test('never something else under an image type: wrong stored type, wrong bytes or a path that is no logo file give 404',async()=>{
 assert.equal((await call('/brand/logo',{storageType:'text/html'})).response.status,404);
 assert.equal((await call('/brand/logo',{file:new TextEncoder().encode('<svg onload=alert(1)>')})).response.status,404);
 assert.equal((await call('/brand/logo',{tenants:[{logo_path:`${T}/${F}.svg`,logo_url:null}]})).response.status,404);
 assert.equal((await call('/brand/logo',{tenants:[{logo_path:`${T}/../x.png`,logo_url:null}]})).calls.length,1,'no storage call for a bad path');
});

test('logo address: redirect (https only); no logo, no restaurant or an odd host: 404; failed lookup: 503 without caching',async()=>{
 const url=await call('/brand/logo',{tenants:[{logo_path:null,logo_url:'https://koefteman.de/images/logo.svg'}]});
 assert.equal(url.response.status,302);
 assert.equal(url.response.headers.get('location'),'https://koefteman.de/images/logo.svg');
 assert.equal((await call('/brand/logo',{tenants:[{logo_path:null,logo_url:'http://x.example/logo.png'}]})).response.status,404);
 assert.equal((await call('/brand/logo',{tenants:[{logo_path:null,logo_url:null}]})).response.status,404);
 assert.equal((await call('/brand/logo',{tenants:[]})).response.status,404);
 const odd=await call('/brand/logo',{host:'-bad.example'});
 assert.equal(odd.response.status,404);assert.equal(odd.calls.length,0);
 const failed=await call('/brand/logo',{restStatus:500});
 assert.equal(failed.response.status,503);assert.equal(failed.response.headers.get('cache-control'),'no-store');
 assert.equal((await call('/brand/logo',{cfg:{serviceRoleKey:''}})).response.status,503);
});

test('edge cache: a file read once is served from the cache by its name',async()=>{
 const store=new Map();
 const cache={match:async key=>store.get(key.url)?.clone(),put:async(key,res)=>{store.set(key.url,res)}};
 const first=await call('/brand/logo',{cfg:{cache}});
 assert.equal(first.calls.length,2);
 assert.deepEqual([...store.keys()],[`https://bestellen.example/__tenant-logo-cache/${T}/${F}.png`]);
 const second=await call('/brand/logo',{cfg:{cache}});
 assert.equal(second.calls.length,1,'storage read again');
 assert.deepEqual([...second.body],[...PNG]);
});
