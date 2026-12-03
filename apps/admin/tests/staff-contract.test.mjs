// The employment contract of a Personalbogen (src/staffContract.ts, docs/PERSONALBOGEN.md "Arbeitsvertrag"): the owner's
// template § 1 to § 13 with only the values substituted, the variants (befristet, Probezeit, Stundenlohn, start in the
// future, the optional readiness clauses), a "fehlt" marker for every missing value of the record or the restaurant,
// and nothing restaurant-specific outside the values. Synthetic data only; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const C=await loadModule('../src/staffContract.ts');
const M=await loadModule('../src/staffModel.ts');

const TODAY='2026-11-23';
const employer={name:'Testimbiss',ownerName:'Erika Beispiel',addressLine1:'Beispielweg 2',addressLine2:null,postalCode:'12345',city:'Musterstadt'};
const values={firstName:'Max',lastName:'Mustermann',street:'Musterstraße 1',postalCode:'54321',city:'Beispielstadt',birthDate:'1995-03-09',
 startDate:'2026-10-01',jobTitle:'Küchen- und Servicekraft',workplace:'der Imbiss Testimbiss, Beispielweg 2, 12345 Musterstadt',weeklyHours:40,
 workDaysPerWeek:5,payType:'monat',payAmount:2950,vacationDays:28,probationMonths:0,weekendWork:true,holidayWork:true,lateShiftUntil:'22:00'};
const doc=(v={},e={},today=TODAY)=>C.contractDocument({...values,...v},{...employer,...e},today);
const section=(d,n)=>C.lineText(d.sections[n-1].text);

test('the template: 13 paragraphs with their titles, every value filled in, nothing missing',()=>{
 const d=doc();
 assert.deepEqual(d.sections.map(s=>s.title),['§ 1 Beginn und Dauer','§ 2 Tätigkeit und Arbeitsort','§ 3 Arbeitszeit','§ 4 Vergütung','§ 5 Urlaub',
  '§ 6 Arbeitsverhinderung und Krankheit','§ 7 Hygiene und Infektionsschutz','§ 8 Arbeitserlaubnis','§ 9 Verschwiegenheit und Datenschutz',
  '§ 10 Nebentätigkeit','§ 11 Kündigung','§ 12 Ausschlussfristen','§ 13 Schlussbestimmungen']);
 assert.deepEqual(d.missing,[]);
 assert.equal(d.intro,'Zwischen den oben genannten Parteien wird folgender Arbeitsvertrag geschlossen:');
 assert.equal(section(d,1),'Das Arbeitsverhältnis besteht seit dem 01.10.2026 und ist auf unbestimmte Zeit geschlossen. Eine Probezeit wird nicht vereinbart.');
 assert.equal(section(d,2),'Der Arbeitnehmer wird als Küchen- und Servicekraft eingestellt. Zu seinen Aufgaben gehören insbesondere die Zubereitung von Speisen, '
  +'der Verkauf und Service am Imbiss, die Kasse sowie Reinigungs- und Hygienearbeiten. Der Arbeitgeber kann ihm im Rahmen des Zumutbaren auch andere, '
  +'gleichwertige Tätigkeiten übertragen. Arbeitsort ist der Imbiss Testimbiss, Beispielweg 2, 12345 Musterstadt.');
 assert.equal(section(d,3),'Die regelmäßige wöchentliche Arbeitszeit beträgt 40 Stunden. Lage und Verteilung der Arbeitszeit richten sich nach dem Dienstplan und '
  +'können variieren. Der Arbeitnehmer erklärt sich bereit, im Rahmen des Dienstplans auch an Wochenenden und Feiertagen sowie in Spätschichten bis '
  +'22:00 Uhr zu arbeiten. Die Pausen und Ruhezeiten richten sich nach dem Arbeitszeitgesetz. Überstunden sind auf Anordnung im betriebsüblichen '
  +'Rahmen zu leisten und werden durch Freizeit ausgeglichen oder vergütet.');
 assert.equal(section(d,4),'Der Arbeitnehmer erhält ein monatliches Bruttogehalt von 2.950,00 €. Die Vergütung wird jeweils zum Monatsende fällig und auf ein '
  +'vom Arbeitnehmer benanntes Konto überwiesen. Die Vergütung liegt über dem gesetzlichen Mindestlohn; dieser bleibt in jedem Fall gewahrt.');
 assert.equal(section(d,5),'Der Arbeitnehmer erhält einen jährlichen Erholungsurlaub von 28 Arbeitstagen bezogen auf eine Fünf-Tage-Woche. Im Eintritts- und '
  +'Austrittsjahr besteht der Anspruch anteilig. Der Urlaub ist rechtzeitig zu beantragen und wird unter Berücksichtigung der betrieblichen Belange gewährt.');
 assert.match(section(d,11),/^Für die Kündigung gelten die gesetzlichen Kündigungsfristen \(§ 622 BGB\)\. .*\(§ 4 Kündigungsschutzgesetz\); andernfalls gilt die Kündigung als wirksam\.$/);
 assert.equal(section(d,13),'Ein Tarifvertrag findet auf das Arbeitsverhältnis derzeit keine Anwendung. Änderungen und Ergänzungen dieses Vertrages bedürfen der '
  +'Schriftform. Sollte eine Bestimmung unwirksam sein, bleibt die Wirksamkeit der übrigen Bestimmungen unberührt. Jede Partei erhält eine Ausfertigung dieses Vertrages.');
 for(let n=6;n<=13;n++)assert.deepEqual(d.sections[n-1].text,[C.FIXED_SECTIONS[n-6][1]],`§ ${n} has no value`);
});

