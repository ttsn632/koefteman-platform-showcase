// Pseudonymisation (src/session.ts, src/detectors.ts, src/names.ts): known people from the database first, then patterns
// for contact data and identifiers, then the optional name layer. Synthetic German and Turkish data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const {createPseudonymSession,pseudonymize}=await load('session.ts');
const {PATTERN_DETECTORS,validIban}=await load('detectors.ts');

const PLACEHOLDER=/^(KUNDE|FAHRER|MITARBEITER|PERSON|EMAIL|TELEFON|IBAN|ADRESSE|KUNDENNR|KENNUNG|REF)_([A-Z]{1,2}|\d{1,3})$/;
const entities=()=>[
 {type:'customer',id:'7b1e0c52-0000-4000-8000-000000004711',name:'Tolga Yılmaz',email:'tolga.yilmaz@example.de',phone:'0176 12345678',address:'Lindenstraße 4, 50674 Köln',customerNumber:'K-4711',iban:'DE89 3704 0044 0532 0130 00'},
 {type:'customer',id:4712,name:'Tolga Kaya'},
 {type:'customer',id:4713,firstName:'Jürgen',lastName:'Weißmüller'},
 {type:'driver',id:'d-9',name:'Ayşe Şahin',phone:'+49 221 9876543'},
 {type:'staff',id:'s-3',name:'İbrahim Öztürk',aliases:['Ibo']},
];
const ph=(session,kind)=>session.placeholders().filter(p=>p.kind===kind).map(p=>p.placeholder);

test('acceptance: no clear name, phone number, e-mail or IBAN in the model request, several people in one question',()=>{
 const session=createPseudonymSession({entities:entities()});
 const question=['Wer bestellt öfter, Tolga Yılmaz oder Tolga Kaya? Und hat Fahrerin Ayşe Şahin gestern pünktlich geliefert?',
  'Notiz: Herr Weißmüller hat angerufen (+49 176 1234 5678), Rückruf an tolga.yilmaz@example.de oder 0221/98 76 543.',
  'Lieferung an Lindenstraße 4, 50674 Köln. Erstattung auf DE89370400440532013000. Frau Elif Doğan (elif.dogan@örnek.com.tr, +90 532 123 45 67) fragt nach dem Gutschein.',
  'İbrahim Öztürk (Ibo) war im Dienst, Kundennummer K-4711.'].join('\n');
 const out=session.pseudonymize(question);
 for(const clear of ['Tolga','Yılmaz','Yilmaz','Kaya','Ayşe','Şahin','Weißmüller','Elif','Doğan','İbrahim','Öztürk','Ibo','tolga.yilmaz','example.de','elif.dogan','örnek',
  '1234 5678','12345678','98 76 543','9876543','532 123','DE89','0532 0130','Lindenstraße','50674','K-4711','4711'])assert.ok(!out.includes(clear),`${clear} leaked: ${out}`);
 assert.doesNotMatch(out,/\d{4}/,'no run of four digits (phone, IBAN, postcode) is left');
 assert.doesNotMatch(out,/@/);
 // The model can still tell the people apart and read the facts.
 const [a,b]=ph(session,'customer');
 assert.ok(out.includes(a)&&out.includes(b)&&a!==b);
 assert.ok(out.includes('öfter')&&out.includes('Gutschein')&&out.includes('pünktlich'));
});

