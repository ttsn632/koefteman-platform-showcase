// Edit dialogs that must not lose a change silently (src/ui/Sheet.tsx, src/OptionCatalog.tsx, src/ProductCatalog.tsx),
// mounted in jsdom against a mocked Supabase: closing a changed option group by ✕, Abbrechen, Escape or the backdrop
// asks "Änderungen verwerfen?" first; a refused save shows in the fixed footer next to "Speichern"; staff see that
// only owners and admins save; "Max. pro Option" and its hint when no option may repeat; and a product whose
// unticked option group was not removed (RLS deletes nothing for staff, without an error) stays open with the
// refusal instead of closing as saved. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,join,relative} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import ts from 'typescript';

// The pages and the modules they import, transpiled into a temp dir; './main' hands out the test's Supabase stub.
const require=createRequire(new URL('../package.json',import.meta.url));
const srcRoot=new URL('../src/',import.meta.url);
const dir=mkdtempSync(join(tmpdir(),'edit-dialogs-'));
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}));
const written=new Set();
// Workspace packages (@koefteman/<name>/<module>) are compiled from their source next to the admin's.
const pkgRoot=new URL('../../../packages/',import.meta.url);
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
   if(['react','react/jsx-runtime','react-dom','lucide-react'].includes(specifier))return `from '${pathToFileURL(require.resolve(specifier)).href}'`;
   if(specifier.startsWith('@koefteman/')){
    const [,pkg,...module]=specifier.split('/');
    const target=new URL(`${pkg}/src/${module.join('/')}.ts`,pkgRoot);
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
writeFileSync(join(dir,'testMain.mjs'),'export const supabase=new Proxy({},{get:(_,key)=>globalThis.__editDialogsSupabase[key]});\n');
for(const page of ['OptionCatalog.tsx','ProductCatalog.tsx','CategoryCatalog.tsx','MenuCatalog.tsx'])emit(new URL(page,srcRoot));
// Assortment for the Kalkulation tab gate and the tab counts; the other catalogs are stubs so emit stays light.
for(const name of ['FoodInfoCatalog','Calculation']){
 const src=new URL(`${name}.tsx`,srcRoot);written.add(String(src));
 mkdirSync(dirname(outPath(src)),{recursive:true});
 writeFileSync(outPath(src),'export default function Stub(){return null}\n');
}
emit(new URL('Assortment.tsx',srcRoot));
const {default:OptionCatalog}=await import(pathToFileURL(join(dir,'OptionCatalog.mjs')).href);
const {default:ProductCatalog}=await import(pathToFileURL(join(dir,'ProductCatalog.mjs')).href);
const {default:MenuCatalog}=await import(pathToFileURL(join(dir,'MenuCatalog.mjs')).href);
const {default:Assortment,assortmentTabs}=await import(pathToFileURL(join(dir,'Assortment.mjs')).href);
const {default:MediaLibrary}=await import(pathToFileURL(join(dir,'MediaLibrary.mjs')).href);
const {COST_PROPOSALS_CHECK}=await import(pathToFileURL(join(dir,'sortimentAgentModel.mjs')).href);
const {createElement:h}=await import('react');

// A supabase-js stand-in: reads answer rows[table]; a delete answers deleted(ids) and an update updated(ids) as the rows
// they changed; errors['op table'] fails that write; rpc answers rpc[name]. calls records writes.
function mockSupabase({rows={},deleted=ids=>ids.map(group_id=>({group_id})),updated=ids=>ids.map(group_id=>({group_id})),errors={},rpc={}}={}){
 const calls=[];
 return {calls,from(table){
  const s={table,op:'select',ids:[],single:false};
  const q={select:()=>q,eq:()=>q,order:()=>q,limit:()=>q,
   in:(column,ids)=>{s.ids=ids;return q},single:()=>{s.single=true;return q},
   delete:()=>{s.op='delete';return q},insert:value=>{s.op='insert';s.value=value;return q},update:value=>{s.op='update';s.value=value;return q},
   then:(resolve,reject)=>{
    if(s.op!=='select')calls.push([s.op,table,s.op==='delete'?s.ids:s.value]);
    const data=s.op==='delete'?deleted(s.ids):s.op==='select'?rows[table]??[]:s.single?{id:'koefte'}:s.op==='update'?updated(s.ids):[];
    const error=errors[`${s.op} ${table}`]??null;
    return Promise.resolve(error?{data:null,error}:{data,error:null}).then(resolve,reject)}};
  return q},
  async rpc(name,args){calls.push(['rpc',name,args]);return rpc[name]?.(args)??{data:null,error:null}},
  storage:{from:bucket=>({getPublicUrl:path=>({data:{publicUrl:`https://cdn.test/${bucket}/${path}`}}),
   async list(){return {data:[],error:null}},async remove(paths){calls.push(['remove',bucket,paths]);return {data:null,error:null}},
   async upload(path){calls.push(['upload',bucket,path]);return {error:null}}})},
  auth:{async getSession(){return {data:{session:null}}}},
  channel(){const c={on:()=>c,subscribe:()=>c};return c},removeChannel(){}};
}

async function mount(element,supabase,setup=null){
 const {JSDOM}=require('jsdom');
 const win=new JSDOM('<!doctype html><body></body>',{url:'https://admin.koefteman.example/',pretendToBeVisual:true}).window;
 setup?.(win);
 win.matchMedia=()=>({matches:true,addEventListener(){},removeEventListener(){}});
 const keys=['window','document','localStorage','navigator','HTMLElement','Node','IS_REACT_ACT_ENVIRONMENT','__editDialogsSupabase'];
 const saved=Object.fromEntries(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of keys)Object.defineProperty(globalThis,key,{value:key==='IS_REACT_ACT_ENVIRONMENT'?true:key==='__editDialogsSupabase'?supabase:win[key],configurable:true,writable:true});
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const container=win.document.createElement('div');win.document.body.appendChild(container);
 const root=createRoot(container);
 const settle=()=>act(()=>new Promise(resolve=>setTimeout(resolve,0)));
 await act(async()=>{root.render(element)});await settle();
 const $=selector=>container.querySelector(selector);
 const button=text=>[...container.querySelectorAll('button')].find(b=>b.textContent.trim()===text);
 return {$,button,win,
  all:selector=>[...container.querySelectorAll(selector)],
  text:selector=>$(selector)?.textContent.replace(/\s+/g,' ').trim()??null,
  async click(el){assert.ok(el,'element to click');await act(async()=>{el.click()});await settle()},
  async run(fn){await act(async()=>{fn()});await settle()},
  async rerender(next){await act(async()=>{root.render(next)});await settle()},
  async mousedown(el){assert.ok(el,'element to press');await act(async()=>{el.dispatchEvent(new win.MouseEvent('mousedown',{bubbles:true}))});await settle()},
  async type(el,value){const set=Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype,'value').set;
   await act(async()=>{set.call(el,value);el.dispatchEvent(new win.Event('input',{bubbles:true}))});await settle()},
  async key(name){await act(async()=>{win.document.dispatchEvent(new win.KeyboardEvent('keydown',{key:name,bubbles:true}))});await settle()},
  async done(){await act(async()=>root.unmount());for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()}};
}

// "Extras": up to 3, Extra Fleisch and Käse once each, offered with Köfte Classic.
const GROUP={id:'g1',tenant_id:'tenant-a',kind:'options',name:'Extras',description:null,min_selections:0,max_selections:3,is_required:false,is_active:true,sort_order:0,
 free_selection_count:0,charge_additional_from_product:true,show_images:false,show_descriptions:false,source_category_id:null};
const ITEM=(id,product,sort)=>({id,group_id:'g1',name:product,linked_product_id:product,price_delta_cents:0,price_override_cents:null,max_quantity:1,default_selected:false,is_active:true,sort_order:sort});
const product=(id,name,category_id,cents)=>({id,name,slug:id,description:null,category_id,price_cents:cents,selling_price_gross_cents:cents,selling_price_net_cents:null,tax_rate:7,
 unit:'piece',stock_management:false,allow_negative_stock:false,is_available:true,is_sold_out:false,image_url:null,image_alt:null,sort_order:0});
const OPTION_ROWS={product_option_groups:[GROUP],product_option_group_items:[ITEM('i1','fleisch',0),ITEM('i2','kaese',1)],
 product_option_group_products:[{group_id:'g1',product_id:'koefte'}],
 products:[product('fleisch','Extra Fleisch','extras',300),product('kaese','Käse','extras',100),product('koefte','Köfte Classic','koefte',750)],
 categories:[{id:'extras',name:'Extras',is_active:true},{id:'koefte',name:'Köfte',is_active:true}]};
const REFUSED={save_option_group_v1:()=>({data:null,error:{message:'Only owners and admins of an active business may change option groups'}})};

test('option group: closing with changes asks first on ✕, Abbrechen, Escape and the backdrop; unchanged closes at once',async()=>{
 const page=await mount(h(OptionCatalog,{tenantId:'tenant-a',role:'owner'}),mockSupabase({rows:OPTION_ROWS}));
 try{
  const open=()=>page.click(page.$('.list-row-main'));
  const dialog=()=>page.$('[role="dialog"]');
  await open();
  assert.ok(page.$('.sheet.sheet-right[role="dialog"]'),'the option group editor is the right panel');
  await page.key('Escape');
  assert.equal(dialog(),null,'nothing changed: Escape closes');
  await open();
  await page.type(page.$('.sheet-body input'),'Extras groß');
  assert.equal(page.$('.sheet-discard'),null);
  for(const close of [()=>page.key('Escape'),()=>page.click(page.$('.sheet-head button[aria-label="Schließen"]')),
   ()=>page.click(page.button('Abbrechen')),()=>page.click(page.$('.sheet-backdrop'))]){
   await close();
   assert.ok(dialog(),'still open');
   assert.match(page.text('.sheet-foot'),/^Änderungen verwerfen\?/,'asked in the footer');
   assert.equal(page.button('Speichern'),undefined,'the prompt replaces the footer buttons');
   await page.click(page.button('Weiter bearbeiten'));
   assert.equal(page.$('.sheet-discard'),null);
   assert.equal(page.$('.sheet-body input').value,'Extras groß','the change is kept');
  }
  await page.click(page.button('Abbrechen'));
  await page.key('Escape');
  assert.equal(page.$('.sheet-discard'),null,'Escape on the prompt keeps editing');
  await page.click(page.button('Abbrechen'));
  await page.click(page.button('Verwerfen'));
  assert.equal(dialog(),null,'discarded');
  await open();
  assert.equal(page.$('.sheet-body input').value,'Extras','reopened as saved');
  await page.key('Escape');
  assert.equal(dialog(),null);
 }finally{await page.done()}
});

test('option group: a refused save shows in the footer next to Speichern; staff are told only owners and admins save',async()=>{
 const supabase=mockSupabase({rows:OPTION_ROWS,rpc:REFUSED});
 const page=await mount(h(OptionCatalog,{tenantId:'tenant-a',role:'staff'}),supabase);
 try{
  await page.click(page.$('.list-row-main'));
  assert.equal(page.text('.sheet-body .notice'),'Nur Inhaber und Admins können Optionsgruppen speichern.');
  await page.type(page.$('input[aria-label="Extra Fleisch max. pro Option"]'),'3');
  await page.click(page.button('Speichern'));
  assert.equal(supabase.calls.filter(([op,name])=>op==='rpc'&&name==='save_option_group_v1').length,1);
  assert.ok(page.$('[role="dialog"]'),'the dialog stays open');
  assert.equal(page.text('.sheet-foot .sheet-error'),'Nur Inhaber und Admins eines aktiven Betriebs können Optionsgruppen ändern.');
  assert.ok(page.$('.sheet-foot .sheet-error + .option-group-footer'),'next to the buttons');
  assert.equal(page.$('.sheet-body .notice-danger'),null,'not only at the top of the scrolling body');
 }finally{await page.done()}
 const owner=await mount(h(OptionCatalog,{tenantId:'tenant-a',role:'owner'}),mockSupabase({rows:OPTION_ROWS}));
 try{
  await owner.click(owner.$('.list-row-main'));
  assert.equal(owner.$('.sheet-body .notice'),null,'no hint for owners');
  await owner.type(owner.$('.sheet-body input'),'Extras neu');
  await owner.click(owner.button('Speichern'));
  assert.equal(owner.$('[role="dialog"]'),null,'saved: closed without asking');
  assert.equal(owner.text('.notice-ok'),'„Extras neu“ gespeichert.');
 }finally{await owner.done()}
});

test('option group: the per-option column is "Max. pro Option"; with every option once the dialog says Höchstens counts them together',async()=>{
 const page=await mount(h(OptionCatalog,{tenantId:'tenant-a',role:'owner'}),mockSupabase({rows:OPTION_ROWS}));
 try{
  await page.click(page.$('.list-row-main'));
  assert.ok(page.all('.option-items-table th').some(th=>th.textContent==='Max. pro Option'));
  assert.equal(page.all('.option-items-table th').some(th=>th.textContent==='Bis zu'),false);
  const hint=()=>page.all('.option-group-note').find(p=>p.textContent.startsWith('Jede Option ist nur einmal wählbar'));
  assert.ok(hint(),'Höchstens 3, Extra Fleisch and Käse once each');
  await page.type(page.$('input[aria-label="Extra Fleisch max. pro Option"]'),'3');
  assert.equal(hint(),undefined,'one option may repeat');
 }finally{await page.done()}
});

// Köfte Classic with "Extras" and "Saucen"; the edit untick "Extras".
const PRODUCT_ROWS={products:[product('koefte','Köfte Classic','koefte',750)],categories:[{id:'koefte',name:'Köfte',slug:'koefte',parent_id:null,is_active:true,sort_order:0}],
 product_option_groups:[{...GROUP},{...GROUP,id:'g2',name:'Saucen',sort_order:1}],
 product_option_group_products:[{group_id:'g1',show_in_menus:true},{group_id:'g2',show_in_menus:true}]};
const FOOD_INFO={allergens:[{code:'A',label:'A',name:'Gluten'}],additives:[],products:[],canEdit:true};
const FOOD={get_food_info_v1:()=>({data:FOOD_INFO,error:null})};
const EDIT='button[aria-label="Bearbeiten"]';
const choice=(page,name)=>page.all('.option-group-choice').find(l=>l.textContent.includes(name)).querySelector('input');
async function untickExtras(supabase,tick){
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-a'}),supabase);
 await page.click(page.$(EDIT));
 const extras=choice(page,'Extras');
 assert.equal(extras.checked,true);
 await page.click(extras);
 if(tick)await page.click(choice(page,tick));
 await page.click(page.button('Speichern'));
 return page;
}

test('product: an unticked option group that was not removed (0 rows deleted) keeps the form open with the refusal',async()=>{
 const supabase=mockSupabase({rows:PRODUCT_ROWS,deleted:()=>[]});
 const page=await untickExtras(supabase);
 try{
  assert.deepEqual(supabase.calls.find(([op])=>op==='delete'),['delete','product_option_group_products',['g1']]);
  assert.ok(page.$('form.sheet'),'not closed as if saved');
  assert.equal(page.text('.sheet-foot .sheet-error'),'Produkt gespeichert, die abgewählten Optionsgruppen aber nicht entfernt: Das dürfen nur Inhaber und Admins eines aktiven Betriebs.');
 }finally{await page.done()}
 const removed=mockSupabase({rows:PRODUCT_ROWS});
 const ok=await untickExtras(removed);
 try{assert.equal(ok.$('form.sheet'),null,'removed: saved and closed')}finally{await ok.done()}
});

test('product: a refused unlink still links a newly ticked group and keeps the form open with the refusal',async()=>{
 const rows={...PRODUCT_ROWS,product_option_groups:[...PRODUCT_ROWS.product_option_groups,{...GROUP,id:'g3',name:'Getränke',sort_order:2}]};
 const supabase=mockSupabase({rows,deleted:()=>[]});
 const page=await untickExtras(supabase,'Getränke');
 try{
  assert.deepEqual(supabase.calls.find(([op])=>op==='delete'),['delete','product_option_group_products',['g1']]);
  assert.deepEqual(supabase.calls.find(([op])=>op==='insert'),['insert','product_option_group_products',[{tenant_id:'tenant-a',product_id:'koefte',group_id:'g3',sort_order:2,show_in_menus:true}]]);
  assert.ok(page.$('form.sheet'),'not closed as if saved');
  assert.equal(page.text('.sheet-foot .sheet-error'),'Produkt gespeichert, die abgewählten Optionsgruppen aber nicht entfernt: Das dürfen nur Inhaber und Admins eines aktiven Betriebs.');
 }finally{await page.done()}
});

