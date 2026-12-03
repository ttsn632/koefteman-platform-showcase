// Zeiterfassung (src/timeClockModel.ts, docs/ZEITERFASSUNG.md): what the clock offers per state, the PIN rules, the
// answers of the clock, the entries that count after corrections, the correction log with before and after, shifts with
// breaks, the monthly totals per employee, the hints (missing clock-out, ArbZG) and the CSV. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const M=await loadModule('../src/timeClockModel.ts');

// Berlin wall-clock time in December (CET = UTC+1).
const at=(date,hhmm)=>new Date(`${date}T${hhmm}:00+01:00`).toISOString();
let seq=0;
const entry=(staff,kind,date,hhmm,over={})=>({id:`e${++seq}`,seq,staffRecordId:staff,kind,occurredAt:at(date,hhmm),origin:'clock',replacesId:null,isVoid:false,
 reason:null,enteredAt:at(date,hhmm),recordedRole:'kitchen',recordedBy:'kueche@example.invalid',...over});
const STAFF=[
 {id:'s1',firstName:'Ayse',lastName:'Kaya',weeklyHours:40,startDate:'2026-01-01',exitDate:null,hasPin:true},
 {id:'s2',firstName:'Ben',lastName:'Lutz',weeklyHours:20,startDate:'2026-01-01',exitDate:null,hasPin:true},
 {id:'s3',firstName:'Cem',lastName:'=Alt',weeklyHours:null,startDate:null,exitDate:null,hasPin:false},
];
const NOW=new Date(at('2026-12-20','12:00'));
const data=entries=>({timeZone:'Europe/Berlin',month:'2026-12',serverTime:NOW.toISOString(),staff:STAFF,entries});

test('clock: buttons per state, as the database allows them',()=>{
 assert.deepEqual(M.actionsFor('out'),['clock_in']);
 assert.deepEqual(M.actionsFor('in'),['break_start','clock_out']);
 assert.deepEqual(M.actionsFor('break'),['break_end','clock_out']);
 assert.deepEqual(M.ACTION_LABELS,{clock_in:'Kommen',break_start:'Pause',break_end:'Pause beenden',clock_out:'Gehen'});
 assert.equal(M.OPEN_SHIFT_HOURS,16);
});

test('PIN: 4 to 6 digits, no repeated digit or straight run, both entries equal',()=>{
 for(const pin of ['2580','47110','935172'])assert.equal(M.pinProblem(pin,pin),'',pin);
 for(const pin of ['123','1234567','12a4',''])assert.match(M.pinProblem(pin,pin),/4 bis 6 Ziffern/,pin);
 for(const pin of ['0000','1111','1234','4321','98765','7890','123456'])assert.match(M.pinProblem(pin,pin),/zu leicht/,pin);
 assert.match(M.pinProblem('2580','2581'),/verschieden/);
});

test('clock answers: success, wrong PIN with attempts left, lock, refusals and errors in German',()=>{
 const ok=M.punchAnswerOf({ok:true,action:'clock_in',at:at('2026-12-02','09:02'),state:'in',name:'Ayse K.',missingOut:false},null);
 assert.equal(ok.ok,true);
 assert.equal(M.punchMessage(ok),'Kommen 09:02 Uhr gebucht.');
 assert.equal(M.punchMessage(M.punchAnswerOf({ok:false,error:'wrong_pin',attemptsLeft:3},null)),'PIN falsch. Noch 3 Versuche.');
 assert.match(M.punchMessage(M.punchAnswerOf({ok:false,error:'wrong_pin',attemptsLeft:1},null)),/Noch 1 Versuch, dann/);
 assert.match(M.punchMessage(M.punchAnswerOf({ok:false,error:'locked',lockedUntil:at('2026-12-02','09:17')},null)),/Gesperrt bis 09:17 Uhr/);
 assert.match(M.punchMessage(M.punchAnswerOf({ok:false,error:'no_pin'},null)),/keine PIN/);
 assert.match(M.punchMessage(M.punchAnswerOf({ok:false,error:'invalid_action',state:'in'},null)),/aktuellen Stand/);
 assert.match(M.punchMessage(M.punchAnswerOf(null,{code:'42501'})),/nicht gestempelt/);
 assert.match(M.punchMessage(M.punchAnswerOf(null,{code:'P0002'})),/nicht \(mehr\) im Team/);
 assert.match(M.punchMessage(M.punchAnswerOf(null,{code:'08006'})),/Keine Verbindung/);
 assert.match(M.punchMessage(M.punchAnswerOf({weird:true},null)),/Keine Verbindung/);
});

