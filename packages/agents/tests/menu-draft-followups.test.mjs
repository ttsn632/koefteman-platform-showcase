// Follow-ups to the live watch of the owner's menu import of 03.11.2026 (table -> complete draft -> one click ->
// complete products): src/catalogText.ts (withoutClaims, inText), src/menuDraft.ts, src/sortiment.ts.
// * C2, owner's word (option a): "nur das Wort weglassen, Rest übernehmen, dem Nutzer melden" – a description the person
//   wrote keeps everything but its claim word (vegetarisch, vegan …), named as claim_removed; one the model made up
//   with a claim is still left out whole.
// * C1: a long table keeps every row's description, even when the model leaves them all out (it may: the system takes
//   the description column itself); "&" and "und" count as the same.
// * C3: the menu stays in the conversation: 6 turns go along, and the menu of an earlier draft (pinned) goes along
//   before them, so "nimm auch die Beschreibungen" after several follow-ups still finds the table.
// * C6: the answer carries its counts (stats) for the Worker's log line.
// Fake model; synthetic data; no network, no key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const s=await load('sortiment.ts');
const c=await load('catalogText.ts');
const d=await load('menuDraft.ts');

const uuid=(prefix,i)=>`${prefix}000000-0000-4000-8000-${String(i).padStart(12,'0')}`;
// 37 rows as in the owner's table: dishes, side dishes and sauces, each with its own description; two of them say
// "vegetarisch" / "vegan" (written by the owner).
const NAMES=['Köfte','Spießbraten','Falafel','Chicken','Sucuk','Halloumi','Hähnchen'].flatMap(m=>['Classic','Spezial','Chili Cheese','Crunch'].map(v=>`${m} ${v}`)).slice(0,28);
const ROWS=[...NAMES.map((name,i)=>({category:'Im Brot',name,description:`${name} mit Salat, Tomate und Zwiebel`,kv:140+i*5})),
 ...[['Beilagen','Pommes','Frisch frittiert, vegan',60],['Beilagen','Krautsalat','Hausgemacht',30],['Beilagen','Halloumi-Sticks','Fünf Sticks mit Dip',110],
  ['Soßen','Joghurtsoße','Mit Knoblauch und Minze',10],['Soßen','Knoblauchsoße','Cremig',10],['Soßen','Scharfe Soße','Mit Chili',20],
  ['Soßen','BBQ-Soße','Rauchig',20],['Soßen','Honig-Senf-Soße','Süß und scharf',20],['Soßen','Käsesoße','Cheddar',30]].map(([category,name,description,kv])=>({category,name,description,kv}))];
ROWS[2].description='Falafel, Salat, Tomate, Hummus – vegetarisch';
const comma=v=>(v/100).toFixed(2).replace('.',',');
const TABLE=['Hier meine Karte, bitte alles anlegen:','Kategorie | Produkt | Erklärung für den Kunden | KV',...ROWS.map(r=>`${r.category} | ${r.name} | ${r.description} | ${comma(r.kv)} €`)].join('\n');

const draftOf=(rows,each)=>{const categories=[];for(const r of rows){let x=categories.find(k=>k.name===r.category);if(!x)categories.push(x={name:r.category,products:[]});x.products.push(each(r))}return {categories}};
const draftCall=(input,id='tu_1')=>({id,name:'propose_menu_draft',input});
function fakeModel(...answers){
 const calls=[];
 return {calls,model:{model:'fake:sortiment',async complete(input){calls.push(structuredClone(input));
  const a=answers[Math.min(calls.length,answers.length)-1];
  return {model:'fake:sortiment',inputTokens:100,outputTokens:20,text:'',toolCalls:[],replay:[{type:'tool_use'}],...(typeof a==='function'?a(input):a)}}}};
}
const usage=()=>({async allow(){return true},async record(){}});
const empty=()=>({role:'owner',productCount:0,optionGroups:[],categories:[],products:[]});
const basis=()=>({priceFactor:3,priceFeePercent:7,costs:[]});
const ask=(model,options={})=>s.answerSortimentQuestion({question:TABLE,costBasis:'net',read:async()=>empty(),readPriceBasis:async()=>basis(),model:model.model,usage:usage(),...options});

