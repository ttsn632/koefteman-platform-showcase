// The business's look in its shop (src/shopBrand.ts, src/ShopLogo.tsx, src/themes/mint.css, docs/SHOP_DESIGN.md):
// name, logo and design preset from the storefront row, the preset set early from the host's last visit, no Köfteman
// logo or name left in the shop's pages, and the Mint preset scoped so the default look ("papier") stays as it was.
// Mocked Supabase client and JSDOM; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {JSDOM} from 'jsdom';
import {loadModule} from '../../admin/tests/load-module.mjs';

const b=await loadModule('../../ordering/src/shopBrand.ts');
const logoModule=await loadModule('../../../packages/branding/src/logo.ts');
const require=createRequire(new URL('../package.json',import.meta.url));
const {createElement:h,act}=require('react');
const {createRoot}=require('react-dom/client');
const T='cafe0000-0000-4000-8000-00000000f00d',F='f00d0000-0000-4000-8000-0000000001c0';

test('logo source: the published address, else the uploaded file through the Worker (versioned by its uuid), else none',()=>{
 assert.equal(b.LOGO_ROUTE,logoModule.LOGO_ROUTE,'shop and Worker disagree on the logo route');
 assert.equal(b.logoSource({logo_url:'https://koefteman.de/images/logo.svg',logo_path:null}),'https://koefteman.de/images/logo.svg');
 assert.equal(b.logoSource({logo_url:null,logo_path:`${T}/${F}.webp`}),`/brand/logo?v=${F}`);
 assert.equal(b.logoSource({logo_url:null,logo_path:null}),null);
 assert.equal(b.logoSource({}),null);
});

test('brand: name trimmed, unknown or missing preset falls back to papier; title',()=>{
 assert.deepEqual(b.shopBrand({name:' Mint ',shop_theme:'mint'}),{name:'Mint',logoSrc:null,theme:'mint'});
 assert.equal(b.shopBrand({name:'X',shop_theme:'neon'}).theme,'papier');
 assert.equal(b.shopBrand({name:'X'}).theme,'papier');
 assert.deepEqual(b.SHOP_THEMES,['papier','mint']);
 assert.equal(b.shopTitle('Köfteman'),'Köfteman bestellen');
 assert.equal(b.shopTitle(''),'Bestellen');
});

const client=answers=>{const calls=[];return {calls,from(table){const call={table,filters:[]};calls.push(call);const q={
 eq(c,v){call.filters.push([c,v]);return q},maybeSingle(){return Promise.resolve(answers(call.columns))}};
 return {select(columns){call.columns=columns;return q}}}}};

test('loading: the active business of this host; without the shop_theme column (migration not applied) name, logo and default look',async()=>{
 const db=client(()=>({data:{name:'Mint',logo_url:null,logo_path:`${T}/${F}.png`,shop_theme:'mint'},error:null}));
 assert.deepEqual(await b.loadShopBrand(db,'mint.example'),{name:'Mint',logoSrc:`/brand/logo?v=${F}`,theme:'mint'});
 assert.deepEqual(db.calls,[{table:'tenants',columns:'name, logo_url, logo_path, shop_theme',filters:[['domain','mint.example'],['is_active',true]]}]);
 const old=client(columns=>/shop_theme/.test(columns)?{data:null,error:{code:'42703'}}:{data:{name:'Köfteman',logo_url:'/images/logo.svg',logo_path:null},error:null});
 assert.deepEqual(await b.loadShopBrand(old,'koefteman.de'),{name:'Köfteman',logoSrc:'/images/logo.svg',theme:'papier'});
 assert.deepEqual(old.calls.map(c=>c.columns),['name, logo_url, logo_path, shop_theme','name, logo_url, logo_path']);
 assert.equal(await b.loadShopBrand(client(()=>({data:null,error:null})),'x.example'),null);
 assert.equal(await b.loadShopBrand(client(()=>({data:null,error:{code:'500'}})),'x.example'),null);
 assert.equal(await b.loadShopBrand({from(){throw new Error('offline')}},'x.example'),null);
});

