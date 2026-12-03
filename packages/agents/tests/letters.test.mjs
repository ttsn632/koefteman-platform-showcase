// Usta reads a letter (src/letters.ts, docs/USTA_BELEGE.md "Briefe und Dokumente"): what reaches the model is
// pseudonymised and has no links; the answer is checked and restored; a reply address must come from the letter; a
// deadline must be plausible; budget first; codes only. Stub model, synthetic letters, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const letters=await load('letters.ts');
const {assertPseudonymised}=await load('privacyGate.ts');

function stub(answer){
 const calls=[];
 const model={model:'fake:letters',async complete(input){calls.push(input);assertPseudonymised(input.messages);return typeof answer==='function'?answer(input):answer}};
 return {model,calls};
}
const usage=(allowed=true)=>{const recorded=[];return {recorded,async allow(){return allowed},async record(u){recorded.push(u)}}};
const tool=input=>({model:'fake:letters',inputTokens:300,outputTokens:80,text:'',toolCalls:[{id:'t1',name:'letter_brief',input}]});
const brief=(over={})=>({needs_reply:false,category:'Behörde',sender:'Stadt Beispielstadt, Ordnungsamt',letter_date:'2026-11-28',deadline:'',
 summary:'Die Stadt bestätigt die Gaststättenerlaubnis.',proposal:'Ablegen, nichts zu tun.',reply_email:'',reply_subject:'',reply:'',...over});

const LETTER=['Stadt Beispielstadt · Ordnungsamt · Musterweg 1 · 12345 Beispielstadt',
 'Sachbearbeiterin: Frau Erika Mustermann, Tel. 0301 2345678, erika.mustermann@ordnungsamt.example',
 'Beispielstadt, 28.11.2026',
 'Aktenzeichen 32-1/2026',
 'Sehr geehrte Damen und Herren,',
 'für die Außenbewirtschaftung benötigen wir bis zum 15.12.2026 einen Lageplan. Bitte antworten Sie an erika.mustermann@ordnungsamt.example.',
 'Weitere Infos: https://beispielstadt.example/formulare?id=abc123',
 'Mit freundlichen Grüßen\nErika Mustermann'].join('\n');

test('readLetter: the model sees placeholders and no link; summary, sender and reply come back with the real values',async()=>{
 const {model,calls}=stub(input=>{
  const content=input.messages[0].content;
  const email=content.match(/(EMAIL_\d+)/)[1];
  const person=content.match(/Frau ([A-Z]+_[A-Z]+)/)[1];
  return tool(brief({needs_reply:true,deadline:'2026-12-15',summary:`${person} vom Ordnungsamt will bis 15.12. einen Lageplan für die Außenbewirtschaftung.`,
   proposal:'Lageplan bis 15.12. per Mail schicken.',reply_email:email,reply_subject:'Aktenzeichen 32-1/2026: Lageplan',
   reply:`Sehr geehrte Frau ${person},\n\nanbei erhalten Sie den Lageplan [Anlage einfügen].\n\nMit freundlichen Grüßen\nKöfteman`}));
 });
 const u=usage();
 const r=await letters.readLetter({text:LETTER,today:'2026-12-03',businessName:'Köfteman',model,usage:u});
 assert.equal(r.ok,true);
 assert.equal(r.letter.needsReply,true);
 assert.equal(r.letter.category,'Behörde');
 assert.equal(r.letter.letterDate,'2026-11-28');
 assert.equal(r.letter.deadline,'2026-12-15');
 assert.match(r.letter.summary,/^Erika Mustermann vom Ordnungsamt/);
 assert.equal(r.letter.reply.to,'erika.mustermann@ordnungsamt.example');
 assert.match(r.letter.reply.body,/^Sehr geehrte Frau Erika Mustermann,/);
 assert.equal(r.letter.reply.subject,'Aktenzeichen 32-1/2026: Lageplan');
 const sent=calls[0].messages[0].content;
 for(const clear of ['Erika','Mustermann','erika.mustermann@ordnungsamt.example','0301 2345678','https://','abc123'])assert.ok(!sent.includes(clear),clear);
 assert.match(sent,/Heute: 2026-12-03/);
 assert.match(sent,/<brief>/);
 assert.deepEqual(calls[0].tools.map(t=>t.name),['letter_brief']);
 assert.equal(calls[0].maxTokens,letters.LETTER_MAX_TOKENS);
 assert.equal(u.recorded.length,1);
 assert.equal(u.recorded[0].inputTokens,300);
});

