// HACCP-Temperaturprotokoll (src/haccpModel.ts, docs/HACCP_TEMPERATUREN.md): limits of the owner's HACCP concept, the °C
// input, when the kitchen app asks for a round (from the opening hours), the
// monthly list in the layout of the paper list (gaps "nicht erfasst", backfill marked) and its CSV. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const M=await loadModule('../src/haccpModel.ts');
const API=await loadModule('../src/haccpApi.ts');

// Di–So 11–20 Uhr, Mo Ruhetag (weekday 1).
const HOURS=[1,2,3,4,5,6,7].map(weekday=>weekday===1?{weekday,is_closed:true,opens_at:null,closes_at:null}:{weekday,is_closed:false,opens_at:'11:00:00',closes_at:'20:00:00'});
const DEVICES=[
 {id:'d1',name:'Kühlschrank Küche',kind:'cooling',max_celsius:7,is_active:true,sort_order:1,external_id:null,created_at:'2026-11-01T09:00:00Z'},
 {id:'d2',name:'Hackfleisch',kind:'minced_meat',max_celsius:2,is_active:true,sort_order:2,external_id:null,created_at:'2026-11-01T09:00:00Z'},
 {id:'d9',name:'Alt',kind:'cooling',max_celsius:7,is_active:false,sort_order:9,external_id:null},
];
let n=0;
const reading=over=>({id:`r${++n}`,kind:'device',device_id:'d1',device_name:'Kühlschrank Küche',core_type:null,product:null,round:'opening',celsius:4,
 limit_type:'max',limit_celsius:7,out_of_limit:false,corrective_action:null,source:'manual',business_date:'2026-11-24',measured_at:'2026-11-24T10:05:00Z',
 is_backfill:false,entered_at:'2026-11-24T10:05:01Z',recorded_role:'kitchen',recorded_by_name:'AK',...over});
// 25.11.2026 (Mittwoch) at a Berlin wall-clock time (CET = UTC+1).
const at=(hhmm,date='2026-11-25')=>new Date(`${date}T${hhmm}:00+01:00`);

test('limits: the owner\'s HACCP concept',()=>{
 assert.deepEqual(Object.fromEntries(M.DEVICE_KINDS.map(k=>[k.kind,k.defaultMax])),{cooling:7,minced_meat:2,poultry:4,freezer:-18});
 assert.deepEqual(Object.fromEntries(M.CORE_TYPES.map(c=>[c.type,c.min])),{koefte:72,poultry:75,hot_holding:65});
 assert.equal(M.BACKFILL_EARLIEST,'2026-11-06');
 assert.deepEqual(M.DEVICE_KINDS.map(k=>k.label),['Kühlung','Hackfleisch','Geflügel','Tiefkühlung']);
});

test('°C input: comma or point, minus signs, one decimal; nonsense and out of range refused',()=>{
 for(const [text,value] of [['3,5',3.5],['3.5',3.5],['-18',-18],['−18',-18],[' 4 ',4],['4,05',4.1],['72 °C',72],['-0',0],['150',150]])assert.equal(M.parseCelsius(text),value,text);
 for(const text of ['','abc','4,5,6','1e2','151','-61','--3','4 5'])assert.equal(M.parseCelsius(text),null,text);
 assert.equal(M.formatCelsius(3.5),'3,5 °C');
 assert.equal(M.formatCelsius(-18),'-18,0 °C');
 assert.equal(M.limitText('max',7),'≤ 7,0 °C');
 assert.equal(M.limitText('min',72),'≥ 72,0 °C');
 assert.equal(M.isOutOfLimit('max',7,7),false);
 assert.equal(M.isOutOfLimit('max',7,7.1),true);
 assert.equal(M.isOutOfLimit('max',-18,-15),true);
 assert.equal(M.isOutOfLimit('min',75,74.9),true);
 assert.equal(M.isOutOfLimit('min',72,72),false);
 assert.equal(M.isOutOfLimit('max',7,null),false);
 assert.equal(M.actionValid('  ab '),false);
 assert.equal(M.actionValid('Tür zu'),true);
});

