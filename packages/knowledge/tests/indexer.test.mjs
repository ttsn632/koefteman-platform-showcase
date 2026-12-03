// Indexer of the Wissenskern (src/indexer.ts), driven by the outbox runner (packages/integrations/src/outbox.ts) as
// the Worker will run it: removals always run; nothing is embedded without an embedding provider AND a
// pseudonymisation hook; only the pseudonymised text reaches the embedder, the stored chunk keeps the original;
// letters and other kinds are not admitted yet; unchanged documents are skipped; provider errors map to outcomes; the AI
// budget is asked before the embedding and its tokens are recorded after it (metering.ts).
// Fake store, fake embedder, fake meter, synthetic data, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';
import {load as loadIntegrations} from '../../integrations/tests/load.mjs';

const {knowledgeIndexHandler:indexHandler,knowledgeRpcStore,DOCUMENT_INDEXABLE,DISABLED_RETRY_SECONDS,MAX_CHUNKS_PER_DOCUMENT,BUDGET_RETRY_SECONDS}=await load('indexer.ts');
const {EmbeddingError}=await load('embeddings.ts');
const {CHUNKER_VERSION}=await load('chunker.ts');
const {runOutbox}=await loadIntegrations('outbox.ts');

const HASH='a'.repeat(64);
const pages=[{page:1,text:'Metro Deutschland GmbH\nAnsprechpartner Max Mustermann\nTomaten 12,00 EUR'},{page:2,text:'Summe 12,00 EUR'}];
const indexable=(documentType='invoice',textHash=HASH)=>({indexable:true,subjectType:'accounting_document',subjectId:'d1',subject:{documentType,textHash,pages}});
const job=(over={})=>({id:'j1',tenantId:'t1',provider:'knowledge',kind:DOCUMENT_INDEXABLE,subjectType:'accounting_document',subjectId:'d1',payload:{},attempts:1,maxAttempts:8,leaseToken:'l',...over});

function fakeStore(subject,state={chunks:0,sourceTextHash:null,embeddingModel:null,chunkerVersion:null,consistent:true},replaceAnswer){
 const calls=[];
 return {calls,
  subject:async(...a)=>{calls.push(['subject',...a]);return subject},
  state:async(...a)=>{calls.push(['state',...a]);return state},
  replace:async input=>{calls.push(['replace',input]);return replaceAnswer??{stored:true,chunks:input.chunks.length}},
  remove:async(...a)=>{calls.push(['remove',...a]);return 3}};
}
function fakeEmbedder(fail){
 const seen=[];
 return {seen,model:'fake:embedder-1',dimensions:3072,embed:async(texts,purpose)=>{seen.push({texts,purpose});if(fail)throw fail;
  return {vectors:texts.map((_,i)=>Array(3072).fill(i/10)),tokenCounts:texts.map(t=>t.length)}}};
}
// A meter with budget left, recording what it is told.
function fakeMeter(decision={allowed:true,reason:null},recordFails){
 const calls=[];
 return {calls,allows:async tenantId=>{calls.push(['allows',tenantId]);return decision},
  record:async usage=>{calls.push(['record',usage]);if(recordFails)throw new Error('db down')}};
}
// The handler with a meter that has budget left, unless the test passes its own.
const knowledgeIndexHandler=options=>indexHandler({meter:fakeMeter(),...options});
const pseudo=async({text})=>({text:text.replace(/Max Mustermann/g,'PERSON_A')});
async function run(handler,j=job()){
 const finished=[];
 await runOutbox({store:{claim:async()=>[j],finish:async(_,r)=>{finished.push(r);return r.outcome}},handlers:{[DOCUMENT_INDEXABLE]:handler}});
 return finished[0];
}