test('preset on <html>, remembered per host; storage that throws does not stop it',()=>{
 const store=new Map(),storage={setItem:(k,v)=>store.set(k,v)};
 const root={dataset:{}};
 b.applyShopTheme(root,'mint',storage);
 assert.equal(root.dataset.shopTheme,'mint');
 assert.equal(store.get(b.SHOP_THEME_KEY),'mint');
 const broken={setItem(){throw new Error('denied')}};
 b.applyShopTheme(root,'papier',broken);
 assert.equal(root.dataset.shopTheme,'papier');
});

test('index.html sets the remembered preset before the first paint, only known presets, and no business name',()=>{
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 for(const [stored,expected] of [...b.SHOP_THEMES.map(theme=>[theme,theme]),['neon',undefined],[null,undefined]]){
  const dom=new JSDOM(html,{runScripts:'dangerously',url:'https://shop.example/',beforeParse(win){if(stored)win.localStorage.setItem(b.SHOP_THEME_KEY,stored)}});
  assert.equal(dom.window.document.documentElement.dataset.shopTheme,expected,String(stored));
  assert.equal(dom.window.document.title,'Bestellen');
 }
});

const {default:LegalPage}=await loadModule('../../ordering/src/LegalPage.tsx');
const {ShopLogo,brandLabel}=await loadModule('../../ordering/src/ShopLogo.tsx');
async function mount(element){
 const dom=new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>',{url:'https://shop.example/impressum',pretendToBeVisual:true});
 const saved={};
 for(const key of['window','document','navigator','location','HTMLElement','Node','Event','MouseEvent','getComputedStyle','requestAnimationFrame','cancelAnimationFrame','localStorage','sessionStorage','IS_REACT_ACT_ENVIRONMENT']){
  saved[key]=Object.getOwnPropertyDescriptor(globalThis,key);
  const value=key==='IS_REACT_ACT_ENVIRONMENT'?true:dom.window[key];
  if(value!==undefined)Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
 }
 const root=createRoot(dom.window.document.getElementById('root'));
 await act(async()=>{root.render(element)});
 return{dom,root:dom.window.document.getElementById('root'),
  async unmount(){await act(async()=>root.unmount());for(const[key,desc]of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}dom.window.close()}};
}

test('the header shows the business\'s logo with its name as alt, else its name as wordmark, also when the logo fails',async()=>{
 b.setShopBrand({name:'Mint',logoSrc:`/brand/logo?v=${F}`,theme:'mint'});
 assert.equal(brandLabel('Startseite'),'Mint Startseite');
 let view=await mount(h(LegalPage,{supabase:null,page:null}));
 const link=view.root.querySelector('header a.wordmark');
 let img=link.querySelector('img.site-logo');
 assert.equal(img.getAttribute('src'),`/brand/logo?v=${F}`);
 assert.equal(img.getAttribute('alt'),'Mint');
 assert.equal(link.querySelector('.site-wordmark'),null);
 assert.doesNotMatch(view.root.innerHTML,/Köfteman|\/images\/logo\.svg/);
 await act(async()=>{img.dispatchEvent(new view.dom.window.Event('error'))});
 assert.equal(link.querySelector('img'),null);
 assert.equal(link.querySelector('.site-wordmark').textContent,'Mint');
 await view.unmount();

 view=await mount(h(ShopLogo,{decorative:true}));
 img=view.root.querySelector('img');
 assert.equal(img.getAttribute('alt'),'');
 await view.unmount();

 b.setShopBrand({name:'Teststube',logoSrc:null,theme:'papier'});
 assert.equal(brandLabel('Startseite'),'Teststube Startseite');
 view=await mount(h(LegalPage,{supabase:null,page:null}));
 assert.equal(view.root.querySelector('header img'),null);
 assert.equal(view.root.querySelector('header .site-wordmark').textContent,'Teststube');
 await view.unmount();
 view=await mount(h(ShopLogo,{decorative:true}));
 assert.equal(view.root.querySelector('.site-wordmark').getAttribute('aria-hidden'),'true');
 await view.unmount();
 b.setShopBrand({name:'',logoSrc:null,theme:'papier'});
 assert.equal(brandLabel('Startseite'),'Startseite');
});