test('reminder: opening from 30 minutes before opening, closing from 30 minutes before closing until 3 hours after; Ruhetag none',()=>{
 const due=(now,readings=[],settings=M.DEFAULT_SETTINGS)=>M.dueRound({hours:HOURS,devices:DEVICES,readings,settings,now});
 assert.equal(due(at('10:29')),null,'before the opening window');
 assert.deepEqual(due(at('10:30')),{round:'opening',businessDate:'2026-11-25'});
 assert.deepEqual(due(at('15:00')),{round:'opening',businessDate:'2026-11-25'},'a missed opening keeps asking during the day');
 assert.deepEqual(due(at('19:30')),{round:'closing',businessDate:'2026-11-25'});
 assert.deepEqual(due(at('22:59')),{round:'closing',businessDate:'2026-11-25'});
 assert.equal(due(at('23:00')),null,'3 hours after closing');
 // Montag 23.11.2026 is Ruhetag.
 assert.equal(due(at('12:00','2026-11-23')),null);
 // Complete: every active device (the switched-off one does not count) has a value in the round.
 const opening=[reading({device_id:'d1',business_date:'2026-11-25'}),reading({device_id:'d2',business_date:'2026-11-25'})];
 assert.equal(due(at('12:00'),opening),null);
 assert.deepEqual(due(at('12:00'),opening.slice(0,1)),{round:'opening',businessDate:'2026-11-25'},'one device missing');
 assert.equal(due(at('12:00'),opening.map(r=>({...r,business_date:'2026-11-24'})))?.round,'opening','values of another day do not count');
 // A backfilled value counts too.
 assert.equal(due(at('12:00'),opening.map(r=>({...r,is_backfill:true,measured_at:null}))),null);
 // Settings: only the closing round.
 assert.equal(due(at('12:00'),[],{remindOpening:false,remindClosing:true}),null);
 assert.equal(due(at('19:45'),[],{remindOpening:false,remindClosing:true})?.round,'closing');
 assert.equal(due(at('19:45'),[],{remindOpening:true,remindClosing:false}),null,'only opening: its window ends when the closing window starts');
 assert.equal(due(at('12:00'),[],{remindOpening:true,remindClosing:false})?.round,'opening');
});

test('reminder: no devices, nothing to ask; hours past midnight belong to the day they started',()=>{
 assert.equal(M.dueRound({hours:HOURS,devices:[],readings:[],settings:M.DEFAULT_SETTINGS,now:at('12:00')}),null);
 assert.equal(M.dueRound({hours:HOURS,devices:DEVICES.map(d=>({...d,is_active:false})),readings:[],settings:M.DEFAULT_SETTINGS,now:at('12:00')}),null);
 const late=[1,2,3,4,5,6,7].map(weekday=>({weekday,is_closed:false,opens_at:'18:00',closes_at:'02:00'}));
 // 26.11. 01:45: the closing round of the 25th.
 assert.deepEqual(M.dueRound({hours:late,devices:DEVICES,readings:[],settings:M.DEFAULT_SETTINGS,now:at('01:45','2026-11-26')}),{round:'closing',businessDate:'2026-11-25'});
 assert.deepEqual(M.dueRound({hours:late,devices:DEVICES,readings:[],settings:M.DEFAULT_SETTINGS,now:at('17:45')}),{round:'opening',businessDate:'2026-11-25'});
 assert.equal(M.dueRound({hours:late,devices:DEVICES,readings:[],settings:M.DEFAULT_SETTINGS,now:at('12:00')}),null);
});

test('reminder: "Später erinnern" holds 15 minutes for that round only',()=>{
 const now=at('12:00');
 const until=M.snoozeUntil(now);
 assert.equal(until-now.getTime(),15*60_000);
 assert.equal(M.snoozed(until,new Date(now.getTime()+14*60_000)),true);
 assert.equal(M.snoozed(until,new Date(now.getTime()+15*60_000)),false);
 assert.equal(M.snoozed(undefined,now),false);
 assert.notEqual(M.dueKey({round:'opening',businessDate:'2026-11-25'}),M.dueKey({round:'closing',businessDate:'2026-11-25'}));
});

test('local time: the restaurant\'s time zone decides the day (Europe/Berlin)',()=>{
 assert.deepEqual(M.localParts(new Date('2026-11-24T23:30:00Z')),{date:'2026-11-25',minutes:30,isoDow:3});
 assert.deepEqual(M.localParts(new Date('2026-07-01T22:30:00Z')),{date:'2026-07-02',minutes:30,isoDow:4},'summer time UTC+2');
 assert.equal(M.addDays('2026-11-30',1),'2026-12-01');
 assert.equal(M.isoWeekday('2026-11-23'),1);
 assert.equal(M.formatDate('2026-11-06'),'06.11.2026');
});

