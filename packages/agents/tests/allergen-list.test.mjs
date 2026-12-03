// Usta in Sortiment: allergens from the restaurant's own list (src/allergenList.ts, src/sortiment.ts, migration
// 202611031501). Owner's word of 03.11.2026: "er soll allergene selber anlegen können. aber nur wenn wir sie ihm geben".
// The model only maps lines to products; the letters come from the line. Fake model; synthetic data; no network, no key.
// The products are the owner's 37 of the new menu (names and categories as in the owner's list); the ALLERGEN LIST BELOW
// IS MADE-UP TEST DATA, NOT REAL ALLERGEN INFORMATION about any of these products.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const a=await load('allergenList.ts');
const s=await load('sortiment.ts');

const OWNER_PRODUCTS=[
 ['Köfte im Brot',['Köfte Classic','Köfte Röstzwiebel','Köfte Chili Cheese','Köfte Crunch','Köfte Spezial']],
 ['Falafel im Brot',['Falafel Classic','Falafel Orient','Falafel Chili','Falafel Crunch','Falafel Spezial']],
 ['Spießbraten im Brot',['Spießbraten Classic','Spießbraten Röstzwiebel','Spießbraten BBQ','Spießbraten Cheese','Spießbraten Spezial']],
 ['Chicken im Brot',['Chicken Classic','Chicken Chili Cheese','Chicken BBQ','Chicken Crunch','Chicken Spezial']],
 ['Brötchen',['Köfte im Brötchen','Falafel im Brötchen','Spießbraten im Brötchen','Chicken Nuggets im Brötchen','Brötchen Spezial']],
 ['Pommesbrötchen',['Pommesbrötchen mit Fleisch','Pommesbrötchen ohne Fleisch','Pommesbrötchen Spezial']],
 ['Beilagen',['Pommes','Chicken Nuggets (6 Stück)','Krautsalat']],
 ['Soßen',['Knoblauchsoße','Joghurtsoße','Scharfe Soße','BBQ-Soße','Käsesoße','Honig-Senf-Soße']],
];
const cat=n=>`ca000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const pid=n=>`a1000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const PRODUCTS=OWNER_PRODUCTS.flatMap(([c,names],ci)=>names.map(name=>({name,category:ci+1,sauce:c==='Soßen'}))).map((p,i)=>({...p,id:pid(i+1)}));
const idOf=name=>PRODUCTS.find(p=>p.name===name).id;
const SAUCES=PRODUCTS.filter(p=>p.sauce).map(p=>p.id);
const read=(extra=[])=>({role:'owner',productCount:PRODUCTS.length+extra.length,
 categories:OWNER_PRODUCTS.map(([name],i)=>({id:cat(i+1),name,isActive:true})),
 products:[...PRODUCTS.map(p=>({id:p.id,name:p.name,categoryId:cat(p.category),priceCents:p.sauce?50:790,taxRate:7,description:null,
  isAvailable:!p.sauce,isSoldOut:false,isMenu:false,foodInfo:false,isOption:p.sauce})),...extra]});
// usta_allergen_read_v1: nothing declared yet; "Soße nach Wahl" with the six sauces at Köfte Classic and the nuggets.
const state=(declared={})=>({products:PRODUCTS.map(p=>({id:p.id,declaration:declared[p.name]?{allergens:declared[p.name],additives:[]}:null,
 options:['Köfte Classic','Chicken Nuggets (6 Stück)'].includes(p.name)?SAUCES:[]}))});