test('product: closing with changes asks first on ×, Abbrechen, Escape and the backdrop; unchanged closes at once',async()=>{
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-a'}),mockSupabase({rows:PRODUCT_ROWS,rpc:FOOD}));
 try{
  const open=()=>page.click(page.$(EDIT));
  const dialog=()=>page.$('form.sheet');
  const name=()=>page.$('form.sheet .form-grid input');
  await open();
  await page.key('Escape');
  assert.equal(dialog(),null,'nothing changed: Escape closes');
  await open();
  await page.click(page.$('.sheet-backdrop'));
  assert.equal(dialog(),null,'nothing changed: the backdrop closes');
  for(const change of [()=>page.type(name(),'Köfte Spezial'),()=>page.click(choice(page,'Extras')),
   ()=>page.click(page.$('input[aria-label="Saucen: auch bei Combos und Menüs anzeigen"]')),()=>page.click(page.$('.food-confirm input'))]){
   await open();
   await change();
   for(const close of [()=>page.key('Escape'),()=>page.click(page.$('.sheet-head button[aria-label="Schließen"]')),()=>page.click(page.button('Abbrechen')),()=>page.click(page.$('.sheet-backdrop'))]){
    await close();
    assert.ok(dialog(),'still open');
    assert.match(page.text('.sheet-foot'),/Änderungen verwerfen\?/);
    assert.equal(page.button('Speichern'),undefined,'the prompt replaces the footer buttons');
    await page.click(page.button('Weiter bearbeiten'));
    assert.ok(page.button('Speichern'));
   }
   await page.click(page.button('Abbrechen'));
   await page.click(page.button('Verwerfen'));
   assert.equal(dialog(),null,'discarded');
  }
  await open();
  assert.equal(name().value,'Köfte Classic','reopened as saved');
 }finally{await page.done()}
});

test('product: a show_in_menus change that updated no row keeps the form open with the refusal',async()=>{
 const supabase=mockSupabase({rows:PRODUCT_ROWS,updated:()=>[]});
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-a'}),supabase);
 try{
  await page.click(page.$(EDIT));
  await page.click(page.$('input[aria-label="Saucen: auch bei Combos und Menüs anzeigen"]'));
  await page.click(page.button('Speichern'));
  assert.deepEqual(supabase.calls.filter(([op,table])=>op==='update'&&table==='product_option_group_products'),[['update','product_option_group_products',{show_in_menus:false}]]);
  assert.ok(page.$('form.sheet'),'not closed as if saved');
  assert.equal(page.text('.sheet-foot .sheet-error'),'Produkt gespeichert, „auch bei Combos und Menüs anzeigen“ aber nicht geändert: Das dürfen nur Inhaber und Admins eines aktiven Betriebs.');
 }finally{await page.done()}
 const changed=mockSupabase({rows:PRODUCT_ROWS});
 const ok=await mount(h(ProductCatalog,{tenantId:'tenant-a'}),changed);
 try{
  await ok.click(ok.$(EDIT));
  await ok.click(ok.$('input[aria-label="Saucen: auch bei Combos und Menüs anzeigen"]'));
  await ok.click(ok.button('Speichern'));
  assert.equal(ok.$('form.sheet'),null,'changed: saved and closed');
 }finally{await ok.done()}
});

test('product: a new product whose group link fails keeps the saved allergens in the open form',async()=>{
 let declaration=null,loads=0,release=()=>{};
 const info=()=>({data:{...FOOD_INFO,products:[{productId:'koefte',name:'Köfte Classic',declaration}]},error:null});
 const supabase=mockSupabase({rows:{...PRODUCT_ROWS,product_option_group_products:[]},errors:{'insert product_option_group_products':{message:'network down'}},rpc:{
  get_food_info_v1:()=>++loads===1?info():new Promise(resolve=>{release=()=>resolve(info())}),
  set_product_food_info_v1:args=>{declaration=args.p_declaration;return {data:null,error:null}}}});
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-a'}),supabase);
 try{
  await page.click(page.button('Produkt'));
  await page.type(page.$('form.sheet .form-grid input'),'Köfte Neu');
  await page.type(page.$('form.sheet input[type="number"][required]'),'8.50');
  await page.click(page.$('.food-confirm input'));
  await page.click(page.$('.food-choice input'));
  await page.click(choice(page,'Extras'));
  await page.click(page.button('Speichern'));
  assert.deepEqual(declaration,{allergens:['A'],additives:[]});
  assert.ok(page.$('form.sheet'),'open with the error');
  assert.equal(page.text('.sheet-foot .sheet-error'),'network down');
  await page.run(release);
  assert.equal(page.$('.food-confirm input').checked,true,'allergens kept');
  assert.equal(page.$('.food-choice input').checked,true);
  const writes=supabase.calls.filter(([op,name])=>op==='rpc'&&name==='set_product_food_info_v1').length;
  await page.click(page.button('Speichern'));
  assert.equal(supabase.calls.filter(([op,name])=>op==='rpc'&&name==='set_product_food_info_v1').length,writes,'the saved declaration is not written again');
  assert.deepEqual(declaration,{allergens:['A'],additives:[]});
 }finally{await page.done()}
});

test('product: unticking and re-ticking an allergen is no change; Escape closes at once',async()=>{
 const info={...FOOD_INFO,allergens:[{code:'A',label:'A',name:'Gluten'},{code:'G',label:'G',name:'Milch'}],
  products:[{productId:'koefte',name:'Köfte Classic',declaration:{allergens:['A','G'],additives:[]}}]};
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-a'}),mockSupabase({rows:PRODUCT_ROWS,rpc:{get_food_info_v1:()=>({data:info,error:null})}}));
 try{
  await page.click(page.$(EDIT));
  const gluten=page.$('.food-choice input');
  assert.equal(gluten.checked,true);
  await page.click(gluten);
  await page.click(page.$('.food-choice input'));
  assert.equal(page.$('.food-choice input').checked,true);
  await page.key('Escape');
  assert.equal(page.$('form.sheet'),null,'closed without asking');
 }finally{await page.done()}
});

const COST_RPC={...FOOD,
 product_cost_fields_v1:()=>({data:[{product_id:'koefte',food_cost_net_cents:220,packaging_cost_net_cents:20}],error:null}),
 product_internal_fields_v1:()=>({data:[{product_id:'koefte',purchase_price_net_cents:100,stock_quantity:0,minimum_stock:0,sku:null,ean:null}],error:null})};

test('product: cost fields only for owners and admins; staff do not see or save them',async()=>{
 const owner=await mount(h(ProductCatalog,{tenantId:'tenant-a',role:'owner'}),mockSupabase({rows:PRODUCT_ROWS,rpc:COST_RPC}));
 try{
  await owner.click(owner.$(EDIT));
  assert.ok([...owner.all('label')].some(l=>l.textContent.startsWith('Wareneinsatz netto')),'owner sees food cost');
  assert.ok([...owner.all('label')].some(l=>l.textContent.includes('Verpackung netto')),'owner sees packaging');
  assert.equal(owner.all('form.sheet label').find(l=>l.textContent.startsWith('Wareneinsatz netto')).querySelector('input').value,'2,20');
 }finally{await owner.done()}
 const staffDb=mockSupabase({rows:PRODUCT_ROWS,rpc:COST_RPC});
 const staff=await mount(h(ProductCatalog,{tenantId:'tenant-a',role:'staff'}),staffDb);
 try{
  await staff.click(staff.$(EDIT));
  assert.equal([...staff.all('label')].some(l=>l.textContent.startsWith('Wareneinsatz netto')),false,'staff hide food cost');
  await staff.type(staff.$('form.sheet .form-grid input'),'Köfte Staff');
  await staff.click(staff.button('Speichern'));
  assert.equal(staffDb.calls.filter(([op,name])=>op==='rpc'&&name==='set_product_costs_v1').length,0);
  assert.equal(staffDb.calls.filter(([op,name])=>op==='rpc'&&name==='product_cost_fields_v1').length,0);
 }finally{await staff.done()}
});

test('product: catalog waits for costs; saving name alone does not clear stored food cost',async()=>{
 let releaseCosts=()=>{};
 const costsPending=new Promise(resolve=>{releaseCosts=()=>resolve({data:[{product_id:'koefte',food_cost_net_cents:220,packaging_cost_net_cents:20}],error:null})});
 const supabase=mockSupabase({rows:PRODUCT_ROWS,rpc:{...FOOD,
  product_cost_fields_v1:()=>costsPending,
  product_internal_fields_v1:()=>({data:[{product_id:'koefte',purchase_price_net_cents:100,stock_quantity:0,minimum_stock:0,sku:null,ean:null}],error:null}),
  set_product_costs_v1:()=>({data:null,error:null})}});
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-a',role:'owner'}),supabase);
 try{
  assert.match(page.text('.empty-state')??'',/Lade Katalog/);
  assert.equal(page.$(EDIT),null,'edit blocked until costs load');
  await page.run(releaseCosts);
  for(let i=0;i<30&&!page.$(EDIT);i++)await page.run(()=>{});
  assert.ok(page.$(EDIT));
  await page.click(page.$(EDIT));
  const food=page.all('form.sheet label').find(l=>l.textContent.startsWith('Wareneinsatz netto')).querySelector('input');
  const pack=page.all('form.sheet label').find(l=>l.textContent.includes('Verpackung netto')).querySelector('input');
  assert.deepEqual([food.value,pack.value],['2,20','0,20']);
  await page.type(page.$('form.sheet .form-grid input'),'Köfte Classic Plus');
  await page.click(page.button('Speichern'));
  assert.equal(supabase.calls.filter(([op,name])=>op==='rpc'&&name==='set_product_costs_v1').length,0,'unchanged hydrated costs are not rewritten');
 }finally{await page.done()}
});

test('product: failed cost load keeps dialog closed and offers retry',async()=>{
 let costsOk=false;
 const supabase=mockSupabase({rows:PRODUCT_ROWS,rpc:{...FOOD,
  product_cost_fields_v1:()=>costsOk
   ?{data:[{product_id:'koefte',food_cost_net_cents:220,packaging_cost_net_cents:20}],error:null}
   :{data:null,error:{message:'Kosten-RPC down'}},
  product_internal_fields_v1:()=>({data:[{product_id:'koefte',purchase_price_net_cents:100,stock_quantity:0,minimum_stock:0,sku:null,ean:null}],error:null}),
  set_product_costs_v1:()=>({data:null,error:null})}});
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-a',role:'owner'}),supabase);
 try{
  for(let i=0;i<30&&!(page.text('.notice-danger')??'').includes('Kosten-RPC');i++)await page.run(()=>{});
  assert.match(page.text('.notice-danger')??'',/Kosten-RPC down/);
  assert.ok(page.button('Erneut laden'),'retry after failed cost load');
  assert.equal(page.$(EDIT),null,'edit stays closed for managers until costs load');
  assert.equal(page.button('Produkt'),undefined);
  assert.equal(page.button('Kosten werden geladen')?.disabled,true);
  costsOk=true;
  await page.click(page.button('Erneut laden'));
  for(let i=0;i<30&&!page.$(EDIT);i++)await page.run(()=>{});
  assert.ok(page.$(EDIT));
  await page.click(page.$(EDIT));
  assert.ok(page.$('form.sheet'));
  assert.deepEqual([
   page.all('form.sheet label').find(l=>l.textContent.startsWith('Wareneinsatz netto')).querySelector('input').value,
   page.all('form.sheet label').find(l=>l.textContent.includes('Verpackung netto')).querySelector('input').value,
  ],['2,20','0,20']);
 }finally{await page.done()}
});

test('product: loads costs when role becomes owner after mount',async()=>{
 let releaseCosts=()=>{};
 const costsPending=new Promise(resolve=>{releaseCosts=()=>resolve({data:[{product_id:'koefte',food_cost_net_cents:220,packaging_cost_net_cents:20}],error:null})});
 const supabase=mockSupabase({rows:PRODUCT_ROWS,rpc:{...FOOD,
  product_cost_fields_v1:()=>costsPending,
  product_internal_fields_v1:()=>({data:[{product_id:'koefte',purchase_price_net_cents:100,stock_quantity:0,minimum_stock:0,sku:null,ean:null}],error:null}),
  set_product_costs_v1:()=>({data:null,error:null})}});
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-a',role:null}),supabase);
 try{
  assert.equal(supabase.calls.filter(([op,name])=>op==='rpc'&&name==='product_cost_fields_v1').length,0,'no cost RPC before manager role');
  for(let i=0;i<30&&!page.$(EDIT);i++)await page.run(()=>{});
  assert.ok(page.$(EDIT),'edit available before manager role');
  await page.rerender(h(ProductCatalog,{tenantId:'tenant-a',role:'owner'}));
  for(let i=0;i<30&&!page.button('Kosten werden geladen')&&!page.$(EDIT);i++)await page.run(()=>{});
  assert.equal(page.$(EDIT),null,'edit blocked until costs load for late owner');
  assert.equal(page.button('Kosten werden geladen')?.disabled,true);
  await page.run(releaseCosts);
  for(let i=0;i<30&&!page.$(EDIT);i++)await page.run(()=>{});
  assert.ok(supabase.calls.some(([op,name])=>op==='rpc'&&name==='product_cost_fields_v1'),'costs load once role is owner');
  await page.click(page.$(EDIT));
  const food=page.all('form.sheet label').find(l=>l.textContent.startsWith('Wareneinsatz netto')).querySelector('input');
  const pack=page.all('form.sheet label').find(l=>l.textContent.includes('Verpackung netto')).querySelector('input');
  assert.deepEqual([food.value,pack.value],['2,20','0,20'],'fields filled once at open from loaded costs');
  await page.type(food,'2,50');
  await page.click(page.button('Speichern'));
  const costWrites=supabase.calls.filter(([op,name])=>op==='rpc'&&name==='set_product_costs_v1');
  assert.equal(costWrites.length,1);
  assert.deepEqual(costWrites[0][2].p_costs,{foodCostNetCents:250,packagingCostNetCents:20},'packaging kept from open baseline');
 }finally{await page.done()}
});

test('product: dialog open before late owner role closes until costs load',async()=>{
 const supabase=mockSupabase({rows:PRODUCT_ROWS,rpc:{...COST_RPC,set_product_costs_v1:()=>({data:null,error:null})}});
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-a',role:null}),supabase);
 try{
  for(let i=0;i<30&&!page.$(EDIT);i++)await page.run(()=>{});
  await page.click(page.$(EDIT));
  assert.ok(page.$('form.sheet'),'staff-like open without cost fields');
  assert.equal([...page.all('label')].some(l=>l.textContent.startsWith('Wareneinsatz netto')),false);
  await page.rerender(h(ProductCatalog,{tenantId:'tenant-a',role:'owner'}));
  for(let i=0;i<60;i++){
   if(!page.$('form.sheet')&&(page.$(EDIT)||page.button('Kosten werden geladen')))break;
   await page.run(()=>{});
  }
  assert.equal(page.$('form.sheet'),null,'manager dialog stays closed until costs load');
  for(let i=0;i<30&&!page.$(EDIT);i++)await page.run(()=>{});
  await page.click(page.$(EDIT));
  const food=page.all('form.sheet label').find(l=>l.textContent.startsWith('Wareneinsatz netto')).querySelector('input');
  const pack=page.all('form.sheet label').find(l=>l.textContent.includes('Verpackung netto')).querySelector('input');
  assert.deepEqual([food.value,pack.value],['2,20','0,20'],'reopen fills costs into baseline');
  await page.type(food,'2,50');
  await page.click(page.button('Speichern'));
  const costWrites=supabase.calls.filter(([op,name])=>op==='rpc'&&name==='set_product_costs_v1');
  assert.equal(costWrites.length,1);
  assert.deepEqual(costWrites[0][2].p_costs,{foodCostNetCents:250,packagingCostNetCents:20});
 }finally{await page.done()}
});

test('product: costs at open are the discard baseline',async()=>{
 const supabase=mockSupabase({rows:PRODUCT_ROWS,rpc:COST_RPC});
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-a',role:'owner'}),supabase);
 try{
  for(let i=0;i<30&&!page.$(EDIT);i++)await page.run(()=>{});
  await page.click(page.$(EDIT));
  assert.deepEqual([
   page.all('form.sheet label').find(l=>l.textContent.startsWith('Wareneinsatz netto')).querySelector('input').value,
   page.all('form.sheet label').find(l=>l.textContent.includes('Verpackung netto')).querySelector('input').value,
  ],['2,20','0,20']);
  await page.click(page.button('Abbrechen'));
  assert.equal(page.$('.sheet-discard'),null,'loaded costs at open are not dirty');
  assert.equal(page.$('form.sheet'),null,'cancel closes without asking');
 }finally{await page.done()}
});

