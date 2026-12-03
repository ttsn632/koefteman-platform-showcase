// Usta in Angebote, Treueprogramm and Liefergebiet next to the other Usta areas (docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md;
// src/useKitchenAgent.ts, src/changeAgentModel.ts): with every area live, a question about the settings of offers, the
// loyalty programme or the delivery area goes to /api/agent/{promotions,loyalty,delivery}/chat (Mindestbestellwert to
// Liefergebiet, not Statistiken), while questions about orders, wait times, the team, the temperatures, the opening hours
// and the statistics keep their own Usta; on Aktionen & Coupons the page's Usta answers; "Bestätigen" runs the card's
// usta_* call under the person's own client with the person's tenant. Synthetic data; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mountFunction,srcModule} from './mount-shell.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {act}=require('react');
const {useKitchenAgent}=await srcModule('useKitchenAgent.ts');

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',PERSON='11111111-0000-4000-8000-000000000001',ZONE='99999999-0000-4000-8000-000000000001';
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const live={active:true,access:'propose',questions:true};
const zoneCard={area:'delivery',kind:'delivery.settings',title:'Liefergebiet ändern',subject:'Mitte',rows:[{label:'Mindestbestellwert',before:'15,00 €',after:'20,00 €'}],
 call:{fn:'usta_save_delivery_settings_v1',args:{p_settings:{is_enabled:true,zones:[{id:ZONE,name:'Mitte',delivery_fee_cents:250,minimum_order_cents:2000,is_active:true,postal_codes:['10115']}]},
  p_expected:{is_enabled:true,zones:[]}}}};

function tabStorage(){
 const data=new Map();
 const storage={get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:k=>data.has(k)?data.get(k):null,
  setItem:(k,v)=>{data.set(k,String(v))},removeItem:k=>{data.delete(k)},clear:()=>data.clear()};
 const saved=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
 Object.defineProperty(globalThis,'sessionStorage',{value:storage,configurable:true,writable:true});
 return {restore(){if(saved)Object.defineProperty(globalThis,'sessionStorage',saved);else delete globalThis.sessionStorage}};
}
async function mount({view='overview',role='owner'}={}){
 const requests=[],rpcs=[];const original=globalThis.fetch;
 globalThis.fetch=async(url,init={})=>{
  const u=String(url),body=init.body?JSON.parse(init.body):null;
  requests.push({url:u,body});
  if(u==='/api/agent/sortiment/status'||u==='/api/agent/belege/status')return json({active:false});
  if(/^\/api\/agent\/(kitchen|hours|stats|staff|haccp|promotions|loyalty|delivery)\/status$/.test(u))return json(live);
  if(u==='/api/agent/delivery/chat')return json({answer:'Vorschlag unten.',proposals:[zoneCard]});
  if(/^\/api\/agent\/(promotions|loyalty)\/chat$/.test(u))return json({answer:'Antwort.',proposals:[]});
  if(/^\/api\/agent\/(kitchen|hours|stats|staff|haccp)\/chat$/.test(u))return json({answer:'Antwort.',proposals:[]});
  throw new Error('unexpected '+u);
 };
 const db={auth:{getSession:async()=>({data:{session:{access_token:'person-jwt',user:{id:PERSON}}}})},rpc:(name,args)=>{rpcs.push([name,args]);return Promise.resolve({data:{ok:true},error:null})}};
 const ref={};
 function Harness(props){ref.session=useKitchenAgent(props.db,TENANT,props.role??'owner',undefined,props.view);return null}
 const page=await mountFunction(Harness,{db,view,role});
 const settle=async()=>{for(let i=0;i<4;i++)await act(()=>new Promise(r=>setTimeout(r,0)))};
 await settle();
 return {ref,requests,rpcs,chat:()=>requests.filter(r=>/\/chat$/.test(r.url)).at(-1)?.url,
  async run(fn){await act(async()=>{fn(ref.session)});await settle();await settle()},
  async done(){await page.done();globalThis.fetch=original}};
}

