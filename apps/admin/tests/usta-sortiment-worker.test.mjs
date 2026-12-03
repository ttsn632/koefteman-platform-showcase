// Usta in Sortiment in the admin Worker: POST /api/agent/sortiment/status and /api/agent/sortiment/chat. Owners and
// admins only; off unless the platform switches the model on and the database releases the role for Sortiment
// (usta_sortiment_access_v1 under the caller's JWT); the catalog is read under the caller's JWT; the model request
// carries no ids, costs or stock; the budget is asked (service role) before the call and the tokens recorded as
// feature agent; the checked proposals are stored with the service role as the person who asked
// (record_agent_proposals_v1); nothing in the catalog is written. Mocked PostgREST and Anthropic API; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',USER='11111111-0000-4000-8000-000000000001',JWT='user-jwt-mock';
const CAT='1c000000-0000-4000-8000-000000000001',KOEFTE='1d000000-0000-4000-8000-000000000001',BATCH='b0000000-0000-4000-8000-000000000001';
const base={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 ASSETS:{fetch:()=>new Response('asset')}};
const on={...base,AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'test-key-placeholder'};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const catalog={role:'owner',productCount:1,categories:[{id:CAT,name:'Haupt',isActive:true}],
 products:[{id:KOEFTE,name:'Köfte Teller',categoryId:CAT,priceCents:1200,taxRate:7,description:'Mit Reis',isAvailable:true,isSoldOut:false,isMenu:false,foodInfo:true,
  purchasePriceNetCents:300,stockQuantity:9}],openProposals:[]};
const message=content=>ok({id:'msg_1',type:'message',role:'assistant',model:'claude-haiku-5-5',content,
 stop_reason:content.some(b=>b.type==='tool_use')?'tool_use':'end_turn',usage:{input_tokens:900,output_tokens:60,cache_read_input_tokens:0,cache_creation_input_tokens:0}});

async function call(path,env,body,{role='owner',gate={enabled:true,released:true,role:'owner'},read=()=>ok(catalog),
 anthropic=()=>message([{type:'text',text:'Ich habe den Preis vorbereitet.'},{type:'tool_use',id:'t1',name:'propose_product_change',input:{product:'P1',priceEuro:13.5}}]),
 record=args=>ok({batchId:BATCH,proposals:args.p_proposals.map((p,i)=>({id:`c0000000-0000-4000-8000-00000000000${i+1}`,kind:p.kind,targetId:KOEFTE,payload:p.payload,
  before:{name:'Köfte Teller',priceCents:1200},status:'proposed'})),dropped:[]}),budget={allowed:true},
 basis=()=>ok({priceFactor:3,priceFeePercent:7,costs:[{productId:KOEFTE,costNetCents:320,source:'food'}]})}={}){
 const calls=[],logs=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  const headers=Object.fromEntries(new Headers(input instanceof Request?input.headers:init.headers));
  const bodyText=input instanceof Request?await input.text():init.body;
  calls.push({path:url.pathname,host:url.host,auth:headers.authorization,body:bodyText});
  if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1')return ok({tenantId:TENANT,userId:USER,role,tenantActive:true});
  if(url.pathname==='/rest/v1/rpc/usta_sortiment_access_v1')return ok(gate);
  if(url.pathname==='/rest/v1/rpc/usta_sortiment_read_v1')return read();
  if(url.pathname==='/rest/v1/rpc/usta_price_basis_v1')return basis();
  if(url.pathname==='/rest/v1/rpc/kitchen_agent_budget_allows_v1')return ok(budget);
  if(url.pathname==='/rest/v1/rpc/record_ai_usage_v1')return ok({recorded:true});
  if(url.pathname==='/rest/v1/rpc/record_agent_proposals_v1')return record(JSON.parse(bodyText));
  if(url.host==='api.anthropic.com')return anthropic(JSON.parse(bodyText));
  throw new Error('unexpected request '+url);
 };
 console.log=console.warn=console.error=line=>logs.push(String(line));
 try{
  const res=await worker.fetch(new Request(`https://admin.koefteman.example${path}`,{method:'POST',
   headers:{'content-type':'application/json',authorization:`Bearer ${JWT}`},body:JSON.stringify({tenantId:TENANT,source:'ai',...body})}),env);
  return {status:res.status,body:await res.json(),calls,logs};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}
