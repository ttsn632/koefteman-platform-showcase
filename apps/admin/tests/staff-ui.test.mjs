// The Personalbogen in the admin UI (docs/PERSONALBOGEN.md, plan PR 3): who sees Verwaltung → Personal and "Mein
// Personalbogen" (owners/admins; the employee only with a linked record, never the shared counter tablet kasse@), the
// start page while the own form is open, no agent panel and no page sharing on both pages, the masked display of
// Steuer-ID, SV-Nummer and IBAN on the employee's form (never sent back), the invite default Kasse, and both pages in
// jsdom against a mocked admin Worker. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {loadModule} from './load-module.mjs';
import {mountComponent,mountFunction,mountShell,srcModule} from './mount-shell.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {act}=require('react');
const R=await loadModule('../src/roleModel.ts');
const S=await loadModule('../src/sidebarModel.ts');
const A=await loadModule('../src/agentModel.ts');
const K=await loadModule('../src/kitchenAgentModel.ts');
const U=await loadModule('../src/staffUiModel.ts');
const {VIEW_LABELS}=await loadModule('../src/AdminShell.tsx');
const {ICONS}=await loadModule('../src/ui/Icon.tsx');

const T='5a000000-0000-4000-8000-000000000001',REC='5a000000-0000-4000-8000-0000000000a1';
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const text=el=>el?.textContent.replace(/\s+/g,' ').trim();
const db={auth:{getSession:async()=>({data:{session:{access_token:'owner-jwt'}}})},rpc:async()=>({data:[],error:null})};
const LINKED_OPEN={linked:true,open:true},LINKED_DONE={linked:true,open:false};

// ---------------------------------------------------------------------------------------------
// Views per role
// ---------------------------------------------------------------------------------------------
test('Personal: only owners and admins, in Büro after Belege; no other role, no agent',()=>{
 for(const role of ['owner','admin'])assert.ok(R.viewsForRole(role).includes('staff'),role);
 for(const role of ['staff','cashier','kitchen','driver',null])for(const own of [null,LINKED_OPEN,LINKED_DONE])
  assert.ok(!R.viewsForRole(role,own).includes('staff'),`${role} ${JSON.stringify(own)}`);
 assert.deepEqual(S.NAV_GROUPS.find(g=>g.label==='Büro').views,['mail','documents','staff','haccp','legal']);
 assert.equal(S.navGroupOf('staff'),'Büro');
 assert.equal(VIEW_LABELS.staff,'Personal');
 assert.ok(ICONS.staff&&ICONS.myStaffForm,'nav icons');
 assert.ok(R.isView('staff')&&R.isView('myStaffForm'),'restorable after a reload');
});

test('Mein Personalbogen: every role, but only with a linked record; the counter tablet kasse@ (no record) never sees it',()=>{
 for(const role of R.ROLES){
  assert.ok(!R.viewsForRole(role).includes('myStaffForm'),`${role} without a record`);
  assert.ok(!R.viewsForRole(role,{linked:false,open:false}).includes('myStaffForm'),`${role} not linked`);
  assert.ok(R.viewsForRole(role,LINKED_OPEN).includes('myStaffForm'),`${role} linked`);
  assert.deepEqual(R.viewsForRole(role,LINKED_DONE).filter(v=>v!=='myStaffForm'),R.viewsForRole(role),`${role}: nothing else changes`);
 }
 assert.deepEqual(R.viewsForRole('cashier'),['orders','theke','kitchen','timeClock'],'kasse@: the counter tablet as before, plus the time clock');
 assert.deepEqual(R.viewsForRole('cashier',LINKED_OPEN),['orders','theke','kitchen','timeClock','myStaffForm']);
 assert.deepEqual(R.viewsForRole(null,LINKED_OPEN),['overview'],'no role: nothing');
 assert.equal(S.navGroupOf('myStaffForm'),'Persönlich');
 assert.equal(VIEW_LABELS.myStaffForm,'Mein Personalbogen');
});

test('start page: "Mein Personalbogen" while the own form is open (eingeladen, in Bearbeitung), else the role\'s start page',()=>{
 assert.equal(R.startViewForRole('cashier',LINKED_OPEN),'myStaffForm');
 assert.equal(R.startViewForRole('kitchen',LINKED_OPEN),'myStaffForm');
 assert.equal(R.startViewForRole('cashier',LINKED_DONE),'orders');
 assert.equal(R.startViewForRole('cashier'),'orders','kasse@');
 assert.equal(R.startViewForRole('owner',null),'overview');
 assert.equal(R.startViewForRole(null,LINKED_OPEN),'overview');
 assert.deepEqual(['invited','in_progress','submitted','checked','exited'].map(U.formOpen),[true,true,false,false,false]);
});

