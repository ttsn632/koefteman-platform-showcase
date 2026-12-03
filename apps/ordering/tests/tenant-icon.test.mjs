// Tenant icon on the restaurant's domains (docs/MANDANTEN_ICON.md): both Workers answer the icon routes before
// anything else (Cloudflare runs them first for these paths), the shop for the host's restaurant and the admin for
// ?tenant=, and both pages link them (the manifest only in the shop). Route details: packages/branding/tests/icons.test.mjs.
// Mocked Supabase; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {loadModule} from '../../admin/tests/load-module.mjs';

const T='cafe0000-0000-4000-8000-00000000f00d',SET='f00d0000-0000-4000-8000-0000000001c0';
const workers={ordering:(await loadModule('../../ordering/src/worker.ts')).default,admin:(await loadModule('../../admin/src/worker.ts')).default};
const envs={ordering:{SUPABASE_URL:'https://supabase.mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock'},admin:{VITE_SUPABASE_URL:'https://supabase.mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock'}};
const PNG=new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1,2]);
const load=app=>JSON.parse(readFileSync(new URL(`../../${app}/wrangler.jsonc`,import.meta.url),'utf8').replace(/^\s*\/\/.*$/gm,''));

async function get(app,url){
 const calls=[],assets=[],previous=globalThis.fetch;
 globalThis.fetch=async(target)=>{target=String(target);calls.push(target);
  return target.includes('/rest/v1/')?Response.json([{id:T,name:'Köfteman',icon_path:`${T}/${SET}`}]):new Response(PNG,{headers:{'content-type':'image/png'}})};
 try{
  const response=await workers[app].fetch(new Request(url),{...envs[app],ASSETS:{fetch:req=>{assets.push(req.url);return new Response('asset')}}});
  return {response,calls,assets};
 }finally{globalThis.fetch=previous}
}

test('shop Worker: the icon of the restaurant whose domain is the host; the app is untouched',async()=>{
 const {response,calls,assets}=await get('ordering','https://koefteman.de/icons/icon-180.png');
 assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'image/png');
 assert.match(calls[0],/tenants\?domain=eq\.koefteman\.de&is_active=eq\.true/);
 assert.equal(calls[1],`https://supabase.mock/storage/v1/object/authenticated/tenant-icons/${T}/${SET}-180.png`);
 assert.equal(assets.length,0);
 const manifest=await (await get('ordering','https://koefteman.de/manifest.webmanifest')).response.json();
 assert.equal(manifest.name,'Köfteman');
 const page=await get('ordering','https://koefteman.de/');
 assert.equal(await page.response.text(),'asset');assert.equal(page.calls.length,0,'pages make no icon lookup');
});

test('admin Worker: the icon of ?tenant=, the platform icon without it',async()=>{
 const {response,calls}=await get('admin',`https://admin.koefteman.example/icons/icon-32.png?tenant=${T}&v=${SET}`);
 assert.equal(response.headers.get('cache-control'),'public, max-age=31536000, immutable');
 assert.match(calls[0],new RegExp(`tenants\\?id=eq\\.${T}&`));
 const plain=await get('admin','https://admin.koefteman.example/favicon.ico');
 assert.equal(plain.response.headers.get('content-type'),'image/png');assert.equal(plain.calls.length,0);
 const manifest=await get('admin',`https://admin.koefteman.example/manifest.webmanifest?tenant=${T}`);
 assert.equal(await manifest.response.text(),'asset','no admin manifest');assert.equal(manifest.calls.length,0);
});

test('both pages link tab icon and home-screen icon, the shop also its manifest; Cloudflare runs the Worker first for them',()=>{
 const expected={
  ordering:{links:{icon:'/icons/icon-32.png','apple-touch-icon':'/icons/icon-180.png',manifest:'/manifest.webmanifest'},first:['/api/*','/icons/*','/favicon.ico','/manifest.webmanifest','/brand/*','/schueler','/gewinnspiel','/beleg','/beleg/']},
  admin:{links:{icon:'/icons/icon-32.png','apple-touch-icon':'/icons/icon-180.png'},first:true},
 };
 for(const [app,{links,first}] of Object.entries(expected)){
  const head=new JSDOM(readFileSync(new URL(`../../${app}/index.html`,import.meta.url),'utf8')).window.document.head;
  const linked=Object.fromEntries([...head.querySelectorAll('link[rel="icon"],link[rel="apple-touch-icon"],link[rel="manifest"]')].map(l=>[l.rel,l.getAttribute('href')]));
  assert.deepEqual(linked,links,app);
  assert.deepEqual(load(app).assets.run_worker_first,first,app);
 }
 // The raffle's light page (gewinnspiel.html, docs/GEWINNSPIEL.md) links the same icons and manifest as the shop.
 const raffle=new JSDOM(readFileSync(new URL('../../ordering/gewinnspiel.html',import.meta.url),'utf8')).window.document.head;
 assert.deepEqual(Object.fromEntries([...raffle.querySelectorAll('link[rel="icon"],link[rel="apple-touch-icon"],link[rel="manifest"]')].map(l=>[l.rel,l.getAttribute('href')])),expected.ordering.links,'gewinnspiel');
});