const STATUS='/api/agent/sortiment/status',CHAT='/api/agent/sortiment/chat';

test('status: owners and admins only; platform off, switch off or role not released say inactive; asked under the caller\'s JWT',async()=>{
 assert.deepEqual((await call(STATUS,base,{})).body,{active:false,reason:'platform_off'});
 const kitchen=await call(STATUS,on,{},{role:'kitchen'});
 assert.equal(kitchen.status,403,'the kitchen never reaches Usta in Sortiment');
 assert.deepEqual((await call(STATUS,on,{},{gate:{enabled:false,released:false}})).body,{active:false,reason:'agent_off'});
 assert.deepEqual((await call(STATUS,on,{},{gate:{enabled:true,released:false}})).body,{active:false,reason:'role_not_released'});
 const live=await call(STATUS,on,{},{role:'admin'});
 assert.deepEqual(live.body,{active:true});
 assert.equal(live.calls.find(c=>c.path==='/rest/v1/rpc/usta_sortiment_access_v1').auth,`Bearer ${JWT}`);
});

test('chat: read under the caller, model without ids or costs, budget before, proposals stored with the service role as the person',async()=>{
 const r=await call(CHAT,on,{question:'Köfte Teller kostet jetzt 13,50',history:[]});
 assert.equal(r.status,200);
 assert.equal(r.body.answer,'Ich habe den Preis vorbereitet.');
 assert.equal(r.body.proposals.length,1);assert.equal(r.body.proposals[0].batchId,BATCH);assert.equal(r.body.proposals[0].kind,'product.update');
 const read=r.calls.find(c=>c.path==='/rest/v1/rpc/usta_sortiment_read_v1');
 assert.equal(read.auth,`Bearer ${JWT}`,'the catalog is read under the person');
 const request=r.calls.find(c=>c.host==='api.anthropic.com').body;
 for(const leak of [KOEFTE,CAT,'purchasePrice','stockQuantity']) assert.ok(!request.includes(leak),`no ${leak} to the model`);
 assert.match(request,/P1 · Köfte Teller/);
 const order=r.calls.map(c=>c.path);
 assert.ok(order.indexOf('/rest/v1/rpc/kitchen_agent_budget_allows_v1')<order.findIndex(p=>p==='/v1/messages'),'budget before the model');
 const usage=r.calls.find(c=>c.path==='/rest/v1/rpc/record_ai_usage_v1');
 assert.equal(JSON.parse(usage.body).p_feature,'agent.sortiment');
 const record=r.calls.find(c=>c.path==='/rest/v1/rpc/record_agent_proposals_v1');
 assert.equal(record.auth,'Bearer service-mock','stored with the service role');
 assert.deepEqual(JSON.parse(record.body),{p_tenant_id:TENANT,p_requested_by:USER,p_area:'sortiment',
  p_proposals:[{kind:'product.update',payload:{productId:KOEFTE,changes:{priceCents:1350}}}]});
 assert.ok(!r.calls.some(c=>/\/rest\/v1\/(products|categories)/.test(c.path)),'nothing in the catalog is written');
});