test('the parties, place and signatures: employer from the restaurant, employee from the record; the values are marked as values',()=>{
 const d=doc();
 assert.deepEqual(d.employer.map(C.lineText),['Erika Beispiel','Testimbiss','Beispielweg 2','12345 Musterstadt']);
 assert.deepEqual(d.employee.map(C.lineText),['Max Mustermann','Anschrift: Musterstraße 1','54321 Beispielstadt','geboren am: 09.03.1995']);
 assert.equal(C.lineText(d.place),'Musterstadt, den ');
 assert.equal(C.lineText(d.employerSignature),'Erika Beispiel (Arbeitgeber)');
 assert.equal(C.lineText(d.employeeSignature),'Max Mustermann (Arbeitnehmer)');
 // Bold in the template: the start date, the job, the hours, the readiness, the pay and the leave.
 const bold=d.sections.slice(0,5).flatMap(s=>s.text.filter(p=>typeof p==='object'&&'value' in p).map(p=>p.value));
 assert.deepEqual(bold,['01.10.2026','Küchen- und Servicekraft','40 Stunden','Wochenenden und Feiertagen','Spätschichten bis 22:00 Uhr','2.950,00 €','28 Arbeitstagen']);
 assert.deepEqual(doc({},{addressLine2:'Hinterhaus'}).employer.map(C.lineText),['Erika Beispiel','Testimbiss','Beispielweg 2','Hinterhaus','12345 Musterstadt']);
});

test('§ 1 variants: start in the future, befristet with ordinary termination, Probezeit with the two-week notice',()=>{
 assert.equal(section(doc({startDate:'2026-12-01'}),1),'Das Arbeitsverhältnis beginnt am 01.12.2026 und ist auf unbestimmte Zeit geschlossen. Eine Probezeit wird nicht vereinbart.');
 assert.equal(section(doc({startDate:TODAY}),1).slice(0,42),'Das Arbeitsverhältnis besteht seit dem 23.');
 assert.equal(section(doc({fixedTermUntil:'2027-09-30'}),1),'Das Arbeitsverhältnis besteht seit dem 01.10.2026 und ist bis zum 30.09.2027 befristet. Es kann auch vor Ablauf '
  +'der Befristung nach § 11 ordentlich gekündigt werden. Eine Probezeit wird nicht vereinbart.');
 assert.equal(section(doc({probationMonths:6}),1),'Das Arbeitsverhältnis besteht seit dem 01.10.2026 und ist auf unbestimmte Zeit geschlossen. Die ersten 6 Monate '
  +'gelten als Probezeit; in dieser Zeit kann das Arbeitsverhältnis mit einer Frist von zwei Wochen gekündigt werden.');
 assert.match(section(doc({probationMonths:1}),1),/ Der erste Monat gilt als Probezeit; in dieser Zeit /);
 assert.match(section(doc({probationMonths:0}),1),/Eine Probezeit wird nicht vereinbart\.$/);
 for(const unset of [null,undefined,'']){
  const d=doc({probationMonths:unset});
  assert.equal(section(d,1),'Das Arbeitsverhältnis besteht seit dem 01.10.2026 und ist auf unbestimmte Zeit geschlossen. Die ersten [fehlt: Probezeit (Monate)] '
   +'gelten als Probezeit; in dieser Zeit kann das Arbeitsverhältnis mit einer Frist von zwei Wochen gekündigt werden.');
  assert.deepEqual(d.missing,['Probezeit (Monate)']);
 }
});