test('product: open buttons stay disabled until costs RPC lands',async()=>{
 let releaseCosts=()=>{};
 const costsPending=new Promise(resolve=>{releaseCosts=()=>resolve({data:[{product_id:'koefte',food_cost_net_cents:220,packaging_cost_net_cents:20}],error:null})});
 const supabase=mockSupabase({rows:PRODUCT_ROWS,rpc:{...FOOD,
  product_cost_fields_v1:()=>costsPending,
  product_internal_fields_v1:()=>({data:[{product_id:'koefte',purchase_price_net_cents:100,stock_quantity:0,minimum_stock:0,sku:null,ean:null}],error:null}),
  set_product_costs_v1:()=>({data:null,error:null})}});
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-a',role:'owner'}),supabase);
 try{
  assert.match(page.text('.empty-state')??'',/Lade Katalog/);
  assert.equal(page.button('Produkt'),undefined);
  assert.equal(page.$(EDIT),null);
  await page.run(releaseCosts);
  for(let i=0;i<60;i++){
   if(page.button('Produkt')&&page.$(EDIT))break;
   await page.run(()=>{});
  }
  assert.ok(page.button('Produkt'));
  await page.click(page.button('Produkt'));
  assert.ok(page.$('form.sheet'));
  const food=page.all('form.sheet label').find(l=>l.textContent.startsWith('Wareneinsatz netto')).querySelector('input');
  const pack=page.all('form.sheet label').find(l=>l.textContent.includes('Verpackung netto')).querySelector('input');
  assert.deepEqual([food.value,pack.value],['',''],'new product opens empty after costs ready');
  await page.type(page.$('form.sheet .form-grid input'),'Köfte Neu');
  await page.type(page.$('form.sheet input[type="number"][required]'),'8.50');
  await page.type(food,'1,10');
  await page.type(pack,'0,15');
  await page.click(page.button('Speichern'));
  const costWrites=supabase.calls.filter(([op,name])=>op==='rpc'&&name==='set_product_costs_v1');
  assert.equal(costWrites.length,1);
  assert.deepEqual(costWrites[0][2].p_costs,{foodCostNetCents:110,packagingCostNetCents:15});
 }finally{await page.done()}
});

test('Sortiment: Kalkulation tab only for owners and admins',async()=>{
 assert.ok(assortmentTabs('owner').includes('calculation'));
 assert.equal(assortmentTabs('staff').includes('calculation'),false);
 const owner=await mount(h(Assortment,{tenantId:'tenant-a',role:'owner'}),mockSupabase({rows:PRODUCT_ROWS,rpc:COST_RPC}));
 try{
  assert.ok(owner.button('Kalkulation'));
  await owner.click(owner.button('Kalkulation'));
  assert.equal(owner.$('[role="tab"][aria-selected="true"]').textContent,'Kalkulation');
 }finally{await owner.done()}
 const staff=await mount(h(Assortment,{tenantId:'tenant-a',role:'staff'}),mockSupabase({rows:PRODUCT_ROWS,rpc:FOOD}));
 try{
  assert.equal(staff.button('Kalkulation'),undefined);
  assert.ok(staff.$('[role="tab"][data-value="products"]'));
 }finally{await staff.done()}
});

// Product photos (docs/PRODUKTFOTOS.md): the product editor's photo section and the Mediathek.
const T_PHOTO={image_media_id:'m1',image_crops:{square:{x:0.125,y:0,w:0.75,h:1},wide:{x:0,y:0,w:1,h:1}},image_square_path:'tenant-a/r1-square.webp',image_wide_path:'tenant-a/r1-wide.webp',image_small_path:'tenant-a/r1-small.webp'};
const MEDIA_ROW=(id,extra={})=>({id,path:`tenant-a/${id}.webp`,thumb_path:`tenant-a/${id}-thumb.webp`,width:2400,height:1800,created_at:'2026-10-31T10:00:00Z',...extra});
const PHOTO_ROWS={...PRODUCT_ROWS,products:[{...product('koefte','Köfte Classic','koefte',750),...T_PHOTO,image_url:'https://example.invalid/alt.jpg'},product('ayran','Ayran','koefte',200)],
 product_media:[MEDIA_ROW('m1'),MEDIA_ROW('m2',{thumb_path:null})]};
const PHOTO_RPC={...COST_RPC,set_product_image_v1:a=>({data:{productId:a.p_product_id,image:a.p_image,replaced:['tenant-a/r1-square.webp','tenant-a/r1-wide.webp']},error:null})};

test('product photo: owners take a photo with the camera, upload one or pick one of the Mediathek, with the photo guide; the URL stays as fallback',async()=>{
 const supabase=mockSupabase({rows:PHOTO_ROWS,rpc:PHOTO_RPC});
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-a',role:'owner'}),supabase);
 try{
  assert.equal(page.$('.cell-product .thumb img').getAttribute('src'),'https://cdn.test/product-images/tenant-a/r1-square.webp','the list shows the square crop');
  await page.click(page.$(EDIT));
  assert.ok(page.$('.product-photo'),'photo section');
  assert.deepEqual(page.all('.photo-preview img').map(i=>i.getAttribute('src')),
   ['https://cdn.test/product-images/tenant-a/r1-wide.webp','https://cdn.test/product-images/tenant-a/r1-square.webp'],'shop crop first');
  const camera=page.$('.product-photo input[capture]');
  assert.equal(camera.getAttribute('capture'),'environment','the camera input opens the phone camera');
  assert.equal(camera.getAttribute('accept'),'image/*');
  assert.ok(page.button('Foto aufnehmen')&&page.button('Datei hochladen')&&page.button('Aus Mediathek')&&page.button('Zuschnitt ändern'));
  assert.match(page.text('.photo-guide'),/Licht.*Hintergrund.*Winkel/);
  assert.match(page.text('.product-image-section h3'),/Bild-URL \(Rückfall ohne Foto\)/);
  const url=page.all('form.sheet label').find(l=>l.textContent.startsWith('Bild-URL'));
  assert.equal(url.querySelector('input').value,'https://example.invalid/alt.jpg');
  await page.click(page.button('Aus Mediathek'));
  assert.deepEqual(page.all('.photo-tile img').map(i=>i.getAttribute('src')),
   ['https://cdn.test/product-images/tenant-a/m1-thumb.webp','https://cdn.test/product-images/tenant-a/m2.webp'],'library copies, the photo where there is none');
  await page.click(page.$('.photo-picker-head button'));
  assert.equal(page.$('.photo-picker'),null);
  await page.click(page.button('Foto entfernen'));
  assert.match(page.text('.product-photo'),/Wird mit „Speichern“ des Produkts übernommen/);
  assert.equal(page.$('.photo-preview img').getAttribute('alt'),'Bild der Bild-URL','after removing, the shop falls back to the URL');
  await page.click(page.button('Speichern'));
  const set=supabase.calls.filter(([op,name])=>op==='rpc'&&name==='set_product_image_v1');
  assert.deepEqual(set.map(c=>c[2]),[{p_tenant_id:'tenant-a',p_product_id:'koefte',p_image:null,p_source:'admin_ui'}]);
  assert.deepEqual(supabase.calls.find(c=>c[0]==='remove'),['remove','product-images',['tenant-a/r1-square.webp','tenant-a/r1-wide.webp']]);
  assert.equal(page.$('form.sheet'),null,'saved and closed');
 }finally{await page.done()}
});

test('product photo: a pending photo change asks before closing; staff see only the image URL and never set a photo',async()=>{
 const owner=await mount(h(ProductCatalog,{tenantId:'tenant-a',role:'owner'}),mockSupabase({rows:PHOTO_ROWS,rpc:PHOTO_RPC}));
 try{
  await owner.click(owner.$(EDIT));
  await owner.click(owner.button('Foto entfernen'));
  await owner.click(owner.$('.sheet-head button[aria-label="Schließen"]'));
  assert.ok(owner.$('form.sheet'),'a photo draft is a change: closing asks first');
  assert.match(owner.text('.sheet-foot'),/Änderungen verwerfen\?/);
 }finally{await owner.done()}
 const supabase=mockSupabase({rows:PHOTO_ROWS,rpc:FOOD});
 const staff=await mount(h(ProductCatalog,{tenantId:'tenant-a',role:'staff'}),supabase);
 try{
  await staff.click(staff.$(EDIT));
  assert.equal(staff.$('.product-photo'),null,'no photo section for staff');
  assert.ok(staff.all('form.sheet label').some(l=>l.textContent.startsWith('Bild-URL')));
  await staff.click(staff.button('Speichern'));
  assert.equal(supabase.calls.filter(([op,name])=>op==='rpc'&&name==='set_product_image_v1').length,0);
 }finally{await staff.done()}
});

test('Mediathek: every photo with the products using it; owners add photos and delete unused ones only; staff only look',async()=>{
 const supabase=mockSupabase({rows:PHOTO_ROWS,rpc:{delete_product_media_v1:a=>({data:{id:a.p_media_id,deleted:['tenant-a/m2.webp']},error:null})}});
 const page=await mount(h(MediaLibrary,{tenantId:'tenant-a',role:'owner'}),supabase);
 try{
  const items=page.all('.media-item');
  assert.equal(items.length,2);
  assert.match(items[0].textContent,/Verwendet bei Köfte Classic/);
  assert.match(items[1].textContent,/Von keinem Produkt verwendet/);
  assert.match(items[0].textContent,/2400 × 1800 px/);
  const del=item=>[...item.querySelectorAll('button')].find(b=>b.textContent.includes('Löschen'));
  assert.equal(del(items[0]).disabled,true,'a photo in use cannot be deleted');
  assert.ok(page.button('Foto aufnehmen')&&page.button('Datei hochladen'),'add with camera or file');
  assert.ok(page.$('.photo-guide'),'photo guide');
  await page.click(del(items[1]));
  await page.click(page.button('Wirklich löschen'));
  assert.deepEqual(supabase.calls.filter(c=>c[0]==='rpc').map(c=>[c[1],c[2]]),[['delete_product_media_v1',{p_tenant_id:'tenant-a',p_media_id:'m2',p_source:'admin_ui'}]]);
  assert.deepEqual(supabase.calls.find(c=>c[0]==='remove'),['remove','product-images',['tenant-a/m2.webp']]);
  assert.match(page.text('.notice'),/Foto gelöscht/);
 }finally{await page.done()}
 const staff=await mount(h(MediaLibrary,{tenantId:'tenant-a',role:'staff'}),mockSupabase({rows:PHOTO_ROWS}));
 try{
  assert.equal(staff.all('.media-item').length,2);
  assert.equal(staff.button('Foto aufnehmen'),undefined);
  assert.equal(staff.all('.media-item button').length,0,'no assign or delete for staff');
 }finally{await staff.done()}
});

// Image/canvas pipeline for taking or uploading a photo in jsdom (preparePhoto + crop render).
function stubPhotoPipeline(win){
 const createObjectURL=URL.createObjectURL,revokeObjectURL=URL.revokeObjectURL;
 URL.createObjectURL=()=>'blob:test-photo';
 URL.revokeObjectURL=()=>{};
 win.URL.createObjectURL=URL.createObjectURL;
 win.URL.revokeObjectURL=URL.revokeObjectURL;
 class FakeImage{
  constructor(){this.naturalWidth=1200;this.naturalHeight=900;this.width=1200;this.height=900;this.crossOrigin='';}
  set src(v){this._src=v;queueMicrotask(()=>this.onload&&this.onload())}
  get src(){return this._src}
 }
 win.Image=FakeImage;
 // preparePhoto uses instanceof HTMLImageElement; point that at FakeImage in this jsdom.
 for(const [key,value] of[['Image',FakeImage],['HTMLImageElement',FakeImage],['HTMLCanvasElement',win.HTMLCanvasElement]])
  Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
 const proto=win.HTMLCanvasElement.prototype;
 const getContext=proto.getContext,toBlob=proto.toBlob;
 proto.getContext=function(){return{imageSmoothingQuality:'',drawImage(){},fillRect(){},clearRect(){},save(){},restore(){},scale(){},translate(){},fillStyle:'',globalAlpha:1}};
 proto.toBlob=function(cb,type){cb(new Blob([new Uint8Array([1,2,3])],{type:type||'image/png'}))};
 return()=>{URL.createObjectURL=createObjectURL;URL.revokeObjectURL=revokeObjectURL;proto.getContext=getContext;proto.toBlob=toBlob};
}
async function waitFor(page,pred,n=40){
 for(let i=0;i<n;i++){if(pred())return;await page.run(()=>{});await new Promise(r=>setTimeout(r,0))}
 assert.fail('timed out waiting for UI');
}
async function chooseUpload(page,file){
 const input=[...page.all('input[type=file]')].find(el=>!el.hasAttribute('capture'));
 assert.ok(input,'file upload input');
 const files={0:file,length:1,item:i=>i===0?file:null,[Symbol.iterator]:function*(){yield file}};
 Object.defineProperty(input,'files',{configurable:true,value:files});
 await page.run(()=>input.dispatchEvent(new page.win.Event('change',{bubbles:true})));
 await waitFor(page,()=>page.$('.photo-crop'));
}

test('Mediathek: after a failed assign, saving again reuses the library photo instead of adding another',async()=>{
 const mediaRows=[...PHOTO_ROWS.product_media];
 const productRows=PHOTO_ROWS.products.map(p=>({...p}));
 const rows={...PHOTO_ROWS,product_media:mediaRows,products:productRows};
 let sets=0;
 const supabase=mockSupabase({rows,rpc:{
  add_product_media_v1:a=>{
   const row={id:'u-new',path:a.p_path,thumb_path:a.p_thumb_path,width:a.p_width,height:a.p_height,created_at:'2026-10-31T12:00:00Z'};
   mediaRows.unshift(row);
   return {data:row,error:null};
  },
  set_product_image_v1:a=>{
   sets+=1;
   if(sets===1)return {data:null,error:{message:'Zuweisung fehlgeschlagen'}};
   const product=productRows.find(p=>p.id===a.p_product_id);
   if(product&&a.p_image)Object.assign(product,{image_media_id:a.p_image.mediaId,image_crops:a.p_image.crops,
    image_square_path:a.p_image.square,image_wide_path:a.p_image.wide,image_small_path:a.p_image.small});
   return {data:{productId:a.p_product_id,image:a.p_image,replaced:[]},error:null};
  },
 }});
 const page=await mount(h(MediaLibrary,{tenantId:'tenant-a',role:'owner'}),supabase);
 const unstub=stubPhotoPipeline(page.win);
 try{
  await chooseUpload(page,new File([new Uint8Array([0xff,0xd8,0xff,0xd9])],'foto.jpg',{type:'image/jpeg'}));
  assert.ok(page.button('In Mediathek speichern'));
  const select=page.$('.media-product select');
  await page.run(()=>{
   const set=Object.getOwnPropertyDescriptor(page.win.HTMLSelectElement.prototype,'value').set;
   set.call(select,'ayran');select.dispatchEvent(new page.win.Event('change',{bubbles:true}));
  });
  assert.ok(page.button('Speichern und zuweisen'));
  await page.click(page.button('Speichern und zuweisen'));
  await waitFor(page,()=>/fehlgeschlagen/i.test(page.text('.notice')??''));
  assert.equal(supabase.calls.filter(c=>c[0]==='rpc'&&c[1]==='add_product_media_v1').length,1);
  assert.ok(page.button('Zuweisen'),'editor holds the library entry after the failed assign');
  await page.click(page.button('Zuweisen'));
  await waitFor(page,()=>/zugewiesen/.test(page.text('.notice')??''));
  assert.equal(supabase.calls.filter(c=>c[0]==='rpc'&&c[1]==='add_product_media_v1').length,1,'retry does not add another library photo');
  assert.equal(supabase.calls.filter(c=>c[0]==='rpc'&&c[1]==='set_product_image_v1').length,2);
  assert.match(page.text('.notice'),/Foto .* zugewiesen/);
  const items=page.all('.media-item');
  assert.match(items[0].textContent,/Verwendet bei Ayran/);
  const del=[...items[0].querySelectorAll('button')].find(b=>b.textContent.includes('Löschen'));
  assert.equal(del.disabled,true,'assigned photo cannot be deleted');
 }finally{unstub();await page.done()}
});

test('Mediathek: delete stays locked while the assign editor is open; starting assign clears a pending delete confirm',async()=>{
 const supabase=mockSupabase({rows:PHOTO_ROWS});
 const page=await mount(h(MediaLibrary,{tenantId:'tenant-a',role:'owner'}),supabase);
 const unstub=stubPhotoPipeline(page.win);
 try{
  const items=()=>page.all('.media-item');
  const del=item=>[...item.querySelectorAll('button')].find(b=>b.textContent.includes('Löschen'));
  const assign=item=>[...item.querySelectorAll('button')].find(b=>b.textContent.includes('Produkt zuweisen'));
  assert.equal(del(items()[1]).disabled,false,'unused photo can be deleted when idle');
  await page.click(del(items()[1]));
  assert.ok(page.button('Wirklich löschen'),'delete confirmation open');
  await page.click(assign(items()[0]));
  await waitFor(page,()=>page.$('.media-assign'));
  assert.equal(page.button('Wirklich löschen'),undefined,'startAssign dismisses the delete confirmation');
  assert.equal(del(items()[1]).disabled,true,'delete disabled while assign editor is open');
  assert.equal(del(items()[0]).disabled,true);
  assert.equal(assign(items()[1]).disabled,true);
 }finally{unstub();await page.done()}
});