test('chat: refusals (role, switch, budget, read) in German; no proposal → nothing stored; a failed store keeps the answer',async()=>{
 assert.equal((await call(CHAT,on,{question:'x'},{role:'staff'})).status,403);
 const off=await call(CHAT,on,{question:'x'},{gate:{enabled:true,released:false}});
 assert.equal(off.status,403);assert.match(off.body.error,/nur Inhaber und Admin/);
 const day=await call(CHAT,on,{question:'x'},{budget:{allowed:false,reason:'daily_budget_exhausted'}});
 assert.equal(day.status,429);assert.equal(day.body.code,'daily_budget_exhausted');
 assert.ok(!day.calls.some(c=>c.host==='api.anthropic.com'));
 const read=await call(CHAT,on,{question:'x'},{read:()=>ok({hint:'role_not_released'},403)});
 assert.equal(read.status,403);
 const plain=await call(CHAT,on,{question:'Was kostet Köfte?'},{anthropic:()=>message([{type:'text',text:'12,00 €.'}])});
 assert.deepEqual(plain.body,{answer:'12,00 €.',proposals:[],dropped:[],questions:[]});
 assert.ok(!plain.calls.some(c=>c.path==='/rest/v1/rpc/record_agent_proposals_v1'));
 const failed=await call(CHAT,on,{question:'Köfte 13,50'},{record:()=>ok({message:'x'},500)});
 assert.equal(failed.status,200);assert.deepEqual(failed.body.proposals,[]);assert.match(failed.body.answer,/nicht gespeichert/);
});

test('chat: what the allow-list or record_agent_proposals_v1 leaves out comes back named with its reason',async()=>{
 const anthropic=()=>message([{type:'text',text:'Vorbereitet.'},
  {type:'tool_use',id:'t1',name:'propose_category',input:{name:'Getränke'}},
  {type:'tool_use',id:'t2',name:'propose_product',input:{name:'Cola',priceEuro:2.5,category:'Getränke'}},
  {type:'tool_use',id:'t3',name:'propose_product',input:{name:'Gesunder Salat',priceEuro:6}},
  {type:'tool_use',id:'t4',name:'propose_product_change',input:{product:'P1',priceEuro:13.5}}]);
 const record=args=>ok({batchId:BATCH,proposals:[{id:'c0000000-0000-4000-8000-000000000001',kind:'category.create',payload:args.p_proposals[0].payload,before:null,status:'proposed'}],
  dropped:[{index:2,hint:'unknown_category'},{index:3,hint:'unknown_product'}]});
 const r=await call(CHAT,on,{question:'Getränke mit Cola, Köfte Teller 13,50'},{anthropic,record});
 assert.equal(r.status,200);
 assert.equal(r.body.proposals.length,1);
 assert.deepEqual(r.body.dropped,[{item:'Gesunder Salat',reason:'claim'},{item:'Cola',reason:'unknown_category'},{item:'Köfte Teller',reason:'unknown_product'}]);
});

test('chat (S2): a menu as text becomes a draft: stored as one batch, draft flag, open questions, names of the products an option group is offered at',async()=>{
 const menu='Neue Karte, komplett:\nHaupt\nKöfte Teller 13,90\nAdana 14,50\nExtras: Extra Käse +1 €\n'+'Lange Zeile. '.repeat(120);
 assert.ok(menu.length>1000,'longer than a question in the orders');
 const anthropic=()=>message([{type:'text',text:'Hier ist dein Entwurf.'},{type:'tool_use',id:'t1',name:'propose_menu_draft',input:{replacesMenu:true,
  categories:[{name:'Haupt',products:[{name:'Köfte Teller',priceEuro:13.9,taxRate:7},{name:'Adana',priceEuro:14.5}]}],
  optionGroups:[{name:'Extras',required:false,items:[{name:'Extra Käse',priceEuro:1}],products:['Köfte Teller','Adana']}]}}]);
 const record=args=>ok({batchId:BATCH,proposals:args.p_proposals.map((p,i)=>({id:`c0000000-0000-4000-8000-00000000000${i+1}`,kind:p.kind,
  targetId:p.payload.productId??null,payload:p.payload,before:null,status:'proposed'})),dropped:[]});
 const r=await call(CHAT,on,{question:menu},{anthropic,record});
 assert.equal(r.status,200);
 assert.equal(r.body.draft,true);
 assert.deepEqual(r.body.proposals.map(p=>p.kind),['product.create','product.update','option_group.create']);
 assert.equal(r.body.proposals[0].categoryName,'Haupt','an existing category by name for the table');
 assert.deepEqual(r.body.proposals[2].offeredAt,['Köfte Teller','Adana']);
 assert.match(r.body.questions[0],/MwSt\. offen bei 1 Produkt/);
 const stored=JSON.parse(r.calls.find(c=>c.path==='/rest/v1/rpc/record_agent_proposals_v1').body).p_proposals;
 assert.deepEqual(stored[0],{kind:'product.create',payload:{name:'Adana',priceCents:1450,taxUnclear:true,categoryId:CAT,isAvailable:true}});
 assert.deepEqual(stored[1],{kind:'product.update',payload:{productId:KOEFTE,changes:{priceCents:1390}}});
 const request=JSON.parse(r.calls.find(c=>c.host==='api.anthropic.com').body);
 assert.ok(request.tools.some(t=>t.name==='propose_menu_draft'));
 assert.ok(!r.calls.some(c=>/\/rest\/v1\/(products|categories)/.test(c.path)),'nothing in the catalog is written');
});

