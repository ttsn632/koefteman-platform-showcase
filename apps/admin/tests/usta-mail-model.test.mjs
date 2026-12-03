// Usta E-Mails, the pure part and the screens (docs/USTA_MAIL.md): forward targets, newsletters, invoices, the chat's
// mail intent, the event, the draft card (sender, recipients, the sent-log copy, subject, text and attachments visible
// before "Senden"; nothing sent without it), the chat line a stored draft leaves (no addresses, no text) and the page
// E-Mails. Synthetic data; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {loadModule} from './load-module.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {JSDOM}=require('jsdom');
const {createElement:h}=await import(import.meta.resolve('react'));
const {renderToStaticMarkup}=await import(import.meta.resolve('react-dom/server'));
const model=await loadModule('../src/ustaMailModel.ts');
const inbound=await loadModule('../../../packages/documents/src/inbound.ts');
const card=(await loadModule('../src/ui/MailDraftCard.tsx')).default;
const messages=await loadModule('../src/ui/AgentMessages.tsx');
const store=await loadModule('../src/kitchenAgentModel.ts');
const app=await loadModule('../src/ustaAppModel.ts');
const roles=await loadModule('../src/roleModel.ts');

const render=(Component,props={})=>{const doc=new JSDOM(`<!doctype html><body>${renderToStaticMarkup(h(Component,props))}</body>`).window.document;return {doc,$:s=>doc.querySelector(s),$$:s=>[...doc.querySelectorAll(s)]}};
const text=el=>el?.textContent.replace(/\s+/g,' ').trim();
const DRAFT={id:'3d000000-0000-4000-8000-000000000001',mailId:'3a000000-0000-4000-8000-000000000001',status:'draft',from:'info@koefteman.example',fromName:'Köfteman',
 to:['bestellung@lepatron.example'],cc:['chef@lepatron.example'],bcc:null,sentCopyTo:'inhaber@gmail.example',subject:'Re: Lieferung KW 49',body:'Guten Tag,\n\nFreitag passt.',
 attachments:[{documentId:'3b000000-0000-4000-8000-000000000001',fileName:'Bestellung.pdf',mimeType:'application/pdf',sizeBytes:204800}],inReplyTo:true,source:'ai',
 createdAt:'2026-12-02T09:00:00Z',updatedAt:'2026-12-02T09:00:00Z',sentAt:null,errorCode:null,masked:false};

test('forward target: per recipient domain from USTA_MAIL_FORWARD; none without a setting or for another domain',()=>{
 const set='koefteman.de=inhaber@gmail.example, other.example = x@y.example';
 assert.equal(model.forwardTarget(set,'Info@Koefteman.de'),'inhaber@gmail.example');
 assert.equal(model.forwardTarget(set,'jobs@other.example'),'x@y.example');
 assert.equal(model.forwardTarget(set,'info@fremd.example'),null);
 assert.equal(model.forwardTarget(undefined,'info@koefteman.de'),null);
 assert.equal(model.forwardTarget('koefteman.de=kein-adressat','info@koefteman.de'),null);
});

test('newsletters and auto-replies are recognised by their headers, ordinary mail is not',()=>{
 const one=(key,value)=>[{key,value}];
 assert.equal(inbound.bulkMail(one('list-unsubscribe','<https://x.example/u>')),true);
 assert.equal(inbound.bulkMail(one('precedence','bulk')),true);
 assert.equal(inbound.bulkMail(one('auto-submitted','auto-replied')),true);
 assert.equal(inbound.bulkMail(one('auto-submitted','no')),false);
 assert.equal(inbound.bulkMail(one('subject','Lieferung')),false);
});

test('invoices by subject, file name or text; the chat\'s mail intent',()=>{
 assert.ok(model.looksLikeInvoice('Ihre Rechnung 4711',[],null));
 assert.ok(model.looksLikeInvoice('Dokumente',['Invoice-2026-12.pdf'],null));
 assert.ok(!model.looksLikeInvoice('Lieferung Freitag',['Lieferplan.pdf'],'Wann dürfen wir liefern?'));
 for(const q of ['Schreib Le Patron eine Mail, dass Freitag passt','Antworte Le Patron, dass Freitag passt','E-Mail an events@firma.example wegen Samstag','Beantworte die Anfrage von gestern'])
  assert.ok(model.mailIntent(q),q);
 for(const q of ['Wie läuft der Tag?','Welche Bestellungen warten?','Was ist mit Nr. 512?'])assert.ok(!model.mailIntent(q),q);
});

