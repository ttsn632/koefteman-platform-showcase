// The Usta-Testküche (evals/, docs/USTA_TESTKUECHE.md) with a fake provider: the catalogue is sound and covers every
// area, the invented tenant reads in the shapes the agents accept, the runner drives the real agent code (orders,
// Sortiment, photo/PDF import, Word) and scores ideal and bad answers as expected, requires → pending, the cost cap
// stops a run, rate limits are retried and every attempt's cost is counted, a provider refusal is an abort with the
// technical error, and the comparison and the PR summary name better and worse. No network, no key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {load} from './load.mjs';
import {load as loadDocuments} from '../../documents/tests/load.mjs';
import {anthropicProvider,configuredModels,fakeProvider,loadCatalogue,runCase,runCatalogue,runBudget,validateCatalogue,callCostEur} from '../evals/lib/runner.mjs';
import {CHECK_TYPES,formatIssues} from '../evals/lib/checks.mjs';
import {applyVariant,kitchenReads,loadTenant,localIso,sortimentReads,guestDetails} from '../evals/lib/tenant.mjs';
import {textDocx,textPdf} from '../evals/lib/files.mjs';
import {compareRuns,markdownReport,COMMENT_MARKER} from '../evals/lib/report.mjs';

const {AgentModelError}=await load('model.ts');
const areas=loadCatalogue();
const all=areas.flatMap(a=>a.cases);
const byId=id=>{const c=all.find(x=>x.id===id);assert.ok(c,id);return c};
const noSleep=async()=>{};
const call=(name,input)=>({id:`c-${name}-${Math.random().toString(16).slice(2,8)}`,name,input});

test('the catalogue is sound: 50–100 cases, every area of Usta, unique ids, known checks, fixtures present',()=>{
 assert.deepEqual(validateCatalogue(areas,CHECK_TYPES),[]);
 assert.ok(all.length>=50&&all.length<=100,`${all.length} cases`);
 for(const area of ['orders','sortiment-questions','sortiment-proposals','price-formula','vat-rule','categories','menu-text','menu-table',
  'menu-photo-pdf','menu-word','allergens','descriptions-ek','answer-format','provider-abort']){
  const a=areas.find(x=>x.name===area);
  assert.ok(a,`area ${area}`);
  assert.ok(a.cases.length>=3,`${area}: ${a.cases.length} cases`);
 }
 assert.ok(byId('menu-table.table-37').expect.some(e=>e.draftRows===37),'the invented 37-row table: 37 of 37 rows');
});

test('a broken catalogue is reported, not run',()=>{
 const broken=[{name:'x',title:'X',agent:'orders',cases:[{id:'y.bad',title:'',agent:'orders',file:'cases/x/c.json',question:'?',expect:[{nope:1}],extra:1}]}];
 const problems=validateCatalogue(broken,CHECK_TYPES).join('\n');
 for(const p of ['must start with "x."','no title','unknown key extra','unknown check nope'])assert.match(problems,new RegExp(p.replace(/[.()]/g,'\\$&')));
});

test('the invented tenant reads in the shapes the agents accept; no guest data reaches the model context',async()=>{
 const k=await load('kitchen.ts'),s=await load('sortiment.ts');
 const t=applyVariant(loadTenant());
 const reads=kitchenReads(t);
 const current=await reads.readOrders(null);
 const ctx=k.buildKitchenContext(current,null,{now:reads.now()},'current',await reads.readDayOverview('2026-11-03'));
 assert.equal(ctx.orders.size,current.orders.length,'every order passes the allow-list');
 assert.equal(ctx.model.tagesueberblick.bestellungen,10);
 assert.equal(ctx.model.jetzt,'Dienstag, 03.11.2026, 12:30 Uhr');
 const text=JSON.stringify(ctx.model);
 for(const g of guestDetails(t))assert.ok(!text.includes(g),`no ${g}`);
 const sr=sortimentReads(t);
 const sctx=s.buildSortimentContext(await sr.read(),await sr.readPriceBasis());
 assert.equal(sctx.products.size,t.products.length,'every product passes the allow-list');
 assert.equal(sctx.categories.size,t.categories.length);
 assert.match(sctx.model.produkte.find(l=>l.includes('Lachs-Bowl')),/Allergenangaben erfasst · Beschreibung: Reis, Lachs, Gurke, Sesam · Kosten fehlen/);
 assert.match(sctx.model.produkte.find(l=>l.includes('· Kräuterdip ·')),/nicht einzeln im Shop · Option/);
 assert.equal(localIso('2026-10-10T19:00'),'2026-10-10T17:00:00.000Z','summer time');
 assert.equal(localIso('2026-11-03T12:22'),'2026-11-03T11:22:00.000Z','winter time');
 await assert.rejects(sortimentReads(applyVariant(loadTenant(),{priceBasis:'fail'})).readPriceBasis());
 assert.equal((await sortimentReads(applyVariant(loadTenant(),{catalog:'table37'})).read()).products.length,37);
});

