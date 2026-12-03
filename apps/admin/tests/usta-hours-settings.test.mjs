// Einstellungen → Öffnungszeiten next to Usta's cards (docs/USTA_OEFFNUNGSZEITEN_STATISTIKEN.md): the form saves through
// set_opening_hours_v1 with the week it read as p_expected, so a form opened before a change (Usta's card, another tab)
// never overwrites it; refused as stale it reads the current week and says nothing was saved. A confirmed card
// (HOURS_CHANGED) makes the form and the closed days read again. jsdom, Supabase stub, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';

const require=createRequire(new URL('../package.json',import.meta.url));
const dir=mkdtempSync(join(tmpdir(),'usta-hours-settings-'));
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}));
const pkg=name=>new URL(`../../../packages/${name}`,import.meta.url);
const transpile=source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
 .replace(/^import ["'][^"']+\.css["'];?$/gm,'')
 .replace(/from ["'](\.\.?\/[A-Za-z/]+)["']/g,"from '$1.mjs'")
 .replace(/from ["']@koefteman\/([a-z-]+)\/([a-z-]+)["']/g,(_,p,m)=>{
  const target=JSON.parse(readFileSync(new URL(`${p}/package.json`,pkg('')),'utf8')).exports?.[`./${m}`];
  const out=`_pkg/${p}/${m}.mjs`;mkdirSync(dirname(join(dir,out)),{recursive:true});
  writeFileSync(join(dir,out),transpile(readFileSync(new URL(target,pkg(`${p}/`)),'utf8')).replace(/from '\.\/([A-Za-z]+)\.mjs'/g,(s,f)=>{
   writeFileSync(join(dir,`_pkg/${p}/${f}.mjs`),transpile(readFileSync(new URL(`src/${f}.ts`,pkg(`${p}/`)),'utf8')));return s}));
  return `from '${pathToFileURL(join(dir,out)).href}'`;
 })
 .replace(/from ["'](react|react-dom|react\/jsx-runtime|lucide-react)["']/g,(_,m)=>`from '${pathToFileURL(require.resolve(m)).href}'`);
for(const file of readdirSync(new URL('../src/',import.meta.url),{recursive:true}).filter(f=>/\.tsx?$/.test(f)&&!['main.tsx','worker.ts'].includes(f)&&!f.startsWith('kiosk')&&!f.includes('Kiosk'))){
 mkdirSync(dirname(join(dir,file)),{recursive:true});writeFileSync(join(dir,file.replace(/\.tsx?$/,'.mjs')),transpile(readFileSync(new URL(`../src/${file}`,import.meta.url),'utf8')));
}
writeFileSync(join(dir,'main.mjs'),'export const supabase=new Proxy({},{get:(_,key)=>globalThis.__ustaHoursSettings[key]});export let initialRecovery=null;');
const load=name=>import(pathToFileURL(join(dir,name)).href);
const {JSDOM}=require('jsdom');
const win=new JSDOM('<!doctype html><body></body>',{url:'https://admin.koefteman.example/',pretendToBeVisual:true}).window;
win.matchMedia=()=>({matches:true,addEventListener(){},removeEventListener(){}});
for(const key of ['window','document','localStorage','navigator','HTMLElement','Node'])Object.defineProperty(globalThis,key,{value:win[key],configurable:true,writable:true});
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const {default:SettingsPage}=await load('SettingsPage.mjs');
const {HOURS_CHANGED}=await load('hoursAgentModel.mjs');
const {act,createElement:h}=require('react');
const {createRoot}=require('react-dom/client');

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a';
const row=(weekday,opens,closes)=>({weekday,is_closed:false,opens_at:`${opens}:00`,closes_at:`${closes}:00`});
// The stored week, changed by the test as Usta's card would; every read and RPC recorded.
function stubDb(){
 const state={week:[row(1,'11:00','22:00'),row(2,'11:00','22:00')],closed:[],reads:{hours:0,closed:0},rpcs:[]};
 const query=table=>{
  const q={select:()=>q,eq:()=>q,gte:()=>q,order:()=>q,limit:()=>q,maybeSingle:()=>q,update:()=>q,
   then(resolve){
    if(table==='tenant_opening_hours'){state.reads.hours++;return resolve({data:state.week.map(r=>({...r})),error:null})}
    if(table==='tenant_closed_days'){state.reads.closed++;return resolve({data:state.closed,error:null})}
    return resolve({data:table==='tenants'?{name:'Köfteman Demo',pickup_minutes:15,delivery_minutes:40}:[],error:null});
   }};
  return q;
 };
 return {state,from:query,auth:{getUser:async()=>({data:{user:null}})},
  rpc(name,args){
   state.rpcs.push([name,args]);
   if(name!=='set_opening_hours_v1')return Promise.resolve({data:null,error:null});
   const now=state.week.map(r=>({weekday:r.weekday,closed:r.is_closed,opens:r.opens_at.slice(0,5),closes:r.closes_at.slice(0,5)}));
   if(args.p_expected&&JSON.stringify(args.p_expected)!==JSON.stringify(now))return Promise.resolve({data:null,error:{code:'P0001',hint:'stale',message:'The opening hours changed meanwhile'}});
   state.week=args.p_days.map(d=>row(d.weekday,d.opens,d.closes));
   return Promise.resolve({data:{changed:true,week:args.p_days},error:null});
  }};
}
async function mountSettings(db){
 globalThis.__ustaHoursSettings=db;
 localStorage.setItem('koefteman-admin-settings-section','hours');
 const container=document.createElement('div');document.body.appendChild(container);
 const root=createRoot(container);
 const settle=async()=>{for(let i=0;i<4;i++)await act(()=>new Promise(r=>setTimeout(r,0)))};
 const asset={url:null,busy:false,error:'',upload(){},remove(){}};
 await act(async()=>{root.render(h(SettingsPage,{tenantId:TENANT,tenantName:'Köfteman Demo',logo:asset,icon:asset,onTenantName(){},demo:{active:false,loading:false,set(){}}}))});
 await settle();
 const opens=()=>[...container.querySelectorAll('input[aria-label="Öffnet um"]')];
 const set=async(input,value)=>{await act(async()=>{Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new win.Event('input',{bubbles:true}))});await settle()};
 const save=async()=>{const b=[...container.querySelectorAll('button')].find(b=>b.textContent.includes('Öffnungszeiten speichern'));await act(async()=>{b.click()});await settle()};
 return {container,opens,set,save,settle,async done(){await act(async()=>root.unmount());container.remove()}};
}

test('Einstellungen saves the week with the week it read as expected (source admin_ui)',async()=>{
 const db=stubDb();const page=await mountSettings(db);
 try{
  assert.deepEqual(page.opens().map(i=>i.value),['11:00','11:00']);
  await page.set(page.opens()[0],'12:00');await page.save();
  const [[name,args]]=db.state.rpcs.filter(r=>r[0]==='set_opening_hours_v1');
  assert.equal(name,'set_opening_hours_v1');
  assert.deepEqual(args,{p_tenant_id:TENANT,p_source:'admin_ui',
   p_days:[{weekday:1,closed:false,opens:'12:00',closes:'22:00'},{weekday:2,closed:false,opens:'11:00',closes:'22:00'}],
   p_expected:[{weekday:1,closed:false,opens:'11:00',closes:'22:00'},{weekday:2,closed:false,opens:'11:00',closes:'22:00'}]});
  assert.match(page.container.textContent,/Öffnungszeiten gespeichert/);
  await page.set(page.opens()[1],'13:00');await page.save();
  assert.deepEqual(db.state.rpcs.filter(r=>r[0]==='set_opening_hours_v1')[1][1].p_expected[0],{weekday:1,closed:false,opens:'12:00',closes:'22:00'},'after saving, the saved week is the expected one');
 }finally{await page.done()}
});

test('a change made meanwhile (Usta\'s card) is not overwritten: stale, the current week is read, nothing saved',async()=>{
 const db=stubDb();const page=await mountSettings(db);
 try{
  db.state.week[1]=row(2,'15:00','22:00'); // Usta's card, in another tab, without this page hearing it
  await page.set(page.opens()[0],'12:00');await page.save();
  assert.equal(db.state.week[0].opens_at,'11:00:00','not overwritten');assert.equal(db.state.week[1].opens_at,'15:00:00');
  assert.match(page.container.textContent,/inzwischen geändert \(etwa über Usta\); hier steht jetzt der aktuelle Stand\. Nichts gespeichert\./);
  assert.deepEqual(page.opens().map(i=>i.value),['11:00','15:00'],'the form shows the current week');
 }finally{await page.done()}
});

test('a confirmed card (HOURS_CHANGED) makes the hours and the closed days read again',async()=>{
 const db=stubDb();const page=await mountSettings(db);
 try{
  const before={...db.state.reads};
  db.state.week[0]=row(1,'12:00','22:00');db.state.closed=[{day:'2026-12-24',note:'Heiligabend'}];
  await act(async()=>{window.dispatchEvent(new win.Event(HOURS_CHANGED))});await page.settle();
  assert.ok(db.state.reads.hours>before.hours&&db.state.reads.closed>before.closed);
  assert.deepEqual(page.opens().map(i=>i.value),['12:00','11:00']);
  assert.match(page.container.textContent,/24\.12\.2026.*Heiligabend/);
 }finally{await page.done()}
});
