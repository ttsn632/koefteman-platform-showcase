// AI usage metering client (src/metering.ts): the guard and recorder over the service-role RPCs of 202611011501, the
// retry time of a paused restaurant, and the usage hook of the admin chat (RAG part 2). Fake rpc, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const {aiRpcMeter,budgetRetrySeconds,meteredUsage}=await load('metering.ts');

function fakeRpc(answers={}){
 const calls=[];
 return {calls,rpc:async(name,args)=>{calls.push([name,args]);if(answers[name] instanceof Error)throw answers[name];return answers[name]??null}};
}

test('allows: passes the tenant, answers the decision; refused or odd answers stay refused (fail closed)',async()=>{
 const resetsAt='2026-12-01T00:00:00+01:00';
 let f=fakeRpc({ai_budget_allows_v1:{allowed:true,reason:null,usedEur:12,budgetEur:30,resetsAt}});
 assert.deepEqual(await aiRpcMeter(f.rpc).allows('t1'),{allowed:true,reason:null,usedEur:12,budgetEur:30,resetsAt});
 assert.deepEqual(f.calls,[['ai_budget_allows_v1',{p_tenant_id:'t1'}]]);
 f=fakeRpc({ai_budget_allows_v1:{allowed:false,reason:'budget_exhausted',message:'aufgebraucht',usedEur:30.4,budgetEur:30,resetsAt}});
 assert.deepEqual(await aiRpcMeter(f.rpc).allows('t1'),{allowed:false,reason:'budget_exhausted',message:'aufgebraucht',usedEur:30.4,budgetEur:30,resetsAt});
 for(const answer of [null,{},{allowed:'true'},{allowed:1},{allowed:false,reason:'something_new'}]){
  const d=await aiRpcMeter(fakeRpc({ai_budget_allows_v1:answer}).rpc).allows('t1');
  assert.equal(d.allowed,false,JSON.stringify(answer));
  assert.equal(d.reason,'budget_exhausted');
 }
 const tenant=await aiRpcMeter(fakeRpc({ai_budget_allows_v1:{allowed:false,reason:'tenant_suspended'}}).rpc).allows('t1');
 assert.equal(tenant.reason,'tenant_suspended');
 await assert.rejects(aiRpcMeter(fakeRpc({ai_budget_allows_v1:new Error('down')}).rpc).allows('t1'),/down/);
});

test('record: calls record_ai_usage_v1 with whole, non-negative token counts and the optional request id',async()=>{
 const f=fakeRpc({record_ai_usage_v1:{recorded:true}});
 const meter=aiRpcMeter(f.rpc);
 await meter.record({tenantId:'t1',feature:'embedding',model:'vertex:gemini-embedding-001',inputTokens:120.4});
 await meter.record({tenantId:'t1',feature:'chat',model:'vertex:claude-x',inputTokens:50,outputTokens:12,requestId:'chat:abc'});
 await meter.record({tenantId:'t1',feature:'chat',model:'vertex:claude-x',inputTokens:-3,outputTokens:-1});
 assert.deepEqual(f.calls,[
  ['record_ai_usage_v1',{p_tenant_id:'t1',p_feature:'embedding',p_model:'vertex:gemini-embedding-001',p_input_tokens:120,p_output_tokens:0,p_request_id:null}],
  ['record_ai_usage_v1',{p_tenant_id:'t1',p_feature:'chat',p_model:'vertex:claude-x',p_input_tokens:50,p_output_tokens:12,p_request_id:'chat:abc'}],
  ['record_ai_usage_v1',{p_tenant_id:'t1',p_feature:'chat',p_model:'vertex:claude-x',p_input_tokens:0,p_output_tokens:0,p_request_id:null}]]);
});

test('record: Usta\'s areas with cache writes and reads (whole, non-negative); without cache counts the old arguments only',async()=>{
 const f=fakeRpc({record_ai_usage_v1:{recorded:true}});
 const meter=aiRpcMeter(f.rpc);
 await meter.record({tenantId:'t1',feature:'agent.import',model:'anthropic:claude-sonnet-5-5',inputTokens:10,outputTokens:5,cacheWriteTokens:2000.4,cacheReadTokens:-1});
 await meter.record({tenantId:'t1',feature:'agent.orders',model:'anthropic:claude-haiku-5-5',inputTokens:10,cacheReadTokens:300});
 await meter.record({tenantId:'t1',feature:'receipt',model:'anthropic:claude-sonnet-5-5',inputTokens:10});
 assert.deepEqual(f.calls,[
  ['record_ai_usage_v1',{p_tenant_id:'t1',p_feature:'agent.import',p_model:'anthropic:claude-sonnet-5-5',p_input_tokens:10,p_output_tokens:5,p_request_id:null,p_cache_write_tokens:2000,p_cache_read_tokens:0}],
  ['record_ai_usage_v1',{p_tenant_id:'t1',p_feature:'agent.orders',p_model:'anthropic:claude-haiku-5-5',p_input_tokens:10,p_output_tokens:0,p_request_id:null,p_cache_write_tokens:0,p_cache_read_tokens:300}],
  ['record_ai_usage_v1',{p_tenant_id:'t1',p_feature:'receipt',p_model:'anthropic:claude-sonnet-5-5',p_input_tokens:10,p_output_tokens:0,p_request_id:null}]]);
});