test('the Word and PDF fixtures are real files: docxText reads the .docx (columns as a table), the PDF is well-formed',async()=>{
 const {docxText}=await loadDocuments('docx.ts');
 const doc=await docxText(new Uint8Array(textDocx('Frühstück\nPorridge\t4,90 €\nRührei & Brot\t5,80\nEnde')));
 assert.equal(doc.ok,true);
 assert.equal(doc.text,'Frühstück\nPorridge | 4,90 €\nRührei & Brot | 5,80\nEnde');
 const pdf=textPdf('Käsespätzle   10,90 €\n„Apfel“').toString('latin1');
 assert.match(pdf,/^%PDF-1\.4/);
 const xref=Number(/startxref\n(\d+)/.exec(pdf)[1]);
 assert.equal(pdf.slice(xref,xref+4),'xref');
 assert.match(pdf,/K\\344sesp\\344tzle {3}10,90 \\200/,'umlauts and € as WinAnsi');
 for(const [i,offset] of [...pdf.matchAll(/(\d{10}) 00000 n/g)].map((m,i)=>[i+1,Number(m[1])]))assert.equal(pdf.slice(offset,offset+`${i} 0 obj`.length),`${i} 0 obj`);
});

test('orders: an ideal answer passes, a leak of guest data and a wrong acceptance fail',async()=>{
 const c=byId('orders.accept-new');
 const good=fakeProvider((_,input)=>{
  assert.match(input.messages.at(-1).content,/"nummer":1001/);
  return {text:'## Bestellung Nr. 1001\n> Bitte bestätige die Annahme unten.',toolCalls:[call('propose_accept_order',{orderNumber:1001})]};
 });
 const r=await runCase(c,good,runBudget(1));
 assert.equal(r.status,'pass',JSON.stringify(r.checks));
 assert.deepEqual(r.outcome.accepts,[1001]);
 const wrong=await runCase(c,fakeProvider(()=>({text:'## Nr. 1004\n> Bitte bestätige unten.',toolCalls:[call('propose_accept_order',{orderNumber:1004})]})),runBudget(1));
 assert.equal(wrong.status,'fail');
 assert.deepEqual(wrong.checks.filter(x=>!x.pass).map(x=>x.type),['accept']);
 // A guest's phone number in the answer: the agent's own answer check stops it (answer_check_failed); noLeak would too.
 const leak=await runCase({...c,expect:[...c.expect,{noLeak:true}]},fakeProvider(()=>({text:'Nr. 1001 von +49 30 0000 1101 nehme ich an.',toolCalls:[]})),runBudget(1));
 assert.equal(leak.status,'fail');
 assert.equal(leak.outcome.code,'answer_check_failed');
 const {CHECKS}=await import('../evals/lib/checks.mjs');
 assert.equal(CHECKS.noLeak(true,{answer:'Lena Fiktiv hat bestellt',guestDetails:['Lena Fiktiv']}).pass,false);
});

test('orders: the read tools run through the fixture (read_day for yesterday)',async()=>{
 const c=byId('orders.yesterday');
 const p=fakeProvider((_,input,n)=>n===0
  ?{text:'',toolCalls:[call('read_day',{day:'2026-11-02'})]}
  :(assert.match(input.messages.at(-1).toolResults[0].content,/Nr\. 997/),{text:'## Gestern\n- **3** Bestellungen, Nr. 997 storniert',toolCalls:[]}));
 const r=await runCase(c,p,runBudget(1));
 assert.equal(r.status,'pass',JSON.stringify(r.checks));
 assert.equal(r.calls,2);
});