// Live watch of 03.11.2026: C3 (the menu stays in the conversation) and C6 (one log line per answer, counts only).
test('chat: the pinned menu goes to the model before the turns; one log line per answer with counts, never names or text',async()=>{
 const table='Kategorie | Produkt | Beschreibung | Preis\nHaupt | Köfte Teller | Köfte mit Reis und Salat | 12,00 €\nHaupt | Falafel Teller | Falafel mit Hummus, vegetarisch | 14,50 €';
 const anthropic=()=>message([{type:'text',text:'Ich ergänze die Beschreibungen.'},{type:'tool_use',id:'t1',name:'propose_menu_draft',
  input:{categories:[{name:'Haupt',products:[{name:'Köfte Teller'},{name:'Falafel Teller',taxRate:7}]}]}}]);
 const record=args=>ok({batchId:BATCH,proposals:args.p_proposals.map((p,i)=>({id:`c0000000-0000-4000-8000-00000000000${i+1}`,kind:p.kind,
  targetId:p.payload.productId??null,payload:p.payload,before:null,status:'proposed'})),dropped:[]});
 const history=[{role:'user',content:'Du hast was vergessen'},{role:'assistant',content:'Ergänzt.'},{role:'user',content:'Und die MwSt.?'},
  {role:'assistant',content:'7 %.'},{role:'user',content:'Danke'},{role:'assistant',content:'Gern.'}];
 const r=await call(CHAT,on,{question:'Nimm auch die Beschreibungen',history,pinned:table},{anthropic,record});
 assert.equal(r.status,200,JSON.stringify(r.body));
 const request=JSON.parse(r.calls.find(c=>c.host==='api.anthropic.com').body);
 assert.equal(request.messages.length,9,'pinned turn, its answer, 6 turns, the question');
 assert.match(JSON.stringify(request.messages[0].content),/Kategorie \| Produkt \| Beschreibung \| Preis/);
 const stored=JSON.parse(r.calls.find(c=>c.path==='/rest/v1/rpc/record_agent_proposals_v1').body).p_proposals;
 assert.deepEqual(stored.find(p=>p.kind==='product.update').payload,{productId:KOEFTE,changes:{description:'Köfte mit Reis und Salat'}},
  'the existing product gets its row\'s description');
 assert.deepEqual(stored.find(p=>p.kind==='product.create').payload.description,'Falafel mit Hummus','the claim word is taken out, the rest kept');
 assert.deepEqual(r.body.dropped,[{item:'Falafel Teller',reason:'claim_removed',field:'description',removed:['vegetarisch']}]);
 const lines=r.logs.map(l=>{try{return JSON.parse(l)}catch{return null}}).filter(l=>l?.event==='usta_sortiment_answer');
 assert.equal(lines.length,1,'one line per answer');
 const {ms,...line}=lines[0];
 assert.equal(typeof ms,'number');
 assert.deepEqual(line,{event:'usta_sortiment_answer',level:'info',tenantId:TENANT,area:'chat',outcome:'ok',draft:true,proposals:2,stored:2,open:0,dropped:1,
  reasons:'claim_removed:1',products:2,described:2,descDropped:0,claimRemoved:1,parts:1,outputTokens:60,truncated:false,pinned:true,earlierTable:true});
 const all=r.logs.join('\n');
 for(const leak of ['Köfte','Falafel','Hummus','vegetarisch','Beschreibung'])assert.ok(!all.includes(leak),`no ${leak} in the logs`);
 // A refusal is one line as well, with its code.
 const refused=await call(CHAT,on,{question:'Hallo'},{budget:{allowed:false}});
 const no=refused.logs.map(l=>{try{return JSON.parse(l)}catch{return null}}).find(l=>l?.event==='usta_sortiment_answer');
 assert.equal(no.outcome,'budget_exhausted');assert.equal(no.area,'chat');
});

