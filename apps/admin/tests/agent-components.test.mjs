// Agent UI pieces (UX v2) with fixtures: message kinds (bubble, agent text with source chips, tool line, suggestion
// card, approval card in its three states), the table suggestions (bar, row, old → new), the change history "Mensch oder
// Agent" from tenant_admin_audit_events rows, the inline hint, and the pure models behind them (agentModel.ts,
// auditModel.ts, the Belege confidence). Rendered with react-dom/server; no browser, no network, no model call.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {loadModule} from './load-module.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {JSDOM}=require('jsdom');
const {createElement:h}=await import(import.meta.resolve('react'));
const {renderToStaticMarkup}=await import(import.meta.resolve('react-dom/server'));
const messages=await loadModule('../src/ui/AgentMessages.tsx');
const suggestionsUi=await loadModule('../src/ui/AgentSuggestions.tsx');
const {default:Timeline}=await loadModule('../src/ui/Timeline.tsx');
const agent=await loadModule('../src/agentModel.ts');
const audit=await loadModule('../src/auditModel.ts');
const documents=await loadModule('../src/documentsModel.ts');

const render=(Component,props={})=>{const doc=new JSDOM(`<!doctype html><body>${renderToStaticMarkup(h(Component,props))}</body>`).window.document;return {doc,$:s=>doc.querySelector(s),$$:s=>[...doc.querySelectorAll(s)]}};
const text=el=>el?.textContent.replace(/\s+/g,' ').trim();

// Fixtures in the shape v2 shows them (the built UI never shows them while the agent is inactive).
const APPROVAL={id:'prices',title:'Preise von 3 Produkten ändern',area:'Sortiment',risk:'mittel',
 rows:[{label:'Köfte Classic',before:'7,50 €',after:'7,90 €'},{label:'Köfte-Teller',before:'13,90 €',after:'14,50 €'}],
 basis:'Wareneinsatz Rind laut Belegen +11 % seit September',consequences:'Gilt sofort im Shop und an der Theke. Rückgängig bis 24 Stunden.'};

test('agent text: **bold** and [n] become bold and source references; source chips are numbered',()=>{
 assert.deepEqual(agent.agentTextParts('Rind liegt **11 % höher** [1], Marge [2].'),[
  {kind:'text',text:'Rind liegt '},{kind:'bold',text:'11 % höher'},{kind:'text',text:' '},{kind:'cite',n:1},{kind:'text',text:', Marge '},{kind:'cite',n:2},{kind:'text',text:'.'}]);
 const {$,$$}=render(messages.AgentText,{text:'Der Wareneinsatz liegt **11 % höher** [1].',sources:[{label:'Rechnung Frischkontor Nord',icon:'documents'},{label:'Kalkulation · Ziel-Marge',icon:'statistics'}]});
 assert.equal(text($('.agent-text b')),'11 % höher');
 assert.equal($('.agent-text sup.agent-cite').getAttribute('aria-label'),'Quelle 1');
 assert.deepEqual($$('.agent-source').map(text),['1 Rechnung Frischkontor Nord','2 Kalkulation · Ziel-Marge']);
 assert.ok($('.agent-msg-agent .agent-av svg'),'sparkles avatar');
 assert.deepEqual($$('.agent-msg-actions button').map(b=>b.getAttribute('aria-label')),['Hilfreich','Nicht hilfreich']);
});

test('message kinds: user bubble, tool line, suggestion summary card and approval card through one view',()=>{
 const kinds=[{kind:'user',id:'1',text:'Was sollten wir anpassen?'},{kind:'tool',id:'2',text:'17 Produkte und 3 Belege gelesen'},
  {kind:'suggestions',id:'3',title:'4 Vorschläge in „Produkte“',detail:'3 Preise, 1 Steuersatz'},{kind:'approval',id:'4',approval:APPROVAL}];
 const [user,tool,sugg,card]=kinds.map(message=>render(messages.AgentMessageView,{message}));
 assert.equal(text(user.$('.agent-msg-user .agent-bubble')),'Was sollten wir anpassen?');
 assert.equal(text(tool.$('.agent-msg-tool')),'17 Produkte und 3 Belege gelesen');
 assert.equal(text(sugg.$('.agent-sugg-card b')),'4 Vorschläge in „Produkte“');
 assert.equal(sugg.$('.agent-sugg-card button').disabled,true,'"In Tabelle" needs a handler');
 assert.ok(card.$('.agent-msg-card .approval'));
});