test('roster: tiles with state and since in the restaurant\'s time zone',()=>{
 const tiles=M.rosterOf({staff:[{id:'s1',name:'Ayse K.',state:'in',since:at('2026-12-02','09:02'),missingOut:false,lockedUntil:null},
  {id:'s2',name:'Ben L.',state:'break',since:at('2026-12-02','12:30')},{id:'s3',name:'Cem A.',state:'nonsense'},{name:'kaputt'}]});
 assert.deepEqual(tiles.map(t=>[t.name,t.state]),[['Ayse K.','in'],['Ben L.','break'],['Cem A.','out']]);
 assert.deepEqual(tiles.map(t=>M.tileStatus(t)),['da seit 09:02','in Pause seit 12:30','nicht da']);
});

test('corrections: a replaced or voided entry no longer counts; the log keeps before, after, who, when and why',()=>{
 const inn=entry('s1','clock_in','2026-12-01','09:00');
 const out=entry('s1','clock_out','2026-12-01','17:00');
 const wrong=entry('s1','clock_in','2026-12-01','17:01');
 const fix=entry('s1','clock_in','2026-12-01','08:30',{origin:'correction',replacesId:inn.id,reason:'Früher angefangen',enteredAt:at('2026-12-02','10:00'),recordedRole:'owner',recordedBy:'inhaber@example.invalid'});
 const voided=entry('s1','clock_in','2026-12-01','17:01',{origin:'correction',replacesId:wrong.id,isVoid:true,reason:'Aus Versehen',enteredAt:at('2026-12-02','10:05'),recordedRole:'admin'});
 const added=entry('s1','clock_out','2026-12-02','22:00',{origin:'correction',reason:'Gehen vergessen',enteredAt:at('2026-12-03','09:00'),recordedRole:'owner'});
 const all=[inn,out,wrong,fix,voided,added];
 assert.deepEqual(M.effectiveEntries(all).map(e=>e.id),[fix.id,out.id,added.id]);
 const log=M.correctionsOf(all);
 assert.deepEqual(log.map(c=>c.action),['add','void','change']);
 const change=log.find(c=>c.action==='change');
 assert.deepEqual(change.before,{kind:'clock_in',occurredAt:inn.occurredAt});
 assert.deepEqual(change.after,{kind:'clock_in',occurredAt:fix.occurredAt});
 assert.equal(change.by,'inhaber@example.invalid');
 assert.equal(M.roleLabel(change.role),'Inhaber');
 assert.equal(change.reason,'Früher angefangen');
 const vd=log.find(c=>c.action==='void');
 assert.equal(vd.after,null);
 assert.deepEqual(vd.before,{kind:'clock_in',occurredAt:wrong.occurredAt});
 assert.equal(log.find(c=>c.action==='add').before,null);
 assert.deepEqual(M.CORRECTION_LABELS,{add:'nachgetragen',change:'geändert',void:'storniert'});
});

test('shifts: Kommen to Gehen minus breaks; Gehen during a break; a shift over midnight belongs to its first day',()=>{
 const list=[
  entry('s1','clock_in','2026-12-01','10:00'),entry('s1','break_start','2026-12-01','13:00'),entry('s1','break_end','2026-12-01','13:30'),
  entry('s1','clock_out','2026-12-01','18:15'),
  entry('s1','clock_in','2026-12-02','18:00'),entry('s1','break_start','2026-12-03','00:30'),entry('s1','clock_out','2026-12-03','00:30'),
 ];
 const shifts=M.buildShifts('s1',list,NOW);
 assert.deepEqual(shifts.map(s=>[s.date,s.status,s.breakMinutes,s.workMinutes]),[['2026-12-01','complete',30,465],['2026-12-02','complete',0,390]]);
 assert.ok(shifts[1].hints.includes('break_open'),'a break ended only by Gehen (via correction) is flagged');
});

