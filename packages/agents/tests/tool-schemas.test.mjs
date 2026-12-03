// Every tool set the agents send to the model provider (anthropic.ts: strict unless a tool says strict: false) against
// the provider's rules for strict schemas, with a margin: the provider compiles all strict schemas of one request into
// one grammar and refuses the whole request (400, model_rejected) at 20 strict tools, 24 optional parameters or 16
// parameters with a union type, and for keywords it does not support. Live 04.11.2026: Sortiment sent 24 optional
// parameters and every question came back "Der KI-Dienst hat die Anfrage nicht angenommen.". No network, no key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const sortiment=await load('sortiment.ts'),kitchen=await load('kitchen.ts'),menuImport=await load('menuImport.ts'),belege=await load('belege.ts'),hours=await load('hours.ts'),stats=await load('stats.ts');
const staffTime=await load('staffTime.ts'),haccp=await load('haccp.ts');
const promotions=await load('promotions.ts'),loyalty=await load('loyalty.ts'),delivery=await load('delivery.ts');
const mail=await load('mail.ts');

// Each agent's public entry point with a stub model that keeps the tools of every call: what goes to the provider.
async function sent(run){
 const tools=[];
 const model={model:'fake:schemas',async complete(input){tools.push(input.tools);return {model:'fake:schemas',inputTokens:1,outputTokens:1,text:'Erledigt.',toolCalls:[]}}};
 const usage={async allow(){return true},async record(){}};
 await run(model,usage);
 assert.ok(tools.length>0,'the model was called');
 return tools;
}
const CAT='1c000000-0000-4000-8000-000000000001';
const catalog=()=>({role:'owner',productCount:0,categories:[{id:CAT,name:'Haupt',isActive:true}],products:[],openProposals:[]});
const AGENTS={
 'sortiment (chat)':(model,usage)=>sortiment.answerSortimentQuestion({question:'Lege die Kategorie Suppen an.',read:async()=>catalog(),model,usage}),
 'orders':(model,usage)=>kitchen.answerKitchenQuestion({question:'Was ist los?',model,usage,now:()=>new Date('2026-11-02T13:05:00Z'),
  readOrders:async()=>({role:'kitchen',receiptsEnabled:true,orders:[]}),readOrdersOfDay:async day=>({role:'kitchen',receiptsEnabled:true,orders:[],day,total:0})}),
 'import (photo)':(model,usage)=>menuImport.importMenu({files:[{kind:'image',mediaType:'image/jpeg',data:'/9j/c3ludGhldGljIG1lbnUgcGhvdG8='}],read:async()=>catalog(),model,usage}),
 'belege':(model,usage)=>belege.answerBelegeQuestion({question:'Was hat Le Patron diesen Monat gekostet?',readTotals:async()=>({}),readLatest:async()=>({receipts:[]}),model,usage}),
 'hours (propose)':(model,usage)=>hours.answerHoursQuestion({question:'Haben wir Heiligabend offen?',access:'propose',readHours:async()=>({week:[]}),readStatus:async()=>({}),model,usage}),
 'hours (read)':(model,usage)=>hours.answerHoursQuestion({question:'Sind wir gerade offen?',access:'read',readHours:async()=>({week:[]}),readStatus:async()=>({}),model,usage}),
 'stats':(model,usage)=>stats.answerStatsQuestion({question:'Wie lief der November?',readRevenue:async()=>({}),readTopProducts:async()=>({}),readPeakHours:async()=>({}),model,usage}),
 'mail (read)':(model,usage)=>mail.readMail({mail:{fromName:'Le Patron',fromAddress:'info@lepatron.example',subject:'Lieferung',text:'Wann sollen wir liefern?'},model,usage}),
 'mail (compose)':(model,usage)=>mail.composeMail({instruction:'Schreib eine Mail an bestellung@lepatron.example wegen Freitag.',recent:[],model,usage}),
 'staff (propose)':(model,usage)=>staffTime.answerStaffQuestion({question:'Wer ist heute da?',canPropose:true,model,usage,
  readTime:async()=>({timeZone:'Europe/Berlin',staff:[],shifts:[],names:[]})}),
 'haccp (propose)':(model,usage)=>haccp.answerHaccpQuestion({question:'Ist alles im Bereich?',canPropose:true,model,usage,
  readOverview:async()=>({timeZone:'Europe/Berlin',today:'2026-12-02',devices:[],alarms:[],core:[]}),readReadings:async()=>({from:'',to:'',days:[],outOfLimit:[]})}),
 'promotions (propose)':(model,usage)=>promotions.answerPromotionsQuestion({question:'Mach Montag 10 % auf Köfte.',access:'propose',read:async()=>({promotions:[],catalog:{}}),model,usage}),
 'loyalty (propose)':(model,usage)=>loyalty.answerLoyaltyQuestion({question:'Wie läuft die Köfte-Karte?',access:'propose',read:async()=>({cards:[],settings:{}}),model,usage}),
 'delivery (propose)':(model,usage)=>delivery.answerDeliveryQuestion({question:'Liefern wir nach 10119?',access:'propose',read:async()=>({is_enabled:false,zones:[]}),model,usage}),
};
const MAX_STRICT_TOOLS=20,MAX_OPTIONAL=16,MAX_UNIONS=16;
// Not supported in strict schemas (structured outputs, "JSON Schema limitations"); minItems only 0 or 1.
const UNSUPPORTED=['minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf','minLength','maxLength','maxItems','uniqueItems',
 'minProperties','maxProperties','patternProperties','propertyNames','dependentRequired','dependentSchemas','oneOf','not','if','then','else',
 '$ref','$defs','definitions','contains','prefixItems','unevaluatedProperties','unevaluatedItems'];