test('approval card: action, risk, before → after, reason and consequences, then Freigeben / Ändern / Ablehnen; decided states',()=>{
 const pending=render(messages.ApprovalCard,{approval:APPROVAL,onApprove(){},onEdit(){},onReject(){}});
 assert.equal(pending.$('.approval').getAttribute('aria-label'),'Freigabe nötig: Preise von 3 Produkten ändern');
 assert.equal(text(pending.$('.approval-head b')),'Freigabe nötig');
 assert.equal(text(pending.$('.approval-risk .badge-warn')),'Risiko: mittel');
 assert.equal(text(pending.$('.approval-title')),'Preise von 3 Produkten ändern');
 assert.deepEqual(pending.$$('.approval-diff tbody tr').map(r=>[...r.cells].map(text)),[['Köfte Classic','7,50 €','7,90 €'],['Köfte-Teller','13,90 €','14,50 €']]);
 assert.deepEqual(pending.$$('.approval-why').map(text),['Begründung: Wareneinsatz Rind laut Belegen +11 % seit September','Gilt sofort im Shop und an der Theke. Rückgängig bis 24 Stunden.']);
 assert.deepEqual(pending.$$('.approval-buttons button').map(text),['Freigeben','Ändern','Ablehnen']);
 assert.ok(pending.$$('.approval-buttons button').every(b=>!b.disabled));
 assert.ok(render(messages.ApprovalCard,{approval:APPROVAL}).$$('.approval-buttons button').every(b=>b.disabled),'without handlers nothing can be decided');
 assert.deepEqual(['niedrig','mittel','hoch'].map(agent.riskTone),['ok','warn','danger']);
 const approved=render(messages.ApprovalCard,{approval:{...APPROVAL,state:'approved',decidedBy:'Deniz Kaya',decidedAt:'gerade eben'},onUndo(){}});
 assert.equal(text(approved.$('.approval-done .approval-head')),'Freigegeben · Preise von 3 Produkten ändern');
 assert.equal(text(approved.$('.approval-meta')),'Von Deniz Kaya · gerade eben · Rückgängig');
 const rejected=render(messages.ApprovalCard,{approval:{...APPROVAL,state:'rejected'}});
 assert.ok(rejected.$('.approval-rejected'));
 assert.equal(text(rejected.$('.approval-head b')),'Abgelehnt');
});

test('table suggestions: no bar without suggestions; bar, row with old → new, reason and ✓ / ✗',()=>{
 assert.equal(renderToStaticMarkup(h(suggestionsUi.SuggestionBar,{count:0})),'','nothing while the agent suggests nothing');
 const bar=render(suggestionsUi.SuggestionBar,{count:4,reason:'Rindfleisch +11 % seit September',onAcceptAll(){},onRejectAll(){}});
 assert.equal(text(bar.$('.sug-bar b')),'Agent schlägt 4 Änderungen vor');
 assert.deepEqual(bar.$$('.sug-bar button').map(text),['Alle verwerfen','Alle übernehmen']);
 assert.equal(agent.suggestionsTitle(1),'Agent schlägt 1 Änderung vor');
 const s={id:'s1',targetId:'p1',field:'price',from:'7,50 €',to:'7,90 €',why:'Marge 61 % · Ziel 65 %'};
 const html=renderToStaticMarkup(h('table',null,h('tbody',null,h(suggestionsUi.SuggestionRow,{suggestion:s},
  h('td',null,'Köfte Classic ',h(suggestionsUi.SuggestionReason,null,s.why)),h('td',null,h(suggestionsUi.SuggestedChange,{from:s.from,to:s.to}))))));
 const doc=new JSDOM(html).window.document;
 const row=doc.querySelector('tr.sug');
 assert.equal(row.dataset.suggestion,'s1');
 assert.equal(text(row.querySelector('.sug-old')),'bisher 7,50 €');
 assert.equal(text(row.querySelector('.sug-new')),'neu 7,90 €');
 assert.equal(text(row.querySelector('.sug-why')),'Marge 61 % · Ziel 65 %');
 assert.deepEqual([...row.querySelectorAll('.sug-acts button')].map(b=>b.getAttribute('aria-label')),['Vorschlag übernehmen','Vorschlag verwerfen']);
 assert.deepEqual(agent.productSuggestions(),[],'the agent is not active: no suggestions in the Sortiment table');
 assert.equal(agent.orderAgentHint('o1'),null,'and no hint in the order detail');
});

