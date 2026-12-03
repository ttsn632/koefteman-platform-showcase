// Belege page of the admin (src/documentsModel.ts): status badges, filters with counts, amounts in and out, the edit
// form's changes, suggestion marks, which actions a document offers, the overview entry and the German refusals.
// Pure model, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const m=await loadModule('../src/documentsModel.ts');
const doc=(over={})=>({id:'d1',source:'upload',status:'review',sendState:null,sendError:null,fileName:'Rechnung.pdf',mimeType:'application/pdf',sizeBytes:2048,path:'t/d1.pdf',
 supplierName:'Metro AG',invoiceNumber:'R-1',documentDate:'2026-10-01',totalCents:11900,vatCents:1900,currency:'EUR',category:'Wareneinkauf',documentType:'invoice',note:null,
 extraction:null,extractionStatus:'none',emailFrom:null,emailSubject:null,receivedAt:null,createdAt:'2026-10-02T08:00:00Z',updatedAt:'2026-10-02T08:00:00Z',editedAt:null,
 createdBy:null,reviewedAt:null,reviewedBy:null,rejectReason:null,approvedAt:null,sentAt:null,sentTo:null,sendNo:0,sentNo:0,hints:[],sensitive:false,...over});

test('status badge: the four statuses, and an open or stopped send above them',()=>{
 assert.deepEqual(m.statusBadge(doc()),{label:'Zu prüfen',tone:'warn'});
 assert.deepEqual(m.statusBadge(doc({status:'approved'})),{label:'Freigegeben',tone:'confirmed'});
 assert.deepEqual(m.statusBadge(doc({status:'sent'})),{label:'Gesendet',tone:'ok'});
 assert.deepEqual(m.statusBadge(doc({status:'rejected'})),{label:'Abgelehnt',tone:'neutral'});
 assert.deepEqual(m.statusBadge(doc({status:'approved',sendState:'queued'})),{label:'Wird gesendet',tone:'preparing'});
 assert.deepEqual(m.statusBadge(doc({status:'sent',sendState:'queued'})),{label:'Wird erneut gesendet',tone:'preparing'});
 assert.deepEqual(m.statusBadge(doc({status:'approved',sendState:'failed'})),{label:'Senden fehlgeschlagen',tone:'danger'});
});

test('filters with counts, review first, the e-mails last',()=>{
 assert.deepEqual(m.filterOptions({review:3,approved:1,sent:7,rejected:0,all:11,queued:0,failed:0,mails:2}).map(o=>[o.label,o.count,o.alert]),
  [['Zu prüfen',3,true],['Freigegeben',1,false],['Gesendet',7,false],['Abgelehnt',0,false],['Alle',11,false],['E-Mails',2,false]]);
 assert.equal(m.filterOptions({review:0,approved:0,sent:0,rejected:0,all:0,queued:0,failed:0})[0].alert,false);
 assert.deepEqual(m.filterOptions(null).map(o=>o.count),[undefined,undefined,undefined,undefined,undefined,undefined]);
 assert.deepEqual(m.filterOptions(null).map(o=>o.value),['review','approved','sent','rejected','all','mails']);
});