test('indexes: chunks pseudonymised, embedded as documents, stored with the original wording, model and chunker version',async()=>{
 const store=fakeStore(indexable()),embedder=fakeEmbedder();
 const result=await run(knowledgeIndexHandler({store,embedder,pseudonymize:pseudo}));
 assert.deepEqual(result,{outcome:'succeeded',detail:{action:'indexed',chunks:2,pages:2,tokens:embedder.seen[0].texts.join('').length}});
 assert.equal(embedder.seen.length,1);
 assert.equal(embedder.seen[0].purpose,'document');
 assert.doesNotMatch(JSON.stringify(embedder.seen),/Mustermann/,'the embedder never sees the name');
 assert.match(embedder.seen[0].texts[0],/PERSON_A/);
 const [,input]=store.calls.find(c=>c[0]==='replace');
 assert.equal(input.tenantId,'t1');
 assert.equal(input.textHash,HASH);
 assert.equal(input.embeddingModel,'fake:embedder-1');
 assert.equal(input.chunkerVersion,CHUNKER_VERSION);
 assert.deepEqual(input.chunks.map(c=>[c.page,c.index,c.content]),[[1,0,pages[0].text],[2,1,'Summe 12,00 EUR']]);
 assert.equal(input.chunks[0].embedding.length,3072);
 assert.equal(input.chunks[0].tokenCount,embedder.seen[0].texts[0].length);
});

test('the gate: without embedder or without pseudonymisation nothing is sent; the job waits without counting',async()=>{
 for(const options of [{embedder:null,pseudonymize:pseudo},{embedder:fakeEmbedder(),pseudonymize:null},{}]){
  const store=fakeStore(indexable());
  const result=await run(knowledgeIndexHandler({store,...options}));
  assert.equal(result.outcome,'deferred');
  assert.equal(result.retryAfterSeconds,DISABLED_RETRY_SECONDS);
  assert.match(result.errorCode,/^(embeddings_disabled|pseudonymization_missing)$/);
  assert.ok(!store.calls.some(c=>c[0]==='replace'||c[0]==='remove'),'nothing stored or removed');
  if(options.embedder)assert.equal(options.embedder.seen.length,0,'embedder not called');
 }
});

test('removals run without embedder: not indexable (any reason) or a kind not admitted yet (letters)',async()=>{
 for(const reason of ['missing','sensitive','rejected','no_text']){
  const store=fakeStore({indexable:false,reason,subjectType:'accounting_document',subjectId:'d1'});
  const result=await run(knowledgeIndexHandler({store}));
  assert.deepEqual(result,{outcome:'succeeded',detail:{action:'removed',reason,chunks:3}});
  assert.deepEqual(store.calls.at(-1),['remove','t1','accounting_document','d1']);
 }
 for(const documentType of ['letter','document',null]){
  const store=fakeStore(indexable(documentType)),embedder=fakeEmbedder();
  const result=await run(knowledgeIndexHandler({store,embedder,pseudonymize:pseudo}));
  assert.deepEqual(result.detail,{action:'removed',reason:'not_admitted',chunks:3},String(documentType));
  assert.equal(embedder.seen.length,0,'a letter is never embedded');
 }
});

test('unchanged text, model and chunker: skipped without embedding; a changed model or chunker re-embeds',async()=>{
 const same={chunks:2,sourceTextHash:HASH,embeddingModel:'fake:embedder-1',chunkerVersion:CHUNKER_VERSION,consistent:true};
 let embedder=fakeEmbedder();
 assert.deepEqual(await run(knowledgeIndexHandler({store:fakeStore(indexable(),same),embedder,pseudonymize:pseudo})),{outcome:'skipped',detail:{action:'unchanged',chunks:2}});
 assert.equal(embedder.seen.length,0);
 for(const state of [{...same,embeddingModel:'fake:other'},{...same,chunkerVersion:0},{...same,sourceTextHash:'b'.repeat(64)},{...same,consistent:false}]){
  embedder=fakeEmbedder();
  assert.equal((await run(knowledgeIndexHandler({store:fakeStore(indexable(),state),embedder,pseudonymize:pseudo}))).outcome,'succeeded');
  assert.equal(embedder.seen.length,1);
 }
});

test('pseudonymisation refuses: nothing embedded, the document\'s chunks are removed',async()=>{
 const store=fakeStore(indexable()),embedder=fakeEmbedder();
 const result=await run(knowledgeIndexHandler({store,embedder,pseudonymize:async({page})=>page===2?{refused:'unsafe'}:{text:'ok'}}));
 assert.equal(result.outcome,'skipped');
 assert.equal(result.errorCode,'pseudonymization_refused');
 assert.equal(embedder.seen.length,0);
 assert.ok(store.calls.some(c=>c[0]==='remove'));
 const blank=await run(knowledgeIndexHandler({store:fakeStore(indexable()),embedder,pseudonymize:async()=>({text:'  '})}));
 assert.equal(blank.errorCode,'pseudonymization_refused','an empty answer counts as a refusal');
});

