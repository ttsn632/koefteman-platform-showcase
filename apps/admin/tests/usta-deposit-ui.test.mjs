// Pfand on Usta's cards (docs/PFAND.md, docs/USTA_SORTIMENT.md "Pfand", migration 202611032302): a new product shows
// "Pfand 0,25 €", a change of an existing product's deposit shows before → after, and the hint under the answer names
// a deposit that was left out. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const sm=await loadModule('../src/sortimentAgentModel.ts');
const proposal=(kind,payload,before=null)=>sm.parseAgentProposal({id:'a0000000-0000-4000-8000-000000000001',kind,batchId:'b0000000-0000-4000-8000-000000000001',payload,before,status:'proposed'});

test('card and draft row: a new product with its Pfand, a deposit change before → after',()=>{
 const fanta=proposal('product.create',{name:'Fanta',priceCents:250,taxRate:19,isAvailable:true,depositCents:25});
 const card=sm.proposalApprovalCard(fanta,'x');
 assert.deepEqual(card.rows.find(r=>r.label==='Pfand'),{label:'Pfand',before:'—',after:'0,25 €'});
 assert.equal(card.rows.find(r=>r.label==='Preis').after,'2,50 €','the price without the deposit');
 assert.match(sm.draftRow(fanta).detail,/Pfand 0,25 €/);
 assert.equal(sm.proposalApprovalCard(proposal('product.create',{name:'Wasser',priceCents:150,taxRate:19,isAvailable:true}),'y').rows.some(r=>r.label==='Pfand'),false);
 const cola=proposal('product.update',{productId:'c0000000-0000-4000-8000-000000000001',changes:{depositCents:30}},{name:'Cola',depositCents:25});
 assert.deepEqual(sm.proposalApprovalCard(cola,'z').rows.find(r=>r.label==='Pfand'),{label:'Pfand',before:'0,25 €',after:'0,30 €'});
 assert.match(sm.draftRow(cola).detail,/Pfand 0,25 € → 0,30 €/);
 const off=proposal('product.update',{productId:'c0000000-0000-4000-8000-000000000001',changes:{depositCents:0}},{name:'Cola',depositCents:25});
 assert.deepEqual(sm.proposalApprovalCard(off,'w').rows.find(r=>r.label==='Pfand'),{label:'Pfand',before:'0,25 €',after:'kein Pfand'});
});

test('hint: a Pfand the text does not name, or outside 0–100 €, is named',()=>{
 const notice=sm.droppedNotice([{item:'Sprite',reason:'deposit_not_in_text'},{item:'Cola',reason:'invalid_deposit'}]);
 assert.match(notice,/„Sprite“: Pfand steht nicht in deinem Text/);
 assert.match(notice,/„Cola“: Pfand ungültig \(0–100 €\)/);
});
