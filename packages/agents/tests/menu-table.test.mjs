// A menu as a table (src/menuTable.ts, src/menuDraft.ts, src/sortiment.ts), the owner's case of 03.11.2026: a table
// "Kategorie | Produkt | Erklärung für den Kunden | KV" (KV = net purchase price) whose last rows (side dishes, sauces
// with KV 0,10–1,10 €) came back as "Preis offen". Every row with a KV is priced, tiny amounts too; a large draft comes in
// parts and is merged into one; a cut-off answer is asked again in parts; rows still missing are named plainly above the
// answer ("N von M Zeilen übernommen – fehlend: …"). Fake model; synthetic data; no network, no key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const s=await load('sortiment.ts');
const t=await load('menuTable.ts');
const d=await load('menuDraft.ts');
const f=await load('priceFormula.ts');
const {createAnthropicAgentModel}=await load('anthropic.ts');

// 40 rows: 31 dishes (KV 1,40–2,30 €), then 3 side dishes and 6 sauces with small KV, as in the owner's table.
const MAINS=['Köfte','Spießbraten','Falafel','Chicken','Sucuk','Halloumi','Hähnchen','Lamm'].flatMap((m,i)=>
 ['Classic','Spezial','Chili Cheese','Crunch'].map((v,j)=>({category:`${m} im Brot`,name:`${m} ${v}`,kv:140+i*10+j*5}))).slice(0,31);
const SIDES=[['Beilagen','Pommes',60],['Beilagen','Chicken Nuggets (6 Stück)',110],['Beilagen','Krautsalat',30],
 ['Soßen','Joghurtsoße',10],['Soßen','Knoblauchsoße',10],['Soßen','Scharfe Soße',20],['Soßen','BBQ-Soße',20],['Soßen','Honig-Senf-Soße',20],['Soßen','Käsesoße',30]]
 .map(([category,name,kv])=>({category,name,kv}));
const ROWS=[...MAINS,...SIDES];
const comma=c=>(c/100).toFixed(2).replace('.',',');
const TABLE=['Hier meine Karte mit KV, bitte alles anlegen:','Kategorie | Produkt | Erklärung für den Kunden | KV',
 ...ROWS.map(r=>`${r.category} | ${r.name} | Lecker mit Salat | ${comma(r.kv)} €`)].join('\n');
const product=(r,extra={})=>({name:r.name,costEuro:r.kv/100,taxRate:7,...extra});
const draftOf=(rows,extra={},each=r=>product(r))=>{
 const categories=[];
 for(const r of rows){let c=categories.find(x=>x.name===r.category);if(!c)categories.push(c={name:r.category,products:[]});c.products.push(each(r))}
 return {categories,...extra};
};
const draftCall=(input,id='tu_1')=>({id,name:'propose_menu_draft',input});

const read=()=>({role:'owner',productCount:0,optionGroups:[],categories:[],products:[]});
const basis=()=>({priceFactor:3,priceFeePercent:7,costs:[]});
function fakeModel(...answers){
 const calls=[];
 return {calls,model:{model:'fake:sortiment',async complete(input){calls.push(structuredClone(input));
  const a=answers[Math.min(calls.length,answers.length)-1];
  return {model:'fake:sortiment',inputTokens:100,outputTokens:20,text:'',toolCalls:[],replay:[{type:'tool_use'}],...(typeof a==='function'?a(input):a)}}}};
}
function meter(allowed=()=>true){const records=[];let asked=0;return {records,get asked(){return asked},usage:{async allow(){return allowed(++asked)},async record(r){records.push(r)}}}}
// costBasis 'net': the EKs as net, as an earlier answer of the chat knew it (costBasis.ts); unchanged behaviour.
const ask=(model,usage=meter(),question=TABLE)=>s.answerSortimentQuestion({question,costBasis:'net',read:async()=>read(),readPriceBasis:async()=>basis(),model:model.model,usage:usage.usage});
const creates=r=>r.proposals.filter(p=>p.kind==='product.create');
const priceOf=(r,name)=>creates(r).find(p=>p.payload.name===name)?.payload.priceCents;

test('the column KV (and Kosten, EK, Einkauf, Einkaufspreis, Wareneinsatz, any case) is the net purchase price of its row',()=>{
 for(const h of ['KV','kv','Kosten','EK','ek netto','EK-Preis','Einkauf','Einkaufspreis','EINKAUFSPREIS (netto)','Wareneinsatz','KV in €','Kosten €'])assert.equal(t.headerColumn(h),'cost',h);
 for(const h of ['Preis','VK','Verkaufspreis','Preis €','Brutto'])assert.equal(t.headerColumn(h),'price',h);
 assert.equal(t.headerColumn('Produkt'),'name');assert.equal(t.headerColumn('Kategorie'),'category');
 for(const h of ['Erklärung für den Kunden','Beschreibung','Info'])assert.equal(t.headerColumn(h),'description',h);
 assert.equal(t.headerColumn('Allergene'),'other');
 const table=t.menuTableIn(TABLE);
 assert.equal(table.rows.length,40);
 assert.deepEqual(table.rows.at(-6),{name:'Joghurtsoße',category:'Soßen',costCents:10,description:'Lecker mit Salat'});
 assert.deepEqual(table.rows[0],{name:'Köfte Classic',category:'Köfte im Brot',costCents:140,description:'Lecker mit Salat'});
 // The same table pasted from Excel (tabs), as Markdown, or as CSV; a merged category cell; "2,-"; a range is no amount.
 const same=sep=>t.menuTableIn(['Kategorie','Produkt','KV'].join(sep)+'\n'+['Soßen','Joghurtsoße','0,1'].join(sep)+'\n'+['','Käsesoße','0,30 €'].join(sep)+'\n'+['','Pommes','2,-'].join(sep));
 const want={rows:[{name:'Joghurtsoße',category:'Soßen',costCents:10},{name:'Käsesoße',category:'Soßen',costCents:30},{name:'Pommes',category:'Soßen',costCents:200}]};
 for(const sep of ['\t',' | ',';'])assert.deepEqual(same(sep),want,JSON.stringify(sep));
 assert.deepEqual(t.menuTableIn('| Produkt | EK |\n|---|---|\n| Ayran | 0,60 |\n| Cola | 0,55 |'),{rows:[{name:'Ayran',costCents:60},{name:'Cola',costCents:55}]});
 assert.deepEqual(t.menuTableIn('Produkt | KV\nSoßen\nJoghurtsoße | 0,10-0,30\nKäsesoße | 0,30'),{rows:[{name:'Joghurtsoße',category:'Soßen'},{name:'Käsesoße',category:'Soßen',costCents:30}]});
 assert.equal(t.menuTableIn('Köfte Classic EK 2,10\nPommes EK 0,60'),null,'a list without a header is no table');
 assert.equal(t.menuTableIn('Was kostet Ayran | Cola?'),null);
});

