// Pseudonymisation stays mandatory for every model call of Usta, in every area (owner's word of 03.11.2026): the gate
// (src/privacyGate.ts) inside the only provider (src/anthropic.ts) refuses a request with contact data or an
// identifier in clear text before anything is sent, and lets pseudonymised text through. No network, no real key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const gate=await load('privacyGate.ts');
const {createAnthropicAgentModel}=await load('anthropic.ts');
const {AgentModelError}=await load('model.ts');
const {createPseudonymSession}=await load('../../privacy/src/session.ts');

const CLEAR='Bitte Erika Mustermann anrufen: +49 170 2223334, erika.mustermann@example.invalid, IBAN DE89 3704 0044 0532 0130 00, Musterstraße 12, 50667 Köln, Kundennummer 4711-0815, id 0f000000-0000-4000-8000-000000000002.';

test('gate: finds every kind of clear value, by kind and count only (never the text)',()=>{
 const found=gate.clearValues([CLEAR]);
 const kinds=Object.fromEntries(found.map(f=>[f.kind,f.count]));
 for(const k of ['phone','email','iban','address','customerNumber','reference'])assert.ok(kinds[k]>=1,k);
 const error=new gate.NotPseudonymisedError(found);
 assert.doesNotMatch(error.message,/Erika|2223334|example\.invalid|DE89|Musterstra/);
 assert.deepEqual(gate.clearValues(['Wie viele Bestellungen hatte ich gestern? 12 Stück, 34,50 €, Nr. 34646, 2026-11-03T10:00:00Z']),[],'ordinary order talk passes');
});

test('gate: what a pseudonymisation session produced passes; the model\'s own answer echoed back is not ours to check',async()=>{
 const s=createPseudonymSession({entities:[{type:'customer',id:'c1',name:'Erika Mustermann',phone:'+49 170 2223334',email:'erika.mustermann@example.invalid'}]});
 const safe=s.pseudonymize(CLEAR);
 assert.deepEqual(gate.clearValues([safe]),[],safe);
 const context=s.pseudonymizeContext({orders:[{customerName:'Erika Mustermann',customerPhone:'+49 170 2223334',notes:'Klingeln bei Musterstraße 12',totalCents:2400}]});
 assert.doesNotThrow(()=>gate.assertPseudonymised([{role:'user',content:`<bestellungen>\n${JSON.stringify(context)}\n</bestellungen>\n\nFrage: ${safe}`},
  {role:'assistant',content:'raw',replay:[{type:'text',text:'Ruf +49 170 2223334 an'}]},{role:'user',content:'',toolResults:[{id:'t1',content:JSON.stringify(context)}]}]));
 assert.throws(()=>gate.assertPseudonymised([{role:'user',content:'Frage'},{role:'user',content:'',toolResults:[{id:'t1',content:'{"phone":"+49 170 2223334"}'}]}]),
  e=>e instanceof gate.NotPseudonymisedError && e.found[0].kind==='phone','a tool result in clear text');
 assert.throws(()=>gate.assertPseudonymised([{role:'assistant',content:'Erika: erika.mustermann@example.invalid'},{role:'user',content:'ok'}]),gate.NotPseudonymisedError,
  'an earlier turn of the chat (sent as text) is checked too');
});

const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
test('provider: a request with a clear value is refused before any request (no tokens billed); a pseudonymised one is sent',async()=>{
 const calls=[];
 const m=createAnthropicAgentModel({provider:'anthropic',apiKey:'test-key',model:'claude-haiku-5-5'},{fetch:async(url,init)=>{calls.push(JSON.parse(init.body));
  return json({id:'msg_1',type:'message',role:'assistant',model:'claude-haiku-5-5',content:[{type:'text',text:'Ok.'}],stop_reason:'end_turn',
   usage:{input_tokens:10,output_tokens:2}});}});
 await assert.rejects(m.complete({system:'S',messages:[{role:'user',content:`Frage: ${CLEAR}`}],tools:[],maxTokens:100}),
  e=>e instanceof AgentModelError && e.code==='model_input_not_pseudonymised' && e.inputTokens===0 && !/Erika|2223334/.test(e.message));
 assert.equal(calls.length,0,'nothing sent');
 const r=await m.complete({system:'S',messages:[{role:'user',content:'Frage: Wie viele Bestellungen hatte [KUNDE_1] heute?'}],tools:[],maxTokens:100});
 assert.equal(r.text,'Ok.');assert.equal(calls.length,1);
});