test('app start: only the status for the navigation (/api/staff/mine-status), never the values; the form loads them itself',async()=>{
 assert.deepEqual(U.toOwnStatus({linked:true,status:'in_progress'}),{status:'in_progress'});
 assert.deepEqual(U.toOwnStatus({linked:true,status:'exited',values:{taxId:'x'}}),{status:'exited'},'nothing else is kept');
 for(const raw of [{linked:false},{linked:true},{linked:true,status:'deleted'},null,{}])assert.equal(U.toOwnStatus(raw),null,JSON.stringify(raw));
 let answer=json({linked:true,status:'invited'});
 const w=worker({'/api/staff/mine-status':()=>answer});
 try{
  assert.deepEqual(await U.loadOwnStaffStatus(db,T),{status:'invited'});
  assert.deepEqual(w.calls.map(c=>[c.url,c.auth,c.body]),[['/api/staff/mine-status','Bearer owner-jwt',{tenantId:T,source:'admin_ui'}]],
   'one status call, never /api/staff/mine (a viewed event on every start)');
  answer=json({linked:false});
  assert.equal(await U.loadOwnStaffStatus(db,T),null,'no record: no "Mein Personalbogen"');
  answer=json({error:'kaputt'},502);
  assert.equal(await U.loadOwnStaffStatus(db,T),null,'a failed call shows no "Mein Personalbogen"');
 }finally{w.restore()}
});

// ---------------------------------------------------------------------------------------------
// No agent on both pages
// ---------------------------------------------------------------------------------------------
test('no agent on Personal and Mein Personalbogen: not available, no panel, no bar, no button, no "Fragen" in ⌘K',async()=>{
 assert.equal(A.agentAvailable('staff'),false);
 assert.equal(A.agentAvailable('myStaffForm'),false);
 assert.ok(!K.KITCHEN_AGENT_VIEWS.includes('staff')&&!K.KITCHEN_AGENT_VIEWS.includes('myStaffForm'));
 const live={active:true,agent:'orders',views:K.KITCHEN_AGENT_VIEWS,messages:[],busy:false,send:()=>{throw new Error('sent')},approve(){},reject(){},reset(){}};
 for(const [current,role,allowed] of [['staff','owner',R.viewsForRole('owner')],['myStaffForm','cashier',R.viewsForRole('cashier',LINKED_OPEN)]]){
  for(const screen of ['desktop','tablet','phone']){
   const page=await mountShell({current,role,allowed,agentSession:live,screen});
   try{
    assert.equal(page.$('.agent-panel'),null,`${current} ${screen}: no panel`);
    assert.equal(page.$('.agent-btn'),null,`${current} ${screen}: no Agent button`);
    assert.equal(page.$('.agent-bar'),null,`${current} ${screen}: no phone bar`);
    await page.key({key:'j',metaKey:true});
    assert.equal(page.$('.agent-panel'),null,`${current} ${screen}: ⌘J opens nothing`);
   }finally{await page.done()}
  }
 }
});

test('no page sharing: Usta\'s chat sends nothing from the Personalbogen pages, even when Usta is live',async()=>{
 const {useKitchenAgent}=await srcModule('useKitchenAgent.ts');
 const requests=[];const original=globalThis.fetch;
 globalThis.fetch=async(url,init={})=>{requests.push(String(url));
  if(String(url)==='/api/agent/kitchen/status')return json({active:true});
  if(String(url)==='/api/agent/kitchen/chat')return json({answer:'ok',proposals:[]});
  throw new Error('unexpected '+url)};
 const agentDb={auth:{getSession:async()=>({data:{session:{access_token:'jwt',user:{id:'u1'}}}})},rpc:async()=>({data:null,error:null})};
 try{
  for(const view of ['staff','myStaffForm','orders']){
   const ref={};
   function Harness(){ref.session=useKitchenAgent(agentDb,T,'owner',undefined,view);return null}
   const page=await mountFunction(Harness);
   try{
    await act(async()=>{ref.session.send('Zeig mir die Steuer-ID',true)});
    await act(()=>new Promise(r=>setTimeout(r,0)));
    const sent=requests.filter(u=>u==='/api/agent/kitchen/chat').length;
    assert.equal(sent,view==='orders'?1:0,view);
    requests.length=0;
   }finally{await page.done()}
  }
 }finally{globalThis.fetch=original}
});

