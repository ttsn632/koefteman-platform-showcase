// Tenant icon routes of the shop and admin Workers (src/icons.ts, docs/MANDANTEN_ICON.md): which restaurant a request
// is for, the platform icon as fallback, the missing-size fallback to the 512 file, caching (versioned URLs immutable,
// plain URLs revalidated with an ETag) and the manifest. Mocked PostgREST and Storage; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const icons=await load('icons.ts');
const {PLATFORM_ICONS,PLATFORM_ICON_VERSION}=await load('platformIcons.ts');
const {iconResponse,iconRoute,ICON_ROUTES}=icons;

const T='cafe0000-0000-4000-8000-00000000f00d';
const SET='f00d0000-0000-4000-8000-0000000001c0';
const PNG=size=>new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,size&255,size>>8]);
const config={supabaseUrl:'https://supabase.mock/',serviceRoleKey:'service-mock'};

// tenants: rows PostgREST returns; files: object names Storage has.
async function call(path,{app='shop',tenants=[{id:T,name:'Köfteman',icon_path:`${T}/${SET}`}],files=[32,180,192,512].map(s=>`${T}/${SET}-${s}.png`),
 restStatus=200,storageType='image/png',headers={},method='GET',host='bestellen.example',cfg={}}={}){
 const calls=[],previous=globalThis.fetch;
 globalThis.fetch=async(url,init={})=>{
  url=String(url);calls.push({url,headers:init.headers});
  if(url.includes('/rest/v1/'))return new Response(JSON.stringify(tenants),{status:restStatus,headers:{'content-type':'application/json'}});
  const name=decodeURIComponent(url.split('/storage/v1/object/authenticated/tenant-icons/')[1]??'');
  if(!files.includes(name))return new Response('{"error":"not_found"}',{status:400,headers:{'content-type':'application/json'}});
  return new Response(PNG(Number(name.match(/-(\d+)\.png$/)[1])),{headers:{'content-type':storageType}});
 };
 try{
  const response=await iconResponse(new Request(`https://${host}${path}`,{method,headers}),{app,...config,...cfg});
  return {response,calls,body:response&&response.status===200&&method==='GET'?new Uint8Array(await response.arrayBuffer()):null};
 }finally{globalThis.fetch=previous}
}
const platform=size=>Uint8Array.from(atob(PLATFORM_ICONS[size]),c=>c.charCodeAt(0));

test('only the icon routes are answered; every other path is left to the app',async()=>{
 assert.deepEqual(ICON_ROUTES,['/favicon.ico','/icons/icon-32.png','/icons/icon-180.png','/icons/icon-192.png','/icons/icon-512.png','/manifest.webmanifest']);
 assert.deepEqual(iconRoute('/favicon.ico'),{kind:'icon',size:32});
 assert.deepEqual(iconRoute('/icons/icon-180.png'),{kind:'icon',size:180});
 for(const path of ['/','/icons/icon-64.png','/icons/icon-32.png/x','/api/config','/images/logo.svg'])assert.equal(iconRoute(path),null,path);
 const {response,calls}=await call('/api/config');
 assert.equal(response,null);assert.equal(calls.length,0);
 assert.equal((await call('/icons/icon-32.png',{method:'POST'})).response.status,405);
});

test('shop: the active restaurant whose domain is the host, read with the service role',async()=>{
 const {response,calls,body}=await call('/icons/icon-180.png');
 assert.equal(response.status,200);
 assert.equal(response.headers.get('content-type'),'image/png');
 assert.equal(response.headers.get('x-content-type-options'),'nosniff');
 assert.deepEqual([...body],[...PNG(180)]);
 assert.equal(calls[0].url,'https://supabase.mock/rest/v1/tenants?domain=eq.bestellen.example&is_active=eq.true&select=id,name,icon_path&limit=1');
 assert.equal(calls[0].headers.authorization,'Bearer service-mock');
 assert.equal(calls[1].url,`https://supabase.mock/storage/v1/object/authenticated/tenant-icons/${T}/${SET}-180.png`);
 assert.deepEqual([...(await call('/favicon.ico')).body],[...PNG(32)],'favicon.ico is the 32 icon');
});

test('a plain URL is revalidated after five minutes; the current ?v= is immutable; If-None-Match gets 304',async()=>{
 const plain=(await call('/icons/icon-32.png')).response;
 assert.equal(plain.headers.get('cache-control'),'public, max-age=300');
 assert.equal(plain.headers.get('etag'),`"${SET}-32"`);
 assert.equal((await call(`/icons/icon-32.png?v=${SET}`)).response.headers.get('cache-control'),'public, max-age=31536000, immutable');
 assert.equal((await call('/icons/icon-32.png?v=00000000-0000-4000-8000-000000000000')).response.headers.get('cache-control'),'public, max-age=300','an old version is not pinned');
 const again=await call('/icons/icon-32.png',{headers:{'if-none-match':`W/"${SET}-32"`}});
 assert.equal(again.response.status,304);assert.equal(again.response.headers.get('etag'),`"${SET}-32"`);
 const head=await call('/icons/icon-32.png',{method:'HEAD'});
 assert.equal(head.response.status,200);assert.equal(await head.response.text(),'');
});