test('brand not loaded: the header and its link label use the name the page loaded itself, never an empty wordmark',async()=>{
 b.setShopBrand({name:'',logoSrc:null,theme:'papier'});
 const supabase={from:()=>({select:()=>({eq:()=>({eq:()=>({maybeSingle:async()=>({data:{id:T,name:'Teststube'},error:null})})})})})};
 const view=await mount(h(LegalPage,{supabase,page:null}));
 await act(()=>new Promise(r=>setTimeout(r,0)));
 assert.equal(view.root.querySelector('header .site-wordmark').textContent,'Teststube');
 await view.unmount();
 assert.equal(brandLabel('Startseite','Teststube'),'Teststube Startseite');
 assert.equal(brandLabel('Speisekarte',undefined),'Speisekarte');
 b.setShopBrand({name:'Mint',logoSrc:null,theme:'mint'});
 const own=await mount(h(ShopLogo,{fallbackName:'Teststube'}));
 assert.equal(own.root.querySelector('.site-wordmark').textContent,'Mint');
 assert.equal(brandLabel('Speisekarte','Teststube'),'Mint Speisekarte');
 await own.unmount();
 b.setShopBrand({name:'',logoSrc:null,theme:'papier'});
});

const cssFiles=readdirSync(new URL('../src/',import.meta.url)).filter(f=>f.endsWith('.css'));
const styleRules=file=>{
 const dom=new JSDOM('<!doctype html><html><head></head><body></body></html>');
 const style=dom.window.document.createElement('style');
 style.textContent=readFileSync(new URL(`../src/${file}`,import.meta.url),'utf8');
 dom.window.document.head.append(style);
 const out=[];
 const walk=rules=>{for(const rule of rules){if(rule.cssRules)walk(rule.cssRules);else if(rule.style)out.push(rule)}};
 walk(style.sheet.cssRules);
 return out;
};

test('papier rounds 5 px through its tokens (owner 17.11.2026), the Mint preset only under data-shop-theme="mint"',()=>{
 for(const file of cssFiles)for(const rule of styleRules(file))for(let i=0;i<rule.style.length;i++){
  const name=rule.style[i];
  if(/radius/.test(name))assert.doesNotMatch(rule.style.getPropertyValue(name).trim(),/^0(px|%)?$/,`${file} ${rule.selectorText}: square corners go through --r-ctl`);
 }
 const papier=styleRules('shop-v2.css').filter(r=>r.selectorText===':root'&&r.style.getPropertyValue('--r-ctl'));
 assert.equal(papier.length,1);
 for(const token of ['--r-ctl','--r-card','--r-pill'])assert.equal(papier[0].style.getPropertyValue(token).trim(),'5px',token);
 const mint=styleRules('themes/mint.css');
 assert.ok(mint.length>30);
 for(const rule of mint)for(const sel of rule.selectorText.split(','))assert.match(sel.trim(),/^:root\[data-shop-theme=["']?mint["']?\]/,`unscoped selector: ${sel.trim()}`);
 const tokens=mint.find(r=>/^:root\[data-shop-theme=["']?mint["']?\]$/.test(r.selectorText.trim())&&r.style.getPropertyValue('--r-ctl'));
 assert.ok(tokens,'mint defines no radius tokens');
 assert.deepEqual(['--r-ctl','--r-card','--r-pill','--accent'].map(t=>tokens.style.getPropertyValue(t).trim()),['12px','16px','999px','#cc2a41']);
});