// ---------------------------------------------------------------------------------------------
// Masking and what a save sends
// ---------------------------------------------------------------------------------------------
test('masking: the employee form starts Steuer-ID, SV-Nummer and IBAN empty and never sends the mask back',()=>{
 const values={firstName:'Deniz',lastName:'Kaya',taxId:'•••••••1234',svNumber:'••••••••C103',iban:'••••••••••••••••••3000',city:'Berlin',mainEmployer:true,childrenCount:1,childrenBirthDates:['2019-03-01']};
 const opened=U.draftOf(U.EMPLOYEE_FIELDS,values,{masked:true});
 for(const name of ['taxId','svNumber','iban'])assert.equal(opened[name],'',`${name} is not prefilled`);
 assert.equal(opened.city,'Berlin');assert.equal(opened.mainEmployer,'true');assert.equal(opened.childrenCount,'1');assert.deepEqual(opened.childrenBirthDates,['2019-03-01']);
 assert.deepEqual(U.changedFields(U.EMPLOYEE_FIELDS,opened,opened),{},'nothing changed, nothing sent');
 assert.deepEqual(U.changedFields(U.EMPLOYEE_FIELDS,opened,{...opened,city:' Köln '}),{city:'Köln'});
 assert.deepEqual(U.changedFields(U.EMPLOYEE_FIELDS,opened,{...opened,taxId:'86095742719'}),{taxId:'86095742719'},'a new value overwrites');
 assert.deepEqual(U.changedFields(U.EMPLOYEE_FIELDS,opened,{...opened,birthName:''}),{},'clearing an empty field sends nothing');
 assert.deepEqual(U.changedFields(U.EMPLOYEE_FIELDS,{...opened,birthName:'Yilmaz'},{...opened,birthName:''}),{birthName:null},'clearing an optional field');
 assert.deepEqual(U.changedFields(U.EMPLOYEE_FIELDS,opened,{...opened,childrenCount:'2',childrenBirthDates:['2019-03-01','2021-07-09']}),{childrenCount:'2',childrenBirthDates:['2019-03-01','2021-07-09']});
 assert.deepEqual(U.changedFields(U.EMPLOYEE_FIELDS,opened,{...opened,childrenCount:'0'}),{childrenCount:'0',childrenBirthDates:[]},'no children: no dates');
 // The owner's detail shows full values; the owner never edits the employee's fields.
 assert.ok(!U.EMPLOYER_FIELDS.includes('taxId')&&!U.EMPLOYER_FIELDS.includes('iban'));
 assert.ok(U.EMPLOYER_FIELDS.includes('payAmount')&&U.EMPLOYER_FIELDS.includes('firstName'));
 assert.ok(!U.EMPLOYEE_FIELDS.includes('payAmount'),'the employee never enters or sees the pay');
});

test('unreadable stores: the notice names the sections of the employee form whose fields live there',()=>{
 assert.deepEqual(U.sectionsOfStores(['employee_sensitive'],'DE'),['Person','Steuer','Sozialversicherung','Bankverbindung']);
 assert.deepEqual(U.sectionsOfStores(['employee_sensitive'],'TR'),['Person','Steuer','Sozialversicherung','Bankverbindung','Aufenthalt']);
 assert.deepEqual(U.sectionsOfStores(['employee'],'DE'),['Person','Steuer','Sozialversicherung','Ausbildung']);
 assert.deepEqual(U.sectionsOfStores([],'DE'),[]);
});

