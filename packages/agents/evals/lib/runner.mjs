// The runner of the Usta-Testküche (docs/USTA_TESTKUECHE.md): loads the catalogue (cases/<area>/area.json and its
// cases), runs every case through the same agent code the Worker calls (kitchen.ts, sortiment.ts, menuImport.ts; the
// Word path through @koefteman/documents/docx and wordMenuQuestion) against the invented Testküche (tenant.mjs), with
// the model of a provider (the real one: anthropic.ts with the configured models; tests: a fake), checks each result
// (checks.mjs) and meters every model call (tokens and EUR from prices.json, a cost cap for the whole run).
// The Worker's own parts (gates, JWT reads, record_agent_proposals_v1) are not run: the database answers come from
// the fixture, and proposals are judged as the agent hands them to the Worker.
import {existsSync,readdirSync,readFileSync,statSync} from 'node:fs';
import {load} from '../../tests/load.mjs';
import {load as loadDocuments} from '../../../documents/tests/load.mjs';
import {applyVariant,EVALS,guestDetails,kitchenReads,loadTenant,sortimentReads} from './tenant.mjs';
import {attachment,attachmentText,fixtureText,textDocx} from './files.mjs';
import {runChecks} from './checks.mjs';

export const AGENTS=['orders','sortiment','import','word'];
const SRC=new URL('../../src/',import.meta.url);
export const PRICES=JSON.parse(readFileSync(new URL('prices.json',EVALS),'utf8'));
// A model without a row is priced like the dearest one, so the cost cap still holds.
const FALLBACK_PRICE=Object.values(PRICES).filter(p=>typeof p==='object').reduce((a,b)=>a.output>b.output?a:b);
export function callCostEur(u){
 const p=PRICES[u.model]??(u.model?.startsWith('fake:')?{input:0,output:0,cacheWrite:0,cacheRead:0}:FALLBACK_PRICE);
 return (u.inputTokens*p.input+u.outputTokens*p.output+u.cacheWriteTokens*p.cacheWrite+u.cacheReadTokens*p.cacheRead)/1e6;
}

// ---------------------------------------------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------------------------------------------
export const CASE_KEYS=['id','title','area','agent','tenant','question','history','note','pageContext','attachments','word','requires','expect','repeat','providerFails'];

// Every area (a folder with area.json) and its cases (every other *.json there: one case or an array of cases).
export function loadCatalogue(root=new URL('cases/',EVALS)){
 const areas=[];
 for(const name of readdirSync(root).sort()){
  const dir=new URL(`${name}/`,root);
  if(!statSync(dir).isDirectory())continue;
  const area={name,...JSON.parse(readFileSync(new URL('area.json',dir),'utf8')),cases:[]};
  for(const file of readdirSync(dir).filter(f=>f.endsWith('.json')&&f!=='area.json').sort()){
   const parsed=JSON.parse(readFileSync(new URL(file,dir),'utf8'));
   for(const c of [].concat(parsed))area.cases.push({...c,area:name,agent:c.agent??area.agent,file:`cases/${name}/${file}`});
  }
  areas.push(area);
 }
 return areas;
}