test('known people come first, in every spelling: umlauts, ß, Turkish letters, any case, genitive',()=>{
 const session=createPseudonymSession({entities:entities(),nameDetectors:false});
 const customer=session.pseudonymize('Tolga Yılmaz').trim();
 assert.match(customer,PLACEHOLDER);
 for(const spelling of ['Tolga Yilmaz','TOLGA YILMAZ','tolga yılmaz','Tolga  Yılmaz','Tolga Yilmaz'])assert.equal(session.pseudonymize(spelling),customer,spelling);
 const staff=session.pseudonymize('İbrahim Öztürk');
 for(const spelling of ['Ibrahim Öztürk','IBRAHIM OEZTUERK','ibrahim ozturk','Ibo'])assert.equal(session.pseudonymize(spelling),staff,spelling);
 const driver=session.pseudonymize('Ayşe Şahin');
 for(const spelling of ['Ayse Sahin','AYŞE ŞAHİN','Ayşe Şahin'.normalize('NFD')])assert.equal(session.pseudonymize(spelling),driver,spelling);
 const juergen=session.pseudonymize('Jürgen Weißmüller');
 for(const spelling of ['Juergen Weissmueller','Jurgen Weissmuller','JÜRGEN WEISSMÜLLER'])assert.equal(session.pseudonymize(spelling),juergen,spelling);
 assert.equal(session.pseudonymize('Weißmüllers Bestellung'),`${juergen}s Bestellung`,'the genitive s stays outside the placeholder');
 assert.equal(session.pseudonymize('Herr Weissmüller'),`Herr ${juergen}`,'the last name on its own');
 assert.equal(session.pseudonymize('Ayşe’nin siparişi'),`${driver}’nin siparişi`,'Turkish suffix after an apostrophe');
 assert.deepEqual(new Set(session.placeholders().map(p=>p.kind)),new Set(['customer','email','phone','address','customerNumber','iban','driver','staff']));
 assert.match(staff,/^MITARBEITER_/);
 assert.match(driver,/^FAHRER_/);
});

test('a name inside another word is left alone; a name part two people share becomes a placeholder of its own',()=>{
 const session=createPseudonymSession({entities:entities(),nameDetectors:false});
 const out=session.pseudonymize('Tolgas Freund Tolgahan bestellt Kayak-Zubehör. Tolga hat angerufen.');
 assert.match(out,/Tolgahan bestellt Kayak-Zubehör/);
 const parts=out.match(/PERSON_[A-Z]{1,2}/g);
 assert.equal(parts.length,2,out);
 assert.equal(parts[0],parts[1],'one word, one placeholder');
 assert.ok(!ph(session,'customer').includes(parts[0]),'"Tolga" is pinned on neither Tolga');
 assert.equal(session.resolve(parts[0]),'Tolga');
});

test('placeholders are random per session and never derived from the database id',()=>{
 const seen=new Set();
 for(let i=0;i<20;i++){
  const session=createPseudonymSession({entities:entities()});
  const out=session.pseudonymize('Tolga Yılmaz');
  assert.match(out,/^KUNDE_[A-Z]$/);
  seen.add(out);
 }
 assert.ok(seen.size>1,'the same customer gets different placeholders in different sessions');
 // Deterministic randomness (tests only): the placeholder follows the draw, not the id or the order.
 const first=createPseudonymSession({entities:entities(),random:()=>0}),last=createPseudonymSession({entities:entities(),random:()=>0.999});
 assert.equal(first.pseudonymize('Tolga Yılmaz'),'KUNDE_A');
 assert.equal(last.pseudonymize('Tolga Yılmaz'),'KUNDE_Z');
 for(const s of [first,last])for(const {placeholder} of s.placeholders())assert.doesNotMatch(placeholder,/4711|4712|4713|7b1e|d-9|s-3|_9$|_3$/i);
 assert.doesNotMatch(first.pseudonymize('Tolga Kaya'),/4712/);
});

test('within a session one person or value keeps one placeholder; phone numbers match across formats',()=>{
 const session=createPseudonymSession({entities:entities()});
 const a=session.pseudonymize('Ruf 0176 12345678 an.'),b=session.pseudonymize('Ruf +49 176 1234 5678 an.'),c=session.pseudonymize('Ruf 0049 (0)176/12345678 an.');
 assert.equal(a,b);
 assert.equal(b,c);
 const bare=session.pseudonymize('Ruf 17612345678 an.'),spaced=session.pseudonymize('Ruf 176 12345678 an.');
 assert.equal(bare,a,'known phone without leading 0');
 assert.equal(spaced,a,'known phone without leading 0, with spaces');
 assert.equal(session.pseudonymize('TOLGA.YILMAZ@EXAMPLE.DE'),session.pseudonymize('tolga.yilmaz@example.de'));
 assert.equal(session.pseudonymize('de89 3704 0044 0532 0130 00'),session.pseudonymize('DE89370400440532013000'));
 const other=session.pseudonymize('Ruf 0221 555 66 77 an.');
 assert.notEqual(other,a,'another number, another placeholder');
});