test('Mediathek: after assigning a new photo, usage reloads so delete stays blocked',async()=>{
 const mediaRows=[...PHOTO_ROWS.product_media];
 const productRows=PHOTO_ROWS.products.map(p=>({...p}));
 const rows={...PHOTO_ROWS,product_media:mediaRows,products:productRows};
 const supabase=mockSupabase({rows,rpc:{
  add_product_media_v1:a=>{
   const row={id:'u-new',path:a.p_path,thumb_path:a.p_thumb_path,width:a.p_width,height:a.p_height,created_at:'2026-10-31T12:00:00Z'};
   mediaRows.unshift(row);
   return {data:row,error:null};
  },
  set_product_image_v1:a=>{
   const product=productRows.find(p=>p.id===a.p_product_id);
   if(product&&a.p_image)Object.assign(product,{image_media_id:a.p_image.mediaId,image_crops:a.p_image.crops,
    image_square_path:a.p_image.square,image_wide_path:a.p_image.wide,image_small_path:a.p_image.small});
   return {data:{productId:a.p_product_id,image:a.p_image,replaced:[]},error:null};
  },
 }});
 const page=await mount(h(MediaLibrary,{tenantId:'tenant-a',role:'owner'}),supabase);
 const unstub=stubPhotoPipeline(page.win);
 try{
  await chooseUpload(page,new File([new Uint8Array([0xff,0xd8,0xff,0xd9])],'foto.jpg',{type:'image/jpeg'}));
  const select=page.$('.media-product select');
  await page.run(()=>{
   const set=Object.getOwnPropertyDescriptor(page.win.HTMLSelectElement.prototype,'value').set;
   set.call(select,'ayran');select.dispatchEvent(new page.win.Event('change',{bubbles:true}));
  });
  await page.click(page.button('Speichern und zuweisen'));
  await waitFor(page,()=>/zugewiesen/.test(page.text('.notice')??''));
  const items=page.all('.media-item');
  assert.equal(items.length,3);
  assert.match(items[0].textContent,/Verwendet bei Ayran/);
  const del=[...items[0].querySelectorAll('button')].find(b=>b.textContent.includes('Löschen'));
  assert.equal(del.disabled,true);
 }finally{unstub();await page.done()}
});

test('Sortiment: Mediathek tab for every member',async()=>{
 for(const role of ['owner','staff'])assert.ok(assortmentTabs(role).includes('media'),role);
 const staff=await mount(h(Assortment,{tenantId:'tenant-a',role:'staff'}),mockSupabase({rows:PHOTO_ROWS,rpc:FOOD}));
 try{
  await staff.click(staff.button('Mediathek'));
  assert.equal(staff.$('[role="tab"][aria-selected="true"]').textContent,'Mediathek');
  assert.ok(staff.$('.media-library'));
 }finally{await staff.done()}
});

// Page patterns v2 (Sortiment): Köfte Classic listed, Wasser sold out and only offered as an option.
const TABLE_ROWS={...PRODUCT_ROWS,products:[product('koefte','Köfte Classic','koefte',750),{...product('wasser','Wasser 0,5 l','koefte',250),tax_rate:19,is_available:false,is_sold_out:true}]};
const rowNames=page=>page.all('tbody tr').map(tr=>tr.querySelector('.cell-product-name .strong').textContent);

test('product table (v2): status filter, column choice, prices with tabular figures and the "Im Shop" switch',async()=>{
 const supabase=mockSupabase({rows:TABLE_ROWS,rpc:FOOD});
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-v2-a'}),supabase);
 try{
  assert.ok(page.$('table.tbl.tbl-stack tbody tr'),'the products are a stacking data table');
  assert.deepEqual(rowNames(page),['Köfte Classic','Wasser 0,5 l']);
  assert.deepEqual(page.all('tbody tr td.num.m-right').map(td=>td.textContent),['7,50 €','2,50 €']);
  assert.equal(page.text('.tbl-foot span'),'2 von 2 Produkten');
  await page.click(page.$('.segmented [data-value="soldout"]'));
  assert.deepEqual(rowNames(page),['Wasser 0,5 l'],'Ausverkauft');
  await page.click(page.$('.segmented [data-value="shop"]'));
  assert.deepEqual(rowNames(page),['Köfte Classic'],'Im Shop');
  await page.click(page.$('.segmented [data-value="all"]'));
  assert.ok(page.all('th').some(th=>th.textContent==='MwSt.'));
  await page.click(page.button('Spalten'));
  const mwst=page.all('[role="menuitemcheckbox"]').find(item=>item.textContent==='MwSt.');
  assert.equal(mwst.getAttribute('aria-checked'),'true');
  await page.click(mwst);
  assert.equal(page.all('th').some(th=>th.textContent==='MwSt.'),false,'column hidden');
  assert.ok(page.$('[role="menu"]'),'a check item keeps the menu open');
  assert.ok(JSON.parse(page.win.localStorage.getItem('koefteman-catalog-state-tenant-v2-a')).hidden.includes('tax'),'remembered');
  const sw=page.$('input[role="switch"]');
  assert.equal(sw.checked,true);
  await page.click(sw);
  assert.deepEqual(supabase.calls.find(([op,table])=>op==='update'&&table==='products'),['update','products',{is_available:false}]);
 }finally{await page.done()}
});

test('product table (v2): choosing rows shows the bulk bar; "Aus dem Shop" updates only the listed ones; the row menu has the other actions',async()=>{
 const supabase=mockSupabase({rows:TABLE_ROWS,rpc:FOOD});
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-v2-b'}),supabase);
 try{
  assert.equal(page.$('.tbl-bulk'),null);
  await page.click(page.$('input[aria-label="Alle wählen"]'));
  assert.equal(page.text('.tbl-bulk strong'),'2 ausgewählt');
  await page.click(page.button('Aus dem Shop'));
  assert.deepEqual(supabase.calls.filter(([op,table])=>op==='update'&&table==='products'),[['update','products',{is_available:false}]]);
  assert.equal(page.$('.tbl-bulk'),null,'cleared after the update');
  await page.click(page.$('input[aria-label="Köfte Classic wählen"]'));
  assert.equal(page.text('.tbl-bulk strong'),'1 ausgewählt');
  await page.click(page.button('Auswahl aufheben'));
  assert.equal(page.$('.tbl-bulk'),null);
  await page.click(page.$('button[aria-label="Mehr: Wasser 0,5 l"]'));
  assert.deepEqual(page.all('[role="menuitem"]').map(item=>item.textContent),['Extras & Optionen','Einzeln im Shop listen','Wieder lieferbar','Löschen']);
  assert.equal(page.win.document.activeElement.textContent,'Extras & Optionen','focus moves into the menu');
  await page.key('Escape');
  assert.equal(page.$('[role="menu"]'),null,'Escape closes');
  await page.click(page.$('button[aria-label="Mehr: Wasser 0,5 l"]'));
  await page.click(page.button('Wieder lieferbar'));
  assert.deepEqual(supabase.calls.filter(([op,table])=>op==='update'&&table==='products').at(-1),['update','products',{is_sold_out:false}]);
  await page.click(page.$('button[aria-label="Mehr: Wasser 0,5 l"]'));
  await page.click(page.button('Extras & Optionen'));
  assert.ok(page.$('.sheet-right.options-sheet'),'Extras open in the right panel');
  assert.equal(page.text('.options-sheet .sheet-subtitle'),'Extras & Optionen');
 }finally{await page.done()}
});

test('product table (v2): empty catalog and filters without hits show the v2 empty state; the editor is the right panel',async()=>{
 const empty=await mount(h(ProductCatalog,{tenantId:'tenant-v2-c'}),mockSupabase({rows:{...PRODUCT_ROWS,products:[]},rpc:FOOD}));
 try{
  assert.equal(empty.text('.empty-state strong'),'Noch keine Produkte.');
  assert.ok(empty.$('.empty-state .empty-state-icon'));
  await empty.click(empty.button('Produkt anlegen'));
  assert.ok(empty.$('form.sheet.sheet-right[role="dialog"]'));
  assert.equal(empty.text('.sheet-head h2'),'Neues Produkt');
  assert.deepEqual(empty.all('.sheet-section > h3').map(h3=>h3.textContent),['Grunddaten','Preis und Steuer','Bild','Optionen','Allergene & Zusatzstoffe','Verfügbarkeit','Lager']);
 }finally{await empty.done()}
 const supabase=mockSupabase({rows:TABLE_ROWS,rpc:FOOD});
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-v2-d'}),supabase);
 try{
  await page.type(page.$('.tbl-search input'),'Ayran');
  assert.equal(page.text('.empty-state strong'),'Keine Treffer.');
  await page.click(page.button('Filter zurücksetzen'));
  assert.deepEqual(rowNames(page),['Köfte Classic','Wasser 0,5 l']);
  await page.click(page.$('button[aria-label="Bearbeiten"]'));
  assert.ok(page.$('form.sheet.sheet-right[role="dialog"]'),'the product editor is the right panel');
  assert.equal(page.text('.sheet-head h2'),'Köfte Classic');
  assert.equal(page.$('.segmented [data-value="7"]').getAttribute('aria-checked'),'true','MwSt. 7 %');
  await page.click(page.$('.sheet .segmented [data-value="other"]'));
  const other=page.$('input[aria-label="MwSt. in %"]');
  assert.ok(other,'another rate can still be typed');
  await page.type(other,'10.7');
  await page.click(page.button('Speichern'));
  assert.equal(supabase.calls.find(([op,table])=>op==='update'&&table==='products')[2].tax_rate,10.7);
  assert.equal(page.$('form.sheet'),null,'saved and closed');
 }finally{await page.done()}
});

test('product: "Anderer" with an empty MwSt. field never saves 0 %; nothing is sent and the panel stays open',async()=>{
 const supabase=mockSupabase({rows:TABLE_ROWS,rpc:FOOD});
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-v2-tax'}),supabase);
 try{
  await page.click(page.all(EDIT)[1]);
  assert.equal(page.text('.sheet-head h2'),'Wasser 0,5 l');
  assert.equal(page.$('.sheet .segmented [data-value="19"]').getAttribute('aria-checked'),'true','MwSt. 19 %');
  await page.click(page.$('.sheet .segmented [data-value="other"]'));
  const other=page.$('input[aria-label="MwSt. in %"]');
  assert.equal(other.value,'');
  assert.equal(other.validity.valueMissing,true,'the browser blocks the empty field');
  await page.click(page.button('Speichern'));
  await page.run(()=>page.$('form.sheet').dispatchEvent(new page.win.Event('submit',{bubbles:true,cancelable:true})));
  assert.equal(supabase.calls.find(([op,table])=>op==='update'&&table==='products'),undefined,'no products update');
  assert.ok(page.$('form.sheet'),'the panel stays open');
  assert.equal(page.text('.sheet-foot .sheet-error'),'Bitte einen MwSt.-Satz zwischen 0 und 100 % eingeben.');
 }finally{await page.done()}
});

test('Sortiment (v2): one page head without eyebrow, "+ Produkt" from the products tab in its actions, underline tabs with counts and arrow keys',async()=>{
 const counted={...PRODUCT_ROWS};
 const db=mockSupabase({rows:counted,rpc:COST_RPC});
 const from=db.from.bind(db);
 db.from=table=>{const q=from(table);const select=q.select;q.select=(column,options)=>{if(options?.head){const head={eq:()=>head,then:(resolve)=>resolve({count:{categories:6,product_option_groups:3,product_bundles:2,products:1}[table],data:null,error:null})};return head}return select(column,options)};return q};
 const page=await mount(h(Assortment,{tenantId:'tenant-v2-e',role:'owner'}),db);
 try{
  assert.equal(page.text('.page-header h1'),'Sortiment');
  assert.equal(page.$('.eyebrow'),null);
  for(let i=0;i<30&&!page.$('.page-header-actions .btn-primary:not(:disabled)');i++)await page.run(()=>{});
  assert.equal(page.$('.page-header-actions .btn-primary').textContent,'Produkt','the products tab fills the head actions');
  assert.equal(page.$('.page-actions-inline'),null);
  const tab=id=>page.$(`[role="tab"][data-value="${id}"]`);
  assert.deepEqual(['products','categories','options','menus'].map(id=>tab(id).querySelector('.tab-count')?.textContent),['1','6','3','2']);
  assert.equal(page.$('[role="tabpanel"]').getAttribute('aria-labelledby'),tab('products').id);
  await page.run(()=>tab('products').dispatchEvent(new page.win.KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true})));
  assert.equal(tab('calculation').getAttribute('aria-selected'),'true','ArrowLeft wraps to the last tab');
  assert.equal(page.win.document.activeElement,tab('calculation'));
  assert.equal(page.$('.page-header-actions .btn-primary'),null,'other tabs bring no head action');
 }finally{await page.done()}
});

test('menu: the menu editor is the right panel',async()=>{
 const page=await mount(h(MenuCatalog,{tenantId:'tenant-v2-f',role:'owner'}),mockSupabase({rows:OPTION_ROWS}));
 try{
  await page.click(page.button('Neues Menü'));
  assert.ok(page.$('.sheet.sheet-right[role="dialog"]'));
  assert.equal(page.text('.sheet-head h2'),'Neues Menü');
 }finally{await page.done()}
});

test('Sortiment (v2): the tab counts follow a new category, a deleted option group and the category "Menüs" without switching tabs',async()=>{
 const db=mockSupabase({rows:OPTION_ROWS,rpc:COST_RPC});
 const writes=(op,table)=>db.calls.filter(([o,t])=>o===op&&t===table).length;
 const count={products:()=>3,categories:()=>2+writes('insert','categories'),product_option_groups:()=>1-writes('delete','product_option_groups'),product_bundles:()=>0};
 const from=db.from.bind(db);
 db.from=table=>{const q=from(table);const select=q.select;q.select=(column,options)=>{if(options?.head){const head={eq:()=>head,then:(resolve)=>resolve({count:count[table](),data:null,error:null})};return head}return select(column,options)};return q};
 const page=await mount(h(Assortment,{tenantId:'tenant-v2-g',role:'owner'}),db);
 const shown=id=>page.$(`[role="tab"][data-value="${id}"] .tab-count`)?.textContent;
 try{
  await page.click(page.$('[role="tab"][data-value="categories"]'));
  assert.equal(shown('categories'),'2');
  await page.type(page.$('.option-new-group input'),'Getränke');
  await page.run(()=>page.$('.option-new-group').requestSubmit());
  assert.equal(shown('categories'),'3','a new category counts at once');
  await page.click(page.$('[role="tab"][data-value="options"]'));
  assert.equal(shown('options'),'1');
  await page.click(page.$('.list-row-main'));
  await page.click(page.button('Gruppe löschen'));
  await page.click(page.button('Löschen'));
  assert.equal(shown('options'),'0','a deleted option group leaves the count at once');
  await page.click(page.$('[role="tab"][data-value="menus"]'));
  await page.click(page.button('Kategorie „Menüs“ anlegen'));
  assert.equal(shown('categories'),'4','the category "Menüs" counts at once');
 }finally{await page.done()}
});

// Banner generator (docs/MENU_BANNER.md, "Banner aus Produktfotos"): a menu without banner says "Kein Banner" and offers
// "Banner erstellen"; the editor offers only own product photos, the palette of Coupon Foto (pre-set by the menu's place
// in the shop), the three formats and the shop's price; a stored Coupon Rot banner opens in the new layout; without the
// restaurant's logo loaded nothing is published; the card after saving a new menu is not blocking and "Später" closes it.
const BT='b0a20000-0000-4000-8000-00000000000a',BU=n=>`a0000000-0000-4000-8000-00000000000${n}`;
const bannerPhoto=(tenant,n)=>({image_media_id:`m${n}`,image_square_path:`${tenant}/d000000${n}-0000-4000-8000-000000000001-square.webp`});
const BANNER_ROWS={
 products:[{...product(BU(1),'Köfte im Brot','k',850),...bannerPhoto(BT,1)},product(BU(2),'Pommes','b',400),
  {...product(BU(3),'Fremdes Foto','b',300),...bannerPhoto('c0a20000-0000-4000-8000-00000000000c',3)},product(BU(9),'Köfte Menü','m',1150)],
 product_bundles:[{product_id:BU(9),banner:null,pricing_mode:'fixed_plus_surcharges',pricing_percent:null,pricing_amount_cents:null}],
 product_option_groups:[{...GROUP,id:'s1',kind:'bundle_slot',name:'Hauptgericht',min_selections:1,max_selections:1,is_required:true}],
 product_option_group_items:[BU(1),BU(2),BU(3)].map((p,i)=>({...ITEM(`si${i}`,p,i),group_id:'s1'})),
 product_option_group_products:[{group_id:'s1',product_id:BU(9),sort_order:0}],
 categories:[{id:'m',name:'Menüs',is_active:true,sort_order:0}]};
const {MenuBannerNudge}=await import(pathToFileURL(join(dir,'MenuBannerEditor.mjs')).href);

const menuOffers=offer=>({get_menu_offers_v1:a=>(a.p_tenant_id===BT&&a.p_source==='admin_ui'?{data:[{productId:BU(9),offer}],error:null}:{data:null,error:{code:'42501'}})});
const OFFER={priceCents:1250,singleCents:1300,savingsCents:50};