// MADE-UP TEST DATA – not real allergen information. 36 of the 37 products (Krautsalat is missing), the sauces with their
// own lines, "+ Soße nach Wahl", uncertain parts in brackets, a legend, a heading and an ingredient line.
const LIST=`TESTDATEN – erfundene Allergenliste, keine echten Angaben
Legende: A Gluten, B Krebstiere, C Eier, D Fisch, E Erdnüsse, F Soja, G Milch/Laktose, H Schalenfrüchte, I Sellerie, J Senf, K Sesam, L Sulfite, M Lupine, N Weichtiere
Köfte im Brot
Köfte Classic: A, C, I, J + Soße nach Wahl
Köfte Röstzwiebel: A, C, I, J
Köfte Chili Cheese: A, C, G, I, J
Köfte Crunch: A, C, I, J, L
Köfte Spezial: A, C, I, J + Soße nach Wahl
Falafel Classic: A, G, K
Falafel Orient: A, K (G, falls mit Joghurt)
Falafel Chili: A, K
Falafel Crunch: A, K, L
Falafel Spezial: A, K + Auswahl
Spießbraten Classic: A, I, J
Spießbraten Röstzwiebel: A, I, J, L
Spießbraten BBQ: A, I, J, L
Spießbraten Cheese: A, G, I, J
Spießbraten Spezial: A, I, J + Soße nach Wahl
Chicken Classic: A, C, F (G möglich)
Chicken Chili Cheese: A, C, F, G
Chicken BBQ: A, C, F, L
Chicken Crunch: A, C, F
Chicken Spezial: A, C, F + Soße nach Wahl
Köfte im Brötchen: A, C, I, J (K je nach Brötchen)
Falafel im Brötchen: A, K
Spießbraten im Brötchen: A, I, J
Chicken Nuggets im Brötchen: A, C, F
Brötchen Spezial: A + Auswahl
Pommesbrötchen mit Fleisch: A, C, I, J
Pommesbrötchen ohne Fleisch: A
Pommesbrötchen Spezial: A + Soße nach Wahl
Pommes: keine
Chicken Nuggets (6 Stück): A, C, F + Soße nach Wahl
Zutat Fladenbrot: A, K
Soßen:
Knoblauchsoße: C, G, J
Joghurtsoße: G
Scharfe Soße: J, L
BBQ-Soße: J, L
Käsesoße: G
Honig-Senf-Soße: C, J (L, falls mit Weißweinessig)`;
const lineOf=name=>LIST.split('\n').find(l=>l.startsWith(`${name}:`));
// The owner's legend A–N by meaning (the list's I is Sellerie, stored as celery; the shop shows it as L).
const OWNER={A:'gluten',B:'crustaceans',C:'eggs',D:'fish',E:'peanuts',F:'soy',G:'milk',H:'nuts',I:'celery',J:'mustard',K:'sesame',L:'sulphites',M:'lupin',N:'molluscs'};
const legendFor=letters=>Object.fromEntries([...letters].sort().map(l=>[l,OWNER[l]]));

function fakeModel(toolCalls,text='Ich habe deine Liste den Produkten zugeordnet.'){
 const calls=[];
 return {calls,model:{model:'fake:sortiment',async complete(input){calls.push(input);return {model:'fake:sortiment',inputTokens:10,outputTokens:5,text,toolCalls}}}};
}
const usage={async allow(){return true},async record(){}};
const ref=name=>`P${PRODUCTS.findIndex(p=>p.name===name)+1}`;
const entries=names=>names.map(n=>({product:ref(n),line:lineOf(n)}));
// The default A–N confirmed earlier in the conversation (the one-click answer), unless a test gives its own history.
const CONFIRMED=[{role:'user',content:'Ja, Standard-Legende'},{role:'assistant',content:'Gut.'}];
const ask=(question,input,{declared,history=CONFIRMED,readAllergens,extra}={})=>{
 const m=fakeModel([{id:'c1',name:'propose_allergens',input}]);
 return s.answerSortimentQuestion({question,history,read:async()=>read(extra),readAllergens:readAllergens??(async()=>state(declared)),model:m.model,usage}).then(r=>({r,m}));
};