test('display and deletion dates: German values; "Löschen fällig" from the due dates; Endgültig löschen any time while eingeladen',()=>{
 assert.equal(U.displayValue('birthDate','1990-05-17'),'17.05.1990');
 assert.equal(U.displayValue('mainEmployer',false),'nein');
 assert.equal(U.displayValue('taxClass','1'),'I');
 assert.equal(U.displayValue('payAmount',13.5),'13,5 €');
 assert.equal(U.displayValue('nationality','TR'),'Türkei');
 assert.equal(U.displayValue('birthName',null),'');
 assert.equal(U.germanDay('2026-11-05T23:30:00+00:00'),'06.11.2026','a timestamp counts as its Berlin day (winter, UTC+1)');
 assert.equal(U.germanDay('2026-06-30T22:30:00Z'),'01.07.2026','summer, UTC+2');
 assert.equal(U.germanDay('2026-11-05T09:00:00Z'),'05.11.2026');
 assert.equal(U.germanDay(null),'');
 assert.equal(U.needsResidence('TR'),true);assert.equal(U.needsResidence('DE'),false);assert.equal(U.needsResidence('PL'),false);assert.equal(U.needsResidence(''),false);
 const base={status:'checked',exitDate:null,sensitiveDeleteDue:null,sensitiveDeletedAt:null,deleteDue:null};
 assert.deepEqual(U.deletionState(base,'2026-11-05'),{sensitiveDue:false,finalDue:false,canDelete:false,due:false});
 assert.equal(U.deletionState({...base,status:'invited'},'2026-11-05').canDelete,true);
 const exited={...base,status:'exited',exitDate:'2026-07-31',sensitiveDeleteDue:'2026-10-31',deleteDue:'2032-12-31'};
 assert.deepEqual(U.deletionState(exited,'2026-11-05'),{sensitiveDue:true,finalDue:false,canDelete:false,due:true});
 assert.equal(U.deletionState({...exited,sensitiveDeletedAt:'2026-11-01T00:00:00Z'},'2026-11-05').due,false);
 // A future exit date: not exited yet, nothing due.
 assert.equal(U.deletionState({...base,status:'checked',exitDate:'2027-01-31',sensitiveDeleteDue:'2027-04-30',deleteDue:'2033-12-31'},'2026-11-05').due,false);
 assert.deepEqual(U.eventLine({id:'e',action:'viewed',fields:['taxId','iban'],actorEmail:'chef@x.de',actorRole:'owner',createdAt:'2026-11-05T10:00:00Z'}).fields,'Steuer-ID, IBAN');
 assert.equal(U.eventLine({id:'e',action:'exited',fields:['exit_date'],actorEmail:null,actorRole:'admin',createdAt:'2026-11-05T10:00:00Z'}).who,'Unbekannt · Admin');
});

// ---------------------------------------------------------------------------------------------
// The pages in jsdom (mocked Worker)
// ---------------------------------------------------------------------------------------------
function worker(routes){
 const calls=[];const original=globalThis.fetch;
 globalThis.fetch=async(url,init={})=>{
  const body=init.body?JSON.parse(init.body):null;calls.push({url:String(url),auth:init.headers?.authorization,body});
  const route=routes[String(url)];
  if(!route)throw new Error('unexpected '+url);
  return route(body);
 };
 return {calls,restore(){globalThis.fetch=original}};
}
async function typeInto(page,el,value){
 assert.ok(el,'input');
 const proto=el.tagName==='SELECT'?page.win.HTMLSelectElement.prototype:page.win.HTMLInputElement.prototype;
 await act(async()=>{Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value);el.dispatchEvent(new page.win.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))});
 await act(()=>new Promise(r=>setTimeout(r,0)));
}
const fieldOf=(root,label)=>{const l=[...root.querySelectorAll('label.field-label')].find(x=>x.textContent===label);return l&&(root.ownerDocument??root).getElementById(l.htmlFor)};
const record=(over={})=>({id:REC,firstName:'Deniz',lastName:'Kaya',status:'submitted',linked:true,userId:'u-deniz',email:'deniz@example.de',invitationId:null,
 startDate:'2026-11-15',exitDate:null,weeklyHours:20,missingFields:['svNumber'],submittedAt:'2026-11-05T09:00:00Z',checkedAt:null,exportedAt:null,
 sensitiveDeletedAt:null,sensitiveDeleteDue:null,deleteDue:null,createdAt:'2026-11-04T09:00:00Z',updatedAt:'2026-11-05T09:00:00Z',...over});

