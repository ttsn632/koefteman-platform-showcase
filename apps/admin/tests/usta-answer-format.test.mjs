// Usta's answers in the panel (agentAnswer.ts, ui/AgentAnswer.tsx, ui/agent-answer.css): the answer format parsed into
// sections (heading, key/value rows, note, lists, small tables, text), the sanitizer (no HTML, no links, no images from
// model text), the one renderer with the admin's buttons, the allow-list of actions by role, and the chat keeping the
// buttons. Rendered with react-dom/server; no browser, no network, no model call.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {loadModule} from './load-module.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {JSDOM}=require('jsdom');
const {createElement:h}=await import(import.meta.resolve('react'));
const {renderToStaticMarkup}=await import(import.meta.resolve('react-dom/server'));
const a=await loadModule('../src/agentAnswer.ts');
const {default:AgentAnswer}=await loadModule('../src/ui/AgentAnswer.tsx');
const messages=await loadModule('../src/ui/AgentMessages.tsx');
const m=await loadModule('../src/kitchenAgentModel.ts');

const html=(Component,props)=>renderToStaticMarkup(h(Component,props));
const render=(Component,props={})=>{const markup=html(Component,props);const doc=new JSDOM(`<!doctype html><body>${markup}</body>`).window.document;return {markup,doc,$:s=>doc.querySelector(s),$$:s=>[...doc.querySelectorAll(s)]}};
const text=el=>el?.textContent.replace(/\s+/g,' ').trim();

const ORDER='0f000000-0000-4000-8000-000000000002';
// The answer of the preview "Neu · gegliedert" (owner 03.11.2026), as the model writes it.
const ANSWER=['## Bestellung 34646','Art: Abholung · 01.11. 16:00','Status: **Abgeholt**','Zahlung: **Offen** · bar · **21,50 €**','Beleg: Keiner','Bon: Gedruckt',
 '> Barzahlung wurde nicht bestätigt, deshalb kein Beleg.','','## Jetzt gerade','- **3** in Zubereitung','- **2** neu','- **1** Zahlung offen','- Umsatz heute: **214,30 €**'].join('\n');

test('format: headings make sections; "Label: Wert" lines become rows, "> " the note, "- " a list',()=>{
 const sections=a.parseAgentAnswer(ANSWER);
 assert.deepEqual(sections.map(s=>s.heading),['Bestellung 34646','Jetzt gerade']);
 assert.deepEqual(sections[0].blocks,[
  {kind:'rows',rows:[{label:'Art',value:'Abholung · 01.11. 16:00'},{label:'Status',value:'**Abgeholt**'},{label:'Zahlung',value:'**Offen** · bar · **21,50 €**'},
   {label:'Beleg',value:'Keiner'},{label:'Bon',value:'Gedruckt'}]},
  {kind:'note',lines:['Barzahlung wurde nicht bestätigt, deshalb kein Beleg.']}]);
 assert.deepEqual(sections[1].blocks,[{kind:'list',items:['**3** in Zubereitung','**2** neu','**1** Zahlung offen','Umsatz heute: **214,30 €**']}]);
});