test('banner generator: "Kein Banner" with "Banner erstellen", only own product photos, one layout with the palette, the shop\'s price',async()=>{
 const page=await mount(h(MenuCatalog,{tenantId:BT,role:'owner'}),mockSupabase({rows:BANNER_ROWS,rpc:menuOffers(OFFER)}));
 try{
  assert.match(page.text('.menus-list'),/Kein Banner/);
  await page.click(page.button('Banner erstellen'));
  assert.equal(page.text('.page-header h1'),'Banner für „Köfte Menü“');
  assert.match(page.text('.banner-editor'),/Nur Originalfotos\./);
  const rows=page.all('.banner-photo').map(li=>[li.querySelector('strong').textContent,li.querySelector('input[role="switch"]').disabled,li.querySelector('input[role="switch"]').checked]);
  assert.deepEqual(rows,[['1. Köfte im Brot',false,true],['Pommes',true,false],['Fremdes Foto',true,false]],'a foreign file counts as no photo');
  assert.equal(page.button('Im Shop veröffentlichen').disabled,false,'publish');
  assert.deepEqual(page.all('.banner-color').map(b=>b.getAttribute('aria-label')),['Rot','Lila','Papier'],'the palette of Coupon Foto');
  assert.deepEqual(page.all('.banner-color[aria-pressed="true"]').map(b=>b.getAttribute('aria-label')),['Rot'],'the first menu starts red');
  assert.equal(page.all('.banner-texts label').some(l=>/Zusatz/.test(l.textContent)),false,'Coupon Foto has no badge');
  assert.deepEqual(page.all('.banner-formats figcaption').map(f=>f.textContent.split(' · ')[0]),['Karussell 16:9','Karte 4:3','Quadrat 1:1']);
  assert.deepEqual(page.all('.banner-formats canvas').map(x=>[x.width,x.height]),[[640,360],[480,360],[432,432]],'all three formats drawn');
  assert.equal(page.button('Quadrat herunterladen').disabled,false,'the square is only downloaded');
  assert.equal(page.button('Freistellen'),undefined,'no cut-out yet');
  assert.match(page.text('.banner-shop-card figcaption'),/12,50 €/,'the price the shop shows (with required options)');
  await page.click(page.button('Verwerfen'));
  assert.ok(page.$('.menus-list'),'back to the list');
 }finally{await page.done()}
});

test('banner generator: a published banner can be published again unchanged; a banner whose price differs from the offer is marked "veraltet"; without a price nothing is published',async()=>{
 const name=(n,suffix='')=>`${BT}/e000000${n}-0000-4000-8000-000000000000${suffix}.webp`;
 const withPrice=(priceCents,singleCents)=>({...BANNER_ROWS,product_bundles:[{...BANNER_ROWS.product_bundles[0],banner:{source:name(1),carousel:name(2,'-carousel'),card:name(2,'-card'),
  crops:{carousel:{x:0,y:0,w:1,h:1},card:{x:0,y:-0.1666667,w:1,h:1.3333333}},
  composition:{template:'red',color:'#443284',title:'Köfte Menü',badge:'',showSaving:true,validUntil:null,photos:[BU(1)],priceCents,singleCents}}}]});
 let page=await mount(h(MenuCatalog,{tenantId:BT,role:'owner'}),mockSupabase({rows:withPrice(OFFER.priceCents,OFFER.singleCents),rpc:menuOffers(OFFER)}));
 try{
  await waitFor(page,()=>page.button('Banner bearbeiten'));
  assert.doesNotMatch(page.text('.menus-list'),/Banner veraltet/,'the price drawn is the offer');
  assert.match(page.text('.menus-list'),/Banner: Coupon Rot/,'the stored layout');
  await page.click(page.button('Banner bearbeiten'));
  assert.equal(page.button('Änderungen veröffentlichen').disabled,false,'prices or photos may have changed since');
  assert.doesNotMatch(page.text('.banner-editor'),/Banner veraltet/);
  assert.match(page.text('.banner-editor'),/Neues Layout „Coupon Foto“\. Das gespeicherte Banner nutzt noch „Coupon Rot“/,'opened in the new layout');
  assert.deepEqual(page.all('.banner-color[aria-pressed="true"]').map(b=>b.getAttribute('aria-label')),['Lila'],'its colour, which Coupon Foto has too');
 }finally{await page.done()}
 page=await mount(h(MenuCatalog,{tenantId:BT,role:'owner'}),mockSupabase({rows:withPrice(1150,null),rpc:menuOffers(OFFER)}));
 try{
  await waitFor(page,()=>/Banner veraltet – neu veröffentlichen/.test(page.text('.menus-list')));
  await page.click(page.button('Banner bearbeiten'));
  assert.match(page.text('.banner-editor'),/Banner veraltet\./,'the editor says why the shop hides it');
  assert.equal(page.button('Änderungen veröffentlichen').disabled,false,'published again with the current price');
  assert.match(page.text('.banner-shop-card figcaption'),/12,50 €/,'the current offer');
 }finally{await page.done()}
 const soldOut={...BANNER_ROWS,products:BANNER_ROWS.products.map(p=>p.id===BU(9)?p:{...p,is_sold_out:true})};
 page=await mount(h(MenuCatalog,{tenantId:BT,role:'owner'}),mockSupabase({rows:soldOut,rpc:menuOffers(null)}));
 try{
  await page.click(page.button('Banner erstellen'));
  assert.match(page.text('.banner-editor'),/kein Shop-Preis vor/);
  assert.equal(page.button('Im Shop veröffentlichen').disabled,true,'no banner with 0 €');
  assert.doesNotMatch(page.text('.banner-shop-card'),/0 €/);
 }finally{await page.done()}
});

// Menu banner upload (src/MenuBannerField.tsx): "Speichern" while the crop editor is still open applies that crop as
// "Zuschnitt übernehmen" would and saves the banner with the menu, instead of dropping the chosen image silently.
test('menu banner: Speichern with the crop editor still open applies the crop and saves the banner with the menu',async()=>{
 const db=mockSupabase({rows:BANNER_ROWS,rpc:{...menuOffers(OFFER),save_product_bundle_v1:()=>({data:{savedId:BU(9)},error:null}),
  set_menu_banner_v1:a=>({data:{banner:a.p_banner,replaced:[]},error:null})}});
 const page=await mount(h(MenuCatalog,{tenantId:BT,role:'owner'}),db);
 const unstub=stubPhotoPipeline(page.win);
 try{
  await waitFor(page,()=>page.$('.list-row-main'));
  await page.click(page.$('.list-row-main'));
  await page.click(page.button('Banner hochladen'));
  const input=page.$('.menu-banner input[type=file]'),file=new File([new Uint8Array([0xff,0xd8,0xff,0xd9])],'banner.jpg',{type:'image/jpeg'});
  Object.defineProperty(input,'files',{configurable:true,value:{0:file,length:1,item:i=>i===0?file:null}});
  await page.run(()=>input.dispatchEvent(new page.win.Event('change',{bubbles:true})));
  await waitFor(page,()=>page.$('.menu-banner-crop'));
  assert.ok(page.button('Zuschnitt übernehmen'),'the crop is still open, not applied');
  await page.click(page.button('Speichern'));
  await waitFor(page,()=>page.$('[role="dialog"]')===null);
  const uploads=db.calls.filter(([op,bucket])=>op==='upload'&&bucket==='menu-banners').map(([,,path])=>path);
  assert.equal(uploads.length,3,'the source and both crops are uploaded');
  assert.ok(uploads.some(p=>p.endsWith('-carousel.webp'))&&uploads.some(p=>p.endsWith('-card.webp')),'both crops');
  const set=db.calls.find(([op,name])=>op==='rpc'&&name==='set_menu_banner_v1');
  assert.ok(set,'the banner is set');
  assert.equal(set[2].p_product_id,BU(9));
  assert.deepEqual(Object.keys(set[2].p_banner.crops).sort(),['card','carousel']);
  assert.ok(uploads.includes(set[2].p_banner.carousel)&&uploads.includes(set[2].p_banner.card),'the uploaded crops');
  assert.match(page.text('.notice')??page.win.document.body.textContent,/„Köfte Menü“ gespeichert\./);
 }finally{unstub();await page.done()}
});

// While the chosen file is still loading (the crop editor is not open yet), "Speichern" waits for it and applies the crop.
test('menu banner: Speichern while the chosen image is still loading waits for it and saves the banner with the menu',async()=>{
 const db=mockSupabase({rows:BANNER_ROWS,rpc:{...menuOffers(OFFER),save_product_bundle_v1:()=>({data:{savedId:BU(9)},error:null}),
  set_menu_banner_v1:a=>({data:{banner:a.p_banner,replaced:[]},error:null})}});
 const page=await mount(h(MenuCatalog,{tenantId:BT,role:'owner'}),db);
 const unstub=stubPhotoPipeline(page.win);
 const Loaded=page.win.Image,held=[];
 class HeldImage extends Loaded{set src(v){this._src=v;held.push(this)}get src(){return this._src}}
 page.win.Image=HeldImage;globalThis.Image=HeldImage;
 try{
  await waitFor(page,()=>page.$('.list-row-main'));
  await page.click(page.$('.list-row-main'));
  await page.click(page.button('Banner hochladen'));
  const input=page.$('.menu-banner input[type=file]'),file=new File([new Uint8Array([0xff,0xd8,0xff,0xd9])],'banner.jpg',{type:'image/jpeg'});
  Object.defineProperty(input,'files',{configurable:true,value:{0:file,length:1,item:i=>i===0?file:null}});
  await page.run(()=>input.dispatchEvent(new page.win.Event('change',{bubbles:true})));
  await waitFor(page,()=>held.length===1);
  assert.equal(page.$('.menu-banner-crop'),null,'the crop editor is not open yet');
  await page.click(page.button('Speichern'));
  await page.run(()=>{});
  assert.ok(page.$('[role="dialog"]'),'the menu is not saved before the image has loaded');
  assert.equal(db.calls.some(([op,name])=>op==='rpc'&&name==='save_product_bundle_v1'),false);
  page.win.Image=Loaded;globalThis.Image=Loaded;
  await page.run(()=>held[0].onload());
  await waitFor(page,()=>page.$('[role="dialog"]')===null);
  const uploads=db.calls.filter(([op,bucket])=>op==='upload'&&bucket==='menu-banners').map(([,,path])=>path);
  assert.equal(uploads.length,3,'the source and both crops are uploaded');
  const set=db.calls.find(([op,name])=>op==='rpc'&&name==='set_menu_banner_v1');
  assert.ok(set,'the banner is set');
  assert.equal(set[2].p_product_id,BU(9));
  assert.ok(uploads.includes(set[2].p_banner.carousel)&&uploads.includes(set[2].p_banner.card),'the uploaded crops');
 }finally{page.win.Image=Loaded;globalThis.Image=Loaded;unstub();await page.done()}
});

test('banner generator: the restaurant\'s logo is drawn into the banner; a logo that cannot be loaded stops the publish',async()=>{
 const logoRpc=over=>({...menuOffers(OFFER),get_tenant_logo_v1:a=>(a.p_tenant_id===BT?{data:{source:'url',url:'https://koefteman.de/images/logo.svg',canEdit:true},error:null}:{data:null,error:{code:'42501'}}),...over});
 const original=globalThis.Image,originalFetch=globalThis.fetch,loads=[],read=[];
 // logo.svg as a browser loads an SVG without its own size (300 x 150); its proportions come from its viewBox.
 const stub=fail=>class{set src(url){loads.push([url,this.crossOrigin]);setTimeout(()=>fail(url)?this.onerror():(this.width=url.endsWith('logo.svg')?300:800,this.height=url.endsWith('logo.svg')?150:800,this.onload()))}};
 globalThis.fetch=async url=>{read.push(String(url));return new Response('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 155"></svg>')};
 try{
  globalThis.Image=stub(()=>false);
  let page=await mount(h(MenuCatalog,{tenantId:BT,role:'owner'}),mockSupabase({rows:BANNER_ROWS,rpc:logoRpc()}));
  try{
   await page.click(page.button('Banner erstellen'));
   await waitFor(page,()=>page.button('Im Shop veröffentlichen')?.disabled===false);
   assert.deepEqual(loads.find(([url])=>url.endsWith('logo.svg')),['https://koefteman.de/images/logo.svg','anonymous'],'the logo address with CORS, so the banner can be exported');
   assert.doesNotMatch(page.text('.banner-editor'),/Logo des Betriebs konnte nicht geladen werden/);
   assert.deepEqual(read,['https://koefteman.de/images/logo.svg'],'the SVG read for its viewBox');
  }finally{await page.done()}
  globalThis.Image=stub(url=>url.endsWith('logo.svg'));
  page=await mount(h(MenuCatalog,{tenantId:BT,role:'owner'}),mockSupabase({rows:BANNER_ROWS,rpc:logoRpc()}));
  try{
   await page.click(page.button('Banner erstellen'));
   await waitFor(page,()=>/Logo des Betriebs konnte nicht geladen werden/.test(page.text('.banner-editor')));
   assert.equal(page.button('Im Shop veröffentlichen').disabled,true,'no banner without the logo');
   assert.equal(page.button('Quadrat herunterladen').disabled,true);
  }finally{await page.done()}
 }finally{globalThis.Image=original;globalThis.fetch=originalFetch}
});

test('banner generator: a menu not in the shop prints the shop\'s price with its required options, not a price computed in the admin',async()=>{
 const offline={...BANNER_ROWS,products:BANNER_ROWS.products.map(p=>p.id===BU(9)?{...p,is_available:false}:p)};
 const page=await mount(h(MenuCatalog,{tenantId:BT,role:'owner'}),mockSupabase({rows:offline,rpc:menuOffers({priceCents:1200,singleCents:900,savingsCents:0})}));
 try{
  await page.click(page.button('Banner erstellen'));
  assert.match(page.text('.banner-shop-card figcaption'),/12 €/,'menu price 11,50 € plus a required sauce, as the shop charges');
  assert.doesNotMatch(page.text('.banner-shop-card figcaption'),/11,50 €/);
  assert.equal(page.button('Im Shop veröffentlichen').disabled,false);
 }finally{await page.done()}
});

test('banner generator: the card after saving a new menu is a polite status; "Später" closes it; without photos it points to the products',async()=>{
 const calls=[];
 const props=over=>({db:mockSupabase(),tenantId:BT,menu:{id:BU(9),name:'Köfte Menü',is_available:true},
  form:{slots:[{isActive:true,items:[{productId:BU(1),isActive:true,defaultSelected:false}]}]},products:BANNER_ROWS.products,offer:{priceCents:1150,singleCents:1250},
  onCreate:()=>calls.push('create'),onLater:()=>calls.push('later'),onOpenProducts:()=>calls.push('products'),...over});
 let page=await mount(h(MenuBannerNudge,props()),mockSupabase());
 try{
  const card=page.$('.banner-nudge');
  assert.equal(card.getAttribute('role'),'status');assert.equal(card.getAttribute('aria-live'),'polite');
  assert.match(page.text('.banner-nudge'),/„Köfte Menü“ gespeichert · im Shop/);
  assert.match(page.text('.banner-nudge'),/Banner für dieses Menü erstellen\? empfohlen/);
  assert.match(page.text('.banner-nudge'),/Keine KI-Bilder/);
  assert.ok(page.$('.banner-nudge canvas[role="img"]'),'the draft as a preview');
  await page.click(page.button('Banner erstellen'));
  await page.click(page.button('Später'));
  assert.deepEqual(calls,['create','later']);
 }finally{await page.done()}
 page=await mount(h(MenuBannerNudge,props({form:{slots:[{isActive:true,items:[{productId:BU(2),isActive:true,defaultSelected:false}]}]}})),mockSupabase());
 try{
  assert.match(page.text('.banner-nudge'),/Für ein Banner fehlen Produktfotos/);
  assert.equal(page.button('Banner erstellen'),undefined);
  await page.click(page.button('Zu den Produkten'));
  assert.deepEqual(calls.slice(-1),['products']);
 }finally{await page.done()}
});

// Owner bug 01.11.2026 ("Bild für Toast Classic aufgenommen, ist aber nirgends zu sehen"): a taken photo opened the
// crop editor and was dropped when "Speichern" was tapped before "Zuschnitt übernehmen"; ✕ discarded it unasked.
const TOAST_ROWS={...PHOTO_ROWS,products:[product('toast','Toast Classic','koefte',450)],product_media:[]};
const TOAST_RPC={...PHOTO_RPC,add_product_media_v1:a=>({data:{id:'u-new',path:a.p_path,thumb_path:a.p_thumb_path,width:a.p_width,height:a.p_height,created_at:'2026-11-01T00:00:00Z'},error:null})};
async function takePhoto(page){
 const camera=page.$('.product-photo input[capture]');
 assert.ok(camera,'camera input');
 const file=new File([new Uint8Array([0xff,0xd8,0xff,0xd9])],'kamera.jpg',{type:'image/jpeg'});
 Object.defineProperty(camera,'files',{configurable:true,value:{0:file,length:1,item:i=>i===0?file:null}});
 await page.run(()=>camera.dispatchEvent(new page.win.Event('change',{bubbles:true})));
 await waitFor(page,()=>page.$('.photo-crop')&&/Wird mit „Speichern“/.test(page.text('.product-photo')));
}

