// Usta's price from the cost in the admin (docs/USTA_SORTIMENT.md "Preis aus dem Einkaufspreis"): the card of a price
// proposal shows the calculation line and says the price follows the person's formula; it is only a proposal ("Annehmen"
// as before). Proposals left out say why (no cost → asks for the purchase price). Sortiment → Kalkulation edits the
// formula's factor and payment costs (set_price_formula_v1, defaults 3 and 7 % without a row). jsdom; mocked client.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {loadModule} from './load-module.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {JSDOM}=require('jsdom');
const {createElement:h}=await import(import.meta.resolve('react'));
const {renderToStaticMarkup}=await import(import.meta.resolve('react-dom/server'));
const sm=await loadModule('../src/sortimentAgentModel.ts');
const ui=await loadModule('../src/ui/AgentMessages.tsx');
const m=await loadModule('../src/calculationModel.ts');

const BATCH='b0000000-0000-4000-8000-000000000003',KOEFTE='d0000000-0000-4000-8000-000000000001';
const LINE='Wareneinsatz 3,20 € + 7 % MwSt. = 3,42 € × 3 = 10,26 € + 7 % = 10,98 € → 11,00 €';
const update={id:'c0000000-0000-4000-8000-000000000001',kind:'product.update',batchId:BATCH,payload:{productId:KOEFTE,changes:{priceCents:1100}},
 before:{name:'Köfte Teller',priceCents:1200},calculation:LINE};

test('the card of a price from the formula shows the calculation and says it is a proposal by the person\'s formula',()=>{
 const p=sm.parseAgentProposal(update);
 assert.equal(p.calculation,LINE);
 const card=sm.proposalApprovalCard(p,'x');
 assert.equal(card.calculation,LINE);
 assert.deepEqual(card.rows,[{label:'Preis',before:'12,00 €',after:'11,00 €'}]);
 assert.match(card.consequences,/^Preis nach deiner Preisformel \(Sortiment → Kalkulation\), bitte prüfen\. Der neue Preis gilt sofort/);
 assert.equal(card.discuss,true,'accepted by click as every proposal');
 const doc=new JSDOM(`<!doctype html><body>${renderToStaticMarkup(h(ui.ApprovalCard,{approval:card,onApprove(){},onReject(){}}))}</body>`).window.document;
 assert.ok(doc.body.textContent.includes(`Kalkulation: ${LINE}`));
 assert.ok([...doc.querySelectorAll('button')].some(b=>b.textContent==='Annehmen'));
 // A price the person named: no calculation line, no formula note.
 const plain=sm.proposalApprovalCard(sm.parseAgentProposal({...update,calculation:undefined}),'y');
 assert.equal(plain.calculation,undefined);
 assert.doesNotMatch(plain.consequences,/Preisformel/);
 assert.ok(!renderToStaticMarkup(h(ui.ApprovalCard,{approval:plain})).includes('Kalkulation:'));
});

test('a new product from the formula carries the line too; a bad calculation field is ignored',()=>{
 const created=sm.proposalApprovalCard(sm.parseAgentProposal({id:'c0000000-0000-4000-8000-000000000002',kind:'product.create',batchId:BATCH,
  payload:{name:'Lahmacun',priceCents:550,taxRate:7,isAvailable:true},before:null,calculation:'EK 1,50 € + 7 % MwSt. = 1,61 € × 3 = 4,83 € + 7 % = 5,17 € → 5,50 €'}),'z');
 assert.match(created.calculation,/→ 5,50 €$/);
 assert.match(created.consequences,/^Preis nach deiner Preisformel/);
 assert.equal(sm.parseAgentProposal({...update,calculation:42}).calculation,undefined);
 assert.equal(sm.parseAgentProposal({...update,calculation:'  '}).calculation,undefined);
});

test('left out: no cost asks for the purchase price; a purchase price not in the text; VAT needed first',()=>{
 const chat=sm.parseSortimentChat({answer:'Dazu fehlt mir der Einkaufspreis.',proposals:[],dropped:[{item:'Pide',reason:'cost_missing'},
  {item:'Lahmacun',reason:'cost_not_in_text'},{item:'Kakao',reason:'tax_needed'}]});
 assert.match(chat.answer,/„Pide“: keine Kosten erfasst – bitte nenne den Einkaufspreis \(EK\)/);
 assert.match(chat.answer,/„Lahmacun“: Einkaufspreis steht nicht in deinem Text – bitte nennen/);
 assert.match(chat.answer,/„Kakao“: MwSt\. offen – bitte 7 oder 19 % nennen, dann rechne ich den Preis/);
});

