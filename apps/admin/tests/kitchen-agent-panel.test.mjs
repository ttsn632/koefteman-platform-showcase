// Usta, the kitchen agent, in the agent panel (src/AdminShell.tsx, src/ui/AgentPanel.tsx, src/kitchenAgentModel.ts),
// mounted in jsdom: "Noch nicht aktiv" unless the session is active; when live every panel page shows the chat the
// session has for that page (each page keeps its own, useKitchenAgent.ts; tests in usta-chat-areas.test.mjs), the head says Usta, the composer sends (Enter or the button, with or without the page), the prompt chips send, a
// proposal is a confirmation card that runs only on the click (Freigeben / Ablehnen, also in Freigaben), busy blocks
// sending and deciding, "Neuer Chat" clears. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mountShell} from './mount-shell.mjs';
import {loadModule} from './load-module.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {act}=require('react');
const m=await loadModule('../src/kitchenAgentModel.ts');
const text=el=>el?.textContent.replace(/\s+/g,' ').trim();

function session(over={}){
 const calls={send:[],approve:[],reject:[],reset:0};
 return {calls,value:{active:true,views:m.KITCHEN_AGENT_VIEWS,messages:[],busy:false,send:(t,s)=>calls.send.push([t,s]),approve:id=>calls.approve.push(id),
  reject:id=>calls.reject.push(id),reset:()=>{calls.reset++},...over}};
}
async function type(page,el,value){
 await act(async()=>{Object.getOwnPropertyDescriptor(page.win.HTMLTextAreaElement.prototype,'value').set.call(el,value);el.dispatchEvent(new page.win.Event('input',{bubbles:true}))});
}
const proposal={action:'accept_order',orderId:'0f000000-0000-4000-8000-000000000003',orderNumber:512,channel:'online',orderType:'pickup',paymentMethod:'cash',
 paymentStatus:'pending',totalCents:2400,items:[{name:'Köfte Teller',quantity:2}]};

test('inactive session: the panel stays "Agent · Noch nicht aktiv" on every page',async()=>{
 for(const [current,agentSession] of [['orders',session({active:false}).value],['products',session({active:false}).value],['orders',null]]){
  const page=await mountShell({openAgent:true,current,role:'kitchen',allowed:['overview','orders','products'],agentSession});
  try{
   assert.equal(text(page.$('.agent-head b')),'Agent');
   assert.equal(text(page.$('.agent-status')),'Noch nicht aktiv');
   assert.equal(page.$('.agent-composer textarea').disabled,true);
   assert.equal(page.$('button[aria-label="Senden"]').disabled,true);
   assert.equal(text(page.$('.agent-empty')),'Der Agent wird gerade angebunden. Er startet mit der Wissenssuche über deine Belege.');
   assert.equal(text(page.$('.agent-legal')),'Kundendaten nur pseudonymisiert · Änderungen mit Risiko brauchen deine Freigabe');
  }finally{await page.done()}
 }
});

test('live on Bestellungen: Usta, ready, its texts; Enter and the button send the question with the page, chips send, attach and voice stay off',async()=>{
 const s=session();
 const page=await mountShell({openAgent:true,current:'orders',role:'kitchen',allowed:['overview','orders','theke','kitchen'],agentSession:s.value});
 try{
  assert.equal(text(page.$('.agent-head b')),'Usta');
  assert.equal(text(page.$('.agent-status')),'Bereit');
  assert.equal(text(page.$('.agent-empty')),m.KITCHEN_AGENT_EMPTY);
  assert.equal(text(page.$('.agent-legal')),'Ohne Namen, Telefonnummern, Adressen und Notizen der Gäste · Annehmen erst nach deinem Klick');
  const textarea=page.$('.agent-composer textarea');
  assert.equal(textarea.disabled,false);
  assert.equal(textarea.getAttribute('placeholder'),'Frag nach einer Bestellung, z. B. „Was ist mit Nr. 34646?“');
  assert.equal(page.$('button[aria-label="Senden"]').disabled,true,'nothing to send yet');
  for(const label of ['Datei anhängen','Spracheingabe'])assert.equal(page.$(`button[aria-label="${label}"]`).disabled,true,label);
  await type(page,textarea,'was ist mit der bestellung 34646 los');
  await page.key({key:'Enter'},textarea);
  assert.deepEqual(s.calls.send,[['was ist mit der bestellung 34646 los',true]]);
  assert.equal(page.$('.agent-composer textarea').value,'','composer cleared');
  await type(page,page.$('.agent-composer textarea'),'zweite Zeile');
  await page.key({key:'Enter',shiftKey:true},page.$('.agent-composer textarea'));
  assert.equal(s.calls.send.length,1,'Shift+Enter is a new line');
  await page.click(page.$('.agent-ctx'));
  await page.click(page.$('button[aria-label="Senden"]'));
  assert.deepEqual(s.calls.send[1],['zweite Zeile',false],'"Sieht: …" switched off: the page is not shared');
  const chips=page.$$('.agent-prompt');
  assert.deepEqual(chips.map(text),m.KITCHEN_AGENT_PROMPTS);
  await page.click(chips[0]);
  assert.deepEqual(s.calls.send[2],['Welche Bestellungen warten auf Annahme?',false]);
 }finally{await page.done()}
});

