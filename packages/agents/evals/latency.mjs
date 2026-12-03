#!/usr/bin/env node
// Usta's answer time (docs/USTA_TESTKUECHE.md "Antwortzeit"): a fixed set of typical owner questions against the
// invented Testküche, through the same agent code the Worker runs (kitchen.ts, sortiment.ts) with the real model, each
// question once per mode in the same round (so both modes see the same service speed):
//   before  one answer at once (no streaming): the person sees nothing until the whole answer is there; the database
//           reads one after the other as the Worker did (gate, reads, price basis, budget)
//   after   streamed (onPreview, answerStream.ts): the first checked sentence is what the person sees first; the budget
//           check and the price basis run next to the reads
// Measured per question: time to the model's first text (streamed only), time to the first words the person sees,
// time to the whole answer, model calls, tokens (uncached input, output incl. thinking, cache writes, cache reads) and
// the cost from prices.json (ai_price_table). The database is not real here: every read waits --db-ms (default 60 ms,
// a Worker-to-Supabase round trip) so the order of the reads shows; the gate is one such wait before everything.
//   ANTHROPIC_API_KEY=… node packages/agents/evals/latency.mjs [--repeat 3] [--db-ms 60] [--only orders] [--out file.json]
//     [--variants base,nothink]   nothink: the same request with thinking off (a lever to measure, not the Worker's)
//     [--provider fake]           plumbing only: a fake model, 0 €
//     [--provider vertex --project <id>]   Claude on Vertex AI in the EU (as the Worker in production), signed in with the
//                                 Application Default Credentials of this machine (gcloud auth application-default
//                                 login; a user or a service account); the token stays in memory
// The key is read from the environment only and never written anywhere; nothing but the Testküche's invented data
// goes to the model, and the output holds times, counts and the answers' length only (no answer text).
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {load} from '../tests/load.mjs';
import {callCostEur,configuredModels} from './lib/runner.mjs';
import {applyVariant,kitchenReads,loadTenant,sortimentReads} from './lib/tenant.mjs';

const HERE=dirname(fileURLToPath(import.meta.url));
const args=process.argv.slice(2).filter(a=>a!=='--');
const value=(name,fallback)=>{const i=args.indexOf(`--${name}`);return i>=0&&args[i+1]&&!args[i+1].startsWith('--')?args[i+1]:fallback};

export const QUESTIONS=[
 {id:'orders.day',agent:'orders',question:'Wie läuft der Tag heute bisher?'},
 {id:'orders.number',agent:'orders',question:'Was ist mit Bestellung 1006 los?'},
 {id:'orders.waiting',agent:'orders',question:'Welche Bestellungen warten gerade auf Annahme?'},
 {id:'orders.yesterday',agent:'orders',question:'Was war gestern los?'},
 {id:'sortiment.price',agent:'sortiment',question:'Was kostet bei uns der Ayran?'},
 {id:'sortiment.allergens',agent:'sortiment',question:'Bei welchen Produkten fehlen noch die Allergenangaben?'},
 {id:'sortiment.change',agent:'sortiment',question:'Setz den Preis vom Eistee auf 3,20 €.'},
];
export const MODES=['before','after'];

const sleep=ms=>new Promise(r=>setTimeout(r,ms));