test('a line is read without the model: letters, brackets, choice, "keine"; anything else becomes a question',()=>{
 const p=l=>{const r=a.parseAllergenLine(l);return r&&{letters:r.letters,uncertain:r.uncertain,none:r.none,choice:r.choice,problem:r.problem,unknown:r.unknown}};
 assert.deepEqual(p('Köfte Classic: A, C, I, J + Soße nach Wahl'),{letters:['A','C','I','J'],uncertain:[],none:false,choice:'Soße nach Wahl',problem:undefined,unknown:undefined});
 assert.deepEqual(p('Falafel Orient: A, K (G, falls mit Joghurt)').uncertain,[{letters:['G'],text:'(G, falls mit Joghurt)'}]);
 assert.deepEqual(p('Pommes: keine'),{letters:[],uncertain:[],none:true,choice:undefined,problem:undefined,unknown:undefined});
 assert.deepEqual(p('Falafel im Brot | Falafel Chili | A | K').letters,['A','K'],'a table row');
 assert.deepEqual(p('Spießbraten Classic\tA, I, J').letters,['A','I','J'],'a row copied from a spreadsheet');
 assert.deepEqual(p('- Ayran – G').letters,['G']);
 assert.deepEqual(p('Pide: A1, A2, G').letters,['A','G'],'sub-numbers count as their letter');
 assert.equal(p('Köfte: A, C, Sellerie').problem,'unclear','a word where a letter belongs');
 assert.equal(p('Baklava: A, G, H möglich').problem,'unclear','"möglich" outside brackets');
 assert.equal(p('Pide: a, c').problem,'unclear','small letters');
 assert.deepEqual([p('Pide: A, O').problem,p('Pide: A, O').unknown],['unknown_letter',['O']],'O is no letter of A–N');
 assert.equal(p('Köfte (scharf): A (mit Sellerie)').problem,'unclear','a bracket without letters that is no choice');
 assert.deepEqual(a.allergenLines('Legende: A Gluten, I Sellerie\nI = Sellerie\nKöfte Classic: A, I').map(l=>l.line),['Köfte Classic: A, I'],'legend lines are no list lines');
 for(const l of ['Köfte im Brot','Soßen:','I = Sellerie','Köfte Classic: Saftige Köfte mit Salat und Soße','TESTDATEN – erfundene Allergenliste, keine echten Angaben'])
  assert.equal(a.parseAllergenLine(l),null,`no allergen line: ${l}`);
 assert.deepEqual(a.tokensOf('Köfte: A, C (K möglich) + Soße'),['A','C','K'],'never a letter inside a word (Köfte, Soße)');
});

test('the owner\'s list (37 products, made-up letters): every line accounted for; the model only maps, omitted lines filled by exact name',async()=>{
 const names=PRODUCTS.map(p=>p.name).filter(n=>n!=='Krautsalat');
 // The model maps 30 of the 36 lines, points "Köfte im Brötchen" at Köfte Classic and invents a Krautsalat line.
 const mapped=[...entries(names.slice(0,30)).map(e=>e.line.startsWith('Köfte im Brötchen')?{...e,product:ref('Köfte Classic')}:e),{product:ref('Krautsalat'),line:'Krautsalat: keine'}];
 const {r,m}=await ask(LIST,{entries:mapped});
 assert.equal(r.ok,true);
 assert.ok(m.calls[0].tools.some(t=>t.name==='propose_allergens'),'the tool is offered');
 assert.match(m.calls[0].system,/A Gluten, B Krebstiere, C Eier, D Fisch, E Erdnüsse, F Soja, G Milch\/Laktose, H Schalenfrüchte, I Sellerie, J Senf, K Sesam, L Sulfite, M Lupine, N Weichtiere/);
 assert.match(m.calls[0].system,/nimmst Allergene nie aus deinem Wissen/);
 const allergens=r.proposals.filter(p=>p.kind==='product.allergens');
 assert.equal(allergens.length,36,'every product line of the list');
 const by=name=>allergens.find(p=>p.payload.productId===idOf(name))?.payload;
 assert.deepEqual(by('Köfte Classic'),{productId:idOf('Köfte Classic'),letters:['A','C','I','J'],uncertain:[],sourceLine:lineOf('Köfte Classic'),
  legend:{A:'gluten',C:'eggs',I:'celery',J:'mustard'},legendSource:LIST.split('\n')[1],choice:'Soße nach Wahl'},'the list\'s own legend (same as A–N) read by meaning');
 assert.deepEqual(by('Köfte im Brötchen').letters,['A','C','I','J'],'the exact name wins over the model\'s mapping');
 assert.deepEqual(by('Köfte im Brötchen').uncertain,[{letters:['K'],text:'(K je nach Brötchen)'}]);
 assert.deepEqual(by('Pommes'),{productId:idOf('Pommes'),letters:[],uncertain:[],sourceLine:'Pommes: keine',legend:{},legendSource:LIST.split('\n')[1],none:true});
 assert.deepEqual(by('Honig-Senf-Soße').uncertain,[{letters:['L'],text:'(L, falls mit Weißweinessig)'}],'a sauce gets its own line');
 assert.deepEqual(by('Käsesoße').letters,['G']);
 assert.equal(by('Krautsalat'),undefined,'an invented line is never taken');
 const rep=r.allergens;
 assert.equal(rep.lines.length,37,'36 product lines and the ingredient line');
 assert.deepEqual(rep.lines.filter(l=>l.status==='not_taken').map(l=>[l.line,l.reason]),[['Zutat Fladenbrot: A, K','no_product']]);
 assert.equal(rep.lines.filter(l=>l.uncertain).length,4);
 assert.deepEqual(rep.withoutLine,['Krautsalat'],'the product missing from the list is named');
 assert.deepEqual(rep.choicesWithoutLine,[],'every sauce of "Soße nach Wahl" has its line');
 const summary=a.allergenSummary(rep);
 assert.match(summary,/^36 von 37 Produkten übernommen – fehlend: 1\./);
 assert.match(summary,/„Zutat Fladenbrot: A, K“: kein passendes Produkt im Sortiment/);
 assert.match(summary,/4 Produkte haben eine unsichere Angabe in Klammern: bitte in der Karte entscheiden; „Alle annehmen“ lässt sie aus\./);
 assert.match(summary,/Noch ohne Allergenangaben und nicht in deiner Liste \(im Shop nicht bestellbar\): Krautsalat\./);
 assert.match(summary,/Angaben stammen aus der vom Betrieb gegebenen Liste; verbindlich sind die Spezifikationen der Lieferanten\./);
});