test('product photo: "Speichern" with the crop editor still open saves the taken photo (all crops uploaded, both RPCs)',async()=>{
 const supabase=mockSupabase({rows:TOAST_ROWS,rpc:TOAST_RPC});
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-a',role:'owner'}),supabase);
 const unstub=stubPhotoPipeline(page.win);
 try{
  await page.click(page.$(EDIT));
  await takePhoto(page);
  assert.ok(page.button('Zuschnitt übernehmen'),'crop editor open, not applied');
  await page.click(page.button('Speichern'));
  await waitFor(page,()=>page.$('form.sheet')===null);
  const uploads=supabase.calls.filter(c=>c[0]==='upload').map(c=>c[2]);
  assert.equal(uploads.length,5,`photo, thumb, wide, square and small: ${uploads.join(', ')}`);
  for(const kind of ['thumb','wide','square','small'])assert.ok(uploads.some(path=>path.includes(`-${kind}.`)),kind);
  const rpcs=supabase.calls.filter(c=>c[0]==='rpc').map(c=>c[1]);
  assert.ok(rpcs.includes('add_product_media_v1')&&rpcs.includes('set_product_image_v1'),rpcs.join(', '));
  const set=supabase.calls.find(c=>c[0]==='rpc'&&c[1]==='set_product_image_v1')[2];
  assert.equal(set.p_image.mediaId,'u-new','the new library photo is set on the product');
 }finally{unstub();await page.done()}
});

test('product photo: "Speichern" tapped while the taken photo is still loading waits for it and saves it (all crops uploaded, both RPCs)',async()=>{
 const supabase=mockSupabase({rows:TOAST_ROWS,rpc:TOAST_RPC});
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-a',role:'owner'}),supabase);
 const unstub=stubPhotoPipeline(page.win);
 const Loaded=page.win.Image,held=[];
 class Loading extends Loaded{set src(v){this._src=v;held.push(()=>this.onload&&this.onload())}get src(){return this._src}}
 const useImage=I=>{page.win.Image=I;for(const key of ['Image','HTMLImageElement'])Object.defineProperty(globalThis,key,{value:I,configurable:true,writable:true})};
 try{
  await page.click(page.$(EDIT));
  useImage(Loading);
  const camera=page.$('.product-photo input[capture]');
  const file=new File([new Uint8Array([0xff,0xd8,0xff,0xd9])],'kamera.jpg',{type:'image/jpeg'});
  Object.defineProperty(camera,'files',{configurable:true,value:{0:file,length:1,item:i=>i===0?file:null}});
  await page.run(()=>camera.dispatchEvent(new page.win.Event('change',{bubbles:true})));
  assert.equal(held.length,1,'the photo is still loading');
  assert.equal(page.$('.photo-crop'),null,'crop editor not shown yet');
  await page.click(page.button('Speichern'));
  assert.ok(page.$('form.sheet'),'the panel waits for the loading photo');
  useImage(Loaded);
  await page.run(()=>held.forEach(load=>load()));
  await waitFor(page,()=>page.$('form.sheet')===null);
  const uploads=supabase.calls.filter(c=>c[0]==='upload').map(c=>c[2]);
  assert.equal(uploads.length,5,`photo, thumb, wide, square and small: ${uploads.join(', ')}`);
  const rpcs=supabase.calls.filter(c=>c[0]==='rpc').map(c=>c[1]);
  assert.ok(rpcs.includes('add_product_media_v1')&&rpcs.includes('set_product_image_v1'),rpcs.join(', '));
  assert.equal(supabase.calls.find(c=>c[0]==='rpc'&&c[1]==='set_product_image_v1')[2].p_image.mediaId,'u-new');
 }finally{unstub();await page.done()}
});

test('product photo: a taken photo or an open crop edit is a change; ✕ asks before discarding it',async()=>{
 const toast=await mount(h(ProductCatalog,{tenantId:'tenant-a',role:'owner'}),mockSupabase({rows:TOAST_ROWS,rpc:TOAST_RPC}));
 const unstub=stubPhotoPipeline(toast.win);
 try{
  await toast.click(toast.$(EDIT));
  await takePhoto(toast);
  await toast.click(toast.$('.sheet-head button[aria-label="Schließen"]'));
  assert.ok(toast.$('form.sheet'),'the taken photo is not thrown away unasked');
  assert.match(toast.text('.sheet-foot'),/Änderungen verwerfen\?/);
 }finally{unstub();await toast.done()}
 // Re-cropping the saved photo leaves the draft at "keep": the open editor alone must count as a change.
 const owner=await mount(h(ProductCatalog,{tenantId:'tenant-a',role:'owner'}),mockSupabase({rows:PHOTO_ROWS,rpc:PHOTO_RPC}));
 const unstubOwner=stubPhotoPipeline(owner.win);
 try{
  await owner.click(owner.$(EDIT));
  await owner.click(owner.button('Zuschnitt ändern'));
  await waitFor(owner,()=>owner.$('.photo-crop'));
  await owner.click(owner.$('.sheet-head button[aria-label="Schließen"]'));
  assert.ok(owner.$('form.sheet'),'an open crop edit asks first');
  assert.match(owner.text('.sheet-foot'),/Änderungen verwerfen\?/);
 }finally{unstubOwner();await owner.done()}
});

// The Sortiment tab row on a 390 px phone (strip 358 px wide, 837 px of tabs; geometry as measured in Chrome for the
// diagnosis): every tab can be reached, the chosen one is scrolled into view and hidden tabs show as a faded edge.
function phoneTabGeometry(win){
 const widths={products:100,categories:90,options:140,menus:130,allergens:110,media:90,calculation:57},gap=20;
 const scroll=new WeakMap();
 const proto=win.HTMLElement.prototype;
 const isRow=el=>el.getAttribute('role')==='tablist';
 const left=id=>{let x=0;for(const [key,w] of Object.entries(widths)){if(key===id)return x;x+=w+gap}return 0};
 Object.defineProperty(proto,'clientWidth',{configurable:true,get(){return isRow(this)?358:0}});
 Object.defineProperty(proto,'scrollWidth',{configurable:true,get(){return isRow(this)?837:0}});
 Object.defineProperty(proto,'scrollLeft',{configurable:true,get(){return scroll.get(this)??0},set(v){scroll.set(this,v)}});
 Object.defineProperty(proto,'offsetLeft',{configurable:true,get(){return this.dataset?.value?left(this.dataset.value):0}});
 Object.defineProperty(proto,'offsetWidth',{configurable:true,get(){return widths[this.dataset?.value]??0}});
}
test('Sortiment on a phone: the Mediathek tab is reachable, scrolled into view when chosen, and the row shows more tabs',async()=>{
 const page=await mount(h(Assortment,{tenantId:'tenant-a',role:'owner'}),mockSupabase({rows:PRODUCT_ROWS,rpc:COST_RPC}),phoneTabGeometry);
 try{
  const row=page.$('[role="tablist"]');
  assert.ok(page.button('Mediathek')||page.$('[role="tab"][data-value="media"]'),'Mediathek is one of the tabs');
  assert.equal(row.scrollLeft,0);
  assert.match(row.className,/tabs-more-end/,'tabs behind the right edge: that edge fades');
  assert.doesNotMatch(row.className,/tabs-more-start/);
  await page.click(page.$('[role="tab"][data-value="media"]'));
  const tab=page.$('[role="tab"][aria-selected="true"]');
  assert.equal(tab.dataset.value,'media');
  assert.ok(tab.offsetLeft>=row.scrollLeft&&tab.offsetLeft+tab.offsetWidth<=row.scrollLeft+row.clientWidth,`Mediathek (${tab.offsetLeft}+${tab.offsetWidth}) inside ${row.scrollLeft}..${row.scrollLeft+row.clientWidth}`);
  assert.match(row.className,/tabs-more-start/,'tabs scrolled out on the left: that edge fades');
 }finally{await page.done()}
});

test('product photo: "Zur Mediathek" in the photo section opens the Mediathek tab; with unsaved changes it says save first',async()=>{
 const page=await mount(h(Assortment,{tenantId:'tenant-a',role:'owner'}),mockSupabase({rows:PHOTO_ROWS,rpc:PHOTO_RPC}));
 try{
  await page.click(page.$(EDIT));
  await page.click(page.button('Foto entfernen'));
  assert.equal(page.button('Zur Mediathek'),undefined);
  assert.match(page.text('.photo-library-link'),/Erst speichern/);
  await page.click(page.button('Gespeichertes Foto behalten'));
  await page.click(page.button('Zur Mediathek'));
  assert.equal(page.$('[role="tab"][aria-selected="true"]').dataset.value,'media');
  assert.equal(page.$('form.sheet'),null);
 }finally{await page.done()}
});

// Archive (migration 202611030401): archived products are hidden from the list; the filter "Archiviert" shows them
// with their badge and no shop switch; "Wiederherstellen" and "Archivieren" run set_products_archived_v1 under the
// person (owners and admins), never a delete.
test('products: archived ones only under "Archiviert"; restore and archive through set_products_archived_v1',async()=>{
 const archived={...product('alt','Alte Pizza','koefte',900),is_available:false,is_sold_out:true,archived_at:'2026-11-02T20:00:00Z'};
 const rows={...PRODUCT_ROWS,products:[...PRODUCT_ROWS.products,archived]};
 const supabase=mockSupabase({rows,rpc:{...FOOD,set_products_archived_v1:args=>({data:{archived:args.p_archived,changed:1,productIds:args.p_product_ids},error:null})}});
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-a',role:'owner'}),supabase,win=>{win.confirm=()=>true});
 try{
  const names=()=>page.all('.cell-product-name .strong').map(e=>e.textContent);
  assert.ok(!names().includes('Alte Pizza'),'hidden by default');
  assert.match(page.$('.catalog').textContent,/1 archiviert/);
  await page.click(page.all('button').find(b=>b.textContent.trim()==='Archiviert'));
  assert.deepEqual(names(),['Alte Pizza'],'only the archived ones');
  assert.match(page.$('.cell-product-name').textContent,/Archiviert/);
  assert.ok(page.$('tbody input[role="switch"], tbody .switch input')?.disabled??true,'no shop switch while archived');
  await page.click(page.$('tbody input[type="checkbox"]'));
  await page.click(page.button('Wiederherstellen'));
  assert.deepEqual(supabase.calls.find(([op,name])=>op==='rpc'&&name==='set_products_archived_v1'),
   ['rpc','set_products_archived_v1',{p_tenant_id:'tenant-a',p_product_ids:['alt'],p_archived:false,p_source:'admin_ui'}]);
  await page.click(page.all('button').find(b=>b.textContent.trim()==='Alle'));
  const before=supabase.calls.length;
  await page.click(page.$('tbody input[type="checkbox"]'));
  await page.click(page.button('Archivieren'));
  const call=supabase.calls.slice(before).find(([op,name])=>op==='rpc'&&name==='set_products_archived_v1');
  assert.equal(call[2].p_archived,true);
  assert.ok(!supabase.calls.some(([op,table])=>op==='delete'&&table==='products'),'nothing deleted');
 }finally{await page.done()}
});

// Sortiment -> Kategorien: the edit pencil ("Kategorie bearbeiten") opens a dialog with name, description, parent, order
// and "Aktiv"; an empty name or a broken order does not save; a save updates the row (the trigger 202611031001 audits it)
// and closes; a save RLS refuses (no row changed) stays open with the refusal; only owners and admins get the pencil.
const {default:CategoryCatalog}=await import(pathToFileURL(join(dir,'CategoryCatalog.mjs')).href);
const CATEGORY_ROWS={categories:[
 {id:'koefte',name:'Köfte',slug:'koefte',description:null,parent_id:null,is_active:true,sort_order:0},
 {id:'drinks',name:'Getraenke',slug:'getraenke',description:null,parent_id:null,is_active:true,sort_order:1},
 {id:'cold',name:'Kalt',slug:'kalt',description:null,parent_id:'drinks',is_active:true,sort_order:2}]};
const setValue=async(page,el,value)=>{const proto=el.tagName==='TEXTAREA'?page.win.HTMLTextAreaElement:el.tagName==='SELECT'?page.win.HTMLSelectElement:page.win.HTMLInputElement;
 await page.run(()=>{Object.getOwnPropertyDescriptor(proto.prototype,'value').set.call(el,value);el.dispatchEvent(new page.win.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))})};
const pencils=page=>page.all('button[aria-label="Kategorie bearbeiten"]');
const fieldOf=(page,label)=>{const l=page.all('.sheet label.field-label').find(x=>x.textContent===label);return page.win.document.getElementById(l.htmlFor)};

test('categories: the pencil opens "Kategorie bearbeiten"; name is required; a save updates name, description, parent, order and Aktiv',async()=>{
 const db=mockSupabase({rows:CATEGORY_ROWS,updated:()=>[{id:'drinks'}]});
 let changed=0;
 const page=await mount(h(CategoryCatalog,{tenantId:'tenant-c',role:'owner',onChange:()=>changed++}),db);
 try{
  assert.equal(pencils(page).length,3,'one pencil per category');
  await page.click(pencils(page)[1]);
  assert.equal(page.text('.sheet-head h2'),'Kategorie bearbeiten');
  assert.equal(fieldOf(page,'Name').value,'Getraenke');
  assert.deepEqual([...fieldOf(page,'Übergeordnete Kategorie').options].map(o=>o.textContent),['Keine übergeordnete Kategorie','Köfte'],'not itself nor a subcategory');
  await setValue(page,fieldOf(page,'Name'),'   ');
  await page.run(()=>page.$('form.sheet').requestSubmit());
  assert.equal(page.text('.sheet-error'),'Bitte einen Namen eingeben.');
  await setValue(page,fieldOf(page,'Name'),' Getränke ');
  await setValue(page,fieldOf(page,'Reihenfolge'),'-1');
  await page.run(()=>page.$('form.sheet').requestSubmit());
  assert.equal(page.text('.sheet-error'),'Die Reihenfolge ist eine ganze Zahl ab 0.');
  assert.equal(db.calls.filter(([op])=>op==='update').length,0,'nothing saved while invalid');
  await setValue(page,fieldOf(page,'Reihenfolge'),'4');
  await setValue(page,fieldOf(page,'Beschreibung'),'Kalt und warm');
  await setValue(page,fieldOf(page,'Übergeordnete Kategorie'),'koefte');
  await page.click(page.$('.sheet input[role="switch"]'));
  await page.click(page.button('Speichern'));
  assert.deepEqual(db.calls.filter(([op])=>op==='update'),[['update','categories',{name:'Getränke',description:'Kalt und warm',parent_id:'koefte',sort_order:4,is_active:false}]]);
  assert.equal(page.$('.sheet'),null,'closes after saving');
  assert.equal(changed,1,'the tab counts reload');
 }finally{await page.done()}
});

test('categories: a refused save (RLS changed no row) stays open with the refusal; closing a changed form asks first',async()=>{
 const page=await mount(h(CategoryCatalog,{tenantId:'tenant-c',role:'admin'}),mockSupabase({rows:CATEGORY_ROWS,updated:()=>[]}));
 try{
  await page.click(pencils(page)[0]);
  await setValue(page,fieldOf(page,'Name'),'Köfte & Co');
  await page.click(page.button('Speichern'));
  assert.ok(page.$('.sheet'),'stays open');
  assert.equal(page.text('.sheet-error'),'Nicht gespeichert: Nur Inhaber und Admins können Kategorien ändern.');
  await page.click(page.button('Abbrechen'));
  assert.match(page.text('.sheet-discard'),/Änderungen verwerfen\?/);
  await page.click(page.button('Verwerfen'));
  assert.equal(page.$('.sheet'),null);
 }finally{await page.done()}
});

test('categories: only owners and admins get the pencil',async()=>{
 for(const role of ['staff','cashier','kitchen']){
  const page=await mount(h(CategoryCatalog,{tenantId:'tenant-c',role}),mockSupabase({rows:CATEGORY_ROWS}));
  try{assert.equal(pencils(page).length,0,role)}finally{await page.done()}
 }
});

// The Kategorien table is wider than its scroll container on a laptop with the Agent panel open (.product-table keeps
// min-width:850px); the actions column (pencil + Löschen) is pinned to the right edge with the real stylesheet so the pencil
// stays on screen. jsdom has no layout, so this checks the cascade the browser applies to the rendered table.
test('categories: the actions column with the pencil is pinned to the right edge of the table scroll container',async()=>{
 const page=await mount(h(CategoryCatalog,{tenantId:'tenant-c',role:'owner'}),mockSupabase({rows:CATEGORY_ROWS}));
 try{
  const style=page.win.document.createElement('style');
  style.textContent=readFileSync(new URL('option-groups.css',srcRoot),'utf8');
  page.win.document.head.appendChild(style);
  const cell=pencils(page)[0].closest('td'),head=page.$('thead th:last-child'),nameCell=page.$('tbody td');
  for(const el of [cell,head]){
   const cs=page.win.getComputedStyle(el);
   assert.equal(cs.position,'sticky');assert.equal(cs.right,'0px');
   assert.equal(cs.getPropertyValue('background').trim()||cs.backgroundColor,'var(--color-panel)','opaque so scrolled text does not show through');
  }
  assert.notEqual(page.win.getComputedStyle(nameCell).position,'sticky','only the actions column');
 }finally{await page.done()}
});

