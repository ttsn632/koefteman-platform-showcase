// The agent panel in the admin shell (UX v2, src/ui/AgentPanel.tsx via src/AdminShell.tsx), mounted in jsdom: floating
// over the page on an iPad, a bottom sheet behind the agent bar on phones, none on the boards, and the shared inactive
// state ("Agent · Noch nicht aktiv", one line, composer and chips disabled, Freigaben (0), Verlauf). No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mountShell} from './mount-shell.mjs';

const text=el=>el?.textContent.replace(/\s+/g,' ').trim();

test('inactive state: head, one explanatory line, tabs Chat / Freigaben (0) / Verlauf, composer and prompt chips disabled, the rule line',async()=>{
 const page=await mountShell({openAgent:true,current:'products',allowed:['overview','products','settings']});
 try{
  const panel=page.$('.agent-panel');
  assert.equal(text(panel.querySelector('.agent-head b')),'Agent');
  assert.equal(text(panel.querySelector('.agent-status')),'Noch nicht aktiv');
  assert.equal(panel.querySelector('button[aria-label="Neuer Chat"]').disabled,true);
  assert.deepEqual([...panel.querySelectorAll('[role="tab"]')].map(t=>text(t.firstChild)),['Chat','Freigaben','Verlauf']);
  assert.equal(text(panel.querySelector('#agent-tabpanel-tab-approvals .tab-count')),'0','Freigaben (0)');
  assert.equal(panel.querySelector('[role="tab"][aria-selected="true"]').id,'agent-tabpanel-tab-chat');
  assert.equal(text(panel.querySelector('.agent-empty')),'Der Agent wird gerade angebunden. Er startet mit der Wissenssuche über deine Belege.');
  const textarea=panel.querySelector('.agent-composer textarea');
  assert.equal(textarea.disabled,true);
  assert.equal(textarea.getAttribute('placeholder'),'Frag oder beauftrage den Agenten …');
  for(const label of ['Datei anhängen','Spracheingabe','Senden'])assert.equal(panel.querySelector(`button[aria-label="${label}"]`).disabled,true,label);
  const prompts=[...panel.querySelectorAll('.agent-prompt')];
  assert.deepEqual(prompts.map(text),['Prüfe die Allergene aller Toppings','Welche Produkte haben die schlechteste Marge?']);
  assert.ok(prompts.every(b=>b.disabled),'prompt chips visible but disabled');
  assert.equal(text(panel.querySelector('.agent-legal')),'Kundendaten nur pseudonymisiert · Änderungen mit Risiko brauchen deine Freigabe');
  const ctx=panel.querySelector('.agent-ctx');
  assert.equal(text(ctx),'Sieht: Sortiment · Produkte');
  assert.equal(ctx.getAttribute('aria-pressed'),'true');
  await page.click(ctx);
  assert.equal(page.$('.agent-ctx').getAttribute('aria-pressed'),'false','the page context can be switched off');
  assert.ok(page.$('.agent-ctx.agent-ctx-off'));
  await page.click(page.$('#agent-tabpanel-tab-approvals'));
  assert.match(text(page.$('.agent-body')),/Keine offenen Freigaben/);
  assert.equal(page.$$('.agent-prompt').length,0,'prompt chips only on the chat tab');
  await page.click(page.$('#agent-tabpanel-tab-history'));
  assert.match(text(page.$('.agent-body')),/Den Verlauf sehen Inhaber und Admins/);
  await page.rerender({agentHistory:'VERLAUF'});
  assert.equal(text(page.$('.agent-body')),'VERLAUF','Verlauf shows the live change history it is given');
 }finally{await page.done()}
});

test('context: "Sieht:" names the page; pages without their own prompts get the general ones',async()=>{
 const page=await mountShell({openAgent:true,current:'settings'});
 try{
  assert.equal(text(page.$('.agent-ctx')),'Sieht: Einstellungen');
  assert.deepEqual(page.$$('.agent-prompt').map(text),['Was kann ich hier tun?','Fasse diese Seite zusammen']);
  await page.rerender({current:'overview'});
  assert.equal(text(page.$('.agent-ctx')),'Sieht: Übersicht');
 }finally{await page.done()}
});

