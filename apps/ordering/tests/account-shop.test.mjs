// Account boot (AccountShop.tsx): while the root tenant lookup is pending the shop shows a loading shell with the
// footer (never blank, never the catalog); a missing or failed tenant leaves via onBack; with a tenant the account
// view renders and owns that PageView. One intended account view must not also mount OrderingApp.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {loadModule} from '../../admin/tests/load-module.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {createElement:h}=require('react');
const {JSDOM}=require('jsdom');
const {default:AccountShop}=await loadModule('../../ordering/src/AccountShop.tsx');
const pixels=await loadModule('../../ordering/src/adPixels.ts');

const TENANT={id:'22222222-2222-4222-8222-222222222222',name:'Teststube',currency:'EUR',domain:'shop.example'};

function tenantClient(reply){
 let resolve;
 const pending=new Promise(r=>{resolve=r});
 const auth={getSession:async()=>({data:{session:null}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})};
 const from=table=>{
  if(table!=='tenants')return{select:()=>({eq:()=>({eq:()=>({order:()=>({order:async()=>({data:[],error:null})})}),in:async()=>({data:[],error:null}),maybeSingle:async()=>({data:null,error:null})})})};
  const maybeSingle=()=>pending.then(v=>typeof v==='function'?v():v);
  return{select:()=>({eq:()=>({eq:()=>({maybeSingle})})})};
 };
 return{supabase:{from,auth,rpc:async()=>({data:null,error:null})},settle:value=>resolve(value??reply)};
}

async function mount(reply,props={}){
 const dom=new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>',{url:'https://shop.example/?account=1',pretendToBeVisual:true});
 const saved={};
 for(const key of['window','document','navigator','location','HTMLElement','HTMLInputElement','Node','Event','MouseEvent','getComputedStyle','requestAnimationFrame','cancelAnimationFrame','localStorage','sessionStorage','IS_REACT_ACT_ENVIRONMENT']){
  saved[key]=Object.getOwnPropertyDescriptor(globalThis,key);
  const value=key==='IS_REACT_ACT_ENVIRONMENT'?true:dom.window[key];
  if(value!==undefined)Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
 }
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const left=[];
 const client=tenantClient(reply);
 const root=createRoot(dom.window.document.getElementById('root'));
 await act(async()=>{root.render(h(AccountShop,{supabase:client.supabase,onBack:()=>left.push(1),...props}))});
 await act(()=>new Promise(r=>setTimeout(r,0)));
 return{
  dom,left,client,
  text:()=>dom.window.document.getElementById('root').textContent??'',
  html:()=>dom.window.document.getElementById('root').innerHTML,
  async settle(value){await act(async()=>{client.settle(value);await Promise.resolve();await new Promise(r=>setTimeout(r,0))})},
  async unmount(){await act(async()=>root.unmount());for(const[key,desc]of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}dom.window.close()},
 };
}

test('account boot: pending tenant lookup shows loading with the footer, not the catalog or a blank root',async()=>{
 const view=await mount({data:TENANT,error:null});
 try{
  assert.match(view.text(),/Wird geladen/);
  assert.match(view.html(),/site-footer/);
  assert.match(view.html(),/Cookies/);
  assert.equal(view.dom.window.document.querySelector('.account-page'),null);
  assert.equal(view.left.length,0);
 }finally{await view.unmount()}
});

test('account boot: a tenant renders the account view once; PageView waits until then',async()=>{
 const view=await mount({data:TENANT,error:null});
 try{
  assert.equal(view.dom.window.document.querySelector('.account-page'),null,'no account PageView target yet');
  pixels.loadPixels([{provider:'meta',pixelId:'123456789012345'}],view.dom.window);
  assert.equal(view.dom.window.fbq.queue.filter(args=>args[1]==='PageView').length,0,'loading shell does not PageView');
  await view.settle({data:TENANT,error:null});
  assert.ok(view.dom.window.document.querySelector('.account-page'));
  assert.match(view.text(),/Einloggen|Konto erstellen/);
  assert.match(view.html(),/site-footer/);
  assert.equal(view.left.length,0);
  assert.equal(view.dom.window.fbq.queue.filter(args=>args[1]==='PageView').length,1,'one PageView when the account view renders');
 }finally{await view.unmount()}
});