// Owner's word of 04.11.2026: the supplier bills gross. The purchase price may be typed gross; the net one follows it
// (and the VAT rate). Both are stored: the gross as typed (purchase_price_gross_cents, Usta's price check reads it) and
// the net one (purchase_price_net_cents); typed net, the gross is cleared and stored empty.
test('product: "Einkaufspreis brutto" computes the net purchase price with the product\'s VAT; gross as typed and net are saved',async()=>{
 const supabase=mockSupabase({rows:PRODUCT_ROWS,rpc:FOOD});
 const page=await mount(h(ProductCatalog,{tenantId:'tenant-a'}),supabase);
 try{
  await page.click(page.$(EDIT));
  const field=start=>page.all('form.sheet label').find(l=>l.textContent.startsWith(start));
  assert.match(field('Einkaufspreis brutto').textContent,/wie vom Lieferanten, inkl\. MwSt\./);
  await page.type(field('Einkaufspreis brutto').querySelector('input'),'2.14');
  assert.equal(field('Einkaufspreis netto').querySelector('input').value,'2.00','2,14 € at 7 % → 2,00 €');
  assert.match(field('Einkaufspreis brutto').textContent,/Netto 2,00 € ohne 7 % MwSt\., gespeichert werden brutto und netto/);
  // Another rate: the net follows the gross typed.
  await page.click(page.$('.sheet .segmented [data-value="19"]'));
  assert.equal(field('Einkaufspreis netto').querySelector('input').value,'1.80','2,14 € at 19 % → 1,80 €');
  // 2,60 € at 19 %: net 2,18 €, which gives back 2,59 € gross; the gross typed is what is stored.
  await page.type(field('Einkaufspreis brutto').querySelector('input'),'2.60');
  assert.equal(field('Einkaufspreis netto').querySelector('input').value,'2.18');
  await page.click(page.button('Speichern'));
  const saved=supabase.calls.find(([op,table])=>op==='update'&&table==='products')[2];
  assert.deepEqual([saved.purchase_price_net_cents,saved.purchase_price_gross_cents,saved.tax_rate],[218,260,19]);
 }finally{await page.done()}
 // Typing the net one clears the gross: net as before, no gross.
 const db=mockSupabase({rows:PRODUCT_ROWS,rpc:FOOD});
 const net=await mount(h(ProductCatalog,{tenantId:'tenant-a'}),db);
 try{
  await net.click(net.$(EDIT));
  const field=start=>net.all('form.sheet label').find(l=>l.textContent.startsWith(start));
  await net.type(field('Einkaufspreis brutto').querySelector('input'),'2.14');
  await net.type(field('Einkaufspreis netto').querySelector('input'),'1.50');
  assert.equal(field('Einkaufspreis brutto').querySelector('input').value,'');
  await net.click(net.button('Speichern'));
  const saved=db.calls.find(([op,table])=>op==='update'&&table==='products')[2];
  assert.deepEqual([saved.purchase_price_net_cents,saved.purchase_price_gross_cents],[150,null]);
 }finally{await net.done()}
 // Opening a product shows the stored gross in the brutto field (and the net one); without a stored gross it stays empty.
 const internal=gross=>({product_internal_fields_v1:()=>({data:[{product_id:'koefte',purchase_price_net_cents:218,purchase_price_gross_cents:gross,stock_quantity:0,minimum_stock:0,sku:null,ean:null}],error:null})});
 for(const [gross,shown] of [[260,'2.60'],[null,'']]){
  const stored=mockSupabase({rows:PRODUCT_ROWS,rpc:{...FOOD,...internal(gross)}});
  const open=await mount(h(ProductCatalog,{tenantId:'tenant-a'}),stored);
  try{
   await open.click(open.$(EDIT));
   const field=start=>open.all('form.sheet label').find(l=>l.textContent.startsWith(start));
   assert.deepEqual([field('Einkaufspreis brutto').querySelector('input').value,field('Einkaufspreis netto').querySelector('input').value],[shown,'2.18']);
   await open.type(open.$('form.sheet .form-grid input'),'Köfte Classic Plus');
   await open.click(open.button('Speichern'));
   const saved=stored.calls.find(([op,table])=>op==='update'&&table==='products')[2];
   assert.deepEqual([saved.purchase_price_net_cents,saved.purchase_price_gross_cents],[218,gross],'saved again unchanged');
  }finally{await open.done()}
 }
});

// Usta in Sortiment (migration 202611032401): after the form saved, the chat looks for the EK proposal the database may
// have filed (useKitchenAgent.ts listens to COST_PROPOSALS_CHECK). Only for owners and admins, who see the chat's cards.
test('product: a save asks the Sortiment chat to look for EK proposals (owners and admins only)',async()=>{
 for(const [role,expected] of [['owner',1],['admin',1],['staff',0]]){
  const supabase=mockSupabase({rows:PRODUCT_ROWS,rpc:COST_RPC});
  const page=await mount(h(ProductCatalog,{tenantId:'tenant-a',role}),supabase);
  try{
   let checks=0;
   page.win.addEventListener(COST_PROPOSALS_CHECK,()=>{checks++});
   for(let i=0;i<30&&!page.$(EDIT);i++)await page.run(()=>{});
   await page.click(page.$(EDIT));
   assert.equal(checks,0,`${role}: nothing before the save`);
   await page.type(page.all('form.sheet label').find(l=>l.textContent.startsWith('Einkaufspreis brutto')).querySelector('input'),'2.46');
   await page.click(page.button('Speichern'));
   assert.ok(supabase.calls.some(([op,table])=>op==='update'&&table==='products'),`${role}: saved`);
   assert.equal(checks,expected,role);
  }finally{await page.done()}
 }
});

// KI-Bild (docs/MENU_BANNER.md "KI-Bild"): Marketing → Banner lists every menu with its banner's state; the editor's panel
// says what the owner has to set while OpenAI is off, shows the day cap when on, puts a new image into the preview and
// blocks publishing until it is taken over or discarded, and "Bild übernehmen" puts it into the banner. The Worker
// (fetch) and the RPCs are mocked; nothing leaves for OpenAI.
const AI_PHOTO=(id,status,extra={})=>({id,product_id:BU(9),path:`${BT}/${id}.png`,status,prompt_version:'banner-photo-v1',model:'gpt-image-2.5-sunburst-2026-09-08',
 reference_product_ids:[BU(1)],reference_media_ids:['m1'],cost_eur:0.2288,created_at:'2026-11-04T10:00:00Z',...extra});
const P_NEW='f0000000-0000-4000-8000-000000000001',P_OLD='f0000000-0000-4000-8000-000000000002';
const aiOff={enabled:false,setup:'off',message:'KI-Bild ist noch nicht eingerichtet. Der Inhaber legt im eigenen OpenAI-Konto einen API-Schlüssel an, setzt ihn selbst als Worker-Secret OPENAI_API_KEY und schaltet BANNER_AI_PROVIDER=openai ein.',
 model:null,promptVersion:'banner-photo-v1',estimateEur:0.3,day:{usedTodayEur:0,dailyBudgetEur:3,imagesToday:0,dailyImages:10,usedEur:0,budgetEur:30,allowed:true,reason:null,message:null}};
const aiOn={...aiOff,enabled:true,setup:null,message:null,model:'gpt-image-2.5-sunburst-2026-09-08',day:{...aiOff.day,usedTodayEur:0.3,imagesToday:1}};
function aiSupabase(rows,rpc={},errors={}){
 const db=mockSupabase({rows,rpc,errors});
 db.auth={async getSession(){return {data:{session:{access_token:'user-jwt'}}}}};
 const from=db.storage.from;
 db.storage={from:bucket=>({...from(bucket),async download(path){db.calls.push(['download',bucket,path]);return {data:new Blob([new Uint8Array([137,80,78,71])],{type:'image/png'}),error:null}}})};
 return db;
}
async function withWorker(answers,fn){
 const original=globalThis.fetch,originalImage=globalThis.Image,requests=[];
 globalThis.fetch=async(url,init={})=>{const path=String(url);requests.push({path,body:init.body?JSON.parse(init.body):null,auth:init.headers?.authorization});
  const a=answers[path];if(!a)throw new Error('unexpected '+path);const [status,body]=typeof a==='function'?a(JSON.parse(init.body)):a;
  return new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}})};
 globalThis.Image=class{set src(url){setTimeout(()=>{this.width=1536;this.height=1152;this.onload?.()})}};
 try{await fn(requests)}finally{globalThis.fetch=original;globalThis.Image=originalImage}
}

test('KI-Bild off: the editor says what the owner has to set and offers no button; nothing but the status is asked',async()=>{
 await withWorker({'/api/banner/photo/status':[200,aiOff]},async requests=>{
  const page=await mount(h(MenuCatalog,{tenantId:BT,role:'owner'}),aiSupabase(BANNER_ROWS,menuOffers(OFFER)));
  try{
   await page.click(page.button('Banner erstellen'));
   await waitFor(page,()=>/KI-Bild ist ausgeschaltet/.test(page.text('.banner-ai')));
   assert.match(page.text('.banner-ai'),/OPENAI_API_KEY/);assert.match(page.text('.banner-ai'),/BANNER_AI_PROVIDER=openai/);
   assert.equal(page.button('KI-Bild erzeugen'),undefined,'no button while off');
   assert.equal(page.button('Im Shop veröffentlichen').disabled,false,'the banner works with the photo tiles');
   assert.deepEqual(requests.map(r=>[r.path,r.body.source,r.auth]),[['/api/banner/photo/status','admin_ui','Bearer user-jwt']]);
  }finally{await page.done()}
 });
});

test('KI-Bild on: generate with the chosen photos, the new image waits for the decision, "Bild übernehmen" puts it into the banner',async()=>{
 const generated=AI_PHOTO(P_NEW,'generated');
 const answers={'/api/banner/photo/status':[200,aiOn],
  '/api/banner/photo':body=>[200,{photo:{id:P_NEW,productId:BU(9),path:generated.path,status:'generated',promptVersion:'banner-photo-v1',model:generated.model,
   referenceProductIds:[BU(1)],referenceMediaIds:['m1'],costEur:0.2288,createdAt:generated.created_at},costEur:0.2288,day:{...aiOn.day,imagesToday:2,usedTodayEur:0.53,allowed:true}}]};
 const rpc={...menuOffers(OFFER),set_banner_photo_status_v1:a=>({data:{id:a.p_photo_id,productId:BU(9),path:generated.path,status:a.p_status,promptVersion:'banner-photo-v1',
  model:generated.model,referenceProductIds:[BU(1)],referenceMediaIds:['m1'],costEur:0.2288,createdAt:generated.created_at},error:null})};
 await withWorker(answers,async requests=>{
  const db=aiSupabase(BANNER_ROWS,rpc);
  const page=await mount(h(MenuCatalog,{tenantId:BT,role:'owner'}),db);
  try{
   await page.click(page.button('Banner erstellen'));
   await waitFor(page,()=>page.button('KI-Bild erzeugen'));
   assert.match(page.text('.banner-ai-cost'),/ca\. 0,30 € pro Bild · heute noch 2,70 € von 3,00 € · 9 von 10 Bildern übrig/);
   assert.equal(page.all('.banner-ai input[role="switch"]').length,0,'no style anchor and no switch without an approved image');
   await page.click(page.button('KI-Bild erzeugen'));
   await waitFor(page,()=>page.button('Bild übernehmen'));
   const call=requests.find(r=>r.path==='/api/banner/photo');
   assert.deepEqual(call.body,{tenantId:BT,source:'admin_ui',menuId:BU(9),productIds:[BU(1)],styleAnchorId:null});
   assert.ok(page.button('Neu erzeugen')&&page.button('Verwerfen'));
   assert.equal(page.button('Im Shop veröffentlichen').disabled,true,'nothing is published before the decision');
   assert.deepEqual(db.calls.filter(c=>c[0]==='download'),[['download','menu-banner-photos',generated.path]],'the preview loads it from the private bucket');
   await page.click(page.button('Bild übernehmen'));
   assert.deepEqual(db.calls.find(c=>c[1]==='set_banner_photo_status_v1')[2],{p_tenant_id:BT,p_photo_id:P_NEW,p_status:'approved',p_source:'admin_ui'});
   await waitFor(page,()=>page.$('.banner-ai input[role="switch"]'));
   const sw=page.all('.banner-ai input[role="switch"]').find(x=>/KI-Bild im Banner zeigen/.test(x.closest('label')?.textContent??x.parentElement.textContent));
   assert.ok(sw?.checked,'the approved image is in the banner');
   assert.match(page.text('.banner-editor'),/KI-Bild übernommen/);
   await waitFor(page,()=>page.button('Im Shop veröffentlichen')?.disabled===false);
  }finally{await page.done()}
 });
});

test('KI-Bild day cap reached: the database\'s message and no click',async()=>{
 const full={...aiOn,day:{...aiOn.day,imagesToday:10,allowed:false,reason:'daily_images_exhausted',message:'Tageslimit für KI-Bilder erreicht: heute 10 von 10 Bildern erzeugt. Morgen geht es weiter.'}};
 await withWorker({'/api/banner/photo/status':[200,full]},async requests=>{
  const page=await mount(h(MenuCatalog,{tenantId:BT,role:'owner'}),aiSupabase(BANNER_ROWS,menuOffers(OFFER)));
  try{
   await page.click(page.button('Banner erstellen'));
   await waitFor(page,()=>page.button('KI-Bild erzeugen'));
   assert.equal(page.button('KI-Bild erzeugen').disabled,true);
   assert.match(page.text('.banner-ai'),/Tageslimit für KI-Bilder erreicht/);
   assert.equal(requests.filter(r=>r.path==='/api/banner/photo').length,0);
  }finally{await page.done()}
 });
});

test('KI-Bild left open: the list says so, the editor shows it again, "Neu erzeugen" discards it before the next one',async()=>{
 const P3='f0000000-0000-4000-8000-000000000003';
 const rows={...BANNER_ROWS,menu_banner_photos:[AI_PHOTO(P_NEW,'generated')]};
 const rpc={...menuOffers(OFFER),set_banner_photo_status_v1:a=>({data:{...AI_PHOTO(a.p_photo_id,a.p_status)},error:null})};
 let db;
 const answers={'/api/banner/photo/status':[200,aiOn],
  '/api/banner/photo':()=>{
   assert.deepEqual(db.calls.filter(c=>c[1]==='set_banner_photo_status_v1').map(c=>c[2]),
    [{p_tenant_id:BT,p_photo_id:P_NEW,p_status:'discarded',p_source:'admin_ui'}],'the open image is discarded first');
   return [200,{photo:{...AI_PHOTO(P3,'generated',{created_at:'2026-11-04T11:00:00Z'})},costEur:0.2288,day:aiOn.day}]}};
 await withWorker(answers,async requests=>{
  db=aiSupabase(rows,rpc);
  const page=await mount(h(MenuCatalog,{tenantId:BT,role:'owner',mode:'banners'}),db);
  try{
   await waitFor(page,()=>/Neues KI-Bild – noch nicht veröffentlicht/.test(page.text('.banner-list')??''));
   await page.click(page.button('Banner erstellen'));
   await waitFor(page,()=>page.button('Bild übernehmen'));
   assert.deepEqual(db.calls.filter(c=>c[0]==='download'),[['download','menu-banner-photos',`${BT}/${P_NEW}.png`]],'the open image is in the preview');
   assert.match(page.text('.banner-ai-decision'),/„Neu erzeugen“ verwirft das aktuelle Bild und erzeugt ein neues\./);
   await waitFor(page,()=>page.button('Neu erzeugen')?.disabled===false);
   await page.click(page.button('Neu erzeugen'));
   await waitFor(page,()=>db.calls.some(c=>c[0]==='download'&&c[2]===`${BT}/${P3}.png`));
   assert.equal(requests.filter(r=>r.path==='/api/banner/photo').length,1);
   assert.ok(page.button('Bild übernehmen'),'the new image waits for the decision');
  }finally{await page.done()}
 });
});

test('KI-Bild day cap reached with an image open: "Neu erzeugen" is off, so the paid image is never discarded for a refused call',async()=>{
 const full={...aiOn,day:{...aiOn.day,imagesToday:10,allowed:false,reason:'daily_images_exhausted',message:'Tageslimit für KI-Bilder erreicht: heute 10 von 10 Bildern erzeugt. Morgen geht es weiter.'}};
 await withWorker({'/api/banner/photo/status':[200,full]},async requests=>{
  const db=aiSupabase({...BANNER_ROWS,menu_banner_photos:[AI_PHOTO(P_NEW,'generated')]},menuOffers(OFFER));
  const page=await mount(h(MenuCatalog,{tenantId:BT,role:'owner',mode:'banners'}),db);
  try{
   await page.click(page.button('Banner erstellen'));
   await waitFor(page,()=>/Tageslimit für KI-Bilder erreicht/.test(page.text('.banner-ai')??''));
   assert.equal(page.button('Neu erzeugen').disabled,true);
   assert.equal(page.button('Bild übernehmen').disabled,false,'the open image can still be taken over');
   await page.click(page.button('Neu erzeugen'));
   assert.equal(db.calls.filter(c=>c[1]==='set_banner_photo_status_v1').length,0,'nothing discarded');
   assert.equal(requests.filter(r=>r.path==='/api/banner/photo').length,0);
  }finally{await page.done()}
 });
});

