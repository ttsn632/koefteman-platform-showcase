// DEV-014 legal pages: routes, the HTML sanitizer for untrusted provider/pasted texts, server-side rendering
// of the pages (text and missing-text placeholder), the checkout notice and order button, and the cookie
// decision guard (storage writers driven against recording fakes).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {loadModule} from '../../admin/tests/load-module.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const src=name=>readFileSync(new URL(`../src/${name}`,import.meta.url),'utf8');
// Transpile the modules under test into a temp dir; relative imports get .mjs, react resolves from the app.
const dir=mkdtempSync(join(tmpdir(),'legal-pages-'));
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}));
for(const [file,out] of [['legal.ts','legal.mjs'],['LegalViews.tsx','LegalViews.mjs'],['schueler.ts','schueler.mjs'],['shopStorage.ts','shopStorage.mjs'],['checkoutReturn.ts','checkoutReturn.mjs'],
 ['ConsentViews.tsx','ConsentViews.mjs'],['consent.ts','consent.mjs'],['adPixels.ts','adPixels.mjs']]){
 const js=ts.transpileModule(src(file),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
  .replace(/from ["']\.\/([A-Za-z]+)["']/g,"from './$1.mjs'")
  .replace(/from ["']lucide-react["']/g,`from '${pathToFileURL(require.resolve('lucide-react')).href}'`)
  .replace(/from ["']react\/jsx-runtime["']/g,`from '${pathToFileURL(require.resolve('react/jsx-runtime')).href}'`)
  .replace(/from ["']react["']/g,`from '${pathToFileURL(require.resolve('react')).href}'`);
 writeFileSync(join(dir,out),js);
}
const legal=await import(pathToFileURL(join(dir,'legal.mjs')).href);
const views=await import(pathToFileURL(join(dir,'LegalViews.mjs')).href);
const shopStorage=await import(pathToFileURL(join(dir,'shopStorage.mjs')).href);
const checkoutReturn=await import(pathToFileURL(join(dir,'checkoutReturn.mjs')).href);
const storefront=await loadModule('../../ordering/src/storefront.ts');
const {createClient}=require('@supabase/supabase-js');
const {createElement:h}=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const render=element=>renderToStaticMarkup(element);

test('legal routes: four pages with their paths, trailing slash and case tolerated, anything else is not a legal page',()=>{
 assert.deepEqual(legal.LEGAL_PAGES.map(p=>[p.type,p.path]),[['impressum','/impressum'],['datenschutz','/datenschutz'],['agb','/agb'],['widerruf','/widerruf']]);
 assert.equal(legal.legalPageForPath('/AGB/').type,'agb');
 assert.equal(legal.legalPageForPath('/impressum').label,'Impressum');
 for(const path of ['/','/agb/x','/cookies','/impressumx'])assert.equal(legal.legalPageForPath(path),null,path);
});

test('sanitizer keeps legal-text structure and drops scripts, handlers, styles and unsafe links',()=>{
 const clean=legal.sanitizeLegalHtml;
 assert.equal(clean('<h2 class="x" style="color:red">§ 1 Geltung</h2><p>Text &amp; mehr<br/>Zeile</p><ul><li>a</li></ul>'),
  '<h2>§ 1 Geltung</h2><p>Text &amp; mehr<br>Zeile</p><ul><li>a</li></ul>');
 assert.equal(clean('<p>a</p><script>alert(1)</script><style>p{}</style><p>b</p>'),'<p>a</p><p>b</p>');
 assert.equal(clean('<img src=x onerror="alert(1)"><p onclick="x()">ok</p>'),'<p>ok</p>');
 assert.equal(clean('<a href="https://www.example.de/x?a=1&b=2" onclick="x()">Link</a>'),'<a href="https://www.example.de/x?a=1&amp;b=2" rel="noopener noreferrer nofollow">Link</a>');
 assert.equal(clean('<a href="mailto:info@example.de">Mail</a>'),'<a href="mailto:info@example.de" rel="noopener noreferrer nofollow">Mail</a>');
 for(const href of ['javascript:alert(1)','JaVaScRiPt:alert(1)',' java\tscript:alert(1)','jav&#x61;script:alert(1)','javascript&colon;alert(1)','data:text/html,x','//evil.example','vbscript:x'])
  assert.equal(clean(`<a href="${href}">x</a>`),'<a>x</a>',href);
 assert.equal(clean('<!-- c --><iframe src="x">t</iframe><svg><script>x</script></svg>ok'),'ok');
 assert.equal(clean('<scr<script>ipt>alert(1)</script>'),'&lt;scr');
 assert.equal(clean('1 < 2 > 0 & "q"'),'1 &lt; 2 &gt; 0 &amp; "q"');
 assert.equal(clean('<p>unclosed <script>alert(1)'),'<p>unclosed ');
 assert.equal(clean('<div><table><tr><td>Zelle</td></tr></table></div>'),'<div><table><tr><td>Zelle</td></tr></table></div>');
 assert.ok(!/[<]script|onerror|javascript:/i.test(clean('<<script>script>alert(1)<</script>/script><a href="&#106;avascript:x">y</a>')));
});

test('pasted plain text keeps its paragraphs and line breaks, still escaped; HTML input is left as HTML',()=>{
 const clean=legal.sanitizeLegalHtml;
 assert.equal(clean('Köfteman GmbH\nMusterstr. 1\r\n12345 Berlin\n\nTel. 030 <123> & Co\n\n\n'),'<p>Köfteman GmbH<br>Musterstr. 1<br>12345 Berlin</p><p>Tel. 030 &lt;123&gt; &amp; Co</p>');
 assert.equal(clean('<p>Zeile 1\nZeile 2</p>'),'<p>Zeile 1\nZeile 2</p>');
 assert.equal(clean('a\n<script>alert(1)</script>\nb'),'a\n\nb');
 const html=render(h(views.LegalDocument,{page:legal.legalPage('impressum'),text:{type:'impressum',title:'Impressum',html:'Köfteman GmbH\nMusterstr. 1',updatedAt:''}}));
 assert.match(html,/<div class="legal-body"><p>Köfteman GmbH<br>Musterstr\. 1<\/p><\/div>/);
});

test('a configured text renders sanitized with its title and date',()=>{
 const html=render(h(views.LegalDocument,{page:legal.legalPage('agb'),text:{type:'agb',title:'Allgemeine Geschäftsbedingungen',html:'<h2>§ 1</h2><script>x()</script><p>Text</p>',updatedAt:'2026-10-01T10:00:00Z'}}));
 assert.match(html,/<h1>Allgemeine Geschäftsbedingungen<\/h1>/);
 assert.match(html,/<div class="legal-body"><h2>§ 1<\/h2><p>Text<\/p><\/div>/);
 assert.match(html,/Stand: 1\. Oktober 2026/);
 assert.ok(!html.includes('script'));
});

test('a missing text renders a clear placeholder instead of an empty page',()=>{
 for(const page of legal.LEGAL_PAGES){
  const html=render(h(views.LegalDocument,{page,text:null}));
  assert.match(html,new RegExp(`data-legal-missing="${page.type}"`));
  assert.match(html,new RegExp(`<h1>${page.label}</h1>`));
  assert.match(html,/noch nicht hinterlegt/);
 }
});

test('footer links every legal page and the cookie information',()=>{
 const html=render(h(views.SiteFooter));
 for(const path of ['/impressum','/datenschutz','/agb','/widerruf','/cookies'])assert.ok(html.includes(`href="${path}"`),path);
});

test('checkout notice: no checkbox, AGB accepted by ordering, Widerrufsbelehrung and privacy notice linked in a new tab',()=>{
 const html=render(h(views.CheckoutLegalNotice));
 assert.ok(!html.includes('<input'),'no checkbox');
 const links=[...html.matchAll(/<a href="([^"]+)" target="_blank" rel="noopener noreferrer">([^<]+)<\/a>/g)].map(m=>[m[1],m[2]]);
 assert.deepEqual(links,[['/agb','AGB'],['/widerruf','Widerrufsbelehrung'],['/datenschutz','Datenschutzerklärung']]);
 assert.equal(html.replace(/<[^>]+>/g,''),'Mit deiner Bestellung akzeptierst du unsere AGB. Informationen zu deinem Widerrufsrecht findest du in der Widerrufsbelehrung, zur Verarbeitung deiner Daten in der Datenschutzerklärung.');
});

test('order button says the order obliges to pay (§ 312j Abs. 3 BGB) and is disabled on request',()=>{
 assert.equal(render(h(views.PlaceOrderButton,{submitting:false,disabled:false})),'<button class="place-order-button" type="submit">ZAHLUNGSPFLICHTIG BESTELLEN →</button>');
 assert.equal(render(h(views.PlaceOrderButton,{submitting:true,disabled:true})),'<button class="place-order-button" disabled="" type="submit">WIRD VERARBEITET …</button>');
});

test('coupon code: kept in the tab across a sign-in redirect while the cart has items, removed otherwise',()=>{
 const session=recordingStorage('sessionStorage');
 assert.equal(shopStorage.readStoredCoupon(session),'','no code before one is entered');
 shopStorage.syncStoredCoupon(session,'KOEFTE20',true);
 assert.equal(shopStorage.readStoredCoupon(session),'KOEFTE20','the code is back after the page reloads');
 shopStorage.syncStoredCoupon(session,'',true);
 assert.equal(shopStorage.readStoredCoupon(session),'','removing the code (or placing the order) clears it');
 shopStorage.syncStoredCoupon(session,'KOEFTE20',true);
 shopStorage.syncStoredCoupon(session,'KOEFTE20',false);
 assert.equal(shopStorage.readStoredCoupon(session),'','an empty cart clears it');
 const broken={getItem:()=>{throw new Error('blocked')},setItem:()=>{throw new Error('blocked')},removeItem:()=>{throw new Error('blocked')}};
 assert.equal(shopStorage.readStoredCoupon(broken),'');
 assert.doesNotThrow(()=>shopStorage.syncStoredCoupon(broken,'KOEFTE20',true));
});

// A storage fake that records every key written; an inventory key with … stands for one project ref.
const recordingStorage=area=>{const data=new Map(),writes=[];return {writes,getItem:k=>data.get(k)??null,setItem:(k,v)=>{writes.push({key:k,storage:area});data.set(k,String(v))},removeItem:k=>{data.delete(k)}}};
const listed=({key,storage})=>legal.STORAGE_INVENTORY.some(e=>{
 if(e.storage!==storage)return false;
 const [prefix,suffix]=e.key.split('…');
 return suffix===undefined?e.key===key:key.startsWith(prefix)&&key.endsWith(suffix)&&/^[^.]+$/.test(key.slice(prefix.length,key.length-suffix.length));
});

test('cookie decision: every storage key the shop writes is listed with its storage area',async()=>{
 const local=recordingStorage('localStorage'),session=recordingStorage('sessionStorage');
 shopStorage.saveCart(local,[{id:'l1',quantity:1}]);
 assert.deepEqual(shopStorage.readStoredCart(local),[{id:'l1',quantity:1}]);
 shopStorage.clearStoredCart(local);
 assert.deepEqual(shopStorage.readStoredCart(local),[]);
 shopStorage.saveView(session,'checkout');
 assert.equal(shopStorage.readView(session),'checkout');
 shopStorage.syncStoredCoupon(session,'KOEFTE20',true);
 assert.equal(shopStorage.readStoredCoupon(session),'KOEFTE20');
 checkoutReturn.saveCheckoutReturn(session,'00000000-0000-0000-0000-000000000001','t1','token');
 // Freunde werben: the code of an invitation link, and the device id the referral RPCs get.
 shopStorage.savePendingReferral(local,'ABCD2345');
 assert.equal(shopStorage.readPendingReferral(local),'ABCD2345');
 assert.equal(shopStorage.readPendingReferral(local,Date.now()+31*86400000),null,'an invitation is kept at most 30 days');
 shopStorage.clearPendingReferral(local);
 assert.equal(shopStorage.readPendingReferral(local),null);
 const device=shopStorage.referralDeviceId(local);
 assert.equal(shopStorage.referralDeviceId(local,()=>'other-id-0000000000'),device,'the device id is kept');
 // Werbe-Tracking: the banner decision (only while the restaurant uses an ad channel, listed then).
 shopStorage.saveConsent(local,{consentId:'00000000-0000-4000-8000-000000000001',version:'tc-2026-10-28',channels:{meta:true},decidedAt:Date.now()});
 assert.equal(shopStorage.readConsent(local).channels.meta,true);
 // Google Ads: the hashes of enhanced conversions for one online order (only with consent, listed then).
 shopStorage.saveAdUser(session,'00000000-0000-0000-0000-000000000001',{emailHash:'a'.repeat(64)});
 assert.deepEqual(shopStorage.readAdUser(session,'00000000-0000-0000-0000-000000000001'),{emailHash:'a'.repeat(64)});
 // The shop's copy of the last storefront answer (storefront.ts, docs/SHOP_LADEZEIT.md): public catalog data only.
 const copy={v:1,generatedAt:1,config:{supabaseUrl:'https://p.supabase.co',supabaseAnonKey:'anon',authProviders:[]},tenant:{id:'t1',name:'Teststube',currency:'EUR',domain:'shop.example'},
  brand:{name:'Teststube'},tracking:null,acceptance:null,shopInfo:{hours:[],address:null,pickupMinutes:null,deliveryMinutes:null,deliveryEnabled:null},catalog:{categories:[],products:[],menus:[]},preload:[]};
 storefront.saveStorefront(local,'shop.example',copy);
 assert.equal(storefront.readStoredStorefront(local,'shop.example').tenant.id,'t1');
 assert.equal(storefront.readStoredStorefront(local,'other.example'),null,'a copy never shows on another shop');
 // The Supabase session the shop keeps after a customer logs in.
 const b64=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
 const jwt=`${b64({alg:'HS256'})}.${b64({sub:'u1',aud:'authenticated',exp:Math.floor(Date.now()/1000)+3600})}.sig`;
 const user={id:'u1',aud:'authenticated',role:'authenticated',email:'gast@example.de',app_metadata:{},user_metadata:{},created_at:new Date().toISOString()};
 const supabase=createClient('https://tenantproject.supabase.co','anon',{auth:{storage:local,autoRefreshToken:false},global:{fetch:async()=>Response.json(user)}});
 const {error}=await supabase.auth.setSession({access_token:jwt,refresh_token:'r1'});
 assert.equal(error,null);
 const writes=[...local.writes,...session.writes];
 assert.deepEqual([...new Set(writes.map(w=>w.key))].sort(),['koefteman.ordering.ad-user.v1','koefteman.ordering.cart.v1','koefteman.ordering.consent.v1','koefteman.ordering.coupon.v1','koefteman.ordering.device.v1','koefteman.ordering.referral.v1','koefteman.ordering.storefront.v1','koefteman.ordering.view.v1','ordering.checkout-return.v1','sb-tenantproject-auth-token']);
 const withConsent=write=>(write.key===legal.CONSENT_STORAGE_ENTRY.key&&write.storage===legal.CONSENT_STORAGE_ENTRY.storage)
  ||Object.values(legal.MARKETING_COOKIES).flat().some(entry=>entry.cookie===write.key&&entry.storage===write.storage);
 for(const write of writes)assert.ok(listed(write)||withConsent(write),`${write.storage} key ${write.key} missing from STORAGE_INVENTORY (needs a consent decision)`);
 assert.ok(!listed({key:'koefteman.ordering.cart.v1',storage:'sessionStorage'}),'the storage area must match too');
 const page=render(h(views.StorageInfo));
 for(const entry of legal.STORAGE_INVENTORY)assert.ok(page.includes(entry.key),entry.key);
 assert.match(page,/keine Cookies/);
 // Without an ad channel /cookies stays as it was; with one it lists the decision and the pixels' cookies.
 assert.ok(!page.includes(legal.CONSENT_STORAGE_ENTRY.key)&&!page.includes('_fbp'),'no tracking entries without a channel');
 const tracking={enabled:true,textVersion:'tc-2026-10-28',text:'Text. Details in der Datenschutzerklärung.',currency:'EUR',
  vendors:[{provider:'meta',name:'Meta (Facebook, Instagram)',company:'Meta Platforms Ireland Ltd.',purpose:'Werbung.'}],channels:[{provider:'meta',pixelId:'123456789012345'}]};
 const withTracking=render(h(views.StorageInfo,{tracking}));
 assert.ok(withTracking.includes(legal.CONSENT_STORAGE_ENTRY.key),'decision entry');
 for(const cookie of legal.MARKETING_COOKIES.meta)assert.ok(withTracking.includes(cookie.cookie),cookie.cookie);
 assert.ok(!withTracking.includes('_ttp'),'only the cookies of channels that are on');
 assert.ok(!/keine Cookies/.test(withTracking)&&/nur mit deiner Einwilligung/.test(withTracking));
 assert.match(withTracking,/COOKIE-EINSTELLUNGEN ÄNDERN/);
 // Google Ads on: its cookies and the session entry of enhanced conversions, marked as such.
 const withGoogle=render(h(views.StorageInfo,{tracking:{...tracking,vendors:[{provider:'google_ads',name:'Google Ads',company:'Google Ireland Limited',purpose:'Messung.'}],
  channels:[{provider:'google_ads',pixelId:'AW-123456789',conversionLabel:'AbCdEf12',enhancedConversions:true}]}}));
 for(const cookie of legal.MARKETING_COOKIES.google_ads)assert.ok(withGoogle.includes(cookie.cookie),cookie.cookie);
 assert.match(withGoogle,/koefteman\.ordering\.ad-user\.v1<\/code><br\/><small>sessionStorage<\/small>/);
 assert.ok(!withGoogle.includes('_fbp'),'only the channels that are on');
});