test('letters never come from the model: a mapping to a product whose name does not fit, a line not in the text, unclear lines',async()=>{
 const list='Köfte Classic: A, C, I, J\nBaklava: A, G, H möglich\nPide Spezial: A, O\nLinsensuppe: A, I';
 const {r}=await ask(list,{entries:[
  {product:ref('Köfte Classic'),line:'Köfte Classic: A, C, G, I, J'},
  {product:ref('Joghurtsoße'),line:'Linsensuppe: A, I'},
  {product:ref('Falafel Classic'),line:'Baklava: A, G, H möglich'},
 ]});
 assert.deepEqual(r.proposals.map(p=>[p.payload.productId,p.payload.letters]),[[idOf('Köfte Classic'),['A','C','I','J']]],'the line of the text, not the model\'s');
 assert.deepEqual(r.allergens.lines.map(l=>[l.line,l.status,l.reason??null]),[
  ['Köfte Classic: A, C, I, J','proposed',null],
  ['Baklava: A, G, H möglich','not_taken','name_mismatch'],
  ['Pide Spezial: A, O','not_taken','no_product'],
  ['Linsensuppe: A, I','not_taken','name_mismatch']]);
 const {r:r2}=await ask('Pide: A, O\nKöfte Classic: A, (C möglich',{entries:[]},{extra:[{id:pid(90),name:'Pide',categoryId:null,priceCents:900,taxRate:7,isAvailable:true,isSoldOut:false,isMenu:false,foodInfo:false}]});
 assert.deepEqual(r2.allergens.lines.map(l=>[l.reason,l.unknown]),[['unknown_letter',['O']],['unclear',undefined]]);
 assert.match(a.allergenSummary(r2.allergens),/„Pide: A, O“: Buchstabe O gibt es in A–N nicht/);
 assert.equal(r2.proposals.length,0);
});

