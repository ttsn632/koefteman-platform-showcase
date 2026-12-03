// HACCP-Temperaturprotokoll in the admin (Betrieb → Temperaturen, src/Haccp.tsx, docs/HACCP_TEMPERATUREN.md): owners and
// admins get Heute, Verlauf & Export and Geräte; staff only enter values. A new device takes the default limit of its
// kind; a device with entries is not deleted (the database refuses, the page says to switch it off); the reminder is set
// to 2x or 1x a day; the monthly list shows the paper layout with gaps "nicht erfasst", prints only itself and downloads
// as CSV. jsdom with a Supabase stub; no network, synthetic data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mountComponent} from './mount-shell.mjs';

const T='aaaaaaaa-0000-4000-8000-00000000000a';
const HOURS=[1,2,3,4,5,6,7].map(weekday=>({weekday,is_closed:weekday===1,opens_at:weekday===1?null:'11:00:00',closes_at:weekday===1?null:'20:00:00'}));
const DEVICES=[{id:'dev-1',name:'Kühlschrank Küche',kind:'cooling',max_celsius:7,is_active:true,sort_order:1,external_id:null}];

function fakeDb({deleteError=null}={}){
 const writes=[];
 const results={tenants:{timezone:'Europe/Berlin'},tenant_opening_hours:HOURS,haccp_devices:DEVICES,haccp_temperature_readings:[],haccp_settings:null};
 const db={writes,
  from(table){
   const q={};let op='select';let payload=null;
   for(const m of ['select','eq','neq','in','order','limit','gte','lt','is','not','or','filter','range'])q[m]=()=>q;
   for(const m of ['insert','update','upsert'])q[m]=(row,opts)=>{op=m;payload=row;writes.push({table,op:m,row,opts});return q};
   q.delete=()=>{op='delete';writes.push({table,op:'delete'});return q};
   q.maybeSingle=async()=>({data:Array.isArray(results[table])?null:results[table]??null,error:null});
   q.then=(resolve,reject)=>Promise.resolve(op==='delete'&&deleteError?{data:null,error:deleteError}
    :{data:op==='select'?(Array.isArray(results[table])?results[table]:[]):null,error:null}).then(resolve,reject);
   void payload;return q},
  async rpc(){return {data:null,error:null}},
 };
 return db;
}

async function type(page,input,text){
 assert.ok(input,'input to type into');
 const {act}=await import('react');
 const proto=input.tagName==='TEXTAREA'?page.win.HTMLTextAreaElement.prototype:input.tagName==='SELECT'?page.win.HTMLSelectElement.prototype:page.win.HTMLInputElement.prototype;
 await act(async()=>{Object.getOwnPropertyDescriptor(proto,'value').set.call(input,text);input.dispatchEvent(new page.win.Event(input.tagName==='SELECT'?'change':'input',{bubbles:true}))});
 await act(()=>new Promise(resolve=>setTimeout(resolve,0)));
}
const labelled=(page,text)=>{const l=page.$$('label').find(x=>x.textContent.trim().startsWith(text));return l&&page.doc.getElementById(l.htmlFor)};
const tab=(page,name)=>page.$$('[role="tab"]').find(t=>t.textContent.trim()===name);

test('admin: owners get Heute, Verlauf & Export and Geräte; staff only enter values',async()=>{
 const owner=await mountComponent('Haccp.tsx',{db:fakeDb(),tenantId:T,role:'owner',tenantName:'Köfteman'});
 try{
  assert.deepEqual(owner.$$('[role="tab"]').map(t=>t.textContent.trim()),['Heute','Verlauf & Export','Geräte']);
  for(const name of ['Öffnung eintragen','Schluss eintragen','Kerntemperatur','Nachtragen'])assert.ok(owner.button(name),name);
  assert.ok(owner.doc.body.textContent.includes('Kühlschrank Küche'));
 }finally{await owner.done()}
 const staff=await mountComponent('Haccp.tsx',{db:fakeDb(),tenantId:T,role:'staff',tenantName:'Köfteman'});
 try{
  assert.equal(staff.$$('[role="tab"]').length,0,'staff sees the manager tabs');
  assert.ok(staff.button('Öffnung eintragen'));
 }finally{await staff.done()}
});

