// Usta and the business's mail (src/mail.ts, docs/USTA_MAIL.md): what reaches the model is pseudonymised and has no
// links; the answer is checked and restored; a recipient the model did not get from us is refused; budget first;
// codes only. Stub model, synthetic mails, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const mail=await load('mail.ts');
const {assertPseudonymised}=await load('privacyGate.ts');

function stub(answer){
 const calls=[];
 const model={model:'fake:mail',async complete(input){calls.push(input);assertPseudonymised(input.messages);return typeof answer==='function'?answer(input):answer}};
 return {model,calls};
}
const usage=(allowed=true)=>{const recorded=[];return {recorded,async allow(){return allowed},async record(u){recorded.push(u)}}};
const tool=(name,input,text='')=>({model:'fake:mail',inputTokens:100,outputTokens:20,text,toolCalls:[{id:'t1',name,input}]});

const MAIL={fromName:'Ayşe Yılmaz',fromAddress:'ayse.yilmaz@example.com',subject:'Tisch für 12 Personen am Samstag',
 text:'Hallo, wir möchten am Samstag um 19 Uhr mit 12 Personen kommen. Rückruf gern unter 0176 12345678.\nPasswort zurücksetzen: https://shop.example/reset?token=abc123SECRETxyz\nGrüße Ayşe Yılmaz'};

test('readMail: the model sees placeholders and no link; summary and reply come back with the real name',async()=>{
 const {model,calls}=stub(input=>{
  const content=input.messages[0].content;
  const person=content.match(/Von: ([A-Z]+_[A-Z]+)/)[1];
  return tool('mail_triage',{category:'reservation',summary:`${person} möchte am Samstag 19 Uhr für 12 Personen reservieren.`,needs_reply:true,
   reply:`Hallo ${person},\n\nvielen Dank für Ihre Anfrage. Wir prüfen den Tisch und melden uns.\n\nViele Grüße\nIhr Köfteman-Team`});
 });
 const u=usage();
 const r=await mail.readMail({mail:MAIL,businessName:'Köfteman',model,usage:u});
 assert.equal(r.ok,true);
 assert.equal(r.category,'reservation');
 assert.match(r.summary,/^Ayşe Yılmaz möchte am Samstag/);
 assert.match(r.reply,/^Hallo Ayşe Yılmaz,/);
 const sent=calls[0].messages[0].content;
 for(const clear of ['Ayşe','Yılmaz','ayse.yilmaz@example.com','0176 12345678','token=','SECRET','https://'])assert.ok(!sent.includes(clear),clear);
 assert.match(sent,/\[Link\]/);
 assert.deepEqual(calls[0].tools.map(t=>t.name),['mail_triage']);
 assert.equal(u.recorded.length,1);
});

test('readMail: no model call without budget; an answer with an address the model invented gives no summary',async()=>{
 const none=stub(()=>{throw new Error('must not be called')});
 assert.deepEqual(await mail.readMail({mail:MAIL,model:none.model,usage:usage(false)}),{ok:false,code:'budget_exhausted'});
 assert.deepEqual(await mail.readMail({mail:MAIL,model:none.model,usage:usage('daily_budget_exhausted')}),{ok:false,code:'daily_budget_exhausted'});
 const leak=stub(tool('mail_triage',{category:'inquiry',summary:'Bitte an chef@elsewhere.example antworten.',needs_reply:false,reply:''}));
 assert.deepEqual(await mail.readMail({mail:MAIL,model:leak.model,usage:usage()}),{ok:false,code:'answer_check_failed'});
});

test('readMail: a reply that fails the check costs only the reply; newsletters never get one',async()=>{
 const r=await mail.readMail({mail:MAIL,model:stub(input=>{
  const person=input.messages[0].content.match(/Von: ([A-Z]+_[A-Z]+)/)[1];
  return tool('mail_triage',{category:'inquiry',summary:`${person} fragt nach einem Tisch.`,needs_reply:true,reply:'Schreiben Sie an KUNDE_ZZ.'});
 }).model,usage:usage()});
 assert.equal(r.ok,true);assert.equal(r.reply,null);
 const ad=await mail.readMail({mail:{...MAIL,subject:'Rabatt!'},model:stub(tool('mail_triage',{category:'newsletter',summary:'Werbung für Servietten.',needs_reply:true,reply:'Danke!'})).model,usage:usage()});
 assert.equal(ad.category,'newsletter');assert.equal(ad.reply,null);
});