test('the database refuses at store time (left the store, text changed meanwhile): nothing left to do',async()=>{
 for(const reason of ['not_indexable','stale']){
  const result=await run(knowledgeIndexHandler({store:fakeStore(indexable(),undefined,{stored:false,reason}),embedder:fakeEmbedder(),pseudonymize:pseudo}));
  assert.deepEqual(result,{outcome:'skipped',detail:{action:reason,chunks:0}});
 }
});

test('provider errors: rate limit pauses the tenant, temporary errors retry, a refused text fails; no content in results',async()=>{
 const cases=[[new EmbeddingError('embedding_rate_limited',{status:429,retryAfterSeconds:30}),'deferred'],
  [new EmbeddingError('embedding_unavailable',{status:503}),'retry'],[new EmbeddingError('embedding_auth',{status:403}),'retry'],
  [new EmbeddingError('embedding_invalid_response'),'retry'],[new EmbeddingError('embedding_rejected',{status:400}),'failed']];
 for(const [error,outcome] of cases){
  const store=fakeStore(indexable());
  const result=await run(knowledgeIndexHandler({store,embedder:fakeEmbedder(error),pseudonymize:pseudo}));
  assert.equal(result.outcome,outcome,error.code);
  assert.equal(result.errorCode,error.code);
  assert.doesNotMatch(JSON.stringify(result),/Mustermann|Tomaten|Metro/);
  assert.ok(!store.calls.some(c=>c[0]==='replace'));
 }
 const paused=await run(knowledgeIndexHandler({store:fakeStore(indexable()),embedder:fakeEmbedder(cases[0][0]),pseudonymize:pseudo}));
 assert.equal(paused.retryAfterSeconds,30);
 // A wrong answer from the provider (other dimension) is caught before storing.
 const short={model:'fake:short',dimensions:3072,embed:async texts=>({vectors:texts.map(()=>[0.1]),tokenCounts:texts.map(()=>1)})};
 assert.equal((await run(knowledgeIndexHandler({store:fakeStore(indexable()),embedder:short,pseudonymize:pseudo}))).errorCode,'embedding_invalid_response');
 const otherModel={...fakeEmbedder(),dimensions:768};
 assert.equal((await run(knowledgeIndexHandler({store:fakeStore(indexable()),embedder:otherModel,pseudonymize:pseudo}))).errorCode,'embedding_dimensions');
 // A store that throws is a temporary error of the runner, without its text.
 const broken={...fakeStore(indexable()),subject:async()=>{throw new Error('connection reset Mustermann')}};
 const thrown=await run(knowledgeIndexHandler({store:broken}));
 assert.equal(thrown.outcome,'retry');
 assert.doesNotMatch(JSON.stringify(thrown),/Mustermann/);
});

test('unknown subject types fail; the RPC store calls the service-role functions with their parameters',async()=>{
 assert.equal((await run(knowledgeIndexHandler({store:fakeStore(indexable())}),job({subjectType:'order'}))).errorCode,'unknown_subject');
 const calls=[];
 const store=knowledgeRpcStore(async(name,args)=>{calls.push([name,args]);return name==='delete_knowledge_chunks_v1'?{deleted:2}:{ok:true}});
 await store.subject('t','accounting_document','d');
 await store.state('t','accounting_document','d');
 await store.replace({tenantId:'t',subjectType:'accounting_document',subjectId:'d',textHash:HASH,embeddingModel:'m',chunkerVersion:1,chunks:[]});
 assert.equal(await store.remove('t','accounting_document','d'),2);
 const ids={p_tenant_id:'t',p_subject_type:'accounting_document',p_subject_id:'d'};
 assert.deepEqual(calls,[['knowledge_subject_v1',ids],['knowledge_chunk_state_v1',ids],
  ['replace_knowledge_chunks_v1',{...ids,p_text_hash:HASH,p_embedding_model:'m',p_chunker_version:1,p_chunks:[]}],['delete_knowledge_chunks_v1',ids]]);
});