test('iPad: closed by default; opens floating over the page with a scrim; Escape, the scrim and ✕ close it',async()=>{
 const page=await mountShell({mode:'rail',screen:'tablet'});
 try{
  assert.equal(page.$('.agent-panel'),null);
  assert.equal(page.$('.agent-bar'),null,'the bar is for phones');
  await page.click(page.$('.agent-btn'));
  const panel=page.$('aside.agent-panel.agent-panel-floating');
  assert.ok(panel);
  assert.equal(panel.getAttribute('role'),'dialog');
  assert.ok(page.doc.activeElement===panel,'focus moves into the panel');
  assert.ok(page.$('.app-shell.agent-layout-overlay'));
  await page.key({key:'Escape'});
  assert.equal(page.$('.agent-panel'),null);
  await page.click(page.$('.agent-btn'));
  await page.click(page.$('.agent-scrim'));
  assert.equal(page.$('.agent-panel'),null);
  await page.click(page.$('.agent-btn'));
  await page.click(page.$('button[aria-label="Agent schließen"]'));
  assert.equal(page.$('.agent-panel'),null);
 }finally{await page.done()}
});

test('phone: the agent bar "Frag den Agenten zu „Sortiment“ …" opens the panel as a bottom sheet; the bar returns when it closes',async()=>{
 const page=await mountShell({mode:'rail',screen:'phone',current:'products'});
 try{
  assert.equal(page.$('.agent-panel'),null);
  const bar=page.$('.agent-bar button');
  assert.equal(text(bar),'Frag den Agenten zu „Sortiment“ …');
  assert.ok(page.$('.app-shell.agent-layout-bar'),'the page keeps room for the bar');
  await page.click(bar);
  assert.ok(page.$('aside.agent-panel.agent-panel-sheet'));
  assert.equal(page.$('.agent-scrim'),null,'no scrim behind the phone sheet');
  assert.equal(page.$('.agent-bar'),null);
  await page.click(page.$('button[aria-label="Agent schließen"]'));
  assert.ok(page.$('.agent-bar'));
  await page.click(page.$('.agent-btn'));
  assert.ok(page.$('.agent-panel-sheet'),'the header button opens it too');
 }finally{await page.done()}
});

test('boards: no agent on Küche, Theke and Lieferung (no button, panel, bar or ⌘J)',async()=>{
 for(const [screen,mode] of [['desktop','expanded'],['phone','rail']])for(const current of ['kitchen','theke','delivery']){
  const page=await mountShell({screen,mode,current,allowed:['overview','orders','kitchen','theke','delivery']});
  try{
   assert.equal(page.$('.agent-btn'),null,`${screen}/${current}: button`);
   assert.equal(page.$('.agent-panel'),null,`${screen}/${current}: panel`);
   assert.equal(page.$('.agent-bar'),null,`${screen}/${current}: bar`);
   await page.key({key:'j',metaKey:true});
   assert.equal(page.$('.agent-panel'),null,`${screen}/${current}: ⌘J`);
   await page.rerender({current:'orders'});
   assert.ok(page.$('.agent-btn'),`${screen}: back on Bestellungen the agent is there`);
  }finally{await page.done()}
 }
});

test('desktop: the column is open by default, the toggle lasts for this visit and nothing is stored',async()=>{
 const page=await mountShell();
 try{
  assert.ok(page.$('aside.agent-panel'),'open by default on a wide screen');
  await page.click(page.$('.agent-btn'));
  assert.equal(page.$('.agent-panel'),null);
  await page.rerender({current:'orders',allowed:['overview','orders','products','agents','settings']});
  assert.equal(page.$('.agent-panel'),null,'closed stays closed on the next page');
  await page.key({key:'j',metaKey:true});
  assert.ok(page.$('aside.agent-panel'),'⌘J opens it again');
  assert.equal(page.win.localStorage.length,0,'the choice is not kept on the device');
 }finally{await page.done()}
});