const month=(over={})=>M.buildMonthReport({month:'2026-11',devices:DEVICES,readings:[],hours:HOURS,settings:M.DEFAULT_SETTINGS,now:at('21:00'),...over});

test('monthly list: a row per day and device, gaps "nicht erfasst" on open days, Ruhetag and future days empty',()=>{
 const readings=[
  reading({business_date:'2026-11-24',round:'opening',celsius:4}),
  reading({business_date:'2026-11-24',round:'closing',celsius:8.5,out_of_limit:true,corrective_action:'Tür geschlossen',measured_at:'2026-11-24T19:10:00Z'}),
  reading({business_date:'2026-11-24',round:'closing',celsius:6,measured_at:'2026-11-24T19:40:00Z',entered_at:'2026-11-24T19:40:01Z'}),
  reading({business_date:'2026-11-10',round:'opening',celsius:3,is_backfill:true,measured_at:null,entered_at:'2026-11-25T13:03:00Z',recorded_by_name:'MK'}),
  reading({kind:'core',device_id:null,device_name:null,core_type:'poultry',product:'Hähnchen',round:'spot',celsius:74,limit_type:'min',limit_celsius:75,
   out_of_limit:true,corrective_action:'Weiter gegart',business_date:'2026-11-20'}),
 ];
 const report=month({readings});
 assert.equal(report.days.length,30);
 assert.deepEqual(report.devices.map(d=>d.device.name),['Kühlschrank Küche','Hackfleisch'],'switched-off device without values is left out');
 const fridge=report.devices[0].rows;
 const day=date=>fridge.find(r=>r.date===date);
 assert.deepEqual(day('2026-11-24').closing.values.map(r=>r.celsius),[8.5,6],'re-measurement kept beside the first value');
 assert.ok(day('2026-11-24').notes.includes('Schluss: Tür geschlossen'));
 assert.equal(day('2026-11-23').opening.gap,'closed','Montag Ruhetag');
 assert.equal(day('2026-11-25').closing.gap,'missing','today without value');
 assert.equal(day('2026-11-26').opening.gap,'none');
 assert.equal(day('2026-11-10').opening.values[0].is_backfill,true);
 assert.ok(day('2026-11-10').notes.some(t=>t==='Öffnung nachgetragen am 25.11.2026, 14:03 von MK'),day('2026-11-10').notes.join('|'));
 assert.equal(report.backfilled,1);
 assert.equal(report.outOfLimit,2);
 assert.deepEqual(report.core.map(r=>r.product),['Hähnchen']);
 // Missing: open days 6..25 (Mondays 9, 16, 23 closed → 17 open days) × 2 rounds × 2 devices minus the 3 rounds with values.
 assert.equal(report.missing,17*2*2-3);
 // A switched-off device with values that month stays in the list.
 const withOld=month({readings:[...readings,reading({device_id:'d9',device_name:'Alt'})]});
 assert.deepEqual(withOld.devices.map(d=>d.device.name),['Kühlschrank Küche','Hackfleisch','Alt']);
});

