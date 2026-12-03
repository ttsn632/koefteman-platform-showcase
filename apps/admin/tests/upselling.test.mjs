// Upselling in the admin (apps/admin/src/upsellModel.ts, docs/UPSELLING.md): the page talks to the audited RPCs with
// exactly the documented payload, validates like the database, shows the numbers per rule and explains refusals in
// German; the audit trail describes upselling changes. Mocked RPC client; no network. The RPCs themselves are tested in
// supabase/tests/upselling.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

let LABELS='';
const dataUrl=path=>{
 const source=readFileSync(new URL(path,import.meta.url),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 return 'data:text/javascript;base64,'+Buffer.from(js.replaceAll("'@koefteman/database/product-labels'",`'${LABELS}'`)).toString('base64');
};
LABELS=dataUrl('../../../packages/database/src/productLabels.ts');
const M=await import(dataUrl('../src/upsellModel.ts'));
const R=await import(dataUrl('../src/roleModel.ts'));

const RULE={id:'r1',name:'Ayran zur Köfte',step:'add',headline:'Dazu ein Ayran?',triggerProductId:null,triggerCategoryId:'koefte',suggestProductId:'ayran',
 isActive:true,createdAt:'2026-10-23T16:00:00Z',shown:40,accepted:10,extraCents:2000,missingDefaults:false};
const MENU_RULE={id:'r0',name:'Zum Menü machen',step:'product',headline:null,triggerProductId:null,triggerCategoryId:null,suggestProductId:null,
 isActive:true,createdAt:'2026-10-23T16:00:00Z',shown:12,accepted:3,extraCents:1050,missingDefaults:false};
const client=(answer)=>{const calls=[];return{calls,rpc:async(name,args)=>{calls.push([name,args]);return answer}}};
const PRODUCTS=[{id:'classic',name:'Köfte Classic'},{id:'ayran',name:'Ayran'},{id:'menu',name:'Köfte Menü'}];
const CATEGORIES=[{id:'koefte',name:'Köfte'}];
const MENUS=new Set(['menu']);

test('state: switch, edit right and rules from the RPC; malformed rows are dropped; no answer means on',()=>{
 const s=M.toUpsellState({isEnabled:false,canEdit:true,rules:[MENU_RULE,RULE,{name:'ohne id'},{...RULE,id:'x',step:'banner'}]});
 assert.equal(s.isEnabled,false);assert.equal(s.canEdit,true);
 assert.deepEqual(s.rules,[MENU_RULE,RULE]);
 assert.deepEqual(M.toUpsellState(null),{isEnabled:true,canEdit:false,rules:[]});
 assert.deepEqual(M.toUpsellState({rules:[{...RULE,shown:-1,extraCents:'7'}]}).rules[0].shown,0);
});

test('numbers per rule and in total: shown, accepted with rate, extra revenue',()=>{
 assert.equal(M.statsText(RULE),'40× angezeigt · 10× angenommen (25 %) · 20,00 € Mehrumsatz');
 assert.equal(M.statsText({shown:0,accepted:0,extraCents:0}),'0× angezeigt · 0× angenommen · 0,00 € Mehrumsatz');
 assert.deepEqual(M.totals([RULE,MENU_RULE]),{shown:52,accepted:13,extraCents:3050});
});

test('texts: trigger and suggestion of a rule',()=>{
 assert.equal(M.triggerText(RULE,PRODUCTS,CATEGORIES),'Kategorie Köfte');
 assert.equal(M.triggerText({triggerProductId:'classic',triggerCategoryId:null},PRODUCTS,CATEGORIES),'Köfte Classic');
 assert.equal(M.triggerText(MENU_RULE,PRODUCTS,CATEGORIES),'Jedes Produkt');
 assert.equal(M.suggestionText(RULE,PRODUCTS),'Ayran');
 assert.equal(M.suggestionText(MENU_RULE,PRODUCTS),'das passende Menü mit der größten Ersparnis');
});

test('validation like save_upsell_rule_v1',()=>{
 const form=step=>({...M.newRuleForm(step),name:'Regel'});
 assert.equal(M.ruleProblem({...form('add'),name:' '},[],MENUS),'Bitte einen Namen mit höchstens 80 Zeichen eingeben.');
 assert.equal(M.ruleProblem(form('add'),[],MENUS),'Bitte das Produkt wählen, das vorgeschlagen wird.');
 assert.equal(M.ruleProblem({...form('add'),suggestProductId:'menu'},[],MENUS),'Menüs werden im Produktfenster vorgeschlagen („Zum Menü machen“).');
 assert.equal(M.ruleProblem({...form('cart'),triggerProductId:'ayran',suggestProductId:'ayran'},[],MENUS),'Das vorgeschlagene Produkt ist schon der Auslöser.');
 assert.equal(M.ruleProblem({...form('cart'),triggerProductId:'classic',triggerCategoryId:'koefte',suggestProductId:'ayran'},[],MENUS),'Bitte entweder ein Produkt oder eine Kategorie als Auslöser wählen.');
 assert.equal(M.ruleProblem({...form('product'),suggestProductId:'ayran'},[],MENUS),'Im Produktfenster wird ein Menü vorgeschlagen.');
 assert.equal(M.ruleProblem({...form('product'),triggerProductId:'menu'},[],MENUS),'Ein Menü öffnet den Menü-Dialog; wähle ein Hauptgericht als Auslöser.');
 assert.equal(M.ruleProblem(form('product'),[],MENUS),null,'the best menu, automatically');
 assert.equal(M.ruleProblem({...form('add'),suggestProductId:'ayran',headline:'x'.repeat(121)},[],MENUS),'Die Überschrift darf höchstens 120 Zeichen lang sein.');
 const fifty=Array.from({length:50},(_,i)=>({...RULE,id:`r${i}`}));
 assert.equal(M.ruleProblem({...form('add'),suggestProductId:'ayran'},fifty,MENUS),'Höchstens 50 Regeln pro Betrieb.');
 assert.equal(M.ruleProblem({...M.ruleForm(RULE)},fifty,MENUS),null,'editing works at the limit');
});

test('calls: save, per-rule switch, delete and the switch for everything with the documented payload and source admin_ui',async()=>{
 const db=client({data:{isEnabled:true,canEdit:true,rules:[RULE]},error:null});
 const saved=await M.saveUpsellRule(db,'t1',{...M.ruleForm(RULE),name:' Ayran zur Köfte ',headline:'  '});
 assert.deepEqual(saved.rules,[RULE]);
 assert.deepEqual(db.calls[0],['save_upsell_rule_v1',{p_tenant_id:'t1',p_source:'admin_ui',p_rule:{id:'r1',name:'Ayran zur Köfte',step:'add',headline:null,
  triggerProductId:null,triggerCategoryId:'koefte',suggestProductId:'ayran',isActive:true}}]);
 await M.deleteUpsellRule(db,'t1','r1');
 await M.setUpsellEnabled(db,'t1',false);
 assert.deepEqual(db.calls.slice(1),[['delete_upsell_rule_v1',{p_tenant_id:'t1',p_rule_id:'r1',p_source:'admin_ui'}],
  ['set_upsell_enabled_v1',{p_tenant_id:'t1',p_enabled:false,p_source:'admin_ui'}]]);
 assert.deepEqual(await M.loadUpsell(client({data:null,error:{code:'42501'}}),'t1'),null);
});

test('a suggested product without preselection for its required options: flagged per rule and named when saved',async()=>{
 const POMMES={...RULE,id:'r2',name:'Pommes dazu',suggestProductId:'pommes',missingDefaults:true};
 const s=M.toUpsellState({rules:[RULE,POMMES]});
 assert.deepEqual(s.rules.map(r=>r.missingDefaults),[false,true]);
 assert.equal(M.ruleForm(POMMES).missingDefaults,undefined,'not part of the saved rule');
 const saved=await M.saveUpsellRule(client({data:{canEdit:true,rules:[RULE,POMMES],savedId:'r2'},error:null}),'t1',M.ruleForm(POMMES));
 assert.equal(saved.saved.id,'r2');
 assert.equal(M.savedText(saved.saved),'Regel gespeichert. Wird nicht vorgeschlagen, bis jede Pflicht-Optionsgruppe des Produkts eine vorausgewählte Option hat.');
 const ok=await M.saveUpsellRule(client({data:{canEdit:true,rules:[RULE,POMMES],savedId:'r1'},error:null}),'t1',M.ruleForm(RULE));
 assert.equal(M.savedText(ok.saved),'Regel gespeichert.');
 assert.equal(M.savedText(null),'Regel gespeichert.');
});

test('refusals in German',async()=>{
 const refuse=async error=>{try{await M.saveUpsellRule(client({data:null,error}),'t1',M.ruleForm(RULE));return 'saved'}catch(e){return e.message}};
 assert.equal(await refuse({code:'42501',message:'x'}),'Nur Inhaber und Admins eines aktiven Betriebs dürfen das ändern.');
 assert.equal(await refuse({code:'23514',message:'too many upsell rules'}),'Höchstens 50 Regeln pro Betrieb.');
 assert.equal(await refuse({code:'P0002',message:'upsell rule not found'}),'Diese Regel gibt es nicht mehr. Bitte neu laden.');
 assert.equal(await refuse({code:'22023',message:'not a menu'}),'Im Produktfenster wird ein Menü vorgeschlagen.');
 assert.equal(await refuse({code:'22023',message:'menu not allowed'}),'Menüs werden nur im Produktfenster vorgeschlagen, und ein Menü ist dort kein Auslöser.');
 assert.equal(await refuse({code:'22023',message:'unknown product'}),'Ein gewähltes Produkt oder eine Kategorie gibt es nicht mehr. Bitte neu laden.');
 assert.equal(await refuse({code:'22023',message:'invalid upsell rule'}),'Die Regel ist ungültig. Bitte Name, Auslöser und Vorschlag prüfen.');
});

test('navigation and audit: Marketing -> Upselling for owners and admins; changes in the audit trail',()=>{
 for(const role of ['owner','admin'])assert.ok(R.viewsForRole(role).includes('upselling'),role);
 for(const role of ['staff','cashier','kitchen','driver'])assert.ok(!R.viewsForRole(role).includes('upselling'),role);
 const event=(action,previous,next)=>({id:'e',created_at:'',actor_role:'owner',source:'ai',action,target:'r1',previous,next});
 assert.equal(R.describeAuditEvent(event('upsell_rule.created',null,{name:'Ayran zur Köfte'})),'Upselling-Regel „Ayran zur Köfte“ angelegt (Inhaber via KI)');
 assert.equal(R.describeAuditEvent(event('upsell_rule.updated',{name:'A'},{name:'B'})),'Upselling-Regel „B“ geändert (Inhaber via KI)');
 assert.equal(R.describeAuditEvent(event('upsell_rule.deleted',{name:'A'},null)),'Upselling-Regel „A“ gelöscht (Inhaber via KI)');
 assert.equal(R.describeAuditEvent(event('upsell.updated',{isEnabled:true},{isEnabled:false})),'Upselling ausgeschaltet (Inhaber via KI)');
 assert.equal(R.describeAuditEvent(event('upsell.updated',{isEnabled:false},{isEnabled:true})),'Upselling eingeschaltet (Inhaber via KI)');
});