test('e-mails: list line, sender, why no text is shown, what an uploaded Outlook file became, history and refusals',()=>{
 const mail=(over={})=>({id:'m1',source:'email',subject:'Rechnung Oktober',fromAddress:'buchhaltung@lieferant.example',fromName:'Dilek Ünal',sentAt:'2026-10-29T08:14:00Z',
  sensitive:false,hasText:true,createdAt:'2026-10-29T08:15:00Z',updatedAt:'2026-10-29T08:15:00Z',createdBy:null,attachments:[{id:'d1'},{id:'d2'}],...over});
 assert.equal(m.mailTitle(mail()),'Rechnung Oktober');
 assert.equal(m.mailTitle(mail({subject:null})),'(ohne Betreff)');
 assert.equal(m.mailSender(mail()),'Dilek Ünal <buchhaltung@lieferant.example>');
 assert.equal(m.mailSender(mail({fromName:null})),'buchhaltung@lieferant.example');
 assert.equal(m.mailSender(mail({fromName:null,fromAddress:null})),'Absender unbekannt');
 assert.match(m.mailMeta(mail()),/^Dilek Ünal · .*2026.* · 2 Belege im Anhang · per E-Mail$/);
 assert.match(m.mailMeta(mail({source:'upload',sensitive:true,attachments:[]})),/kein Beleg im Anhang · Outlook-Datei hochgeladen · sensibel$/);
 assert.equal(m.mailTextNote(mail()),null);
 assert.match(m.mailTextNote(mail({sensitive:true,hasText:false})),/^Sensibel/);
 assert.match(m.mailTextNote(mail({hasText:false})),/keinen lesbaren Text/);
 assert.equal(m.mailUploadMessage({documents:[{}],skipped:0}),'E-Mail gespeichert, ihr Anhang ist ein Beleg „Zu prüfen“.');
 assert.equal(m.mailUploadMessage({documents:[{},{}],skipped:1,warning:'Text fehlt.'}),
  'E-Mail gespeichert, 2 Anhänge sind Belege „Zu prüfen“. Ein weiterer Anhang ist kein Beleg (nur PDF, Foto oder E-Rechnung). Text fehlt.');
 assert.equal(m.mailUploadMessage({documents:[],skipped:2}),'E-Mail gespeichert. Sie hat keinen Beleg im Anhang. 2 weitere Anhänge sind kein Beleg (nur PDF, Foto oder E-Rechnung).');
 assert.equal(m.isMailUpload({mail:null,documents:[],skipped:0}),true);
 assert.equal(m.isMailUpload(doc()),false);
 assert.equal(m.historyLine({kind:'action',action:'mail.sensitive',actor:'owner@example.invalid'}),'Als sensibel markiert, Text gelöscht · owner@example.invalid');
 assert.equal(m.documentErrorMessage({hint:'mail_not_found'}),'Diese E-Mail gibt es nicht (mehr). Bitte die Seite neu laden.');
 assert.match(m.rowMeta(doc({source:'upload',mailId:'m1'})),/aus Outlook-E-Mail/);
 assert.match(m.rowMeta(doc({source:'email',mailId:'m1'})),/per E-Mail/);
});

test('amounts: German input to cents and back',()=>{
 for(const [input,cents] of [['119,00',11900],['119',11900],['1.234,5',123450],['-12,30',-1230],['119.99',11999],['  7,5 € ',750],['',null]])
  assert.equal(m.parseEuro(input),cents,input);
 for(const input of ['12,345','abc','1,2,3','12.3.4'])assert.equal(m.parseEuro(input),undefined,input);
 assert.equal(m.centsInput(11900),'119,00');
 assert.equal(m.centsInput(null),'');
 assert.equal(m.formatCents(11900),'119,00 €');
 assert.equal(m.formatCents(null),'–');
 assert.equal(m.formatSize(2048),'2 KB');
 assert.equal(m.formatSize(3.5*1024*1024),'3,5 MB');
});

test('edit form: only changed fields go to the RPC; invalid amounts and currencies are named',()=>{
 const d=doc();
 const form=m.formFrom(d);
 assert.deepEqual(m.changes(d,form),{fields:{}});
 assert.deepEqual(m.changes(d,{...form,total:'120,50',supplierName:' Metro Deutschland ',category:''}),{fields:{supplierName:'Metro Deutschland',totalCents:12050,category:null}});
 assert.match(m.changes(d,{...form,total:'zwölf'}).error,/Betrag/);
 assert.match(m.changes(d,{...form,vat:'1,234'}).error,/Umsatzsteuer/);
 assert.match(m.changes(d,{...form,currency:'Euro'}).error,/Währung/);
 assert.deepEqual(m.changes(d,{...form,currency:'chf'}),{fields:{currency:'CHF'}});
});

test('sensitive letters: the mark is a field of the edit form, shown in the list, and the AI is not offered for them',()=>{
 const d=doc({extractionStatus:'none'});
 const form=m.formFrom(d);
 assert.equal(form.sensitive,false);
 assert.deepEqual(m.changes(d,{...form,sensitive:true}),{fields:{sensitive:true}});
 const marked=doc({sensitive:true});
 assert.deepEqual(m.changes(marked,m.formFrom(marked)),{fields:{}});
 assert.deepEqual(m.changes(marked,{...m.formFrom(marked),sensitive:false}),{fields:{sensitive:false}});
 assert.match(m.extractionNote(marked,'on'),/Sensibel: wird nicht mit KI ausgelesen/);
 assert.equal(m.actionsFor(marked,true).readAgain,false);
 assert.equal(m.actionsFor(d,true).readAgain,true);
 assert.match(m.rowMeta(marked),/sensibel/);
 assert.doesNotMatch(m.rowMeta(d),/sensibel/);
 assert.match(m.documentErrorMessage({hint:'sensitive'}),/sensibel markiert/);
});