test('monthly list: only due rounds count as "nicht erfasst"',()=>{
 const one=DEVICES.slice(0,1);
 const rows=report=>report.devices[0].rows;
 const day=(report,date)=>rows(report).find(r=>r.date===date);
 const csvGaps=report=>M.reportCsv(report).split('\r\n').filter(l=>l.includes(M.NOT_RECORDED));
 // Days before 06.11.2026 can never be filled (no backfill before it): empty, not counted, no CSV line.
 const all=month({devices:one});
 for(const date of ['2026-11-01','2026-11-03','2026-11-05'])for(const round of ['opening','closing'])assert.equal(day(all,date)[round].gap,'none',`${date} ${round}`);
 assert.equal(day(all,'2026-11-06').opening.gap,'missing');
 assert.equal(all.missing,17*2);
 assert.ok(!csvGaps(all).some(l=>l.startsWith('05.11.2026')));
 assert.equal(csvGaps(all).length,all.missing);
 // Days before the device was created (Berlin date of created_at): empty.
 const late=month({devices:[{...one[0],created_at:'2026-11-19T23:30:00Z'}]});
 assert.equal(day(late,'2026-11-19').opening.gap,'none','created 20.11. 00:30 Berlin');
 assert.equal(day(late,'2026-11-20').opening.gap,'missing');
 assert.equal(late.missing,5*2,'20., 21., 22., 24., 25.11.');
 assert.equal(csvGaps(late).length,late.missing);
 // A round switched off in the reminder settings is not expected.
 const openingOnly=month({devices:one,settings:{remindOpening:true,remindClosing:false}});
 assert.equal(day(openingOnly,'2026-11-24').closing.gap,'none');
 assert.equal(day(openingOnly,'2026-11-24').opening.gap,'missing');
 assert.equal(openingOnly.missing,17);
 assert.ok(csvGaps(openingOnly).every(l=>l.split(';')[1]==='Öffnung'));
 assert.equal(month({devices:one,settings:{remindOpening:false,remindClosing:true}}).missing,17);
 // Today's rounds count only once their window has opened (opening 10:30, closing 19:30).
 const morning=month({devices:one,now:at('10:00')});
 assert.equal(day(morning,'2026-11-25').opening.gap,'none');
 assert.equal(day(morning,'2026-11-25').closing.gap,'none');
 assert.equal(day(morning,'2026-11-24').closing.gap,'missing','yesterday stays missing');
 assert.equal(morning.missing,16*2);
 const noon=month({devices:one,now:at('12:00')});
 assert.equal(day(noon,'2026-11-25').opening.gap,'missing');
 assert.equal(day(noon,'2026-11-25').closing.gap,'none');
 assert.equal(noon.missing,16*2+1);
 assert.equal(csvGaps(noon).filter(l=>l.startsWith('25.11.2026')).length,1);
});

test('month log: read page by page until a short page',async()=>{
 const rows=Array.from({length:2345},(_,i)=>reading({id:`p${i}`}));
 const ranges=[];
 const db={from(){const q={};let range=[0,0];
  for(const m of ['select','eq','gte','lt','order'])q[m]=()=>q;
  q.range=(from,to)=>{range=[from,to];ranges.push(range);return q};
  q.then=(resolve,reject)=>Promise.resolve({data:rows.slice(range[0],range[1]+1),error:null}).then(resolve,reject);
  return q}};
 const got=await API.loadMonth(db,'t','2026-11');
 assert.equal(got.length,2345);
 assert.deepEqual(ranges,[[0,999],[1000,1999],[2000,2999]]);
 assert.equal(new Set(got.map(r=>r.id)).size,2345);
});

test('CSV: Excel in German (BOM, semicolons, decimal comma, CRLF), live/backfilled/"nicht erfasst" marked, core checks last',()=>{
 const readings=[
  reading({business_date:'2026-11-24',round:'opening',celsius:4.5,corrective_action:null}),
  reading({business_date:'2026-11-24',round:'closing',celsius:8.5,out_of_limit:true,corrective_action:'Tür zu; "neu" gemessen'}),
  reading({business_date:'2026-11-10',round:'opening',celsius:3,is_backfill:true,measured_at:null,entered_at:'2026-11-25T13:03:00Z',recorded_by_name:'MK'}),
  reading({kind:'core',device_id:null,device_name:null,core_type:'koefte',product:'Köfte im Brot',round:'spot',celsius:78,limit_type:'min',limit_celsius:72,business_date:'2026-11-20'}),
 ];
 const report=month({devices:DEVICES.slice(0,1),readings});
 const csv=M.reportCsv(report);
 assert.ok(csv.startsWith('﻿Datum;Runde;Gerät / Produkt;'),csv.slice(0,40));
 assert.ok(csv.endsWith('\r\n'));
 const lines=csv.slice(1).trim().split('\r\n');
 assert.equal(lines[0],M.CSV_HEADER.join(';'));
 assert.ok(lines.includes('24.11.2026;Öffnung;Kühlschrank Küche;Kühlung;4,5;≤ 7,0;nein;;11:05;24.11.2026, 11:05;live;AK;Küche;Eingabe'),lines.filter(l=>l.startsWith('24.11')).join('\n'));
 assert.ok(lines.some(l=>l.startsWith('24.11.2026;Schluss;Kühlschrank Küche;Kühlung;8,5;≤ 7,0;ja;"Tür zu; ""neu"" gemessen";')),'quoted action');
 assert.ok(lines.includes('10.11.2026;Öffnung;Kühlschrank Küche;Kühlung;3,0;≤ 7,0;nein;;;25.11.2026, 14:03;nachgetragen;MK;Küche;Eingabe'),'backfill line');
 assert.ok(lines.includes('25.11.2026;Schluss;Kühlschrank Küche;Kühlung;;≤ 7,0;;;;;nicht erfasst;;;'),'gap line');
 assert.ok(!lines.some(l=>l.startsWith('23.11.2026')),'Ruhetag has no line');
 assert.ok(lines.at(-1).startsWith('20.11.2026;Stichprobe;Köfte im Brot;Kerntemperatur Köfte;78,0;≥ 72,0;nein;'),lines.at(-1));
});