test('a size the set lacks (API upload of the 512 file only) is served from the 512 file',async()=>{
 const {body,response}=await call('/icons/icon-32.png',{files:[`${T}/${SET}-512.png`]});
 assert.deepEqual([...body],[...PNG(512)]);
 assert.equal(response.headers.get('etag'),`"${SET}-32"`);
});

test('without an icon, an unknown host, a failing lookup or a non-PNG file: the neutral platform icon',async()=>{
 const none=await call('/icons/icon-192.png',{tenants:[{id:T,name:'Köfteman',icon_path:null}]});
 assert.deepEqual([...none.body],[...platform(192)]);
 assert.equal(none.response.headers.get('etag'),`"${PLATFORM_ICON_VERSION}-192"`);
 assert.equal(none.calls.length,1,'no Storage call without an icon');
 assert.equal((await call(`/icons/icon-192.png?v=${PLATFORM_ICON_VERSION}`,{tenants:[{id:T,name:'Köfteman',icon_path:null}]})).response.headers.get('cache-control'),'public, max-age=31536000, immutable');
 assert.deepEqual([...(await call('/icons/icon-32.png',{tenants:[]})).body],[...platform(32)]);
 const failed=await call(`/icons/icon-32.png?v=${PLATFORM_ICON_VERSION}`,{restStatus:503});
 assert.deepEqual([...failed.body],[...platform(32)]);
 assert.equal(failed.response.headers.get('cache-control'),'public, max-age=60','a guess is never cached long');
 assert.deepEqual([...(await call('/icons/icon-32.png',{cfg:{serviceRoleKey:''}})).body],[...platform(32)]);
 assert.deepEqual([...(await call('/icons/icon-32.png',{storageType:'text/html'})).body],[...platform(32)],'only PNG files are passed on');
 assert.deepEqual([...(await call('/icons/icon-32.png',{files:[]})).body],[...platform(32)],'missing files');
});

test('admin: the restaurant in ?tenant= (suspended ones too); without it the platform icon and no lookup',async()=>{
 const {calls,body}=await call(`/icons/icon-180.png?tenant=${T}`,{app:'admin',host:'admin.example'});
 assert.deepEqual([...body],[...PNG(180)]);
 assert.equal(calls[0].url,`https://supabase.mock/rest/v1/tenants?id=eq.${T}&select=id,name,icon_path&limit=1`);
 for(const query of ['','?tenant=not-a-uuid',`?tenant=${T}'`]){
  const plain=await call(`/icons/icon-180.png${query}`,{app:'admin',host:'admin.example'});
  assert.deepEqual([...plain.body],[...platform(180)],query);assert.equal(plain.calls.length,0,query);
 }
});

test('shop manifest: the restaurant\'s name and versioned 192/512 icons; display browser; platform name without a restaurant',async()=>{
 const shop=await call('/manifest.webmanifest');
 assert.equal(shop.response.headers.get('content-type'),'application/manifest+json');
 assert.equal(shop.response.headers.get('cache-control'),'public, max-age=300');
 const manifest=JSON.parse(new TextDecoder().decode(shop.body));
 assert.deepEqual(manifest,{name:'Köfteman',short_name:'Köfteman',start_url:'/',scope:'/',display:'browser',background_color:'#ffffff',theme_color:'#ffffff',
  icons:[{src:`/icons/icon-192.png?v=${SET}`,sizes:'192x192',type:'image/png',purpose:'any'},{src:`/icons/icon-512.png?v=${SET}`,sizes:'512x512',type:'image/png',purpose:'any'}]});
 const etag=shop.response.headers.get('etag');
 assert.equal((await call('/manifest.webmanifest',{headers:{'if-none-match':etag}})).response.status,304);
 const noShop=JSON.parse(new TextDecoder().decode((await call('/manifest.webmanifest',{tenants:[]})).body));
 assert.equal(noShop.name,'Bestellen');assert.equal(noShop.icons[1].src,`/icons/icon-512.png?v=${PLATFORM_ICON_VERSION}`);
});

test('admin: no manifest, the path is left to the app (its home-screen app keeps opening standalone)',async()=>{
 for(const query of ['',`?tenant=${T}`]){
  const {response,calls}=await call(`/manifest.webmanifest${query}`,{app:'admin',host:'admin.example'});
  assert.equal(response,null,query);assert.equal(calls.length,0,query);
 }
});

test('icon files are kept in the edge cache by name, so a repeat request does not reach Storage',async()=>{
 const store=new Map(),cache={match:async key=>store.get(key.url)?.clone(),put:async(key,res)=>{store.set(key.url,res)}};
 const first=await call('/icons/icon-512.png',{cfg:{cache}});
 assert.equal(first.calls.length,2);
 const second=await call('/icons/icon-512.png',{cfg:{cache}});
 assert.equal(second.calls.length,1,'only the restaurant lookup');
 assert.deepEqual([...second.body],[...PNG(512)]);
});

test('the platform icon is a PNG in every size and carries no restaurant branding',async()=>{
 for(const size of [32,180,192,512]){
  const bytes=platform(size),view=new DataView(bytes.buffer);
  assert.deepEqual([...bytes.slice(1,4)],[0x50,0x4e,0x47]);
  assert.equal(view.getUint32(16),size);assert.equal(view.getUint32(20),size);
 }
});
