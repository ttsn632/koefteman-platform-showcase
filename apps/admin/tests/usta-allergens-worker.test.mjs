// Usta in Sortiment in the admin Worker: allergens from the restaurant's list (migration 202611031501,
// packages/agents/src/allergenList.ts). The model maps lines to products (propose_allergens); the Worker reads the
// declarations under the caller's JWT (usta_allergen_read_v1, never sent to the model), stores product.allergens with
// the letters of the line as the person who asked, and puts "N von M Produkten übernommen – fehlend: …" under the
// answer, with the lines the database refused. Mocked PostgREST and Anthropic API; no network; made-up allergen data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',USER='11111111-0000-4000-8000-000000000001',JWT='user-jwt-mock',BATCH='b0000000-0000-4000-8000-000000000001';
const KOEFTE='1d000000-0000-4000-8000-000000000001',POMMES='1d000000-0000-4000-8000-000000000002',KNOBI='1d000000-0000-4000-8000-000000000003',KRAUT='1d000000-0000-4000-8000-000000000004';
const env={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 ASSETS:{fetch:()=>new Response('asset')},AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'test-key-placeholder'};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const product=(id,name,extra={})=>({id,name,categoryId:null,priceCents:790,taxRate:7,description:null,isAvailable:true,isSoldOut:false,isMenu:false,foodInfo:false,...extra});
const catalog={role:'owner',productCount:4,categories:[],openProposals:[],
 products:[product(KOEFTE,'Köfte Classic'),product(POMMES,'Pommes'),product(KNOBI,'Knoblauchsoße',{isAvailable:false,isOption:true}),product(KRAUT,'Krautsalat')]};
const LIST='Allergene (Testdaten):\nKöfte Classic: A, C, I, J + Soße nach Wahl\nPommes: keine\nKnoblauchsoße: C, G, J (L möglich)';
const message=content=>ok({id:'msg_1',type:'message',role:'assistant',model:'claude-haiku-5-5',content,
 stop_reason:'tool_use',usage:{input_tokens:900,output_tokens:60,cache_read_input_tokens:0,cache_creation_input_tokens:0}});

// The default A–N confirmed earlier in the conversation (the one-click answer "Ja, Standard-Legende").
const CONFIRMED=[{role:'user',content:'Ja, Standard-Legende'},{role:'assistant',content:'Gut.'}];
async function chat(question,{record,history=CONFIRMED,allergenRead=()=>ok({products:[{id:KOEFTE,declaration:null,options:[KNOBI]},{id:POMMES,declaration:null,options:[]},
 {id:KNOBI,declaration:null,options:[]},{id:KRAUT,declaration:null,options:[]}]})}={}){
 const calls=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  const headers=Object.fromEntries(new Headers(input instanceof Request?input.headers:init.headers));
  const bodyText=input instanceof Request?await input.text():init.body;
  calls.push({path:url.pathname,host:url.host,auth:headers.authorization,body:bodyText});
  if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1')return ok({tenantId:TENANT,userId:USER,role:'owner',tenantActive:true});
  if(url.pathname==='/rest/v1/rpc/usta_sortiment_access_v1')return ok({enabled:true,released:true,role:'owner'});
  if(url.pathname==='/rest/v1/rpc/usta_sortiment_read_v1')return ok(catalog);
  if(url.pathname==='/rest/v1/rpc/usta_price_basis_v1')return ok({priceFactor:3,priceFeePercent:7,costs:[]});
  if(url.pathname==='/rest/v1/rpc/usta_allergen_read_v1')return allergenRead();
  if(url.pathname==='/rest/v1/rpc/kitchen_agent_budget_allows_v1')return ok({allowed:true});
  if(url.pathname==='/rest/v1/rpc/record_ai_usage_v1')return ok({recorded:true});
  if(url.pathname==='/rest/v1/rpc/record_agent_proposals_v1')return record(JSON.parse(bodyText));
  if(url.host==='api.anthropic.com')return message([{type:'text',text:'Ich habe deine Liste zugeordnet.'},{type:'tool_use',id:'t1',name:'propose_allergens',
   input:{entries:[{product:'P1',line:'Köfte Classic: A, C, I, J + Soße nach Wahl'},{product:'P3',line:'Knoblauchsoße: C, G, J (L möglich)'}]}}]);
  throw new Error('unexpected request '+url);
 };
 console.log=console.warn=console.error=()=>{};
 try{
  const res=await worker.fetch(new Request('https://admin.koefteman.example/api/agent/sortiment/chat',{method:'POST',
   headers:{'content-type':'application/json',authorization:`Bearer ${JWT}`},body:JSON.stringify({tenantId:TENANT,source:'ai',question,history})}),env);
  return {status:res.status,body:await res.json(),calls};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}