test('inline hint and Belege: "Vom Agenten erkannt · Sicherheit n %" live from the extraction confidence',()=>{
 const {$}=render(messages.AgentInline,{children:'Wird knapp.'});
 assert.equal(text($('.agent-inline')),'Wird knapp.');
 assert.ok($('.agent-inline svg'));
 const d={status:'review',extractionStatus:'done',mimeType:'application/pdf',supplierName:'Metro',totalCents:1190,currency:'EUR',extraction:{confidence:0.937,supplierName:'Metro',totalCents:1190,currency:'EUR'}};
 assert.equal(documents.agentRecognition(d),94);
 assert.equal(documents.agentRecognition({...d,supplierName:'Metro AG'}),94,'one field still as read out keeps the line');
 assert.equal(documents.agentRecognition({...d,supplierName:'Metro AG',totalCents:1290}),null,'supplier and total corrected, currency EUR untouched: no line');
 assert.equal(documents.agentRecognition({...d,status:'sent'}),null,'approved and sent: no longer a suggestion');
 assert.equal(documents.agentRecognition({...d,extraction:{...d.extraction,confidence:1.4}}),100);
 assert.equal(documents.agentRecognition({...d,extraction:{supplierName:'Metro',totalCents:1190}}),null,'no confidence, no line');
 assert.equal(documents.agentRecognition({...d,extractionStatus:'pending'}),null);
 assert.equal(documents.agentRecognition({...d,mimeType:'application/xml'}),null,'e-invoice fields come from the XML');
 assert.equal(documents.agentRecognition({...d,extraction:null}),null);
});

test('change history: person or agent, action, old → new, who and when; personal data never shown',()=>{
 const now=new Date(2026,9,31,12,43).getTime();
 const at=(d,h,m)=>new Date(2026,9,d,h,m).toISOString();
 assert.equal(audit.auditTime(at(31,10,42),now),'heute 10:42');
 assert.equal(audit.auditTime(at(30,22,10),now),'gestern 22:10');
 assert.equal(audit.auditTime(at(12,9,0),now),'12.10.');
 assert.equal(audit.auditTime(new Date(2025,11,24,9,0).toISOString(),now),'24.12.2025');
 const me={userId:'u-me',initials:'DK'};
 const rows=[
  {id:'1',created_at:at(31,10,42),actor_user_id:null,actor_role:'owner',source:'ai',action:'product.costs_updated',target:'p1',previous:{foodCostNetCents:250,packagingCostNetCents:20},next:{foodCostNetCents:280,packagingCostNetCents:20}},
  {id:'2',created_at:at(31,10,15),actor_user_id:'u-me',actor_role:'owner',source:'admin_ui',action:'food_info.product_declared',target:'p1',previous:null,next:{allergens:['A']}},
  {id:'3',created_at:at(30,16,29),actor_user_id:'u-2',actor_role:'admin',source:'api',action:'order.counter_cancelled',target:'o1',previous:{status:'new',paymentStatus:'pending'},next:{status:'cancelled',paymentStatus:'pending'}},
  {id:'4',created_at:at(30,8,0),actor_user_id:'u-3',actor_role:'admin',source:'admin_ui',action:'fraud_review.decided',target:'r1',previous:{status:'open',customerId:'c-secret'},next:{status:'cleared',customerId:'c-secret'}},
  {id:'5',created_at:at(30,7,0),actor_user_id:null,actor_role:null,source:'api',action:'legal.text_received',target:'imprint',previous:null,next:null},
  {id:'6',created_at:at(30,6,0),actor_user_id:null,actor_role:null,source:'api',action:'document.received',target:'d1',previous:null,next:null},
 ];
 const entries=rows.map(r=>audit.auditEntry(r,me,now));
 assert.deepEqual(entries.map(e=>[e.who,e.avatar,e.what,e.object,e.by,e.at]),[
  ['agent','','Kosten geändert','Produkt','Agent','heute 10:42'],
  ['human','DK','Allergene und Zusatzstoffe angegeben','Produkt','Mensch · Du','heute 10:15'],
  ['human','A','Storniert','Bestellung','Mensch · Admin · über die API','gestern 16:29'],
  ['human','A','Entschieden','Prüfliste','Mensch · Admin','gestern 08:00'],
  ['system','','Rechtstext empfangen','Rechtstexte','Automatisch · über die API','gestern 07:00'],
  ['system','','Per E-Mail eingegangen','Beleg','Automatisch · über die API','gestern 06:00'],
 ]);
 assert.deepEqual(entries[0].diffs,[{label:'Wareneinsatz',from:'2,50 €',to:'2,80 €'}],'unchanged fields are left out');
 assert.deepEqual(entries[2].diffs,[{label:'Status',from:'Neu',to:'Storniert'}]);
 const {$,$$,doc}=render(Timeline,{entries});
 assert.equal($('ul.timeline').getAttribute('aria-label'),'Verlauf');
 assert.deepEqual($$('.timeline-item').map(li=>li.className),['timeline-item timeline-agent','timeline-item timeline-human','timeline-item timeline-human','timeline-item timeline-human','timeline-item timeline-system','timeline-item timeline-system']);
 assert.ok($('.timeline-system .avatar svg'),'automatic entries have a neutral icon avatar, no initials');
 assert.ok($('.timeline-agent .agent-av svg'),'the agent has the sparkles avatar');
 assert.equal(text($('.timeline-human .avatar')),'DK');
 assert.equal(text($('.timeline-diff')),'Wareneinsatz: 2,50 € 2,80 €');
 assert.equal(text($$('.timeline-item time')[0]),'heute 10:42');
 assert.doesNotMatch(doc.body.textContent,/c-secret/,'ids and personal data of the record stay out');
});