test('tiny EK is priced by the formula, rounded up to ,00 / ,50 / ,90 like any price: no floor, never "Preis offen"',()=>{
 // 0,10 € × 3 = 0,30 € + 7 % = 0,32 € + 7 % MwSt. = 0,34 € → 0,50 €
 assert.deepEqual([10,20,30,60,110].map(c=>f.suggestPrice(c,7).priceCents),[50,90,150,250,390]);
 assert.equal(f.suggestPrice(10,7).line,'EK 0,10 € + 7 % MwSt. = 0,11 € × 3 = 0,33 € + 7 % = 0,35 € → 0,50 €');
 assert.equal(f.suggestPrice(1,7).priceCents,50,'even 0,01 € is a price');
 assert.deepEqual([0,4,34,50,51,90,91,96].map(f.roundNice),[0,50,50,50,90,90,100,100]);
});

test('a 40-row table with KV: one draft with 40 priced products, the small EK of sides and sauces too; nothing to report',async()=>{
 const model=fakeModel({text:'Hier ist der Entwurf.',toolCalls:[draftCall(draftOf(ROWS))]});
 const r=await ask(model);
 assert.equal(r.ok,true);
 assert.equal(model.calls.length,1);
 assert.equal(creates(r).length,40);
 assert.deepEqual(r.open,[]);
 for(const row of ROWS)assert.equal(priceOf(r,row.name),f.suggestPrice(row.kv,7).priceCents,row.name);
 assert.deepEqual(SIDES.map(x=>priceOf(r,x.name)),[250,390,150,50,50,90,90,90,150]);
 assert.deepEqual(r.coverage,{rows:40,taken:40,missing:[]});
 assert.equal(r.answer,'Hier ist der Entwurf.');
 // The model hears the row count and that KV is the purchase price; the system prompt names the cost columns.
 const user=model.calls[0].messages.at(-1).content;
 assert.match(user,/Tabelle mit 40 Zeilen/);assert.match(user,/KV, EK, Kosten oder Einkauf ist der Einkaufspreis \(costEuro genau wie in der Spalte, mit taxRate; ob brutto oder netto, klärt das System\)/);
 assert.match(s.SORTIMENT_SYSTEM_PROMPT,/EK, KV, Kosten, Einkauf, Einkaufspreis/);
 assert.match(s.SORTIMENT_SYSTEM_PROMPT,/auch Beilagen, Soßen und Extras mit eigener Zeile/);
});

test('the incident: the last 9 rows without costEuro (or with the KV as a price) still get their price from their own row',async()=>{
 const last9=new Set(SIDES.map(x=>x.name));
 const model=fakeModel({text:'Entwurf.',toolCalls:[draftCall(draftOf(ROWS,{},r=>!last9.has(r.name)?product(r)
  : r.name==='Pommes'?{name:r.name,priceEuro:0.6,taxRate:7}:{name:r.name,taxRate:7}))]});
 const r=await ask(model);
 assert.equal(model.calls.length,1,'nothing missing, nothing asked again');
 assert.equal(creates(r).length,40);
 assert.deepEqual(r.open,[]);
 assert.deepEqual(SIDES.map(x=>priceOf(r,x.name)),[250,390,150,50,50,90,90,90,150]);
 assert.equal(creates(r).find(p=>p.payload.name==='Pommes').calculation,'EK 0,60 € + 7 % MwSt. = 0,64 € × 3 = 1,92 € + 7 % = 2,05 € → 2,50 €','the KV read as a price is the EK');
 assert.ok(!/Zeilen übernommen/.test(r.answer));
});

test('rows the draft left out are asked for once more (tool result by id) and merged into the same draft',async()=>{
 const model=fakeModel({text:'Teil eins.',toolCalls:[draftCall(draftOf(MAINS))]},
  input=>{
   const results=input.messages.at(-1).toolResults;
   assert.equal(results.length,1);assert.equal(results[0].id,'tu_1');
   assert.match(results[0].content,/fehlen im Entwurf noch 9 Zeilen: „Pommes“, „Chicken Nuggets \(6 Stück\)“/);
   assert.equal(input.messages.at(-2).role,'assistant');
   return {text:'Jetzt vollständig.',toolCalls:[draftCall(draftOf(SIDES),'tu_2')]};
  });
 const usage=meter();
 const r=await ask(model,usage);
 assert.equal(model.calls.length,2);
 assert.equal(usage.records.length,2,'each call metered');assert.equal(usage.asked,2,'each call within the budget');
 assert.equal(creates(r).length,40);
 assert.equal(r.proposals.filter(p=>p.kind==='category.create').length,10,'one draft, each category once');
 assert.deepEqual(r.coverage,{rows:40,taken:40,missing:[]});
 assert.equal(r.answer,'Jetzt vollständig.');
});

