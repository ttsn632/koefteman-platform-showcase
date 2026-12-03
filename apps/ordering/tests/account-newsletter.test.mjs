// Tab "Newsletter" in the customer account (src/CustomerAccount.tsx, NewsletterAccountPanel; docs/KUNDEN_NEWSLETTER.md):
// shown only while the restaurant offers the newsletter (get_my_newsletter_v1), the status of the account's address,
// the sign-up with the same unticked consent checkbox and double opt-in through POST /api/newsletter/subscribe (source
// "account", the customer's access token, the consent version), a new link while pending, and the one-click unsubscribe
// (unsubscribe_my_newsletter_v1). Mounted in jsdom with a stubbed Supabase and a mocked fetch. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';

const require=createRequire(new URL('../package.json',import.meta.url));
const srcDir=new URL('../src/',import.meta.url);
const dir=mkdtempSync(join(tmpdir(),'account-newsletter-'));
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
const {default:CustomerAccount}=await load('CustomerAccount.mjs');
const {createElement:h}=require('react');

const TENANT={id:'tenant-a',name:'Köfteman',currency:'EUR',domain:'koefteman.de'};
const ACCESS='eyJhbGciOiJIUzI1NiJ9.customer-session.signature';
const CONSENT='Ja, ich möchte den Newsletter von Köfteman mit Angeboten, Aktionen und Neuigkeiten per E-Mail erhalten. Details in der Datenschutzerklärung.';
const status=(s,over={})=>({enabled:true,consentVersion:'nl-2026-10-28',consentText:CONSENT,email:'ayse@example.de',status:s,expired:false,...over});