test('chat: a price from the cost: the basis is read under the person, the model sees no cost, the calculation stays off the database and comes back on the card',async()=>{
 const r=await call(CHAT,on,{question:'Was soll der Köfte Teller nach Kalkulation kosten?'},{
  anthropic:()=>message([{type:'text',text:'Ich habe den Preis nach deiner Formel vorbereitet.'},{type:'tool_use',id:'t1',name:'propose_price_from_cost',input:{product:'P1'}}])});
 assert.equal(r.status,200);
 const basis=r.calls.find(c=>c.path==='/rest/v1/rpc/usta_price_basis_v1');
 assert.equal(basis.auth,`Bearer ${JWT}`,'the costs are read under the person (owners and admins only in the database)');
 assert.deepEqual(JSON.parse(basis.body),{p_tenant_id:TENANT});
 const request=r.calls.find(c=>c.host==='api.anthropic.com').body;
 assert.match(request,/Kosten erfasst/);
 for(const leak of ['3,20','320','costNetCents']) assert.ok(!request.includes(leak),`no ${leak} to the model`);
 const record=JSON.parse(r.calls.find(c=>c.path==='/rest/v1/rpc/record_agent_proposals_v1').body);
 assert.deepEqual(record.p_proposals,[{kind:'product.update',payload:{productId:KOEFTE,changes:{priceCents:1100}}}],'no calculation in the database payload');
 assert.equal(r.body.proposals[0].calculation,'Wareneinsatz 3,20 € + 7 % MwSt. = 3,42 € × 3 = 10,26 € + 7 % = 10,98 € → 11,00 €');
 // The basis read failing does not cost the answer: no cost is known, Usta asks.
 const down=await call(CHAT,on,{question:'Was soll der Köfte Teller kosten?'},{basis:()=>ok({message:'x'},500),
  anthropic:()=>message([{type:'text',text:'Wie hoch ist der Einkaufspreis?'},{type:'tool_use',id:'t1',name:'propose_price_from_cost',input:{product:'P1'}}])});
 assert.equal(down.status,200);
 assert.deepEqual(down.body.proposals,[]);
 assert.deepEqual(down.body.dropped,[{item:'Köfte Teller',reason:'cost_missing'}]);
});