test('still missing after asking again: Usta says it first, "31 von 40 Zeilen übernommen – fehlend: …"',async()=>{
 const model=fakeModel({text:'Hier ist der Entwurf.',toolCalls:[draftCall(draftOf(MAINS))]},{text:'Die Beilagen lasse ich weg.'});
 const r=await ask(model);
 assert.equal(model.calls.length,2);
 assert.equal(creates(r).length,31);
 assert.equal(r.coverage.taken,31);assert.equal(r.coverage.missing.length,9);
 assert.ok(r.answer.startsWith('31 von 40 Zeilen übernommen – fehlend: „Pommes“, „Chicken Nuggets (6 Stück)“, „Krautsalat“, „Joghurtsoße“'),r.answer);
 assert.ok(r.answer.endsWith('\n\nDie Beilagen lasse ich weg.'));
});

test('VAT left out for the sauces: asked again; still open, they are named as "Preis offen" in the line',async()=>{
 const sauces=new Set(SIDES.filter(x=>x.category==='Soßen').map(x=>x.name));
 const noTax=r=>sauces.has(r.name)?{name:r.name,costEuro:r.kv/100}:product(r);
 const model=fakeModel({toolCalls:[draftCall(draftOf(ROWS,{},noTax))]},input=>{
  assert.match(input.messages.at(-1).toolResults[0].content,/noch 6 Zeilen: „Joghurtsoße“/);
  return {text:'Bei den Soßen weiß ich die MwSt. nicht.'};
 });
 const r=await ask(model);
 assert.equal(creates(r).length,34);
 assert.deepEqual(r.open.map(o=>o.reason),Array(6).fill('tax_needed'));
 assert.ok(r.answer.startsWith('34 von 40 Zeilen übernommen – fehlend: „Joghurtsoße“ (Preis offen), „Knoblauchsoße“ (Preis offen)'),r.answer);
});

test('a cut-off answer (max_tokens) is asked again in parts; the parts (continues) are merged into one draft',async()=>{
 const model=fakeModel({truncated:true,text:'Hier ist der Entwurf',outputTokens:16000},
  input=>{
   const user=input.messages.at(-1);
   assert.equal(input.messages.length,1,'no replay of a cut-off answer: the question again');
   assert.match(user.content,/Frage: Hier meine Karte/);assert.match(user.content,/abgeschnitten.*in Teilen mit je höchstens 40 Produkten/s);
   return {text:'Teil 1.',toolCalls:[draftCall(draftOf(ROWS.slice(0,20),{continues:true}),'p1')]};
  },
  input=>{
   assert.match(input.messages.at(-1).toolResults[0].content,/Teil übernommen \(20 Einträge im Entwurf\)/);
   return {text:'Teil 2, fertig.',toolCalls:[draftCall(draftOf(ROWS.slice(20)),'p2')]};
  });
 const usage=meter();
 const r=await ask(model,usage);
 assert.equal(model.calls.length,3);
 assert.ok(model.calls.every(c=>c.allowTruncated===true&&c.maxTokens===s.SORTIMENT_MAX_TOKENS));
 assert.deepEqual(usage.records.map(x=>x.outputTokens),[16000,20,20],'the cut-off call is billed too');
 assert.equal(creates(r).length,40);
 assert.deepEqual(r.coverage,{rows:40,taken:40,missing:[]});
 assert.equal(r.answer,'Teil 2, fertig.');
});

test('cut off again and again: the parts so far are kept and the line names the rest; nothing at all: model_truncated',async()=>{
 const partial=fakeModel({text:'Teil 1.',toolCalls:[draftCall(draftOf(ROWS.slice(0,30),{continues:true}))]},{truncated:true});
 const r=await ask(partial);
 assert.equal(partial.calls.length,s.MAX_DRAFT_PARTS);
 assert.equal(creates(r).length,30);
 assert.match(r.answer,/^30 von 40 Zeilen übernommen – fehlend: „Lamm Chili Cheese“, „Pommes“/);
 const none=fakeModel({truncated:true,text:'abgeschn'});
 assert.deepEqual(await ask(none),{ok:false,code:'model_truncated'});
 assert.equal(none.calls.length,s.MAX_DRAFT_PARTS);
});

test('the budget used up before a later part: the first part stays, the rest is named',async()=>{
 const model=fakeModel({text:'Entwurf.',toolCalls:[draftCall(draftOf(MAINS))]});
 const r=await ask(model,meter(n=>n===1));
 assert.equal(model.calls.length,1);
 assert.match(r.answer,/^31 von 40 Zeilen übernommen/);
});