test('Kalkulation: the formula with defaults, its payload checks and the audited save',async()=>{
 assert.deepEqual(m.formulaFrom(null),{factor:3,feePercent:7});
 assert.deepEqual(m.formulaFrom({payment_fee_percent:'1.20',target_margin_percent:null}),{factor:3,feePercent:7},'row without the new columns');
 assert.deepEqual(m.formulaFrom({payment_fee_percent:0,target_margin_percent:null,price_factor:'3.50',price_fee_percent:'5.00'}),{factor:3.5,feePercent:5});
 assert.deepEqual(m.formulaPayload('3','7'),{ok:true,payload:{priceFactor:3,priceFeePercent:7}});
 assert.deepEqual(m.formulaPayload('2,5','0'),{ok:true,payload:{priceFactor:2.5,priceFeePercent:0}});
 for(const bad of [['','7'],['0,5','7'],['21','7'],['3,333','7']]) assert.match(m.formulaPayload(...bad).error,/Faktor/,bad.join('/'));
 for(const bad of [['3',''],['3','31'],['3','7,123']]) assert.match(m.formulaPayload(...bad).error,/Zahlungskosten/,bad.join('/'));
 const calls=[];
 const db={rpc(n,a){calls.push([n,a]);return Promise.resolve({data:null,error:null})}};
 assert.equal(await m.saveFormula(db,'tenant-a',{priceFactor:3,priceFeePercent:7}),null);
 assert.deepEqual(calls,[['set_price_formula_v1',{p_tenant_id:'tenant-a',p_settings:{priceFactor:3,priceFeePercent:7},p_source:'admin_ui'}]]);
 assert.match(await m.saveFormula({rpc:()=>Promise.resolve({data:null,error:{code:'42501'}})},'t',{priceFactor:3,priceFeePercent:7}),/nur Inhaber und Admins/);
});

test('Kalkulation loader reads the formula with the settings row',async()=>{
 const selects=[];
 const builder=(name,answer)=>{const b={select:c=>{selects.push([name,c]);return b},eq:()=>b,order:()=>b,maybeSingle:()=>Promise.resolve(answer??{data:null,error:null}),
  then:(ok,ko)=>Promise.resolve(answer??{data:[],error:null}).then(ok,ko)};return b};
 const db={from:t=>builder(t,t==='tenant_calculation_settings'?{data:{payment_fee_percent:'0',target_margin_percent:null,price_factor:'4.00',price_fee_percent:'7.00'},error:null}:undefined),
  rpc:()=>Promise.resolve({data:[],error:null})};
 const result=await m.loadCalculation(db,'tenant-a');
 assert.deepEqual(result.formula,{factor:4,feePercent:7});
 assert.deepEqual(result.input.settings,{paymentFeePercent:0,targetMarginPercent:null},'the payment fee of DB I is a separate setting');
 assert.match(selects.find(s=>s[0]==='tenant_calculation_settings')[1],/price_factor,price_fee_percent/);
});