test('chat: a category archive the same batch empties comes back marked emptiedByBatch; one of an already empty category does not',async()=>{
 const ALT='1c000000-0000-4000-8000-000000000002',LEER='1c000000-0000-4000-8000-000000000003',PIZZA='1d000000-0000-4000-8000-000000000002';
 const read=()=>ok({...catalog,productCount:2,categories:[...catalog.categories,{id:ALT,name:'Alt',isActive:true},{id:LEER,name:'Leer',isActive:true}],
  products:[...catalog.products,{...catalog.products[0],id:PIZZA,name:'Alte Pizza',categoryId:ALT}]});
 const anthropic=()=>message([{type:'text',text:'Vorbereitet.'},
  {type:'tool_use',id:'t1',name:'propose_category_archive',input:{category:'K2'}},
  {type:'tool_use',id:'t2',name:'propose_category_archive',input:{category:'K3'}},
  {type:'tool_use',id:'t3',name:'propose_product_archive',input:{products:['P2'],category:'K2'}}]);
 const record=args=>ok({batchId:BATCH,proposals:args.p_proposals.map((p,i)=>({id:`c0000000-0000-4000-8000-00000000000${i+1}`,kind:p.kind,
  targetId:p.payload.categoryId??null,payload:p.payload,before:null,status:'proposed'})),dropped:[]});
 const r=await call(CHAT,on,{question:'Alte Pizza weg, Alt und Leer archivieren'},{read,anthropic,record});
 assert.equal(r.status,200);
 assert.deepEqual(r.body.proposals.map(p=>[p.kind,p.payload.categoryId??null,p.emptiedByBatch??false]),
  [['product.archive',null,false],['category.archive',ALT,true],['category.archive',LEER,false]],JSON.stringify(r.body));
});

test('chat: a table filling in an existing product keeps its price; the formula price is stored in a batch of its own and comes back optional',async()=>{
 const question='Produkt | Erklärung für den Kunden | KV\nKöfte Teller | Mit Reis und Salat | 2,10\nAyran | Kalt | 0,60';
 const anthropic=()=>message([{type:'text',text:'Ergänzt.'},{type:'tool_use',id:'t1',name:'propose_menu_draft',input:{categories:[{name:'Haupt',products:[
  {name:'Köfte Teller',costEuro:2.1,taxRate:7},{name:'Ayran',costEuro:0.6,taxRate:7}]}]}}]);
 let n=0;
 const record=args=>{n++;return ok({batchId:`b0000000-0000-4000-8000-00000000000${n}`,proposals:args.p_proposals.map((p,i)=>({id:`c0000000-0000-4000-8000-0000000000${n}${i}`,kind:p.kind,
  targetId:p.payload.productId??null,payload:p.payload,before:{name:'Köfte Teller',priceCents:1200},status:'proposed'})),dropped:[]})};
 const r=await call(CHAT,on,{question,costBasis:'net'},{anthropic,record});
 assert.equal(r.status,200);
 const stored=r.calls.filter(c=>c.path==='/rest/v1/rpc/record_agent_proposals_v1').map(c=>JSON.parse(c.body).p_proposals);
 assert.equal(stored.length,2);
 assert.deepEqual(stored[0].map(p=>[p.kind,p.payload.changes??p.payload.name]),[['product.create','Ayran'],['product.update',{description:'Mit Reis und Salat',costCents:210}]]);
 assert.deepEqual(stored[1],[{kind:'product.update',payload:{productId:KOEFTE,changes:{priceCents:750}}}],'only the price, no optional flag in the database');
 const back=r.body.proposals.map(p=>[p.kind,p.batchId,p.optional??false,!!p.calculation]);
 assert.deepEqual(back,[['product.create','b0000000-0000-4000-8000-000000000001',false,true],['product.update','b0000000-0000-4000-8000-000000000001',false,false],
  ['product.update','b0000000-0000-4000-8000-000000000002',true,true]]);
 assert.match(r.body.proposals[2].calculation,/^EK 2,10 €/);
});