test('suggestion marks and the note about the extraction',()=>{
 const d=doc({extraction:{supplierName:'Metro AG',totalCents:9999,provider:'anthropic'},extractionStatus:'done'});
 assert.equal(m.isSuggested(d,'supplierName'),true);
 assert.equal(m.isSuggested(d,'totalCents'),false,'the human changed it');
 assert.equal(m.isSuggested({...d,status:'approved'},'supplierName'),false);
 assert.match(m.extractionNote(d,'on'),/Vorschläge der KI/);
 assert.match(m.extractionNote(doc({extractionStatus:'pending'}),'on'),/gerade aus … Nichts eintragen/);
 assert.match(m.extractionNote(doc({mimeType:'application/xml',extractionStatus:'done'}),'not_configured'),/E-Rechnung/);
});

test('actions: review edits and approves (send only with an address), approved sends, sent re-sends only explicitly, nothing while queued',()=>{
 const on=(d,enabled=true)=>Object.entries(m.actionsFor(d,enabled)).filter(([,v])=>v).map(([k])=>k).sort();
 assert.deepEqual(on(doc()),['approve','approveAndSend','edit','readAgain','reject']);
 assert.deepEqual(on(doc(),false),['approve','edit','readAgain','reject']);
 assert.deepEqual(on(doc({status:'approved'})),['reopen','send']);
 assert.deepEqual(on(doc({status:'approved'}),false),['reopen']);
 assert.deepEqual(on(doc({status:'approved',sendState:'queued'})),[]);
 assert.deepEqual(on(doc({status:'approved',sendState:'failed'})),['reopen','send']);
 assert.deepEqual(on(doc({status:'sent'})),['resend']);
 assert.deepEqual(on(doc({status:'sent',sendState:'queued'})),[]);
 assert.deepEqual(on(doc({status:'rejected'})),['reopen']);
 assert.deepEqual(on(doc({mimeType:'application/xml'})),['approve','approveAndSend','edit','reject']);
 // Only bookkeeping documents are sent or read again by the AI; letters and other documents are filed, an undecided kind is neither.
 for(const type of ['letter','document',null]){
  assert.deepEqual(on(doc({documentType:type})),['approve','edit','reject'],String(type));
  assert.deepEqual(on(doc({documentType:type,status:'approved'})),['reopen'],String(type));
 }
 for(const type of ['receipt','credit_note'])assert.ok(m.actionsFor(doc({documentType:type}),true).approveAndSend,type);
});

test('kinds: bookkeeping documents are sendable, letters and documents are filed ("Abgelegt")',()=>{
 assert.deepEqual(m.SENDABLE_TYPES,['invoice','receipt','credit_note']);
 assert.equal(m.isSendable('invoice'),true);
 assert.equal(m.isSendable('letter'),false);
 assert.equal(m.isSendable(null),false);
 assert.equal(m.isFiledOnly('document'),true);
 assert.equal(m.isFiledOnly(null),false);
 assert.deepEqual(m.statusBadge(doc({status:'approved',documentType:'letter'})),{label:'Abgelegt',tone:'ok'});
 assert.deepEqual(m.statusBadge(doc({status:'approved',documentType:null})),{label:'Freigegeben',tone:'confirmed'});
 assert.deepEqual(Object.values(m.TYPE_LABELS),['Rechnung','Kassenbon / Quittung','Gutschrift','Beleg (Art offen)','Brief','Sonstiges Dokument']);
 assert.match(m.documentErrorMessage({code:'55000',hint:'not_sendable'}),/Briefe und Dokumente/);
});