test('withoutClaims: only "vegetarisch"/"vegan" goes (with its qualifier), everything else the person wrote stays as written',()=>{
 const cases=[
  ['Falafel, vegetarisch','Falafel',['vegetarisch']],
  ['Falafel, Salat, Tomate, Hummus – vegetarisch','Falafel, Salat, Tomate, Hummus',['vegetarisch']],
  ['Vegetarischer Teller mit Falafel und Hummus','Teller mit Falafel und Hummus',['Vegetarischer']],
  ['Veganes Eis mit Früchten','Eis mit Früchten',['Veganes']],
  ['Bowl mit Reis, vegetarisch/vegan','Bowl mit Reis',['vegetarisch','vegan']],
  ['Falafel mit Hummus. Alle Zutaten sind vegan.','Falafel mit Hummus. Alle Zutaten sind.',['vegan']],
  ['Fladenbrot mit Spinat, Feta und Zwiebeln, vegetarisch. Dazu Salat.','Fladenbrot mit Spinat, Feta und Zwiebeln. Dazu Salat.',['vegetarisch']],
  ['Falafel mit Hummus. Vegan. Dazu Salat.','Falafel mit Hummus. Dazu Salat.',['Vegan']],
  ['Nicht vegan','',['Nicht vegan']],
  ['Pide, 100 % vegan','Pide',['100 % vegan']],
  ['Falafel, vegan. Mit Salat und Soße.','Falafel. Mit Salat und Soße.',['vegan']],
  ['Pide mit Hack bzw. mit Spinat, vegan','Pide mit Hack bzw. mit Spinat',['vegan']],
  ['Mit Knoblauchsoße, vegetarisch','Mit Knoblauchsoße',['vegetarisch']],
  ['Pommes, vegan und glutenfrei','Pommes, glutenfrei',['vegan']],
  ['vegan','',['vegan']],
  // Stored as written: recipe facts, free-from wording, allergen words and other claims are no surgery.
  ...['Hot Dog ohne Senf','Kaffee ohne Milch','Salat mit Thunfisch ohne Ei und Zwiebeln','Burger ohne Senf und Gurken','Teig ohne Gluten und Zucker',
   'Enthält Gluten und Laktose','Salat ohne Gluten und Laktose','Pide, gluten- und laktosefrei','Köfte im Brot (halal) mit Salat','Cola ohne Zusatzstoffe',
   'Gesunde Bowl mit Bio-Gemüse','Köfte, Salat, Tomate, Zwiebel, Joghurtsoße'].map(t=>[t,t,[]]),
 ];
 for(const [given,text,removed] of cases){
  const r=c.withoutClaims(given);
  assert.deepEqual(r,{text,removed},given);
  assert.ok(!c.DESCRIPTION_CLAIM.test(r.text),`no claim left: ${given}`);
 }
 assert.ok(c.inText('Köfte mit Röstzwiebeln & Käsesoße','Köfte | Röstzwiebeln und Käsesoße | 2,10'),'joiners do not count');
 assert.ok(!c.inText('Köfte mit Pilzen','Köfte mit Röstzwiebeln'),'other words still do');
});

// What is stored and offered for a description the person wrote: withoutClaims, then the allergen hint on it.
const offered=given=>{ const kept=c.withoutClaims(given).text; return {text:kept,hint:kept?c.allergenHint(given,kept):undefined}; };

