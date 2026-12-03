// Sign in with Google or Apple (docs/SOCIAL_LOGIN.md): the operator's switch and the Supabase project gate which
// buttons appear, the return URL only ever points at the restaurant's own shop domain, and the boot reopens the
// account page or the checkout the customer started from. The account linking itself is checked in SQL
// (supabase/tests/social_login) and against Supabase Auth in the end-to-end run described in the doc.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {loadWorker} from './load-worker.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const srcDir=new URL('../src/',import.meta.url);
// Transpile the shop modules (not the entry or the Worker) and the shared modules into a temp dir.
const dir=mkdtempSync(join(tmpdir(),'social-login-'));
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}));
const transpile=source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
 .replace(/from ["']\.\/([A-Za-z]+)["']/g,"from './$1.mjs'")
 .replace(/from ["']@koefteman\/database\/password-recovery["']/g,"from './passwordRecoveryShared.mjs'")
 .replace(/from ["']@koefteman\/database\/auth-errors["']/g,"from './authErrorsShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/vat["']/g,"from './ordersVatShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/options["']/g,"from './ordersOptionsShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/menus["']/g,"from './ordersMenusShared.mjs'")
 .replace(/from ["']@koefteman\/shop-ui\/dialog["']/g,"from './shopUiDialog.mjs'")
 .replace(/from ["']@koefteman\/orders\/food["']/g,"from './ordersFoodShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/coming-soon["']/g,"from './ordersComingSoonShared.mjs'")
 .replace(/from ["']@koefteman\/database\/product-labels["']/g,"from './productLabelsShared.mjs'")
 .replace(/from ["']lucide-react["']/g,`from '${pathToFileURL(require.resolve('lucide-react')).href}'`)
 .replace(/from ["']react\/jsx-runtime["']/g,`from '${pathToFileURL(require.resolve('react/jsx-runtime')).href}'`)
 .replace(/from ["']react["']/g,`from '${pathToFileURL(require.resolve('react')).href}'`);
for(const file of readdirSync(srcDir).filter(f=>/\.tsx?$/.test(f)&&!['main.tsx','worker.ts'].includes(f)))
 writeFileSync(join(dir,file.replace(/\.tsx?$/,'.mjs')),transpile(readFileSync(new URL(file,srcDir),'utf8')));
writeFileSync(join(dir,'passwordRecoveryShared.mjs'),transpile(readFileSync(new URL('../../../packages/database/src/passwordRecovery.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'productLabelsShared.mjs'),transpile(readFileSync(new URL('../../../packages/database/src/productLabels.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'authErrorsShared.mjs'),transpile(readFileSync(new URL('../../../packages/database/src/authErrors.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersVatShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/vat.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersOptionsShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/options.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersMenusShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/menus.ts',import.meta.url),'utf8')).replace(/from ["']\.\/options(\.mjs)?["']/g,"from './ordersOptionsShared.mjs'"));
writeFileSync(join(dir,'shopUiDialog.mjs'),transpile(readFileSync(new URL('../../../packages/shop-ui/src/dialog.tsx',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersFoodShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/food.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersComingSoonShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/coming-soon.ts',import.meta.url),'utf8')));
const load=name=>import(pathToFileURL(join(dir,name)).href);
const social=await load('socialSignIn.mjs');
const {loadShopConfig}=await load('shopConfig.mjs');
const {SocialLoginButtons,SocialLoginContext,SocialLoginProvider}=await load('SocialLogin.mjs');
const {default:CustomerAccount}=await load('CustomerAccount.mjs');
const {default:CheckoutFlow}=await load('CheckoutFlow.mjs');
const {readAuthReturn}=await load('authReturn.mjs');
const {createElement:h}=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const noop=()=>{};
const SHOP='https://koefteman.de';

const worker=await loadWorker();
const workerEnv={SUPABASE_URL:'https://supabase.mock',SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-role-mock',ASSETS:{fetch:()=>new Response('asset')}};

// ---------- Config gating ----------
test('/api/config: no buttons until the operator lists a provider; only google and apple are ever passed on',async()=>{
 const config=async extra=>(await worker.fetch(new Request('https://koefteman.de/api/config'),{...workerEnv,...extra})).json();
 assert.deepEqual((await config({})).authProviders,[]);
 assert.deepEqual((await config({AUTH_OAUTH_PROVIDERS:''})).authProviders,[]);
 assert.deepEqual((await config({AUTH_OAUTH_PROVIDERS:'google'})).authProviders,['google']);
 assert.deepEqual((await config({AUTH_OAUTH_PROVIDERS:' Apple, facebook,GOOGLE '})).authProviders,['google','apple']);
 const body=await config({AUTH_OAUTH_PROVIDERS:'google,apple'});
 assert.deepEqual(Object.keys(body).sort(),['authProviders','supabaseAnonKey','supabaseUrl']);
 assert.ok(!JSON.stringify(body).includes('service-role-mock'));
});

test('the shop reads the switch per provider and ignores anything else',()=>{
 assert.deepEqual(social.parseSocialProviders(undefined),[]);
 assert.deepEqual(social.parseSocialProviders(''),[]);
 assert.deepEqual(social.parseSocialProviders('apple'),['apple']);
 assert.deepEqual(social.parseSocialProviders('apple google'),['google','apple']);
 assert.deepEqual(social.parseSocialProviders(['google','github',null]),['google']);
 assert.deepEqual(social.parseSocialProviders({google:true}),[]);
});

test('a switched-on provider is offered only while the Supabase project has it enabled',()=>{
 const settings={external:{google:true,apple:false,email:true}};
 assert.deepEqual(social.offeredSocialProviders(['google','apple'],settings),['google']);
 assert.deepEqual(social.offeredSocialProviders(['apple'],settings),[]);
 assert.deepEqual(social.offeredSocialProviders(['google'],{external:{google:'true'}}),[]);
 assert.deepEqual(social.offeredSocialProviders(['google'],null),[]);
 assert.deepEqual(social.offeredSocialProviders([],{external:{google:true,apple:true}}),[]);
});

test('Supabase is asked only when something is switched on; any failure offers no provider',async()=>{
 const calls=[];
 const fetchOk=body=>async(url,init)=>{calls.push({url,init});return {ok:true,json:async()=>body}};
 assert.deepEqual(await social.loadOfferedSocialProviders(fetchOk({}),'https://ref.supabase.co','anon',[]),[]);
 assert.equal(calls.length,0);
 assert.deepEqual(await social.loadOfferedSocialProviders(fetchOk({external:{google:true,apple:true}}),'https://ref.supabase.co/','anon',['google','apple']),['google','apple']);
 assert.deepEqual(calls,[{url:'https://ref.supabase.co/auth/v1/settings',init:{headers:{apikey:'anon'}}}]);
 assert.deepEqual(await social.loadOfferedSocialProviders(async()=>({ok:false,json:async()=>({external:{google:true}})}),'https://ref.supabase.co','anon',['google']),[]);
 assert.deepEqual(await social.loadOfferedSocialProviders(async()=>{throw new TypeError('Failed to fetch')},'https://ref.supabase.co','anon',['google']),[]);
 assert.deepEqual(await social.loadOfferedSocialProviders(async()=>({ok:true,json:async()=>{throw new SyntaxError('bad json')}}),'https://ref.supabase.co','anon',['google']),[]);
});

// ---------- Boot config ----------
const BAKED={VITE_SUPABASE_URL:'https://ref.supabase.co',VITE_SUPABASE_ANON_KEY:'anon-baked'};
// The shop's fetch against the real Worker, as on koefteman.de.
const workerFetch=(extra,calls=[])=>async path=>{calls.push(path);return worker.fetch(new Request(new URL(path,SHOP)),{...workerEnv,...extra})};

test('Supabase URL and key baked into the build: the Worker switch still decides the buttons (koefteman.de regression)',async()=>{
 const calls=[];
 const config=await loadShopConfig({...BAKED,VITE_AUTH_OAUTH_PROVIDERS:''},workerFetch({AUTH_OAUTH_PROVIDERS:'google'},calls));
 assert.equal(config.url,'https://ref.supabase.co');
 assert.equal(config.anonKey,'anon-baked');
 assert.deepEqual(await config.socialProviders,['google']);
 assert.deepEqual(calls,['/api/config']);
 // Switching off at the Worker hides the buttons even when the build lists a provider.
 assert.deepEqual(await (await loadShopConfig({...BAKED,VITE_AUTH_OAUTH_PROVIDERS:'google,apple'},workerFetch({}))).socialProviders,[]);
});

test('baked build: the shop renders without waiting for /api/config; a slow or failing answer only hides the buttons',async()=>{
 let answer;
 const pending=new Promise(resolve=>{answer=resolve});
 const config=await Promise.race([loadShopConfig(BAKED,()=>pending),new Promise(resolve=>setTimeout(()=>resolve('waited'),50))]);
 assert.notEqual(config,'waited');
 assert.equal(config.url,'https://ref.supabase.co');
 answer({ok:true,json:async()=>({authProviders:['apple']})});
 assert.deepEqual(await config.socialProviders,['apple']);
 for(const failing of [async()=>{throw new TypeError('Failed to fetch')},async()=>({ok:false,json:async()=>({})}),async()=>({ok:true,json:async()=>{throw new SyntaxError('bad json')}}),async()=>({ok:true,json:async()=>null})])
  assert.deepEqual(await (await loadShopConfig(BAKED,failing)).socialProviders,[]);
});

test('local development: VITE_AUTH_OAUTH_PROVIDERS applies when no Worker answers /api/config',async()=>{
 // `vite dev` answers /api/config with index.html.
 const viteDev=async()=>({ok:true,json:async()=>{throw new SyntaxError('Unexpected token <')}});
 assert.deepEqual(await (await loadShopConfig({...BAKED,VITE_AUTH_OAUTH_PROVIDERS:'google,apple'},viteDev)).socialProviders,['google','apple']);
 assert.deepEqual(await (await loadShopConfig({...BAKED,VITE_AUTH_OAUTH_PROVIDERS:'apple'},async()=>{throw new TypeError('Failed to fetch')})).socialProviders,['apple']);
});

test('nothing baked: URL, key and switch come from one /api/config answer',async()=>{
 const calls=[];
 const config=await loadShopConfig({},workerFetch({AUTH_OAUTH_PROVIDERS:'apple'},calls));
 assert.deepEqual({url:config.url,anonKey:config.anonKey,providers:await config.socialProviders},{url:'https://supabase.mock',anonKey:'anon-mock',providers:['apple']});
 assert.deepEqual(calls,['/api/config']);
 const offline=await loadShopConfig({},async()=>{throw new TypeError('Failed to fetch')});
 assert.deepEqual({url:offline.url,anonKey:offline.anonKey,providers:await offline.socialProviders},{url:undefined,anonKey:undefined,providers:[]});
});

// ---------- Redirect validation ----------
test('the return URL is the restaurant\'s own shop and reopens what the customer started from',()=>{
 assert.equal(social.socialRedirectUrl(SHOP,'koefteman.de','account'),'https://koefteman.de/?account=1&auth_return=account');
 assert.equal(social.socialRedirectUrl(SHOP,'koefteman.de','checkout'),'https://koefteman.de/?auth_return=checkout');
 assert.equal(social.socialRedirectUrl(SHOP,'koefteman.de','account-checkout'),'https://koefteman.de/?account=1&auth_return=checkout');
 // tenants.domain is compared without case and a trailing dot; the page path never leaks into the URL.
 assert.equal(social.socialRedirectUrl('https://KOEFTEMAN.de','Koefteman.DE.','checkout'),'https://koefteman.de/?auth_return=checkout');
 assert.equal(social.socialRedirectUrl('https://restaurant-roma.example','restaurant-roma.example','account'),'https://restaurant-roma.example/?account=1&auth_return=account');
});

test('no return URL (and no button) off the restaurant\'s domain',()=>{
 for(const [origin,domain] of [
  [SHOP,null],[SHOP,''],[SHOP,'restaurant-roma.example'],                  // another or no tenant domain
  ['https://bestellen.koefteman.de','koefteman.de'],                         // a subdomain is another host
  ['https://koefteman.de.evil.example','koefteman.de'],                      // suffix tricks
  ['https://evilkoefteman.de','koefteman.de'],
  ['http://koefteman.de','koefteman.de'],                                    // never plain http in production
  ['https://koefteman.de:8443','koefteman.de'],                              // no other port
  ['https://test-bestellen.koefteman.example','koefteman.de'],                    // staging host with production data
  ['not a url','koefteman.de'],[ '', 'koefteman.de'],
 ])assert.equal(social.socialRedirectUrl(origin,domain,'checkout'),null,`${origin} / ${domain}`);
});

test('the check compares the full URL with the page and the tenant domain',()=>{
 const ok=(href,domain='koefteman.de',page=SHOP)=>social.isTenantShopUrl(new URL(href),domain,page);
 assert.equal(ok('https://koefteman.de/?auth_return=checkout'),true);
 assert.equal(ok('https://user:pass@koefteman.example/'),false);
 assert.equal(ok('https://koefteman.de/','koefteman.de','https://restaurant-roma.example'),false);
 assert.equal(ok('https://restaurant-roma.example/','koefteman.de','https://restaurant-roma.example'),false);
 assert.equal(ok('javascript:alert(1)'),false);
});

test('local development on localhost works without a tenant domain',()=>{
 assert.equal(social.socialRedirectUrl('http://localhost:5173',null,'account'),'http://localhost:5173/?account=1&auth_return=account');
 assert.equal(social.socialRedirectUrl('http://127.0.0.1:4173','koefteman.de','checkout'),'http://127.0.0.1:4173/?auth_return=checkout');
});

// ---------- Return handling ----------
const parts=href=>{const u=new URL(href);return {pathname:u.pathname,search:u.search,hash:u.hash}};

test('the boot recognises a return from Google or Apple and does not run the e-mail checkout resume',()=>{
 assert.deepEqual(readAuthReturn(parts(`${SHOP}/?account=1&auth_return=account#access_token=a&refresh_token=b&expires_in=3600&token_type=bearer`)),
  {recovery:null,social:{reopen:'account',failed:false},resumesCheckout:false});
 assert.deepEqual(readAuthReturn(parts(`${SHOP}/?auth_return=checkout&code=abc`)),{recovery:null,social:{reopen:'checkout',failed:false},resumesCheckout:false});
 assert.deepEqual(readAuthReturn(parts(`${SHOP}/?auth_return=checkout#error=access_denied&error_code=user_cancelled&error_description=cancelled`)),
  {recovery:null,social:{reopen:'checkout',failed:true},resumesCheckout:false});
 assert.deepEqual(readAuthReturn(parts(`${SHOP}/?account=1&auth_return=account&error=server_error&error_description=Unsupported+provider`)),
  {recovery:null,social:{reopen:'account',failed:true},resumesCheckout:false});
 // Unknown values are not a social return; a password recovery link always wins.
 assert.equal(readAuthReturn(parts(`${SHOP}/?auth_return=https://evil.example`)).social,null);
 assert.deepEqual(readAuthReturn(parts(`${SHOP}/passwort-neu?auth_return=account&token_hash=x&type=recovery`)),{recovery:{kind:'token',tokenHash:'x'},social:null,resumesCheckout:false});
 // E-mail confirmations keep resuming the checkout as before.
 assert.deepEqual(readAuthReturn(parts(`${SHOP}/#access_token=a&refresh_token=b&type=signup`)),{recovery:null,social:null,resumesCheckout:true});
});

test('after the return the sign-in leftovers leave the address bar; ?account=1 stays',()=>{
 assert.equal(social.urlAfterSocialReturn(`${SHOP}/?account=1&auth_return=account`),'/?account=1');
 assert.equal(social.urlAfterSocialReturn(`${SHOP}/?auth_return=checkout&error=access_denied&error_code=x&error_description=y#error=access_denied`),'/');
 assert.equal(social.urlAfterSocialReturn(`${SHOP}/?auth_return=checkout&code=abc&sb_flow_id=f`),'/');
});

// ---------- Starting the sign-in ----------
test('starting hands provider and validated return URL to Supabase; failures become a message',async()=>{
 const calls=[];
 const auth=result=>({signInWithOAuth:async credentials=>{calls.push(credentials);if(result instanceof Error)throw result;return result}});
 assert.equal(await social.startSocialSignIn(auth({error:null}),'apple','https://koefteman.de/?auth_return=checkout'),null);
 assert.deepEqual(calls,[{provider:'apple',options:{redirectTo:'https://koefteman.de/?auth_return=checkout'}}]);
 assert.equal(await social.startSocialSignIn(auth({error:{message:'Unsupported provider: provider is not enabled',status:400}}),'google','x'),social.SOCIAL_TEXTS.failed);
 assert.equal(await social.startSocialSignIn(auth({error:{name:'AuthRetryableFetchError',status:0}}),'google','x'),social.SOCIAL_TEXTS.offline);
 assert.equal(await social.startSocialSignIn(auth(new TypeError('Failed to fetch')),'google','x'),social.SOCIAL_TEXTS.offline);
});

// ---------- Rendering ----------
const supabase={auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe:noop}}})}};
const withSocial=(value,element)=>renderToStaticMarkup(h(SocialLoginContext.Provider,{value},element));
const both={providers:['google','apple'],pageOrigin:SHOP,failedReturn:null};

test('the buttons show "Mit Google fortfahren" / "Mit Apple fortfahren", the data note and the Datenschutzerklärung',()=>{
 const html=withSocial(both,h(SocialLoginButtons,{supabase,tenantDomain:'koefteman.de',start:'account'}));
 assert.match(html,/<button type="button" class="social-button social-google">.*<span>Mit Google fortfahren<\/span><\/button>/);
 assert.match(html,/<button type="button" class="social-button social-apple">.*<span>Mit Apple fortfahren<\/span><\/button>/);
 assert.ok(html.indexOf('social-google')<html.indexOf('social-apple'));
 assert.ok(html.includes('Wenn du mit Google oder Apple fortfährst, erhalten wir von dort deinen Namen und deine E-Mail-Adresse'));
 assert.match(html,/<a href="\/datenschutz" target="_blank" rel="noopener noreferrer">Datenschutzerklärung<\/a>/);
 assert.match(html,/oder mit E-Mail/);
 const appleOnly=withSocial({...both,providers:['apple']},h(SocialLoginButtons,{supabase,tenantDomain:'koefteman.de',start:'account'}));
 assert.doesNotMatch(appleOnly,/Google/);
 assert.ok(appleOnly.includes('Wenn du mit Apple fortfährst'));
});

test('nothing renders while no provider is offered or the page is not on the tenant domain',()=>{
 assert.equal(withSocial({...both,providers:[]},h(SocialLoginButtons,{supabase,tenantDomain:'koefteman.de',start:'account'})),'');
 assert.equal(withSocial(both,h(SocialLoginButtons,{supabase,tenantDomain:'restaurant-roma.example',start:'account'})),'');
 assert.equal(renderToStaticMarkup(h(SocialLoginButtons,{supabase,tenantDomain:'koefteman.de',start:'account'})),'');
});

test('back from a cancelled sign-in, the buttons say so',()=>{
 const html=withSocial({...both,failedReturn:'account'},h(SocialLoginButtons,{supabase,tenantDomain:'koefteman.de',start:'account'}));
 assert.ok(html.includes(`<p class="form-message" role="alert">${social.SOCIAL_TEXTS.failed}</p>`));
});

globalThis.localStorage??={getItem:()=>null,setItem:noop,removeItem:noop};
const tenant={id:'t1',name:'Köfteman',currency:'EUR',domain:'koefteman.de'};

test('account page: the buttons sit above the e-mail login; production without the switch looks as before',()=>{
 const on=withSocial(both,h(CustomerAccount,{supabase,tenant,onBack:noop}));
 assert.match(on,/<h1>Einloggen\.<\/h1><div class="social-login">/);
 assert.ok(on.indexOf('Mit Apple fortfahren')<on.indexOf('<form'));
 const off=renderToStaticMarkup(h(CustomerAccount,{supabase,tenant,onBack:noop}));
 assert.doesNotMatch(off,/social-login|fortfahren/);
 assert.match(off,/<h1>Einloggen\.<\/h1><form>/);
});

const cart=[{id:'l1',product:{id:'p1',name:'Köfte im Brot',image_url:null},options:[],unit_total_cents:750,quantity:1}];
const checkoutSupabase={...supabase,from:()=>{const q={select:()=>q,eq:()=>q,order:()=>q,in:()=>q,maybeSingle:async()=>({data:null}),then:resolve=>resolve({data:[]})};return q},
 rpc:async()=>({data:null}),channel:()=>({on(){return this},subscribe(){return this}}),removeChannel:noop};

test('checkout: back from a cancelled Google/Apple sign-in, the customer-account login is open with the buttons',()=>{
 const html=withSocial({...both,failedReturn:'checkout'},h(CheckoutFlow,{supabase:checkoutSupabase,tenant,cart,foodInfo:null,onBack:noop,onFinished:noop}));
 assert.match(html,/<div class="account-box"><div class="account-tabs">.*<\/div><div class="social-login">/);
 assert.ok(html.includes(social.SOCIAL_TEXTS.failed));
 // A plain visit starts as guest, as before.
 const guest=withSocial(both,h(CheckoutFlow,{supabase:checkoutSupabase,tenant,cart,foodInfo:null,onBack:noop,onFinished:noop}));
 assert.doesNotMatch(guest,/account-box|social-login/);
});

// ---------- One view per failed return ----------
// The shop as the customer moves through it: Root's provider stays, the account page and the checkout come and go.
async function mountShop(settings){
 const {JSDOM}=require('jsdom');
 const win=new JSDOM('<!doctype html><body></body>',{url:SHOP,pretendToBeVisual:true}).window;
 Object.assign(globalThis,{window:win,document:win.document,IS_REACT_ACT_ENVIRONMENT:true});
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const container=win.document.createElement('div');win.document.body.appendChild(container);
 const root=createRoot(container);
 const views={
  account:()=>h(SocialLoginButtons,{supabase,tenantDomain:'koefteman.de',start:'account'}),
  checkout:()=>h(CheckoutFlow,{supabase:checkoutSupabase,tenant,cart,foodInfo:null,onBack:noop,onFinished:noop}),
  'account-checkout':()=>h(CheckoutFlow,{supabase:checkoutSupabase,tenant,cart,socialStart:'account-checkout',onBack:noop,onFinished:noop}),
 };
 let visits=0;
 const show=async view=>{visits+=1;await act(async()=>{root.render(h(SocialLoginProvider,{providers:['google','apple'],pageOrigin:SHOP,...settings},h('div',{key:visits},views[view]())))})};
 const done=async()=>{await act(async()=>root.unmount());win.close()};
 return {show,html:()=>container.innerHTML,done};
}

test('a cancelled sign-in is shown only on the account page the customer came back to, not in later views',async()=>{
 const shop=await mountShop({failedReturn:'account',signedIn:false});
 try{
  await shop.show('account');
  assert.ok(shop.html().includes(social.SOCIAL_TEXTS.failed));
  // ZURÜCK, cart filled, ZUR KASSE: the checkout starts as guest without the old message.
  await shop.show('checkout');
  assert.doesNotMatch(shop.html(),/account-box|social-login/);
  assert.ok(!shop.html().includes(social.SOCIAL_TEXTS.failed));
  // Back to the account page (or Passwort vergessen and back): the buttons come without the message.
  await shop.show('account');
  assert.match(shop.html(),/social-login/);
  assert.ok(!shop.html().includes(social.SOCIAL_TEXTS.failed));
 }finally{await shop.done()}
});

test('a cancelled sign-in in the checkout opens the login there once; the next checkout starts as guest',async()=>{
 const shop=await mountShop({failedReturn:'checkout',signedIn:false});
 try{
  await shop.show('checkout');
  assert.match(shop.html(),/<div class="account-box">/);
  assert.ok(shop.html().includes(social.SOCIAL_TEXTS.failed));
  await shop.show('checkout');
  assert.doesNotMatch(shop.html(),/account-box|social-login/);
 }finally{await shop.done()}
});

test('the shop checkout shown while the account page loads neither shows nor takes the account page\'s message',async()=>{
 const shop=await mountShop({failedReturn:'account',signedIn:false});
 try{
  // The tab was on the checkout before the account page: the shop renders it until the restaurant is loaded.
  await shop.show('checkout');
  assert.doesNotMatch(shop.html(),/account-box|social-login/);
  await shop.show('account');
  assert.ok(shop.html().includes(social.SOCIAL_TEXTS.failed));
  await shop.show('account');
  assert.ok(!shop.html().includes(social.SOCIAL_TEXTS.failed));
 }finally{await shop.done()}
});

test('back to the account page\'s checkout: the shop checkout shown first leaves the login and message to it',async()=>{
 const shop=await mountShop({failedReturn:'account-checkout',signedIn:false});
 try{
  await shop.show('checkout');
  assert.doesNotMatch(shop.html(),/account-box|social-login/);
  await shop.show('account-checkout');
  assert.match(shop.html(),/<div class="account-box">/);
  assert.ok(shop.html().includes(social.SOCIAL_TEXTS.failed));
  await shop.show('account-checkout');
  assert.doesNotMatch(shop.html(),/account-box|social-login/);
 }finally{await shop.done()}
});