test('Mein Personalbogen: masked values shown only as a hint, inputs empty; a draft sends only what changed; Absenden after the confirmation',async()=>{
 const own={linked:true,record:{id:REC,firstName:'Deniz',lastName:'Kaya',status:'in_progress',startDate:'2026-11-15',exitDate:null,submittedAt:null,checkedAt:null,updatedAt:null},
  values:{firstName:'Deniz',lastName:'Kaya',taxId:'•••••••2719',iban:'••••••••••••••••••3000',nationality:'DE',city:'Berlin',startDate:'2026-11-15'},missingFields:['svNumber','phone'],unreadable:[]};
 const w=worker({'/api/staff/mine':()=>json(own),'/api/staff/save-self':body=>json({...own,record:{...own.record,status:body.submit?'submitted':'in_progress',submittedAt:body.submit?'2026-11-05T10:00:00Z':null},
  values:{...own.values,city:body.fields.city??own.values.city},missingFields:['svNumber']})});
 const changes=[];
 const page=await mountComponent('MyStaffForm.tsx',{db,tenantId:T,onStatus:next=>changes.push(next)});
 try{
  assert.deepEqual(w.calls.map(c=>[c.url,c.body]),[['/api/staff/mine',{tenantId:T,source:'admin_ui'}]],'the values are loaded when the page opens');
  assert.deepEqual(changes,[{status:'in_progress'}]);
  assert.equal(text(page.$('.page-header h1')),'Mein Personalbogen');
  assert.match(text(page.$('.page-header')),/Eintritt am 15\.11\.2026/);
  assert.match(text(page.doc.body),/Noch offen: Sozialversicherungsnummer, Telefon/);
  const tax=fieldOf(page.doc,'Steuer-ID'),iban=fieldOf(page.doc,'IBAN');
  assert.equal(tax.value,'','Steuer-ID is not readable back');
  assert.equal(iban.value,'');
  assert.match(text(tax.closest('.field')),/Gespeichert: •••••••2719/);
  assert.ok(!page.doc.body.innerHTML.includes('86095742719'),'no full value anywhere');
  assert.equal(page.$('[data-field="payAmount"]'),null,'the owner\'s part is not shown');
  assert.equal(page.$$('.staff-section h2').map(text).includes('Aufenthalt'),false,'no residence block for DE');
  await typeInto(page,fieldOf(page.doc,'Staatsangehörigkeit'),'TR');
  assert.ok(page.$$('.staff-section h2').map(text).includes('Aufenthalt'),'residence block for a non-EU nationality');
  await typeInto(page,fieldOf(page.doc,'Staatsangehörigkeit'),'DE');
  await typeInto(page,fieldOf(page.doc,'Ort'),'Köln');
  await page.click(page.button('Entwurf speichern'));
  const draft=w.calls.at(-1);
  assert.equal(draft.url,'/api/staff/save-self');assert.equal(draft.auth,'Bearer owner-jwt');
  assert.deepEqual(draft.body,{fields:{city:'Köln'},submit:false,tenantId:T,source:'admin_ui'},'only the change, no masked value');
  assert.deepEqual(changes,[{status:'in_progress'},{status:'in_progress'}]);
  assert.ok(page.button('Absenden').disabled,'Absenden needs the confirmation');
  await page.click(page.$('.staff-submit input[type="checkbox"]'));
  await page.click(page.button('Absenden'));
  assert.equal(w.calls.at(-1).body.submit,true);
  assert.match(text(page.doc.body),/Abgeschickt\./);
  assert.deepEqual(changes.at(-1),{status:'submitted'},'the navigation learns the new status');
  assert.equal(w.calls.filter(c=>c.url==='/api/staff/mine').length,1,'loaded once');
 }finally{await page.done();w.restore()}
});

test('Mein Personalbogen: refused fields come back per field; an exited record is read-only',async()=>{
 const own={linked:true,record:{id:REC,firstName:'Deniz',lastName:'Kaya',status:'in_progress',startDate:null,exitDate:null,submittedAt:null,checkedAt:null,updatedAt:null},
  values:{firstName:'Deniz',lastName:'Kaya'},missingFields:[],unreadable:[]};
 let answer=own;
 const w=worker({'/api/staff/mine':()=>json(answer),'/api/staff/save-self':()=>json({error:'Bitte die markierten Felder prüfen.',code:'invalid_fields',fields:{taxId:'Die Steuer-ID hat 11 Ziffern und eine Prüfziffer.'}},400)});
 let page=await mountComponent('MyStaffForm.tsx',{db,tenantId:T});
 try{
  await typeInto(page,fieldOf(page.doc,'Steuer-ID'),'12345678901');
  await page.click(page.button('Entwurf speichern'));
  assert.match(text(fieldOf(page.doc,'Steuer-ID').closest('.field')),/11 Ziffern/);
  assert.match(text(page.$('.staff-submit')),/markierten Felder/);
 }finally{await page.done()}
 answer={...own,record:{...own.record,status:'exited'}};
 page=await mountComponent('MyStaffForm.tsx',{db,tenantId:T,onStatus(){}});
 try{
  assert.match(text(page.doc.body),/nach dem Austritt geschlossen/);
  assert.equal(page.button('Absenden'),undefined);
  assert.ok(fieldOf(page.doc,'Ort').disabled);
 }finally{await page.done();w.restore()}
});