test('chat routing: a mail request mentioning hours or statistics, and the answer to Usta\'s question back, stay in the mail chat',async()=>{
 const hours=await loadModule('../src/hoursAgentModel.ts'),stats=await loadModule('../src/statsAgentModel.ts');
 const ruhetag='Schreib den Lieferanten eine Mail, dass Montag Ruhetag ist',umsatz='Schick dem Steuerberater eine Mail mit dem Umsatz vom November';
 assert.ok(hours.isHoursQuestion(ruhetag)&&stats.isStatsQuestion(umsatz),'both would go to Usta in Öffnungszeiten / Statistik');
 assert.ok(model.staysInMailChat(ruhetag,[]));
 assert.ok(model.staysInMailChat(umsatz,[]));
 const asked=[{kind:'user',text:'Schreib Le Patron eine Mail'},{kind:'agent',text:'Welchen Betreff soll die E-Mail haben?'}];
 assert.ok(model.staysInMailChat('Betriebsferien im Dezember',asked));
 assert.ok(model.staysInMailChat('info@firma.example',[{kind:'agent',text:'Bitte nenne die E-Mail-Adresse: An wen soll die E-Mail gehen?'}]));
 assert.ok(!model.staysInMailChat('Betriebsferien im Dezember',[{kind:'agent',text:'Gern geschehen.'}]));
 assert.ok(!model.staysInMailChat('Wann haben wir Montag geöffnet?',[]));
 const recipient=[{kind:'agent',text:'Bitte nenne die E-Mail-Adresse: An wen soll die E-Mail gehen?'}];
 for(const q of ['Wie viel Umsatz hatten wir gestern?','Haben wir Montag Ruhetag?'])assert.ok(!model.staysInMailChat(q,recipient),q);
 assert.ok(!model.staysInMailChat('Wie viel Umsatz hatten wir gestern?',asked),'a question is no subject');
});

test('chat routing: the questions back the screens recognise are exactly the ones composeMail asks',async()=>{
 const questions=await loadModule('../../../packages/agents/src/mailQuestions.ts');
 assert.equal(model.MAIL_RECIPIENT_QUESTION,questions.MAIL_RECIPIENT_QUESTION);
 assert.equal(model.MAIL_SUBJECT_QUESTION,questions.MAIL_SUBJECT_QUESTION);
 for(const asked of [questions.MAIL_RECIPIENT_QUESTION,questions.MAIL_SUBJECT_QUESTION])
  assert.ok(model.staysInMailChat(asked===questions.MAIL_RECIPIENT_QUESTION?'info@firma.example':'Betriebsferien',[{kind:'agent',text:asked}]),asked);
});

test('mail event: category in the title, the summary as reason (at most 300), complaints to check',()=>{
 assert.deepEqual(model.mailEvent('supplier','Fragt nach dem Liefertag.','Lieferung'),{title:'Neue E-Mail: Lieferant',reason:'Fragt nach dem Liefertag.',severity:'info'});
 assert.equal(model.mailEvent('complaint',null,'Kalt geliefert').severity,'warning');
 assert.equal(model.mailEvent('other','x'.repeat(400),null).reason.length,300);
 assert.equal(model.mailIdOfEvent('mail_new:3a000000-0000-4000-8000-000000000001'),'3a000000-0000-4000-8000-000000000001');
 assert.equal(model.mailIdOfEvent('order_unaccepted:3a000000-0000-4000-8000-000000000001'),null);
});

test('recipients typed by hand: plain addresses only, names and lists refused',()=>{
 assert.deepEqual(model.parseRecipients('A@Firma.example, b@firma.example; a@firma.example'),{addresses:['a@firma.example','b@firma.example'],invalid:[]});
 assert.deepEqual(model.parseRecipients('Max <max@firma.example>').invalid.length,1);
});