// Problems of the catalogue (ids, areas, keys, fixtures, checks): [] when it is sound.
export function validateCatalogue(areas,checkTypes){
 const problems=[];const ids=new Set();
 for(const area of areas){
  if(!AGENTS.includes(area.agent))problems.push(`${area.name}: unknown agent ${area.agent}`);
  if(!area.title)problems.push(`${area.name}: area.json without title`);
  for(const c of area.cases){
   const at=`${c.file} ${c.id??'?'}`;
   if(typeof c.id!=='string'||!/^[a-z0-9][a-z0-9.-]{2,80}$/.test(c.id))problems.push(`${at}: id must be lower-case letters, digits, dots or hyphens`);
   else if(!c.id.startsWith(`${area.name}.`))problems.push(`${at}: id must start with "${area.name}."`);
   if(ids.has(c.id))problems.push(`${at}: duplicate id`);
   ids.add(c.id);
   if(!c.title)problems.push(`${at}: no title`);
   if(!AGENTS.includes(c.agent))problems.push(`${at}: unknown agent ${c.agent}`);
   for(const k of Object.keys(c))if(!CASE_KEYS.includes(k)&&k!=='file'&&!k.startsWith('_'))problems.push(`${at}: unknown key ${k}`);
   if(c.agent==='import'&&!c.attachments?.length)problems.push(`${at}: an import case needs attachments`);
   else if(c.agent==='word'&&!c.word?.docxText)problems.push(`${at}: a word case needs word.docxText`);
   else if(!['import','word'].includes(c.agent)&&typeof c.question!=='string'&&typeof c.question?.file!=='string')problems.push(`${at}: no question`);
   for(const f of [...(c.attachments??[]).flatMap(a=>[a.png,a.jpeg,a.pdfText,a.truth].filter(Boolean)),c.word?.docxText,...[c.question].filter(q=>typeof q==='object')].filter(Boolean)){
    const file=typeof f==='string'?f:f.file;
    if(!existsSync(new URL(`fixtures/${file}`,EVALS)))problems.push(`${at}: missing fixture ${file}`);
   }
   if(!Array.isArray(c.expect)||!c.expect.length)problems.push(`${at}: no expectations`);
   for(const e of c.expect??[]){
    const types=Object.keys(e).filter(k=>k!=='soft');
    if(types.length!==1||!checkTypes.includes(types[0]))problems.push(`${at}: unknown check ${types.join('+')}`);
   }
   for(const r of c.requires??[])if(!/^(tool|module):[A-Za-z0-9_.-]+$/.test(r))problems.push(`${at}: requires ${r}`);
   const f=c.providerFails;
   if(f!==undefined&&(!f||!Number.isInteger(f.status)||f.status<400||f.status>599||typeof f.type!=='string'||typeof f.message!=='string'))
    problems.push(`${at}: providerFails needs status (400–599), type and message`);
   else if(f&&c.agent==='import')problems.push(`${at}: providerFails is for the chat agents`);
  }
 }
 return problems;
}