test('Usta for the orders on every page with a panel: the shell shows the session\'s chat of the page; on Sortiment (no Sortiment release) it reads the current orders without a page chip',async()=>{
 const s=session();
 const page=await mountShell({openAgent:true,current:'overview',role:'owner',allowed:['overview','orders','products'],agentSession:s.value});
 try{
  await type(page,page.$('.agent-composer textarea'),'Was ist mit Nr. 512?');
  await page.key({key:'Enter'},page.$('.agent-composer textarea'));
  assert.deepEqual(s.calls.send,[['Was ist mit Nr. 512?',true]]);
  const approval=m.proposalApproval(proposal,'accept-512-1');
  const messages=[{kind:'user',id:'u1',text:'Was ist mit Nr. 512?'},{kind:'agent',id:'a1',text:'Nr. 512 ist neu.'},{kind:'approval',id:'accept-512-1',approval}];
  await page.rerender({agentSession:{...s.value,messages},current:'products'});
  assert.equal(text(page.$('.agent-head b')),'Usta');
  assert.match(text(page.$('.agent-body')),/Was ist mit Nr\. 512\?.*Nr\. 512 ist neu\..*Bestellung Nr\. 512 annehmen/);
  assert.deepEqual(page.$$('.agent-prompt'),[],'its chips are about the order pages');
  assert.equal(page.$('.agent-ctx'),null,'Sortiment is never shared: no "Sieht: …" chip');
  await page.click(page.button('Freigeben'));
  assert.deepEqual(s.calls.approve,['accept-512-1'],'the card runs only on the click, here too');
  await type(page,page.$('.agent-composer textarea'),'und die 34646?');
  await page.key({key:'Enter'},page.$('.agent-composer textarea'));
  assert.deepEqual(s.calls.send[1],['und die 34646?',true],'on Sortiment a question reads the current orders like on Bestellungen');
  await page.rerender({current:'orders'});
  assert.equal(text(page.$('.agent-ctx')),'Sieht: Bestellungen');
  assert.match(text(page.$('.agent-body')),/Nr\. 512 ist neu\./,'back on Bestellungen the history is intact');
  assert.deepEqual(page.$$('.agent-prompt').map(text),m.KITCHEN_AGENT_PROMPTS);
 }finally{await page.done()}
});

test('a proposal is a confirmation card: nothing runs before the click; Freigeben and Ablehnen call the session, also from Freigaben',async()=>{
 const approval=m.proposalApproval(proposal,'accept-512-1');
 const messages=[{kind:'user',id:'u1',text:'Nimm 512 an'},{kind:'agent',id:'a1',text:'Nr. 512 kann angenommen werden. Bitte bestätige unten.'},
  {kind:'approval',id:'accept-512-1',approval}];
 const s=session({messages});
 const page=await mountShell({openAgent:true,current:'overview',role:'kitchen',allowed:['overview','orders'],agentSession:s.value});
 try{
  assert.deepEqual(s.calls.approve,[],'nothing runs on its own');
  const card=page.$('.approval');
  assert.match(text(card),/Bestellung Nr\. 512 annehmen/);
  assert.match(text(card),/Neu.*Angenommen/);
  assert.match(text(card),/Online · Abholung · Barzahlung · 24,00 € · 2× Köfte Teller/);
  assert.match(text(card),/Ausgeführt wird erst mit deinem Klick, unter deinem Konto\./);
  assert.equal(text(page.$('#agent-tabpanel-tab-approvals .tab-count')),'1');
  await page.click(page.button('Freigeben'));
  assert.deepEqual(s.calls.approve,['accept-512-1']);
  await page.click(page.button('Ablehnen'));
  assert.deepEqual(s.calls.reject,['accept-512-1']);
  assert.equal(page.button('Ändern').disabled,true,'no editing of a proposal');
  await page.click(page.$('#agent-tabpanel-tab-approvals'));
  await page.click(page.button('Freigeben'));
  assert.deepEqual(s.calls.approve,['accept-512-1','accept-512-1']);
  await page.rerender({agentSession:{...s.value,messages:[...messages.slice(0,2),{kind:'approval',id:'accept-512-1',approval:{...approval,state:'rejected',decidedAt:'18:02'}}]}});
  assert.match(text(page.$('.agent-body')),/Nicht angenommen\. Es wurde nichts geändert\./);
  await page.click(page.$('#agent-tabpanel-tab-chat'));
  await page.click(page.$('button[aria-label="Neuer Chat"]'));
  assert.equal(s.calls.reset,1);
 }finally{await page.done()}
});