test('chat: the optional formula prices failing to save after the main batch: the main batch comes back and the answer says so',async()=>{
 const question='Produkt | Erklärung für den Kunden | KV\nKöfte Teller | Mit Reis und Salat | 2,10\nAyran | Kalt | 0,60';
 const anthropic=()=>message([{type:'text',text:'Ergänzt.'},{type:'tool_use',id:'t1',name:'propose_menu_draft',input:{categories:[{name:'Haupt',products:[
  {name:'Köfte Teller',costEuro:2.1,taxRate:7},{name:'Ayran',costEuro:0.6,taxRate:7}]}]}}]);
 let n=0;
 const record=args=>++n>1?ok({message:'x'},500):ok({batchId:BATCH,proposals:args.p_proposals.map((p,i)=>({id:`c0000000-0000-4000-8000-00000000000${i+1}`,kind:p.kind,
  targetId:p.payload.productId??null,payload:p.payload,before:{name:'Köfte Teller'},status:'proposed'})),dropped:[]});
 const r=await call(CHAT,on,{question,costBasis:'net'},{anthropic,record});
 assert.equal(r.status,200);
 assert.equal(n,2);
 assert.deepEqual(r.body.proposals.map(p=>[p.kind,p.optional??false]),[['product.create',false],['product.update',false]]);
 assert.match(r.body.answer,/^Ergänzt\.\n\nDie optionalen Formelpreise konnten nicht gespeichert werden/);
});

// Gross or net EKs (packages/agents/src/costBasis.ts, owner's word of 04.11.2026). Invented rows only.
test('chat: a table "KV (brutto)": net stored with the gross next to it, shown on the card; without a word Usta asks first, no model call',async()=>{
 const question='Produkt | KV (brutto)\nLinsenpfanne | 2,14\nGemüsereis | 1,07';
 const anthropic=()=>message([{type:'text',text:'Entwurf.'},{type:'tool_use',id:'t1',name:'propose_menu_draft',input:{categories:[{name:'Haupt',products:[
  {name:'Linsenpfanne',costEuro:2.14,taxRate:7},{name:'Gemüsereis',costEuro:1.07,taxRate:7}]}]}}]);
 const record=args=>ok({batchId:BATCH,proposals:args.p_proposals.map((p,i)=>({id:`c0000000-0000-4000-8000-00000000000${i+1}`,kind:p.kind,
  targetId:null,payload:p.payload,before:null,status:'proposed'})),dropped:[]});
 const r=await call(CHAT,on,{question},{anthropic,record});
 assert.equal(r.status,200,JSON.stringify(r.body));
 const stored=JSON.parse(r.calls.find(c=>c.path==='/rest/v1/rpc/record_agent_proposals_v1').body).p_proposals;
 // 2,14 € brutto × 3 = 6,42 € + 7 % = 6,87 € → 6,90 € (no VAT on top); stored 2,14 / 1,07 = 2,00 €
 assert.deepEqual(stored.map(p=>[p.payload.name,p.payload.priceCents,p.payload.costCents,p.payload.costGrossCents]),[['Linsenpfanne',690,200,214],['Gemüsereis',350,100,107]],
  'the gross EK goes to the database with the net one (accept keeps it, migration 202611032402)');
 assert.deepEqual(r.body.proposals.map(p=>[p.payload.name,p.costGrossCents]),[['Linsenpfanne',214],['Gemüsereis',107]]);
 assert.match(r.body.proposals[0].calculation,/^EK brutto 2,14 € × 3/);
 assert.equal(r.body.costBasis,'gross');
 assert.equal(r.body.costBasisAsked,undefined);

 const plain='Produkt | KV\nLinsenpfanne | 2,14\nGemüsereis | 1,07';
 const asked=await call(CHAT,on,{question:plain},{anthropic,record});
 assert.equal(asked.status,200);
 assert.ok(!asked.calls.some(c=>c.host==='api.anthropic.com'),'asked before any model call');
 assert.match(asked.body.answer,/^Sind deine Einkaufspreise \(EK\) brutto/);
 assert.equal(asked.body.costBasisAsked,true);
 assert.deepEqual(asked.body.replies,['EK sind brutto','EK sind netto']);
 assert.deepEqual(asked.body.proposals,[]);
 // The basis an earlier answer knew goes along: the same table is drafted at once.
 const known=await call(CHAT,on,{question:plain,costBasis:'gross'},{anthropic,record});
 assert.ok(known.calls.some(c=>c.host==='api.anthropic.com'));
 assert.deepEqual(known.body.proposals.map(p=>p.costGrossCents),[214,107]);
});