test('Mein Personalbogen: no record (deleted meanwhile) tells the navigation; a failed load offers "Erneut laden"',async()=>{
 let fail=true;const statuses=[];
 const w=worker({'/api/staff/mine':()=>fail?json({error:'Dein Personalbogen konnte nicht geladen werden.'},502):json({linked:false})});
 const page=await mountComponent('MyStaffForm.tsx',{db,tenantId:T,onStatus:s=>statuses.push(s)});
 try{
  assert.match(text(page.doc.body),/konnte nicht geladen werden/);
  assert.deepEqual(statuses,[],'a failed load keeps the navigation as it is');
  fail=false;
  await page.click(page.button('Erneut laden'));
  assert.match(text(page.doc.body),/Für dein Konto gibt es keinen Personalbogen/);
  assert.deepEqual(statuses,[null]);
  assert.equal(w.calls.length,2);
 }finally{await page.done();w.restore()}
});

test('Personal: the list (status, missing, Löschen fällig), Mitarbeiter anlegen with role Kasse by default, the CSV hint',async()=>{
 const rows=[record(),record({id:'5a000000-0000-4000-8000-0000000000a2',firstName:'Ali',lastName:'Arslan',status:'exited',linked:true,email:null,missingFields:[],
  exitDate:'2026-07-31',sensitiveDeleteDue:'2026-10-31',deleteDue:'2032-12-31'})];
 const created=record({id:'5a000000-0000-4000-8000-0000000000a3',firstName:'Mehmet',lastName:'Öz',status:'invited',linked:false,email:null,missingFields:['birthDate']});
 const w=worker({'/api/staff/list':()=>json({records:rows}),'/api/staff/create':()=>json({record:created,invitation:{id:'i1'},sent:true})});
 const page=await mountComponent('StaffPage.tsx',{db,tenantId:T,role:'owner'});
 try{
  assert.equal(w.calls[0].url,'/api/staff/list');assert.deepEqual(w.calls[0].body,{tenantId:T,source:'admin_ui'});
  const names=page.$$('.staff-tbl tbody tr').map(tr=>text(tr.querySelector('.staff-name .strong')));
  assert.deepEqual(names,['Ali Arslan','Deniz Kaya']);
  const ali=page.$$('.staff-tbl tbody tr')[0];
  assert.match(text(ali),/Ausgetreten.*Löschen fällig/);
  assert.match(text(page.$$('.staff-tbl tbody tr')[1]),/Abgegeben.*1 Angabe fehlt/);
  assert.match(text(page.$('.staff-export-hint')),/Portal des Steuerberaters.*Daten → Aus Text\/CSV.*„PLZ“/);
  await page.click(page.button('Mitarbeiter anlegen'));
  const sheet=page.$('.sheet');
  assert.equal(text(sheet.querySelector('h2')),'Mitarbeiter anlegen');
  assert.equal(fieldOf(sheet,'Rolle').value,'cashier','Kasse is preset');
  assert.match(text(sheet),/Cloudflare Access/);
  assert.equal(sheet.querySelector('input[type="radio"]'),null,'only the invitation, no choice of an existing member');
  await typeInto(page,fieldOf(sheet,'Vorname'),'Mehmet');
  await typeInto(page,fieldOf(sheet,'Nachname'),'Öz');
  await typeInto(page,fieldOf(sheet,'E-Mail'),'mehmet@example.de');
  await typeInto(page,fieldOf(sheet,'Eintrittsdatum'),'2026-12-01');
  await typeInto(page,fieldOf(sheet,'Wochenstunden'),'20');
  await typeInto(page,fieldOf(sheet,'Lohnart'),'stunde');
  await typeInto(page,fieldOf(sheet,'Lohn (EUR)'),'13,90');
  await page.click(page.$$('.sheet button').find(b=>b.type==='submit'));
  const create=w.calls.find(c=>c.url==='/api/staff/create');
  assert.deepEqual(create.body,{fields:{firstName:'Mehmet',lastName:'Öz',startDate:'2026-12-01',weeklyHours:'20',payType:'stunde',payAmount:'13,90'},
   email:'mehmet@example.de',role:'cashier',tenantId:T,source:'admin_ui'});
  assert.equal(page.$('.sheet'),null,'closed');
  assert.match(text(page.doc.body),/Mehmet Öz angelegt\. Die Einladung an mehmet@example\.de ist verschickt\./);
  assert.equal(page.$$('.staff-tbl tbody tr').length,3);
 }finally{await page.done();w.restore()}
});