test('busy: the status line shows, sending, chips, deciding and "Neuer Chat" wait',async()=>{
 const approval=m.proposalApproval(proposal,'accept-512-1');
 const s=session({busy:true,messages:[{kind:'user',id:'u1',text:'Nimm 512 an'},{kind:'approval',id:'accept-512-1',approval}]});
 const page=await mountShell({openAgent:true,current:'orders',role:'kitchen',allowed:['overview','orders'],agentSession:s.value});
 try{
  assert.equal(text(page.$('.agent-busy')),'Usta liest die Bestellungen …');
  assert.equal(page.$('.agent-busy').getAttribute('role'),'status');
  await type(page,page.$('.agent-composer textarea'),'noch eine Frage');
  assert.equal(page.$('button[aria-label="Senden"]').disabled,true);
  await page.key({key:'Enter'},page.$('.agent-composer textarea'));
  assert.deepEqual(s.calls.send,[]);
  assert.ok(page.$$('.agent-prompt').every(b=>b.disabled));
  assert.equal(page.button('Freigeben').disabled,true);
  assert.equal(page.$('button[aria-label="Neuer Chat"]').disabled,true);
 }finally{await page.done()}
});

test('phones: the bar asks Usta on its pages',async()=>{
 const page=await mountShell({current:'orders',role:'kitchen',allowed:['overview','orders'],screen:'phone',agentSession:session().value});
 try{assert.equal(text(page.$('.agent-bar-text')),'Frag Usta zu „Bestellungen“ …')}finally{await page.done()}
});

test('model helpers: status, chat answer and proposals parsed strictly; history of the chat; accept notes and errors in German',()=>{
 assert.equal(m.parseStatus({active:true}),true);
 assert.equal(m.parseStatus({active:'true'}),false);
 assert.equal(m.parseChat({answer:''}),null);
 assert.deepEqual(m.parseChat({answer:'Ok',proposals:[proposal,{...proposal,orderId:'x'},{...proposal,action:'cancel'}]}),{answer:'Ok',proposals:[proposal],actions:[]});
 assert.deepEqual(m.chatHistory([{kind:'user',id:'1',text:'a'},{kind:'approval',id:'2',approval:{}},{kind:'agent',id:'3',text:'b'}]),
  [{role:'user',content:'a'},{role:'assistant',content:'b'}]);
 assert.equal(m.acceptNote(512,{changed:true,status:'confirmed'}),'Nr. 512 ist angenommen.');
 assert.equal(m.acceptNote(512,{changed:false,status:'in_preparation'}),'Nr. 512 ist schon in Zubereitung. Es wurde nichts geändert.');
 assert.match(m.acceptError({hint:'agent_off'}),/nicht mehr eingeschaltet/);
 assert.match(m.acceptError({hint:'role_not_released'}),/nicht freigegeben/);
 assert.match(m.acceptError({code:'P0002'}),/gibt es in diesem Betrieb nicht/);
});

test('Usta live: the search and ⌘K open Usta; "Seiten und Befehle" in the sidebar, the drawer and the panel head open the palette, ⌘K closes it again',async()=>{
 const palette='[role="dialog"][aria-label="Suchen oder fragen"]';
 // A role with the sidebar (the kitchen role has the tab bar instead, kitchen-topnav.test.mjs).
 const page=await mountShell({current:'orders',role:'staff',allowed:['overview','orders'],agentSession:session().value});
 try{
  assert.ok(page.$('aside.agent-panel'),'open by default on a wide screen');
  await page.click(page.$('.agent-btn'));
  await page.click(page.$('.app-topbar .app-search'));
  assert.ok(page.$('aside.agent-panel'),'the search opens Usta');
  assert.equal(page.$(palette),null);
  await page.click(page.$('.app-sidebar .app-palette-btn'));
  assert.ok(page.$(palette),'the sidebar entry opens the palette');
  await page.key({key:'k',metaKey:true});
  assert.equal(page.$(palette),null,'⌘K closes the open palette');
  assert.ok(page.$('aside.agent-panel'));
  await page.click(page.$('.agent-head button[aria-label="Seiten und Befehle"]'));
  assert.ok(page.$(palette),'the panel head opens the palette');
  await page.key({key:'k',ctrlKey:true});
  assert.equal(page.$(palette),null);
 }finally{await page.done()}
 const phone=await mountShell({mode:'rail',screen:'phone',current:'orders',role:'staff',allowed:['overview','orders'],agentSession:session().value});
 try{
  await phone.click(phone.$('.app-menu-btn'));
  await phone.click(phone.$('.app-sidebar[role="dialog"] .app-palette-btn'));
  assert.ok(phone.$(palette),'on a phone the drawer entry opens the palette');
  assert.equal(phone.$('.app-shell.drawer-open'),null,'and closes the drawer');
 }finally{await phone.done()}
});