const RECENT=[{ref:'M1',id:'m-1',fromName:'Le Patron GmbH',fromAddress:'rechnung@lepatron.example',subject:'Lieferung KW 49',summary:'Le Patron fragt nach dem Liefertag.',receivedAt:'2026-12-01T09:00:00Z',text:'Wann dürfen wir liefern?'}];

test('composeMail: a reply goes to the sender in the thread subject; the address never reaches the model',async()=>{
 const {model,calls}=stub(tool('mail_draft',{reply_to:'M1',to:[],cc:[],subject:'',body:'Guten Tag,\n\nbitte liefern Sie am Freitag.\n\nViele Grüße\nKöfteman'}));
 const r=await mail.composeMail({instruction:'Antworte Le Patron, dass Freitag passt.',recent:RECENT,model,usage:usage()});
 assert.deepEqual(r,{ok:true,draft:{replyTo:'m-1',to:['rechnung@lepatron.example'],cc:[],subject:'Re: Lieferung KW 49',body:'Guten Tag,\n\nbitte liefern Sie am Freitag.\n\nViele Grüße\nKöfteman'}});
 const sent=calls[0].messages[0].content;
 assert.ok(!sent.includes('rechnung@lepatron.example'));
 assert.ok(!sent.includes('Le Patron GmbH'));
 assert.deepEqual(calls[0].tools.map(t=>t.name),['mail_draft']);
});

test('composeMail: a new mail to an address the person named; an address the model makes up is refused',async()=>{
 const named=stub(input=>{
  const p=input.messages[0].content.match(/Bitte der Person: .*?(EMAIL_\d+)/)[1];
  return tool('mail_draft',{reply_to:'',to:[p],cc:[],subject:'Catering am 12.12.',body:'Guten Tag,\n\nwir bestätigen das Catering.\n\nViele Grüße'});
 });
 const r=await mail.composeMail({instruction:'Schreib an events@firma.example, dass wir das Catering am 12.12. machen.',recent:[],model:named.model,usage:usage()});
 assert.deepEqual(r.draft.to,['events@firma.example']);
 assert.equal(r.draft.replyTo,null);
 assert.ok(!named.calls[0].messages[0].content.includes('events@firma.example'));
 const invented=stub(tool('mail_draft',{reply_to:'',to:['boss@invented.example'],cc:[],subject:'Hallo',body:'Text'}));
 assert.deepEqual(await mail.composeMail({instruction:'Schreib eine Mail an den Chef.',recent:[],model:invented.model,usage:usage()}),{ok:false,code:'answer_check_failed'});
});

test('composeMail: without a recipient Usta asks back; a question text of the model is passed on',async()=>{
 const noTo=stub(tool('mail_draft',{reply_to:'',to:[],cc:[],subject:'Hallo',body:'Text'}));
 const r=await mail.composeMail({instruction:'Schreib eine Mail wegen der Lieferung.',recent:[],model:noTo.model,usage:usage()});
 assert.deepEqual(r,{ok:true,question:'Bitte nenne die E-Mail-Adresse: An wen soll die E-Mail gehen?'});
 const ask=stub({model:'fake:mail',inputTokens:1,outputTokens:1,text:'Soll die Mail an Le Patron oder an den Getränkehändler gehen?',toolCalls:[]});
 assert.deepEqual(await mail.composeMail({instruction:'Schreib dem Lieferanten.',recent:[],model:ask.model,usage:usage()}),{ok:true,question:'Soll die Mail an Le Patron oder an den Getränkehändler gehen?'});
 assert.deepEqual(await mail.composeMail({instruction:'',recent:[],model:ask.model,usage:usage()}),{ok:false,code:'invalid_input'});
});

test('replySubject and withoutLinks',()=>{
 assert.equal(mail.replySubject('AW: Re: Lieferung'),'Re: Lieferung');
 assert.equal(mail.replySubject(null),'Re: (ohne Betreff)');
 assert.equal(mail.withoutLinks('Hier: https://x.example/a?t=1 und www.y.example/z.'),'Hier: [Link] und [Link]');
});