test('Personal: the detail with every value, Geprüft, Verlauf; employees get no list and no call',async()=>{
 const values={firstName:'Deniz',lastName:'Kaya',taxId:'86095742719',iban:'DE89370400440532013000',nationality:'DE',birthDate:'1990-05-17',payType:'stunde',payAmount:13.9,startDate:'2026-11-15'};
 const events=[{id:'e1',action:'viewed',fields:['taxId','iban'],actorEmail:'chef@example.de',actorRole:'owner',createdAt:'2026-11-05T10:00:00Z'}];
 const w=worker({'/api/staff/list':()=>json({records:[record()]}),'/api/staff/get':()=>json({record:record({submittedAt:'2026-11-05T23:30:00Z'}),values,unreadable:[]}),
  '/api/staff/events':()=>json({events}),'/api/staff/export':()=>new Response('﻿Nachname;Vorname\r\n',{headers:{'content-type':'text/csv; charset=utf-8'}}),
  '/api/staff/check':()=>json({record:record({status:'checked',checkedAt:'2026-11-05T11:00:00Z'})})});
 const page=await mountComponent('StaffPage.tsx',{db,tenantId:T,role:'admin'});
 try{
  await page.click(page.$('.staff-name'));
  assert.deepEqual(w.calls.filter(c=>c.url!=='/api/staff/list').map(c=>[c.url,c.body.recordId]),[['/api/staff/get',REC],['/api/staff/events',REC]]);
  assert.equal(text(page.$('.page-header h1')),'Deniz Kaya');
  const value=label=>text(page.$$('.staff-values > div').find(d=>text(d.querySelector('dt'))===label)?.querySelector('dd'));
  assert.equal(value('Steuer-ID'),'86095742719','owners and admins see the full value');
  assert.equal(value('IBAN'),'DE89370400440532013000');
  assert.equal(value('Geburtsdatum'),'17.05.1990');
  assert.equal(value('Lohn (EUR)'),'13,9 €');
  assert.equal(value('Sozialversicherungsnummer'),'fehlt');
  assert.match(text(page.$('.staff-log')),/Angesehen · Steuer-ID, IBAN/);
  assert.match(text(page.$('.staff-side')),/Abgeschickt am 06\.11\.2026/,'the Berlin day of the timestamp');
  assert.equal(page.button('Zum Bearbeiten zurückgeben'),undefined);
  assert.equal(page.button('Endgültig löschen'),undefined,'admin: never; and not due');
  await page.click(page.button('Geprüft'));
  assert.ok(w.calls.some(c=>c.url==='/api/staff/check'&&c.body.recordId===REC));
  assert.match(text(page.doc.body),/Als geprüft markiert/);
  // PDF: the export is logged first (exported), then only the print view is printed; nothing is stored.
  let printed=0;page.win.print=()=>{printed++;assert.ok(page.doc.body.classList.contains('staff-printing'));assert.match(text(page.doc.querySelector('body > .staff-print')),/Personalbogen.*Unterschrift Mitarbeiter/)};
  await page.click(page.button('PDF drucken'));
  await act(()=>new Promise(r=>setTimeout(r,5)));
  assert.deepEqual(w.calls.filter(c=>c.url==='/api/staff/export').map(c=>c.body.recordIds),[[REC]]);
  assert.equal(printed,1);
  await act(async()=>{page.win.dispatchEvent(new page.win.Event('afterprint'))});
  assert.ok(!page.doc.body.classList.contains('staff-printing'));
  assert.equal(page.doc.querySelector('body > .staff-print'),null);
 }finally{await page.done();w.restore()}
 for(const role of ['staff','cashier','kitchen','driver']){
  const w2=worker({});
  const p=await mountComponent('StaffPage.tsx',{db,tenantId:T,role});
  try{assert.match(text(p.doc.body),/nur Inhaber und Admins/);assert.equal(w2.calls.length,0,role)}finally{await p.done();w2.restore()}
 }
});