test('§ 3 to § 5 variants: readiness only as entered, Stundenlohn, part-time week, decimal values',()=>{
 const s3=v=>section(doc(v),3);
 assert.ok(!s3({weekendWork:false,holidayWork:false,lateShiftUntil:null}).includes('erklärt sich bereit'),'no clause without the optional fields');
 assert.match(s3({weekendWork:true,holidayWork:false,lateShiftUntil:null}),/ im Rahmen des Dienstplans auch an Wochenenden zu arbeiten\. /);
 assert.match(s3({weekendWork:false,holidayWork:true,lateShiftUntil:null}),/ auch an Feiertagen zu arbeiten\. /);
 assert.match(s3({weekendWork:false,holidayWork:false,lateShiftUntil:'23:30'}),/ auch in Spätschichten bis 23:30 Uhr zu arbeiten\. /);
 assert.match(s3({weeklyHours:37.5}),/beträgt 37,5 Stunden\./);
 assert.match(section(doc({payType:'stunde',payAmount:14.5}),4),/^Der Arbeitnehmer erhält einen Bruttostundenlohn von 14,50 €\. Die Vergütung wird/);
 assert.match(section(doc({workDaysPerWeek:4,vacationDays:22.5}),5),/von 22,5 Arbeitstagen bezogen auf eine Vier-Tage-Woche\./);
 assert.match(section(doc({workDaysPerWeek:4.5}),5),/bezogen auf eine 4,5-Tage-Woche\./);
});

test('missing values: a "fehlt" marker at the place of the value, never an empty line or an invented value; listed once',()=>{
 const d=doc({street:null,postalCode:'',birthDate:null,jobTitle:null,payAmount:null,payType:null,workDaysPerWeek:null},{ownerName:null,city:null});
 assert.deepEqual(d.missing,['Inhaber','PLZ und Ort des Betriebs','Straße und Hausnummer','PLZ und Ort','Geburtsdatum','Tätigkeit','Lohnart','Lohn (EUR)',
  'Arbeitstage pro Woche','Ort des Betriebs']);
 assert.equal(C.lineText(d.employer[0]),'[fehlt: Inhaber]');
 assert.equal(C.lineText(d.employee[1]),'Anschrift: [fehlt: Straße und Hausnummer]');
 assert.equal(C.lineText(d.employee[3]),'geboren am: [fehlt: Geburtsdatum]');
 assert.match(section(d,2),/^Der Arbeitnehmer wird als \[fehlt: Tätigkeit\] eingestellt\./);
 assert.match(section(d,4),/^Der Arbeitnehmer erhält \[fehlt: Lohnart\] von \[fehlt: Lohn \(EUR\)\]\./);
 assert.match(section(d,5),/bezogen auf eine \[fehlt: Arbeitstage pro Woche\]\./);
 assert.equal(C.lineText(d.employerSignature),'[fehlt: Inhaber] (Arbeitgeber)');
 assert.equal(C.lineText(d.place),'[fehlt: Ort des Betriebs], den ');
 const blank=C.contractDocument({},{name:null,ownerName:null,addressLine1:null,addressLine2:null,postalCode:null,city:null},TODAY);
 assert.ok(blank.missing.includes('Name des Arbeitnehmers')&&blank.missing.includes('Eintrittsdatum')&&blank.missing.includes('Name des Betriebs'));
 assert.equal(new Set(blank.missing).size,blank.missing.length,'each missing value once');
});

test('every restaurant: nothing of one business in the template text; the contract fields exist in the Personalbogen and are optional where new',()=>{
 const other=doc({workplace:'die Filiale Anderer Laden, Andere Gasse 9, 99999 Irgendwo'},
  {name:'Anderer Laden',ownerName:'Jana Probe',addressLine1:'Andere Gasse 9',postalCode:'99999',city:'Irgendwo'});
 const all=JSON.stringify(other);
 for(const v of ['Testimbiss','Beispielweg','Erika','Musterstadt'])assert.ok(!all.includes(v),v);
 assert.deepEqual(other.employer.map(C.lineText),['Jana Probe','Anderer Laden','Andere Gasse 9','99999 Irgendwo']);
 assert.equal(C.lineText(other.employerSignature),'Jana Probe (Arbeitgeber)');
 assert.equal(C.lineText(other.place),'Irgendwo, den ');
 assert.ok(!/köfte/i.test(JSON.stringify(C.FIXED_SECTIONS)),'no business in the fixed text');
 for(const name of C.CONTRACT_FIELDS)assert.ok(M.FIELD_BY_NAME.has(name),name);
 for(const name of ['weekendWork','holidayWork','lateShiftUntil']){
  const f=M.FIELD_BY_NAME.get(name);
  assert.deepEqual([f.store,f.who,f.required],['employment','employer',false],name);
 }
 assert.deepEqual(M.checkValue(M.FIELD_BY_NAME.get('lateShiftUntil'),'22:00'),{value:'22:00'});
 assert.deepEqual(M.checkValue(M.FIELD_BY_NAME.get('lateShiftUntil'),'25:00'),{error:'invalid_option'});
 assert.deepEqual(Object.keys(M.FIELD_BY_NAME.get('lateShiftUntil').options),['18:00','18:30','19:00','19:30','20:00','20:30','21:00','21:30','22:00','22:30','23:00','23:30','24:00']);
 // The new fields never count as missing: existing forms stay complete.
 assert.ok(!M.missingFields({}).some(n=>['weekendWork','holidayWork','lateShiftUntil'].includes(n)));
});
