// Checking a model answer and putting the real values back (src/session.ts): only placeholders the session issued are
// accepted; unknown placeholders, real values and invented names are rejected, never silently passed on.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const {createPseudonymSession}=await load('session.ts');

const people=[
 {type:'customer',id:1,name:'Tolga Yılmaz',phone:'0176 12345678',address:'Haus Meisterei'},
 {type:'customer',id:2,name:'Zeynep Kaya'},
 {type:'driver',id:3,name:'Jürgen Weißmüller'},
];
function prepared(){
 const session=createPseudonymSession({entities:people});
 const request=session.pseudonymize('Wer bestellt öfter, Tolga Yılmaz oder Zeynep Kaya? Fährt Jürgen Weißmüller heute? Tolga hat 0176 12345678 hinterlassen.');
 const [a,b]=session.placeholders().filter(p=>p.kind==='customer').map(p=>p.placeholder);
 const driver=session.placeholders().find(p=>p.kind==='driver').placeholder;
 const phone=session.placeholders().find(p=>p.kind==='phone').placeholder;
 return {session,request,a,b,driver,phone};
}

test('a clean answer: placeholders go back to the real names, with the German genitive',()=>{
 const {session,request,a,b,driver,phone}=prepared();
 assert.ok(request.includes(a)&&request.includes(b)&&request.includes(driver)&&request.includes(phone));
 const result=session.restore(`${a} bestellt öfter als ${b}. ${driver}s Tour beginnt um 17 Uhr. Rückruf unter ${phone}.`);
 assert.deepEqual(result,{ok:true,text:'Tolga Yılmaz bestellt öfter als Zeynep Kaya. Jürgen Weißmüllers Tour beginnt um 17 Uhr. Rückruf unter 0176 12345678.',issues:[]});
});

test('the placeholder case the model chose does not matter; the prefix must still be ours',()=>{
 const {session,a}=prepared();
 const lower=a.replace(/^KUNDE/,'Kunde');
 assert.equal(session.restore(`${lower} hat bestellt.`).text,'Tolga Yılmaz hat bestellt.');
});

test('an unknown placeholder is rejected; check() lists the issues',()=>{
 const {session,a}=prepared();
 const unknown=['KUNDE_A','KUNDE_B','KUNDE_C'].find(p=>!session.placeholders().some(x=>x.placeholder===p));
 const answer=`${a} und ${unknown} haben bestellt, ebenso PERSON_ZZ und KUNDE_4711.`;
 const rejected=session.restore(answer);
 assert.equal(rejected.ok,false);
 assert.equal(rejected.text,undefined,'nothing to show when rejected');
 assert.deepEqual(rejected.issues.map(i=>[i.kind,i.placeholder]),[['unknown_placeholder',unknown],['unknown_placeholder','PERSON_ZZ'],['unknown_placeholder','KUNDE_4711']]);
 assert.deepEqual(session.check(answer).map(i=>[i.kind,i.placeholder]),[['unknown_placeholder',unknown],['unknown_placeholder','PERSON_ZZ'],['unknown_placeholder','KUNDE_4711']]);
});

test('known address and phone clear text in the answer are leaks',()=>{
 const session=createPseudonymSession({entities:people,nameDetectors:false});
 session.pseudonymize('Lieferung an Haus Meisterei, Rückruf 0176 12345678.');
 const addressLeak=session.restore('Treffpunkt bleibt Haus Meisterei.');
 assert.equal(addressLeak.ok,false);
 assert.deepEqual(addressLeak.issues.map(i=>[i.kind,i.detector]),[['clear_value','address']]);
 const phoneLeak=session.restore('Rückruf unter +49 176 1234 5678.');
 assert.equal(phoneLeak.ok,false);
 assert.ok(phoneLeak.issues.some(i=>i.kind==='clear_value'&&i.detector==='phone'));
 for(const answer of ['Rückruf unter 17612345678.','Rückruf unter 176 12345678.']){
  const bare=session.restore(answer);
  assert.equal(bare.ok,false,answer);
  assert.ok(bare.issues.some(i=>i.kind==='clear_value'&&i.detector==='phone'),answer);
 }
});

test('short known clear values are leaks as whole tokens, not as substrings',()=>{
 const session=createPseudonymSession({
  entities:[{type:'customer',id:9,name:'Ali Vural',address:'Hof',customerNumber:'AB1',email:'a@b'}],
  nameDetectors:false,
 });
 const out=session.pseudonymizeContext({customer:{address:'Hof',customerNumber:'AB1',email:'a@b'}});
 assert.match(String(out.customer.address),/^ADRESSE_[A-Z0-9]+$/);
 assert.match(String(out.customer.customerNumber),/^KUNDENNR_[A-Z0-9]+$/);
 assert.match(String(out.customer.email),/^EMAIL_[A-Z0-9]+$/);
 for(const [answer,detector] of [['Treffpunkt am Hof.','address'],['Nummer AB1 gilt.','customerNumber'],['Mail an a@b bitte.','email']]){
  const leak=session.restore(answer);
  assert.equal(leak.ok,false,answer);
  assert.ok(leak.issues.some(i=>i.kind==='clear_value'&&i.detector===detector),`${detector} in ${answer}`);
 }
 assert.equal(session.restore('Hoffnung und AB10 und a@bc bleiben normal.').ok,true);
});