test('format: bold labels, small tables, dividers, text with line breaks and paragraphs; bold lines and "3. …" stay text',()=>{
 const sections=a.parseAgentAnswer('Kurz vorweg.\nZweite Zeile.\n\nNeuer Absatz: mit Doppelpunkt\n## Offene Bestellungen\n| Nr | Status | Summe |\n|---|---|---|\n| **512** | Neu | 24,00 € |\n| **513** | Fertig | 9,50 € | zu viel |\n- Erst annehmen\n- Dann kassieren\n**Zahlung:** offen\n**Beleg**: keiner\n---\nNach der Linie');
 assert.equal(sections.length,3);
 assert.equal(sections[0].heading,undefined);
 assert.deepEqual(sections[0].blocks,[{kind:'text',lines:['Kurz vorweg.','Zweite Zeile.']},{kind:'text',lines:['Neuer Absatz: mit Doppelpunkt']}]);
 assert.equal(sections[1].heading,'Offene Bestellungen');
 assert.deepEqual(sections[1].blocks,[
  {kind:'table',head:['Nr','Status','Summe'],rows:[['**512**','Neu','24,00 €'],['**513**','Fertig','9,50 €']]},
  {kind:'list',items:['Erst annehmen','Dann kassieren']},
  {kind:'rows',rows:[{label:'Zahlung',value:'offen'},{label:'Beleg',value:'keiner'}]}]);
 assert.deepEqual(sections[2].blocks,[{kind:'text',lines:['Nach der Linie']}]);
 for(const line of ['**21,50 €**','**Offen**','**Jetzt gerade**'])
  assert.deepEqual(a.parseAgentAnswer('Summe\n'+line),[{blocks:[{kind:'text',lines:['Summe',line]}]}],'a lone bold line stays bold text: '+line);
 assert.deepEqual(a.parseAgentAnswer('3. November ist geschlossen\n4. Dezember offen'),[{blocks:[{kind:'text',lines:['3. November ist geschlossen','4. Dezember offen']}]}],'"3. …" is a sentence, not a list');
 const bold=render(AgentAnswer,{text:'**21,50 €**'});
 assert.equal(bold.$$('.agent-answer-h').length,0);
 assert.equal(text(bold.$('.agent-answer-p b')),'21,50 €');
 assert.deepEqual(a.parseAgentAnswer('**Keine aktuellen Bestellungen.**'),[{blocks:[{kind:'text',lines:['**Keine aktuellen Bestellungen.**']}]}],'a bold sentence stays text');
 assert.deepEqual(a.parseAgentAnswer('Hinweis: nur eine Zeile'),[{blocks:[{kind:'text',lines:['Hinweis: nur eine Zeile']}]}],'a single "Label: Wert" line is text');
 const big=a.parseAgentAnswer(['| A | B | C | D | E | F |',...Array.from({length:30},(_,n)=>`| ${n} | b | c | d | e | f |`)].join('\n'))[0].blocks[0];
 assert.equal(big.head.length,a.MAX_TABLE_COLUMNS);assert.equal(big.rows.length,a.MAX_TABLE_ROWS);
});

test('sanitizer: no HTML, no links, no images from model text; inline only **bold** and [n]',()=>{
 assert.equal(a.sanitizeLine('<script>alert(1)</script>Hallo <b>fett</b> <img src=x onerror=alert(1)>'),'alert(1)Hallo fett');
 assert.equal(a.sanitizeLine('Siehe [hier](https://evil.example/x) und ![Bild](https://evil.example/p.png) <https://evil.example> `code`'),'Siehe hier und https://evil.example code');
 assert.equal(a.sanitizeLine('[Klick](javascript:alert(1))<!-- versteckt -->'),'Klick');
 assert.deepEqual(a.inlineParts('**3** neu [1]'),[{kind:'bold',text:'3'},{kind:'text',text:' neu '},{kind:'cite',n:1}]);
 const {markup,$$}=render(AgentAnswer,{text:'## <h1>Titel</h1>\nText <a href="https://evil.example">Link</a> [mehr](https://evil.example) ![x](https://evil.example/i.png)\n- <img src=x onerror="alert(1)">Punkt\n| <b>Nr</b> | [x](javascript:alert(1)) |\n| 1 | 2 |\n> <iframe src="https://evil.example"></iframe>Wichtig'});
 for(const tag of ['a','img','script','iframe','h1'])assert.equal($$(tag).length,0,`no <${tag}>`);
 assert.ok(!/href=|src=|onerror|javascript:/i.test(markup),markup);
 assert.equal(text($$('.agent-answer-h')[0]),'Titel');
 assert.equal(text($$('.agent-answer-p')[0]),'Text Link mehr');
 assert.equal(text($$('.agent-answer-note')[0]),'Wichtig');
});