test('draft card: from, to, cc, the sent-log copy, subject, text and attachments before "Senden"; Senden / Bearbeiten / Verwerfen',()=>{
 const {$,$$}=render(card,{draft:DRAFT,onSend(){},onSave(){},onDiscard(){}});
 const rows=$$('.mail-card-head dt').map(dt=>`${text(dt)}: ${text(dt.nextElementSibling)}`);
 assert.deepEqual(rows,['Von: Köfteman <info@koefteman.example>','An: bestellung@lepatron.example','Cc: chef@lepatron.example',
  'Kopie: inhaber@gmail.example (Gesendet-Ablage)','Betreff: Re: Lieferung KW 49']);
 assert.equal($('.mail-card-body').textContent,'Guten Tag,\n\nFreitag passt.');
 assert.match(text($('.mail-card-attachments')),/Bestellung\.pdf\s*200 KB/);
 assert.deepEqual($$('.approval-buttons button').map(text),['Senden','Bearbeiten','Verwerfen']);
 assert.match(text($('.mail-card')),/Gesendet wird erst mit deinem Klick auf „Senden“/);
 assert.equal($('.approval-head b').textContent,'Antwort');
});

test('draft card: a sent mail has no buttons and says when; a failed one shows its reason and can be sent again',()=>{
 const sent=render(card,{draft:{...DRAFT,status:'sent',sentAt:'2026-12-02T10:15:00Z'},onSend(){}});
 assert.equal(sent.$$('.approval-buttons button').length,0);
 assert.match(text(sent.$('.mail-card')),/Gesendet 02\.12\., 11:15 · Kopie an inhaber@gmail\.example/);
 const failed=render(card,{draft:{...DRAFT,status:'failed',errorCode:'provider_rejected'},error:model.refusalText('provider_rejected'),onSend(){}});
 assert.match(text(failed.$('[role=alert]')),/Mail-Dienst hat die E-Mail abgelehnt/);
 assert.equal(failed.$('.approval-buttons button').textContent,'Senden');
 const none=render(card,{draft:DRAFT});
 assert.ok(none.$$('.approval-buttons button').every(b=>b.disabled),'without handlers nothing can be clicked');
});

test('draft card: a send the mail service did not confirm says so and offers no "Bearbeiten" (a change would send it anew)',()=>{
 const {$,$$}=render(card,{draft:{...DRAFT,status:'failed',errorCode:'send_unconfirmed'},onSend(){},onSave:async()=>true,onDiscard(){}});
 assert.equal(text($('[role=alert]')),'Die E-Mail wurde möglicherweise schon gesendet. Bitte im Gesendet-Ordner prüfen.');
 assert.deepEqual($$('.approval-buttons button').map(b=>text(b)),['Senden','Verwerfen']);
 const refused=render(card,{draft:{...DRAFT,status:'failed',errorCode:'provider_rejected'},onSend(){},onSave:async()=>true,onDiscard(){}});
 assert.match(text(refused.$('[role=alert]')),/Mail-Dienst hat die E-Mail abgelehnt/);
 assert.ok(refused.$$('.approval-buttons button').some(b=>text(b)==='Bearbeiten'));
});

test('draft card in the Vorführ-Modus: the masked values, a short notice, nothing to send, change or discard',()=>{
 const {$,$$,doc}=render(card,{draft:{...DRAFT,masked:true,to:['***@***'],cc:[],subject:'Betreff ausgeblendet',body:null,
  attachments:[{...DRAFT.attachments[0],fileName:'Anhang ausgeblendet'}]},onSend(){},onSave:async()=>true,onDiscard(){}});
 assert.match(text(doc.body),/Vorführ-Modus: Empfänger, Betreff und Text sind ausgeblendet/);
 assert.ok(!text(doc.body).includes('lepatron'));
 assert.equal($('.approval-buttons'),null);
 assert.equal($$('button').length,0);
});