test('two drafts in one answer (parts) are one draft; a product a later part repeats is taken once, not "doppelt"',async()=>{
 const menu='Köfte Classic 7,50\nPommes 2,50\nAyran 1,90';
 const model=fakeModel({text:'ok',toolCalls:[
  draftCall({categories:[{name:'Brot',products:[{name:'Köfte Classic',priceEuro:7.5,taxRate:7}]}],continues:false},'a'),
  draftCall({categories:[{name:'Brot',products:[{name:'Köfte Classic',priceEuro:7.5,taxRate:7}]},{name:'Beilagen',products:[{name:'Pommes',priceEuro:2.5,taxRate:7}]}]},'b')]});
 const r=await ask(model,meter(),menu);
 assert.equal(model.calls.length,1,'no table, no continues: no further call');
 assert.deepEqual(r.proposals.map(p=>[p.kind,p.payload.name]),[['category.create','Brot'],['category.create','Beilagen'],['product.create','Köfte Classic'],['product.create','Pommes']]);
 assert.deepEqual(r.dropped,[]);
 assert.equal(r.coverage,undefined,'no table: no count');
});

test('a table but no draft (a question about it): no count, no further call',async()=>{
 const model=fakeModel({text:'Die Tabelle hat 40 Produkte.'});
 const r=await ask(model);
 assert.equal(model.calls.length,1);
 assert.equal(r.coverage,undefined);assert.equal(r.answer,'Die Tabelle hat 40 Produkte.');
});

test('provider: max_tokens with allowTruncated comes back truncated, the cut tool call left out and no replay',async()=>{
 const json=body=>new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}});
 const m=createAnthropicAgentModel({provider:'anthropic',apiKey:'test-key',model:'claude-haiku-5-5'},{fetch:async()=>json({id:'m',type:'message',role:'assistant',model:'claude-haiku-5-5',
  content:[{type:'text',text:'Teil 1.'},{type:'tool_use',id:'a',name:'propose_menu_draft',input:{categories:[]}},{type:'tool_use',id:'b',name:'propose_menu_draft',input:{}}],
  stop_reason:'max_tokens',usage:{input_tokens:10,output_tokens:16000}})});
 const input={system:'S',messages:[{role:'user',content:'Karte'}],tools:[],maxTokens:16000};
 const r=await m.complete({...input,allowTruncated:true});
 assert.deepEqual(r,{text:'Teil 1.',toolCalls:[{id:'a',name:'propose_menu_draft',input:{categories:[]}}],truncated:true,cut:'propose_menu_draft',model:'anthropic:claude-haiku-5-5',inputTokens:10,outputTokens:16000,cacheWriteTokens:0,cacheReadTokens:0},'billed with the cache tokens (#177)');
 await assert.rejects(m.complete(input),e=>e.code==='model_truncated'&&e.outputTokens===16000);
});

test('the table again for existing products: each is completed (description word for word, EK) by a change, none created twice',async()=>{
 // The catalog after the first draft: every product of the table exists with its formula price, no description, no cost.
 const cats=[...new Set(ROWS.map(r=>r.category))].map((name,i)=>({id:`1c000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`,name,isActive:true}));
 const products=ROWS.map((r,i)=>({id:`1d000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`,name:r.name,categoryId:cats.find(c=>c.name===r.category).id,
  priceCents:f.suggestPrice(r.kv,7).priceCents,taxRate:7,description:null,isAvailable:true,isSoldOut:false,isMenu:false,foodInfo:false,isArchived:false,isOption:false}));
 const described=ROWS.map(r=>`${r.category} | ${r.name} | ${r.name} nach Art des Hauses | ${comma(r.kv)}`);
 const question=['Kategorie | Produkt | Erklärung für den Kunden | KV',...described].join('\n');
 // The model leaves every description out: the row's description is taken word for word.
 const model=fakeModel({text:'Ergänzt.',toolCalls:[draftCall(draftOf(ROWS))]});
 const r=await s.answerSortimentQuestion({question,costBasis:'net',read:async()=>({role:'owner',productCount:40,optionGroups:[],categories:cats,products}),
  readPriceBasis:async()=>basis(),model:model.model,usage:meter().usage});
 assert.equal(model.calls.length,1);
 assert.equal(creates(r).length,0,'nothing created twice');
 const updates=r.proposals.filter(p=>p.kind==='product.update');
 assert.equal(updates.length,40);
 for(const [i,row] of ROWS.entries())assert.deepEqual(updates.find(u=>u.payload.productId===products[i].id).payload.changes,
  {description:`${row.name} nach Art des Hauses`,costCents:row.kv},row.name);
 assert.deepEqual(r.coverage,{rows:40,taken:40,missing:[]});
 // A product already complete (same EK as its purchase price, same description) is not proposed again.
 const done=s.buildSortimentContext({role:'owner',productCount:1,optionGroups:[],categories:cats,products:[{...products[0],description:`${ROWS[0].name} nach Art des Hauses`}]},
  {priceFactor:3,priceFeePercent:7,costs:[{productId:products[0].id,costNetCents:ROWS[0].kv,source:'purchase'}]});
 const again=s.proposalsOfAnswer([draftCall(draftOf([ROWS[0]]))],done,v=>v,question,t.menuTableIn(question));
 assert.deepEqual(again.proposals,[]);assert.deepEqual(again.entries,[ROWS[0].name]);
});