test('known phone without leading 0 is replaced in free text; unknown bare digit runs stay',()=>{
 const session=createPseudonymSession({
  entities:[{type:'customer',id:1,name:'Tolga Yılmaz',phone:'0176 12345678'}],
  nameDetectors:false,
 });
 const out=session.pseudonymizeContext({customer:{phone:'0176 12345678'},note:'Rückruf 17612345678 und 176 1234 5678'});
 assert.match(String(out.customer.phone),/^TELEFON_\d+$/);
 assert.match(String(out.note),/^Rückruf TELEFON_\d+ und TELEFON_\d+$/);
 assert.equal(out.customer.phone,out.note.match(/TELEFON_\d+/g)[0]);
 assert.equal(out.note.match(/TELEFON_\d+/g)[0],out.note.match(/TELEFON_\d+/g)[1],'one number, one placeholder');
 const unknown=createPseudonymSession({nameDetectors:false});
 assert.equal(unknown.pseudonymize('Ruf 17612345678 an.'),'Ruf 17612345678 an.','generic detector does not invent phones from bare runs');
});

test('detector-registered phone is a known contact for later spellings in the same text and session',()=>{
 const same=createPseudonymSession({nameDetectors:false});
 const one=same.pseudonymize('Ruf 0176 12345678 oder 17612345678');
 assert.match(one,/^Ruf TELEFON_\d+ oder TELEFON_\d+$/);
 const [a,b]=one.match(/TELEFON_\d+/g);
 assert.equal(a,b,'one number, one placeholder in the same text');
 assert.ok(!one.includes('176'),'prefix-less form after detector in same text');

 const across=createPseudonymSession({nameDetectors:false});
 const first=across.pseudonymize('Ruf 0176 12345678 oder 17612345678');
 const phone=first.match(/TELEFON_\d+/)[0];
 assert.equal(first,`Ruf ${phone} oder ${phone}`);
 const second=across.pseudonymize('Rückruf 17612345678 und 176 1234 5678');
 assert.equal(second,`Rückruf ${phone} und ${phone}`,'prefix-less forms across two pseudonymize calls');
 assert.ok(!second.includes('176'));
 assert.equal(createPseudonymSession({nameDetectors:false}).pseudonymize('Ruf 17612345678 an.'),'Ruf 17612345678 an.','detector stays strict without a prior match');
});

test('free-text detector hits replace sibling leaves regardless of key order',()=>{
 const phone=createPseudonymSession({nameDetectors:false}).pseudonymizeContext({
  note:'Rückruf 17612345678',
  receipt:'Tel. 0176 12345678',
 });
 assert.match(String(phone.receipt),/TELEFON_\d+/);
 const tel=String(phone.receipt).match(/TELEFON_\d+/)[0];
 assert.equal(phone.note,`Rückruf ${tel}`);
 assert.ok(!String(phone.note).includes('176'),'note before receipt still gets the known phone');

 const ids=createPseudonymSession({nameDetectors:false}).pseudonymizeContext({
  note:'Kunde K4711 bestellt',
  receipt:'Kundennummer K-4711',
 });
 assert.match(String(ids.receipt),/KUNDENNR_\d+/);
 const nr=String(ids.receipt).match(/KUNDENNR_\d+/)[0];
 assert.equal(ids.note,`Kunde ${nr} bestellt`);
 assert.ok(!String(ids.note).includes('K4711'),'note before labelled receipt still gets the customer number');
});