// A model that reports the time of its first text and its billed tokens; variant nothink sends thinking off.
async function realModel(m,{agent,variant,key}){
 const configured=configuredModels();
 const chat=m.config.agentAiConfig({AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:key,AGENT_AI_MODEL:process.env.AGENT_AI_MODEL||configured.AGENT_AI_MODEL});
 if('refused' in chat)throw new Error(`model not configured: ${chat.refused}`);
 const fetchWith=variant==='nothink'?async(url,init)=>{
  const body=JSON.parse(init.body);body.thinking={type:'disabled'};
  return fetch(url,{...init,body:JSON.stringify(body)});
 }:undefined;
 return m.anthropic.createAnthropicAgentModel(chat.config,{timeoutMs:agent==='orders'?undefined:m.sortiment.SORTIMENT_TIMEOUT_MS,...(fetchWith?{fetch:fetchWith}:{})});
}
// The Application Default Credentials (GOOGLE_APPLICATION_CREDENTIALS or gcloud's file): an access token for Vertex,
// refreshed in memory; never printed or written. A user (authorized_user) bills its quota project (x-goog-user-project).
function adcTokenSource(m){
 const file=process.env.GOOGLE_APPLICATION_CREDENTIALS||join(homedir(),'.config/gcloud/application_default_credentials.json');
 if(!existsSync(file))throw new Error('keine Application Default Credentials (gcloud auth application-default login)');
 const adc=JSON.parse(readFileSync(file,'utf8'));
 if(adc.type==='service_account'){
  const account=m.knowledgeVertex.parseServiceAccount(JSON.stringify(adc));
  if(!account)throw new Error('ADC: Dienstkonto nicht lesbar');
  return {token:m.knowledgeVertex.serviceAccountTokenSource(account),quotaProject:null};
 }
 if(adc.type!=='authorized_user')throw new Error(`ADC vom Typ ${adc.type} wird nicht unterstützt`);
 let cached=null;
 const token=async()=>{
  if(cached&&cached.until>Date.now()+60000)return cached.token;
  const res=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},
   body:new URLSearchParams({grant_type:'refresh_token',client_id:adc.client_id,client_secret:adc.client_secret,refresh_token:adc.refresh_token})});
  if(!res.ok)throw new Error(`ADC: Token abgelehnt (${res.status})`);
  const body=await res.json();
  cached={token:body.access_token,until:Date.now()+(Number(body.expires_in)||3600)*1000};
  return cached.token;
 };
 return {token,quotaProject:adc.quota_project_id??null};
}
let adc=null;
async function vertexModel(m,{agent,variant,project}){
 adc??=adcTokenSource(m);
 const model=process.env.AGENT_AI_MODEL||configuredModels().AGENT_AI_MODEL||m.config.AGENT_DEFAULT_MODEL;
 const config={provider:'vertex',project,location:'eu',host:m.claudeVertex.VERTEX_CHAT_LOCATIONS.eu,model,serviceAccount:null};
 const doFetch=async(url,init)=>{
  const headers={...init.headers,...(adc.quotaProject?{'x-goog-user-project':adc.quotaProject}:{})};
  let body=init.body;
  if(variant==='nothink'&&String(url).includes('aiplatform')){const b=JSON.parse(body);b.thinking={type:'disabled'};body=JSON.stringify(b)}
  return fetch(url,{...init,headers,body});
 };
 return m.vertex.createVertexAgentModel(config,{fetch:doFetch,accessToken:adc.token,timeoutMs:agent==='orders'?undefined:m.sortiment.SORTIMENT_TIMEOUT_MS,
  onProviderError:f=>process.stderr.write(`Vertex: ${f.code} ${f.status??''} ${f.type??''}\n`)});
}
function fakeModel(){
 return {model:'fake:chat',async complete({onText}){
  await sleep(300);
  const text='Heute 10 Bestellungen. Drei warten auf Annahme.\nDie Zahlung von 1006 ist offen.';
  if(onText)for(const piece of text.match(/.{1,12}/gs)){await sleep(40);onText(piece)}
  return {text,toolCalls:[],model:'fake:chat',inputTokens:1000,outputTokens:60,cacheWriteTokens:0,cacheReadTokens:0};
 }};
}