test('draft card: "Speichern" keeps the form and the typed text until the change is stored',async()=>{
 const win=new JSDOM('<!doctype html><body></body>',{url:'https://admin.koefteman.example/',pretendToBeVisual:true}).window;
 const keys=['window','document','navigator','HTMLElement','Node','IS_REACT_ACT_ENVIRONMENT'];
 const saved=Object.fromEntries(keys.map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
 for(const k of keys)Object.defineProperty(globalThis,k,{value:k==='IS_REACT_ACT_ENVIRONMENT'?true:win[k],configurable:true,writable:true});
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const container=win.document.createElement('div');win.document.body.appendChild(container);
 const root=createRoot(container);
 const results=[false,true],edits=[];
 const props={draft:DRAFT,onSend(){},onDiscard(){},onSave:async edit=>{edits.push(edit);return results.shift()}};
 const button=label=>[...container.querySelectorAll('button')].find(b=>b.textContent===label);
 const subject=()=>[...container.querySelectorAll('label')].find(l=>l.textContent.startsWith('Betreff'))?.querySelector('input');
 try{
  await act(async()=>root.render(h(card,props)));
  await act(async()=>button('Bearbeiten').click());
  const input=subject();
  Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype,'value').set.call(input,'Re: Lieferung KW 50');
  await act(async()=>input.dispatchEvent(new win.Event('input',{bubbles:true})));
  await act(async()=>button('Speichern').click());
  assert.equal(edits[0].subject,'Re: Lieferung KW 50');
  assert.equal(subject()?.value,'Re: Lieferung KW 50','refused: still editing, the input kept');
  await act(async()=>root.render(h(card,{...props,draft:{...DRAFT},error:'Diese E-Mail wurde inzwischen gesendet oder verworfen. Bitte neu laden.'})));
  assert.equal(subject()?.value,'Re: Lieferung KW 50','a new draft object does not reset the form while editing');
  await act(async()=>button('Speichern').click());
  assert.equal(subject(),undefined,'stored: the card shows the draft again');
  assert.ok(button('Senden'));
 }finally{
  await act(async()=>root.unmount());
  for(const [k,d] of Object.entries(saved)){if(d)Object.defineProperty(globalThis,k,d);else Reflect.deleteProperty(globalThis,k);}
 }
});

test('"Antwort entwerfen" finds the open reply draft Usta stored with the mail (newest first), not a sent or discarded one',()=>{
 const d=(id,mailId,status,updatedAt)=>({...DRAFT,id,mailId,status,updatedAt});
 const drafts=[d('a','m1','sent','2026-12-02T10:00:00Z'),d('b','m1','draft','2026-12-02T08:00:00Z'),d('c','m1','failed','2026-12-02T09:00:00Z'),
  d('e','m2','discarded','2026-12-02T11:00:00Z')];
 assert.equal(model.openReplyDraft(drafts,'m1')?.id,'c');
 assert.equal(model.openReplyDraft(drafts,'m2'),null);
 assert.equal(model.openReplyDraft(drafts,'m3'),null);
});

test('chat: the mail draft renders as the card; a stored chat keeps one line, without addresses or text',()=>{
 const {$}=render(messages.AgentMessageView,{message:{kind:'mailDraft',id:'mail-1',draft:DRAFT},onMailSend(){},onMailSave(){},onMailDiscard(){}});
 assert.ok($('.agent-msg-card .mail-card'));
 const saved=new Map();
 const storage={getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v),removeItem:k=>saved.delete(k),key:i=>[...saved.keys()][i]??null,get length(){return saved.size}};
 store.saveKitchenChat(storage,'chat',[{kind:'user',id:'u1',text:'Antworte Le Patron'},{kind:'mailDraft',id:'mail-1',draft:DRAFT}],new Map());
 const raw=[...saved.values()].join('');
 assert.ok(!raw.includes('lepatron.example')&&!raw.includes('Freitag passt')&&!raw.includes('inhaber@'),'no address or text stored');
 assert.match(raw,/E-Mail-Entwurf „Re: Lieferung KW 49“: senden oder bearbeiten unter \*\*E-Mails → Entwürfe\*\*/);
 assert.equal(store.mailDraftLine({...DRAFT,status:'sent'}),'E-Mail „Re: Lieferung KW 49“ gesendet. Sie steht unter **E-Mails → Gesendet**.');
});

test('E-Mails: a view for owners and admins only; the app\'s "Ansehen" of a mail event opens it',()=>{
 for(const r of ['owner','admin'])assert.ok(roles.viewsForRole(r).includes('mail'),r);
 for(const r of ['staff','kitchen','cashier','driver'])assert.ok(!roles.viewsForRole(r).includes('mail'),r);
 assert.equal(app.adminLink({admin_view:'mail',order_id:null},'aaaaaaaa-0000-4000-8000-00000000000a'),'/?ansicht=mail&betrieb=aaaaaaaa-0000-4000-8000-00000000000a');
});

test('inbox list: newest first, advertising and spam only when asked for',()=>{
 const m=(id,at,silent)=>({id,receivedAt:at,silent});
 const list=[m('a','2026-12-01T08:00:00Z',false),m('b','2026-12-02T08:00:00Z',true),m('c','2026-12-02T09:00:00Z',false)];
 assert.deepEqual(model.inboxMails(list,false).map(x=>x.id),['c','a']);
 assert.deepEqual(model.inboxMails(list,true).map(x=>x.id),['c','b','a']);
});