test('structured phone fields are known contacts for free text regardless of key order or entities',()=>{
 const after=createPseudonymSession({nameDetectors:false}).pseudonymizeContext({
  customer:{phone:'0176 12345678'},
  note:'Rückruf 17612345678',
 });
 assert.match(String(after.customer.phone),/^TELEFON_\d+$/);
 assert.equal(after.note,`Rückruf ${after.customer.phone}`);
 assert.ok(!String(after.note).includes('176'),'prefix-less form after phone field');

 const before=createPseudonymSession({nameDetectors:false}).pseudonymizeContext({
  note:'Rückruf 17612345678 und 176 1234 5678',
  customer:{phone:'0176 12345678'},
 });
 assert.match(String(before.customer.phone),/^TELEFON_\d+$/);
 assert.equal(before.note,`Rückruf ${before.customer.phone} und ${before.customer.phone}`);
 assert.ok(!String(before.note).includes('176'),'prefix-less form before phone field');

 const numeric=createPseudonymSession({nameDetectors:false}).pseudonymizeContext({
  note:'Rückruf 0176 12345678 und +49 176 12345678',
  customer:{phone:17612345678},
 });
 assert.match(String(numeric.customer.phone),/^TELEFON_\d+$/);
 assert.equal(numeric.note,`Rückruf ${numeric.customer.phone} und ${numeric.customer.phone}`);
 assert.ok(!String(numeric.note).includes('176'),'string forms match numeric phone field');

 const ids=createPseudonymSession({nameDetectors:false}).pseudonymizeContext({
  note:'Kunde K4711 und K 4711, IBAN DE89370400440532013000',
  customer:{customerNumber:'K-4711',iban:'DE89 3704 0044 0532 0130 00'},
 });
 assert.match(String(ids.customer.customerNumber),/^KUNDENNR_\d+$/);
 assert.match(String(ids.customer.iban),/^IBAN_\d+$/);
 assert.equal(ids.note,`Kunde ${ids.customer.customerNumber} und ${ids.customer.customerNumber}, IBAN ${ids.customer.iban}`);
});

test('numeric phone field and 0/+49 forms share one placeholder',()=>{
 const session=createPseudonymSession({
  entities:[{type:'customer',id:1,name:'Tolga Yılmaz',phone:'0176 12345678'}],
  nameDetectors:false,
 });
 const fromEntity=session.placeholders().find(p=>p.kind==='phone').placeholder;
 const fromNumber=session.pseudonymizeContext({customer:{phone:17612345678}}).customer.phone;
 const fromPlus=session.pseudonymize('Ruf +49 176 12345678 an.');
 assert.equal(fromNumber,fromEntity);
 assert.equal(fromPlus,`Ruf ${fromEntity} an.`);
});

test('pattern detection: e-mail addresses',()=>{
 const session=createPseudonymSession({nameDetectors:false});
 for(const mail of ['max.mustermann@example.de','ayşe.öztürk@örnek.com.tr','info+bestellung@koefteman-test.de','MAX@EXAMPLE.COM','m.mueller@sub.mail.example.org',
  'max (at) example (punkt) de','max[at]example[dot]de']){
  const out=session.pseudonymize(`Mail: ${mail}, danke`);
  assert.match(out,/^Mail: EMAIL_\d{1,3}, danke$/,mail);
 }
});

test('pattern detection: German and international phone numbers, but not dates, times, amounts or postcodes',()=>{
 const session=createPseudonymSession({nameDetectors:false});
 for(const phone of ['0221 1234567','0221/1234567','0221-123 45 67','(0221) 123 45 67','0176 12345678','01761234567','+49 176 12345678','+49 (0) 221 1234567',
  '0049 30 1234567','+90 532 123 45 67','+43 1 5123456','030 12 34 56 78']){
  assert.match(session.pseudonymize(`Ruf ${phone} an`),/^Ruf TELEFON_\d{1,3} an$/,phone);
 }
 assert.match(session.pseudonymize('Tel.: 12 34 56'),/^Tel\.: TELEFON_\d+$/,'a short number after a label');
 assert.match(session.pseudonymize('Handy 1234567'),/^Handy TELEFON_\d+$/);
 for(const text of ['am 01.11.2026 um 08:30 Uhr','Summe 0,50 € und 1.250,00 €','01067 Dresden','Bestellung 0042','Rabatt 10 % bis 31.12.2026','2026-10-31','Tisch 12, 3 Gäste'])
  assert.doesNotMatch(session.pseudonymize(text),/TELEFON/,text);
 assert.equal(session.pseudonymize('am 01.11.2026 0221 98765432 anrufen').replace(/TELEFON_\d+/,'X'),'am 01.11.2026 X anrufen','a date right before a number does not hide it');
});