test('renderer: the preview layout from one component; bold, rows, note, list and table through the admin classes',()=>{
 const {$,$$}=render(AgentAnswer,{text:ANSWER});
 assert.deepEqual($$('.agent-answer-sec').map(s=>text(s.querySelector('h3'))),['Bestellung 34646','Jetzt gerade']);
 assert.deepEqual($$('.agent-answer-row').map(r=>[text(r.querySelector('dt')),text(r.querySelector('dd'))]),
  [['Art','Abholung · 01.11. 16:00'],['Status','Abgeholt'],['Zahlung','Offen · bar · 21,50 €'],['Beleg','Keiner'],['Bon','Gedruckt']]);
 assert.deepEqual($$('.agent-answer-row dd b').map(text),['Abgeholt','Offen','21,50 €']);
 assert.equal(text($('.agent-answer-note')),'Barzahlung wurde nicht bestätigt, deshalb kein Beleg.');
 assert.deepEqual($$('ul.agent-answer-list li b').map(text),['3','2','1','214,30 €']);
 const t=render(AgentAnswer,{text:'| Nr | Status | Summe |\n| **512** | Neu | 24,00 € |'});
 assert.deepEqual(t.$$('.agent-answer-table th').map(text),['Nr','Status','Summe']);
 assert.equal(text(t.$('.agent-answer-table td b')),'512');
 assert.ok(t.$('.agent-text.agent-answer'),'the text keeps the agent-text class');
 // The message view uses the same renderer, the copy button copies the plain text.
 const msg=render(messages.AgentMessageView,{message:{kind:'agent',id:'a1',text:ANSWER}});
 assert.equal(msg.$$('.agent-answer-sec').length,2);
 assert.equal(a.answerPlainText('## Kopf\n> **Wichtig** [x](https://e.example)'),'Kopf\nWichtig x');
});

test('stylesheet: the rendered note box takes accent-soft / accent-text, the action buttons only the admin button styles',()=>{
 const css=readFileSync(new URL('../src/ui/agent-answer.css',import.meta.url),'utf8');
 const staff=a.agentActions([{kind:'open_order',orderId:ORDER,orderNumber:34646},{kind:'show_orders',filter:'work'}],'staff');
 const markup=html(messages.AgentText,{text:ANSWER,actions:staff,onAction:()=>{}});
 const {window}=new JSDOM(`<!doctype html><head><style>${css}</style></head><body>${markup}</body>`);
 const doc=window.document;
 const resolve=(el,value)=>value.replace(/var\((--[\w-]+)\)/g,(whole,name)=>{
  for(let e=el;e;e=e.parentElement){const v=window.getComputedStyle(e).getPropertyValue(name).trim();if(v)return resolve(e,v)}
  return whole;
 });
 const note=doc.querySelector('.agent-answer-note');
 const style=window.getComputedStyle(note);
 assert.equal(resolve(note,style.getPropertyValue('background')),'var(--color-accent-soft)');
 assert.equal(resolve(note,style.getPropertyValue('color')),'var(--color-accent-text)');
 const rules=[...doc.styleSheets[0].cssRules];
 const buttons=[...doc.querySelectorAll('.agent-answer-actions button')];
 assert.equal(buttons.length,2);
 for(const b of buttons)assert.deepEqual(rules.filter(r=>r.selectorText&&b.matches(r.selectorText)).map(r=>r.selectorText),[],'no answer rule styles a button');
});