test('KI-Bilder not loaded: Marketing → Banner and the editor say so with a retry, never an empty list and no false notice',async()=>{
 const stored={source:`${BT}/e0000001-0000-4000-8000-000000000000.webp`,carousel:`${BT}/e0000002-0000-4000-8000-000000000000-carousel.webp`,
  card:`${BT}/e0000002-0000-4000-8000-000000000000-card.webp`,crops:{carousel:{x:0,y:0,w:1,h:1},card:{x:0,y:-0.1666667,w:1,h:1.3333333}},
  composition:{template:'photo',color:'#d92423',title:'Köfte Menü',badge:'',showSaving:true,validUntil:null,photos:[BU(1)],priceCents:1250,singleCents:1300,cutout:P_OLD}};
 const errors={'select menu_banner_photos':{message:'timeout'}};
 await withWorker({'/api/banner/photo/status':[200,aiOff]},async()=>{
  const db=aiSupabase({...BANNER_ROWS,product_bundles:[{...BANNER_ROWS.product_bundles[0],banner:stored}],
   menu_banner_photos:[AI_PHOTO(P_OLD,'approved',{reference_media_ids:['m1']})]},menuOffers(OFFER),errors);
  const page=await mount(h(MenuCatalog,{tenantId:BT,role:'owner',mode:'banners'}),db);
  try{
   await waitFor(page,()=>/Die KI-Bilder konnten nicht geladen werden\./.test(page.text('.banners-page')??''));
   await page.click(page.button('Banner bearbeiten'));
   assert.equal(page.$('.banner-editor'),null,'the editor does not open on a wrong empty list');
   assert.match(page.text('.menus-page'),/Die KI-Bilder konnten nicht geladen werden\./);
   delete errors['select menu_banner_photos'];
   await page.click(page.button('Erneut laden'));
   await waitFor(page,()=>page.$('.banner-editor'));
   await waitFor(page,()=>db.calls.some(c=>c[0]==='download'&&c[2]===`${BT}/${P_OLD}.png`));
   assert.ok(!/nicht mehr übernommen/.test(page.text('.banner-editor')),'no false notice');
   assert.ok(page.button('Zurück zu den Menüs'),'unchanged');
  }finally{await page.done()}
 });
});

test('KI-Bild: a banner whose image is no longer the approved one opens as the shop shows it, marked unsaved, until the owner chooses',async()=>{
 const stored={source:`${BT}/e0000001-0000-4000-8000-000000000000.webp`,carousel:`${BT}/e0000002-0000-4000-8000-000000000000-carousel.webp`,
  card:`${BT}/e0000002-0000-4000-8000-000000000000-card.webp`,crops:{carousel:{x:0,y:0,w:1,h:1},card:{x:0,y:-0.1666667,w:1,h:1.3333333}},
  composition:{template:'photo',color:'#d92423',title:'Köfte Menü',badge:'',showSaving:true,validUntil:null,photos:[BU(1)],priceCents:1250,singleCents:1300,cutout:P_OLD}};
 const bundles=[{...BANNER_ROWS.product_bundles[0],banner:stored}];
 const cases=[
  ['newer approved',[AI_PHOTO(P_OLD,'replaced',{reference_media_ids:['m1'],created_at:'2026-11-03T10:00:00Z'}),AI_PHOTO(P_NEW,'approved')],'Neueres KI-Bild übernommen.','Neues KI-Bild verwenden',`${BT}/${P_NEW}.png`],
  ['none approved',[AI_PHOTO(P_OLD,'replaced',{reference_media_ids:['m1'],created_at:'2026-11-03T10:00:00Z'})],'KI-Bild nicht mehr übernommen.','Fotokacheln verwenden',null]];
 for(const [label,photos,title,choose,next] of cases){
  await withWorker({'/api/banner/photo/status':[200,aiOff]},async()=>{
   const db=aiSupabase({...BANNER_ROWS,product_bundles:bundles,menu_banner_photos:photos},menuOffers(OFFER));
   const page=await mount(h(MenuCatalog,{tenantId:BT,role:'owner',mode:'banners'}),db);
   try{
    await page.click(page.button('Banner bearbeiten'));
    await waitFor(page,()=>page.text('.banner-ai')?.includes(title));
    assert.deepEqual(db.calls.filter(c=>c[0]==='download').map(c=>c[2]),[`${BT}/${P_OLD}.png`],`${label}: the shop's image stays in the preview`);
    assert.ok(page.button('Verwerfen'),`${label}: marked unsaved`);
    assert.equal(page.button('Zurück zu den Menüs'),undefined,label);
    assert.equal(page.button('Änderungen veröffentlichen').disabled,true,`${label}: not published with an image that is not approved`);
    await page.click(page.button(choose));
    if(next)await waitFor(page,()=>db.calls.some(c=>c[0]==='download'&&c[2]===next));
    assert.ok(!page.text('.banner-ai')?.includes(title),label);
    await waitFor(page,()=>page.button('Änderungen veröffentlichen')?.disabled===false);
   }finally{await page.done()}
  });
 }
});

test('Marketing → Banner: every menu with its state ("Kein Banner", "Im Shop", "Produktfoto geändert", "Veraltet") and the same editor',async()=>{
 const name=(n,suffix='')=>`${BT}/e000000${n}-0000-4000-8000-000000000000${suffix}.webp`;
 const stored=extra=>({source:name(1),carousel:name(2,'-carousel'),card:name(2,'-card'),crops:{carousel:{x:0,y:0,w:1,h:1},card:{x:0,y:-0.1666667,w:1,h:1.3333333}},
  composition:{template:'photo',color:'#d92423',title:'Köfte Menü',badge:'',showSaving:true,validUntil:null,photos:[BU(1)],priceCents:1250,singleCents:1300,...extra}});
 const second={...product(BU(8),'Mini Menü','m',900)};
 const rows={...BANNER_ROWS,products:[...BANNER_ROWS.products,second],
  product_bundles:[{...BANNER_ROWS.product_bundles[0],banner:stored({cutout:P_OLD})},{...BANNER_ROWS.product_bundles[0],product_id:BU(8),banner:null}],
  // The approved image was made from library photo m0; Köfte im Brot has m1 today.
  menu_banner_photos:[AI_PHOTO(P_OLD,'approved',{reference_media_ids:['m0']})]};
 await withWorker({'/api/banner/photo/status':[200,aiOn]},async()=>{
  const page=await mount(h(MenuCatalog,{tenantId:BT,role:'owner',mode:'banners'}),aiSupabase(rows,menuOffers(OFFER)));
  try{
   await waitFor(page,()=>/Produktfoto geändert/.test(page.text('.banner-list')??''));
   const states=page.all('.banner-list .list-row-title').map(x=>x.textContent);
   assert.ok(states.some(s=>/^Köfte Menü/.test(s)&&/Im Shop/.test(s)&&/Produktfoto geändert/.test(s)&&!/Veraltet/.test(s)),states.join(' | '));
   assert.ok(states.some(s=>/^Mini Menü/.test(s)&&/Kein Banner/.test(s)),states.join(' | '));
   assert.match(page.text('.banner-list'),/Banner: Coupon Foto · mit KI-Bild/);
   assert.equal(page.button('Neues Menü'),undefined,'menus are made under Sortiment');
   await page.click(page.button('Banner bearbeiten'));
   assert.equal(page.text('.page-header h1'),'Banner für „Köfte Menü“');
   await waitFor(page,()=>/Produktfoto geändert – Bild neu erzeugen\?/.test(page.text('.banner-ai')));
   await page.click(page.button('Zurück zu den Menüs')??page.button('Verwerfen'));
   assert.ok(page.$('.banner-list'),'back to Marketing → Banner');
  }finally{await page.done()}
 });
 const stale={...rows,product_bundles:[{...rows.product_bundles[0],banner:stored({priceCents:1150,singleCents:null})}],menu_banner_photos:[]};
 await withWorker({'/api/banner/photo/status':[200,aiOff]},async()=>{
  const page=await mount(h(MenuCatalog,{tenantId:BT,role:'owner',mode:'banners'}),aiSupabase(stale,menuOffers(OFFER)));
  try{
   await waitFor(page,()=>/Veraltet/.test(page.text('.banner-list')??''));
  }finally{await page.done()}
 });
});

// Images of options (src/OptionImages.tsx, docs/OPTION_RULES.md "Bilder der Optionen"): the photo of each option's
// product in the editor, upload, replace and remove for owners and admins only, and the assignment of several files by
// name. Synthetic 1200 x 900 images through the stubbed canvas pipeline; no network.
const SQ='tenant-a/0b0a0000-0000-4000-8000-000000000001-square.webp';
function imageRpc(productRows){
 return {
  add_product_media_v1:a=>({data:{id:`m-${a.p_path.split('/')[1].split('.')[0]}`,path:a.p_path,thumbPath:a.p_thumb_path,width:a.p_width,height:a.p_height},error:null}),
  set_product_image_v1:a=>{
   const p=productRows.find(x=>x.id===a.p_product_id);
   Object.assign(p,a.p_image?{image_media_id:a.p_image.mediaId,image_crops:a.p_image.crops,image_square_path:a.p_image.square,image_wide_path:a.p_image.wide,image_small_path:a.p_image.small}
    :{image_media_id:null,image_crops:null,image_square_path:null,image_wide_path:null,image_small_path:null});
   return {data:{productId:a.p_product_id,image:a.p_image,replaced:[]},error:null};
  }};
}
const withPhoto=p=>({...p,image_media_id:'m1',image_crops:{square:{x:0,y:0,w:1,h:1},wide:{x:0,y:0.125,w:1,h:0.75}},image_square_path:SQ,
 image_wide_path:SQ.replace('-square','-wide'),image_small_path:SQ.replace('-square','-small')});
async function chooseFiles(page,input,files){
 assert.ok(input,'file input');
 const list={length:files.length,item:i=>files[i]??null,[Symbol.iterator]:function*(){yield* files}};
 files.forEach((f,i)=>{list[i]=f});
 Object.defineProperty(input,'files',{configurable:true,value:list});
 await page.run(()=>input.dispatchEvent(new page.win.Event('change',{bubbles:true})));
}
const imageCalls=(supabase,name)=>supabase.calls.filter(c=>c[0]==='rpc'&&c[1]===name).map(c=>c[2]);

test('option images: the editor shows the square photo or "Kein Bild"; owners upload, replace and remove at once',async()=>{
 const products=OPTION_ROWS.products.map(p=>p.id==='fleisch'?withPhoto(p):{...p});
 const supabase=mockSupabase({rows:{...OPTION_ROWS,products},rpc:imageRpc(products)});
 const page=await mount(h(OptionCatalog,{tenantId:'tenant-a',role:'owner'}),supabase);
 const unstub=stubPhotoPipeline(page.win);
 try{
  await page.click(page.$('.list-row-main'));
  const cell=name=>page.all('.option-items-table tbody tr').find(r=>r.querySelector('strong')?.textContent===name)?.querySelector('.option-image-cell');
  assert.equal(cell('Extra Fleisch').querySelector('img').getAttribute('src'),`https://cdn.test/product-images/${SQ}`,'the square crop');
  assert.equal(cell('Käse').querySelector('.option-image-thumb').textContent,'Kein Bild');
  assert.deepEqual([...cell('Extra Fleisch').querySelectorAll('button')].map(b=>b.textContent),['Ersetzen','Entfernen']);
  assert.deepEqual([...cell('Käse').querySelectorAll('button')].map(b=>b.textContent),['Hochladen']);
  assert.match(page.text('.option-group-editor'),/im Shop erst mit „Bilder anzeigen“/,'the group does not show images in the shop yet');

  await page.click(cell('Extra Fleisch').querySelector('button[aria-label="Bild von Extra Fleisch entfernen"]'));
  await waitFor(page,()=>imageCalls(supabase,'set_product_image_v1').length===1);
  assert.deepEqual(imageCalls(supabase,'set_product_image_v1')[0],{p_tenant_id:'tenant-a',p_product_id:'fleisch',p_image:null,p_source:'admin_ui'});
  await waitFor(page,()=>cell('Extra Fleisch').querySelector('.option-image-thumb').textContent==='Kein Bild');

  await chooseFiles(page,cell('Käse').querySelector('input[type=file]'),[new File([new Uint8Array([1,2,3])],'kaese.png',{type:'image/png'})]);
  await waitFor(page,()=>imageCalls(supabase,'set_product_image_v1').length===2);
  const set=imageCalls(supabase,'set_product_image_v1')[1];
  assert.equal(set.p_product_id,'kaese');
  assert.match(set.p_image.square,/^tenant-a\/[^/]+-square\.webp$/);
  assert.deepEqual(set.p_image.crops.wide,{x:0,y:0,w:1,h:1},'the whole 4:3 photo');
  assert.equal(imageCalls(supabase,'add_product_media_v1')[0].p_width,1200,'the photo went into the media library');
  await waitFor(page,()=>cell('Käse').querySelector('img'));
  assert.equal(page.$('[role="dialog"] .sheet-discard'),null,'an image is no unsaved change of the group');
 }finally{unstub();await page.done()}
});

test('option images: staff and kitchen see the images but change none; no bulk assignment',async()=>{
 const products=OPTION_ROWS.products.map(p=>p.id==='fleisch'?withPhoto(p):{...p});
 for(const role of ['staff','kitchen']){
  const page=await mount(h(OptionCatalog,{tenantId:'tenant-a',role}),mockSupabase({rows:{...OPTION_ROWS,products}}));
  try{
   assert.equal(page.button('Bilder zuordnen'),undefined,role);
   await page.click(page.$('.list-row-main'));
   assert.equal(page.all('.option-image-cell img').length,1,role);
   assert.equal(page.all('.option-image-cell button').length,0,`${role} has no image buttons`);
   assert.equal(page.all('.option-image-cell input[type=file]').length,0);
  }finally{await page.done()}
 }
});

test('option images: several files by name: exact names assigned and saved one by one, the rest listed instead of guessed',async()=>{
 const products=[product('sumak','Sumak-Zwiebel','extras',0),product('knobi','Knoblauchsoße','saucen',50),product('chili','Chili-Öl','saucen',50),
  product('tomate','Tomate','extras',0),product('koefte','Köfte Classic','koefte',750)];
 products[3]=withPhoto(products[3]);
 const rows={...OPTION_ROWS,products,product_option_group_items:[ITEM('i1','sumak',0),ITEM('i2','knobi',1),ITEM('i3','chili',2),ITEM('i4','tomate',3)]};
 const supabase=mockSupabase({rows,rpc:imageRpc(products)});
 const page=await mount(h(OptionCatalog,{tenantId:'tenant-a',role:'admin'}),supabase);
 const unstub=stubPhotoPipeline(page.win);
 try{
  await page.click(page.button('Bilder zuordnen'));
  assert.match(page.text('[role="dialog"]'),/Noch ohne BildSumak-Zwiebel sumak-zwiebel\.pngKnoblauchsoße knoblauchsosse\.pngChili-Öl chili-oel\.png/);
  assert.equal(page.button('Bilder speichern').disabled,true,'nothing chosen yet');
  const png=name=>new File([new Uint8Array([1])],name,{type:'image/png'});
  await chooseFiles(page,page.$('input[aria-label="Bilddateien wählen"]'),[png('sumak-zwiebel.png'),png('knoblauchsosse.png'),png('chili-ol.png'),png('tomate.png'),png('pommes.png'),
   new File(['x'],'liste.txt',{type:'text/plain'})]);
  const lists=page.all('.option-image-list');
  assert.deepEqual([...lists[0].querySelectorAll('li')].map(li=>li.textContent),['sumak-zwiebel.png → Sumak-Zwiebel','knoblauchsosse.png → Knoblauchsoße','chili-ol.png → Chili-Öl',
   'tomate.png → Tomate ersetzt das vorhandene Bild']);
  assert.deepEqual([...lists[1].querySelectorAll('li')].map(li=>li.textContent),['pommes.png keine Option mit diesem Namen','liste.txt kein Bild']);
  assert.equal(imageCalls(supabase,'set_product_image_v1').length,0,'nothing saved before the button');
  await page.click(page.button('4 Bilder speichern'));
  await waitFor(page,()=>page.all('.option-image-list li').some(li=>/✓ Tomate/.test(li.textContent)));
  assert.deepEqual(imageCalls(supabase,'set_product_image_v1').map(a=>a.p_product_id),['sumak','knobi','chili','tomate']);
  assert.ok(imageCalls(supabase,'set_product_image_v1').every(a=>a.p_tenant_id==='tenant-a'&&/-square\.webp$/.test(a.p_image.square)));
  assert.equal(page.$('[role="dialog"] .notice'),null,'all saved');
  assert.doesNotMatch(page.text('[role="dialog"]'),/Noch ohne Bild/,'every option has an image now');
 }finally{unstub();await page.done()}
});