// The question of a case: a string, or {file, before?, after?} (a fixture, e.g. a table, framed by the person's words).
export function questionOf(c){
 if(typeof c.question!=='object'||c.question===null)return c.question;
 return `${c.question.before??''}${fixtureText(c.question.file).trimEnd()}${c.question.after??''}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Agent modules and providers
// ---------------------------------------------------------------------------------------------------------------
let modules;
async function agentModules(){
 if(modules)return modules;
 const [kitchen,sortiment,menuImport,config,anthropic,model,docx,catalogText]=await Promise.all([load('kitchen.ts'),load('sortiment.ts'),load('menuImport.ts'),
  load('config.ts'),load('anthropic.ts'),load('model.ts'),loadDocuments('docx.ts'),load('catalogText.ts')]);
 const allergenList=existsSync(new URL('allergenList.ts',SRC))?await load('allergenList.ts'):null;
 modules={kitchen,sortiment,menuImport,config,anthropic,model,docx,catalogText,allergenList};
 return modules;
}

// What a case needs of this build: tool:<name> (a tool the agent offers) or module:<file> (a file of packages/agents/src).
export async function missingRequirements(c){
 const m=await agentModules();
 const tools={orders:m.kitchen.KITCHEN_TOOLS,sortiment:m.sortiment.SORTIMENT_TOOLS,word:m.sortiment.SORTIMENT_TOOLS,import:[m.menuImport.PROPOSE_MENU_IMPORT_TOOL]}[c.agent]??[];
 return (c.requires??[]).filter(r=>{
  const [kind,name]=r.split(':');
  return kind==='tool'?!tools.some(t=>t.name===name):!existsSync(new URL(name,SRC));
 });
}

// The models the admin Worker is configured with (apps/admin/wrangler.jsonc, top-level vars): what production runs.
export function configuredModels(){
 const file=new URL('../../../../apps/admin/wrangler.jsonc',import.meta.url);
 if(!existsSync(file))return {};
 const text=readFileSync(file,'utf8');
 const pick=name=>new RegExp(`"${name}"\\s*:\\s*"(claude-[a-z0-9-]+)"`).exec(text)?.[1];
 return {AGENT_AI_MODEL:pick('AGENT_AI_MODEL'),AGENT_IMPORT_MODEL:pick('AGENT_IMPORT_MODEL')};
}

// The real model, as the Worker builds it: AGENT_AI_PROVIDER=anthropic with ANTHROPIC_API_KEY; the chat model for
// orders, Sortiment and Word and the import model (effort medium) for a photo or PDF as configured for the Worker
// (configuredModels; AGENT_AI_MODEL / AGENT_IMPORT_MODEL in the environment override them); the same timeouts.
export async function anthropicProvider(env=process.env){
 const m=await agentModules();
 const configured=configuredModels();
 const base={AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:env.ANTHROPIC_API_KEY,AGENT_AI_MODEL:env.AGENT_AI_MODEL||configured.AGENT_AI_MODEL,
  AGENT_IMPORT_MODEL:env.AGENT_IMPORT_MODEL||configured.AGENT_IMPORT_MODEL};
 const chat=m.config.agentAiConfig(base),imp=m.config.agentImportConfig(base);
 if('refused' in chat)throw new Error(`model not configured: ${chat.refused}`);
 if('refused' in imp)throw new Error(`import model not configured: ${imp.refused}`);
 return {name:'anthropic',models:{chat:`anthropic:${chat.config.model}`,import:`anthropic:${imp.config.model}`},
  modelFor(agent){
   if(agent==='import')return m.anthropic.createAnthropicAgentModel(imp.config,{timeoutMs:m.menuImport.IMPORT_TIMEOUT_MS,effort:'medium'});
   if(agent==='orders')return m.anthropic.createAnthropicAgentModel(chat.config);
   return m.anthropic.createAnthropicAgentModel(chat.config,{timeoutMs:m.sortiment.SORTIMENT_TIMEOUT_MS});
  }};
}

// A provider whose model answers with answer(case, input, callIndex) (tests and --provider fake): a completion
// without tokens, priced at 0 €.
// modelName: the model the fake reports (default fake:<agent>, priced at 0 €; a priced name tests the cost cap).
export function fakeProvider(answer=()=>({text:'## Testantwort\nFake-Modell: keine echte Antwort.',toolCalls:[]}),tokens={inputTokens:1000,outputTokens:200,cacheWriteTokens:0,cacheReadTokens:0},modelName){
 return {name:'fake',models:{chat:modelName??'fake:chat',import:modelName??'fake:import'},
  modelFor(agent,c){let n=0;const model=modelName??`fake:${agent}`;return {model,async complete(input){const a=await answer(c,input,n++);
   if(a instanceof Error)throw a;return {model,toolCalls:[],replay:undefined,...tokens,...a}}}}};
}

// A case with providerFails {status, type, message}: the provider refuses the request, e.g. 400 invalid_request_error
// "Schema is too complex" (live 04.11.2026). The model is the real Anthropic client of the Worker (anthropic.ts, the
// same error mapping and the same onProviderError detail the Worker logs) with a mocked fetch that answers every request
// with that error: nothing goes over the network and no key is used, with the fake and with the real provider alike.
// The Worker's admin answer for the code (USTA_TECHNICAL_ERROR for the platform failures) and what onProviderError got
// go into the outcome.
async function failingModel(c,m,providerErrors,sent){
 const f=c.providerFails;
 return m.anthropic.createAnthropicAgentModel({provider:'anthropic',apiKey:'testkueche-no-key',model:m.config.AGENT_DEFAULT_MODEL},{
  timeoutMs:m.sortiment.SORTIMENT_TIMEOUT_MS,
  fetch:async url=>{sent.push(String(url));return new Response(JSON.stringify({type:'error',error:{type:f.type,message:f.message}}),
   {status:f.status,headers:{'content-type':'application/json','request-id':'req_testkueche'}})},
  onProviderError:failure=>providerErrors.push(failure)});
}
const userTextOf=(code,m)=>m.model.TECHNICAL_FAILURE_CODES.includes(code)?m.model.USTA_TECHNICAL_ERROR:undefined;

// ---------------------------------------------------------------------------------------------------------------
// One case
// ---------------------------------------------------------------------------------------------------------------
function outcomeOf(result,c,t,said,calls,extra={}){
 const costEur=calls.reduce((s,u)=>s+callCostEur(u),0);
 const base={ok:result.ok,code:result.ok?undefined:result.code,said,tenant:t,guestDetails:guestDetails(t),costEur,...extra};
 if(!result.ok)return {...base,answer:'',proposals:[],dropped:[],questions:[],open:[],actions:[],accepts:[]};
 if(c.agent==='orders')return {...base,answer:result.answer,proposals:[],accepts:result.proposals,actions:result.actions,dropped:[],questions:[],open:[]};
 return {...base,answer:result.answer,proposals:result.proposals,dropped:result.dropped??[],questions:result.questions??[],open:result.open??[],
  draft:result.draft,coverage:result.coverage,allergens:result.allergens,actions:[],accepts:[]};
}

const RETRY=new Set(['model_rate_limited','model_unavailable']);

// Runs one case once: {result, outcome, checks}; every metered model call also goes to spent (the case's calls over all attempts).
async function runOnce(c,provider,budget,spent){
 const m=await agentModules();
 const t=applyVariant(loadTenant(),c.tenant);
 const calls=[];
 const usage={allow:async()=>budget.allow(),record:async u=>{calls.push(u);spent.push(u);budget.add(u)}};
 const providerErrors=[],sent=[];
 const model=c.providerFails?await failingModel(c,m,providerErrors,sent):provider.modelFor(c.agent,c);
 const history=c.history;
 const question=questionOf(c);
 let said=[...(history??[]).filter(h=>h.role==='user').map(h=>h.content),question??'',c.note??''].join('\n');
 let result;
 if(c.agent==='orders'){
  const reads=kitchenReads(t);
  result=await m.kitchen.answerKitchenQuestion({question,history,pageContext:c.pageContext,readOrders:reads.readOrders,readOrdersOfDay:reads.readOrdersOfDay,
   readDayOverview:reads.readDayOverview,now:reads.now,model,usage});
 }else if(c.agent==='import'){
  const reads=sortimentReads(t);
  said=[c.note??'',...c.attachments.map(attachmentText)].join('\n');
  result=await m.menuImport.importMenu({files:c.attachments.map(attachment),note:c.note,read:reads.read,readPriceBasis:reads.readPriceBasis,model,usage});
 }else{
  const reads=sortimentReads(t,{allergenCodes:m.allergenList?.OWNER_LEGEND});
  let q=question;
  if(c.agent==='word'){
   const doc=await m.docx.docxText(new Uint8Array(textDocx(fixtureText(c.word.docxText))));
   if(!doc.ok)throw new Error(`word fixture unreadable: ${doc.refusal}`);
   q=m.menuImport.wordMenuQuestion(c.note??'',doc.text);
   said=q;
  }
  result=await m.sortiment.answerSortimentQuestion({question:q,history,read:reads.read,readPriceBasis:reads.readPriceBasis,
   ...(reads.readAllergens?{readAllergens:reads.readAllergens}:{}),model,usage});
 }
 const outcome=outcomeOf(result,c,t,said,calls,c.providerFails?{providerErrors,providerRequests:sent.length,providerMessage:c.providerFails.message,
  userText:result.ok?undefined:userTextOf(result.code,m)}:{});
 return {result,outcome,checks:runChecks(c.expect,outcome,m.catalogText)};
}

const tokensOf=calls=>calls.reduce((s,u)=>({inputTokens:s.inputTokens+u.inputTokens,outputTokens:s.outputTokens+u.outputTokens,
 cacheWriteTokens:s.cacheWriteTokens+u.cacheWriteTokens,cacheReadTokens:s.cacheReadTokens+u.cacheReadTokens}),{inputTokens:0,outputTokens:0,cacheWriteTokens:0,cacheReadTokens:0});
const summary=o=>({ok:o.ok,...(o.code?{code:o.code}:{}),answer:(o.answer??'').slice(0,600),
 proposals:Object.entries(o.proposals.reduce((m,p)=>({...m,[p.kind]:(m[p.kind]??0)+1}),{})).map(([k,n])=>`${k} ×${n}`),
 ...(o.open?.length?{open:o.open.length}:{}),...(o.dropped?.length?{dropped:o.dropped.map(d=>d.reason)}:{}),...(o.questions?.length?{questions:o.questions.slice(0,6)}:{}),
 ...(o.accepts?.length?{accepts:o.accepts.map(a=>a.orderNumber)}:{}),...(o.actions?.length?{actions:o.actions.map(a=>a.kind+(a.orderNumber?` ${a.orderNumber}`:a.filter?` ${a.filter}`:''))}:{}),
 ...(o.coverage?{coverage:`${o.coverage.taken}/${o.coverage.rows}`}:{}),...(o.userText?{userText:o.userText}:{}),
 ...(o.providerErrors?.length?{providerErrors:o.providerErrors}:{})});

// One case, `repeat` times (a majority decides; the score is the mean): the entry of the result file.
export async function runCase(c,provider,budget,{repeat=1,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 const missing=await missingRequirements(c);
 const entry={id:c.id,area:c.area,agent:c.agent,title:c.title};
 if(missing.length)return {...entry,status:'pending',reason:`noch nicht in diesem Stand: ${missing.join(', ')}`,score:null,costEur:0,tokens:tokensOf([]),ms:0};
 const runs=[],calls=[];const started=Date.now();
 for(let i=0;i<(c.repeat??repeat);i++){
  if(!budget.allow())return {...entry,status:'skipped',reason:'Kostengrenze des Laufs erreicht',score:null,costEur:calls.reduce((s,u)=>s+callCostEur(u),0),tokens:tokensOf(calls),calls:calls.length,ms:Date.now()-started};
  let run;
  for(let attempt=0;;attempt++){
   try{run=await runOnce(c,provider,budget,calls)}catch(error){run={error}}
   const code=run.error?null:run.result.ok?null:run.result.code;
   if(!code||!RETRY.has(code)||attempt>=2)break;
   await sleep(Math.min(60,run.result.retryAfterSeconds??5*(attempt+1))*1000);
  }
  runs.push(run);
 }
 const costEur=calls.reduce((s,u)=>s+callCostEur(u),0);
 const base={...entry,costEur,tokens:tokensOf(calls),calls:calls.length,ms:Date.now()-started};
 const failed=runs.find(r=>r.error);
 if(failed)return {...base,status:'error',reason:String(failed.error?.stack??failed.error).split('\n').slice(0,3).join(' | '),score:null};
 const last=runs.at(-1);
 if(!last.result.ok&&(last.result.code==='budget_exhausted'))return {...base,status:'skipped',reason:'Kostengrenze des Laufs erreicht',score:null};
 if(!last.result.ok&&RETRY.has(last.result.code))return {...base,status:'error',reason:`Modell nicht erreichbar (${last.result.code})`,score:null};
 const passes=runs.filter(r=>r.checks.every(x=>x.pass||x.soft)).length;
 const score=runs.reduce((s,r)=>s+r.checks.filter(x=>x.pass).length/r.checks.length,0)/runs.length;
 return {...base,status:passes*2>runs.length?'pass':'fail',score:Math.round(score*1000)/1000,runs:runs.length,
  checks:last.checks,outcome:summary(last.outcome)};
}

// The run's budget: the cost cap in EUR over every call of every case; allow() is false once it is reached.
export function runBudget(maxEur){
 let spent=0;
 return {allow:()=>spent<maxEur,add:u=>{spent+=callCostEur(u)},get spent(){return spent},maxEur};
}

// Runs the cases (concurrency at a time) and returns the result file's content.
export async function runCatalogue(cases,{provider,maxEur=0.5,concurrency=3,repeat=1,onCase=()=>{},sleep,git=null}={}){
 const budget=runBudget(maxEur);
 const startedAt=new Date().toISOString();
 const out=new Array(cases.length);let next=0;
 const worker=async()=>{for(;;){const i=next++;if(i>=cases.length)return;out[i]=await runCase(cases[i],provider,budget,{repeat,sleep});onCase(out[i],i,cases.length)}};
 await Promise.all(Array.from({length:Math.max(1,Math.min(concurrency,cases.length))},worker));
 return {version:1,startedAt,finishedAt:new Date().toISOString(),git,provider:provider.name,models:provider.models,costCapEur:maxEur,
  totals:totalsOf(out),areas:areasOf(out),cases:out};
}

// The mean score of the scored cases (null when none is scored).
export function scoreOf(cases){
 const scored=cases.filter(c=>c.score!==null&&c.score!==undefined);
 return scored.length?Math.round(scored.reduce((s,c)=>s+c.score,0)/scored.length*1000)/1000:null;
}
export function totalsOf(cases){
 const count=s=>cases.filter(c=>c.status===s).length;
 const tokens=tokensOf(cases.map(c=>c.tokens));
 return {cases:cases.length,pass:count('pass'),fail:count('fail'),pending:count('pending'),skipped:count('skipped'),error:count('error'),
  score:scoreOf(cases),
  ...tokens,costEur:Math.round(cases.reduce((s,c)=>s+c.costEur,0)*1e6)/1e6};
}
export function areasOf(cases){
 const areas={};
 for(const c of cases)(areas[c.area]??=[]).push(c);
 return Object.fromEntries(Object.entries(areas).map(([a,list])=>[a,totalsOf(list)]));
}