test('budgetRetrySeconds: until the month ends, at most the cap, at least a minute; no reset time means the cap',()=>{
 const now=Date.parse('2026-11-30T23:00:00Z');
 assert.equal(budgetRetrySeconds({allowed:false,reason:'budget_exhausted',resetsAt:'2026-12-01T00:00:00Z'},21600,now),3600);
 assert.equal(budgetRetrySeconds({allowed:false,reason:'budget_exhausted',resetsAt:'2026-12-20T00:00:00Z'},21600,now),21600);
 assert.equal(budgetRetrySeconds({allowed:false,reason:'budget_exhausted',resetsAt:'2026-11-30T23:00:10Z'},21600,now),60);
 assert.equal(budgetRetrySeconds({allowed:false,reason:'budget_exhausted',resetsAt:'2026-11-01T00:00:00Z'},21600,now),60);
 assert.equal(budgetRetrySeconds({allowed:false,reason:'tenant_suspended'},21600,now),21600);
 assert.equal(budgetRetrySeconds({allowed:false,reason:'budget_exhausted',resetsAt:'kaputt'},21600,now),21600);
});

test('meteredUsage (chat hook): allow follows the guard; record stores the chat call and the question embedding',async()=>{
 const f=fakeRpc({ai_budget_allows_v1:{allowed:true,reason:null},record_ai_usage_v1:{recorded:true}});
 const usage=meteredUsage(aiRpcMeter(f.rpc));
 assert.equal(await usage.allow('t1'),true);
 assert.equal(await meteredUsage(aiRpcMeter(fakeRpc({ai_budget_allows_v1:{allowed:false,reason:'budget_exhausted'}}).rpc)).allow('t1'),false);
 await usage.record({tenantId:'t1',feature:'chat',model:'vertex:claude-x',inputTokens:50,outputTokens:12,embeddingModel:'vertex:gemini-embedding-001',embeddingTokens:9});
 await usage.record({tenantId:'t1',feature:'chat',model:'vertex:claude-x',inputTokens:5,outputTokens:1});
 await usage.record({tenantId:'t1',feature:'chat',model:'vertex:claude-x',inputTokens:5,outputTokens:1,embeddingModel:'vertex:gemini-embedding-001',embeddingTokens:0});
 const records=f.calls.filter(c=>c[0]==='record_ai_usage_v1').map(c=>[c[1].p_feature,c[1].p_model,c[1].p_input_tokens,c[1].p_output_tokens]);
 assert.deepEqual(records,[['chat','vertex:claude-x',50,12],['embedding','vertex:gemini-embedding-001',9,0],['chat','vertex:claude-x',5,1],['chat','vertex:claude-x',5,1]]);
 // No chat tokens (the model was not called): only the embedding is stored.
 const g=fakeRpc({record_ai_usage_v1:{recorded:true}});
 await meteredUsage(aiRpcMeter(g.rpc)).record({tenantId:'t1',feature:'chat',model:'vertex:claude-x',inputTokens:0,outputTokens:0,embeddingModel:'vertex:gemini-embedding-001',embeddingTokens:7});
 assert.deepEqual(g.calls.map(c=>[c[1].p_feature,c[1].p_input_tokens]),[['embedding',7]]);
});

test('meteredUsage (chat hook): a failing chat record does not drop the embedding record; the failure is still raised',async()=>{
 const stored=[];
 const meter={allows:async()=>({allowed:true,reason:null}),record:async r=>{if(r.feature==='chat')throw new Error('db down');stored.push(r)}};
 await assert.rejects(meteredUsage(meter).record({tenantId:'t1',feature:'chat',model:'vertex:claude-x',inputTokens:5,outputTokens:1,embeddingModel:'vertex:gemini-embedding-001',embeddingTokens:9}),/db down/);
 assert.deepEqual(stored.map(r=>[r.feature,r.inputTokens]),[['embedding',9]]);
});