test('account boot: missing tenant leaves the account view',async()=>{
 const view=await mount({data:null,error:null});
 try{
  await view.settle({data:null,error:null});
  assert.deepEqual(view.left,[1]);
  assert.equal(view.dom.window.document.querySelector('.account-page'),null);
 }finally{await view.unmount()}
});

test('account boot: a failed tenant lookup leaves the account view',async()=>{
 const view=await mount({data:null,error:{message:'down'}});
 try{
  await view.settle({data:null,error:{message:'down'}});
  assert.deepEqual(view.left,[1]);
 }finally{await view.unmount()}
});

test('account boot: a rejected tenant lookup leaves the account view',async()=>{
 const view=await mount({data:TENANT,error:null});
 try{
  await view.settle(()=>Promise.reject(new TypeError('offline')));
  assert.deepEqual(view.left,[1]);
 }finally{await view.unmount()}
});

// UX report P0: the sign-in fields of Mein Konto have visible labels (not only placeholders) and the phone field
// opens the phone keyboard.
test('account sign-in: labelled fields, the phone keyboard for Telefon',async()=>{
 const view=await mount({data:TENANT,error:null});
 try{
  await view.settle();
  const doc=view.dom.window.document;
  const form=doc.querySelector('.account-auth form');
  assert.ok(form,'the sign-in form is shown');
  const labels=()=>[...form.querySelectorAll('label')].map(l=>{const field=l.querySelector('input,select');return [l.firstChild.textContent,field.getAttribute('type'),field.getAttribute('autocomplete')]});
  assert.deepEqual(labels(),[['E-Mail','email','email'],['Passwort','password','current-password']]);
  assert.equal(form.querySelectorAll('input[placeholder]').length,0);
  const {act}=require('react');
  const toggle=[...doc.querySelectorAll('.account-auth .text-button')].find(b=>b.textContent.startsWith('Noch kein Konto'));
  await act(async()=>{toggle.dispatchEvent(new view.dom.window.MouseEvent('click',{bubbles:true}))});
  // Age rule (docs/KUNDENKONTO_ALTER.md): the age in years as a number (no birth date) and the checkbox for 14/15 with the parents' consent.
  assert.deepEqual(labels(),[['Name',null,'name'],['Telefon','tel','tel'],['E-Mail','email','email'],['Passwort','password','new-password'],
   ['Wie alt bist du? (in Jahren)','number','off'],['','checkbox',null]]);
  assert.equal(form.querySelectorAll('select').length,0,'no age ranges to choose');
 }finally{await view.unmount()}
});

// "Jetzt Freunde einladen" on the start page (docs/EMPFEHLUNGEN.md "Werbung auf der Startseite"): a guest gets the
// sign-in with a line saying where the own link will be once signed in.
test('account opened on Freunde werben as a guest: sign in first, with a hint where the link comes',async()=>{
 const view=await mount({data:TENANT,error:null},{initialTab:'referral'});
 try{
  await view.settle();
  assert.ok(view.dom.window.document.querySelector('.account-auth form'),'the sign-in form');
  assert.match(view.text(),/Melde dich an oder erstelle ein Konto\. Danach findest du hier unter „Freunde werben“ deinen persönlichen Link für deine Freunde\./);
 }finally{await view.unmount()}
 const plain=await mount({data:TENANT,error:null});
 try{await plain.settle();assert.ok(!/Freunde werben/.test(plain.text()),'opened from the account icon: no hint')}finally{await plain.unmount()}
});
