// Usta in Sortiment: category proposals (src/sortiment.ts, migration 202611030901). Owner's word of 03.11.2026: Usta
// answered "Kategorien umbenennen kann ich nicht. Ändere K2, K3 und K4 selbst"; now it proposes rename, order, archive
// (only empty categories, otherwise it names the products) and delete, refers to categories by their names, and the
// person accepts each card. Fake model; synthetic data; no network, no key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const s=await load('sortiment.ts');

const HAUPT='1c000000-0000-4000-8000-000000000001',K2='1c000000-0000-4000-8000-000000000002',LEER='1c000000-0000-4000-8000-000000000003',ALT='1c000000-0000-4000-8000-000000000004';
const KOEFTE='1d000000-0000-4000-8000-000000000001',AYRAN='1d000000-0000-4000-8000-000000000002',PIZZA='1d000000-0000-4000-8000-000000000003';
const product=(id,name,categoryId,extra={})=>({id,name,categoryId,priceCents:500,taxRate:7,description:null,isAvailable:true,isSoldOut:false,isMenu:false,foodInfo:true,...extra});
const read=()=>({role:'owner',productCount:3,
 categories:[{id:HAUPT,name:'Haupt',isActive:true},{id:K2,name:'K2',isActive:true},{id:LEER,name:'Leer',isActive:true},{id:ALT,name:'Alt',isActive:false}],
 products:[product(KOEFTE,'Köfte Teller',HAUPT),product(AYRAN,'Ayran',K2),product(PIZZA,'Alte Pizza',HAUPT,{isAvailable:false,isSoldOut:true,isArchived:true})],
 openProposals:[{id:'x',kind:'category.rename',targetId:K2,payload:{categoryId:K2,name:'Getränke'}}]});

function fakeModel(toolCalls,text='Vorbereitet.'){
 const calls=[];
 return {calls,model:{model:'fake:sortiment',async complete(input){calls.push(input);return {model:'fake:sortiment',inputTokens:10,outputTokens:5,text,toolCalls}}}};
}
const usage={async allow(){return true},async record(){}};
const call=(name,input)=>({id:`c-${name}`,name,input});
const ask=(question,toolCalls)=>{const m=fakeModel(toolCalls);return s.answerSortimentQuestion({question,read:async()=>read(),model:m.model,usage}).then(r=>({r,m}))};

test('the prompt offers the category tools and says to name categories, never K… in the answer; open category proposals go along',async()=>{
 const {r,m}=await ask('Was gibt es?',[]);
 assert.equal(r.ok,true);
 for(const tool of ['propose_category_rename','propose_category_order','propose_category_archive','propose_category_delete'])
  assert.ok(m.calls[0].tools.some(t=>t.name===tool),tool);
 assert.match(m.calls[0].system,/Schreib sie nie in deine Antwort/);
 assert.match(m.calls[0].system,/propose_category_rename \(umbenennen\)/);
 assert.match(m.calls[0].messages.at(-1).content,/Kategorie „K2“ umbenennen in „Getränke“/,'open rename goes along');
 assert.match(m.calls[0].messages.at(-1).content,/K4 · Alt \(inaktiv\)/);
});

test('rename, order, archive, delete: references or names resolved to ids; categories ordered after products; the order completed',async()=>{
 const {r}=await ask('K2 heißt Getränke, Leer archivieren, Alt löschen, Getränke nach oben',[
  call('propose_category_delete',{category:'K4',moveTo:'K1'}),
  call('propose_category_archive',{category:'Leer'}),
  call('propose_category_order',{order:['K2']}),
  call('propose_category_rename',{category:'K2',name:'Getränke'}),
 ]);
 assert.equal(r.ok,true);assert.deepEqual(r.dropped,[]);
 assert.deepEqual(r.proposals,[
  {kind:'category.rename',payload:{categoryId:K2,name:'Getränke'}},
  {kind:'category.reorder',payload:{categoryIds:[K2,HAUPT,LEER,ALT]}},
  {kind:'category.archive',payload:{categoryId:LEER}},
  {kind:'category.delete',payload:{categoryId:ALT,moveToCategoryId:HAUPT}},
 ]);
});

test('archive only an empty category: the products that block it are named; an archived product does not block; a batch archive frees it',async()=>{
 let {r}=await ask('Haupt und K2 archivieren',[call('propose_category_archive',{category:'K1'}),call('propose_category_archive',{category:'K2'})]);
 assert.deepEqual(r.proposals,[]);
 assert.deepEqual(r.dropped,[{item:'Haupt',reason:'category_not_empty',products:['Köfte Teller']},{item:'K2',reason:'category_not_empty',products:['Ayran']}]);
 ({r}=await ask('Ayran archivieren, dann K2 archivieren',[call('propose_category_archive',{category:'K2'}),call('propose_product_archive',{products:['P2'],category:'K2'})]));
 assert.deepEqual(r.proposals.map(p=>p.kind),['product.archive','category.archive'],'the product archive first: '+JSON.stringify(r));
});

test('the allow-list drops: unknown category, the name of another category, no change, inactive archive, duplicate, a bad move target',async()=>{
 const {r}=await ask('x',[
  call('propose_category_rename',{category:'K9',name:'Neu'}),
  call('propose_category_rename',{category:'K2',name:'haupt'}),
  call('propose_category_rename',{category:'K1',name:'Haupt'}),
  call('propose_category_archive',{category:'K4'}),
  call('propose_category_order',{order:['K1','K2','K3','K4']}),
  call('propose_category_order',{order:['K1','K1']}),
  call('propose_category_delete',{category:'K3',moveTo:'K3'}),
  call('propose_category_rename',{category:'K3',name:'Desserts'}),
  call('propose_category_delete',{category:'K3'}),
 ]);
 assert.deepEqual(r.proposals,[{kind:'category.rename',payload:{categoryId:LEER,name:'Desserts'}}]);
 assert.deepEqual(r.dropped.map(d=>[d.item,d.reason]),[['','unknown_category'],['K2','category_exists'],['Haupt','no_change'],['Alt','no_change'],
  ['','no_change'],['','invalid_proposal'],['Leer','unknown_category'],['Leer','duplicate']]);
});