test('letters are translated by meaning: the owner\'s A–N by default once confirmed (I = Sellerie, stored as celery, the shop\'s L); a list with its own legend is read with that legend',async()=>{
 const codes=p=>p.payload.letters.map(l=>p.payload.legend[l]);
 const {r}=await ask('Köfte Classic: A, C, I, J',{entries:[]});
 assert.deepEqual(r.proposals.map(p=>[p.payload.letters,codes(p),p.payload.legendSource]),[[['A','C','I','J'],['gluten','eggs','celery','mustard'],undefined]],
  'Gluten, Eier, Sellerie, Senf');
 assert.deepEqual(r.proposals[0].payload.legend,legendFor('ACIJ'));
 assert.deepEqual(['gluten','eggs','celery','mustard'].map(c=>a.ALLERGENS[c].shop),['A','C','L','M'],'the shop shows Sellerie as L, never as I');
 assert.match(a.allergenSummary(r.allergens),/Gelesen mit Standard-Legende A–N: A = Gluten, B = Krebstiere, C = Eier, D = Fisch, E = Erdnüsse, F = Soja, G = Milch\/Laktose, H = Schalenfrüchte, I = Sellerie, J = Senf, K = Sesam, L = Sulfite, M = Lupine, N = Weichtiere; .*der Shop zeigt seine eigenen Buchstaben \(z\. B\. Sellerie als L\)/);
 // The shop's letters as the person's own legend: L is Sellerie, M Senf, R Weichtiere.
 const own='Legende: A Gluten, C Eier, L Sellerie, M Senf, R Weichtiere\nKöfte Classic: A, C, L, M\nPommes: R';
 const {r:r2}=await ask(own,{entries:[]});
 assert.deepEqual(r2.proposals.map(p=>[p.payload.letters,codes(p)]),[[['A','C','L','M'],['gluten','eggs','celery','mustard']],[['R'],['molluscs']]]);
 assert.equal(r2.proposals[0].payload.legendSource,'Legende: A Gluten, C Eier, L Sellerie, M Senf, R Weichtiere');
 assert.match(a.allergenSummary(r2.allergens),/Gelesen mit deiner Legende: A = Gluten \(A\), C = Eier \(C\), L = Sellerie \(L\), M = Senf \(M\), R = Weichtiere \(R\)\./);
 // A letter the legend does not name: a question for that line.
 const {r:r3}=await ask('Legende:\nL = Sellerie\nA = Gluten\nKöfte Classic: A, L\nPommes: A, K',{entries:[]});
 assert.deepEqual(r3.proposals.map(p=>[codes(p),p.payload.legendSource]),[[['gluten','celery'],'L = Sellerie\nA = Gluten']]);
 assert.deepEqual(r3.allergens.lines.map(l=>[l.reason??null,l.unknown]),[[null,undefined],['unknown_letter',['K']]]);
 assert.match(a.allergenSummary(r3.allergens),/Buchstabe K steht nicht in deiner Legende/);
 // A legend of the person's shop letters with an "O" and a product whose name ends in an allergen word.
 const {r:r4}=await ask('Legende: A Gluten, C Eier, L Sellerie, M Senf, O Sulfite\nKöfte Classic: A, C, O',{entries:[]});
 assert.deepEqual(r4.proposals.map(p=>codes(p)),[['gluten','eggs','sulphites']]);
});

test('the default A–N: asked once with "Ja, Standard-Legende" before anything is proposed; the confirmation lets the list through',async()=>{
 const codes=p=>p.payload.letters.map(l=>p.payload.legend[l]);
 const list='Köfte Classic: A, C, I, J\nPommes: keine';
 const {r}=await ask(list,{entries:[]},{history:[]});
 assert.equal(r.ok,true);
 assert.deepEqual(r.proposals,[],'nothing proposed before the person confirmed the legend');
 assert.equal(r.allergens.confirmDefault,true);
 const summary=a.allergenSummary(r.allergens);
 assert.match(summary,/^Ich lese die Buchstaben nach der Standard-Legende A–N: A = Gluten, B = Krebstiere, .*I = Sellerie, J = Senf, K = Sesam, L = Sulfite, M = Lupine, N = Weichtiere\. Stimmt das\?/);
 assert.match(summary,/tippe auf „Ja, Standard-Legende“/);
 assert.equal(a.DEFAULT_LEGEND_REPLY,'Ja, Standard-Legende');
 const {r:r2}=await ask(a.DEFAULT_LEGEND_REPLY,{entries:[{product:ref('Köfte Classic'),line:'Köfte Classic: A, C, I, J'},{product:ref('Pommes'),line:'Pommes: keine'}]},
  {history:[{role:'user',content:list},{role:'assistant',content:summary}]});
 assert.deepEqual(r2.proposals.map(p=>[codes(p),p.payload.legendSource]),[[['gluten','eggs','celery','mustard'],undefined],[[],undefined]]);
 assert.match(a.allergenSummary(r2.allergens),/^2 von 2 Produkten übernommen – vollständig\.\nGelesen mit Standard-Legende A–N: A = Gluten,/);
 // The next part of the list in the same conversation: still confirmed.
 const {r:r3}=await ask('Falafel Classic: A, G, K',{entries:[]},{history:[{role:'user',content:list},{role:'assistant',content:summary},{role:'user',content:a.DEFAULT_LEGEND_REPLY},{role:'assistant',content:'Erledigt.'}]});
 assert.deepEqual(r3.proposals.map(p=>codes(p)),[['gluten','milk','sesame']]);
});

