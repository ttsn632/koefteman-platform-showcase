// Usta's VAT suggestion rule (src/vatRule.ts), the owner's word of 03.11.2026: food 7 % (eat-in included), drinks
// 19 %, milk drinks with at least 75 % milk 7 %, an unclear milk share is asked. Checked with a fake model: the system
// prompt actually sent to the model (chat and menu import) carries the rule, and a proposal without a rate stays open
// (taxUnclear, the person picks 7 or 19) with the model's question, never a silent 19 %. Synthetic data; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const s=await load('sortiment.ts');
const i=await load('menuImport.ts');

const CAT='1c000000-0000-4000-8000-000000000001';
const read=()=>({role:'owner',productCount:0,optionGroups:[],categories:[{id:CAT,name:'Getränke',isActive:true}],products:[]});
function fakeModel(toolCalls=[]){
 const calls=[];
 return {calls,model:{model:'fake:vat',async complete(input){calls.push(input);return {model:'fake:vat',inputTokens:10,outputTokens:5,text:'Vorbereitet.',toolCalls}}}};
}
const usage={async allow(){return true},async record(){}};
const ask=(question,toolCalls)=>{const m=fakeModel(toolCalls);return s.answerSortimentQuestion({question,read:async()=>read(),model:m.model,usage}).then(r=>({r,m}))};
const call=(name,input)=>({id:`c-${name}`,name,input});
const created=r=>Object.fromEntries(r.proposals.filter(p=>p.kind==='product.create').map(p=>[p.payload.name,p.payload]));

function assertRule(system){
 assert.match(system,/Speisen immer 7 % \(auch zum Essen vor Ort\)/,'food 7 %, eat-in included');
 assert.match(system,/Getränke 19 %/,'drinks 19 %');
 assert.match(system,/Milchgetränke mit mindestens 75 % Milch 7 %/,'milk drinks from 75 % milk 7 %');
 assert.match(system,/Milchanteil eines Getränks unklar.*lass taxRate weg.*taxNote/,'an unclear milk share is asked');
 assert.doesNotMatch(system,/Mitnehmen oder Liefern|dann gilt 19/,'no 19 % default for food');
}

test('the system prompt sent to the model carries the rule (chat and menu import)',async()=>{
 const {m}=await ask('Was kostet Ayran?');
 assertRule(m.calls[0].system);
 const imp=fakeModel([]);
 await i.importMenu({files:[{kind:'image',mediaType:'image/jpeg',data:'/9j/c3ludGhldGlj'}],read:async()=>read(),model:imp.model,usage});
 assertRule(imp.calls[0].system);
});

test('propose_product: a given rate is kept, a missing rate stays open with the question, never a silent 19 %',async()=>{
 const {r}=await ask('Leg Köfte für 12 €, Cola für 2,50 und Kakao für 3,50 an',[
  call('propose_product',{name:'Köfte',priceEuro:12,taxRate:7,taxNote:'Speise'}),
  call('propose_product',{name:'Cola',priceEuro:2.5,category:'K1',taxRate:19}),
  call('propose_product',{name:'Kakao',priceEuro:3.5,category:'K1',taxNote:'Wie viel Milch ist im Kakao?'}),
  call('propose_product',{name:'Wasser',priceEuro:2,category:'K1'}),
 ]);
 const p=created(r);
 assert.deepEqual(p['Köfte'],{name:'Köfte',priceCents:1200,taxRate:7,taxNote:'Speise',isAvailable:true});
 assert.deepEqual(p['Cola'],{name:'Cola',priceCents:250,taxRate:19,categoryId:CAT,isAvailable:true});
 assert.deepEqual(p['Kakao'],{name:'Kakao',priceCents:350,taxUnclear:true,taxNote:'Wie viel Milch ist im Kakao?',categoryId:CAT,isAvailable:true});
 assert.deepEqual(p['Wasser'],{name:'Wasser',priceCents:200,taxUnclear:true,categoryId:CAT,isAvailable:true});
});

test('propose_menu_draft: a given rate is kept, a missing rate stays open with the question',async()=>{
 const menu='Neue Karte: Köfte Teller 13,90, Ayran 2,50, Kakao 3,50';
 const {r}=await ask(menu,[call('propose_menu_draft',{categories:[
  {name:'Grill',products:[{name:'Köfte Teller',priceEuro:13.9,taxRate:7}]},
  {name:'Getränke',products:[{name:'Ayran',priceEuro:2.5,taxRate:7,taxNote:'Milchgetränk ab 75 % Milch'},
   {name:'Kakao',priceEuro:3.5,taxNote:'Wie viel Milch ist im Kakao?'}]},
 ]})]);
 const p=created(r);
 assert.equal(p['Köfte Teller'].taxRate,7);
 assert.equal(p['Köfte Teller'].taxUnclear,undefined);
 assert.deepEqual([p['Ayran'].taxRate,p['Ayran'].taxUnclear,p['Ayran'].taxNote],[7,undefined,'Milchgetränk ab 75 % Milch']);
 assert.deepEqual([p['Kakao'].taxRate,p['Kakao'].taxUnclear,p['Kakao'].taxNote],[undefined,true,'Wie viel Milch ist im Kakao?']);
});