test('routing with every Usta area live: settings questions go to Angebote, Treueprogramm or Liefergebiet; the others keep their Usta',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount();
  try{
   assert.equal(t.ref.session.agent,'orders');
   const cases=[['Mindestbestellwert in Mitte auf 20 €','/api/agent/delivery/chat'],['Erhöhe die Liefergebühr in Mitte auf 3 €','/api/agent/delivery/chat'],
    ['Liefern wir nach 10119?','/api/agent/delivery/chat'],['Leg eine Aktion an: 10 % auf Köfte','/api/agent/promotions/chat'],
    ['Gutscheincode SOMMER5 anlegen','/api/agent/promotions/chat'],['Wie läuft die Stempelkarte?','/api/agent/loyalty/chat'],
    ['Wie lange ist die Wartezeit gerade?','/api/agent/kitchen/chat'],['Wie viele Bestellungen hatten heute Rabatt?','/api/agent/kitchen/chat'],
    ['Wer hat heute gestempelt?','/api/agent/staff/chat'],['Ist der Kühlschrank im Bereich?','/api/agent/haccp/chat'],
    ['Haben wir Heiligabend offen?','/api/agent/hours/chat'],['Wie war der Umsatz im November?','/api/agent/stats/chat'],
    ['Liefern wir an Heiligabend?','/api/agent/hours/chat'],['Wie viel Umsatz pro PLZ?','/api/agent/stats/chat'],
    ['Welche Aktion brachte den meisten Umsatz?','/api/agent/stats/chat'],['Pausier die Aktion Mittagstisch','/api/agent/promotions/chat'],
    ['Hat die Aktion den Umsatz verändert?','/api/agent/stats/chat'],['Wie viel Umsatz brachte die beendete Aktion?','/api/agent/stats/chat'],
    ['Beende die Aktion Mittagstisch','/api/agent/promotions/chat'],['Ist die Aktion Mittagstisch pausiert?','/api/agent/promotions/chat'],
    ['Welche Aktionen sind pausiert?','/api/agent/promotions/chat'],['Pausier die Bestellannahme für 30 Minuten','/api/agent/hours/chat']];
   for(const [q,want] of cases){await t.run(s=>s.send(q,true));assert.equal(t.chat(),want,q)}
  }finally{await t.done()}
 }finally{tab.restore()}
});

test('on Aktionen & Coupons the page\'s Usta answers; Bestätigen on a Liefergebiet card runs its usta_* call with the person\'s tenant',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount({view:'promotions'});
  try{
   assert.equal(t.ref.session.agent,'promotions');
   await t.run(s=>s.send('Was läuft gerade?',true));
   assert.equal(t.chat(),'/api/agent/promotions/chat');
   for(const q of ['Pausier die Aktion Mittagstisch','Ist die Aktion Mittagstisch pausiert?']){await t.run(s=>s.send(q,true));assert.equal(t.chat(),'/api/agent/promotions/chat',q)}
   await t.run(s=>s.send('Mindestbestellwert in Mitte auf 20 €',true));
   assert.equal(t.chat(),'/api/agent/delivery/chat');
   const card=t.ref.session.messages.filter(m=>m.kind==='change').at(-1);
   assert.equal(card.change.state,'pending');
   await t.run(s=>s.change(card.id,{type:'confirm'}));
   assert.deepEqual(t.rpcs.at(-1),['usta_save_delivery_settings_v1',{p_tenant_id:TENANT,...zoneCard.call.args}]);
   assert.equal(t.ref.session.messages.find(m=>m.id===card.id).change.state,'confirmed');
  }finally{await t.done()}
 }finally{tab.restore()}
});

test('on Treueprogramm the page\'s Usta answers questions about stamps',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount({view:'loyalty'});
  try{
   assert.equal(t.ref.session.agent,'loyalty');
   for(const q of ['Ab wie vielen Stempeln gibt es eine Prämie?','Wie viele Stempel braucht ein Kunde?']){await t.run(s=>s.send(q,true));assert.equal(t.chat(),'/api/agent/loyalty/chat',q)}
  }finally{await t.done()}
 }finally{tab.restore()}
});