test('more than 2000 chunks: failed before pseudonymise or embed, no content in the result',async()=>{
 assert.equal(MAX_CHUNKS_PER_DOCUMENT,2000);
 const many=Array.from({length:MAX_CHUNKS_PER_DOCUMENT+1},(_,i)=>({page:i+1,text:`Zeile ${i+1}`}));
 const store=fakeStore({indexable:true,subjectType:'accounting_document',subjectId:'d1',subject:{documentType:'invoice',textHash:HASH,pages:many}});
 const embedder=fakeEmbedder();
 let pseudoCalls=0;
 const result=await run(knowledgeIndexHandler({store,embedder,pseudonymize:async(input)=>{pseudoCalls++;return pseudo(input);}}));
 assert.equal(result.outcome,'failed');
 assert.equal(result.errorCode,'too_many_chunks');
 assert.match(result.message,/Abschnitte/);
 assert.equal(pseudoCalls,0);
 assert.equal(embedder.seen.length,0);
 assert.ok(!store.calls.some(c=>c[0]==='replace'||c[0]==='remove'));
 assert.doesNotMatch(JSON.stringify(result),/Zeile/);
 const atCap=Array.from({length:MAX_CHUNKS_PER_DOCUMENT},(_,i)=>({page:i+1,text:`Ok ${i+1}`}));
 const okStore=fakeStore({indexable:true,subjectType:'accounting_document',subjectId:'d1',subject:{documentType:'invoice',textHash:HASH,pages:atCap}});
 const okEmbedder=fakeEmbedder();
 assert.equal((await run(knowledgeIndexHandler({store:okStore,embedder:okEmbedder,pseudonymize:pseudo}))).outcome,'succeeded');
 assert.equal(okEmbedder.seen[0].texts.length,MAX_CHUNKS_PER_DOCUMENT);
});

test('metering: the budget is asked right before the embedding, the tokens are recorded after it (model, feature, tenant)',async()=>{
 const meter=fakeMeter(),embedder=fakeEmbedder();
 const result=await run(indexHandler({store:fakeStore(indexable()),embedder,pseudonymize:pseudo,meter}));
 assert.equal(result.outcome,'succeeded');
 const tokens=embedder.seen[0].texts.join('').length;
 assert.deepEqual(meter.calls,[['allows','t1'],['record',{tenantId:'t1',feature:'embedding',model:'fake:embedder-1',inputTokens:tokens}]]);
 assert.doesNotMatch(JSON.stringify(meter.calls),/Mustermann|Tomaten|PERSON_A/,'no text reaches the meter');
 // Nothing to embed (unchanged, removed, refused by pseudonymisation): the meter is not asked.
 const same={chunks:2,sourceTextHash:HASH,embeddingModel:'fake:embedder-1',chunkerVersion:CHUNKER_VERSION,consistent:true};
 for(const options of [{store:fakeStore(indexable(),same)},{store:fakeStore({indexable:false,reason:'missing'})},{store:fakeStore(indexable('letter'))},
  {store:fakeStore(indexable()),pseudonymize:async()=>({refused:'x'})}]){
  const quiet=fakeMeter();
  await run(indexHandler({embedder:fakeEmbedder(),pseudonymize:pseudo,...options,meter:quiet}));
  assert.deepEqual(quiet.calls,[]);
 }
});

test('metering: without a meter nothing is embedded; the job waits without counting',async()=>{
 for(const meter of [null,undefined]){
  const store=fakeStore(indexable()),embedder=fakeEmbedder();
  const result=await run(indexHandler({store,embedder,pseudonymize:pseudo,meter}));
  assert.deepEqual([result.outcome,result.errorCode,result.retryAfterSeconds],['deferred','ai_metering_missing',DISABLED_RETRY_SECONDS]);
  assert.equal(embedder.seen.length,0);
  assert.ok(!store.calls.some(c=>c[0]==='replace'||c[0]==='remove'));
 }
});

