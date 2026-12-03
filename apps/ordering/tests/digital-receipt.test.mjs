// Digitaler Bon (docs/KUNDENDISPLAY.md "Digitaler Bon", migration 202611291431_customer_display_receipt_qr.sql): the
// page behind the Kundendisplay's QR code, <shop>/beleg#<token>. The token only from the fragment; one anon lookup without
// session or cookie; the receipt (lines, options, deposit, total, VAT per rate, payment, number, date, HelloCash number
// and TSE data) and never customer data; the Worker's noindex/no-referrer/no-store headers; the light build entry.
// Mocked fetch and assets; synthetic data only, no network. The RPC itself: supabase/tests/customer_display/03_receipt_checks.sql.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {loadModule} from '../../admin/tests/load-module.mjs';
import {loadWorker} from './load-worker.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {createElement:h}=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const R=await loadModule('../../ordering/src/digitalReceipt.ts');
const {default:DigitalReceiptPage}=await loadModule('../../ordering/src/DigitalReceiptPage.tsx');
const worker=await loadWorker();
const plain=html=>html.replace(/<[^>]+>/g,' ').replace(/&#x27;/g,"'").replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/\s+/g,' ');

const TOKEN='Ab3_xY9-Kq2LmN4pQr5StU6vWx7Yz8A0';
// What get_digital_receipt_v1 answers, plus fields a careless answer could carry: none of them may reach the page.
const CUSTOMER=['Max Mustermann','0170 1234567','max@example.test','Musterweg 1','Klingel defekt','für Max','cust-42'];
const ANSWER={ok:true,receipt:{
 business:{name:'Köfteman',addressLine1:'Hauptstraße 5',addressLine2:null,postalCode:'61231',city:'Bad Nauheim'},
 orderNumber:'48240',createdAt:'2026-11-29T13:31:00Z',timezone:'Europe/Berlin',currency:'EUR',orderType:'pickup',
 paymentMethod:'card',paymentStatus:'paid',cancelled:false,
 items:[{name:'Köfte im Brot',quantity:2,unitCents:850,lineTotalCents:1700,taxRate:7,depositCents:0,
   options:[{id:'o-1',name:'Knoblauch',price_delta_cents:0,group_id:'g-1',tax_rate:7}],preparation_note:'für Max'},
  {name:'Ayran',quantity:1,unitCents:210,lineTotalCents:210,taxRate:7,depositCents:25,options:[]}],
 totalCents:1935,deliveryFeeCents:0,discountCents:0,depositCents:25,
 vatBreakdown:{rates:[{rate:7,grossCents:1910,netCents:1785,vatCents:125},{rate:19,grossCents:25,netCents:21,vatCents:4}],grossCents:1935,netCents:1806,vatCents:129},
 cashRegister:{number:'1042',testMode:false,url:'https://myhellocash.com/beleg/abc',tse:[{label:'TSE-Seriennummer',value:'tse-77'},{label:'Transaktion',value:'551'}]},
 expiresAt:'2027-02-27T13:31:00Z',
 customerName:'Max Mustermann',customerPhone:'0170 1234567',customerEmail:'max@example.test',deliveryAddress:'Musterweg 1',notes:'Klingel defekt',customerId:'cust-42'}};

test('path and token: /beleg on every shop host; the token only from the fragment, 32 characters base64url',()=>{
 assert.equal(R.DIGITAL_RECEIPT_PATH,'/beleg');
 for(const path of ['/beleg','/beleg/','/Beleg'])assert.ok(R.isDigitalReceiptPath(path),path);
 for(const path of ['/','/belege','/beleg/x','/api/beleg'])assert.ok(!R.isDigitalReceiptPath(path),path);
 assert.equal(R.receiptTokenFromHash('#'+TOKEN),TOKEN);
 for(const bad of ['','#','#short','#'+TOKEN+'x','#'+TOKEN.slice(0,31)+'=','#'+TOKEN.slice(0,31)+'/'])assert.equal(R.receiptTokenFromHash(bad),null,bad);
});

test('lookup: one anon RPC with the token, no session, no cookie, no Referer',async()=>{
 const calls=[];
 const answer=await R.loadDigitalReceipt({url:'https://supabase.mock/',anonKey:'anon-mock'},TOKEN,async(input,init)=>{calls.push({input,init});return {ok:true,json:async()=>ANSWER}});
 assert.equal(answer.state,'ok');
 assert.equal(calls.length,1);
 assert.equal(calls[0].input,'https://supabase.mock/rest/v1/rpc/get_digital_receipt_v1');
 assert.deepEqual(JSON.parse(calls[0].init.body),{p_token:TOKEN});
 assert.deepEqual(Object.keys(calls[0].init.headers).sort(),['apikey','content-type'],'no authorization header');
 assert.equal(calls[0].init.credentials,'omit');
 assert.equal(calls[0].init.referrerPolicy,'no-referrer');
 assert.deepEqual(await R.loadDigitalReceipt({url:'https://supabase.mock',anonKey:'anon-mock'},TOKEN,async()=>({ok:false,json:async()=>null})),{state:'error'});
 assert.deepEqual(await R.loadDigitalReceipt({url:'https://supabase.mock',anonKey:'anon-mock'},TOKEN,async()=>{throw new Error('offline')}),{state:'error'});
 assert.deepEqual(await R.loadDigitalReceipt({},TOKEN,async()=>{throw new Error('not called')}),{state:'error'});
});

test('answers: not found / expired, rate-limited, unreadable',()=>{
 assert.deepEqual(R.parseReceiptAnswer({ok:false,reason:'not_found'}),{state:'not_found'});
 assert.deepEqual(R.parseReceiptAnswer({ok:false,reason:'rate_limited',retryAfterSeconds:125}),{state:'rate_limited',retryAfterSeconds:125});
 assert.deepEqual(R.parseReceiptAnswer(null),{state:'error'});
 assert.deepEqual(R.parseReceiptAnswer({ok:true,receipt:{}}),{state:'error'});
 assert.match(plain(renderToStaticMarkup(h(DigitalReceiptPage,{answer:{state:'not_found'}}))),/gibt es nicht \(mehr\)/);
 assert.match(plain(renderToStaticMarkup(h(DigitalReceiptPage,{answer:{state:'rate_limited',retryAfterSeconds:125}}))),/in 3 Min\. erneut/);
 assert.match(plain(renderToStaticMarkup(h(DigitalReceiptPage,{answer:{state:'error'}}))),/nicht geladen/);
});

test('page: business, number, date, lines with options, deposit, total, VAT per rate, payment, HelloCash number and TSE data; never customer data',()=>{
 const parsed=R.parseReceiptAnswer(ANSWER);
 assert.equal(parsed.state,'ok');
 for(const text of CUSTOMER)assert.ok(!JSON.stringify(parsed).includes(text),`${text} kept`);
 const html=renderToStaticMarkup(h(DigitalReceiptPage,{answer:parsed}));
 const t=plain(html);
 for(const text of ['Köfteman','Hauptstraße 5','61231 Bad Nauheim','Nr. 48240','29.11.2026, 14:31','2 × Köfte im Brot','+ Knoblauch','je 8,50 €','17,00 €',
  '1 × Ayran','2,10 €','Pfand','0,25 €','Summe','19,35 €','7 %','17,85 €','1,25 €','19,10 €','19 %','Karte · bezahlt','Kassenbeleg','Nr. 1042','TSE-Seriennummer','tse-77',
  'Papierbon','27.02.2027'])assert.ok(t.includes(text),text);
 assert.ok(html.includes('href="https://myhellocash.com/beleg/abc"'),'HelloCash link');
 for(const text of CUSTOMER)assert.ok(!t.includes(text),`${text} shown`);
 assert.ok(!t.includes('Testbeleg')&&!t.includes('storniert'));
});

test('page: a test receipt says so; a cancelled order says so and has no HelloCash link; no VAT breakdown → "inkl. MwSt."',()=>{
 const r=structuredClone(ANSWER.receipt);
 r.cancelled=true;r.cashRegister={number:'1042',testMode:true,url:null,tse:[]};r.vatBreakdown=null;
 const t=plain(renderToStaticMarkup(h(DigitalReceiptPage,{answer:R.parseReceiptAnswer({ok:true,receipt:r})})));
 for(const text of ['Diese Bestellung wurde storniert.','Testbeleg','inkl. MwSt.'])assert.ok(t.includes(text),text);
 assert.ok(!t.includes('Kassenbeleg (HelloCash) öffnen'));
 const noLink={...structuredClone(ANSWER.receipt),cashRegister:{number:null,testMode:false,url:'javascript:alert(1)',tse:[]}};
 const html=renderToStaticMarkup(h(DigitalReceiptPage,{answer:R.parseReceiptAnswer({ok:true,receipt:noLink})}));
 assert.ok(!html.includes('javascript:'),'only https links');
});

function assets(){
 const seen=[];
 return {seen,env:{SUPABASE_URL:'https://supabase.mock',SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',PAYMENT_MODE:'test',
  ASSETS:{fetch:async input=>{const url=new URL(input instanceof Request?input.url:String(input));seen.push(url.pathname);
   return new Response('<!doctype html><title>Dein Bon</title>',{headers:{'content-type':'text/html','cache-control':'public, max-age=3600'}})}}}};
}

test('Worker: GET /beleg serves beleg.html with noindex, no Referer, no cache, no frame; other methods 405',async()=>{
 for(const path of ['/beleg','/beleg/']){
  const a=assets();
  const res=await worker.fetch(new Request(`https://koefteman.de${path}`),a.env);
  assert.equal(res.status,200,path);
  assert.deepEqual(a.seen,['/beleg']);
  assert.match(res.headers.get('x-robots-tag'),/noindex/);
  assert.equal(res.headers.get('referrer-policy'),'no-referrer');
  assert.equal(res.headers.get('cache-control'),'no-store');
  assert.equal(res.headers.get('x-frame-options'),'DENY');
  assert.match(await res.text(),/Dein Bon/);
 }
 const a=assets();
 const res=await worker.fetch(new Request('https://pizza-beispiel.de/beleg'),a.env);
 assert.equal(res.status,200,'every shop host has the page');
 const post=assets();
 assert.equal((await worker.fetch(new Request('https://koefteman.de/beleg',{method:'POST'}),post.env)).status,405);
 assert.deepEqual(post.seen,[]);
});

test('build: beleg.html is its own light entry (noindex), without the shop, supabase-js or tracking',{timeout:600000},async()=>{
 const {build}=await import('vite');
 const root=fileURLToPath(new URL('..',import.meta.url));
 // The entries in vite.config.ts are relative to the app's folder, as under `pnpm build`.
 const cwd=process.cwd();process.chdir(root);
 let result;try{result=await build({root,logLevel:'silent',build:{write:false}})}finally{process.chdir(cwd)}
 const output=(Array.isArray(result)?result:[result]).flatMap(r=>r.output);
 const file=name=>output.find(o=>o.fileName===name);
 const page=file('beleg.html');
 assert.ok(page,'dist/beleg.html missing');
 const html=String(page.source);
 assert.ok(html.includes('name="robots" content="noindex'),'noindex meta');
 assert.ok(html.includes('name="referrer" content="no-referrer"'),'referrer meta');
 const src=html.match(/<script type="module"[^>]*src="\/([^"]+)"/)[1];
 const seen=new Set();const walk=name=>{if(seen.has(name))return;seen.add(name);const f=file(name);for(const next of [...f.imports,...f.dynamicImports])walk(next)};
 walk(src);
 const modules=[...seen].flatMap(name=>file(name).moduleIds.map(id=>id.split('?')[0].replace(/\\/g,'/')));
 assert.ok(modules.some(id=>id.endsWith('/src/DigitalReceiptPage.tsx')),'the receipt is not bundled');
 for(const forbidden of ['/src/main.tsx','/src/OrderingApp.tsx','/src/adPixels.ts','/src/consent.ts','@supabase/supabase-js'])
  assert.ok(!modules.some(id=>id.includes(forbidden)),`the receipt page bundles ${forbidden}`);
});