test('an explicit legend only (a block under "Legende"), the newest wins; outside a block every line is a list line',async()=>{
 const codes=p=>p.payload.letters.map(l=>p.payload.legend[l]);
 const allergenProposals=r=>r.proposals.filter(p=>p.kind==='product.allergens');
 // Name first under "Legende", the shop's letters: L is Sellerie, M Senf – never Sulfite and Lupine of A–N.
 const {r}=await ask('Legende:\nGluten (A)\nEier (C)\nSellerie (L)\nSenf (M)\n\nKöfte Classic: A, C, L, M',{entries:[]},{history:[]});
 assert.deepEqual(allergenProposals(r).map(p=>[p.payload.letters,codes(p)]),[[['A','C','L','M'],['gluten','eggs','celery','mustard']]]);
 assert.equal(r.proposals[0].payload.legendSource,'Gluten (A)\nEier (C)\nSellerie (L)\nSenf (M)');
 assert.deepEqual(r.allergens.lines.map(l=>l.line),['Köfte Classic: A, C, L, M'],'a legend line is never a product line');
 for(const [l,letter,code] of [['A = Gluten','A','gluten'],['I: Sellerie','I','celery'],['A\tGluten','A','gluten'],['Sellerie = L','L','celery'],
  ['L | Sellerie','L','celery'],['| Sellerie | L |','L','celery'],['Sellerie (L)','L','celery'],['G Milch/Laktose','G','milk'],['C Eier und Eiererzeugnisse','C','eggs']])
  assert.deepEqual(a.legendEntries(l),[{letter,code}],l);
 for(const l of ['Köfte Classic: A, C','Fischbrötchen: D','Pommes | keine','Sesam Bagel | A | K'])
  assert.deepEqual(a.legendEntries(l),[],`no legend: ${l}`);
 // Outside a block "Senf: J" is the sauce Senf, read with the confirmed A–N; the list goes through whole.
 const senf={id:pid(93),name:'Senf',categoryId:cat(8),priceCents:50,taxRate:7,isAvailable:false,isSoldOut:false,isMenu:false,foodInfo:false,isOption:true};
 const {r:r1}=await ask('Senf: J\nKöfte Classic: A, C, I, J',{entries:[]},{extra:[senf]});
 assert.deepEqual(allergenProposals(r1).map(p=>[p.payload.productId,codes(p)]),[[pid(93),['mustard']],[idOf('Köfte Classic'),['gluten','eggs','celery','mustard']]]);
 // The answer the report asks for ("Für die Auswahl … fehlt eine Zeile: „Senf“"): "Senf: J" alone is the sauce, read with
 // the confirmed A–N, and the legend of the next lines stays A–N.
 const {r:r1s}=await ask('Senf: J',{entries:[]},{extra:[senf]});
 assert.deepEqual(allergenProposals(r1s).map(p=>[p.payload.productId,codes(p),p.payload.legendSource]),[[pid(93),['mustard'],undefined]]);
 const {r:r1n}=await ask('Köfte Classic: A, C, I, J',{entries:[]},{extra:[senf],history:[...CONFIRMED,{role:'user',content:'Senf: J'},{role:'assistant',content:'Erledigt.'}]});
 assert.deepEqual(allergenProposals(r1n).map(p=>codes(p)),[['gluten','eggs','celery','mustard']]);
 // Under a legend heading a line naming a product of the catalog is that product's line and ends the block.
 const {r:r1h}=await ask('Legende: A Gluten, C Eier, I Sellerie, J Senf\nSenf: J\nKöfte Classic: A, J',{entries:[]},{extra:[senf],history:[]});
 assert.deepEqual(allergenProposals(r1h).map(p=>[p.payload.productId,codes(p),p.payload.legendSource]),
  [[pid(93),['mustard'],'Legende: A Gluten, C Eier, I Sellerie, J Senf'],[idOf('Köfte Classic'),['gluten','mustard'],'Legende: A Gluten, C Eier, I Sellerie, J Senf']]);
 // Letter first under the heading with ":", tab, pipe or dash: legend lines, also after a confirmed default.
 const colon='Legende:\nA: Gluten\nC: Eier\nL: Sellerie\nM: Senf';
 const {r:r1k}=await ask(`${colon}\nKöfte Classic: A, C, L, M`,{entries:[]});
 assert.deepEqual(allergenProposals(r1k).map(p=>[codes(p),p.payload.legendSource]),[[['gluten','eggs','celery','mustard'],'A: Gluten\nC: Eier\nL: Sellerie\nM: Senf']]);
 assert.deepEqual(r1k.allergens.lines.map(l=>l.line),['Köfte Classic: A, C, L, M'],'the legend lines are no list lines');
 for(const legend of ['Legende:\nA\tGluten\nC\tEier\nL\tSellerie\nM\tSenf','Legende:\nA | Gluten\nC | Eier\nL | Sellerie\nM | Senf','Legende:\nA – Gluten\nC – Eier\nL – Sellerie\nM – Senf','Kennzeichnung:\nGluten (A)\nEier (C)\nSellerie = L\nSenf | M']){
  const {r:x}=await ask(`${legend}\nKöfte Classic: A, C, L, M`,{entries:[]},{history:[]});
  assert.deepEqual(allergenProposals(x).map(p=>codes(p)),[['gluten','eggs','celery','mustard']],legend);
 }
 // Legend lines without a heading next to a list are no legend: the default is asked for, nothing proposed.
 const {r:r1b}=await ask('Gluten (A)\nSellerie (L)\nKöfte Classic: A, L',{entries:[]},{history:[]});
 assert.deepEqual([allergenProposals(r1b).length,r1b.allergens.confirmDefault],[0,true]);
 // Legend lines alone without a heading are no legend: the default is asked for.
 const {r:r1c}=await ask('Köfte Classic: A, C, L, M',{entries:[]},{history:[{role:'user',content:'A = Gluten\nC = Eier\nL = Sellerie\nM = Senf'},{role:'assistant',content:'Danke.'}]});
 assert.deepEqual([allergenProposals(r1c).length,r1c.allergens.confirmDefault],[0,true]);
 // A legend under its heading in an earlier message, the list later.
 const {r:r2}=await ask('Köfte Classic: A, C, L, M\nPommes: keine',{entries:[]},{history:[{role:'user',content:'Legende:\nA = Gluten\nC = Eier\nL = Sellerie\nM = Senf'},{role:'assistant',content:'Danke.'}]});
 assert.deepEqual(allergenProposals(r2).map(p=>codes(p)),[['gluten','eggs','celery','mustard'],[]]);
 assert.equal(r2.proposals[0].payload.legendSource,'A = Gluten\nC = Eier\nL = Sellerie\nM = Senf','the earlier legend lines go along verbatim');
 assert.match(a.allergenSummary(r2.allergens),/Gelesen mit deiner Legende: A = Gluten \(A\), C = Eier \(C\), L = Sellerie \(L\), M = Senf \(M\)\./);
 // A line in a legend block that cannot be read for sure: a question, nothing proposed, no fallback to A–N.
 const unclear='Legende:\nA = Gluten\nL = Sellerie und Senf\nKöfte Classic: A, C, L';
 const {r:r3}=await ask(unclear,{entries:[{product:ref('Köfte Classic'),line:'Köfte Classic: A, C, L'}]});
 assert.equal(r3.ok,true);
 assert.deepEqual(allergenProposals(r3),[]);
 assert.deepEqual(r3.allergens.legendQuestion,['L = Sellerie und Senf']);
 const summary=a.allergenSummary(r3.allergens);
 assert.match(summary,/^Welche Buchstaben bedeuten was\? .*„L = Sellerie und Senf“/);
 assert.match(summary,/Bis du die Legende bestätigst, lege ich keine Allergene an\./);
 assert.match(summary,/Vorschlag: die Standard-Legende A–N \(A = Gluten, .*N = Weichtiere\)\. Passt sie, tippe auf „Ja, Standard-Legende“/);
 // A letter named twice with different allergens in one legend: a question.
 const {r:r4}=await ask('Legende: L Sellerie, L Sulfite\nKöfte Classic: A, C, L',{entries:[]});
 assert.deepEqual([allergenProposals(r4).length,r4.allergens.legendQuestion],[0,['Legende: L Sellerie, L Sulfite']]);
 // The unclear legend answered by an explicit legend, then the next part of the list: the newest legend wins.
 const history=[{role:'user',content:unclear},{role:'assistant',content:summary},{role:'user',content:'Legende: A Gluten, C Eier, L Sellerie'},{role:'assistant',content:'Erledigt.'}];
 const {r:r5}=await ask('Pommes: A\nChicken Spezial: A, C',{entries:[]},{history});
 assert.deepEqual(allergenProposals(r5).map(p=>[codes(p),p.payload.legendSource]),[[['gluten'],'Legende: A Gluten, C Eier, L Sellerie'],[['gluten','eggs'],'Legende: A Gluten, C Eier, L Sellerie']]);
 const {r:r6}=await ask('Legende: A Gluten, C Eier, L Sellerie',{entries:[{product:ref('Köfte Classic'),line:'Köfte Classic: A, C, L'}]},{history:history.slice(0,2)});
 assert.deepEqual(allergenProposals(r6).map(p=>codes(p)),[['gluten','eggs','celery']],'the answer is read for the earlier list');
 // A plain product line with an allergen word in its name is no legend, also right under a legend.
 const {r:r7}=await ask('Legende: A Gluten, C Eier, I Sellerie, J Senf, G Milch\nToast mit Ei: A, C, G möglich\nKöfte Classic: A, C, I, J',{entries:[]});
 assert.equal(r7.allergens.legendQuestion,undefined);
 assert.deepEqual(allergenProposals(r7).map(p=>codes(p)),[['gluten','eggs','celery','mustard']]);
});