// Gross or net EKs (packages/agents/src/costBasis.ts, owner's word of 04.11.2026): a gross EK is stored net and the card
// names both; Usta's question "brutto oder netto?" comes with one-click answers, and what an answer knew goes along with
// the next question (the menu it asked about too, as pinned).
test('EK brutto: the card and the draft row name gross and net; net alone stays "EK netto"',()=>{
 const created={id:'c0000000-0000-4000-8000-000000000002',kind:'product.create',batchId:BATCH,before:null,costGrossCents:214,
  payload:{name:'Linsenpfanne',priceCents:690,taxRate:7,costCents:200,isAvailable:true},calculation:'EK brutto 2,14 € × 3 = 6,42 € + 7 % = 6,87 € → 6,90 €'};
 const p=sm.parseAgentProposal(created);
 assert.equal(p.costGrossCents,214);
 assert.deepEqual(sm.proposalApprovalCard(p,'g').rows.find(r=>r.label.startsWith('EK')),{label:'EK brutto / netto',before:'—',after:'2,14 € / 2,00 €'});
 assert.match(sm.draftRow(p).detail,/EK brutto 2,14 € \/ netto 2,00 €$/);
 const plain=sm.parseAgentProposal({...created,costGrossCents:undefined});
 assert.deepEqual(sm.proposalApprovalCard(plain,'n').rows.find(r=>r.label.startsWith('EK')),{label:'EK netto',before:'—',after:'2,00 €'});
 assert.doesNotMatch(sm.draftRow(plain).detail,/EK/);
 for(const bad of [0,-1,1.5,'214'])assert.equal(sm.parseAgentProposal({...created,costGrossCents:bad}).costGrossCents,undefined,String(bad));
 const changed=sm.parseAgentProposal({id:'c0000000-0000-4000-8000-000000000003',kind:'product.update',batchId:BATCH,costGrossCents:119,
  payload:{productId:KOEFTE,changes:{costCents:100}},before:{name:'Hauslimo',costCents:90}});
 assert.deepEqual(sm.proposalApprovalCard(changed,'u').rows,[{label:'EK brutto / netto',before:'0,90 €',after:'1,19 € / 1,00 €'}]);
 assert.match(sm.draftRow(changed).detail,/^EK 0,90 € → 1,19 € brutto \/ 1,00 € netto$/);
 assert.match(sm.SORTIMENT_AGENT_PLACEHOLDER,/Einkaufspreise, brutto oder netto/);
});

test('Usta asks brutto or netto: the question, its one-click answers, the menu it asked about and the basis go along later',()=>{
 const asked=sm.parseSortimentChat({answer:'Sind deine Einkaufspreise (EK) brutto …?',proposals:[],dropped:[],questions:[],costBasisAsked:true,
  replies:['EK sind brutto','EK sind netto'],menuText:'Produkt | KV\nLinsenpfanne | 2,14\nEistee | 2,38'});
 assert.equal(asked.costBasisAsked,true);
 assert.deepEqual(asked.replies,['EK sind brutto','EK sind netto']);
 assert.equal(asked.menuText,'Produkt | KV\nLinsenpfanne | 2,14\nEistee | 2,38');
 assert.equal(sm.parseSortimentChat({answer:'x',menuText:'a\nb\nc'}).menuText,undefined,'a menu only with a draft or the question');
 assert.equal(sm.parseSortimentChat({answer:'x',costBasis:'gross'}).costBasis,'gross');
 assert.equal(sm.parseSortimentChat({answer:'x',costBasis:'brutto'}).costBasis,undefined);
 assert.deepEqual(sm.parseOpenPrice({name:'Linsenpfanne',category:'Haupt',reason:'cost_basis_needed'}),{name:'Linsenpfanne',category:'Haupt',reason:'cost_basis_needed'});
 const menu='Produkt | KV\nLinsenpfanne | 2,14\nEistee | 2,38';
 const messages=[{kind:'user',id:'u1',text:menu},{kind:'agent',id:'a1',text:'brutto oder netto?',menu},
  {kind:'user',id:'u2',text:'EK sind brutto'},{kind:'agent',id:'a2',text:'Entwurf.',costBasis:'gross'},{kind:'user',id:'u3',text:'Danke'},{kind:'agent',id:'a3',text:'Gern.'}];
 assert.equal(sm.sortimentCostBasis(messages),'gross');
 assert.equal(sm.sortimentCostBasis([...messages,{kind:'agent',id:'a4',text:'ok',costBasis:'net'}]),'net','the newest answer');
 assert.equal(sm.sortimentCostBasis(messages.slice(0,2)),undefined);
 assert.equal(sm.sortimentPinned(messages,[]),menu,'the menu Usta asked about goes along once it left the turns');
 assert.equal(sm.sortimentPinned(messages,[{role:'user',content:menu}]),undefined);
});

test('the product form: a gross purchase price gives the net one at the VAT rate; unusable input none',()=>{
 assert.deepEqual([['2.14',7],['2,14',7],['2.38',19],['1.19',19],['1',7],['10',0]].map(([g,r])=>m.purchaseNetFromGross(g,r)),['2.00','2.00','2.00','1.00','0.93','10.00']);
 for(const [g,r] of [['',7],['abc',7],['2.145',7],['2',-1],['2',101],['2',NaN]])assert.equal(m.purchaseNetFromGross(g,r),'',`${g}/${r}`);
});