test('invented names and clear contact data in the answer are caught; the issue never carries the value',()=>{
 const {session,a}=prepared();
 const answer=`${a} hat bestellt. Herr Schmidt war auch da, erreichbar unter 0221 5556677 oder schmidt@example.de; Ayşe Demir ebenfalls.`;
 const {ok,issues}=session.restore(answer);
 assert.equal(ok,false);
 assert.deepEqual(issues.map(i=>[i.kind,i.detector]),[['invented_name','salutation'],['clear_value','phone'],['clear_value','email'],['invented_name','first-name']]);
 for(const issue of issues)assert.equal(answer.slice(issue.start,issue.end).length,issue.end-issue.start);
 const json=JSON.stringify(issues);
 for(const clear of ['Schmidt','5556677','schmidt@','Ayşe','Demir'])assert.ok(!json.includes(clear),clear);
});

test('a real name of a known person in the answer (the model must not know it) is a leak',()=>{
 const {session}=prepared();
 const {ok,issues}=session.restore('Weißmüller fährt heute, Tolga Yilmaz hat bestellt.');
 assert.equal(ok,false);
 assert.deepEqual(issues.map(i=>[i.kind,i.detector]),[['clear_value','known-entity'],['clear_value','known-entity']]);
});

test('ordinary answers without people pass; the name layer can be switched off for the check as well',()=>{
 const {session}=prepared();
 assert.deepEqual(session.restore('Im Oktober gab es 412 Bestellungen, 38 % davon mit Lieferung. Am 01.11.2026 ist geschlossen.'),
  {ok:true,text:'Im Oktober gab es 412 Bestellungen, 38 % davon mit Lieferung. Am 01.11.2026 ist geschlossen.',issues:[]});
 for(const phrase of ['Im Oktober 412 Bestellungen.','Am Freitag 3 Lieferungen.','Im Januar 2026.','Zum Menü 2.','An der Kasse 12 Euro.','An der Theke 4.']){
  const result=session.restore(phrase);
  assert.equal(result.ok,true,phrase);
  assert.equal(result.text,phrase);
 }
 const quiet=createPseudonymSession({nameDetectors:false});
 assert.equal(quiet.restore('Herr Schmidt war da.').ok,true);
 assert.equal(quiet.restore('Herr Schmidt, 0221 5556677').ok,false,'patterns are always checked');
 for(const leak of ['Am Neumarkt 3, 50667 Köln Bestellungen.','An der Alster 17 Euro bitte.']){
  const result=quiet.restore(leak);
  assert.equal(result.ok,false,leak);
  assert.ok(result.issues.some(i=>i.kind==='clear_value'&&i.detector==='address'),leak);
 }
});

test('known customer number spelling variants in the answer are leaks',()=>{
 const session=createPseudonymSession({
  entities:[{type:'customer',id:1,name:'Tolga Yılmaz',customerNumber:'K-4711'}],
  nameDetectors:false,
 });
 session.pseudonymize('Kundennummer K-4711');
 for(const answer of ['Es geht um K4711.','Es geht um K 4711.','Es geht um K-4711.','Es geht um K4711 2.','K4711 5 Stück bestellt.']){
  const leak=session.restore(answer);
  assert.equal(leak.ok,false,answer);
  assert.ok(leak.issues.some(i=>i.kind==='clear_value'&&i.detector==='customerNumber'),answer);
 }
 const numeric=createPseudonymSession({
  entities:[{type:'customer',id:1,name:'Tolga Yılmaz',customerNumber:4711}],
  nameDetectors:false,
 });
 numeric.pseudonymize('Kundennummer 4711');
 for(const answer of ['Es geht um 4711.','Es geht um 4711 2.','4711 5 Stück bestellt.']){
  const leak=numeric.restore(answer);
  assert.equal(leak.ok,false,answer);
  assert.ok(leak.issues.some(i=>i.kind==='clear_value'&&i.detector==='customerNumber'),answer);
 }
});