const stored=(args,keep)=>ok({batchId:BATCH,proposals:args.p_proposals.flatMap((p,i)=>keep.includes(i+1)?[{id:`c0000000-0000-4000-8000-00000000000${i+1}`,kind:p.kind,
 targetId:p.payload.productId,payload:p.payload,before:{name:'x',declaration:null},status:'proposed'}]:[]),
 dropped:args.p_proposals.flatMap((p,i)=>keep.includes(i+1)?[]:[{index:i+1,hint:i===1?'no_change':'letters_not_in_line'}])});

test('an allergen list: letters from the lines, stored as the person; the declarations read under the caller and never sent to the model; the report under the answer',async()=>{
 const r=await chat(LIST,{record:args=>stored(args,[1,2,3])});
 assert.equal(r.status,200);
 const record=r.calls.find(c=>c.path==='/rest/v1/rpc/record_agent_proposals_v1');
 assert.equal(record.auth,'Bearer service-mock');
 assert.deepEqual(JSON.parse(record.body).p_proposals,[
  {kind:'product.allergens',payload:{productId:KOEFTE,letters:['A','C','I','J'],uncertain:[],sourceLine:'Köfte Classic: A, C, I, J + Soße nach Wahl',
   legend:{A:'gluten',C:'eggs',I:'celery',J:'mustard'},choice:'Soße nach Wahl'}},
  {kind:'product.allergens',payload:{productId:POMMES,letters:[],uncertain:[],sourceLine:'Pommes: keine',legend:{},none:true}},
  {kind:'product.allergens',payload:{productId:KNOBI,letters:['C','G','J'],uncertain:[{letters:['L'],text:'(L möglich)'}],sourceLine:'Knoblauchsoße: C, G, J (L möglich)',
   legend:{C:'eggs',G:'milk',J:'mustard',L:'sulphites'}}}],
  'Pommes filled in by its exact name; letters only from the lines, by meaning (I = Sellerie = celery, L = Sulfite)');
 const read=r.calls.find(c=>c.path==='/rest/v1/rpc/usta_allergen_read_v1');
 assert.equal(read.auth,`Bearer ${JWT}`,'the declarations are read under the person');
 assert.ok(r.calls.findIndex(c=>c.path==='/rest/v1/rpc/usta_allergen_read_v1')>r.calls.findIndex(c=>c.host==='api.anthropic.com'),'read only after the model mapped a list');
 const request=r.calls.find(c=>c.host==='api.anthropic.com').body;
 for(const leak of [KOEFTE,KNOBI,'declaration','\\"options\\"']) assert.ok(!request.includes(leak),`no ${leak} to the model`);
 assert.equal(r.body.proposals.length,3);
 assert.match(r.body.answer,/^Ich habe deine Liste zugeordnet\.\n\n3 von 3 Produkten übernommen – vollständig\./);
 assert.match(r.body.answer,/1 Produkt hat eine unsichere Angabe in Klammern/);
 assert.match(r.body.answer,/Noch ohne Allergenangaben und nicht in deiner Liste \(im Shop nicht bestellbar\): Krautsalat\./);
 assert.match(r.body.answer,/verbindlich sind die Spezifikationen der Lieferanten\.$/);
});

test('lines the database refused are named in the report, not twice; "no change" counts as already there',async()=>{
 const r=await chat(LIST,{record:args=>stored(args,[1])});
 assert.equal(r.body.proposals.length,1);
 assert.deepEqual(r.body.dropped,[],'not repeated in the hint of left-out proposals');
 assert.match(r.body.answer,/2 von 3 Produkten übernommen – fehlend: 1\./);
 assert.match(r.body.answer,/1 Produkt hat diese Angaben schon\./);
 assert.match(r.body.answer,/„Knoblauchsoße: C, G, J \(L möglich\)“: Buchstaben passen nicht zur Zeile – bitte prüfen/);
});

test('the read of the declarations fails: the list still becomes proposals (the database checks again)',async()=>{
 const r=await chat(LIST,{record:args=>stored(args,[1,2,3]),allergenRead:()=>ok({message:'down'},503)});
 assert.equal(r.status,200);
 assert.equal(JSON.parse(r.calls.find(c=>c.path==='/rest/v1/rpc/record_agent_proposals_v1').body).p_proposals.length,3);
 assert.match(r.body.answer,/3 von 3 Produkten übernommen/);
});

test('the first list without a legend: the default A–N is asked for with a one-click answer, nothing stored',async()=>{
 const r=await chat(LIST,{history:[],record:()=>{throw new Error('must not be stored')}});
 assert.equal(r.status,200);
 assert.equal(r.calls.some(c=>c.path==='/rest/v1/rpc/record_agent_proposals_v1'),false);
 assert.deepEqual([r.body.proposals,r.body.replies],[[],['Ja, Standard-Legende']]);
 assert.match(r.body.answer,/Ich lese die Buchstaben nach der Standard-Legende A–N: A = Gluten, .*I = Sellerie, .*Stimmt das\?/);
});