test('allergen information in a description is never cut by itself: the full text stays, the person may take it without the marked part',()=>{
 // Content lists of bundles and menus: no hint, nothing cut.
 for(const given of ['Kindermenü: enthält Nuggets, Pommes und Milchshake','Fischmenü – enthält Fischfilet, Pommes und Remoulade','Enthält Senfsoße',
  'Familienbox – enthält 4 Döner, 2 Pommes und 4 Getränke','Menü: enthält Burger, Pommes und Cola','Enthält 2 Köfte, Reis und Salat',
  'Tiramisu (enthält Alkohol) mit Kakao','Menü enthält ein Ei']){
  assert.deepEqual(offered(given),{text:given,hint:undefined},given);
 }
 // A hint (an allergen named as a whole word): the text stays whole; short only where the part can be cut cleanly.
 for(const [given,text,hint] of [
  ['Frühstück: enthält 2 Eier, Brot und Kaffee','Frühstück: enthält 2 Eier, Brot und Kaffee',{short:'Frühstück'}],
  ['Döner mit Soße. Enthält: Gluten, Sesam.','Döner mit Soße. Enthält: Gluten, Sesam.',{short:'Döner mit Soße.'}],
  ['Döner mit Soße. Enthält Laktose.','Döner mit Soße. Enthält Laktose.',{short:'Döner mit Soße.'}],
  ['Döner. Allergene: A, G, K.','Döner. Allergene: A, G, K.',{short:'Döner.'}],
  ['Döner mit Soße, enthält Sesam. Dazu Salat.','Döner mit Soße, enthält Sesam. Dazu Salat.',{short:'Döner mit Soße. Dazu Salat.'}],
  ['Pide mit Käse. Kann Spuren von Nüssen enthalten.','Pide mit Käse. Kann Spuren von Nüssen enthalten.',{short:'Pide mit Käse.'}],
  ['Tiramisu (enthält Ei und Milch) mit Kakao','Tiramisu (enthält Ei und Milch) mit Kakao',{short:'Tiramisu mit Kakao'}],
  ['Döner mit Soße. Enthält Sesam (geröstet) und Senf. Dazu Salat.','Döner mit Soße. Enthält Sesam (geröstet) und Senf. Dazu Salat.',{short:'Döner mit Soße. Dazu Salat.'}],
  ['Döner mit Soße. Enthält: Sesam u. Senf.','Döner mit Soße. Enthält: Sesam u. Senf.',{short:'Döner mit Soße.'}],
  // Not cut cleanly (nothing left, an open bracket, two clauses): only "So übernehmen".
  ['Enthält Gluten (Weizen), Sesam.','Enthält Gluten (Weizen), Sesam.',{}],
  ['Burger (Allergene: Senf, Ei), dazu Pommes (enthält Sellerie)','Burger (Allergene: Senf, Ei), dazu Pommes (enthält Sellerie)',{}],
  ['Enthält Sesam','Enthält Sesam',{}],
  ['Döner (enthält Sesam','Döner (enthält Sesam',{}],
  ['Döner mit Soße. Enthält Sesam. Kann Spuren von Senf enthalten.','Döner mit Soße. Enthält Sesam. Kann Spuren von Senf enthalten.',{}]]){
  const r=offered(given);
  assert.deepEqual(r,{text,hint},given);
  assert.doesNotMatch(r.hint.short??'',/^\)|\(\s*$|\), /,`no dangling fragment: ${given}`);
 }
});

test('a draft row and a single proposal keep the full description and carry the choice; the product stays',async()=>{
 const menu='Döner 7,50 – Döner mit Soße. Enthält Sesam.\nFrühstück 6,90 – Frühstück: enthält 2 Eier, Brot und Kaffee\nFamilienbox 29,90 – Familienbox – enthält 4 Döner, 2 Pommes und 4 Getränke';
 const r=d.menuDraftFrom({categories:[{name:'Teller',products:[
  {name:'Döner',priceEuro:7.5,taxRate:7,description:'Döner mit Soße. Enthält Sesam.'},
  {name:'Frühstück',priceEuro:6.9,taxRate:7,description:'Frühstück: enthält 2 Eier, Brot und Kaffee'},
  {name:'Familienbox',priceEuro:29.9,taxRate:7,description:'Familienbox – enthält 4 Döner, 2 Pommes und 4 Getränke'}]}]},s.buildSortimentContext(empty()),v=>v,menu);
 const created=r.proposals.filter(p=>p.kind==='product.create');
 assert.deepEqual(created.map(p=>[p.payload.name,p.payload.description,p.payload.allergenHint]),[
  ['Döner','Döner mit Soße. Enthält Sesam.',{short:'Döner mit Soße.'}],
  ['Frühstück','Frühstück: enthält 2 Eier, Brot und Kaffee',{short:'Frühstück'}],
  ['Familienbox','Familienbox – enthält 4 Döner, 2 Pommes und 4 Getränke',undefined]]);
 assert.deepEqual(r.dropped,[],'nothing is cut or reported as removed');
 const m=fakeModel({text:'Vorbereitet.',toolCalls:[
  {name:'propose_product',input:{name:'Lahmacun',priceEuro:4,taxRate:7,description:'Dünner Teig mit Hack. Enthält Sesam.'}}]});
 const one=await s.answerSortimentQuestion({question:'Neu: Lahmacun 4 € – Dünner Teig mit Hack. Enthält Sesam.',read:async()=>empty(),model:m.model,usage:usage()});
 assert.equal(one.ok,true);
 assert.deepEqual(one.proposals.map(p=>[p.payload.name,p.payload.description,p.payload.allergenHint]),[['Lahmacun','Dünner Teig mit Hack. Enthält Sesam.',{short:'Dünner Teig mit Hack.'}]]);
 assert.deepEqual(one.dropped,[]);
});