// Live 04.11.2026: every question in Sortiment came back "Der KI-Dienst hat die Anfrage nicht angenommen." (a 400 of the
// provider: the strict tool schemas had reached its limit of 24 optional parameters) and the log had only the code. The
// draft tool goes without strict now; a failure of the provider for a platform reason shows one plain line and logs the
// provider's status, error type and request id: never its message, the question or the key. A rate limit keeps its text.
test('chat: the draft tool goes without strict; a failure of the provider shows the technical line and is logged with its status, type and request id, never its message',async()=>{
 const question='Bitte lege an: Vorspeisen, Suppen, Salate, Grill, Teller, Wraps, Burger, Beilagen, Soßen, Desserts, Getränke. Extras archivieren.';
 const r=await call(CHAT,on,{question},{anthropic:()=>new Response(JSON.stringify({type:'error',error:{type:'invalid_request_error',
  message:'Schema is too complex for compilation.\nkey sk-ant-api03-abcdefghijklmnop'}}),{status:400,headers:{'content-type':'application/json','request-id':'req_011CTestRejected'}})});
 assert.equal(r.status,502);
 assert.equal(r.body.code,'model_rejected');
 assert.equal(r.body.error,'Usta hat gerade einen technischen Fehler, wir sind informiert.');
 const request=JSON.parse(r.calls.find(c=>c.host==='api.anthropic.com').body);
 assert.deepEqual(request.tools.filter(t=>!t.strict).map(t=>t.name),['propose_menu_draft'],'only the draft goes without strict');
 const line=r.logs.map(l=>{try{return JSON.parse(l)}catch{return null}}).find(l=>l?.event==='agent_provider_error');
 assert.deepEqual(line,{event:'agent_provider_error',level:'warn',tenantId:TENANT,area:'sortiment',provider:'anthropic',outcome:'model_rejected',providerStatus:400,providerType:'invalid_request_error',
  providerRequestId:'req_011CTestRejected'});
 const all=r.logs.join('\n');
 for(const leak of ['Vorspeisen','Extras archivieren','Schema is too complex','compilation','sk-ant-','test-key-placeholder'])assert.ok(!all.includes(leak),`no ${leak} in the logs`);
 // Key or credit (401, 402) and the service (5xx): the same line for the person, the provider's detail in the log.
 for(const [status,type,code] of [[401,'authentication_error','model_auth'],[402,'billing_error','model_auth'],[529,'overloaded_error','model_unavailable']]){
  const failed=await call(CHAT,on,{question},{anthropic:()=>new Response(JSON.stringify({type:'error',error:{type,message:'x'}}),{status,headers:{'content-type':'application/json'}})});
  assert.equal(failed.body.code,code);assert.equal(failed.body.error,'Usta hat gerade einen technischen Fehler, wir sind informiert.');
  const logged=failed.logs.map(l=>{try{return JSON.parse(l)}catch{return null}}).find(l=>l?.event==='agent_provider_error');
  assert.deepEqual([logged.outcome,logged.providerStatus,logged.providerType],[code,status,type]);
 }
 // A rate limit keeps its own text and is no platform failure: no such line.
 const busy=await call(CHAT,on,{question},{anthropic:()=>new Response(JSON.stringify({type:'error',error:{type:'rate_limit_error',message:'slow'}}),{status:429,headers:{'content-type':'application/json'}})});
 assert.equal(busy.body.code,'model_rate_limited');
 assert.equal(busy.body.error,'Der KI-Dienst ist gerade ausgelastet. Bitte versuche es gleich noch einmal.');
 assert.ok(!busy.logs.some(l=>l.includes('agent_provider_error')));
});