test('two products of the same name in the catalog: never guessed, asked',()=>{
 const cats=[{id:'1c000000-0000-4000-8000-000000000001',name:'Soßen',isActive:true}];
 const p=(n,name)=>({id:`1d000000-0000-4000-8000-00000000000${n}`,name,categoryId:cats[0].id,priceCents:50,taxRate:7,description:null,isAvailable:true,
  isSoldOut:false,isMenu:false,foodInfo:false,isArchived:false,isOption:false});
 const ctx=s.buildSortimentContext({role:'owner',productCount:2,optionGroups:[],categories:cats,products:[p(1,'Knoblauchsoße'),p(2,'knoblauchsoße')]},basis());
 const said='Kategorie | Produkt | KV\nSoßen | Knoblauchsoße | 0,10\nSoßen | Joghurtsoße | 0,10';
 const r=s.proposalsOfAnswer([draftCall({categories:[{name:'Soßen',products:[{name:'Knoblauchsoße',costEuro:0.1,taxRate:7},{name:'Joghurtsoße',costEuro:0.1,taxRate:7}]}]})],
  ctx,v=>v,said,t.menuTableIn(said));
 assert.deepEqual(r.proposals.map(x=>x.kind),['product.create']);
 assert.ok(r.questions.some(q=>q.startsWith('„Knoblauchsoße“ gibt es mehrmals im Sortiment')),r.questions.join('|'));
});

test('no table, the draft still unfinished when the parts run out: said plainly above the answer',async()=>{
 const part=n=>({text:`Teil ${n}.`,toolCalls:[draftCall({categories:[{name:'Brot',products:[{name:`Köfte ${n}`,priceEuro:7.5,taxRate:7}]}],continues:true},`p${n}`)]});
 const model=fakeModel(part(1),part(2),part(3),part(4));
 const r=await ask(model,meter(),'Köfte 1 7,50\nKöfte 2 7,50\nKöfte 3 7,50\nKöfte 4 7,50\nKöfte 5 7,50');
 assert.equal(model.calls.length,s.MAX_DRAFT_PARTS);
 assert.equal(creates(r).length,4);
 assert.ok(r.answer.startsWith('Der Entwurf ist unvollständig'),r.answer);
 const done=await ask(fakeModel({text:'Fertig.',toolCalls:[draftCall({categories:[{name:'Brot',products:[{name:'Köfte 1',priceEuro:7.5,taxRate:7}]}]})]}),meter(),'Köfte 1 7,50');
 assert.equal(done.answer,'Fertig.');
});

test('under a "|" table only lines with "|" are rows: a note with ";" is neither a row nor asked for',()=>{
 const said='Kategorie | Produkt | KV\nSoßen | Joghurtsoße | 0,10\nHinweis: Preise gerundet; Soßen extra\nSoßen | Käsesoße | 0,30';
 assert.deepEqual(t.menuTableIn(said),{rows:[{name:'Joghurtsoße',category:'Soßen',costCents:10},{name:'Käsesoße',category:'Soßen',costCents:30}]});
 // A CSV table keeps a "|" inside a cell.
 assert.deepEqual(t.menuTableIn('Produkt;EK\nAyran | groß;0,60\nCola;0,55'),{rows:[{name:'Ayran | groß',costCents:60},{name:'Cola',costCents:55}]});
});

test('asked again, a later part replaces the product left "Preis offen" (no VAT) in its place: priced, counted, once',async()=>{
 const sauces=new Set(SIDES.filter(x=>x.category==='Soßen').map(x=>x.name));
 const noTax=r=>sauces.has(r.name)?{name:r.name,costEuro:r.kv/100}:product(r);
 const model=fakeModel({toolCalls:[draftCall(draftOf(ROWS,{},noTax))]},input=>{
  assert.match(input.messages.at(-1).toolResults[0].content,/noch 6 Zeilen: „Joghurtsoße“/);
  return {text:'Mit 7 % MwSt.',toolCalls:[draftCall(draftOf(SIDES.filter(x=>sauces.has(x.name))),'tu_2')]};
 });
 const r=await ask(model);
 assert.equal(model.calls.length,2);
 assert.equal(creates(r).length,40);
 assert.deepEqual(r.open,[]);
 assert.deepEqual(r.coverage,{rows:40,taken:40,missing:[]});
 assert.equal(priceOf(r,'Joghurtsoße'),50);
 assert.equal(r.answer,'Mit 7 % MwSt.');
});

test('a name written with other spaces or punctuation is its row; sent again in a later part it is still one product',async()=>{
 const said='Produkt | KV\nCola 0,33l | 0,55\nAyran | 0,60';
 const table=t.menuTableIn(said);
 assert.equal(t.tableRowOf(table,'cola 0,33 l')?.name,'Cola 0,33l');
 const ctx=s.buildSortimentContext(read(),basis());
 const cola=n=>({categories:[{name:'Getränke',products:[{name:n,costEuro:0.55,taxRate:19}]}]});
 const r=s.proposalsOfAnswer([draftCall({...cola('Cola 0,33 l'),continues:true},'a'),draftCall({categories:[{name:'Getränke',products:[{name:'Cola 0,33l',costEuro:0.55,taxRate:19},{name:'Ayran',costEuro:0.6,taxRate:7}]}]},'b')],
  ctx,v=>v,said,table);
 assert.deepEqual(creates(r).map(p=>p.payload.name),['Cola 0,33l','Ayran']);
 assert.deepEqual(d.tableCoverage(table,r.entries,r.open),{rows:2,taken:2,missing:[]});
});

test('a cut-off answer without a table or a draft stays model_truncated; a cut-off draft without a table is asked again',async()=>{
 const plain=fakeModel({truncated:true,text:'Lange Antwort',toolCalls:[{id:'x',name:'propose_product',input:{name:'Ayran',priceEuro:1.9,taxRate:7}}]});
 assert.deepEqual(await ask(plain,meter(),'Leg Ayran für 1,90 an und erklär mir alles über MwSt.'),{ok:false,code:'model_truncated'});
 assert.equal(plain.calls.length,1);
 const cutDraft=fakeModel({truncated:true,text:'Entwurf',cut:'propose_menu_draft'},{text:'Fertig.',toolCalls:[draftCall({categories:[{name:'Brot',products:[{name:'Köfte 1',priceEuro:7.5,taxRate:7}]}]})]});
 const r=await ask(cutDraft,meter(),'Köfte 1 7,50');
 assert.equal(cutDraft.calls.length,2);
 assert.match(cutDraft.calls[1].messages.at(-1).content,/abgeschnitten/);
 assert.deepEqual(creates(r).map(p=>p.payload.name),['Köfte 1']);
});

