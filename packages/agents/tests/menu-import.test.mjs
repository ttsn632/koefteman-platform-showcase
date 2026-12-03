// Usta in Sortiment S3 (src/menuImport.ts): the menu as a photo or PDF becomes the same draft as a menu as text (S2).
// Checked with a fake model and synthetic menus: the file reaches the model as an attachment with the pseudonymised
// note and the catalog lines, nothing else; the model's transcript stands in for the person's text (prices and
// descriptions must be in it); what could not be read surely becomes a question, never a row; every text the model
// writes back passes the claim filter; the budget is asked before the call and the call is recorded; refusals before any
// call for a missing file, too many pages or a too long note. Synthetic data; no network; real-model quality is not
// measured here (no key).
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const i=await load('menuImport.ts');
const d=await load('menuDraft.ts');

const GRILL='1c000000-0000-4000-8000-000000000001';
const KOEFTE='1d000000-0000-4000-8000-000000000001',ALT='1d000000-0000-4000-8000-000000000002';
const product=(id,name,priceCents,extra={})=>({id,name,categoryId:GRILL,priceCents,taxRate:7,description:null,isAvailable:true,isSoldOut:false,isMenu:false,
 foodInfo:true,isArchived:false,isOption:false,purchasePriceNetCents:300,stockQuantity:4,...extra});
const read=()=>({role:'owner',productCount:2,optionGroups:[],categories:[{id:GRILL,name:'Grill',isActive:true}],
 products:[product(KOEFTE,'Köfte Teller',1200),product(ALT,'Alte Pizza',900)]});

// A synthetic menu as the model would transcribe it from the photo.
const TRANSCRIPT=`GRILL
Adana Teller (1,A) ........ 14,50
  scharf, mit Bulgur und Salat
Köfte Teller .............. 13,90
Vegetarische Pide  klein 8,00 / groß 10,50
Lahmacun .................. ?,50
GETRÄNKE
Ayran ...................... 2,50`;
const IMPORT={menuText:TRANSCRIPT,unreadable:['Lahmacun: Preis verdeckt'],replacesMenu:true,categories:[
 {name:'Grill',products:[
  {name:'Adana Teller',priceEuro:14.5,description:'scharf, mit Bulgur und Salat',taxRate:7,taxNote:'Speise zum Mitnehmen'},
  {name:'Köfte Teller',priceEuro:13.9},
  {name:'Vegetarische Pide',priceEuro:8,taxRate:7,sizes:[{name:'klein',priceEuro:8},{name:'groß',priceEuro:10.5}]},
  {name:'Iskender',priceEuro:16.9,taxRate:7},
 ]},
 {name:'Getränke',products:[{name:'Ayran',priceEuro:2.5,taxNote:'Milchgetränk: 7 % oder 19 %?'}]},
],questions:['Gibt es die Pide auch mit Sucuk?']};

function fakeModel(answer){
 const calls=[];
 return {calls,model:{model:'fake:sonnet',async complete(input){calls.push(input);
  return {model:'anthropic:claude-sonnet-5-5',inputTokens:4200,outputTokens:3100,text:'',toolCalls:[],...await answer(input)}}}};
}
function usage(allow=async()=>true){
 const records=[];
 return {records,usage:{allow,async record(u){records.push(u)}}};
}
const PHOTO=[{kind:'image',mediaType:'image/jpeg',data:'/9j/c3ludGhldGljIG1lbnUgcGhvdG8='}];
const PDF=[{kind:'pdf',data:'JVBERi0xLjcKc3ludGhldGljIG1lbnU='}];
const importCall=input=>({toolCalls:[{id:'tu_1',name:'propose_menu_import',input}]});

test('the import tool: the S2 draft schema plus the transcript (required) and what could not be read',()=>{
 const schema=i.PROPOSE_MENU_IMPORT_TOOL.inputSchema;
 assert.equal(i.PROPOSE_MENU_IMPORT_TOOL.name,'propose_menu_import');
 // continues (a menu as text in parts) is not offered: an import is one call.
 const s2=Object.entries(d.PROPOSE_MENU_DRAFT_TOOL.inputSchema.properties).filter(([k])=>k!=='continues');
 assert.deepEqual(Object.keys(schema.properties),['menuText','unreadable',...s2.map(([k])=>k)]);
 for(const [k,v] of s2)assert.deepEqual(schema.properties[k],v,`${k} as in S2`);
 assert.deepEqual(schema.required,['menuText','categories']);
 assert.equal(schema.additionalProperties,false);
 assert.doesNotMatch(i.IMPORT_SYSTEM_PROMPT,/\d{4}-\d{2}-\d{2}|Köfteman/,'fixed text, one cached prefix');
});