test('an owner-written "vegetarisch" in a description: only the word is removed, the rest kept, and the person is told',async()=>{
 // A menu as text: the model copies the description, claim word and all; the draft keeps the rest.
 const menu='Falafel Teller 9,50 – Falafel, Salat, Hummus, vegetarisch\nKöfte Teller 12,90 – Köfte mit Röstzwiebeln und Käsesoße';
 const r=d.menuDraftFrom({categories:[{name:'Teller',products:[
  {name:'Falafel Teller',priceEuro:9.5,taxRate:7,description:'Falafel, Salat, Hummus, vegetarisch'},
  {name:'Köfte Teller',priceEuro:12.9,taxRate:7,description:'Köfte mit Röstzwiebeln & Käsesoße'}]}]},s.buildSortimentContext(empty()),v=>v,menu);
 const created=r.proposals.filter(p=>p.kind==='product.create');
 assert.equal(created[0].payload.description,'Falafel, Salat, Hummus','the claim word is taken out');
 assert.equal(created[1].payload.description,'Köfte mit Röstzwiebeln & Käsesoße','"&" for "und" is still the person\'s text');
 assert.deepEqual(r.dropped,[{item:'Falafel Teller',reason:'claim_removed',field:'description',removed:['vegetarisch']}]);
 // A single product the person describes herself; the claim the model makes up is still left out whole.
 const m=fakeModel({text:'Vorbereitet.',toolCalls:[
  {name:'propose_product',input:{name:'Linsensuppe',priceEuro:5.5,taxRate:7,description:'Rote Linsen mit Zitrone, vegan'}},
  {name:'propose_product',input:{name:'Ayran',priceEuro:2.5,taxRate:7,description:'Gesund und erfrischend'}}]});
 const one=await s.answerSortimentQuestion({question:'Neu: Linsensuppe 5,50 € – Rote Linsen mit Zitrone, vegan. Und Ayran 2,50 €.',read:async()=>empty(),model:m.model,usage:usage()});
 assert.equal(one.ok,true);
 assert.equal(one.proposals.find(p=>p.payload.name==='Linsensuppe').payload.description,'Rote Linsen mit Zitrone');
 assert.equal(one.proposals.find(p=>p.payload.name==='Ayran').payload.description,undefined);
 assert.deepEqual(one.dropped,[{item:'Linsensuppe',reason:'claim_removed',field:'description',removed:['vegan']},{item:'Ayran',reason:'claim',field:'description'}]);
});

