// The switch for the AI that reads receipts and what it may read (src/receiptAi.ts): off by default, anthropic only with
// the key, vertex not available yet, anything else (also the former bedrock) refused; only classified receipts pass the
// gate, never a sensitive letter, a letter/document or an unclassified document; a budget refusal waits until the budget
// month ends.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const r=await load('receiptAi.ts');
const x=await load('extraction.ts');

test('switch: off unless DOCUMENT_AI_PROVIDER=anthropic with the key; vertex is not available yet; unknown values (bedrock) are refused',()=>{
 const outcome=input=>{const c=r.documentAiConfig(input);return c===null?'off':'problem' in c?c.problem:c.config.provider};
 assert.equal(outcome({}),'off');
 assert.equal(outcome({provider:' OFF ',anthropicApiKey:'k'}),'off');
 assert.equal(outcome({provider:'',anthropicApiKey:'k'}),'off','a key alone switches nothing on');
 assert.equal(outcome({provider:'anthropic'}),'missing_key');
 assert.equal(outcome({provider:'anthropic',anthropicApiKey:'k',model:'anthropic.claude-sonnet-5-5'}),'model_not_allowed');
 assert.equal(outcome({provider:'vertex',anthropicApiKey:'k'}),'vertex_not_available');
 for(const provider of ['bedrock','textract','openai'])assert.equal(outcome({provider,anthropicApiKey:'k'}),'unknown_provider',provider);
 assert.deepEqual(r.documentAiConfig({provider:' Anthropic ',anthropicApiKey:'sk-ant-1'}),{config:{provider:'anthropic',anthropic:{apiKey:'sk-ant-1',model:'claude-sonnet-5-5'}}});
 assert.deepEqual([...r.DOCUMENT_AI_PROVIDERS],['off','anthropic','vertex']);
 const {config}=r.documentAiConfig({provider:'anthropic',anthropicApiKey:'sk-ant-1',model:'claude-opus-5-5'});
 assert.equal(r.createReceiptExtractor(config,x.categoriesFor([])).id,'anthropic');
 const shown=r.documentAiDescription(config);
 assert.deepEqual(shown,{provider:'anthropic',service:'Claude (Anthropic API)',model:'claude-opus-5-5',location:'außerhalb der EU (Anthropic, global)'});
 assert.doesNotMatch(JSON.stringify(shown),/sk-ant/,'the key is never shown');
});

test('receipt gate: invoices, receipts and credit notes pass; unclassified documents, sensitive letters, letters and other documents never',()=>{
 const gate=d=>{const g=r.receiptGate({sensitive:false,documentType:'receipt',fileName:'scan.pdf',...d});return g.ok?'ok':g.refusal};
 for(const documentType of ['invoice','receipt','credit_note','receipt_unspecified'])assert.equal(gate({documentType}),'ok',documentType);
 assert.equal(gate({documentType:null}),'unclassified','without a type nothing is sent');
 for(const documentType of ['letter','document','something'])assert.equal(gate({documentType}),'not_receipt',documentType);
 assert.equal(gate({sensitive:true,documentType:'invoice'}),'sensitive');
 assert.equal(gate({fileName:'Krankmeldung_Oktober.pdf'}),'sensitive','a file name pointing at a sensitive letter');
 assert.equal(gate({fileName:'Bussgeldbescheid.jpg',documentType:null}),'sensitive');
 assert.equal(gate({fileName:null}),'ok');
 assert.deepEqual([...r.RECEIPT_TYPES],['invoice','receipt','credit_note','receipt_unspecified']);
});

test('budget refusal: the document waits until the budget month ends, at most an hour, at least a minute',()=>{
 const now=Date.parse('2026-11-30T22:00:00Z');
 assert.equal(r.budgetRetrySeconds({allowed:false,resetsAt:'2026-11-30T22:30:00Z'},now),1800);
 assert.equal(r.budgetRetrySeconds({allowed:false,resetsAt:'2026-12-31T23:00:00Z'},now),3600);
 assert.equal(r.budgetRetrySeconds({allowed:false,resetsAt:'2026-11-30T22:00:10Z'},now),60);
 assert.equal(r.budgetRetrySeconds({allowed:false},now),3600);
 assert.equal(r.budgetRetrySeconds({allowed:false,resetsAt:'kaputt'},now),3600);
});