test('hints: the most serious first; duplicates block the approval until confirmed',()=>{
 const hints=[{code:'missing_fields',severity:'info',message:'x'},{code:'date_old',severity:'warn',message:'y'},{code:'duplicate_file',severity:'danger',message:'z'}];
 assert.equal(m.severest(hints).code,'duplicate_file');
 assert.equal(m.severest(hints.slice(0,2)).code,'date_old');
 assert.equal(m.severest([]),null);
 assert.equal(m.blocksApproval(hints),true);
 assert.equal(m.blocksApproval([{code:'possible_duplicate',severity:'warn',message:''}]),false);
 assert.equal(m.hintTone('info'),'info');
});

test('list rows and history lines',()=>{
 assert.equal(m.rowTitle(doc({supplierName:null})),'Rechnung.pdf');
 assert.equal(m.rowMeta(doc()),'Rechnung · 01.10.2026 · 119,00 € · hochgeladen · Nr. R-1');
 assert.match(m.rowMeta(doc({supplierName:null,documentDate:null,totalCents:null,invoiceNumber:null,source:'email'})),/per E-Mail$/);
 assert.equal(m.historyLine({at:'x',kind:'action',action:'document.approved',actor:'owner@example.invalid'}),'Freigegeben · owner@example.invalid');
 assert.equal(m.historyLine({at:'x',kind:'job',action:'document.mail',outcome:'retry',message:'Der Mailversand war gerade nicht erreichbar.'}),
  'Mail an Lexware · wird wiederholt · Der Mailversand war gerade nicht erreichbar.');
});

test('overview entry and the Lexware card',()=>{
 assert.equal(m.documentsTodo(null),null);
 assert.equal(m.documentsTodo({review:0,failed:0}),null);
 assert.deepEqual(m.documentsTodo({review:1,failed:0}),{title:'Belege prüfen',detail:'1 Beleg zu prüfen'});
 assert.deepEqual(m.documentsTodo({review:3,failed:2}),{title:'Belege prüfen und senden',detail:'3 Belege zu prüfen · 2 Belege nicht gesendet'});
 assert.equal(m.lexwareCardStatus({sendingEnabled:true}),'Verbunden');
 assert.equal(m.lexwareCardStatus(null),'Nicht verbunden');
});

test('refusals in German by hint; senders parsed one per line or comma',()=>{
 assert.match(m.documentErrorMessage({code:'55000',hint:'target_missing'}),/Lexware Office/);
 assert.match(m.documentErrorMessage({code:'55000',hint:'already_sent'}),/Erneut senden/);
 assert.match(m.documentErrorMessage({code:'42501'}),/Berechtigung/);
 assert.equal(m.documentErrorMessage({code:'XX000',message:'internal detail'},'Fallback'),'Fallback');
 assert.deepEqual(m.parseSenders(' Inhaber@Example.de\n@lieferant.de, inhaber@example.de ;x@y.de '),['inhaber@example.de','@lieferant.de','x@y.de']);
});