test('metering: budget used up or restaurant suspended: no model call, the tenant pauses until month end (at most 6 h)',async()=>{
 const soon=new Date(Date.now()+3600*1000).toISOString(),later=new Date(Date.now()+20*86400*1000).toISOString();
 const message='Das KI-Budget für diesen Monat ist aufgebraucht (30.00 von 30.00 €).';
 for(const [decision,errorCode,retry] of [
  [{allowed:false,reason:'budget_exhausted',message,usedEur:30,budgetEur:30,resetsAt:later},'ai_budget_exhausted',BUDGET_RETRY_SECONDS],
  [{allowed:false,reason:'budget_exhausted',resetsAt:soon},'ai_budget_exhausted',3600],
  [{allowed:false,reason:'tenant_suspended',message:'gesperrt'},'ai_tenant_suspended',BUDGET_RETRY_SECONDS]]){
  const store=fakeStore(indexable()),embedder=fakeEmbedder(),meter=fakeMeter(decision);
  const result=await run(indexHandler({store,embedder,pseudonymize:pseudo,meter}));
  assert.equal(result.outcome,'deferred');
  assert.equal(result.errorCode,errorCode);
  assert.ok(Math.abs(result.retryAfterSeconds-retry)<=2,`retry ${result.retryAfterSeconds} vs ${retry}`);
  assert.equal(result.message,decision.message??'Das KI-Budget dieses Betriebs ist aufgebraucht; der Beleg wird aufgenommen, sobald wieder Budget da ist.');
  assert.equal(embedder.seen.length,0,'model called despite refusal');
  assert.ok(!meter.calls.some(c=>c[0]==='record'));
  assert.ok(!store.calls.some(c=>c[0]==='replace'||c[0]==='remove'),'stored chunks untouched');
 }
 assert.equal(BUDGET_RETRY_SECONDS,6*3600);
});

test('metering: a failed record does not lose the paid embedding; the result says so; failures without paid calls record nothing',async()=>{
 const store=fakeStore(indexable()),meter=fakeMeter(undefined,true);
 const result=await run(indexHandler({store,embedder:fakeEmbedder(),pseudonymize:pseudo,meter}));
 assert.equal(result.outcome,'succeeded');
 assert.equal(result.detail.usageRecorded,false);
 assert.ok(store.calls.some(c=>c[0]==='replace'));
 const failing=fakeMeter();
 await run(indexHandler({store:fakeStore(indexable()),embedder:fakeEmbedder(new EmbeddingError('embedding_unavailable',{status:503})),pseudonymize:pseudo,meter:failing}));
 assert.deepEqual(failing.calls.map(c=>c[0]),['allows']);
 // A guard that cannot answer (database down) is a temporary error of the runner: no model call.
 const embedder=fakeEmbedder();
 const down={allows:async()=>{throw new Error('connection reset')},record:async()=>{}};
 assert.equal((await run(indexHandler({store:fakeStore(indexable()),embedder,pseudonymize:pseudo,meter:down}))).outcome,'retry');
 assert.equal(embedder.seen.length,0);
});

test('metering: calls paid before an embedding failure are recorded (partial failure, rejected answer); no text in the record',async()=>{
 const partial=(error,billed)=>({model:'fake:embedder-1',dimensions:3072,embed:async()=>{throw new EmbeddingError(error.code,{...error,billedTokens:billed})}});
 const cases=[
  [partial({code:'embedding_rate_limited',status:429,retryAfterSeconds:30},120),'deferred',120],
  [partial({code:'embedding_unavailable',status:503},45),'retry',45],
  [partial({code:'embedding_rejected',status:400},7),'failed',7],
  // A complete answer the indexer rejects (one vector too few): every call was paid.
  [{model:'fake:embedder-1',dimensions:3072,embed:async texts=>({vectors:[Array(3072).fill(0)],tokenCounts:texts.map(()=>11)})},'retry',22],
 ];
 for(const [embedder,outcome,tokens] of cases){
  const meter=fakeMeter(),store=fakeStore(indexable());
  const result=await run(indexHandler({store,embedder,pseudonymize:pseudo,meter}));
  assert.equal(result.outcome,outcome);
  assert.equal(result.detail?.usageRecorded,undefined);
  assert.deepEqual(meter.calls,[['allows','t1'],['record',{tenantId:'t1',feature:'embedding',model:'fake:embedder-1',inputTokens:tokens}]]);
  assert.doesNotMatch(JSON.stringify(meter.calls)+JSON.stringify(result),/Mustermann|Tomaten|PERSON_A/);
  assert.ok(!store.calls.some(c=>c[0]==='replace'));
 }
 const failingRecord=fakeMeter(undefined,true);
 const result=await run(indexHandler({store:fakeStore(indexable()),embedder:partial({code:'embedding_unavailable',status:503},45),pseudonymize:pseudo,meter:failingRecord}));
 assert.deepEqual([result.outcome,result.detail.usageRecorded],['retry',false]);
});