test('errors of record_haccp_readings_v1 in plain German',()=>{
 assert.match(M.recordErrorMessage({code:'23514',hint:'action_required'}),/Maßnahme/);
 assert.match(M.recordErrorMessage({code:'22023',hint:'invalid_date'}),/06\.11\.2026/);
 assert.match(M.recordErrorMessage({code:'42501'}),/Berechtigung/);
 assert.match(M.recordErrorMessage(null),/erneut/);
});

// Funk-Thermometer (migration 202612021431): the first sensor value in a round's window stands for the round; the other
// values are summarized; an alarm is a note with its corrective action and counts once as out of limit.
const RADIO=[{...DEVICES[0],external_id:'C1A2B3C4D5E6',sensor_provider:'switchbot',sensor_name:'Kühlung'},DEVICES[1]];
const sensor=over=>reading({source:'sensor',round:'spot',recorded_role:null,recorded_by_name:null,business_date:'2026-11-25',...over});

test('sensor: a value inside the round window completes the round for its device; a typed-in value wins',()=>{
 const early=sensor({measured_at:at('10:35').toISOString(),celsius:3.9});
 const later=sensor({measured_at:at('10:45').toISOString(),celsius:4.4});
 const outside=sensor({measured_at:at('09:00').toISOString(),celsius:2});
 assert.equal(M.sensorRoundValue([later,outside,early],'d1','2026-11-25','opening',HOURS).id,early.id);
 assert.equal(M.sensorRoundValue([outside],'d1','2026-11-25','opening',HOURS),null);
 const d2=reading({device_id:'d2',business_date:'2026-11-25',round:'opening'});
 assert.equal(M.roundComplete(RADIO,[early,d2],'2026-11-25','opening',HOURS),true);
 assert.equal(M.roundComplete(RADIO,[early,d2],'2026-11-25','opening'),false,'without hours only typed-in rounds count');
 assert.equal(M.roundComplete(DEVICES,[early,d2],'2026-11-25','opening',HOURS),false,'a device without thermometer');
 // dueRound: the kitchen is not asked for a round the thermometers already filled.
 assert.equal(M.dueRound({devices:RADIO,readings:[early,d2],hours:HOURS,settings:M.DEFAULT_SETTINGS,now:at('11:30')}),null);
});

test('sensor: an unchanged (stale) value never stands for a round; the kitchen is asked and the list shows the gap',()=>{
 const fresh=sensor({measured_at:at('10:35').toISOString(),celsius:3.9});
 const stale=sensor({measured_at:at('19:35').toISOString(),celsius:3.9,sensor_unchanged:true});
 const d2=['opening','closing'].map(round=>reading({device_id:'d2',business_date:'2026-11-25',round}));
 assert.equal(M.sensorRoundValue([stale],'d1','2026-11-25','closing',HOURS),null);
 const later=sensor({measured_at:at('19:50').toISOString(),celsius:4.2,sensor_unchanged:false});
 assert.equal(M.sensorRoundValue([stale,later],'d1','2026-11-25','closing',HOURS).id,later.id);
 assert.equal(M.roundComplete(RADIO,[fresh,stale,...d2],'2026-11-25','closing',HOURS),false);
 assert.deepEqual(M.dueRound({devices:RADIO,readings:[fresh,stale,...d2],hours:HOURS,settings:M.DEFAULT_SETTINGS,now:at('19:45')}),
  {round:'closing',businessDate:'2026-11-25'});
 const row=month({devices:RADIO,readings:[fresh,stale]}).devices[0].rows.find(r=>r.date==='2026-11-25');
 assert.equal(row.opening.values[0].id,fresh.id);
 assert.deepEqual(row.closing,{gap:'missing'});
});

