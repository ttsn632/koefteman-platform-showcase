// Allergens and additives in the shop: storefront data, combined codes per cart line and the rendered labels,
// drawer details, legend and allergen page (apps/ordering/src/foodInfo.ts, FoodLabels.tsx). No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const dataUrl=js=>'data:text/javascript;base64,'+Buffer.from(js).toString('base64');
function compile(file,replace={}){
 let js=ts.transpileModule(readFileSync(new URL(file.startsWith('../')?file:`../src/${file}`,import.meta.url),'utf8'),
  {compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 for(const[from,to]of Object.entries(replace))js=js.replaceAll(`from '${from}'`,`from '${to}'`).replaceAll(`from "${from}"`,`from "${to}"`);
 return js;
}
// The information and the codes line are shared with the kiosk (packages/orders/src/food.ts, packages/shop-ui).
const sharedFoodUrl=dataUrl(compile('../../../packages/orders/src/food.ts'));
const reactUrls={'react':import.meta.resolve('react'),'react/jsx-runtime':import.meta.resolve('react/jsx-runtime')};
const shopUiUrl=dataUrl(compile('../../../packages/shop-ui/src/dialog.tsx',{'@koefteman/orders/food':sharedFoodUrl,...reactUrls}));
const foodUrl=dataUrl(compile('foodInfo.ts',{'@koefteman/orders/food':sharedFoodUrl}));
const F=await import(foodUrl);
const L=await import(dataUrl(compile('FoodLabels.tsx',{'./foodInfo':foodUrl,'@koefteman/shop-ui/dialog':shopUiUrl,...reactUrls})));
const {createElement:h}=await import('react');
const {renderToStaticMarkup}=await import('react-dom/server');

const tenantId='22222222-2222-4222-8222-222222222222';
const raw={
 allergens:[{code:'gluten',label:'A',name:'Glutenhaltiges Getreide',description:'Weizen …'},{code:'eggs',label:'C',name:'Eier',description:'Eier …'},
  {code:'milk',label:'G',name:'Milch',description:'Milch …'},{code:'mustard',label:'M',name:'Senf',description:'Senf …'}],
 additives:[{code:'1',name:'mit Farbstoff'},{code:'2',name:'mit Konservierungsstoff'},{code:'10',name:'enthält eine Phenylalaninquelle'}],
 products:{p1:{allergens:['gluten','milk'],additives:['2']},p2:{allergens:[],additives:[]},p3:{allergens:['milk'],additives:['10','1']}},
 optionItems:{i1:{allergens:['mustard','eggs'],additives:[]}}};
const info=F.normalizeStorefrontFoodInfo(raw);
const render=el=>renderToStaticMarkup(el);
// The text a guest reads, without the markup (the <wbr> break opportunities).
const text=html=>html.replace(/<[^>]+>/g,'');

test('storefront data is normalized and loaded through the public RPC',async()=>{
 assert.equal(F.normalizeStorefrontFoodInfo(null),null);
 assert.deepEqual(F.normalizeStorefrontFoodInfo({products:{x:null,y:{allergens:['milk',3]}}}).products,{y:{allergens:['milk'],additives:[]}});
 const calls=[];
 const loaded=await F.loadStorefrontFoodInfo({rpc:async(name,args)=>{calls.push({name,args});return{data:raw,error:null}}},tenantId);
 assert.deepEqual(calls,[{name:'get_storefront_food_info_v1',args:{p_tenant_id:tenantId}}]);
 assert.equal(loaded.allergens.length,4);
 await assert.rejects(F.loadStorefrontFoodInfo({rpc:async()=>({data:null,error:null})},tenantId),/nicht verfügbar/);
 await assert.rejects(F.loadStorefrontFoodInfo({rpc:async()=>({data:null,error:{message:'boom'}})},tenantId),/boom/);
});

test('a cart line combines product and options in legend order and is declared only if every part is',()=>{
 const line=F.lineFood(info,{id:'p1',name:'Köfte Teller'},[{id:'i1',name:'Knoblauchsauce'}]);
 assert.deepEqual(line,{allergens:['gluten','eggs','milk','mustard'],additives:['2'],declared:true,missing:[]});
 const partial=F.lineFood(info,{id:'p1',name:'Köfte Teller'},[{id:'i9',name:'Neue Sauce'}]);
 assert.equal(partial.declared,false);
 assert.deepEqual(partial.missing,['Neue Sauce']);
 assert.deepEqual(partial.allergens,['gluten','milk'],'known parts still listed');
 assert.equal(F.lineFood(info,{id:'unknown',name:'X'},[]).declared,false);
 assert.deepEqual(F.foodCodes(info,info.products.p3),['G','1','10'],'additives follow the tenant list order');
});

test('only fully declared lines are orderable; nothing is orderable while the information is missing or not loaded',()=>{
 assert.equal(F.orderable(info,{id:'p1',name:'Köfte'}),true);
 assert.equal(F.orderable(info,{id:'p2',name:'Ayran'}),true,'an empty declaration counts as declared');
 assert.equal(F.orderable(info,{id:'p9',name:'Neu'}),false,'undeclared product');
 assert.equal(F.orderable(info,{id:'p1',name:'Köfte'},[{id:'i1',name:'Knoblauchsauce'}]),true);
 assert.equal(F.orderable(info,{id:'p1',name:'Köfte'},[{id:'i9',name:'Neue Sauce'}]),false,'undeclared option');
 assert.equal(F.orderable(null,{id:'p1',name:'Köfte'}),false,'loading or failed to load');
 const restored=[{product:{id:'p1',name:'Köfte'},options:[]},{product:{id:'p9',name:'Neu'},options:[]}];
 assert.equal(F.cartOrderable(info,restored.slice(0,1)),true);
 assert.equal(F.cartOrderable(info,restored),false,'a restored line that is now undeclared blocks checkout');
 assert.equal(F.cartOrderable(null,restored.slice(0,1)),false);
 assert.equal(F.NOT_ORDERABLE,'Allergenangaben fehlen – derzeit nicht bestellbar');
});

test('the server refusal of an undeclared item is recognized and shown in German',()=>{
 assert.equal(F.isMissingAllergenError({code:'22023',message:'allergen information missing: Köfte Teller'}),true);
 assert.equal(F.isMissingAllergenError({code:'22023',message:'unknown allergen code: x'}),false);
 assert.equal(F.isMissingAllergenError({code:'P0001',message:'A product is no longer available'}),false);
 assert.equal(F.isMissingAllergenError(null),false);
 assert.match(F.ORDER_REFUSED_NOT_DECLARED,/^Für einige Positionen fehlen Allergenangaben – derzeit nicht bestellbar/);
 assert.doesNotMatch(F.ORDER_REFUSED_NOT_DECLARED,/allergen information missing/);
});

test('product codes: letters and numbers, "Keine Hauptallergene", or "Allergenangaben fehlen – derzeit nicht bestellbar"',()=>{
 const codes=render(h(L.FoodCodes,{info,food:F.lineFood(info,{id:'p1',name:'Köfte'},[])}));
 assert.match(text(codes),/Allergene\/Zusatzstoffe: A, G, 2/);
 assert.match(codes,/Allergene\/<wbr\/>Zusatzstoffe: /,'a line break may fall after the slash: the label is one word and ran past a narrow card on a phone');
 assert.match(codes,/aria-label="Allergene: Glutenhaltiges Getreide, Milch\. Zusatzstoffe: mit Konservierungsstoff\."/);
 assert.match(render(h(L.FoodCodes,{info,food:F.lineFood(info,{id:'p2',name:'Ayran'},[])})),/Keine Hauptallergene/);
 const missing=render(h(L.FoodCodes,{info,food:F.lineFood(info,{id:'p9',name:'Neu'},[])}));
 assert.match(missing,/food-codes missing/);
 assert.match(missing,/>Allergenangaben fehlen – derzeit nicht bestellbar</);
 const partial=render(h(L.FoodCodes,{info,food:F.lineFood(info,{id:'p1',name:'Köfte'},[{id:'i9',name:'Neue Sauce'}])}));
 assert.match(partial,/food-codes missing/);
 assert.match(partial,/Allergene\/<wbr\/>Zusatzstoffe: /);
 assert.match(text(partial),/Allergene\/Zusatzstoffe: A, G, 2 · Allergenangaben fehlen – derzeit nicht bestellbar \(Neue Sauce\)/,'known codes kept, missing part named');
});

test('the product drawer names every allergen and additive and says which part lacks information',()=>{
 const full=render(h(L.FoodDetails,{info,food:F.lineFood(info,{id:'p1',name:'Köfte'},[{id:'i1',name:'Knoblauchsauce'}]),onShowAll(){}}));
 for(const text of['Glutenhaltiges Getreide','Eier','Milch','Senf','mit Konservierungsstoff','Alle Allergene &amp; Zusatzstoffe ansehen'])assert.ok(full.includes(text),text);
 // Names as pills, visible without a click (LMIV); no bare code boxes; the menu's codes behind the toggle.
 const pills=label=>[...full.match(new RegExp(`<ul class="food-pills" aria-label="${label}">(.*?)</ul>`))[1].matchAll(/<li class="food-pill">([^<]*)<\/li>/g)].map(m=>m[1]);
 assert.deepEqual(pills('Allergene'),['Glutenhaltiges Getreide','Eier','Milch','Senf'],'allergens in legend order');
 assert.deepEqual(pills('Zusatzstoffe'),['mit Konservierungsstoff']);
 assert.doesNotMatch(full,/class="food-code"/,'no code boxes in the drawer');
 assert.match(full,/<details class="food-key"><summary>Kürzel<\/summary>/);
 const key=text(full.match(/<details class="food-key">.*?<\/details>/)[0]);
 assert.equal(key,'KürzelAGlutenhaltiges GetreideCEierGMilchMSenf2mit Konservierungsstoff','codes and names, as on the menu');
 assert.doesNotMatch(full,/fehlen/);
 const partial=render(h(L.FoodDetails,{info,food:F.lineFood(info,{id:'p1',name:'Köfte'},[{id:'i9',name:'Neue Sauce'}]),onShowAll(){}}));
 assert.match(partial,/Für Neue Sauce fehlen noch Allergenangaben\. Diese Auswahl ist derzeit nicht bestellbar\./);
 const none=render(h(L.FoodDetails,{info,food:F.lineFood(info,{id:'p2',name:'Ayran'},[]),onShowAll(){}}));
 assert.match(none,/Enthält keine der 14 Hauptallergene/);
 assert.doesNotMatch(none,/food-pills|food-key/,'nothing to list, no pills and no codes');
});

test('cart and checkout legend explains only the codes used, with a link to the allergen page',()=>{
 const decls=[F.lineFood(info,{id:'p3',name:'Lahmacun'},[]),F.lineFood(info,{id:'p2',name:'Ayran'},[])];
 const legend=render(h(L.FoodLegend,{info,decls,onShowAll(){}}));
 assert.match(legend,/G Milch · 1 mit Farbstoff · 10 enthält eine Phenylalaninquelle/);
 assert.doesNotMatch(legend,/Glutenhaltiges/);
 assert.match(legend,/<button[^>]*>Allergene &amp; Zusatzstoffe →<\/button>/);
 assert.match(render(h(L.FoodLegend,{info,decls})),/href="\/#allergene"/,'account checkout links to the shop page');
 assert.equal(L.ALLERGEN_HASH,'#allergene');
});

test('the allergen page lists the legend and every product by category, missing ones marked',()=>{
 const page=render(h(L.AllergenInfoPage,{supabase:null,tenantId,info,error:'',onBack(){},
  categories:[{id:'c1',name:'Köfte'},{id:'c2',name:'Getränke'}],
  products:[{id:'p1',category_id:'c1',name:'Köfte Teller'},{id:'p2',category_id:'c2',name:'Ayran'},{id:'p9',category_id:'c2',name:'Neue Limo'},{id:'p3',category_id:null,name:'Lahmacun'}]}));
 assert.match(page,/<h1>Allergene &amp; Zusatzstoffe<\/h1>/);
 for(const text of['KÜRZEL','Weizen …','KÖFTE','GETRÄNKE','WEITERE GERICHTE','A Glutenhaltiges Getreide, G Milch','2 mit Konservierungsstoff','1 mit Farbstoff, 10 enthält eine Phenylalaninquelle'])assert.ok(page.includes(text),text);
 assert.match(page,/Neue Limo<\/th><td colspan="2" class="food-missing-note">Allergenangaben fehlen – derzeit nicht bestellbar/i);
 assert.match(page,/Ayran<\/th><td data-label="Allergene">keine<\/td><td data-label="Zusatzstoffe">keine<\/td>/);
 const failed=render(h(L.AllergenInfoPage,{supabase:null,tenantId,info:null,error:'offline',onBack(){},categories:[],products:[]}));
 assert.match(failed,/Allergeninformationen konnten nicht geladen werden/);
});