function check(tools){
 let optional=0,unions=0;const issues=[];
 const walk=(schema,path,strict)=>{
  if(!schema||typeof schema!=='object')return;
  if(strict){
   for(const key of UNSUPPORTED)if(key in schema)issues.push(`${path}: ${key}`);
   if('minItems' in schema&&![0,1].includes(schema.minItems))issues.push(`${path}: minItems ${schema.minItems}`);
   if(Array.isArray(schema.enum)&&schema.enum.some(v=>v!==null&&typeof v==='object'))issues.push(`${path}: enum with a complex value`);
   if(Array.isArray(schema.type)||schema.anyOf)unions++;
  }
  if(schema.type==='object'||schema.properties){
   if(schema.additionalProperties!==false)issues.push(`${path}: additionalProperties is not false`);
   const required=new Set(schema.required??[]);
   for(const name of required)if(!(name in (schema.properties??{})))issues.push(`${path}: required ${name} is no property`);
   for(const [name,sub] of Object.entries(schema.properties??{})){if(strict&&!required.has(name))optional++;walk(sub,`${path}.${name}`,strict)}
  }
  if(schema.items)walk(schema.items,`${path}[]`,strict);
  for(const sub of schema.anyOf??[])walk(sub,`${path}|`,strict);
 };
 for(const t of tools){
  if(t.inputSchema.type!=='object')issues.push(`${t.name}: input is not an object`);
  walk(t.inputSchema,t.name,t.strict!==false);
 }
 return {strictTools:tools.filter(t=>t.strict!==false).length,optional,unions,issues};
}

for(const [name,run] of Object.entries(AGENTS)){
 test(`${name}: every tool set sent stays under the provider's limits for strict schemas with a margin and follows its rules`,async()=>{
  for(const tools of await sent(run)){
   const r=check(tools);
   assert.deepEqual(r.issues,[]);
   assert.ok(r.strictTools<=MAX_STRICT_TOOLS,`strict tools: ${r.strictTools}`);
   assert.ok(r.optional<=MAX_OPTIONAL,`strict optional parameters: ${r.optional} (provider limit 24 per request)`);
   assert.ok(r.unions<=MAX_UNIONS,`parameters with a union type: ${r.unions}`);
  }
 });
}

test('the check counts what the provider counts: the Sortiment tools all strict reach the 24 of 04.11.2026',async()=>{
 const [tools]=await sent(AGENTS['sortiment (chat)']);
 // The set sent live that day: propose_product_coming_soon (#186, one optional parameter) and depositEuro on
 // propose_product and propose_product_change (#190, Pfand) came later.
 const withoutDeposit=({depositEuro:_,...properties})=>properties;
 const live=tools.filter(t=>t.name!=='propose_product_coming_soon')
  .map(({strict:_,...t})=>({...t,inputSchema:{...t.inputSchema,properties:withoutDeposit(t.inputSchema.properties??{})}}));
 assert.equal(check(live).optional,24);
 assert.deepEqual(tools.filter(t=>t.strict===false).map(t=>t.name),['propose_menu_draft']);
});