test('shifts: missing clock-out, missing clock-in and a running shift',()=>{
 const list=[entry('s2','clock_in','2026-12-05','09:00'),entry('s2','clock_in','2026-12-06','09:00'),entry('s2','clock_out','2026-12-06','15:00'),
  entry('s2','clock_out','2026-12-07','15:00'),entry('s2','clock_in','2026-12-20','08:00'),entry('s2','break_start','2026-12-20','11:45')];
 const shifts=M.buildShifts('s2',list,NOW);
 assert.deepEqual(shifts.map(s=>[s.date,s.status,s.workMinutes]),[['2026-12-05','missing_out',null],['2026-12-06','complete',360],['2026-12-07','missing_in',null],['2026-12-20','running',225]]);
 assert.deepEqual(shifts[0].hints,['missing_out']);
 assert.deepEqual(shifts[2].hints,['missing_in']);
 assert.equal(shifts[3].breakMinutes,15,'a running break counts until now');
 // The same open shift 17 hours later counts as a missing clock-out.
 const later=M.buildShifts('s2',list.slice(4),new Date(at('2026-12-21','01:01')));
 assert.equal(later[0].status,'missing_out');
});

test('hints (ArbZG, orientation): more than 10 hours, too little break, rest under 11 hours',()=>{
 const list=[
  // 11 h with 30 min break: over 10 h and break under 45 min.
  entry('s1','clock_in','2026-12-08','08:00'),entry('s1','break_start','2026-12-08','12:00'),entry('s1','break_end','2026-12-08','12:30'),entry('s1','clock_out','2026-12-08','19:30'),
  // next day starts 8 h later: rest too short; 7 h without break: break too short.
  entry('s1','clock_in','2026-12-09','03:30'),entry('s1','clock_out','2026-12-09','10:30'),
  // 6 h exactly without break: fine; two 10-minute breaks do not count as a break under § 4 but 6 h is not over 6 h.
  entry('s1','clock_in','2026-12-11','10:00'),entry('s1','clock_out','2026-12-11','16:00'),
  // 7 h with two 10-minute breaks only: too short (blocks under 15 minutes do not count).
  entry('s1','clock_in','2026-12-12','10:00'),entry('s1','break_start','2026-12-12','12:00'),entry('s1','break_end','2026-12-12','12:10'),
  entry('s1','break_start','2026-12-12','14:00'),entry('s1','break_end','2026-12-12','14:10'),entry('s1','clock_out','2026-12-12','17:20'),
 ];
 const shifts=M.addWorkTimeHints(M.buildShifts('s1',list,NOW));
 assert.deepEqual(shifts.map(s=>[s.date,s.workMinutes,s.hints]),[
  ['2026-12-08',660,['over_10h','break_short']],
  ['2026-12-09',420,['break_short','rest_short']],
  ['2026-12-11',360,[]],
  ['2026-12-12',420,['break_short']],
 ]);
 assert.match(M.HINT_DISCLAIMER,/keine Rechtsberatung/);
});