// One question in one mode: {firstModelTextMs, firstWordsMs, totalMs, calls, tokens, costEur, ok, code, answerChars}.
export async function runQuestion(m,q,mode,{model,dbMs=60,tenant=applyVariant(loadTenant())}={}){
 const t0=performance.now();
 const at=()=>Math.round(performance.now()-t0);
 let firstModelText,firstWords;
 const calls=[];
 const db=async value=>{await sleep(dbMs);return value};
 const timed={model:model.model,async complete(input){
  const onText=input.onText?d=>{firstModelText??=at();input.onText(d)}:undefined;
  return model.complete({...input,...(onText?{onText}:{})});
 }};
 const budget=()=>db(true);
 // The Worker's gate (kitchen_agent_access_v1 / usta_sortiment_access_v1) is one round trip before everything.
 await sleep(dbMs);
 // after: the first budget check is already on its way next to the reads (firstBudgetCheckAhead in the Worker).
 let ahead=mode==='after'?budget():null;
 const usage={allow:()=>{const a=ahead;ahead=null;return a??budget()},record:async u=>{calls.push(u);await sleep(dbMs)}};
 const onPreview=mode==='after'?e=>{if(e.type==='delta')firstWords??=at()}:undefined;
 let result;
 if(q.agent==='orders'){
  const reads=kitchenReads(tenant);
  // before: the read tools of one turn one after the other (the Worker ran them in a row; the overview beside its read).
  let lastRead=Promise.resolve();
  const read=mode==='before'?f=>{const p=lastRead.then(()=>db(f()));lastRead=p.then(()=>undefined,()=>undefined);return p}:f=>db(f());
  result=await m.kitchen.answerKitchenQuestion({question:q.question,readOrders:n=>read(()=>reads.readOrders(n)),readOrdersOfDay:d=>read(()=>reads.readOrdersOfDay(d)),
   readDayOverview:d=>db(reads.readDayOverview(d)),now:reads.now,model:timed,usage,...(onPreview?{onPreview}:{})});
 }else{
  const reads=sortimentReads(tenant);
  // before: the price basis was read after the catalog (one more round trip in a row).
  let catalogDone=Promise.resolve();
  const read=()=>{const p=db(reads.read());catalogDone=p.then(()=>undefined,()=>undefined);return p};
  const readPriceBasis=mode==='before'?async()=>{await catalogDone;return db(reads.readPriceBasis())}:()=>db(reads.readPriceBasis());
  result=await m.sortiment.answerSortimentQuestion({question:q.question,read,readPriceBasis,model:timed,usage,...(onPreview?{onPreview}:{})});
 }
 const totalMs=at();
 const sum=k=>calls.reduce((s,u)=>s+u[k],0);
 return {id:q.id,agent:q.agent,mode,ok:result.ok,code:result.ok?undefined:result.code,firstModelTextMs:firstModelText??null,
  firstWordsMs:mode==='after'&&firstWords!==undefined?firstWords:totalMs,totalMs,calls:calls.length,
  inputTokens:sum('inputTokens'),outputTokens:sum('outputTokens'),cacheWriteTokens:sum('cacheWriteTokens'),cacheReadTokens:sum('cacheReadTokens'),
  costEur:calls.reduce((s,u)=>s+callCostEur(u),0),answerChars:result.ok?result.answer.length:0,model:calls[0]?.model??model.model};
}

const quantile=(xs,q)=>{const s=[...xs].sort((a,b)=>a-b);if(!s.length)return null;const i=(s.length-1)*q;const lo=Math.floor(i);return Math.round(s[lo]+(s[Math.ceil(i)]-s[lo])*(i-lo))};
export function summary(runs){
 const groups=new Map();
 for(const r of runs){const k=`${r.id}|${r.variant}|${r.mode}`;groups.set(k,[...(groups.get(k)??[]),r])}
 const rows=[...groups.values()].map(list=>{const r=list[0];const med=k=>quantile(list.map(x=>x[k]),0.5);
  return {id:r.id,variant:r.variant,mode:r.mode,n:list.length,ok:list.filter(x=>x.ok).length,firstWordsMs:med('firstWordsMs'),totalMs:med('totalMs'),
   firstModelTextMs:r.mode==='after'?quantile(list.map(x=>x.firstModelTextMs).filter(x=>x!==null),0.5):null,calls:med('calls'),
   inputTokens:med('inputTokens'),outputTokens:med('outputTokens'),cacheWriteTokens:med('cacheWriteTokens'),cacheReadTokens:med('cacheReadTokens'),
   costEur:list.reduce((s,x)=>s+x.costEur,0)/list.length}});
 const all=mode=>runs.filter(r=>r.mode===mode&&r.variant===runs[0].variant);
 return {rows,overall:Object.fromEntries(MODES.map(mode=>[mode,{firstWordsP50:quantile(all(mode).map(r=>r.firstWordsMs),0.5),firstWordsP90:quantile(all(mode).map(r=>r.firstWordsMs),0.9),
  totalP50:quantile(all(mode).map(r=>r.totalMs),0.5),totalP90:quantile(all(mode).map(r=>r.totalMs),0.9),
  costPerQuestionEur:all(mode).reduce((s,r)=>s+r.costEur,0)/Math.max(1,all(mode).length)}]))};
}