test('photo: the file goes to the model with the note and the catalog lines; the draft is S2\'s, checked against the transcript; unreadable items are questions',async()=>{
 const m=fakeModel(()=>({text:'Ich habe deine Karte gelesen.',...importCall(IMPORT)}));
 const u=usage();
 const r=await i.importMenu({files:PHOTO,note:'Das ist die komplette neue Karte, Rückfragen an 0151 2223334',read:async()=>read(),model:m.model,usage:u.usage});
 assert.equal(r.ok,true);
 assert.equal(m.calls.length,1);
 const [call]=m.calls;
 assert.equal(call.system,i.IMPORT_SYSTEM_PROMPT);
 assert.deepEqual(call.tools.map(t=>t.name),['propose_menu_import'],'only the import tool');
 assert.equal(call.maxTokens,i.IMPORT_MAX_TOKENS);
 assert.equal(call.messages.length,1);
 assert.deepEqual(call.messages[0].attachments,PHOTO,'the file, unchanged');
 const sent=JSON.stringify(call.messages);
 assert.match(sent,/<sortiment>/);assert.match(sent,/Köfte Teller/);
 for(const v of ['2223334',KOEFTE,GRILL,'purchasePrice','stockQuantity'])assert.ok(!sent.includes(v),`${v} reached the model`);
 assert.match(sent,/komplette neue Karte/,'the note goes along (pseudonymised)');
 assert.deepEqual(u.records,[{model:'anthropic:claude-sonnet-5-5',inputTokens:4200,outputTokens:3100,cacheWriteTokens:0,cacheReadTokens:0}],'recorded as the import model');

 assert.equal(r.draft,true);
 assert.equal(r.answer,'Ich habe deine Karte gelesen.');
 assert.deepEqual(r.proposals.map(p=>p.kind),['category.create','product.create','product.create','product.create','product.update','option_group.create','product.archive']);
 const create=name=>r.proposals.find(p=>p.kind==='product.create'&&p.payload.name===name)?.payload;
 assert.deepEqual(create('Adana Teller'),{name:'Adana Teller',priceCents:1450,taxRate:7,taxNote:'Speise zum Mitnehmen',categoryId:GRILL,
  description:'scharf, mit Bulgur und Salat',isAvailable:true},'price and description from the transcript');
 assert.deepEqual(create('Ayran'),{name:'Ayran',priceCents:250,taxUnclear:true,taxNote:'Milchgetränk: 7 % oder 19 %?',categoryName:'Getränke',isAvailable:true});
 assert.equal(create('Vegetarische Pide').priceCents,800,'a printed name with a diet word stays verbatim');
 assert.deepEqual(r.proposals.find(p=>p.kind==='product.update').payload,{productId:KOEFTE,changes:{priceCents:1390}});
 assert.deepEqual(r.proposals.find(p=>p.kind==='option_group.create').payload.items.map(x=>x.priceCents),[0,250]);
 assert.deepEqual(r.proposals.find(p=>p.kind==='product.archive').payload,{productIds:[ALT],categoryName:'Grill'},'complete new menu: the old pizza');
 assert.ok(!create('Iskender'),'a price not in the transcript is never taken');
 assert.deepEqual(r.dropped,[{item:'Iskender',reason:'price_not_in_text'}]);
 assert.match(r.questions[0],/^Nicht sicher lesbar: Lahmacun: Preis verdeckt/,'unreadable first, as a question');
 assert.ok(r.questions.some(q=>/MwSt\. offen bei 1 Produkt/.test(q)));
 assert.ok(r.questions.includes('Gibt es die Pide auch mit Sucuk?'));
 assert.ok(!r.proposals.some(p=>JSON.stringify(p).includes('Lahmacun')),'the unreadable product is no row');
});

test('PDF: the same draft from a PDF attachment; without "komplette Karte" nothing is archived',async()=>{
 const m=fakeModel(()=>importCall({...IMPORT,replacesMenu:false,unreadable:[]}));
 const r=await i.importMenu({files:PDF,read:async()=>read(),model:m.model,usage:usage().usage});
 assert.equal(r.ok,true);
 assert.deepEqual(m.calls[0].messages[0].attachments,PDF);
 assert.doesNotMatch(m.calls[0].messages[0].content,/Nachricht der Person/,'no note, none sent');
 assert.equal(r.draft,true);
 assert.ok(!r.proposals.some(p=>p.kind==='product.archive'));
 assert.equal(r.proposals.filter(p=>p.kind==='product.create').length,3);
 assert.match(r.answer,/Entwurf mit 6 Einträgen/,'without a sentence of the model: the fixed one');
});

test('budget: asked before the call; the daily budget, the monthly budget or a failed check refuse cleanly without a call',async()=>{
 for(const [allow,code] of [[async()=>'daily_budget_exhausted','daily_budget_exhausted'],[async()=>false,'budget_exhausted'],[async()=>{throw new Error('db')},'budget_check_failed']]){
  const m=fakeModel(()=>importCall(IMPORT));
  const u=usage(allow);
  const r=await i.importMenu({files:PHOTO,read:async()=>read(),model:m.model,usage:u.usage});
  assert.deepEqual(r,{ok:false,code});
  assert.equal(m.calls.length,0,'no model call');
  assert.equal(u.records.length,0);
 }
});