test('monthly list: totals per employee and for all, only shifts of the month, employees without times listed with zero',()=>{
 const entries=[
  // 30.11. belongs to November (rest-time neighbour only).
  entry('s1','clock_in','2026-11-30','14:00'),entry('s1','clock_out','2026-11-30','22:00'),
  entry('s1','clock_in','2026-12-01','10:00'),entry('s1','break_start','2026-12-01','13:00'),entry('s1','break_end','2026-12-01','13:30'),entry('s1','clock_out','2026-12-01','18:30'),
  entry('s1','clock_in','2026-12-02','10:00'),entry('s1','clock_out','2026-12-02','14:00'),
  entry('s2','clock_in','2026-12-03','17:00'),
  entry('s2','clock_in','2026-12-04','17:00'),entry('s2','clock_out','2026-12-04','21:00'),
 ];
 const fix=entry('s1','clock_out','2026-12-02','15:00',{origin:'correction',replacesId:entries[7].id,reason:'Später gegangen',enteredAt:at('2026-12-03','09:00'),recordedRole:'owner'});
 const report=M.buildMonthReport(data([...entries,fix]),NOW);
 const [ayse,ben,cem]=report.staff;
 assert.deepEqual(ayse.totals,{days:2,workMinutes:480+300,breakMinutes:30,shifts:2,missing:0,hints:0,corrected:1});
 assert.deepEqual(ayse.shifts[0].hints,[],'8 h with 30 min break and 12 h rest after the 30.11. (previous month) need no hint');
 assert.deepEqual(ben.totals,{days:2,workMinutes:240,breakMinutes:0,shifts:2,missing:1,hints:0,corrected:0});
 assert.deepEqual(cem.totals,{days:0,workMinutes:0,breakMinutes:0,shifts:0,missing:0,hints:0,corrected:0});
 assert.equal(report.workMinutes,1020);
 assert.equal(report.missing,1);
 assert.deepEqual(report.corrections.map(c=>c.reason),['Später gegangen']);
 assert.equal(M.formatHours(report.workMinutes),'17:00');
 assert.equal(M.decimalHours(450),'7,50');
});

test('CSV for the tax advisor: Excel in German, one line per shift and a total line, no formulas',()=>{
 const entries=[entry('s1','clock_in','2026-12-01','10:00'),entry('s1','clock_out','2026-12-01','17:30'),
  entry('s3','clock_in','2026-12-02','09:00'),entry('s3','clock_out','2026-12-02','12:00')];
 const csv=M.monthCsv(M.buildMonthReport(data(entries),NOW));
 assert.ok(csv.startsWith('﻿'));
 const lines=csv.slice(1).trimEnd().split('\r\n');
 assert.equal(lines[0],M.CSV_HEADER.join(';'));
 assert.equal(lines[1],'Ayse Kaya;01.12.2026;Di;10:00;17:30;0;7:30;7,50;;nein;Pause zu kurz (§ 4 ArbZG)');
 assert.equal(lines[2],'Ayse Kaya;Summe Dezember 2026;;;;0;7:30;7,50;1 Arbeitstage;;');
 assert.ok(lines.some(l=>l.startsWith("Cem =Alt;")),'a name starting inside is kept');
 const only=M.monthCsv(M.buildMonthReport(data(entries),NOW),'s2');
 assert.equal(only.slice(1).trimEnd().split('\r\n').length,2,'one employee: header and his total line');
 assert.equal(M.monthCsv(M.buildMonthReport({...data([]),staff:[{...STAFF[0],firstName:'=cmd',lastName:''}]},NOW)).split('\r\n')[1].slice(0,6),"'=cmd;");
});

test('correction times: wall-clock input in the restaurant\'s time zone, both ways, also in summer time',()=>{
 assert.equal(M.localInput(at('2026-12-02','22:05')),'2026-12-02T22:05');
 assert.equal(M.fromLocalInput('2026-12-02T22:05'),new Date('2026-12-02T21:05:00Z').toISOString());
 assert.equal(M.fromLocalInput('2026-07-01T09:00'),new Date('2026-07-01T07:00:00Z').toISOString());
 assert.equal(M.fromLocalInput('2026-12-02T00:30'),new Date('2026-12-01T23:30:00Z').toISOString());
 assert.equal(M.fromLocalInput('kaputt'),null);
 assert.match(M.correctionErrorMessage({hint:'invalid_reason'}),/Begründung/);
 assert.match(M.correctionErrorMessage({hint:'not_current'}),/schon korrigiert/);
 assert.match(M.correctionErrorMessage({code:'42501'}),/Nur Inhaber und Admins/);
 assert.match(M.pinErrorMessage({hint:'weak_pin'}),/zu leicht/);
 assert.equal(M.monthEnd('2026-02'),'2026-02-28');
 assert.equal(M.monthEnd('2026-12'),'2026-12-31');
});