test('already declared: unchanged; a sauce of "Soße nach Wahl" without a line is asked for; a menu and an archived product are not declared',async()=>{
 const list='Köfte Classic: A, C, I, J + Soße nach Wahl\nKnoblauchsoße: C, G, J\nKöfte Menü: A\nAlte Pide: A';
 const extra=[{id:pid(91),name:'Köfte Menü',categoryId:null,priceCents:1290,taxRate:7,isAvailable:true,isSoldOut:false,isMenu:true,foodInfo:false},
  {id:pid(92),name:'Alte Pide',categoryId:null,priceCents:900,taxRate:7,isAvailable:false,isSoldOut:true,isMenu:false,foodInfo:false,isArchived:true}];
 const {r}=await ask(list,{entries:[]},{declared:{'Knoblauchsoße':['eggs','milk','mustard'],'Joghurtsoße':['milk']},extra});
 assert.deepEqual(r.allergens.lines.map(l=>[l.status,l.reason??null]),[['proposed',null],['unchanged',null],['not_taken','menu_product'],['not_taken','product_archived']]);
 assert.deepEqual(r.allergens.choicesWithoutLine,[{product:'Köfte Classic',options:['Scharfe Soße','BBQ-Soße','Käsesoße','Honig-Senf-Soße']}],
  'the sauces without information and without a line');
 const summary=a.allergenSummary(r.allergens);
 assert.match(summary,/^2 von 4 Produkten übernommen – fehlend: 2\./);
 assert.match(summary,/1 Produkt hat diese Angaben schon\./);
 assert.match(summary,/Für die Auswahl bei „Köfte Classic“ fehlt eine Zeile: „Scharfe Soße“, „BBQ-Soße“, „Käsesoße“, „Honig-Senf-Soße“\. Bitte nenne ihre Allergene\./);
 // The read failed: no "schon erfasst", no choices; products without information by the catalog's flag.
 const {r:r2}=await ask(list,{entries:[]},{readAllergens:async()=>{throw new Error('down')},extra});
 assert.deepEqual(r2.allergens.lines.map(l=>l.status),['proposed','proposed','not_taken','not_taken']);
 assert.deepEqual(r2.allergens.choicesWithoutLine,[]);
});

