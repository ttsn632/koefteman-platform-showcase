// Allergens and additives in the admin: RPC client, go-live checklist and the product editor fields
// (apps/admin/src/foodInfo.ts, FoodInfoFields.tsx). No network; the editor is rendered with react-dom/server.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const dataUrl=js=>'data:text/javascript;base64,'+Buffer.from(js).toString('base64');
function compile(file,replace={}){
 let js=ts.transpileModule(readFileSync(new URL(`../src/${file}`,import.meta.url),'utf8'),
  {compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 for(const[from,to]of Object.entries(replace))js=js.replaceAll(`from '${from}'`,`from '${to}'`).replaceAll(`from "${from}"`,`from "${to}"`);
 return js;
}
const foodUrl=dataUrl(compile('foodInfo.ts'));
const F=await import(foodUrl);
const {default:FoodInfoFields,FoodBlockers,ProductFoodSection}=await import(dataUrl(compile('FoodInfoFields.tsx',{'./foodInfo':foodUrl,'react/jsx-runtime':import.meta.resolve('react/jsx-runtime')})));
const {createElement}=await import('react');
const {renderToStaticMarkup}=await import('react-dom/server');

const tenantId='22222222-2222-4222-8222-222222222222';
const raw={
 allergens:[{code:'gluten',label:'A',name:'Glutenhaltiges Getreide',description:'Weizen …'},{code:'milk',label:'G',name:'Milch',description:'Milch …'}],
 additives:[{id:'a1',code:'1',name:'mit Farbstoff',sortOrder:1,active:true,inUse:true},{id:'a2',code:'2',name:'mit Konservierungsstoff',sortOrder:2,active:false,inUse:false}],
 products:[{productId:'p1',name:'Köfte',isAvailable:true,declaration:{allergens:['gluten','milk'],additives:['1'],declaredAt:'2026-10-15T10:00:00Z'}},
  {productId:'p2',name:'Ayran',isAvailable:true,declaration:null},{productId:'p3',name:'Alt',isAvailable:false,declaration:null}],
 optionItems:[{itemId:'i1',groupId:'g1',groupName:'Saucen',name:'Knoblauch',isActive:true,linkedProductId:null,declaration:null},
  {itemId:'i2',groupId:'g1',groupName:'Saucen',name:'Ayran',isActive:true,linkedProductId:'p2',declaration:null},
  {itemId:'i3',groupId:'g1',groupName:'Saucen',name:'Alt',isActive:false,linkedProductId:null,declaration:null}],
 missing:{products:1,optionItems:2},canEdit:true};
function client(data){const calls=[];return{calls,rpc:async(name,args)=>{calls.push({name,args});return{data:data??null,error:null}}}}

test('food info is normalized defensively',()=>{
 const info=F.normalizeFoodInfo(raw);
 assert.equal(info.products[0].declaration.allergens.join(),'gluten,milk');
 assert.equal(info.products[1].declaration,null);
 assert.equal(info.additives[1].active,false);
 assert.equal(info.canEdit,true);
 const empty=F.normalizeFoodInfo(null);
 assert.deepEqual(empty,{allergens:[],additives:[],products:[],optionItems:[],missing:{products:0,optionItems:0},canEdit:false});
});

test('go-live checklist lists available products and active options without information',()=>{
 const info=F.normalizeFoodInfo(raw);
 assert.deepEqual(F.missingProducts(info).map(p=>p.productId),['p2']);
 assert.deepEqual([...F.missingProductIds(info)],['p2'],'the product list banner and filter use the same set');
 assert.equal(F.missingProductIds({...info,products:info.products.map(p=>({...p,declaration:p.declaration??{allergens:[],additives:[],declaredAt:null}}))}).size,0,'an empty declaration counts as declared');
 assert.deepEqual(F.missingOptionItems(info).map(i=>i.itemId),['i1','i2']);
 assert.equal(F.goLiveReady(info),false);
 assert.equal(F.missingSummary(info),'1 Produkt und 2 Optionen ohne Allergen- und Zusatzstoffangaben');
 assert.equal(F.goLiveReady({...info,missing:{products:0,optionItems:0}}),true);
 assert.equal(F.missingSummary({...info,missing:{products:0,optionItems:0}}),'');
});

test('the go-live check names exactly the products and options that cannot be ordered until declared',()=>{
 const info=F.normalizeFoodInfo(raw);
 assert.deepEqual(F.blockingNames(info),{products:['Ayran'],options:['Knoblauch (Saucen)','Ayran (Saucen)']},'sold-out and inactive items do not block');
 const html=renderToStaticMarkup(createElement(FoodBlockers,{info}));
 assert.match(html,/nicht bestellbar, bis ihre Allergen- und Zusatzstoffangaben erfasst sind/);
 assert.match(html,/<strong>Produkte:<\/strong> Ayran</);
 assert.match(html,/<strong>Optionen:<\/strong> Knoblauch \(Saucen\), Ayran \(Saucen\)</);
 assert.doesNotMatch(html,/Köfte|Alt/,'declared, sold-out and inactive items are not listed');
});

test('codes read like a menu: allergen letters, then additive numbers; an empty declaration says keine',()=>{
 const info=F.normalizeFoodInfo(raw);
 assert.equal(F.codesLabel(info,info.products[0].declaration),'A, G · 1');
 assert.equal(F.codesLabel(info,{allergens:[],additives:[]}),'keine');
 assert.equal(F.codesLabel(info,null),'');
});

test('an unconfirmed draft removes the declaration; unchanged drafts are not saved',()=>{
 const decl={allergens:['milk','gluten'],additives:['1'],declaredAt:null};
 const draft=F.draftFrom(decl);
 assert.deepEqual(draft,{declared:true,allergens:['milk','gluten'],additives:['1']});
 assert.equal(F.draftChanged(decl,{...draft,allergens:['gluten','milk']}),false,'order does not matter');
 assert.equal(F.draftChanged(decl,{...draft,additives:[]}),true);
 assert.equal(F.draftChanged(decl,{...draft,declared:false}),true);
 assert.equal(F.draftChanged(null,F.EMPTY_DRAFT),false,'a new product without confirmation saves nothing');
 assert.equal(F.draftChanged(null,{declared:true,allergens:[],additives:[]}),true,'"none of the 14" is a declaration');
 assert.equal(F.declarationPayload({declared:false,allergens:['milk'],additives:[]}),null);
 assert.deepEqual(F.declarationPayload({declared:true,allergens:[],additives:[]}),{allergens:[],additives:[]});
 assert.deepEqual(F.toggleCode(['a'],'b'),['a','b']);
 assert.deepEqual(F.toggleCode(['a','b'],'a'),['b']);
});

test('the admin UI calls the same audited RPCs as API and AI clients, tagged admin_ui',async()=>{
 const db=client(raw);
 const info=await F.loadFoodInfo(db,tenantId);
 assert.equal(info.products.length,3);
 await F.saveProductFood(db,tenantId,'p2',{declared:true,allergens:['milk'],additives:[]});
 await F.saveOptionItemFood(db,tenantId,'i1',{declared:false,allergens:[],additives:[]});
 await F.saveAdditives(db,tenantId,[{code:'13',name:'mit Nitritpökelsalz'}]);
 assert.deepEqual(db.calls,[
  {name:'get_food_info_v1',args:{p_tenant_id:tenantId}},
  {name:'set_product_food_info_v1',args:{p_tenant_id:tenantId,p_product_id:'p2',p_declaration:{allergens:['milk'],additives:[]},p_source:'admin_ui'}},
  {name:'set_option_item_food_info_v1',args:{p_tenant_id:tenantId,p_item_id:'i1',p_declaration:null,p_source:'admin_ui'}},
  {name:'set_tenant_additives_v1',args:{p_tenant_id:tenantId,p_changes:[{code:'13',name:'mit Nitritpökelsalz'}],p_source:'admin_ui'}}]);
 const failing={rpc:async()=>({data:null,error:{message:'Only owners and admins of an active restaurant may do this'}})};
 await assert.rejects(F.saveProductFood(failing,tenantId,'p1',F.EMPTY_DRAFT),/Only owners and admins/);
});

test('the editor shows all allergens, active additives plus selected inactive ones, and the missing state',()=>{
 const info=F.normalizeFoodInfo(raw);
 const render=draft=>renderToStaticMarkup(createElement(FoodInfoFields,{allergens:info.allergens,additives:info.additives,draft,onChange(){}}));
 const missing=render(F.EMPTY_DRAFT);
 assert.match(missing,/Ohne Bestätigung steht im Shop „Allergenangaben fehlen – derzeit nicht bestellbar“/);
 assert.match(missing,/food-confirm missing/);
 assert.match(missing,/Glutenhaltiges Getreide/);
 assert.match(missing,/mit Farbstoff/);
 assert.doesNotMatch(missing,/mit Konservierungsstoff/,'inactive additive not offered');
 const declared=render({declared:true,allergens:['milk'],additives:['2']});
 assert.match(declared,/food-confirm ok/);
 assert.match(declared,/mit Konservierungsstoff \(inaktiv\)/,'selected inactive additive stays visible');
 assert.equal((declared.match(/checked=""/g)??[]).length,3,'confirmation, milk and additive 2 are ticked');
 assert.match(render({declared:true,allergens:[],additives:[]}),/enthält keine der 14 Hauptallergene/);
 const readOnly=renderToStaticMarkup(createElement(FoodInfoFields,{allergens:info.allergens,additives:info.additives,draft:F.EMPTY_DRAFT,onChange(){},disabled:true}));
 assert.equal((readOnly.match(/disabled=""/g)??[]).length,4,'confirmation, 2 allergens, 1 additive disabled');
});

test('the product dialog of a menu shows where its allergens come from instead of the editor; other products keep the editor',()=>{
 const info=F.normalizeFoodInfo(raw);
 const render=isMenu=>renderToStaticMarkup(createElement(ProductFoodSection,{info,draft:{declared:true,allergens:['milk'],additives:[]},isMenu,onChange(){}}));
 const menu=render(true);
 assert.match(menu,/Aus den Bestandteilen/);
 assert.doesNotMatch(menu,/<input/,'nothing to tick for a menu');
 const product=render(false);
 assert.match(product,/Angaben vollständig und geprüft/);
 assert.equal((product.match(/checked=""/g)??[]).length,2,'confirmation and milk are ticked');
});
