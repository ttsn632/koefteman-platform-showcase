// Usta's answer format and the buttons under an answer (src/answerFormat.ts, src/kitchen.ts actionsFrom): every Usta
// prompt asks for short structured answers in the dialect the admin renders, stays fixed text (one cached prefix), and
// the actions the model proposes are checked against an allow-list and the orders read; unknown ones are dropped.
// Synthetic data; a fake model; no network, no key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const f=await load('answerFormat.ts');
const k=await load('kitchen.ts');
const s=await load('sortiment.ts');
const i=await load('menuImport.ts');

const ID_PICKED='0f000000-0000-4000-8000-000000000002',ID_NEW='0f000000-0000-4000-8000-000000000001',ID_PAID='0f000000-0000-4000-8000-000000000003';
const row={channel:'online',orderType:'pickup',paymentMethod:'cash',paymentStatus:'pending',totalCents:2150,createdAt:'2026-11-01T15:00:00+00:00',
 updatedAt:'2026-11-01T15:30:00+00:00',items:[{name:'Köfte Teller',quantity:1}],receiptsVisible:true,receipts:[],printJobs:[]};
const picked={...row,id:ID_PICKED,orderNumber:34646,status:'picked_up'};
const fresh={...row,id:ID_NEW,orderNumber:512,status:'new'};
const paid={...row,id:ID_PAID,orderNumber:513,status:'ready',paymentMethod:'stripe',paymentStatus:'paid'};
const NOW=new Date('2026-11-02T13:05:00Z');

function ask(question,toolCalls,text='## Bestellung 34646\nStatus: **Abgeholt**\nZahlung: **Offen** · bar · **21,50 €**\n> Barzahlung nicht bestätigt.'){
 const calls=[];
 const model={model:'fake',async complete(input){calls.push(input);return {model:'fake',inputTokens:10,outputTokens:5,text,toolCalls}}};
 return k.answerKitchenQuestion({question,now:()=>NOW,model,usage:{async allow(){return true},async record(){}},
  readOrders:async()=>({role:'staff',receiptsEnabled:true,orders:[picked,fresh,paid]}),readOrdersOfDay:async day=>({orders:[],day,total:0})}).then(result=>({result,calls}));
}

test('prompt shape: every Usta area asks for short structured answers in the rendered dialect, fixed text without dates or numbers',()=>{
 for(const rule of ['„## “','„Bezeichnung: Wert“','„> “','„- “','**fett**','| Nr | Status | Summe |','Keine Links, keine Bilder, kein HTML'])assert.ok(f.USTA_ANSWER_FORMAT.includes(rule),rule);
 assert.ok(!/\d{2}\.\d{2}\.|\d{2}:\d{2}|\d{4}/.test(f.USTA_ANSWER_FORMAT),'no date, time or order number in the cached prefix');
 for(const [name,prompt] of [['kitchen',k.KITCHEN_SYSTEM_PROMPT],['sortiment',s.SORTIMENT_SYSTEM_PROMPT],['import',i.IMPORT_SYSTEM_PROMPT]]){
  assert.ok(prompt.endsWith(f.USTA_ANSWER_FORMAT),`${name}: the format closes the prompt`);
  assert.ok(!prompt.includes('ohne Überschriften'),`${name}: headings are part of the format now`);
 }
 assert.match(k.KITCHEN_SYSTEM_PROMPT,/propose_actions/);
 assert.match(s.SORTIMENT_SYSTEM_PROMPT,/eigene Karten: wiederhole sie nicht im Text/);
});

test('actions tool: an allow-list of three kinds, nothing executed; the tools stay one fixed list',()=>{
 assert.equal(k.ACTIONS_TOOL.name,'propose_actions');
 const item=k.ACTIONS_TOOL.inputSchema.properties.actions.items;
 assert.deepEqual(item.properties.action.enum,['open_order','confirm_payment','show_orders']);
 assert.deepEqual(item.properties.filter.enum,['new','work','ready','open']);
 assert.equal(item.additionalProperties,false);
 assert.deepEqual(k.KITCHEN_TOOLS.map(t=>t.name),['read_orders','read_day','propose_accept_order','propose_actions']);
});

test('actionsFrom: known actions on orders of this question only; payment only when open at the counter; unknown, duplicates and extras dropped',()=>{
 const orders=new Map([[34646,{id:ID_PICKED,orderNumber:34646,status:'picked_up',paymentMethod:'cash',paymentStatus:'pending'}],
  [513,{id:ID_PAID,orderNumber:513,status:'ready',paymentMethod:'stripe',paymentStatus:'paid'}]]);
 const {actions,dropped}=k.actionsFrom([{name:'propose_actions',input:{actions:[
  {action:'confirm_payment',orderNumber:34646},{action:'open_order',orderNumber:34646},{action:'open_order',orderNumber:34646},
  {action:'confirm_payment',orderNumber:513},{action:'open_order',orderNumber:999},{action:'open_order',orderId:ID_PAID},{action:'cancel_order',orderNumber:34646},
  {action:'show_orders',filter:'delete'},{action:'show_orders',filter:'work'},{action:'show_orders',filter:'new'}]}},
  {name:'propose_accept_order',input:{orderNumber:512}}],orders);
 assert.deepEqual(actions,[{kind:'confirm_payment',orderId:ID_PICKED,orderNumber:34646,paymentMethod:'cash'},{kind:'open_order',orderId:ID_PICKED,orderNumber:34646},
  {kind:'show_orders',filter:'work'}]);
 assert.equal(dropped,7);
 assert.deepEqual(k.actionsFrom([{name:'propose_actions',input:{actions:'open everything'}},{name:'propose_actions',input:null}],orders),{actions:[],dropped:0});
});

test('one question: the answer keeps its format, the buttons come back checked, an accept proposal is not counted as a dropped action',async()=>{
 const {result,calls}=await ask('Was ist mit 34646 und wie viele sind in Zubereitung?',[
  {name:'propose_actions',input:{actions:[{action:'confirm_payment',orderNumber:34646},{action:'open_order',orderNumber:34646},{action:'show_orders',filter:'work'},{action:'refund',orderNumber:34646}]}},
  {name:'propose_accept_order',input:{orderNumber:512}}]);
 assert.equal(calls.length,1);
 assert.equal(result.ok,true);
 assert.equal(result.answer,'## Bestellung 34646\nStatus: **Abgeholt**\nZahlung: **Offen** · bar · **21,50 €**\n> Barzahlung nicht bestätigt.');
 assert.deepEqual(result.actions.map(a=>a.kind),['confirm_payment','open_order','show_orders']);
 assert.deepEqual(result.proposals.map(p=>p.orderNumber),[512]);
 assert.equal(result.dropped,1);
 assert.ok(!JSON.stringify(calls[0].messages).includes(ID_PICKED),'the order id never reaches the model');
});