test('the list of an earlier message ("leg sie an"), and a list in parts: each part reports its own lines',async()=>{
 const part1=LIST.split('\n').slice(0,20).join('\n');
 const {r}=await ask('Bitte jetzt anlegen.',{entries:[]},{history:[{role:'user',content:part1},{role:'assistant',content:'Soll ich die Allergene anlegen?'}]});
 assert.equal(r.allergens.lines.length,17,'the lines of the earlier message');
 assert.ok(r.allergens.lines.every(l=>l.status==='proposed'));
 assert.match(a.allergenSummary(r.allergens),/^17 von 17 Produkten übernommen – vollständig\./);
 assert.equal(a.listTextOf('Köfte Classic: A',['Pommes: keine']),'Köfte Classic: A');
});

test('without propose_allergens nothing about allergens happens; an open allergen proposal goes along as one line',async()=>{
 const m=fakeModel([]);
 const r=await s.answerSortimentQuestion({question:'Köfte Classic: A, C',read:async()=>({...read(),openProposals:[{id:'x',kind:'product.allergens',targetId:idOf('Pommes'),payload:{}}]}),
  readAllergens:async()=>{throw new Error('must not be read')},model:m.model,usage});
 assert.equal(r.ok,true);assert.equal(r.allergens,undefined);assert.deepEqual(r.proposals,[]);
 assert.match(m.calls[0].messages.at(-1).content,/„Pommes“: Allergene aus der Liste/);
});