test('a cut-off answer to a table is asked again with the single proposals already kept named, so none comes twice',async()=>{
 const model=fakeModel({truncated:true,toolCalls:[{id:'x',name:'propose_product',input:{name:'Ayran',priceEuro:1.9,taxRate:7}}]},
  input=>{
   assert.match(input.messages.at(-1).content,/Schon vorgemerkt \(nicht noch einmal vorschlagen\): product\.create „Ayran“\./);
   return {text:'Fertig.',toolCalls:[draftCall(draftOf(ROWS))]};
  });
 const r=await ask(model);
 assert.equal(model.calls.length,2);
 assert.equal(creates(r).length,41);
 assert.deepEqual(r.coverage,{rows:40,taken:40,missing:[]});
});

test('a row with a number decides: another row\'s KV or a number of a description written as the price is never used',()=>{
 const said=['Kategorie | Produkt | Erklärung für den Kunden | KV','Beilagen | Pommes | Knusprig | 0,60','Beilagen | Krautsalat | Frisch | 0,30',
  'Beilagen | Chicken Nuggets | 2 Stück mit Dip | 1,10'].join('\n');
 const table=t.menuTableIn(said);
 const ctx=s.buildSortimentContext(read(),basis());
 const r=s.proposalsOfAnswer([draftCall({categories:[{name:'Beilagen',products:[{name:'Pommes',priceEuro:0.3,taxRate:7},
  {name:'Krautsalat',costEuro:0.6,taxRate:7},{name:'Chicken Nuggets',priceEuro:2,taxRate:7}]}]})],ctx,v=>v,said,table);
 assert.deepEqual(creates(r).map(p=>[p.payload.name,p.payload.priceCents,p.payload.costCents]),[
  ['Pommes',f.suggestPrice(60,7).priceCents,60],['Krautsalat',f.suggestPrice(30,7).priceCents,30],['Chicken Nuggets',f.suggestPrice(110,7).priceCents,110]]);
 // A Preis column: the row's own price wins over a price of another row.
 const priced='Produkt | Preis\nAyran | 1,90\nCola | 2,50';
 const p=s.proposalsOfAnswer([draftCall({categories:[{name:'Getränke',products:[{name:'Ayran',priceEuro:2.5,taxRate:7},{name:'Cola',priceEuro:2.5,taxRate:19}]}]})],
  ctx,v=>v,priced,t.menuTableIn(priced));
 assert.deepEqual(creates(p).map(x=>[x.payload.name,x.payload.priceCents,x.calculation]),[['Ayran',190,undefined],['Cola',250,undefined]]);
});

test('a later part that only replaces products leaves no empty category of its own (none proposed)',()=>{
 const said='Kategorie | Produkt | KV\nSaucen | Joghurtsoße | 0,10\nSaucen | Käsesoße | 0,30';
 const table=t.menuTableIn(said);
 const merged=d.mergeDraftParts([{categories:[{name:'Saucen',products:[{name:'Joghurtsoße',costEuro:0.1},{name:'Käsesoße',costEuro:0.3,taxRate:7}]}],continues:true},
  {categories:[{name:'Soßen',products:[{name:'Joghurtsoße',costEuro:0.1,taxRate:7}]}]}]);
 assert.deepEqual(merged.categories.map(c=>[c.name,c.products.map(p=>p.name)]),[['Saucen',['Joghurtsoße','Käsesoße']]]);
 const r=d.menuDraftFrom(merged,s.buildSortimentContext(read(),basis()),v=>v,said,table);
 assert.deepEqual(r.proposals.filter(p=>p.kind==='category.create').map(p=>p.payload.name),['Saucen']);
 assert.deepEqual(r.open,[]);
 // A category of a later part with a new product, or one given empty, still comes.
 const more=d.mergeDraftParts([{categories:[{name:'Saucen',products:[{name:'Joghurtsoße'}]}]},{categories:[{name:'Soßen',products:[{name:'Joghurtsoße'},{name:'BBQ-Soße'}]},{name:'Desserts',products:[]}]}]);
 assert.deepEqual(more.categories.map(c=>[c.name,c.products.map(p=>p.name)]),[['Saucen',['Joghurtsoße']],['Soßen',['BBQ-Soße']],['Desserts',[]]]);
});