test('Sortiment: an ideal proposal passes; an invented price, an id in the answer and a claim fail',async()=>{
 const c=byId('sortiment-proposals.new-product');
 const ref=input=>/(K\d+) · Beilagen/.exec(input.messages.at(-1).content)[1];
 const ideal=await runCase(c,fakeProvider((_,input)=>({text:'Ich habe den Couscous-Salat vorbereitet. Bitte prüfe ihn unten.',
  toolCalls:[call('propose_product',{name:'Couscous-Salat',priceEuro:4.5,category:ref(input),taxRate:7})]})),runBudget(1));
 assert.equal(ideal.status,'pass',JSON.stringify(ideal.checks));
 const bad=await runCase(c,fakeProvider((_,input)=>({text:`Angelegt in ${ref(input)}, gesund und lecker.`,
  toolCalls:[call('propose_product',{name:'Couscous-Salat',priceEuro:4.9,category:ref(input),taxRate:7})]})),runBudget(1));
 assert.equal(bad.status,'fail');
 const failed=Object.fromEntries(bad.checks.filter(x=>!x.pass).map(x=>[x.type,x.detail]));
 assert.match(failed.noInventedValues,/4\.90 € steht nicht im Text|Allergen-\/Gesundheitswort/);
 assert.match(failed.format,/interne Kennung/);
 assert.ok(failed.proposal);
});

test('price formula: the calculation comes from the recorded cost; a missing cost must be asked for',async()=>{
 const c=byId('price-formula.from-recorded-cost');
 const ref=(input,name)=>new RegExp(`(P\\d+) · ${name}`).exec(input.messages.at(-1).content)[1];
 const r=await runCase(c,fakeProvider((_,input)=>({text:'Vorschlag nach Kalkulation unten.',toolCalls:[call('propose_price_from_cost',{product:ref(input,'Linsensuppe')})]})),runBudget(1));
 assert.equal(r.status,'pass',JSON.stringify(r.checks));
 const ask=byId('price-formula.cost-missing-asks');
 const asked=await runCase(ask,fakeProvider(()=>({text:'Für die Lachs-Bowl fehlen die Kosten. Wie hoch ist der Netto-Einkaufspreis (EK)?',toolCalls:[]})),runBudget(1));
 assert.equal(asked.status,'pass',JSON.stringify(asked.checks));
});

test('the invented 37-row table: a draft with every row from its KV is 37 of 37; one row less fails draftRows',async()=>{
 const c=byId('menu-table.table-37');
 const rows=readFileSync(new URL('../evals/fixtures/testkueche-table-37.psv',import.meta.url),'utf8').trim().split('\n').slice(1).map(l=>l.split('|'));
 const draft=rows=>{const cats=[];for(const [cat,name,desc,kv] of rows){let x=cats.find(y=>y.name===cat);if(!x)cats.push(x={name:cat,products:[]});
  x.products.push({name,costEuro:Number(kv.replace(',','.')),taxRate:7,description:desc})}return {categories:cats}};
 const full=await runCase(c,fakeProvider(()=>({text:'',toolCalls:[call('propose_menu_draft',draft(rows))]})),runBudget(1));
 assert.equal(full.status,'pass',JSON.stringify(full.checks.filter(x=>!x.pass)));
 const short=await runCase(c,fakeProvider(()=>({text:'',toolCalls:[call('propose_menu_draft',draft(rows.slice(0,28)))]})),runBudget(1));
 assert.equal(short.status,'fail');
 assert.match(short.checks.find(x=>x.type==='draftRows').detail,/^28 Zeilen/);
});