// A signed-in customer; get_my_newsletter_v1 answers from the queue (the last answer repeats), every rpc is recorded.
function accountSupabase(answers,calls){
 const queue=[...answers];
 const rpc={ensure_customer_account:{id:'c1',name:'Ayşe Yılmaz',phone:'030'},list_customer_orders_v1:[],
  unsubscribe_my_newsletter_v1:{status:'unsubscribed'}};
 const q=()=>{const query={select:()=>query,eq:()=>query,order:()=>query,in:()=>query,then:(resolve,reject)=>Promise.resolve({data:[],error:null}).then(resolve,reject)};return query};
 return {from:q,async rpc(name,args){calls.push([name,args]);
   if(name==='get_my_newsletter_v1')return {data:queue.length>1?queue.shift():queue[0],error:null};
   return {data:rpc[name]??null,error:null}},
  auth:{getSession:async()=>({data:{session:{access_token:ACCESS,user:{email:'ayse@example.de'}}}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}};
}
async function mount(answers,{subscribeReply=()=>({status:'check_mail'}),subscribeStatus=200}={}){
 const {JSDOM}=require('jsdom');
 const win=new JSDOM('<!doctype html><body></body>',{url:'https://koefteman.de/konto',pretendToBeVisual:true}).window;
 const keys=['window','document','localStorage','sessionStorage','navigator','HTMLElement','Node','IS_REACT_ACT_ENVIRONMENT','fetch'];
 const saved=Object.fromEntries(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 const calls=[],posts=[];
 const fetchMock=async(url,init)=>{posts.push({url,init,body:JSON.parse(init.body)});
  return new Response(JSON.stringify(subscribeReply()),{status:subscribeStatus,headers:{'content-type':'application/json'}})};
 for(const key of keys)Object.defineProperty(globalThis,key,{value:key==='IS_REACT_ACT_ENVIRONMENT'?true:key==='fetch'?fetchMock:win[key],configurable:true,writable:true});
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const container=win.document.createElement('div');win.document.body.appendChild(container);
 const root=createRoot(container);
 const settle=async()=>{for(let i=0;i<4;i++)await act(()=>new Promise(resolve=>setTimeout(resolve,0)))};
 await act(async()=>{root.render(h(CustomerAccount,{supabase:accountSupabase(answers,calls),tenant:TENANT,onBack(){}}))});await settle();
 const button=text=>[...container.querySelectorAll('button')].find(b=>b.textContent===text);
 const click=async el=>{await act(async()=>{el.dispatchEvent(new win.MouseEvent('click',{bubbles:true}))});await settle()};
 return {container,calls,posts,button,
  tabs:()=>[...container.querySelectorAll('.account-nav button')].map(b=>b.textContent),
  open:()=>click(button('Newsletter')),click,
  status:()=>container.querySelector('.newsletter-status strong')?.textContent??null,
  note:()=>container.querySelector('.newsletter-note')?.textContent??null,
  checkbox:()=>container.querySelector('.account-newsletter input[type="checkbox"]'),
  async done(){await act(async()=>root.unmount());for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()}};
}

test('the tab shows only while the restaurant offers the newsletter',async()=>{
 const off=await mount([{enabled:false}]);
 try{assert.deepEqual(off.tabs(),['Bestellungen','Daten','Adressen','Sicherheit','Abmelden']);
  assert.ok(off.calls.some(([name,args])=>name==='get_my_newsletter_v1'&&args.p_tenant_id==='tenant-a'))}
 finally{await off.done()}
 const on=await mount([status('none')]);
 try{assert.deepEqual(on.tabs(),['Bestellungen','Newsletter','Daten','Adressen','Sicherheit','Abmelden'])}
 finally{await on.done()}
});

test('sign-up: the checkbox is never ticked in advance; without it nothing is sent; with it the same double opt-in with the consent version',async()=>{
 const account=await mount([status('none'),status('pending')]);
 try{
  await account.open();
  assert.equal(account.status(),'Nicht angemeldet');
  assert.equal(account.checkbox().checked,false,'never pre-selected');
  assert.ok(account.container.querySelector('.newsletter-consent').textContent.startsWith('Ja, ich möchte den Newsletter von Köfteman'),'the consent text');
  await account.click(account.button('ANMELDEN'));
  assert.equal(account.posts.length,0,'nothing sent without consent');
  assert.match(account.note(),/Bitte bestätige, dass du den Newsletter erhalten möchtest/);
  await account.click(account.checkbox());
  assert.equal(account.checkbox().checked,true);
  await account.click(account.button('ANMELDEN'));
  assert.equal(account.posts.length,1);
  const [post]=account.posts;
  assert.equal(post.url,'/api/newsletter/subscribe');
  assert.equal(post.init.headers.authorization,`Bearer ${ACCESS}`);
  assert.deepEqual(post.body,{tenantId:'tenant-a',email:'ayse@example.de',source:'account',consentVersion:'nl-2026-10-28'});
  assert.equal(account.status(),'Bestätigung ausstehend');
  assert.match(account.note(),/Bitte bestätige deine Anmeldung über den Link darin/);
  assert.equal(account.checkbox().checked,false,'reset after the sign-up');
  assert.ok(account.button('LINK ERNEUT SENDEN')&&account.button('ANMELDUNG ZURÜCKZIEHEN'),'pending: new link or withdraw');
 }finally{await account.done()}
});

test('pending: a new link needs the checkbox again; a refusal (rate limit) is shown',async()=>{
 const account=await mount([status('pending',{expired:true})],{subscribeStatus:429,subscribeReply:()=>({error:'Zu viele Anmeldungen in kurzer Zeit. Bitte warte etwas und versuche es dann erneut.',code:'rate_limited'})});
 try{
  await account.open();
  assert.equal(account.status(),'Bestätigung ausstehend');
  assert.match(account.container.querySelector('.account-newsletter').textContent,/Bestätigungslink an ayse@example\.de ist abgelaufen/);
  await account.click(account.checkbox());
  await account.click(account.button('LINK ERNEUT SENDEN'));
  assert.equal(account.posts.length,1);
  assert.match(account.note(),/Zu viele Anmeldungen/);
  assert.equal(account.status(),'Bestätigung ausstehend');
 }finally{await account.done()}
});

test('subscribed: unsubscribe with one click, recorded by the database',async()=>{
 const account=await mount([status('confirmed'),status('unsubscribed')]);
 try{
  await account.open();
  assert.equal(account.status(),'Angemeldet');
  assert.equal(account.checkbox(),null,'no checkbox while subscribed');
  await account.click(account.button('VOM NEWSLETTER ABMELDEN'));
  assert.ok(account.calls.some(([name,args])=>name==='unsubscribe_my_newsletter_v1'&&args.p_tenant_id==='tenant-a'));
  assert.equal(account.posts.length,0);
  assert.equal(account.status(),'Nicht angemeldet');
  assert.match(account.note(),/Du bist abgemeldet/);
  assert.equal(account.checkbox().checked,false,'sign up again: unticked');
 }finally{await account.done()}
});

test('an account without a confirmed address sees why and gets no form',async()=>{
 const account=await mount([status('none',{email:null})]);
 try{
  await account.open();
  assert.match(account.container.querySelector('.account-newsletter').textContent,/Bitte bestätige zuerst die E-Mail-Adresse deines Kontos/);
  assert.equal(account.checkbox(),null);
 }finally{await account.done()}
});