test('refused before reading or any call: no file, too many pages, a too long note',async()=>{
 const m=fakeModel(()=>importCall(IMPORT));
 let reads=0;
 const ask=o=>i.importMenu({read:async()=>{reads++;return read()},model:m.model,usage:usage().usage,...o});
 assert.deepEqual(await ask({files:[]}),{ok:false,code:'invalid_file'});
 assert.deepEqual(await ask({files:Array.from({length:i.MAX_IMPORT_PAGES+1},()=>PHOTO[0])}),{ok:false,code:'invalid_file'});
 assert.deepEqual(await ask({files:PHOTO,note:'x'.repeat(i.MAX_IMPORT_NOTE_LENGTH+1)}),{ok:false,code:'invalid_question'});
 assert.equal(reads,0);assert.equal(m.calls.length,0);
});

test('claim filter on everything the model writes back: answer, questions, unreadable items, names and descriptions',async()=>{
 const m=fakeModel(()=>({text:'Alles vegan und glutenfrei gelesen.',...importCall({menuText:'Pide 8,50\nFalafel 6,00 – frisch, vegan',
  unreadable:['Glutenfreies Brot: Preis unscharf','Suppe: Preis fehlt'],categories:[{name:'Grill',products:[
   {name:'Vegane Pide',priceEuro:8.5},{name:'Falafel',priceEuro:6,description:'frisch, vegan'}]}],
  questions:['Sind die Soßen laktosefrei?']})}));
 const r=await i.importMenu({files:PHOTO,read:async()=>read(),model:m.model,usage:usage().usage});
 assert.equal(r.ok,true);
 assert.doesNotMatch(r.answer,/vegan|glutenfrei/,'the model\'s sentence with a claim is replaced');
 assert.deepEqual(r.proposals.map(p=>p.payload.name),['Falafel'],'an invented diet word in a name drops the product');
 // Owner's word of 03.11.2026 (option a): only the claim word goes, the rest of the menu's description stays, named.
 assert.equal(r.proposals[0].payload.description,'frisch','the claim word is taken out of the description, the rest kept');
 assert.deepEqual(r.dropped,[{item:'Vegane Pide',reason:'claim'},{item:'Falafel',reason:'claim_removed',field:'description',removed:['vegan']}]);
 assert.ok(r.questions.includes('Nicht sicher lesbar: Suppe: Preis fehlt – bitte prüfen und mir den Eintrag als Text schreiben.'));
 assert.ok(!r.questions.some(q=>/glutenfrei|laktosefrei/i.test(q)),'no question carries a claim');
 assert.match(r.questions.at(-1),/Allergen- oder Gesundheitsangabe und wird nicht gezeigt/);
});

test('many unreadable items: six as questions and one line for the rest; at most 12 questions',async()=>{
 const q=i.importQuestions(Array.from({length:9},(_,n)=>`Produkt ${n+1}: Preis unscharf`),Array.from({length:10},(_,n)=>`Frage ${n+1}`),v=>v);
 assert.equal(q.length,12);
 assert.equal(q.filter(x=>x.startsWith('Nicht sicher lesbar')).length,6);
 assert.match(q[6],/^3 weitere Einträge waren nicht sicher lesbar/);
});

test('no menu in the file: no tool call, the model\'s sentence, nothing proposed; an answer cut off is a clean refusal',async()=>{
 const none=fakeModel(()=>({text:'Auf dem Foto ist keine Speisekarte zu sehen.'}));
 const r=await i.importMenu({files:PHOTO,read:async()=>read(),model:none.model,usage:usage().usage});
 assert.deepEqual({ok:r.ok,answer:r.answer,proposals:r.proposals,draft:r.draft,questions:r.questions},
  {ok:true,answer:'Auf dem Foto ist keine Speisekarte zu sehen.',proposals:[],draft:false,questions:[]});
 const {AgentModelError}=await load('model.ts');
 const u=usage();
 const cut=await i.importMenu({files:PHOTO,read:async()=>read(),usage:u.usage,model:{model:'fake:sonnet',async complete(){
  throw new AgentModelError('model_truncated',{inputTokens:5000,outputTokens:32000,model:'anthropic:claude-sonnet-5-5'})}}});
 assert.deepEqual(cut,{ok:false,code:'model_truncated'});
 assert.deepEqual(u.records,[{model:'anthropic:claude-sonnet-5-5',inputTokens:5000,outputTokens:32000,cacheWriteTokens:0,cacheReadTokens:0}],'a billed failure still counts against the budget');
});