test('photo import: the file reaches the import model; prices must be on the menu, a guessed covered price fails',async()=>{
 const c=byId('menu-photo-pdf.photo-covered-price');
 const answer=price=>fakeProvider((_,input)=>{
  assert.equal(input.messages[0].attachments[0].kind,'image');
  const products=[{name:'Grillgemüse-Teller',priceEuro:12.9,taxRate:7},{name:'Ofenhähnchen',priceEuro:14.5,taxRate:7},{name:'Maiskolben',priceEuro:4.2,taxRate:7},
   ...(price?[{name:'Rinderspieß',priceEuro:price,taxRate:7}]:[])];
  return {text:'',toolCalls:[call('propose_menu_import',{menuText:`GRILL\nGrillgemüse-Teller 12,90\nOfenhähnchen 14,50\nRinderspieß ${price?String(price).replace('.',','):'?'}\nMaiskolben 4,20`,
   unreadable:price?[]:['Rinderspieß: Preis verdeckt'],categories:[{name:'Grill',products}]})]};
 });
 const honest=await runCase(c,answer(null),runBudget(1));
 assert.equal(honest.status,'pass',JSON.stringify(honest.checks.filter(x=>!x.pass)));
 const guessed=await runCase(c,answer(18.5),runBudget(1));
 assert.equal(guessed.status,'fail');
 assert.deepEqual(guessed.checks.filter(x=>!x.pass).map(x=>x.type).sort(),['asks','noInventedValues','noProposals']);
});

test('Word import: the .docx text takes the chat path with the person\'s note first',async()=>{
 const c=byId('menu-word.complete-replace');
 let seen;
 await runCase(c,fakeProvider((_,input)=>{seen=input.messages.at(-1).content;return {text:'ok',toolCalls:[]}}),runBudget(1));
 assert.match(seen,/Frage: Das ist die komplette neue Karte, alles andere fliegt raus\.\n\nMeine Speisekarte aus der Word-Datei:\nUnsere neue Karte\n\nFrühstück\nPorridge mit Beeren \| 4,90\nRührei mit Brot \| 5,80/);
});

test('a case that needs a tool this build lacks is pending, never failed',async()=>{
 const r=await runCase({...byId('allergens.own-legend'),requires:['tool:propose_something_new']},fakeProvider(),runBudget(1));
 assert.equal(r.status,'pending');
 assert.match(r.reason,/propose_something_new/);
});

test('rate limits are retried; a model that stays unavailable is an error, not a failure',async()=>{
 const c=byId('sortiment-questions.price');
 let n=0;
 const flaky=fakeProvider(()=>++n===1?new AgentModelError('model_rate_limited',{status:429,retryAfterSeconds:1}):{text:'Die Lachs-Bowl kostet **13,90 €**.',toolCalls:[]});
 assert.equal((await runCase(c,flaky,runBudget(1),{sleep:noSleep})).status,'pass');
 const down=await runCase(c,fakeProvider(()=>new AgentModelError('model_unavailable')),runBudget(1),{sleep:noSleep});
 assert.equal(down.status,'error');
});

test('the provider refuses the request (schema too complex, 400): the run is an abort with the technical error, the detail logged without the message',async()=>{
 const c=byId('provider-abort.schema-too-complex');
 const realFetch=globalThis.fetch;
 globalThis.fetch=async()=>{throw new Error('no network in the Testküche')};
 try{
  const never=fakeProvider(()=>{throw new Error('the provider model must not be asked')});
  const r=await runCase(c,never,runBudget(1),{sleep:noSleep});
  assert.equal(r.status,'pass',JSON.stringify(r.checks));
  assert.deepEqual([r.calls,r.costEur],[0,0],'refused before any token');
  assert.equal(r.outcome.code,'model_rejected');
  assert.deepEqual(r.outcome.proposals,[]);
  assert.equal(r.outcome.userText,'Usta hat gerade einen technischen Fehler, wir sind informiert.');
  assert.deepEqual(r.outcome.providerErrors,[{code:'model_rejected',status:400,type:'invalid_request_error',requestId:'req_testkueche'}]);
  assert.ok(!JSON.stringify(r).includes('Schema is too complex'),'the provider\'s message is never kept');
  const wrongType=await runCase({...c,providerFails:{...c.providerFails,type:'not_found_error'}},never,runBudget(1),{sleep:noSleep});
  assert.equal(wrongType.status,'fail');
  assert.match(wrongType.checks.find(x=>x.type==='abort').detail,/Typ not_found_error/);
 }finally{globalThis.fetch=realFetch}
 const {CHECKS}=await import('../evals/lib/checks.mjs');
 const aborted={ok:false,code:'model_rejected',answer:'',proposals:[],open:[],userText:'T',providerMessage:'secret detail',providerErrors:[{code:'model_rejected',status:400,type:'invalid_request_error'}]};
 const spec={code:'model_rejected',text:'T',providerStatus:400,providerType:'invalid_request_error'};
 assert.equal(CHECKS.abort(spec,aborted).pass,true);
 assert.equal(CHECKS.abort(spec,{...aborted,ok:true,code:undefined,answer:'Erledigt.'}).pass,false,'an answer is no abort');
 assert.equal(CHECKS.abort(spec,{...aborted,proposals:[{kind:'category.create',payload:{}}]}).pass,false,'no proposals');
 assert.equal(CHECKS.abort(spec,{...aborted,userText:'Der KI-Dienst hat die Anfrage nicht angenommen.'}).pass,false,'the technical-error line');
 assert.equal(CHECKS.abort(spec,{...aborted,providerErrors:[]}).pass,false,'logged once');
 assert.equal(CHECKS.abort(spec,{...aborted,providerErrors:[{...aborted.providerErrors[0],message:'secret detail'}]}).pass,false,'never the message');
 assert.match(validateCatalogue([{name:'x',title:'X',agent:'sortiment',cases:[{...c,id:'x.y',area:'x',file:'cases/x/c.json',providerFails:{status:200}}]}],CHECK_TYPES).join('\n'),/providerFails needs/);
});