export function markdown(s){
 const sec=ms=>ms===null||ms===undefined?'–':(ms/1000).toFixed(2).replace('.',',')+' s';
 const lines=['| Frage | Variante | Modus | erste Worte | ganze Antwort | erster Modelltext | Aufrufe | Input / Output / Cache w / Cache r | € je Frage |','|---|---|---|---|---|---|---|---|---|'];
 for(const r of s.rows)lines.push(`| ${r.id} | ${r.variant} | ${r.mode} | ${sec(r.firstWordsMs)} | ${sec(r.totalMs)} | ${sec(r.firstModelTextMs)} | ${r.calls} | ${r.inputTokens} / ${r.outputTokens} / ${r.cacheWriteTokens} / ${r.cacheReadTokens} | ${r.costEur.toFixed(5).replace('.',',')} |`);
 lines.push('',`| Modus | erste Worte p50 / p90 | ganze Antwort p50 / p90 | € je Frage (Mittel) |`,'|---|---|---|---|');
 for(const [mode,o] of Object.entries(s.overall))lines.push(`| ${mode} | ${sec(o.firstWordsP50)} / ${sec(o.firstWordsP90)} | ${sec(o.totalP50)} / ${sec(o.totalP90)} | ${o.costPerQuestionEur.toFixed(5).replace('.',',')} |`);
 return lines.join('\n');
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
 const repeat=Number(value('repeat','3')),dbMs=Number(value('db-ms','60'));
 const variants=value('variants','base').split(',');
 const only=value('only');
 const provider=value('provider','anthropic'),fake=provider==='fake',project=value('project');
 const key=process.env.ANTHROPIC_API_KEY;
 if(provider==='anthropic'&&!key){console.error('ANTHROPIC_API_KEY setzen (nie in eine Datei), --provider vertex --project <id> oder --provider fake.');process.exit(2)}
 if(provider==='vertex'&&!project){console.error('--project <Google-Projekt-ID> fehlt.');process.exit(2)}
 const [kitchen,sortiment,config,anthropic,vertex,claudeVertex,knowledgeVertex]=await Promise.all([load('kitchen.ts'),load('sortiment.ts'),load('config.ts'),load('anthropic.ts'),
  load('vertex.ts'),load('../../knowledge/src/claude-vertex.ts'),load('../../knowledge/src/vertex.ts')]);
 const m={kitchen,sortiment,config,anthropic,vertex,claudeVertex,knowledgeVertex};
 if(provider==='vertex'){try{adc=adcTokenSource(m)}catch(error){console.error(error.message);process.exit(2)}}
 const questions=QUESTIONS.filter(q=>!only||q.agent===only||q.id.startsWith(only));
 const runs=[];
 for(let round=0;round<repeat;round++)for(const q of questions)for(const variant of variants){
  // Both modes back to back, the order alternating per round.
  for(const mode of round%2?[...MODES].reverse():MODES){
   const model=fake?fakeModel():provider==='vertex'?await vertexModel(m,{agent:q.agent,variant,project}):await realModel(m,{agent:q.agent,variant,key});
   const r={...await runQuestion(m,q,mode,{model,dbMs}),variant,round};
   runs.push(r);
   process.stderr.write(`[${round+1}/${repeat}] ${q.id} ${variant} ${mode}: erste Worte ${r.firstWordsMs} ms, gesamt ${r.totalMs} ms${r.ok?'':` (${r.code})`}\n`);
  }
 }
 const s=summary(runs);
 console.log(markdown(s));
 const out=value('out',`${HERE}/results/latency.json`);
 mkdirSync(dirname(out),{recursive:true});
 writeFileSync(out,JSON.stringify({at:new Date().toISOString(),dbMs,repeat,variants,runs,summary:s},null,1)+'\n');
 console.log(`\nErgebnis: ${out}`);
}