test('readLetter: only filed: no reply, the category falls back to Sonstiges, an unknown deadline is dropped',async()=>{
 const r=await letters.readLetter({text:'Ihre Versicherungspolice für 2027 liegt bei.',today:'2026-12-03',
  model:stub(tool(brief({category:'Zirkus',letter_date:'2026-02-30',deadline:'irgendwann',reply:'Danke!'}))).model,usage:usage()});
 assert.equal(r.ok,true);
 assert.deepEqual({...r.letter},{needsReply:false,category:'Sonstiges',sender:'Stadt Beispielstadt, Ordnungsamt',letterDate:null,deadline:null,
  summary:'Die Stadt bestätigt die Gaststättenerlaubnis.',proposal:'Ablegen, nichts zu tun.',reply:null});
});

test('readLetter: a letter date before 2000 or more than a year ahead is dropped, the reading stays',async()=>{
 for(const day of ['1998-05-04','2062-01-01','2027-12-04']){
  const r=await letters.readLetter({text:'Ihre Versicherungspolice liegt bei.',today:'2026-12-03',
   model:stub(tool(brief({letter_date:day}))).model,usage:usage()});
  assert.equal(r.ok,true,day);
  assert.equal(r.letter.letterDate,null,day);
 }
 assert.equal(letters.plausibleLetterDate('2000-01-01','2026-12-03'),'2000-01-01');
 assert.equal(letters.plausibleLetterDate('2027-12-03','2026-12-03'),'2027-12-03');
});

test('readLetter: a reply address the letter never gave is not taken; the reply stays a letter text',async()=>{
 const r=await letters.readLetter({text:'Bitte teilen Sie uns bis 20.12.2026 Ihre Öffnungszeiten mit. Ihr Gewerbeamt',today:'2026-12-03',
  model:stub(tool(brief({needs_reply:true,deadline:'2026-12-20',reply_email:'info@gewerbeamt.example',reply:'Sehr geehrte Damen und Herren,\n\nunsere Öffnungszeiten …'}))).model,usage:usage()});
 assert.equal(r.ok,true);
 assert.equal(r.letter.reply.to,null);
 assert.match(r.letter.reply.body,/Öffnungszeiten/);
});

test('readLetter: no model call without budget or text; an answer with a clear value the model invented gives no briefing',async()=>{
 const none=stub(()=>{throw new Error('must not be called')});
 assert.deepEqual(await letters.readLetter({text:LETTER,today:'2026-12-03',model:none.model,usage:usage(false)}),{ok:false,code:'budget_exhausted'});
 assert.deepEqual(await letters.readLetter({text:LETTER,today:'2026-12-03',model:none.model,usage:usage('daily_budget_exhausted')}),{ok:false,code:'daily_budget_exhausted'});
 assert.deepEqual(await letters.readLetter({text:'  ',today:'2026-12-03',model:none.model,usage:usage()}),{ok:false,code:'invalid_input'});
 assert.deepEqual(await letters.readLetter({text:LETTER,today:'gestern',model:none.model,usage:usage()}),{ok:false,code:'invalid_input'});
 assert.equal(none.calls.length,0);
 const leak=stub(tool(brief({summary:'Bitte an PERSON_ZZ antworten.'})));
 assert.deepEqual(await letters.readLetter({text:LETTER,today:'2026-12-03',model:leak.model,usage:usage()}),{ok:false,code:'answer_check_failed'});
 const empty=stub({model:'fake:letters',inputTokens:10,outputTokens:1,text:'Hallo',toolCalls:[]});
 assert.deepEqual(await letters.readLetter({text:LETTER,today:'2026-12-03',model:empty.model,usage:usage()}),{ok:false,code:'model_invalid_response'});
});

test('plausibleDeadline: not long gone, not years ahead, never before the letter',()=>{
 assert.equal(letters.plausibleDeadline('2026-12-15','2026-12-03','2026-11-28'),'2026-12-15');
 assert.equal(letters.plausibleDeadline('2026-11-01','2026-12-03',null),'2026-11-01');
 assert.equal(letters.plausibleDeadline('2026-09-01','2026-12-03',null),null);
 assert.equal(letters.plausibleDeadline('2031-01-01','2026-12-03',null),null);
 assert.equal(letters.plausibleDeadline('2026-11-20','2026-12-03','2026-11-28'),null);
 assert.equal(letters.plausibleDeadline('2026-02-30','2026-12-03',null),null);
 assert.equal(letters.isoDay(' 2026-12-03 '),'2026-12-03');
});

test('letter_brief: a strict schema (every property required, nothing else)',()=>{
 const schema=letters.LETTER_TOOL.inputSchema;
 assert.equal(schema.additionalProperties,false);
 assert.deepEqual([...schema.required].sort(),Object.keys(schema.properties).sort());
});