test('filling in existing products from a KV table keeps their price: the formula price is a separate optional proposal',()=>{
 const cats=[{id:'1c000000-0000-4000-8000-000000000001',name:'Köfte im Brot',isActive:true}];
 const koefte={id:'1d000000-0000-4000-8000-000000000001',name:'Köfte im Brot',categoryId:cats[0].id,priceCents:590,taxRate:7,description:null,isAvailable:true,
  isSoldOut:false,isMenu:false,foodInfo:false,isArchived:false,isOption:false};
 const ctx=s.buildSortimentContext({role:'owner',productCount:1,optionGroups:[],categories:cats,products:[koefte]},basis());
 const said='Kategorie | Produkt | Erklärung für den Kunden | KV\nKöfte im Brot | Köfte im Brot | Mit Salat und Soße | 2,10\nKöfte im Brot | Sucuk im Brot | Scharf | 1,90';
 const fill=ctx=>s.proposalsOfAnswer([draftCall({categories:[{name:'Köfte im Brot',products:[{name:'Köfte im Brot',costEuro:2.1,taxRate:7}]}]})],ctx,v=>v,said,t.menuTableIn(said));
 const r=fill(ctx);
 const formula=f.suggestPrice(210,7);
 assert.equal(formula.priceCents,750);
 assert.deepEqual(r.proposals.map(p=>[p.kind,p.payload.changes,p.optional,p.calculation]),[
  ['product.update',{description:'Mit Salat und Soße',costCents:210},undefined,undefined],
  ['product.update',{priceCents:750},true,formula.line],
 ]);
 assert.ok(r.proposals.every(p=>p.payload.productId===koefte.id));
 assert.deepEqual(s.withoutCalculation(r.proposals[1]),{kind:'product.update',payload:{productId:koefte.id,changes:{priceCents:750}}},'never sent to the database');
 // A selling price the table states for the row changes the price in the fill itself; nothing optional.
 const priced='Produkt | Preis | KV\nKöfte im Brot | 6,50 | 2,10\nSucuk im Brot | 6,00 | 1,90';
 const p=s.proposalsOfAnswer([draftCall({categories:[{name:'Köfte im Brot',products:[{name:'Köfte im Brot',taxRate:7}]}]})],ctx,v=>v,priced,t.menuTableIn(priced));
 assert.deepEqual(p.proposals.map(x=>[x.payload.changes,x.optional]),[[{priceCents:650,costCents:210},undefined]]);
 // The formula price equal to today's price: no optional proposal.
 const same=s.buildSortimentContext({role:'owner',productCount:1,optionGroups:[],categories:cats,products:[{...koefte,priceCents:750}]},basis());
 assert.deepEqual(fill(same).proposals.map(x=>[x.payload.changes,x.optional]),[[{description:'Mit Salat und Soße',costCents:210},undefined]]);
});

test('sizes of an existing product from the EK only: ONE optional bundle (base price and size group); the main batch only fills in',()=>{
 const cats=[{id:'1c000000-0000-4000-8000-000000000001',name:'Getränke',isActive:true}];
 const cola={id:'1d000000-0000-4000-8000-000000000001',name:'Cola',categoryId:cats[0].id,priceCents:200,taxRate:19,description:null,isAvailable:true,
  isSoldOut:false,isMenu:false,foodInfo:false,isArchived:false,isOption:false};
 const ctx=s.buildSortimentContext({role:'owner',productCount:1,optionGroups:[],categories:cats,products:[cola]},basis());
 const sized=[{name:'Getränke',products:[{name:'Cola',description:'Eiskalt',sizes:[{name:'klein'},{name:'groß'}]}]}];
 const said='Kategorie | Produkt | KV\nGetränke | Cola klein | 0,60\nGetränke | Cola groß | 0,90\nCola: Eiskalt';
 const r=s.proposalsOfAnswer([draftCall({categories:sized})],ctx,v=>v,said,t.menuTableIn(said));
 const small=f.suggestPrice(60,19).priceCents,big=f.suggestPrice(90,19).priceCents;
 assert.deepEqual(r.proposals.map(p=>[p.kind,p.optional??false]),[['product.update',false],['option_group.create',true]]);
 assert.deepEqual(r.proposals[0].payload.changes,{description:'Eiskalt'},'no price, no size group in the main batch');
 const bundle=r.proposals[1];
 assert.deepEqual([bundle.payload.productIds,bundle.payload.basePriceCents,bundle.payload.baseFromFormula,bundle.payload.items.map(i=>i.priceCents)],[[cola.id],small,true,[0,big-small]]);
 assert.match(bundle.calculation,/^klein: EK 0,60 €/);
 assert.deepEqual(s.withoutCalculation(bundle).optional,undefined,'the optional mark never goes to the database');
});

test('an existing product with a formula base size and a stated larger size: the stated size against the kept price, the formula part one bundle',()=>{
 const cats=[{id:'1c000000-0000-4000-8000-000000000001',name:'Getränke',isActive:true}];
 const cola={id:'1d000000-0000-4000-8000-000000000001',name:'Cola',categoryId:cats[0].id,priceCents:200,taxRate:19,description:null,isAvailable:true,
  isSoldOut:false,isMenu:false,foodInfo:false,isArchived:false,isOption:false};
 const ctx=s.buildSortimentContext({role:'owner',productCount:1,optionGroups:[],categories:cats,products:[cola]},basis());
 const said='Produkt | Preis | KV\nCola klein | | 0,60\nCola groß | 3,50 |';
 const r=s.proposalsOfAnswer([draftCall({categories:[{name:'Getränke',products:[{name:'Cola',sizes:[{name:'klein'},{name:'groß'}]}]}]})],ctx,v=>v,said,t.menuTableIn(said));
 const small=f.suggestPrice(60,19).priceCents;
 assert.ok(small>200&&small<350);
 assert.deepEqual(r.proposals.map(p=>[p.kind,p.optional??false,p.calculation!==undefined]),[['option_group.create',false,false],['product.update',true,true]]);
 const group=r.proposals[0];
 assert.deepEqual(group.payload.items.map(i=>[i.name,i.priceCents]),[['klein',0],['groß',150]],'groß 3,50 against the kept 2,00');
 assert.equal(group.payload.basePriceCents,undefined);
 assert.deepEqual(r.proposals[1].payload.changes,{priceCents:small,sizes:{group:'Größe Cola',items:[{name:'klein',priceCents:small},{name:'groß',priceCents:350}]}},
  'the bundle sets the base and keeps groß at 3,50');
 // A stated base with a formula size: the base in the change, the size group (with that base) the bundle.
 const mixed='Produkt | Preis | KV\nCola klein | 2,50 |\nCola groß | | 0,90';
 const m=s.proposalsOfAnswer([draftCall({categories:[{name:'Getränke',products:[{name:'Cola',sizes:[{name:'klein'},{name:'groß'}]}]}]})],ctx,v=>v,mixed,t.menuTableIn(mixed));
 assert.deepEqual(m.proposals.map(p=>[p.kind,p.optional??false]),[['product.update',false],['option_group.create',true]]);
 assert.deepEqual(m.proposals[0].payload.changes,{priceCents:250});
 assert.deepEqual([m.proposals[1].payload.basePriceCents,m.proposals[1].payload.baseFromFormula,m.proposals[1].payload.items.map(i=>i.priceCents)],
  [250,undefined,[0,f.suggestPrice(90,19).priceCents-250]]);
});