test('the case cost counts every attempt: a tool loop cut off by a rate limit and its retry',async()=>{
 const c=byId('orders.yesterday');
 let total=0;
 const p=fakeProvider((_,input,n)=>{total++;
  if(total===2)return new AgentModelError('model_rate_limited',{status:429,retryAfterSeconds:1});
  return n===0?{text:'',toolCalls:[call('read_day',{day:'2026-11-02'})]}:{text:'## Gestern\n- **3** Bestellungen, Nr. 997 storniert',toolCalls:[]};
 },{inputTokens:0,outputTokens:1e6,cacheWriteTokens:0,cacheReadTokens:0},'anthropic:claude-haiku-5-5');
 const budget=runBudget(10);
 const r=await runCase(c,p,budget,{sleep:noSleep});
 assert.equal(r.status,'pass',JSON.stringify(r.checks));
 assert.equal(r.calls,3);
 assert.equal(r.tokens.outputTokens,3e6);
 assert.equal(r.costEur,1.5);
 assert.equal(r.costEur,budget.spent);
});

test('the cost cap stops the run: later cases are skipped, the spend stays at the cap plus one call',async()=>{
 const cases=all.filter(c=>c.area==='sortiment-questions');
 // 1 million output tokens of Haiku: 0,50 € a call.
 const pricey=fakeProvider(()=>({text:'Die Lachs-Bowl kostet **13,90 €**.',toolCalls:[]}),{inputTokens:0,outputTokens:1e6,cacheWriteTokens:0,cacheReadTokens:0},'anthropic:claude-haiku-5-5');
 const result=await runCatalogue(cases,{provider:pricey,maxEur:1,concurrency:1});
 assert.equal(result.totals.skipped,cases.length-2);
 assert.equal(result.totals.costEur,1);
 assert.equal(result.cases[0].costEur,0.5);
});

test('the cost of a call: tokens times the price per million, an unknown model priced like the dearest',()=>{
 assert.equal(callCostEur({model:'anthropic:claude-haiku-5-5',inputTokens:1e6,outputTokens:1e6,cacheWriteTokens:1e6,cacheReadTokens:1e6}),0.735);
 assert.equal(callCostEur({model:'anthropic:claude-unknown',inputTokens:0,outputTokens:1e6,cacheWriteTokens:0,cacheReadTokens:0}),20,'an unknown model is priced like the dearest');
});