test('change history: hiding, selling out and deleting a product are told apart, with the switches old → new',()=>{
 const now=new Date(2026,10,2,12,0).getTime(),me={userId:'u-me',initials:'DK'},created_at=new Date(2026,10,2,9,5).toISOString();
 const hide=audit.auditEntry({id:'h',created_at,actor_user_id:'u-2',actor_role:'admin',source:'admin_ui',action:'product.availability_changed',target:'p1',
  previous:{name:'Köfte',is_available:true,is_sold_out:false},next:{is_available:false,is_sold_out:false,batch:40}},me,now);
 assert.deepEqual([hide.what,hide.object,hide.by],['Im Shop/Ausverkauft geändert','Produkt','Mensch · Admin']);
 assert.deepEqual(hide.diffs,[{label:'Im Shop',from:'Ja',to:'Nein'}]);
 const soldOut=audit.auditEntry({id:'s',created_at,actor_user_id:'u-me',actor_role:'owner',source:'admin_ui',action:'product.availability_changed',target:'p1',
  previous:{name:'Köfte',is_available:true,is_sold_out:false},next:{is_available:true,is_sold_out:true}},me,now);
 assert.deepEqual(soldOut.diffs,[{label:'Ausverkauft',from:'Nein',to:'Ja'}]);
 const deleted=audit.auditEntry({id:'d',created_at,actor_user_id:'u-2',actor_role:'admin',source:'admin_ui',action:'product.deleted',target:'p1',
  previous:{name:'Köfte',category_id:'c1',is_available:true,is_sold_out:false},next:{deleted:true}},me,now);
 assert.deepEqual([deleted.what,deleted.object],['Gelöscht','Produkt']);
 assert.notEqual(deleted.what,hide.what,'a delete reads differently from a hide');
});

test('agent model: no agent on the boards, page context and prompts, where the panel sits',()=>{
 assert.deepEqual(['kitchen','theke','delivery','orders','products'].map(agent.agentAvailable),[false,false,false,true,true]);
 assert.deepEqual(agent.agentContext('products','Sortiment'),{label:'Sortiment · Produkte',prompts:['Prüfe die Allergene aller Toppings','Welche Produkte haben die schlechteste Marge?']});
 assert.equal(agent.agentContext('team','Team').label,'Team');
 assert.deepEqual([agent.agentPanelMode(true,false),agent.agentPanelMode(false,false),agent.agentPanelMode(false,true)],['column','floating','sheet']);
 assert.equal(agent.AGENT_ACTIVE,false,'the agent is not connected: no data leaves the system');
});