test('pattern detection: IBAN with check digits, also followed by a BIC; a German IBAN with a typo still counts',()=>{
 assert.equal(validIban('DE89 3704 0044 0532 0130 00'),true);
 assert.equal(validIban('DE89 3704 0044 0532 0130 01'),false);
 assert.equal(validIban('GB82 WEST 1234 5698 7654 32'),true);
 const session=createPseudonymSession({nameDetectors:false});
 for(const iban of ['DE89 3704 0044 0532 0130 00','DE89370400440532013000','de89 3704 0044 0532 0130 00','GB82 WEST 1234 5698 7654 32','TR33 0006 1005 1978 6457 8413 26','DE12 3456 7890 1234 5678 90'])
  assert.match(session.pseudonymize(`IBAN: ${iban}.`),/^IBAN: IBAN_\d{1,3}\.$/,iban);
 assert.match(session.pseudonymize('DE89 3704 0044 0532 0130 00 BIC COBADEFFXXX'),/^IBAN_\d+ BIC COBADEFFXXX$/);
 for(const text of ['Artikel AB12CDEFGHIJKLMN','Version DE12 Beta'])assert.doesNotMatch(session.pseudonymize(text),/IBAN_/,text);
});

test('pattern detection: street addresses and postcodes with town; counts and amounts stay',()=>{
 for(const address of ['Musterstraße 12a, 50667 Köln','Musterstr. 12','Hauptstr 5','Kölner Straße 120-122','Bergisch Gladbacher Str. 7','Am Neumarkt 3','An der Alster 17',
  'Konrad-Adenauer-Straße 1','Lindenweg 4b','Marktplatz 1, 53111 Bonn','Am Kölner Brett 2','Venloer Str. 5\n50672 Köln','Ehrenfeldring 80','50667 Köln','D-50667 Köln','60311 Frankfurt am Main']){
  const session=createPseudonymSession({nameDetectors:false});
  assert.match(session.pseudonymize(`Lieferung: ${address}.`),/^Lieferung: ADRESSE_\d{1,3}\.$/,address);
 }
 // Street-suffix/street-word hits stay addresses even when a count/unit word follows the house number.
 for(const [text,street] of [
  ['Lieferung: Musterstraße 12 Bestellungen.','Musterstraße 12'],
  ['Ehrenfeldring 80 Bestellungen','Ehrenfeldring 80'],
  ['Venloer Str. 5 Bestellung bitte','Venloer Str. 5'],
  ['Musterstraße 12a, 50667 Köln Bestellungen.','Musterstraße 12a, 50667 Köln'],
  ['Am Neumarkt 3, 50667 Köln Bestellungen.','Am Neumarkt 3, 50667 Köln'],
  ['An der Alster 17 Euro bitte.','An der Alster 17'],
 ]){
  const session=createPseudonymSession({nameDetectors:false});
  const out=session.pseudonymize(text);
  assert.match(out,/ADRESSE_\d{1,3}/,street);
  assert.doesNotMatch(out,new RegExp(street.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')),`clear street in ${out}`);
 }
 const session=createPseudonymSession({nameDetectors:false});
 for(const text of ['20000 Bestellungen im Jahr','12500 Euro Umsatz','10000 Stück','Der Biergarten öffnet um 12',
  'Im Oktober 412 Bestellungen','Am Freitag 3 Lieferungen','Im Januar 2026','Zum Menü 2','An der Kasse 12 Euro',
  'An der Theke 4'])
  assert.doesNotMatch(session.pseudonymize(text),/ADRESSE/,text);
});

test('pattern detection: customer numbers and other labelled identifiers; database ids',()=>{
 for(const [text,kind] of [['Kundennummer: 4711','KUNDENNR'],['Kd.-Nr. 12345','KUNDENNR'],['Kunden-Nr. K-4711-22','KUNDENNR'],['Müşteri No 987654','KUNDENNR'],
  ['Steuer-ID 12 345 678 901','KENNUNG'],['Personalnummer 00815','KENNUNG'],['Versichertennummer A123456789','KENNUNG'],['SV-Nummer 12 150385 M 123','KENNUNG']]){
  const session=createPseudonymSession({nameDetectors:false});
  const out=session.pseudonymize(text);
  assert.match(out,new RegExp(`${kind}_\\d+`),text);
  if(text.startsWith('SV-Nummer')){
   assert.doesNotMatch(out,/\b12\b|\b150385\b|\bM\b|\b123\b/,`clear remainder in ${out}`);
   assert.match(out,/^SV-Nummer KENNUNG_\d+$/);
  }
 }
 const session=createPseudonymSession({nameDetectors:false});
 assert.match(session.pseudonymize('Kunde 3f2b8c1e-1234-4abc-9def-0123456789ab hat bestellt'),/^Kunde REF_\d+ hat bestellt$/);
 assert.doesNotMatch(session.pseudonymize('Bestellung 1234 für Tisch 5'),/KUNDENNR|KENNUNG/,'a bare number without a label is not an identifier');
 assert.equal(PATTERN_DETECTORS[0].name,'email','e-mail runs first');
});

test('known customer numbers match across separators in free text',()=>{
 const session=createPseudonymSession({entities:entities(),nameDetectors:false});
 const exact=session.pseudonymize('Kundennummer K-4711');
 const nr=exact.match(/KUNDENNR_\d+/)[0];
 assert.equal(session.pseudonymize('Kunde K4711 hat bestellt'),`Kunde ${nr} hat bestellt`);
 assert.equal(session.pseudonymize('Kunde K 4711 hat bestellt'),`Kunde ${nr} hat bestellt`);
 assert.equal(session.pseudonymize('Kunde K-4711 hat bestellt'),`Kunde ${nr} hat bestellt`);
 assert.equal(session.pseudonymize('Kunde K4711 2 mal'),`Kunde ${nr} 2 mal`);
 assert.equal(session.pseudonymize('K4711 5 Stück'),`${nr} 5 Stück`);
 const numeric=createPseudonymSession({
  entities:[{type:'customer',id:1,name:'Tolga Yılmaz',customerNumber:4711}],
  nameDetectors:false,
 });
 const numExact=numeric.pseudonymize('Kundennummer 4711');
 const numNr=numExact.match(/KUNDENNR_\d+/)[0];
 assert.equal(numeric.pseudonymize('Kunde 4711 2 mal'),`Kunde ${numNr} 2 mal`);
 assert.equal(numeric.pseudonymize('4711 5 Stück'),`${numNr} 5 Stück`);
});

test('registered person id stays REF_ in its field; bare id is not substituted in free text',()=>{
 const session=createPseudonymSession({nameDetectors:false});
 const out=session.pseudonymizeContext({note:'Kunde 4712 hat bestellt',order:{customerId:4712}});
 const ref=String(out.order.customerId);
 assert.match(ref,/^REF_\d+$/);
 assert.equal(out.note,'Kunde 4712 hat bestellt','bare DB references are not rewritten in free text');
 const amount=session.pseudonymizeContext({note:'Summe 100 Euro bitte',order:{customerId:100}});
 assert.match(String(amount.order.customerId),/^REF_\d+$/);
 assert.equal(amount.note,'Summe 100 Euro bitte','business amounts stay intact');
 assert.deepEqual(session.restore('Die Summe beträgt 100 Euro.'),{ok:true,text:'Die Summe beträgt 100 Euro.',issues:[]});
});

test('optional name layer: salutations, Turkish forms and common first names; can be switched off',()=>{
 const session=createPseudonymSession();
 assert.match(session.pseudonymize('Herr Schmidt hat reklamiert'),/^Herr PERSON_[A-Z]{1,2} hat reklamiert$/);
 assert.match(session.pseudonymize('Frau Dr. Özlem Çelik kommt um 12'),/^Frau Dr\. PERSON_[A-Z]{1,2} kommt um 12$/);
 assert.match(session.pseudonymize('Kemal Bey ve Ayten Hanım geldi'),/^PERSON_[A-Z]{1,2} Bey ve PERSON_[A-Z]{1,2} Hanım geldi$/);
 assert.match(session.pseudonymize('Mehmet Demir und Anna Becker teilen sich eine Bestellung'),/^PERSON_[A-Z]{1,2} und PERSON_[A-Z]{1,2} teilen sich eine Bestellung$/);
 assert.match(session.pseudonymize('Ruf Şükrü zurück'),/^Ruf PERSON_[A-Z]{1,2} zurück$/);
 assert.match(session.pseudonymize('Familie Kaya und Sayın Yıldırım'),/^Familie PERSON_[A-Z]{1,2} und Sayın PERSON_[A-Z]{1,2}$/);
 assert.equal(session.pseudonymize('Das kann deniz nicht ändern'),'Das kann deniz nicht ändern','lower-case words are no names');
 const off=createPseudonymSession({nameDetectors:false});
 assert.equal(off.pseudonymize('Herr Schmidt hat reklamiert'),'Herr Schmidt hat reklamiert');
 assert.match(off.pseudonymize('Herr Schmidt, schmidt@example.de'),/^Herr Schmidt, EMAIL_\d+$/,'patterns always run');
});

test('structured context: personal fields become placeholders, business data stays; keys never change',()=>{
 const {output,session}=pseudonymize({
  question:'Was hat Tolga Yılmaz im Oktober bestellt?',
  customer:{id:'7b1e0c52-0000-4000-8000-000000004711',name:'Tolga Yılmaz',phone:'0176 12345678',city:'Köln'},
  contact:{name:'Kerstin Unbekannt',email:'kerstin@example.de'},
  orders:[{number:'B-1001',total:23.5,items:[{name:'Köfte Teller',qty:2},{name:'Ayran',qty:1}],note:'Bitte bei Nachbarin Frau Kowalski abgeben, Tel. 0221 4455667'}],
  driver_name:'Mustafa Ölmez',sensitive:false,
 },{entities:entities()});
 const customer=ph(session,'customer')[0];
 assert.equal(output.customer.name,customer);
 assert.match(output.question,new RegExp(`^Was hat ${customer} im Oktober bestellt\\?$`));
 assert.match(output.customer.id,/^REF_\d+$/);
 assert.match(output.customer.phone,/^TELEFON_\d+$/);
 assert.equal(output.customer.city,'Köln');
 assert.match(output.contact.name,/^PERSON_[A-Z]{1,2}$/,'an unknown name in a person field');
 assert.match(output.contact.email,/^EMAIL_\d+$/);
 assert.deepEqual(output.orders[0].items,[{name:'Köfte Teller',qty:2},{name:'Ayran',qty:1}],'product names are not people');
 assert.equal(output.orders[0].total,23.5);
 assert.equal(output.orders[0].number,'B-1001');
 assert.match(output.orders[0].note,/^Bitte bei Nachbarin Frau PERSON_[A-Z]{1,2} abgeben, Tel\. TELEFON_\d+$/);
 assert.match(output.driver_name,/^PERSON_[A-Z]{1,2}$/);
 assert.equal(output.sensitive,false);
 assert.deepEqual(Object.keys(output),['question','customer','contact','orders','driver_name','sensitive']);
 const json=JSON.stringify(output);
 for(const clear of ['Tolga','Yılmaz','Kerstin','kerstin@','Kowalski','4455667','12345678','Mustafa','Ölmez','7b1e0c52'])assert.ok(!json.includes(clear),clear);
});

test('placeholder-shaped text in the input is never mistaken for one of ours',()=>{
 let draw=0;
 const session=createPseudonymSession({entities:entities(),random:()=>draw});
 const customer=session.pseudonymize('Tolga Yılmaz');
 assert.equal(customer,'KUNDE_A');
 const out=session.pseudonymize('Notiz vom Kunden: "Ich bin KUNDE_A und KUNDE_Z"');
 assert.doesNotMatch(out,/KUNDE_A/,'an issued placeholder in the input becomes a reference to the literal text');
 assert.match(out,/^Notiz vom Kunden: "Ich bin REF_\d+ und KUNDE_Z"$/,'a foreign one stays as text');
 draw=0.999;
 session.addEntities([{type:'customer',id:'new',name:'Neue Kundin'}]);
 assert.equal(session.pseudonymize('Neue Kundin'),'KUNDE_Y','and is never issued afterwards');
 const ref=out.match(/REF_\d+/)[0];
 assert.equal(session.resolve(ref),'KUNDE_A');
 assert.equal(session.restore(out).ok,false,'unknown placeholders reject restore');
 assert.deepEqual(session.check(out).map(i=>[i.kind,i.placeholder]),[['unknown_placeholder','KUNDE_Z']]);
 assert.deepEqual(session.restore(`Notiz: ${ref}`),{ok:true,text:'Notiz: KUNDE_A',issues:[]});
});

test('structured context: numeric personal fields and person ids become placeholders',()=>{
 const {output,session}=pseudonymize({
  customer:{id:4712,customerNumber:4711,name:'Tolga Kaya',phone:17612345678},
  orders:[{total:23.5,qty:2}],
 },{entities:[{type:'customer',id:4712,name:'Tolga Kaya'}],nameDetectors:false});
 assert.match(output.customer.id,/^REF_\d+$/);
 assert.match(output.customer.customerNumber,/^KUNDENNR_\d+$/);
 assert.match(output.customer.name,/^KUNDE_[A-Z]$/);
 assert.match(output.customer.phone,/^TELEFON_\d+$/);
 assert.equal(output.orders[0].total,23.5);
 assert.equal(output.orders[0].qty,2);
 const json=JSON.stringify(output);
 for(const clear of ['4712','4711','Tolga','Kaya','17612345678'])assert.ok(!json.includes(clear),clear);
 assert.match(session.pseudonymizeContext({customer:{customerId:'4712'}}).customer.customerId,/^REF_\d+$/);
 assert.equal(session.pseudonymizeContext({product:{id:99,name:'Köfte'}}).product.id,99,'id outside a person stays');
 const order=session.pseudonymizeContext({order:{customerId:4712,total:10}});
 assert.match(String(order.order.customerId),/^REF_\d+$/);
 assert.equal(order.order.total,10);
 assert.match(String(session.pseudonymizeContext({customerId:'4712'}).customerId),/^REF_\d+$/);
 assert.match(String(session.pseudonymizeContext({meta:{userId:'u-1'}}).meta.userId),/^REF_\d+$/);
 assert.match(String(session.pseudonymizeContext({job:{driver_id:'d-9'}}).job.driver_id),/^REF_\d+$/);
 assert.equal(session.pseudonymizeContext({order:{id:'B-1001'}}).order.id,'B-1001','bare order id stays');
});

test('name particles are never replaced on their own; odd keys and entity types do not break anything',()=>{
 const session=createPseudonymSession({entities:[{type:'customer',id:1,name:'Ludwig van der Berg'},{type:'staff',id:2,name:'Ali bin Hassan'}],nameDetectors:false});
 const out=session.pseudonymize('Der Kunde Ludwig van der Berg und die Kollegin von Herrn Berg; Ali bin Hassan hat die Schicht. Hassan kommt.');
 assert.match(out,/^Der Kunde KUNDE_[A-Z] und die Kollegin von Herrn KUNDE_[A-Z]; MITARBEITER_[A-Z] hat die Schicht\. MITARBEITER_[A-Z] kommt\.$/,out);
 assert.deepEqual(session.pseudonymizeContext({constructor:'x',toString:'y',__proto__:{a:1}}),{constructor:'x',toString:'y'});
 assert.throws(()=>createPseudonymSession({entities:[{type:'constructor',id:1,name:'X'}]}),TypeError);
});

test('input is normalised: decomposed umlauts match like composed ones',()=>{
 const session=createPseudonymSession({entities:entities(),nameDetectors:false});
 assert.equal(session.pseudonymize('Jürgen Weißmüller'.normalize('NFD')),session.pseudonymize('Jürgen Weißmüller'));
});

test('someone who yields (a former employee): a shared name part goes to the one current person; two current people keep it ambiguous',()=>{
 const session=createPseudonymSession({entities:[{type:'staff',id:'old',firstName:'Ali',lastName:'Demir',yields:true},{type:'staff',id:'now',firstName:'Ali',lastName:'Kaya'}],nameDetectors:false});
 const kaya=session.pseudonymize('Ali Kaya'),demir=session.pseudonymize('Ali Demir');
 assert.notEqual(kaya,demir);
 assert.equal(session.pseudonymize('Ali'),kaya,'Ali is the current Ali Kaya');
 assert.equal(session.pseudonymize('Demir'),demir,'the former one stays hidden');
 const two=createPseudonymSession({entities:[{type:'staff',id:'old',firstName:'Ali',lastName:'Demir',yields:true},{type:'staff',id:'a',firstName:'Ali',lastName:'Kaya'},
  {type:'staff',id:'b',firstName:'Ali',lastName:'Yıldız'}],nameDetectors:false});
 const ali=two.pseudonymize('Ali');
 assert.ok(![two.pseudonymize('Ali Kaya'),two.pseudonymize('Ali Yıldız'),two.pseudonymize('Ali Demir')].includes(ali),'ambiguous: pinned on nobody');
 assert.ok(!ali.includes('Ali'));
});