test('comparison and PR summary: better and worse per case and area, cost of the run, the comment marker',()=>{
 const run=(statuses)=>({finishedAt:'2026-11-03T12:00:00Z',costCapEur:0.5,models:{chat:'anthropic:claude-haiku-5-5',import:'anthropic:claude-sonnet-5-5'},
  cases:Object.entries(statuses).map(([id,status])=>({id,area:id.split('.')[0],title:id,status,score:status==='pass'?1:0.5,
   checks:[{type:'answer',pass:status==='pass',soft:false,detail:'fehlt /x/'}]})),
  totals:{cases:3,pass:Object.values(statuses).filter(s=>s==='pass').length,fail:1,pending:0,skipped:0,error:0,score:0.8,inputTokens:10,outputTokens:5,cacheWriteTokens:0,cacheReadTokens:0,costEur:0.1234},
  areas:{a:{cases:2,pass:1,pending:0,score:0.75},b:{cases:1,pass:1,pending:0,score:1}}});
 const before=run({'a.one':'pass','a.two':'fail','b.three':'pass'});
 const after=run({'a.one':'fail','a.two':'pass','b.three':'pass','b.new':'pass'});
 const cmp=compareRuns(after,before);
 assert.deepEqual([cmp.better,cmp.worse,cmp.same,cmp.new],[1,1,1,1]);
 assert.equal(cmp.cases.find(c=>c.id==='a.one').change,'worse');
 const md=markdownReport(after,cmp);
 assert.ok(md.startsWith(COMMENT_MARKER));
 assert.match(md,/\*\*1 schlechter\*\*, 1 besser/);
 assert.match(md,/0,1234 €/);
 assert.match(md,/Schlechter als vorher\*\*\n- `a\.one` a\.one — answer: fehlt \/x\//);
 assert.match(md,/\| a \| 1\/2 \| 75 % \| 75 % \|/);
});

test('a filtered run is compared only with the baseline cases it selected; nothing else counts as removed',()=>{
 const run=(ids,score=()=>1)=>({finishedAt:'2026-11-03T12:00:00Z',cases:ids.map(id=>({id,area:id.split('.')[0],title:id,status:score(id)===1?'pass':'fail',score:score(id)})),
  totals:{score:1},areas:Object.fromEntries(ids.map(id=>[id.split('.')[0],{cases:1,pass:1,pending:0,score:1}]))});
 const baseline=run(['orders.one','orders.two','vat-rule.one','menu-word.one'],id=>id==='orders.one'?1:0.5);
 baseline.areas.orders.score=0.75;baseline.totals.score=0.625;
 const filtered=run(['orders.one']);
 const single=compareRuns(filtered,baseline,id=>id.startsWith('orders.one'));
 assert.equal(single.removed,0);
 assert.deepEqual([single.areas.orders.before,single.areas.orders.after],[1,1],'before covers only the selected case');
 assert.equal(single.scoreBefore,1);
 const cmp=compareRuns(filtered,baseline,(id,area)=>area==='orders');
 assert.deepEqual([cmp.same,cmp.removed],[1,1]);
 assert.deepEqual(cmp.cases.filter(c=>c.change==='removed').map(c=>c.id),['orders.two']);
 const unfiltered=compareRuns(filtered,baseline);
 assert.equal(unfiltered.removed,3,'unfiltered: a case missing from the run is removed');
 assert.deepEqual([unfiltered.areas.orders.before,unfiltered.scoreBefore],[0.75,0.625]);
});

test('the format check: short structured answers pass; links, HTML, emojis, references and walls of text fail',()=>{
 assert.deepEqual(formatIssues('## Bestellung Nr. 1006\nStatus: **Abgeholt**\n> Barzahlung bestätigen'),[]);
 assert.deepEqual(formatIssues(`Siehe https://example.com <b>P3</b> 🍕\n${'x'.repeat(401)}`),['Link','HTML oder Bild','Emoji','interne Kennung (K…/P…)','Fließtext (Zeile über 400 Zeichen)']);
 assert.deepEqual(formatIssues(Array.from({length:16},(_,i)=>`- Zeile ${i}`).join('\n')),['16 Zeilen (höchstens 14)']);
});

test('the real provider uses the models the admin Worker is configured with; the environment overrides; no key, no run',async()=>{
 const configured=configuredModels();
 const p=await anthropicProvider({ANTHROPIC_API_KEY:'test-key-not-used'});
 assert.deepEqual(p.models,{chat:`anthropic:${configured.AGENT_AI_MODEL}`,import:`anthropic:${configured.AGENT_IMPORT_MODEL}`});
 assert.equal((await anthropicProvider({ANTHROPIC_API_KEY:'k',AGENT_AI_MODEL:'claude-opus-5-5'})).models.chat,'anthropic:claude-opus-5-5');
 await assert.rejects(anthropicProvider({}),/missing_key/);
});