test('actions: allow-list of existing actions, by role; labels and the admin buttons (primary, secondary, ghost); nothing runs by itself',()=>{
 const raw=[{kind:'confirm_payment',orderId:ORDER,orderNumber:34646,paymentMethod:'cash'},{kind:'open_order',orderId:ORDER,orderNumber:34646},
  {kind:'show_orders',filter:'work'},{kind:'open_order',orderId:ORDER,orderNumber:34646},{kind:'cancel_order',orderId:ORDER,orderNumber:34646},
  {kind:'open_order',orderId:'x',orderNumber:34646},{kind:'show_orders',filter:'all'},{kind:'confirm_payment',orderId:ORDER,orderNumber:34646,paymentMethod:'paypal'}];
 const staff=a.agentActions(raw,'staff');
 assert.deepEqual(staff.map(a.actionLabel),['Barzahlung bestätigen …','Nr. 34646 öffnen','In Zubereitung zeigen']);
 assert.deepEqual(staff.map(a.actionVariant),['primary','secondary','ghost']);
 assert.deepEqual(a.agentActions(raw,'kitchen').map(x=>x.kind),['open_order','show_orders'],'kitchen may not confirm payments');
 assert.deepEqual(a.agentActions(raw,null),[]);
 assert.equal(a.actionLabel({kind:'confirm_payment',orderId:ORDER,orderNumber:1,paymentMethod:'card'}),'Kartenzahlung bestätigen …');
 const clicked=[];
 const {$$}=render(messages.AgentText,{text:'Ok',actions:staff,onAction:x=>clicked.push(x)});
 assert.deepEqual($$('.agent-answer-actions button').map(b=>[text(b),b.className]),[
  ['Barzahlung bestätigen …','btn btn-primary btn-sm'],['Nr. 34646 öffnen','btn btn-secondary btn-sm'],['In Zubereitung zeigen','btn btn-ghost btn-sm']]);
 assert.deepEqual(clicked,[],'rendering runs nothing');
 const none=render(messages.AgentText,{text:'Ok',actions:staff});
 assert.ok(none.$$('.agent-answer-actions button').every(b=>b.disabled),'without a handler the buttons are off');
});

test('chat: the Worker\'s actions parsed by role; the buttons survive a reload, a tampered one is dropped',()=>{
 const data={answer:'Ok',proposals:[],actions:[{kind:'confirm_payment',orderId:ORDER,orderNumber:34646,paymentMethod:'cash'},{kind:'launch',orderId:ORDER}]};
 assert.deepEqual(m.parseChat(data,'cashier').actions,[{kind:'confirm_payment',orderId:ORDER,orderNumber:34646,paymentMethod:'cash'}]);
 assert.deepEqual(m.parseChat(data,'driver').actions,[]);
 const store=new Map();
 const storage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k),key:i=>[...store.keys()][i]??null,get length(){return store.size}};
 const actions=[{kind:'open_order',orderId:ORDER,orderNumber:34646},{kind:'show_orders',filter:'ready'}];
 m.saveKitchenChat(storage,'k',[{kind:'user',id:'u1',text:'Was ist mit 34646?'},{kind:'agent',id:'a1',text:ANSWER,actions},{kind:'agent',id:'a2',text:'Ohne Knöpfe'}],new Map());
 assert.deepEqual(m.loadKitchenChat(storage,'k').messages,[{kind:'user',id:'u1',text:'Was ist mit 34646?'},{kind:'agent',id:'a1',text:ANSWER,actions},{kind:'agent',id:'a2',text:'Ohne Knöpfe'}]);
 const saved=JSON.parse(store.get('k'));
 saved.items[1].actions=[{kind:'delete_all'},{kind:'open_order',orderId:'not-a-uuid',orderNumber:1},actions[1]];
 store.set('k',JSON.stringify(saved));
 assert.deepEqual(m.loadKitchenChat(storage,'k').messages[1].actions,[actions[1]]);
});

test('Vorführ-Modus: unkenntliche values in an answer stay as they are and never turn the line bold',()=>{
 const line='Nr. 88925 von M*** ist neu. Rückruf an +49 *** ** 12, Mail ***@***.';
 assert.deepEqual(a.inlineParts(line),[{kind:'text',text:line}]);
 assert.equal(a.answerPlainText('## Bestellung von M***\n'+line),'Bestellung von M***\n'+line);
 assert.deepEqual(a.inlineParts('**Kunde:** M***'),[{kind:'bold',text:'Kunde:'},{kind:'text',text:' M***'}]);
 assert.equal(text(render(AgentAnswer,{text:line}).$('.agent-answer-p')),line);
});
