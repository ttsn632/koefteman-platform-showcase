// Mounts the admin shell (src/AdminShell.tsx) in jsdom for a test: transpiles it and the modules it imports into a
// temporary folder (react, react-dom and the workspace packages resolved), renders it with react-dom/client and
// returns helpers to query and click; mountComponent does the same for any other admin component. No browser, no network.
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
const dir=mkdtempSync(join(tmpdir(),'admin-shell-'));
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}));
const written=new Set();
const NPM=['react','react/jsx-runtime','react-dom','react-dom/client','lucide-react'];
const outPath=file=>{
 const rel=relative(fileURLToPath(srcRoot),fileURLToPath(file));
 return join(dir,rel.startsWith('..')?join('_packages',relative(fileURLToPath(pkgRoot),fileURLToPath(file))):rel).replace(/\.tsx?$/,'.mjs');
};
function emit(file){
 if(written.has(String(file)))return;written.add(String(file));
 const js=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
  .replace(/^import ["'][^"']+\.css["'];?$/gm,'')
  .replace(/from ["']([^"']+)["']/g,(match,specifier)=>{
   if(NPM.includes(specifier))return `from '${pathToFileURL(require.resolve(specifier)).href}'`;
   if(specifier.startsWith('@koefteman/')){
    const [,pkg,...module]=specifier.split('/');
    // src/<name>.ts, else the package's own export map (e.g. @koefteman/database/auth-errors → src/authErrors.ts).
    let target=new URL(`${pkg}/src/${module.join('/')}.ts`,pkgRoot);
    if(!existsSync(target)){
     const exported=JSON.parse(readFileSync(new URL(`${pkg}/package.json`,pkgRoot),'utf8')).exports?.[`./${module.join('/')}`];
     if(typeof exported==='string'&&exported.endsWith('.ts'))target=new URL(exported,new URL(`${pkg}/`,pkgRoot));
    }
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
emit(new URL('AdminShell.tsx',srcRoot));
emit(new URL('TopbarPopover.tsx',srcRoot)); // the header chips handed in as status (e.g. Bestellannahme), same module instances
const {default:AdminShell}=await import(pathToFileURL(join(dir,'AdminShell.mjs')).href);
const {createElement:h}=await import(pathToFileURL(require.resolve('react')).href);
// A module the shell imports, as the same instance the mounted shell uses (e.g. commandIntent for a page under test).
export const shellModule=name=>import(pathToFileURL(join(dir,`${name}.mjs`)).href);

// Screens: desktop (wide), tablet (rail) and phone; matchMedia answers the shell's queries for that width.
const SCREENS={desktop:1440,tablet:900,phone:390};
const matches=(width,query)=>{const min=/min-width:\s*(\d+)px/.exec(query);const max=/max-width:\s*(\d+)px/.exec(query);
 return (!min||width>=Number(min[1]))&&(!max||width<=Number(max[1]))};

// openAgent: the agent panel opened with its button after mounting where it starts closed (narrower screens).
export async function mountShell({mode='expanded',screen='desktop',openAgent=false,...over}={}){
 const calls={signOut:0,select:[],switchTenant:[],toggleSidebar:[]};
 const props={mode,onToggleSidebar:open=>calls.toggleSidebar.push(open),allowed:['overview','orders','products','agents','settings'],current:'overview',
  onSelect:view=>calls.select.push(view),badges:{},memberships:[],tenantId:'t1',tenantName:'Köfteman',onSwitchTenant:id=>calls.switchTenant.push(id),
  onSignOut:()=>{calls.signOut+=1},density:'standard',userEmail:'deniz.kaya@koefteman.example',role:'owner',children:h('div',null,'Inhalt'),...over};
 const page={...await mountElement(AdminShell,props,screen),calls};
 const agent=page.$('.agent-btn');
 if(openAgent&&agent?.getAttribute('aria-pressed')==='false')await page.click(agent);
 return page;
}

// Any other admin component (the default export of a file under src/), e.g. mountComponent('AgentsPage.tsx',{...props}).
export async function mountComponent(file,props={},{screen='desktop'}={}){
 const url=new URL(file,srcRoot);
 emit(url);
 const {default:Component}=await import(pathToFileURL(outPath(url)).href);
 return mountElement(Component,{...props},screen);
}

// A module under src/ as the same instance mounted components use (e.g. a hook), and a mount of any component function
// (e.g. a small harness around that hook).
export async function srcModule(file){const url=new URL(file,srcRoot);emit(url);return import(pathToFileURL(outPath(url)).href)}
export const mountFunction=(Component,props={},{screen='desktop'}={})=>mountElement(Component,{...props},screen);

async function mountElement(Component,props,screen){
 const {JSDOM}=require('jsdom');
 const win=new JSDOM('<!doctype html><body></body>',{url:'https://admin.koefteman.example/',pretendToBeVisual:true}).window;
 win.matchMedia=query=>({matches:matches(SCREENS[screen],query),addEventListener(){},removeEventListener(){}});
 const keys=['window','document','localStorage','navigator','HTMLElement','Node','IS_REACT_ACT_ENVIRONMENT'];
 const saved=Object.fromEntries(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of keys)Object.defineProperty(globalThis,key,{value:key==='IS_REACT_ACT_ENVIRONMENT'?true:win[key],configurable:true,writable:true});
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const container=win.document.createElement('div');win.document.body.appendChild(container);
 const root=createRoot(container);
 const settle=()=>act(()=>new Promise(resolve=>setTimeout(resolve,0)));
 await act(async()=>{root.render(h(Component,props))});await settle();
 const doc=win.document;
 const $=selector=>doc.querySelector(selector);
 const $$=selector=>[...doc.querySelectorAll(selector)];
 const button=text=>$$('button').find(b=>b.textContent.trim()===text);
 return {$,$$,button,win,doc,
  async click(el){assert.ok(el,'element to click');await act(async()=>{el.click()});await settle()},
  async key(init,target=doc){await act(async()=>{target.dispatchEvent(new win.KeyboardEvent('keydown',{bubbles:true,...init}))});await settle()},
  async change(el,value){assert.ok(el,'element to change');await act(async()=>{el.value=value;el.dispatchEvent(new win.Event('change',{bubbles:true}))});await settle()},
  async rerender(next){Object.assign(props,next);await act(async()=>{root.render(h(Component,props))});await settle()},
  async done(){await act(async()=>root.unmount());for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()}};
}