test('known formatted person id from structured context echoed in clear is a leak',()=>{
 const session=createPseudonymSession({nameDetectors:false});
 const out=session.pseudonymizeContext({order:{customerId:'KD-4712',total:10}});
 const ref=String(out.order.customerId);
 assert.match(ref,/^REF_\d+$/);
 const leak=session.restore('Kunde KD-4712 hat bestellt.');
 assert.equal(leak.ok,false);
 assert.ok(leak.issues.some(i=>i.kind==='clear_value'&&i.detector==='reference'));
 assert.deepEqual(session.restore(`Kunde ${ref} hat bestellt.`),{ok:true,text:'Kunde KD-4712 hat bestellt.',issues:[]});
});

test('nameless person entity does not treat type word as clear name',()=>{
 const session=createPseudonymSession({entities:[{type:'person',id:1}],nameDetectors:false});
 assert.deepEqual(session.restore('Eine Person hat angerufen.'),{ok:true,text:'Eine Person hat angerufen.',issues:[]});
});

test('issued person placeholder clear values and name parts in the answer are leaks',()=>{
 const field=createPseudonymSession({nameDetectors:false});
 field.pseudonymizeContext({contact:{name:'Kerstin Unbekannt'}});
 const kerstin=field.restore('Kerstin Unbekannt war da.');
 assert.equal(kerstin.ok,false);
 assert.ok(kerstin.issues.some(i=>i.kind==='clear_value'));
 const part=field.restore('Kerstin kommt morgen.');
 assert.equal(part.ok,false);
 assert.ok(part.issues.some(i=>i.kind==='clear_value'));

 const salutation=createPseudonymSession();
 salutation.pseudonymize('Herr Schmidt hat reklamiert');
 const schmidt=salutation.restore('Schmidt kommt morgen.');
 assert.equal(schmidt.ok,false);
 assert.ok(schmidt.issues.some(i=>i.kind==='clear_value'));
});

test('the session never shows its mapping: JSON, inspect and string forms carry only a count',async()=>{
 const {session}=prepared();
 const {inspect}=await import('node:util');
 for(const shown of [JSON.stringify(session),inspect(session),inspect({session},{depth:5}),String(Object.keys(session))]){
  for(const clear of ['Tolga','Yılmaz','Zeynep','Weißmüller','12345678'])assert.ok(!shown.includes(clear),`${clear} in ${shown}`);
 }
 assert.deepEqual(JSON.parse(JSON.stringify(session)),{session:'pseudonym',placeholders:session.placeholders().length});
});

// Vorführ-Modus (docs/VORFUEHRMODUS.md): the same check, but a placeholder becomes the masked shape of its value, the
// shapes of the database's demo_mask_* (202612021902_demo_mode.sql).
test('restore with mask: masked shapes instead of the real values, the check unchanged',()=>{
 const {session,a,b,driver,phone}=prepared();
 const result=session.restore(`${a} bestellt öfter als ${b}. ${driver}s Tour beginnt um 17 Uhr. Rückruf unter ${phone}.`,{mask:true});
 assert.deepEqual(result,{ok:true,text:'T*** bestellt öfter als Z***. J***s Tour beginnt um 17 Uhr. Rückruf unter +49 *** ** 78.',issues:[]});
 assert.equal(session.restore('Tolga Yılmaz bestellt.',{mask:true}).ok,false,'a clear value is still refused');
 assert.equal(session.restore('KUNDE_ZZ bestellt.',{mask:true}).ok,false,'an unknown placeholder is still refused');
});

test('masked shapes per kind',async()=>{
 const {maskedValue,maskName,maskPhone}=await load('mask.ts');
 assert.equal(maskName(' ayşe Kaya'),'A***');
 assert.equal(maskName(''),'***');
 assert.equal(maskPhone('0176 1234 5612'),'+49 *** ** 12');
 assert.equal(maskPhone('+49 176 1234 5612'),'+49 *** ** 12');
 assert.equal(maskPhone('0049 176 1234 5612'),'+49 *** ** 12');
 assert.equal(maskPhone('+90 532 123 45 67'),'+** *** ** 67');
 assert.equal(maskPhone('176 1234567'),'+49 *** ** 67','a German number without its leading 0, as demo_mask_phone');
 assert.equal(maskPhone('+ 49 176 1234567'),'+49 *** ** 67','a space after the +, as demo_mask_phone');
 assert.equal(maskPhone('00 49 176 1234567'),'+** *** ** 67');
 assert.equal(maskPhone('112'),'***');
 assert.equal(maskedValue('email','erika@example.invalid'),'***@***');
 assert.equal(maskedValue('address','Teststraße 7'),'Straße ausgeblendet');
 assert.equal(maskedValue('iban','DE02120300000000202051'),'IBAN ausgeblendet');
 assert.equal(maskedValue('reference','abc'),'***');
 assert.equal(maskedValue('staff','Jürgen Weißmüller'),'J***');
});