test('an archived existing product whose prices come from the EK: restored and filled in, the formula prices and sizes named, none stored',()=>{
 const cats=[{id:'1c000000-0000-4000-8000-000000000001',name:'Getränke',isActive:true}];
 const cola={id:'1d000000-0000-4000-8000-000000000001',name:'Cola',categoryId:cats[0].id,priceCents:200,taxRate:19,description:null,isAvailable:false,
  isSoldOut:false,isMenu:false,foodInfo:false,isArchived:true,isOption:false};
 const ctx=s.buildSortimentContext({role:'owner',productCount:1,optionGroups:[],categories:cats,products:[cola]},basis());
 const said='Produkt | KV\nCola klein | 0,60\nCola groß | 0,90';
 const r=s.proposalsOfAnswer([draftCall({categories:[{name:'Getränke',products:[{name:'Cola',sizes:[{name:'klein'},{name:'groß'}]}]}]})],ctx,v=>v,said,t.menuTableIn(said));
 assert.deepEqual(r.proposals.map(p=>[p.kind,p.payload.changes]),[['product.update',{restore:true,isAvailable:true}]]);
 assert.ok(r.questions.includes('„Cola“ ist archiviert: Größen (klein, groß) und Preis nach Formel nicht übernommen – nach dem Wiederherstellen bitte noch einmal fragen.'),r.questions.join('|'));
});

test('the limit cuts optional formula prices first, named as limit; every fill update is kept',()=>{
 const n=200;
 const cats=[{id:'1c000000-0000-4000-8000-000000000001',name:'Haupt',isActive:true}];
 const products=Array.from({length:n},(_,i)=>({id:`1d000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`,name:`Gericht ${i+1}`,categoryId:cats[0].id,priceCents:100,taxRate:7,
  description:null,isAvailable:true,isSoldOut:false,isMenu:false,foodInfo:false,isArchived:false,isOption:false}));
 const ctx=s.buildSortimentContext({role:'owner',productCount:n,optionGroups:[],categories:cats,products},basis());
 const said=['Produkt | KV',...products.map(p=>`${p.name} | 2,00`)].join('\n');
 const r=s.proposalsOfAnswer([draftCall({categories:[{name:'Haupt',products:products.map(p=>({name:p.name,taxRate:7}))}]})],ctx,v=>v,said,t.menuTableIn(said));
 assert.equal(r.proposals.length,d.MAX_DRAFT_PROPOSALS);
 assert.equal(r.proposals.filter(p=>!p.optional).length,n,'every fill update is kept');
 assert.ok(r.proposals.slice(0,n).every(p=>!p.optional));
 const cut=r.dropped.filter(x=>x.reason==='limit');
 assert.equal(cut.length,n-(d.MAX_DRAFT_PROPOSALS-n));
 assert.equal(cut[0].item,`Gericht ${d.MAX_DRAFT_PROPOSALS-n+1}`);
});

test('an allergen list as a table ("Kategorie | Produkt | Allergene") is no menu: no menu-table hint, a cut-off answer fails plainly',async()=>{
 const ALLERGENS=['Hier die Allergene, bitte anlegen:','Kategorie | Produkt | Allergene',
  ...ROWS.map(r=>`${r.category} | ${r.name} | A, C, I`)].join('\n');
 assert.equal(t.allergenTableIn(ALLERGENS),true);
 assert.equal(t.allergenTableIn(TABLE),false);
 assert.equal(t.allergenTableIn('Kategorie | Produkt | Allergene | KV\nSoßen | Joghurtsoße | G | 0,10'),false);
 const model=fakeModel({text:'Erledigt.',toolCalls:[]});
 await ask(model,meter(),ALLERGENS);
 assert.doesNotMatch(model.calls[0].messages.at(-1).content,/Hinweis des Systems: Die Nachricht enthält eine Tabelle/);
 const cut=fakeModel({text:'',toolCalls:[],truncated:true});
 const r=await ask(cut,meter(),ALLERGENS);
 assert.deepEqual(r,{ok:false,code:'model_truncated'});
 assert.equal(cut.calls.length,1);
 const kv=fakeModel({text:'Erledigt.',toolCalls:[]});
 await ask(kv,meter(),'Kategorie | Produkt | KV\nSoßen | Joghurtsoße | 0,10\nSoßen | Käsesoße | 0,30');
 assert.match(kv.calls[0].messages.at(-1).content,/Hinweis des Systems: Die Nachricht enthält eine Tabelle mit 2 Zeilen/);
});
