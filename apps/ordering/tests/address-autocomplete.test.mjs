// Address autocomplete in the checkout (docs/ADRESS_AUTOVERVOLLSTAENDIGUNG.md): the ordering Worker proxies Google
// Places (New) so the browser never talks to Google; without GOOGLE_MAPS_API_KEY every route is switched off with no
// other call; each lookup is counted by consume_rate_limit_v1 (address_lookup); input is validated; a selected place
// becomes street, house number, postal code and city. Mocked Supabase and Google; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {loadWorker} from './load-worker.mjs';

const load=async path=>{
 const source=readFileSync(new URL(path,import.meta.url),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 return import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
};
const worker=await loadWorker();
const client=await load('../src/addressAutocomplete.ts');
// The field component, transpiled into a temp dir like tests/legal-pages.test.mjs; react resolves from the app.
const require=createRequire(new URL('../package.json',import.meta.url));
const dir=mkdtempSync(join(tmpdir(),'address-input-'));
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}));
for(const [file,out] of [['AddressInput.tsx','AddressInput.mjs'],['addressAutocomplete.ts','addressAutocomplete.mjs']]){
 const js=ts.transpileModule(readFileSync(new URL(`../src/${file}`,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
  .replace(/from ["']\.\/([A-Za-z]+)["']/g,"from './$1.mjs'")
  .replace(/from ["']lucide-react["']/g,`from '${pathToFileURL(require.resolve('lucide-react')).href}'`)
  .replace(/from ["']react\/jsx-runtime["']/g,`from '${pathToFileURL(require.resolve('react/jsx-runtime')).href}'`)
  .replace(/from ["']react["']/g,`from '${pathToFileURL(require.resolve('react')).href}'`);
 writeFileSync(join(dir,out),js);
}
const {StreetAddressInput}=await import(pathToFileURL(join(dir,'AddressInput.mjs')).href);
const fieldClient=await import(pathToFileURL(join(dir,'addressAutocomplete.mjs')).href);
const {createElement:h}=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const {JSDOM}=require('jsdom');

const KEY='AIzaSy-mock-key-for-tests';
const base={PAYMENT_MODE:'test',SUPABASE_URL:'https://supabase.mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',ASSETS:{fetch:()=>new Response('asset')}};
const env={...base,GOOGLE_MAPS_API_KEY:KEY};
const TENANT='22222222-2222-4222-8222-222222222222';
const SESSION='0f8fad5b-d9cb-469f-a165-70867728950e';
const PLACE='ChIJ2eUgeAK6j4ARbn5u_wAGqWA';
const IP='198.51.100.77';
const SHOP='https://bestellen.koefteman.example';
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const allowed=()=>ok({allowed:true,retryAfterSeconds:0});
// Each test uses its own restaurant address, so the Worker's per-isolate bias cache never hides a call.
let street=0;
const tenantRow=(over={})=>({address_line1:`Teststraße ${++street}`,postal_code:'10115',city:'Berlin',...over});
const suggestionsReply={suggestions:[
 {placePrediction:{placeId:PLACE,structuredFormat:{mainText:{text:'Hauptstraße 5'},secondaryText:{text:'Berlin, Deutschland'}}}},
 {placePrediction:{placeId:'bad id with spaces',structuredFormat:{mainText:{text:'Ungültig'}}}},
 {queryPrediction:{text:{text:'pizza'}}},
 {placePrediction:{placeId:'ChIJ_second_place_000',structuredFormat:{mainText:{text:'Hauptstraße'},secondaryText:{text:'10115 Berlin'}}}},
]};
const components=[
 {longText:'5',shortText:'5',types:['street_number']},
 {longText:'Hauptstraße',shortText:'Hauptstraße',types:['route']},
 {longText:'Mitte',shortText:'Mitte',types:['sublocality_level_1','sublocality','political']},
 {longText:'Berlin',shortText:'Berlin',types:['locality','political']},
 {longText:'Deutschland',shortText:'DE',types:['country','political']},
 {longText:'10115',shortText:'10115',types:['postal_code']},
];

// Runs one request against the Worker. Every outgoing request is recorded; replies maps a key (rpc name, 'tenants',
// 'searchText', 'autocomplete', 'details') to a Response factory.
async function call(path,{method='POST',body,headers={},environment=env,replies={}}={}){
 const calls=[],logs=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(String(input)),hdrs=Object.fromEntries(new Headers(init.headers).entries());
  const entry={url,method:init.method??'GET',headers:hdrs,body:init.body?JSON.parse(init.body):undefined};calls.push(entry);
  let key;
  if(url.host==='supabase.mock')key=url.pathname.startsWith('/rest/v1/rpc/')?url.pathname.slice('/rest/v1/rpc/'.length):url.pathname.slice('/rest/v1/'.length);
  else if(url.host==='places.googleapis.com')key=url.pathname==='/v1/places:searchText'?'searchText':url.pathname==='/v1/places:autocomplete'?'autocomplete':'details';
  else throw new Error('unexpected host '+url.host);
  entry.key=key;
  const reply=replies[key]??(key==='consume_rate_limit_v1'?allowed:key==='tenants'?()=>ok([tenantRow()]):null);
  if(!reply)throw new Error('unexpected request '+key);
  return reply(entry);
 };
 console.log=console.warn=console.error=line=>logs.push(String(line));
 try{
  const init={method,headers:{'cf-ray':'8b1c2d3e4f5a6b7c-FRA','cf-connecting-ip':IP,'user-agent':'Mozilla/5.0 Kunde','accept-language':'de-DE',
   'x-forwarded-for':IP,cookie:'a=b',origin:SHOP,'content-type':'application/json',...headers}};
  if(body!==undefined)init.body=typeof body==='string'?body:JSON.stringify(body);
  const res=await worker.fetch(new Request(`${SHOP}${path}`,init),environment);
  return {status:res.status,headers:res.headers,body:await res.json(),calls,logs,google:calls.filter(c=>c.url.host==='places.googleapis.com')};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}
const suggest=(over={},opts={})=>call('/api/address/autocomplete',{body:{tenantId:TENANT,input:'  Hauptstr 5 ',sessionToken:SESSION,...over},...opts});
const details=(over={},opts={})=>call('/api/address/details',{body:{tenantId:TENANT,placeId:PLACE,sessionToken:SESSION,...over},...opts});
const located=()=>ok({places:[{location:{latitude:52.53,longitude:13.38}}]});
const requestLine=logs=>JSON.parse(logs.find(l=>l.includes('"api_request"')));

// ---------- switched off ----------
test('without GOOGLE_MAPS_API_KEY every address route answers {enabled:false} with no other call',async()=>{
 const status=await call('/api/address/status',{method:'GET',environment:base});
 assert.equal(status.status,200);assert.deepEqual(status.body,{enabled:false});assert.equal(status.calls.length,0);
 assert.equal(status.headers.get('cache-control'),'no-store');
 for(const r of [await suggest({}, {environment:base}),await details({}, {environment:base})]){
  assert.equal(r.status,200);assert.deepEqual(r.body,{enabled:false});
  assert.equal(r.calls.length,0,'no limiter, no database, no Google call while switched off');
 }
 const empty=await call('/api/address/status',{method:'GET',environment:{...base,GOOGLE_MAPS_API_KEY:''}});
 assert.deepEqual(empty.body,{enabled:false});
});

test('with the key the status says enabled, without revealing the key; only GET or HEAD',async()=>{
 const r=await call('/api/address/status',{method:'GET'});
 assert.deepEqual(r.body,{enabled:true});assert.equal(r.calls.length,0);
 assert.ok(!JSON.stringify(r.body).includes(KEY));
 assert.equal((await call('/api/address/status',{method:'POST',body:{}})).status,405);
});

// ---------- suggestions ----------
test('suggestions: one Places Autocomplete (New) call in German, Germany only, biased to the restaurant, nothing from the browser forwarded',async()=>{
 const tenant=tenantRow({address_line1:'Torstraße 1'});
 const r=await suggest({},{replies:{tenants:()=>ok([tenant]),searchText:located,autocomplete:()=>ok(suggestionsReply)}});
 assert.equal(r.status,200);
 assert.deepEqual(r.body,{enabled:true,suggestions:[{placeId:PLACE,mainText:'Hauptstraße 5',secondaryText:'Berlin'},
  {placeId:'ChIJ_second_place_000',mainText:'Hauptstraße',secondaryText:'10115 Berlin'}]});
 assert.equal(r.headers.get('cache-control'),'no-store');
 assert.deepEqual(r.calls.map(c=>c.key),['consume_rate_limit_v1','tenants','searchText','autocomplete']);
 assert.deepEqual(r.calls[0].body,{p_action:'address_lookup',p_client_ip:IP});
 assert.match(r.calls[1].url.search,new RegExp(`id=eq.${TENANT}`));assert.match(r.calls[1].url.search,/is_active=eq.true/);
 const [bias,auto]=r.google;
 assert.deepEqual(bias.body,{textQuery:'Torstraße 1, 10115 Berlin',languageCode:'de',regionCode:'de',pageSize:1});
 assert.equal(bias.headers['x-goog-fieldmask'],'places.location');
 assert.equal(auto.method,'POST');
 assert.deepEqual(auto.body,{input:'Hauptstr 5',sessionToken:SESSION,languageCode:'de',regionCode:'de',includedRegionCodes:['de'],
  locationBias:{circle:{center:{latitude:52.53,longitude:13.38},radius:30000}}});
 for(const g of r.google){
  assert.equal(g.headers['x-goog-api-key'],KEY);
  // Google sees the Worker, not the visitor: no address, browser identity, language or cookie is passed on.
  assert.deepEqual(Object.keys(g.headers).filter(h=>!['x-goog-api-key','x-goog-fieldmask','content-type'].includes(h)),[]);
 }
 assert.equal(auto.headers['x-goog-fieldmask'],'suggestions.placePrediction.placeId,suggestions.placePrediction.structuredFormat');
 const line=requestLine(r.logs);
 assert.equal(line.route,'/api/address/autocomplete');assert.equal(line.status,200);assert.equal(line.tenantId,TENANT);
 for(const secret of ['Hauptstr',IP,KEY,'Torstraße'])assert.ok(!r.logs.some(l=>l.includes(secret)),`log contains ${secret}`);
});

test('suggestions: the restaurant location is looked up once and then reused; no address means no bias',async()=>{
 const tenant=tenantRow({address_line1:'Kastanienallee 9'});
 const replies={tenants:()=>ok([tenant]),searchText:located,autocomplete:()=>ok({suggestions:[]})};
 assert.equal((await suggest({},{replies})).google.length,2);
 const again=await suggest({input:'Hauptstraße 7'},{replies});
 assert.deepEqual(again.google.map(c=>c.key),['autocomplete']);
 assert.deepEqual(again.google[0].body.locationBias.circle.center,{latitude:52.53,longitude:13.38});
 const none=await suggest({},{replies:{tenants:()=>ok([{address_line1:null,postal_code:null,city:null}]),autocomplete:()=>ok({})}});
 assert.deepEqual(none.body,{enabled:true,suggestions:[]});
 assert.deepEqual(none.google.map(c=>c.key),['autocomplete']);assert.equal(none.google[0].body.locationBias,undefined);
 // A failed location lookup only drops the bias; suggestions still come.
 const failed=await suggest({},{replies:{searchText:()=>ok({error:{message:'denied'}},403),autocomplete:()=>ok(suggestionsReply)}});
 assert.equal(failed.status,200);assert.equal(failed.body.suggestions.length,2);
 assert.equal(failed.google[1].body.locationBias,undefined);
});

test('suggestions: over the limit the lookup is refused with 429 and nothing goes to Google',async()=>{
 const r=await suggest({},{replies:{consume_rate_limit_v1:()=>ok({allowed:false,retryAfterSeconds:120})}});
 assert.equal(r.status,429);assert.equal(r.headers.get('retry-after'),'120');assert.equal(r.body.code,'rate_limited');
 assert.deepEqual(r.calls.map(c=>c.key),['consume_rate_limit_v1']);
 // An unreachable limiter never blocks the customer.
 const down=await suggest({},{replies:{consume_rate_limit_v1:()=>{throw new TypeError('fetch failed')},searchText:located,autocomplete:()=>ok({suggestions:[]})}});
 assert.equal(down.status,200);
});

test('input is validated: length, tenant, session token, place id, method and origin',async()=>{
 const noGoogle=async(r,status)=>{assert.equal(r.status,status,JSON.stringify(r.body));assert.equal(r.google.length,0)};
 await noGoogle(await suggest({input:'ab'}),400);
 await noGoogle(await suggest({input:'x'.repeat(121)}),400);
 await noGoogle(await suggest({input:42}),400);
 await noGoogle(await suggest({tenantId:'not-a-uuid'}),400);
 await noGoogle(await suggest({sessionToken:'short'}),400);
 await noGoogle(await suggest({sessionToken:'x'.repeat(37)}),400);
 await noGoogle(await suggest({sessionToken:'has spaces in it ok?'}),400);
 await noGoogle(await call('/api/address/autocomplete',{body:'not json'}),400);
 await noGoogle(await details({placeId:'../places/other'}),400);
 await noGoogle(await details({placeId:'x'.repeat(513)}),400);
 await noGoogle(await call('/api/address/autocomplete',{method:'GET'}),405);
 const foreign=await suggest({},{headers:{origin:'https://other-shop.example'}});
 await noGoogle(foreign,403);assert.equal(foreign.calls.length,0,'a foreign origin is refused before the limiter');
 await noGoogle(await suggest({},{headers:{origin:'',['sec-fetch-site']:'cross-site'}}),403);
 const unknown=await suggest({},{replies:{tenants:()=>ok([])}});
 await noGoogle(unknown,404);
 const dbDown=await suggest({},{replies:{tenants:()=>ok({message:'down'},500)}});
 await noGoogle(dbDown,503);assert.equal(dbDown.body.enabled,true);
});

test('a Google failure is a 502 with a German hint to type by hand; the log names the status, never the reply or the key',async()=>{
 const rejected=await suggest({},{replies:{searchText:located,autocomplete:()=>ok({error:{message:`API key ${KEY} not valid`}},403)}});
 assert.equal(rejected.status,502);
 assert.deepEqual(rejected.body,{enabled:true,error:'Die Adresssuche ist gerade nicht verfügbar. Bitte gib die Adresse von Hand ein.'});
 const failure=JSON.parse(rejected.logs.find(l=>l.includes('address_lookup_failed')&&l.includes('autocomplete')));
 assert.equal(failure.status,403);assert.equal(failure.provider,'google');
 assert.equal(requestLine(rejected.logs).errorClass,'provider_rejected');
 assert.ok(!rejected.logs.some(l=>l.includes(KEY)||l.includes('not valid')));
 const down=await suggest({},{replies:{searchText:located,autocomplete:()=>ok({},503)}});
 assert.equal(requestLine(down.logs).errorClass,'provider_unavailable');
 const thrown=await details({},{replies:{details:()=>{throw new TypeError('network')}}});
 assert.equal(thrown.status,502);assert.equal(thrown.body.enabled,true);
});

// ---------- details and mapping ----------
test('details: Place Details (New) with the same session token, address components only; mapped to the checkout fields',async()=>{
 const r=await details({},{replies:{details:()=>ok({addressComponents:components})}});
 assert.equal(r.status,200);
 assert.deepEqual(r.body,{enabled:true,address:{street:'Hauptstraße',houseNumber:'5',postalCode:'10115',city:'Berlin'}});
 assert.deepEqual(r.calls.map(c=>c.key),['consume_rate_limit_v1','tenants','details']);
 const [g]=r.google;
 assert.equal(g.method,'GET');assert.equal(g.url.pathname,`/v1/places/${PLACE}`);
 assert.deepEqual(Object.fromEntries(g.url.searchParams),{languageCode:'de',regionCode:'de',sessionToken:SESSION});
 assert.deepEqual(g.headers,{'x-goog-api-key':KEY,'x-goog-fieldmask':'addressComponents'});
 assert.ok(!r.logs.some(l=>l.includes('Hauptstraße')||l.includes('10115')));
});

test('address mapping: missing parts stay empty, other city types are used, places outside Germany and non-addresses are refused',async()=>{
 const map=async addressComponents=>(await details({},{replies:{details:()=>ok({addressComponents})}})).body.address;
 const without=t=>components.filter(c=>!c.types.includes(t));
 assert.deepEqual(await map(without('street_number')),{street:'Hauptstraße',houseNumber:'',postalCode:'10115',city:'Berlin'});
 assert.deepEqual(await map([...without('locality'),{longText:'Teltow',shortText:'Teltow',types:['postal_town']}]),
  {street:'Hauptstraße',houseNumber:'5',postalCode:'10115',city:'Teltow'});
 assert.deepEqual(await map([...without('locality').filter(c=>!c.types.includes('sublocality_level_1')),{longText:'Gemeinde Nord',types:['administrative_area_level_3']}]).then(a=>a.city),'Gemeinde Nord');
 assert.equal(await map([...without('country'),{longText:'Österreich',shortText:'AT',types:['country']}]),null);
 assert.equal(await map([{longText:'Berlin',types:['locality']},{longText:'DE',shortText:'DE',types:['country']}]),null);
 assert.equal(await map(undefined),null);
 assert.equal((await map([...without('route'),{longText:'x'.repeat(400),types:['route']}])).street.length,120);
});

// ---------- the shop's client module ----------
const fakeFetch=(handler)=>{const calls=[];const f=async(path,init={})=>{calls.push({path,init,body:init.body?JSON.parse(init.body):undefined});return handler(path,init)};f.calls=calls;return f};

test('client: only the shop\'s own /api routes; disabled, limited or failing lookups give no suggestions',async()=>{
 const on=fakeFetch(path=>path==='/api/address/autocomplete'?ok({enabled:true,suggestions:[{placeId:PLACE,mainText:'Hauptstraße 5',secondaryText:'Berlin'},{placeId:1}]}):ok({}));
 assert.deepEqual(await client.suggestAddresses(TENANT,' Hauptstr ',SESSION,undefined,on),[{placeId:PLACE,mainText:'Hauptstraße 5',secondaryText:'Berlin'}]);
 assert.deepEqual(on.calls[0].body,{tenantId:TENANT,input:'Hauptstr',sessionToken:SESSION});
 assert.equal(on.calls[0].init.method,'POST');
 assert.deepEqual(await client.suggestAddresses(TENANT,'ab',SESSION,undefined,on),[]);assert.equal(on.calls.length,1,'too short: no request');
 assert.equal(await client.suggestAddresses(TENANT,'Hauptstr',SESSION,undefined,fakeFetch(()=>ok({enabled:false}))),null);
 assert.equal(await client.suggestAddresses(TENANT,'Hauptstr',SESSION,undefined,fakeFetch(()=>ok({error:'x',code:'rate_limited'},429))),null);
 assert.equal(await client.suggestAddresses(TENANT,'Hauptstr',SESSION,undefined,fakeFetch(()=>new Response('<html>',{status:502}))),null);
});

test('client: a looked-up address becomes the checkout fields; street and house number share one field',async()=>{
 const f=fakeFetch(()=>ok({enabled:true,address:{street:' Hauptstraße ',houseNumber:'5',postalCode:'10115',city:'Berlin'}}));
 const address=await client.lookUpAddress(TENANT,PLACE,SESSION,f);
 assert.deepEqual(address,{street:'Hauptstraße',houseNumber:'5',postalCode:'10115',city:'Berlin'});
 assert.equal(f.calls[0].path,'/api/address/details');assert.deepEqual(f.calls[0].body,{tenantId:TENANT,placeId:PLACE,sessionToken:SESSION});
 assert.equal(client.addressLine(address),'Hauptstraße 5');
 assert.equal(client.addressLine({street:'Hauptstraße',houseNumber:''}),'Hauptstraße');
 assert.equal(await client.lookUpAddress(TENANT,PLACE,SESSION,fakeFetch(()=>ok({enabled:true,address:null}))),null);
 assert.equal(await client.lookUpAddress(TENANT,PLACE,SESSION,fakeFetch(()=>ok({enabled:false}))),null);
});

test('client: the status is asked once per page; an error means switched off; session tokens fit Google\'s format',async()=>{
 client.resetAddressLookupStatus();
 const f=fakeFetch(()=>ok({enabled:true}));
 assert.equal(await client.addressLookupEnabled(f),true);assert.equal(await client.addressLookupEnabled(f),true);
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].path,'/api/address/status');
 client.resetAddressLookupStatus();
 assert.equal(await client.addressLookupEnabled(async()=>{throw new TypeError('offline')}),false);
 client.resetAddressLookupStatus();
 assert.equal(await client.addressLookupEnabled(fakeFetch(()=>ok({enabled:false}))),false);
 const tokens=new Set(Array.from({length:20},()=>client.newPlacesSession()));
 assert.equal(tokens.size,20);
 for(const token of tokens)assert.match(token,/^[A-Za-z0-9_-]{16,36}$/);
});

test('the field: until the Worker says enabled (and always without a key) it is the plain field, in the tree it keeps once enabled',()=>{
 const html=renderToStaticMarkup(h(StreetAddressInput,{tenantId:TENANT,className:'wide',label:'Straße & Hausnummer',value:'Torstraße 1',onChange(){},onSelect(){}}));
 assert.equal(html,'<div class="wide address-combobox"><div class="address-anchor"><label><span>Straße &amp; Hausnummer</span><input autoComplete="street-address" value="Torstraße 1"/></label></div></div>');
 assert.doesNotMatch(html,/role=|aria-/,'no combobox role or ARIA attributes while switched off');
});

// The cookie decision (docs/LEGAL_TEXTS.md): the browser loads nothing from Google and stores nothing. One whole
// address entry through the client module only reaches the shop's own relative /api/address/* routes, and no browser
// storage or cookie is written while it runs.
test('client: a whole address entry only calls the shop\'s own routes and writes no browser storage',async()=>{
 const writes=[];const storage=name=>({getItem:()=>null,setItem:k=>writes.push(`${name}:${k}`),removeItem:k=>writes.push(`${name}:-${k}`),clear:()=>writes.push(`${name}:clear`)});
 const saved={localStorage:globalThis.localStorage,sessionStorage:globalThis.sessionStorage,document:globalThis.document};
 const document={};Object.defineProperty(document,'cookie',{get:()=>'',set:v=>writes.push(`cookie:${v}`)});
 Object.assign(globalThis,{localStorage:storage('localStorage'),sessionStorage:storage('sessionStorage'),document});
 try{
  client.resetAddressLookupStatus();
  const f=fakeFetch(path=>path==='/api/address/status'?ok({enabled:true}):path==='/api/address/autocomplete'
   ?ok({enabled:true,suggestions:[{placeId:PLACE,mainText:'Torstraße 1',secondaryText:'Berlin'}]})
   :ok({enabled:true,address:{street:'Torstraße',houseNumber:'1',postalCode:'10119',city:'Berlin'}}));
  assert.equal(await client.addressLookupEnabled(f),true);
  const token=client.newPlacesSession();
  for(const input of ['Tor','Torst','Torstr'])await client.suggestAddresses(TENANT,input,token,undefined,f);
  const [suggestion]=await client.suggestAddresses(TENANT,'Torstraße 1',token,undefined,f);
  assert.deepEqual(await client.lookUpAddress(TENANT,suggestion.placeId,token,f),{street:'Torstraße',houseNumber:'1',postalCode:'10119',city:'Berlin'});
  assert.equal(f.calls.length,6);
  for(const call of f.calls){
   assert.match(call.path,/^\/api\/address\/(status|autocomplete|details)$/,'relative path on the shop itself');
   assert.ok(!JSON.stringify(call.init.headers??{}).toLowerCase().includes('google'));
  }
  assert.deepEqual(new Set(f.calls.filter(c=>c.body).map(c=>c.body.sessionToken)),new Set([token]),'one session token for the whole entry');
  assert.deepEqual(writes,[]);
 }finally{Object.assign(globalThis,saved);client.resetAddressLookupStatus()}
});

test('client: a looked-up part never clears what the customer typed; the hint names every part still missing',()=>{
 assert.deepEqual(client.fillPostalPlace({postalCode:'10119',city:'Berlin'},{postalCode:'',city:'Berlin'}),{postalCode:'10119',city:'Berlin'});
 assert.deepEqual(client.fillPostalPlace({postalCode:'10119',city:''},{postalCode:'10115',city:'Berlin'}),{postalCode:'10115',city:'Berlin'});
 const complete={street:'Torstraße',houseNumber:'1',postalCode:'10119',city:'Berlin'};
 assert.equal(client.addressHint(complete,complete),'');
 assert.equal(client.addressHint({...complete,houseNumber:''},complete),'Bitte ergänze Hausnummer.');
 assert.equal(client.addressHint({...complete,houseNumber:'',postalCode:''},{postalCode:'',city:'Berlin'}),'Bitte ergänze Hausnummer und PLZ.');
 assert.equal(client.addressHint({...complete,houseNumber:'',postalCode:''},{postalCode:'10119',city:'Berlin'}),'Bitte ergänze Hausnummer.','a typed PLZ is not missing');
 assert.equal(client.addressHint({street:'',houseNumber:'',postalCode:'10115',city:''},{postalCode:'10115',city:''}),'Bitte ergänze Straße, Hausnummer und Ort.');
});

// ---------- the field in a browser (jsdom) ----------
// Mounts the field with react-dom in a jsdom window; fetch answers the shop's /api/address/* routes from replies.
async function mountField(replies,{postalCode='',city=''}={}){
 const dom=new JSDOM('<!doctype html><body><div id="root"></div></body>',{pretendToBeVisual:true});
 const saved={};
 for(const key of ['window','document','navigator','HTMLElement','HTMLInputElement','Node','Event','FocusEvent','MouseEvent','KeyboardEvent','getComputedStyle','requestAnimationFrame','cancelAnimationFrame','fetch','IS_REACT_ACT_ENVIRONMENT']){
  saved[key]=Object.getOwnPropertyDescriptor(globalThis,key);
  const value=key==='fetch'?undefined:key==='IS_REACT_ACT_ENVIRONMENT'?true:dom.window[key];
  if(value!==undefined)Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
 }
 const calls=[];
 globalThis.fetch=async(path,init={})=>{calls.push(String(path));const reply=replies[String(path)];if(!reply)throw new TypeError('offline');return reply(init.body?JSON.parse(init.body):undefined)};
 fieldClient.resetAddressLookupStatus();
 const {act,useState}=require('react');
 const {createRoot}=require('react-dom/client');
 const fields={};
 function Checkout(){
  const [street,setStreet]=useState(''),[postal,setPostal]=useState(postalCode),[town,setTown]=useState(city);
  Object.assign(fields,{street,postalCode:postal,city:town});
  return h(StreetAddressInput,{tenantId:TENANT,className:'wide',label:'Straße & Hausnummer',value:street,onChange:setStreet,
   onSelect:a=>{const filled=fieldClient.fillPostalPlace({postalCode:postal,city:town},a);setPostal(filled.postalCode);setTown(filled.city);return filled}});
 }
 const root=createRoot(dom.window.document.getElementById('root'));
 await act(async()=>{root.render(h(Checkout))});
 const input=dom.window.document.querySelector('input');
 const wait=ms=>act(()=>new Promise(resolve=>setTimeout(resolve,ms)));
 return {
  dom,input,fields,calls,wait,
  list:()=>dom.window.document.querySelector('[role="listbox"]'),
  hint:()=>dom.window.document.querySelector('.address-hint')?.textContent??'',
  async type(text){await act(async()=>{input.focus();Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value').set.call(input,text);input.dispatchEvent(new dom.window.Event('input',{bubbles:true}))})},
  async blur(){await act(async()=>{input.blur()})},
  async key(key){await act(async()=>{input.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}))})},
  async click(el){await act(async()=>{el.dispatchEvent(new dom.window.MouseEvent('mousedown',{bubbles:true,cancelable:true}));el.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true}))})},
  async unmount(){await act(async()=>root.unmount());for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}fieldClient.resetAddressLookupStatus();dom.window.close()},
 };
}
const enabledReply=()=>ok({enabled:true});
const torstrasse=()=>ok({enabled:true,suggestions:[{placeId:PLACE,mainText:'Torstraße',secondaryText:'Berlin'}]});

test('the field: leaving it before the suggestions arrive keeps the list closed',async()=>{
 const field=await mountField({'/api/address/status':enabledReply,'/api/address/autocomplete':torstrasse});
 try{
  assert.equal(field.input.getAttribute('role'),'combobox');
  await field.type('Torstraße');await field.wait(400);
  assert.ok(field.list(),'focused: the suggestions open');
  await field.type('Musterstraße 12');await field.blur();await field.wait(400);
  assert.equal(field.list(),null,'after Tab no list opens over PLZ and Ort');
  assert.equal(field.calls.filter(p=>p==='/api/address/autocomplete').length,1,'the pending lookup is dropped');
 }finally{await field.unmount()}
});

test('the field: Escape dismisses the list for good, also while newer suggestions are on their way',async()=>{
 const field=await mountField({'/api/address/status':enabledReply,'/api/address/autocomplete':torstrasse});
 try{
  await field.type('Torstr');await field.wait(400);
  assert.ok(field.list(),'the suggestions open');
  await field.type('Torstra');await field.key('Escape');
  assert.equal(field.list(),null,'Escape closes the list');
  await field.wait(400);
  assert.equal(field.list(),null,'the newer lookup does not bring it back');
  await field.type('Torstraß');await field.key('Escape');await field.wait(400);
  assert.equal(field.list(),null,'Escape before the first list appears also stops it');
  assert.equal(field.calls.filter(p=>p==='/api/address/autocomplete').length,1);
  await field.type('Torstraße');await field.wait(400);
  assert.ok(field.list(),'typing on suggests again');
 }finally{await field.unmount()}
});

test('the field: a street without PLZ keeps the PLZ the customer typed; the hint names what is still missing',async()=>{
 const field=await mountField({'/api/address/status':enabledReply,'/api/address/autocomplete':torstrasse,
  '/api/address/details':()=>ok({enabled:true,address:{street:'Torstraße',houseNumber:'',postalCode:'',city:'Berlin'}})},{postalCode:'10119'});
 try{
  await field.type('Torstr');await field.wait(400);
  await field.click(field.list().querySelector('[role="option"]'));await field.wait(0);
  assert.deepEqual({...field.fields},{street:'Torstraße',postalCode:'10119',city:'Berlin'});
  assert.equal(field.hint(),'Bitte ergänze Hausnummer.');
 }finally{await field.unmount()}
 const bare=await mountField({'/api/address/status':enabledReply,'/api/address/autocomplete':()=>ok({enabled:true,suggestions:[{placeId:PLACE,mainText:'10115 Berlin',secondaryText:''}]}),
  '/api/address/details':()=>ok({enabled:true,address:{street:'',houseNumber:'',postalCode:'10115',city:''}})},{city:'Berlin'});
 try{
  await bare.type('10115');await bare.wait(400);
  await bare.click(bare.list().querySelector('[role="option"]'));await bare.wait(0);
  assert.deepEqual({...bare.fields},{street:'10115 Berlin',postalCode:'10115',city:'Berlin'},'no street from Google: the chosen text stays in the field');
  assert.equal(bare.hint(),'Bitte ergänze Straße und Hausnummer.');
 }finally{await bare.unmount()}
});