test('a 37-row table keeps all 37 descriptions, even when the model leaves every description out',async()=>{
 const m=fakeModel({text:'Entwurf vorbereitet.',toolCalls:[draftCall(draftOf(ROWS,r=>({name:r.name,costEuro:r.kv/100,taxRate:7})))]});
 const r=await ask(m);
 assert.equal(r.ok,true);
 const created=r.proposals.filter(p=>p.kind==='product.create');
 assert.equal(created.length,37);
 assert.equal(created.filter(p=>p.payload.description).length,37,'every row keeps its description');
 assert.equal(created.find(p=>p.payload.name==='Köfte Classic').payload.description,'Köfte Classic mit Salat, Tomate und Zwiebel');
 assert.equal(created.find(p=>p.payload.name==='Köfte Chili Cheese').payload.description,'Falafel, Salat, Tomate, Hummus','owner-written "vegetarisch" removed, rest kept');
 assert.equal(created.find(p=>p.payload.name==='Pommes').payload.description,'Frisch frittiert');
 assert.deepEqual(r.dropped.filter(x=>x.field==='description'),[
  {item:'Köfte Chili Cheese',reason:'claim_removed',field:'description',removed:['vegetarisch']},
  {item:'Pommes',reason:'claim_removed',field:'description',removed:['vegan']}],'nothing else is left out');
 assert.deepEqual(r.coverage,{rows:37,taken:37,missing:[]});
 assert.ok(created.every(p=>p.payload.costCents>0),'the EK of every row is kept');
 // The model hears that the description column is taken over by the system (it need not copy 37 descriptions).
 assert.match(m.calls[0].messages.at(-1).content,/Die Beschreibung jeder Zeile übernimmt das System selbst aus der Tabelle/);
 assert.deepEqual(r.stats,{parts:1,outputTokens:20,truncated:false,pinned:false,earlierTable:false});
});

// After "Alle annehmen": the 37 products exist, without descriptions (as in the live watch, before this fix).
const KATS=[{id:uuid('1c',1),name:'Im Brot',isActive:true},{id:uuid('1c',2),name:'Beilagen',isActive:true},{id:uuid('1c',3),name:'Soßen',isActive:true}];
const PRICED=ROWS.map((r,i)=>({...r,price:500+i*10}));
const PRICE_TABLE=['Kategorie | Produkt | Beschreibung | Preis',...PRICED.map(r=>`${r.category} | ${r.name} | ${r.description} | ${comma(r.price)} €`)].join('\n');
const accepted=()=>({role:'owner',productCount:37,optionGroups:[],categories:KATS,products:PRICED.map((r,i)=>({id:uuid('1d',i+1),name:r.name,
 categoryId:KATS.find(k=>k.name===r.category).id,priceCents:r.price,taxRate:7,description:null,isAvailable:true,isSoldOut:false,isMenu:false,foodInfo:false,isArchived:false,isOption:false}))});
const followUps=[{role:'user',content:'Du hast die Soßen vergessen'},{role:'assistant',content:'Die Soßen sind jetzt im Entwurf.'},
 {role:'user',content:'Und die MwSt. ist überall 7 %'},{role:'assistant',content:'Passt, überall 7 %.'},
 {role:'user',content:'Danke, ich nehme alles an'},{role:'assistant',content:'Gern.'}];
const askFollowUp=(m,extra={})=>s.answerSortimentQuestion({question:'Nimm auch die Beschreibungen',history:followUps,read:async()=>accepted(),model:m.model,usage:usage(),...extra});
const namesOnly=()=>({text:'Ich ergänze die Beschreibungen.',toolCalls:[draftCall(draftOf(PRICED,r=>({name:r.name})))]});

test('"nimm auch die Beschreibungen" after 4+ turns still finds the table: the pinned menu goes along and fills the descriptions',async()=>{
 const m=fakeModel(namesOnly);
 const r=await askFollowUp(m,{pinned:PRICE_TABLE});
 assert.equal(r.ok,true);
 // The model sees the menu before the turns (an earlier turn with a short answer), and all 6 turns.
 const sent=m.calls[0].messages;
 assert.equal(sent.length,9,'pinned turn + its answer + 6 turns + the question');
 assert.equal(sent[0].role,'user');assert.match(sent[0].content,/Kategorie \| Produkt \| Beschreibung \| Preis/);
 assert.equal(sent[1].role,'assistant');
 assert.match(sent.at(-1).content,/Die Tabelle der Person \(37 Zeilen\) steht in einer früheren Nachricht/);
 const updates=r.proposals.filter(p=>p.kind==='product.update');
 assert.equal(updates.length,37,'every existing product is completed, none created twice');
 assert.ok(!r.proposals.some(p=>p.kind==='product.create'));
 assert.deepEqual(updates[0].payload.changes,{description:'Köfte Classic mit Salat, Tomate und Zwiebel'},'only the description changes (price as in the table)');
 assert.equal(updates.find(p=>p.payload.productId===uuid('1d',3)).payload.changes.description,'Falafel, Salat, Tomate, Hummus');
 assert.equal(r.coverage,undefined,'a follow-up has no "N von M" line');
 assert.doesNotMatch(r.answer,/Zeilen übernommen/);
 assert.deepEqual(r.stats,{parts:1,outputTokens:20,truncated:false,pinned:true,earlierTable:true});
 // Without the pinned menu, the table is gone and nothing is found (the behaviour of the live watch).
 const gone=await askFollowUp(fakeModel(namesOnly));
 assert.equal(gone.proposals.length,0,'no table, no description');
});