test('Arbeitsvertrag erstellen: the contract values from the Worker (logged there), "fehlt" markers, the owner name, print only the contract',async()=>{
 const values={firstName:'Deniz',lastName:'Kaya',street:'Musterstraße 1',postalCode:'54321',city:'Beispielstadt',birthDate:'1990-05-17',startDate:'2026-10-01',
  jobTitle:'Servicekraft',workplace:'der Imbiss Testimbiss, Beispielweg 2, 12345 Musterstadt',weeklyHours:20,workDaysPerWeek:5,payType:'stunde',payAmount:14,
  vacationDays:24,probationMonths:0,weekendWork:true};
 const employer={name:'Testimbiss',ownerName:null,addressLine1:'Beispielweg 2',addressLine2:null,postalCode:'12345',city:'Musterstadt'};
 const events=[{id:'e2',action:'viewed',fields:['firstName','street','contract'],actorEmail:'chef@example.de',actorRole:'owner',createdAt:'2026-11-23T10:00:00Z'}];
 const w=worker({'/api/staff/list':()=>json({records:[record()]}),'/api/staff/get':()=>json({record:record(),values:{firstName:'Deniz',lastName:'Kaya'},unreadable:[]}),
  '/api/staff/events':()=>json({events}),'/api/staff/contract':()=>json({record:record(),values,employer,unreadable:[]}),
  '/api/staff/save-employer':body=>json({employer:{...employer,ownerName:body.ownerName.trim()||null}})});
 const page=await mountComponent('StaffPage.tsx',{db,tenantId:T,role:'owner'});
 try{
  await page.click(page.$('.staff-name'));
  assert.match(text(page.$('.staff-log')),/Arbeitsvertrag erstellt/,'the Verlauf names the contract view');
  await page.click(page.button('Arbeitsvertrag erstellen'));
  assert.deepEqual(w.calls.filter(c=>c.url==='/api/staff/contract').map(c=>c.body),[{recordId:REC,tenantId:T,source:'admin_ui'}]);
  assert.equal(text(page.$('.page-header h1')),'Arbeitsvertrag');
  const paper=()=>text(page.$('.staff-contract-paper'));
  assert.match(paper(),/Arbeitgeber ?fehlt: Inhaber ?Testimbiss ?Beispielweg 2 ?12345 Musterstadt/);
  assert.match(paper(),/Deniz Kaya ?Anschrift: Musterstraße 1 ?54321 Beispielstadt ?geboren am: 17\.05\.1990/);
  assert.match(paper(),/Das Arbeitsverhältnis besteht seit dem 01\.10\.2026 und ist auf unbestimmte Zeit geschlossen\./);
  assert.match(paper(),/auch an Wochenenden zu arbeiten\./);
  assert.match(paper(),/einen Bruttostundenlohn von 14,00 €/);
  assert.match(paper(),/§ 13 Schlussbestimmungen ?Ein Tarifvertrag/);
  assert.match(paper(),/Musterstadt, den .*fehlt: Inhaber \(Arbeitgeber\).*Deniz Kaya \(Arbeitnehmer\)/);
  assert.match(text(page.doc.body),/Im Vertrag fehlt noch: Inhaber\./);
  assert.match(text(page.doc.body),/Befristung muss vor Arbeitsbeginn schriftlich vereinbart sein; Vertrag im Zweifel rechtlich prüfen lassen\./);
  assert.doesNotMatch(paper(),/Befristung muss vor Arbeitsbeginn/,'the hint is not part of the contract');
  assert.equal(page.$$('.staff-contract-paper .contract-missing').length,2,'owner block and signature');

  const input=fieldOf(page.doc,'Inhaber (unterschreibt als Arbeitgeber)');
  await typeInto(page,input,' Erika Beispiel ');
  await page.click(page.button('Speichern'));
  assert.deepEqual(w.calls.filter(c=>c.url==='/api/staff/save-employer').map(c=>c.body.ownerName),[' Erika Beispiel ']);
  assert.equal(page.$$('.staff-contract-paper .contract-missing').length,0);
  assert.match(paper(),/Arbeitgeber ?Erika Beispiel ?Testimbiss/);
  assert.match(text(page.doc.body),/Alle Angaben sind ausgefüllt\./);

  let printed=0;page.win.print=()=>{printed++;assert.ok(page.doc.body.classList.contains('staff-contract-printing'));
   assert.match(text(page.doc.querySelector('body > .staff-contract-print')),/^Arbeitsvertrag ?Arbeitgeber ?Erika Beispiel.*Deniz Kaya \(Arbeitnehmer\)$/)};
  await page.click(page.button('Drucken / Als PDF sichern'));
  await act(()=>new Promise(r=>setTimeout(r,5)));
  assert.equal(printed,1);
  await act(async()=>{page.win.dispatchEvent(new page.win.Event('afterprint'))});
  assert.ok(!page.doc.body.classList.contains('staff-contract-printing'));
  assert.equal(page.doc.querySelector('body > .staff-contract-print'),null);
  assert.equal(w.calls.filter(c=>c.url==='/api/staff/contract').length,1,'printing decrypts nothing again');

  const gets=w.calls.filter(c=>c.url==='/api/staff/get').length;
  await page.click(page.$('.page-header-back'));
  assert.equal(text(page.$('.page-header h1')),'Deniz Kaya');
  assert.equal(w.calls.filter(c=>c.url==='/api/staff/get').length,gets+1,'back reloads the detail and its Verlauf');
 }finally{await page.done();w.restore()}
});