test('sensor: monthly list uses the round value, summarizes the rest, notes alarms; CSV lines for Funk and Alarm',()=>{
 const values=[sensor({measured_at:at('10:40').toISOString(),celsius:3.5}),sensor({measured_at:at('14:00').toISOString(),celsius:9.2,out_of_limit:true}),
  sensor({measured_at:at('19:40').toISOString(),celsius:4.1})];
 const alarm={id:'a1',device_id:'d1',device_name:'Kühlschrank Küche',kind:'out_of_range',limit_celsius:7,started_at:at('13:45').toISOString(),
  raised_at:at('14:15').toISOString(),last_celsius:5,peak_celsius:9.2,last_reading_at:at('15:00').toISOString(),ended_at:at('15:00').toISOString(),
  closed_at:at('15:10').toISOString(),closed_by_name:'AK',closed_role:'kitchen',corrective_action:'Tür geschlossen, Ware geprüft'};
 const report=month({devices:RADIO,readings:values,alarms:[alarm]});
 const row=report.devices[0].rows.find(r=>r.date==='2026-11-25');
 assert.equal(row.opening.values[0].celsius,3.5);
 assert.equal(row.closing.values[0].celsius,4.1);
 assert.equal(row.sensor.length,3);
 assert.ok(row.notes.includes('Funk: 3 Werte, 3,5 bis 9,2 °C'),row.notes.join(' | '));
 assert.ok(row.notes.includes('Alarm 13:45 über dem Grenzwert, höchstens 9,2 °C – Maßnahme (AK): Tür geschlossen, Ware geprüft'),row.notes.join(' | '));
 assert.equal(report.outOfLimit,1,'the excursion counts once (the alarm), not per value');
 assert.equal(report.sensorValues,3);assert.equal(report.alarms,1);
 const csv=M.reportCsv(report).split('\r\n').filter(l=>l.startsWith('25.11.2026')&&l.includes('Kühlschrank Küche'));
 assert.equal(csv.filter(l=>l.includes(';Funk;')).length,1,'only the value that stands for no round');
 assert.ok(csv.some(l=>l.includes(';Alarm;')&&l.includes('Tür geschlossen, Ware geprüft')&&l.includes('Sensor')),csv.join('\n'));
});

test('sensor: alarm notes for a missing value',()=>{
 const base={id:'a2',device_id:'d1',device_name:'K',kind:'missing',limit_celsius:7,started_at:at('02:10').toISOString(),raised_at:at('03:10').toISOString(),
  last_celsius:4,peak_celsius:null,last_reading_at:at('02:10').toISOString(),ended_at:null,closed_at:null,closed_by_name:null,closed_role:null,corrective_action:null,values_unchanged:false};
 assert.equal(M.alarmNote(base),'Alarm 02:10 kein Wert vom Funk-Thermometer – offen');
 assert.equal(M.alarmNote({...base,ended_at:at('03:30').toISOString(),closed_at:at('03:31').toISOString(),closed_by_name:'automatisch'}),'Alarm 02:10 kein Wert vom Funk-Thermometer – wieder Werte ab 03:30');
 assert.equal(M.alarmNote({...base,ended_at:at('15:30').toISOString(),closed_at:at('15:30').toISOString(),closed_by_name:'AK'}),'Alarm 02:10 kein Wert vom Funk-Thermometer – von Hand geschlossen (AK) um 15:30');
 assert.equal(M.alarmNote({...base,values_unchanged:true}),'Alarm 02:10 Werte vom Funk-Thermometer unverändert – offen');
 assert.equal(M.alarmNote({...base,values_unchanged:true,closed_at:at('15:30').toISOString(),closed_by_name:'AK',corrective_action:'Batterie getauscht'}),'Alarm 02:10 Werte vom Funk-Thermometer unverändert – Maßnahme (AK): Batterie getauscht');
 assert.equal(M.alarmNote({...base,kind:'out_of_range',peak_celsius:9}),'Alarm 02:10 über dem Grenzwert, höchstens 9,0 °C – Maßnahme fehlt');
 const report=month({devices:RADIO,readings:[],alarms:[base,{...base,id:'a3',started_at:at('20:00').toISOString(),values_unchanged:true}]});
 const labels=M.reportCsv(report).split('\r\n').filter(l=>l.startsWith('25.11.2026')&&l.includes(';Alarm;')).map(l=>l.split(';'));
 assert.equal(labels.length,2,labels.join('\n'));
 assert.equal(labels.filter(f=>f.includes('Alarm kein Wert')).length,1,labels.join('\n'));
 assert.equal(labels.filter(f=>f.includes('Alarm Werte unverändert')).length,1,labels.join('\n'));
});