test('text (OCR): what the detail says per state; sensitive letters and e-invoices; this device running or failed',()=>{
 const settings=(over={})=>({aiExtraction:false,platform:{aiConfigured:false,...over}});
 const t=(over,s=settings(),device=null)=>m.textNote(doc({textStatus:'waiting_ai',textSource:null,textPages:null,textAt:null,...over}),s,device);
 assert.deepEqual(t({}),{tone:'info',text:'Text wird ausgelesen, sobald KI eingerichtet ist.'});
 assert.equal(t({},settings({aiConfigured:true})).text,'Text wird ausgelesen, sobald das KI-Auslesen eingeschaltet ist.');
 assert.match(t({},settings(),{progress:'Seite 2 von 3'}).text,/^Text wird auf diesem Gerät erkannt … \(Seite 2 von 3\)$/);
 assert.match(t({},settings(),{progress:null,failed:true}).text,/nicht erkannt werden/);
 assert.deepEqual(t({textStatus:'done',textSource:'device_ocr',textPages:2,text:'a\fb'}),{tone:'ok',text:'Text auf dem Gerät erkannt · 2 Seiten.'});
 assert.equal(t({textStatus:'done',textSource:'ai',textPages:1,text:'a'}).text,'Text von der KI ausgelesen.');
 // Only the first pages read: said so, with the pages of the document.
 assert.deepEqual(t({textStatus:'done',textSource:'device_ocr',textPages:45,text:Array.from({length:30},(_,i)=>`S${i+1}`).join('\f')}),
  {tone:'warn',text:'Text auf dem Gerät erkannt: Seiten 1-30 von 45.'});
 assert.equal(t({textStatus:'done',textSource:'ai',textPages:3,text:'a\f\f'}).text,'Text von der KI ausgelesen · 3 Seiten.');
 assert.equal(t({textStatus:'done',textSource:'pdf_text',textPages:1,text:'a'}).text,'Text aus der PDF übernommen.');
 assert.equal(t({textStatus:'done',textSource:'ai',text:null}).text,'Auf diesem Beleg wurde kein Text gefunden.');
 assert.equal(t({textStatus:'pending'}).text,'Die KI liest den Text gerade aus …');
 assert.equal(t({textStatus:'failed'}).tone,'warn');
 assert.match(t({sensitive:true,textStatus:'none'}).text,/^Sensibel: Es wird kein Text erkannt/);
 assert.equal(t({mimeType:'application/xml',textStatus:'none'}),null);
 assert.equal(t({textStatus:'none'}),null);
 // Letters and documents are never read by the AI, an unclassified one only once it is a Beleg: no promise of an AI reading.
 for(const documentType of ['letter','document']){
  assert.equal(t({documentType},settings({aiConfigured:true})).text,'Briefe und Dokumente liest die KI nie; der Text wird nur auf dem Gerät erkannt.',documentType);
  assert.doesNotMatch(t({documentType},settings(),{progress:null,failed:true}).text,/KI eingerichtet/,documentType);
 }
 assert.equal(t({documentType:null}).text,'Der Text wird auf dem Gerät erkannt; mit KI erst, wenn das Dokument als Beleg eingeordnet ist.');
 // Recognize here: only when the text waits or failed, never for a sensitive letter or an e-invoice.
 assert.equal(m.canRecognizeHere(doc({textStatus:'waiting_ai'})),true);
 assert.equal(m.canRecognizeHere(doc({textStatus:'failed',mimeType:'image/jpeg'})),true);
 for(const over of [{textStatus:'done'},{textStatus:'pending'},{textStatus:'waiting_ai',sensitive:true},{textStatus:'waiting_ai',mimeType:'application/xml'}])
  assert.equal(m.canRecognizeHere(doc(over)),false,JSON.stringify(over));
});

test('text history line and missing Belege RPCs in words',()=>{
 assert.equal(m.historyLine({at:'2026-10-22T08:00:00Z',kind:'action',action:'document.text_recognized',actor:'inhaber@example.de'}),'Text erkannt · inhaber@example.de');
 assert.equal(m.documentErrorMessage({code:'PGRST202',message:'Could not find the function'}),'Belege sind auf dem Server noch nicht eingerichtet (Datenbank-Update der Plattform fehlt).');
});