test('6 turns go along: a table in the first of them is still read; a pinned copy of a turn already sent is not sent twice',async()=>{
 const history=[{role:'user',content:PRICE_TABLE},{role:'assistant',content:'Entwurf vorbereitet.'},...followUps.slice(2),];
 const m=fakeModel(namesOnly);
 const r=await askFollowUp(m,{history,pinned:PRICE_TABLE});
 assert.equal(r.ok,true);
 assert.equal(m.calls[0].messages.length,history.length+1,'the table goes once, as its own turn');
 assert.equal(r.proposals.filter(p=>p.kind==='product.update'&&p.payload.changes.description).length,37);
 assert.equal(r.stats.pinned,false);assert.equal(r.stats.earlierTable,true);
 assert.equal(s.SORTIMENT_HISTORY_TURNS,6);
});

test('a table of an earlier message gives way to a price the current message states for its row',async()=>{
 const m=fakeModel({text:'Geändert.',toolCalls:[draftCall({categories:[{name:'Beilagen',products:[{name:'Pommes',priceEuro:4.2},{name:'Krautsalat'}]}]})]});
 const r=await s.answerSortimentQuestion({question:'Pommes kosten jetzt 4,20 €, und nimm den Krautsalat mit Beschreibung',history:followUps,pinned:PRICE_TABLE,
  read:async()=>accepted(),model:m.model,usage:usage()});
 assert.equal(r.ok,true);
 const change=name=>r.proposals.find(p=>p.kind==='product.update'&&p.payload.productId===accepted().products.find(x=>x.name===name).id)?.payload.changes;
 assert.deepEqual(change('Pommes'),{priceCents:420,description:'Frisch frittiert'},'the new price wins; the description still from the row');
 assert.deepEqual(change('Krautsalat'),{description:'Hausgemacht'});
});

test('with the pinned table, the model\'s description wins only when it is word for word in the current message, else the row\'s',async()=>{
 const pinned=PRICE_TABLE.replace('Köfte Classic | Köfte Classic mit Salat, Tomate und Zwiebel','Köfte Classic | Köfte mit Reis und Salat');
 const withDescriptions=(described)=>({text:'Ich ergänze die Beschreibungen.',toolCalls:[draftCall(draftOf(PRICED,r=>({name:r.name,...(described[r.name]?{description:described[r.name]}:{})})))]});
 const id=name=>accepted().products.find(x=>x.name===name).id;
 const change=(r,name)=>r.proposals.find(p=>p.kind==='product.update'&&p.payload.productId===id(name))?.payload.changes;
 const r=await askFollowUp(fakeModel(withDescriptions({'Köfte Classic':'Köfte mit Reis & frischem Salat','Krautsalat':'Vegan'})),{pinned});
 assert.equal(r.ok,true);
 assert.deepEqual(change(r,'Köfte Classic'),{description:'Köfte mit Reis und Salat'},'not in the current message: the row\'s description is kept');
 assert.deepEqual(change(r,'Krautsalat'),{description:'Hausgemacht'},'a claim-only model description: the row\'s');
 assert.ok(!r.dropped.some(x=>['Köfte Classic','Krautsalat'].includes(x.item)),'nothing dropped for them');
 const own=await s.answerSortimentQuestion({question:'Köfte Classic bitte als „Köfte mit Reis & frischem Salat“ beschreiben',history:followUps,pinned,
  read:async()=>accepted(),model:fakeModel(withDescriptions({'Köfte Classic':'Köfte mit Reis & frischem Salat'})).model,usage:usage()});
 assert.equal(change(own,'Köfte Classic').description,'Köfte mit Reis & frischem Salat','in the current message: the person\'s new description wins');
});
