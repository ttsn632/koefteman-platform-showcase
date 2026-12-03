// Mounts the kitchen page of kueche.koefteman.example (src/KitchenApp.tsx) in jsdom for a test: transpiles it and the modules
// it imports into a temporary folder ('./main' hands out the test's Supabase stub), renders it with react-dom/client and
// returns helpers to query and click. No browser, no network: every Worker call is recorded and answers 404, or what the
// test's api(path, body) returns (a Response, or undefined for the 404).
import {withListOrders} from './list-orders.mjs';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,join,relative} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import ts from 'typescript';

const require=createRequire(new URL('../package.json',import.meta.url));
const srcRoot=new URL('../src/',import.meta.url);
const pkgRoot=new URL('../../../packages/',import.meta.url);
const dir=mkdtempSync(join(tmpdir(),'kitchen-app-'));
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}));
const NPM=['react','react/jsx-runtime','react-dom','react-dom/client','lucide-react'];
const written=new Set();
const outPath=file=>{
 const rel=relative(fileURLToPath(srcRoot),fileURLToPath(file));
 return join(dir,rel.startsWith('..')?join('_packages',relative(fileURLToPath(pkgRoot),fileURLToPath(file))):rel).replace(/\.tsx?$/,'.mjs');
};
function emit(file){
 if(written.has(String(file)))return;written.add(String(file));
 const js=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
  .replace(/^import ["'][^"']+\.css["'];?$/gm,'')
  .replace(/from ["']([^"']+)["']/g,(match,specifier)=>{
   if(specifier==='./main')return `from '${pathToFileURL(join(dir,'testMain.mjs')).href}'`;
   if(NPM.includes(specifier))return `from '${pathToFileURL(require.resolve(specifier)).href}'`;
   if(specifier.startsWith('@koefteman/')){
    // The package's own export map (e.g. hellocash-catalog -> src/hellocashCatalog.ts).
    const [,pkg,...module]=specifier.split('/');
    const exports=JSON.parse(readFileSync(new URL(`${pkg}/package.json`,pkgRoot),'utf8')).exports??{};
    const target=new URL(`${pkg}/${exports['./'+module.join('/')]??`src/${module.join('/')}.ts`}`.replace('/./','/'),pkgRoot);
    emit(target);
    return `from '${pathToFileURL(outPath(target)).href}'`;
   }
   if(!specifier.startsWith('.'))throw new Error(`unexpected import ${specifier}`);
   const target=['.ts','.tsx'].map(ext=>new URL(specifier+ext,file)).find(url=>existsSync(url));
   emit(target);
   return `from '${pathToFileURL(outPath(target)).href}'`;
  });
 mkdirSync(dirname(outPath(file)),{recursive:true});
 writeFileSync(outPath(file),js);
}
writeFileSync(join(dir,'testMain.mjs'),'export const supabase=new Proxy({},{get:(_,key)=>globalThis.__kitchenAppSupabase[key]});\n');
emit(new URL('KitchenApp.tsx',srcRoot));
const {default:KitchenApp}=await import(pathToFileURL(outPath(new URL('KitchenApp.tsx',srcRoot))).href);
const {createElement:h}=await import(pathToFileURL(require.resolve('react')).href);

// db: the Supabase stub the page uses; hash: the address hash the page opens with (#theke, ...); title: the document title
// before the page mounts (kueche.html: "Küche"); api: answers Worker calls (see above).
export async function mountKitchen({db,hash='',title='Küche',api=()=>undefined}){
 const {JSDOM}=require('jsdom');
 const win=new JSDOM(`<!doctype html><title>${title}</title><body></body>`,{url:`https://kueche.koefteman.example/${hash}`,pretendToBeVisual:true}).window;
 win.matchMedia=()=>({matches:true,addEventListener(){},removeEventListener(){}});
 const keys=['window','document','localStorage','navigator','HTMLElement','Node','IS_REACT_ACT_ENVIRONMENT','__kitchenAppSupabase'];
 const saved=Object.fromEntries(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of keys)Object.defineProperty(globalThis,key,{value:key==='IS_REACT_ACT_ENVIRONMENT'?true:key==='__kitchenAppSupabase'?withListOrders(db):win[key],configurable:true,writable:true});
 const fetched=[];const prevFetch=globalThis.fetch;
 globalThis.fetch=async(input,init={})=>{fetched.push(String(input));
  return (await api(String(input),init.body?JSON.parse(init.body):null))??new Response('{}',{status:404})};
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const container=win.document.createElement('div');win.document.body.appendChild(container);
 const root=createRoot(container);
 const settle=()=>act(()=>new Promise(resolve=>setTimeout(resolve,0)));
 await act(async()=>{root.render(h(KitchenApp))});await settle();await settle();
 const $$=selector=>[...win.document.querySelectorAll(selector)];
 // A tab's name is its label; the red count on Bestellungen ("1 neu") is not part of it.
 const label=b=>(b.classList.contains('kitchen-tab')?b.querySelector('span'):b).textContent.trim();
 const tabs=()=>$$('.kitchen-host-tabs button').map(label);
 const current=()=>$$('.kitchen-host-tabs [aria-current="page"]').map(label);
 return {win,$$,tabs,current,fetched,
  main:()=>win.document.querySelector('.kitchen-host-main'),
  button:text=>$$('button').find(b=>label(b)===text),
  async click(el){assert.ok(el,'element to click');await act(async()=>{el.click()});await settle()},
  // Fires a window or document event (focus, blur, visibilitychange) inside act, then lets the page settle.
  async fire(type,target=win){await act(async()=>{target.dispatchEvent(new win.Event(type))});await settle();await settle()},
  async wait(ms){await act(()=>new Promise(resolve=>setTimeout(resolve,ms)));await settle()},
  async done(){await act(async()=>root.unmount());globalThis.fetch=prevFetch;for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()}};
}