test('admin: a new device takes the default limit of its kind (Tiefkühlung -18 °C) and is saved for the restaurant',async()=>{
 const db=fakeDb();
 const page=await mountComponent('Haccp.tsx',{db,tenantId:T,role:'admin',tenantName:'Köfteman'});
 try{
  await page.click(tab(page,'Geräte'));
  await page.click(page.button('Gerät'));
  assert.equal(labelled(page,'Grenzwert').value,'7','Kühlung default');
  await type(page,labelled(page,'Art'),'freezer');
  assert.equal(labelled(page,'Grenzwert').value,'-18','limit did not follow the kind');
  await type(page,labelled(page,'Name'),'Tiefkühltruhe');
  await page.click(page.button('Speichern'));
  const insert=db.writes.find(w=>w.table==='haccp_devices'&&w.op==='insert');
  assert.ok(insert,'no insert');
  assert.deepEqual(insert.row,{name:'Tiefkühltruhe',kind:'freezer',max_celsius:-18,is_active:true,sort_order:2,external_id:null,tenant_id:T});
 }finally{await page.done()}
});

test('admin: a device with entries is not deleted; the page says to switch it off',async()=>{
 const db=fakeDb({deleteError:{code:'23503'}});
 const page=await mountComponent('Haccp.tsx',{db,tenantId:T,role:'owner',tenantName:'Köfteman'});
 try{
  await page.click(tab(page,'Geräte'));
  await page.click(page.button('Bearbeiten'));
  await page.click(page.button('Löschen'));
  assert.ok(page.doc.body.textContent.includes('Bitte ausschalten statt löschen.'),'no hint after the refused delete');
 }finally{await page.done()}
});

test('admin: the reminder is set to 2x (default) or 1x a day',async()=>{
 const db=fakeDb();
 const page=await mountComponent('Haccp.tsx',{db,tenantId:T,role:'owner',tenantName:'Köfteman'});
 try{
  await page.click(tab(page,'Geräte'));
  const radios=page.$$('[role="radio"]');
  assert.equal(radios.find(r=>r.getAttribute('aria-checked')==='true').textContent,'2× täglich (Öffnung + Schluss)');
  await page.click(radios.find(r=>r.textContent==='1× täglich (Öffnung)'));
  const upsert=db.writes.find(w=>w.table==='haccp_settings'&&w.op==='upsert');
  assert.deepEqual(upsert.row,{tenant_id:T,remind_opening:true,remind_closing:false,sensor_alarm_minutes:30,sensor_missing_minutes:60});
  assert.deepEqual(upsert.opts,{onConflict:'tenant_id'});
 }finally{await page.done()}
});

test('admin: the monthly list in the paper layout, gaps "nicht erfasst"; print shows only the list; CSV download',async()=>{
 const page=await mountComponent('Haccp.tsx',{db:fakeDb(),tenantId:T,role:'owner',tenantName:'Köfteman'});
 try{
  await page.click(tab(page,'Verlauf & Export'));
  const paper=page.$('.haccp-paper');
  assert.ok(paper,'no list');
  assert.ok(paper.textContent.includes('Temperaturkontrolle Kühlgeräte'));
  assert.ok(paper.textContent.includes('Kühlschrank Küche (Kühlung)'));
  assert.ok(paper.textContent.includes('≤ 7,0 °C'));
  assert.ok(paper.textContent.includes('nicht erfasst'),'gaps not marked');
  assert.ok(paper.textContent.includes('Kerntemperatur (Stichproben)'));
  assert.ok(paper.textContent.includes('Geprüft (Datum, Unterschrift)'));
  // CSV: a Blob is handed to a download link.
  const blobs=[];
  page.win.URL.createObjectURL=blob=>{blobs.push(blob);return 'blob:x'};page.win.URL.revokeObjectURL=()=>{};
  globalThis.URL.createObjectURL=page.win.URL.createObjectURL;globalThis.URL.revokeObjectURL=()=>{};
  // jsdom cannot follow the blob: link; the download itself is the browser's part.
  let clicked=0;page.win.HTMLAnchorElement.prototype.click=function(){clicked+=1;assert.match(this.download,/^temperaturen-\d{4}-\d{2}\.csv$/)};
  await page.click(page.button('CSV'));
  assert.equal(blobs.length,1,'no CSV download');
  assert.equal(clicked,1,'download link not clicked');
  assert.match(await blobs[0].text(),/^﻿?Datum;Runde;/);
  // Print: only the list (body.haccp-printing and the portal), nothing else.
  let printed=0;page.win.print=()=>{printed+=1};
  await page.click(page.button('Drucken / Als PDF sichern'));
  await new Promise(resolve=>setTimeout(resolve,5));
  assert.ok(page.doc.body.classList.contains('haccp-printing'),'print class missing');
  assert.ok(page.doc.querySelector('body > .haccp-print .haccp-list'),'print copy missing');
  assert.equal(printed,1);
 }finally{await page.done()}
});