test('no typing after a capture: the AI fills in the fields; while it is not there a hint says so instead of asking for input',()=>{
 const settings=(aiConfigured,aiExtraction)=>({aiExtraction,platform:{aiConfigured}});
 assert.equal(m.aiState(null),'not_configured');
 assert.equal(m.aiState(settings(false,true)),'not_configured');
 assert.equal(m.aiState(settings(true,false)),'tenant_off');
 assert.equal(m.aiState(settings(true,true)),'on');
 // A Beleg upload (kind still open), not read yet.
 const fresh=doc({supplierName:null,invoiceNumber:null,documentDate:null,totalCents:null,vatCents:null,category:null,documentType:'receipt_unspecified',extractionStatus:'none',editedAt:null,
  hints:[{code:'type_missing',severity:'info',message:'Art noch offen'},{code:'missing_fields',severity:'info',message:'Noch leer'},{code:'duplicate_file',severity:'danger',message:'Duplikat'}]});
 // An inbound attachment nobody has classified: never read by the AI until someone does.
 const unclassified={...fresh,documentType:null};
 assert.equal(m.extractionNote(fresh,'not_configured'),'Felder werden automatisch ausgelesen, sobald die KI eingerichtet ist. Bis dahin muss nichts eingetragen werden.');
 assert.match(m.extractionNote(fresh,'tenant_off'),/sobald das KI-Auslesen in den Einstellungen eingeschaltet ist/);
 assert.equal(m.extractionNote(fresh,'on'),'Felder werden gleich automatisch ausgelesen.');
 // No "still empty" or "choose the kind" prompt while the AI is about to fill them in; real problems stay.
 assert.deepEqual(m.visibleHints(fresh,'on').map(h=>h.code),['duplicate_file']);
 for(const ai of ['on','tenant_off','not_configured']) assert.deepEqual(m.visibleHints({...fresh,extractionStatus:'pending'},ai).map(h=>h.code),['duplicate_file'],ai);
 // Without the AI the open kind is still asked for (it decides whether the Beleg can go to Lexware), the empty fields are not.
 for(const ai of ['tenant_off','not_configured']) assert.deepEqual(m.visibleHints(fresh,ai).map(h=>h.code),['type_missing','duplicate_file'],ai);
 assert.equal(m.asksForType(fresh,'not_configured',true),true);
 assert.equal(m.asksForType(fresh,'on',true),false,'the AI chooses the kind');
 assert.equal(m.asksForType({...fresh,editedAt:'2026-10-22T09:00:00Z'},'on',true),true,'edited: the AI will not read it');
 assert.equal(m.actionsFor(fresh,true).approveAndSend,false,'an open kind is not sent');
 assert.equal(m.actionsFor(fresh,true).readAgain,true,'the AI may read a Beleg whose kind is open');
 // Unclassified or a letter: the AI never fills it in, so no promise; the kind is asked for, the empty fields are shown.
 for(const ai of ['on','tenant_off','not_configured']){
  assert.equal(m.extractionNote(unclassified,ai),null,ai);
  assert.deepEqual(m.visibleHints(unclassified,ai).map(h=>h.code),['type_missing','missing_fields','duplicate_file'],ai);
  assert.equal(m.extractionNote({...fresh,documentType:'letter'},ai),null,ai);
 }
 assert.equal(m.fieldsFromAi(unclassified),false);
 assert.equal(m.fieldsFromAi({...fresh,documentType:'letter'}),false);
 // A human edited it, it is sensitive, an e-invoice or already decided: the prompts and notes are as before.
 for(const over of [{editedAt:'2026-10-22T09:00:00Z'},{sensitive:true},{mimeType:'application/xml'},{status:'approved'},{extractionStatus:'failed'},{extractionStatus:'unavailable'}]){
  assert.equal(m.fieldsFromAi({...fresh,...over}),false,JSON.stringify(over));
  assert.equal(m.visibleHints({...fresh,...over},'on').length,3,JSON.stringify(over));
 }
 // One click on a kind next to the approve buttons classifies an inbound attachment (then the AI may read it) and makes
 // "Freigeben und senden" available.
 for(const ai of ['on','tenant_off','not_configured'])assert.equal(m.asksForType(unclassified,ai,true),true,ai);
 assert.equal(m.asksForType(unclassified,'not_configured',false),false,'sending is off');
 assert.equal(m.asksForType({...fresh,documentType:'letter'},'not_configured',true),false);
 assert.deepEqual(m.QUICK_TYPES.filter(t=>m.isSendable(t)),m.QUICK_TYPES);
 for(const type of m.QUICK_TYPES){
  const picked=m.changes(unclassified,{...m.formFrom(unclassified),documentType:type});
  assert.deepEqual(picked,{fields:{documentType:type}});
  assert.equal(m.actionsFor({...unclassified,documentType:type},true).approveAndSend,true,type);
 }
 assert.equal(m.actionsFor(unclassified,true).approveAndSend,false);
 // What an upload or scan is: Beleg by default, or Brief.
 assert.deepEqual(m.UPLOAD_KINDS.map(k=>[k.value,k.label]),[['receipt_unspecified','Beleg'],['letter','Brief']]);
 assert.equal(m.extractionNote({...fresh,editedAt:'2026-10-22T09:00:00Z'},'not_configured'),null);
 assert.match(m.extractionNote({...fresh,sensitive:true},'not_configured'),/von Hand/);
 // The confirmation after saving, per file.
 const photo={mimeType:'image/jpeg',sensitive:false,extractionStatus:'pending',documentType:'receipt_unspecified'},letter={...photo,sensitive:true,extractionStatus:'none'};
 const xml={mimeType:'application/xml',sensitive:false,extractionStatus:'done',documentType:'invoice'},badXml={...xml,extractionStatus:'none'};
 const brief={...photo,documentType:'letter',extractionStatus:'none'};
 assert.equal(m.savedMessage([brief],'on'),'Beleg gespeichert. Brief: nie mit KI ausgelesen; der Text wird auf diesem Gerät erkannt.');
 assert.match(m.savedMessage([photo,brief],'on'),/1 Beleg: Die KI liest .* 1 Brief: nie mit KI ausgelesen/);
 assert.equal(m.savedMessage([photo],'not_configured'),'Beleg gespeichert. Felder werden automatisch ausgelesen, sobald die KI eingerichtet ist.');
 assert.equal(m.savedMessage([photo],'on',{scan:true}),'Scan gespeichert. Die KI liest die Felder aus; beim Freigeben nur prüfen.');
 assert.match(m.savedMessage([photo,photo,photo],'tenant_off'),/^3 Belege gespeichert\. .*eingeschaltet ist\.$/);
 assert.equal(m.savedMessage([letter],'on'),'Beleg gespeichert. Sensibel: ohne KI und ohne Texterkennung; die Felder beim Prüfen eintragen.');
 assert.equal(m.savedMessage([xml],'on'),'Beleg gespeichert. E-Rechnung: Felder aus der Datei übernommen (ohne KI); beim Freigeben nur prüfen.');
 assert.doesNotMatch(m.savedMessage([xml,xml],'not_configured'),/KI eingerichtet/,'e-invoices do not wait for the AI');
 assert.match(m.savedMessage([badXml],'on'),/E-Rechnung: nicht lesbar; die Felder beim Prüfen eintragen\.$/);
 assert.equal(m.savedMessage([photo,photo,letter,xml],'on'),'4 Belege gespeichert. 2 Belege: Die KI liest die Felder aus; beim Freigeben nur prüfen. '
  +'1 E-Rechnung: Felder aus der Datei übernommen (ohne KI); beim Freigeben nur prüfen. 1 sensibel: ohne KI und ohne Texterkennung; die Felder beim Prüfen eintragen.');
});

test('Z-Berichte aus HelloCash: marked in the list; the settings say whether they failed, wait for a Lexware address or went out',()=>{
 assert.match(m.rowMeta(doc({source:'hellocash',documentType:'receipt',supplierName:'Köfteman',invoiceNumber:'Z-123'})),/Kassenbon \/ Quittung · .* · aus HelloCash · Nr\. Z-123/);
 const z=(over={})=>({available:true,runDate:'2026-11-13',checkedAt:'2026-11-13T05:05:00Z',errorCode:null,error:null,
  last:{number:123,closedAt:'2026-11-12T22:41:07Z',documentId:'d1',status:'sent',sendState:null,totalCents:234560},unsent:0,...over});
 assert.equal(m.zReportState(null),null);
 assert.equal(m.zReportState({sendingEnabled:true}),null,'database update missing: nothing to say');
 assert.equal(m.zReportState({sendingEnabled:true,zReports:z({available:false})}),null,'HelloCash not connected');
 const failed=m.zReportState({sendingEnabled:true,zReports:z({errorCode:'hellocash_forbidden',error:'Dem HelloCash-Token fehlt die Berechtigung reports:read.'})});
 assert.equal(failed.tone,'danger');
 assert.match(failed.text,/fehlgeschlagen: Dem HelloCash-Token fehlt die Berechtigung reports:read/);
 const waiting=m.zReportState({sendingEnabled:false,zReports:z({unsent:2})});
 assert.equal(waiting.tone,'warn');
 assert.match(waiting.text,/2 Z-Berichte sind abgelegt, aber nicht gesendet: Es ist keine Lexware-Adresse eingetragen/);
 assert.match(m.zReportState({sendingEnabled:false,zReports:z({unsent:1})}).text,/^Ein Z-Bericht ist abgelegt/);
 assert.match(m.zReportState({sendingEnabled:false,zReports:z()}).text,/abgelegt, aber nicht gesendet, solange keine Lexware-Adresse/);
 const sent=m.zReportState({sendingEnabled:true,zReports:z()});
 assert.equal(sent.tone,'ok');
 assert.match(sent.text,/^Zuletzt: Z-Bericht Nr\. 123 vom .*2026, 2\.345,60\s€, an Lexware gesendet\.$/);
 assert.match(m.zReportState({sendingEnabled:true,zReports:z({last:null})}).text,/erste Z-Bericht kommt am nächsten Morgen/);
});
