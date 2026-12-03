// Platform console "Was fehlt" (superadmin ship D, src/PlatformConsole.tsx + src/platformModel.ts, migration 202611021501):
// the readiness checklist of one business from the audited, read-only platform_tenant_readiness_v1. Model as pure
// functions, the sheet mounted in jsdom with a fake database. No browser, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';
import {mountComponent} from './mount-shell.mjs';

const m=await loadModule('../src/platformModel.ts');
const text=el=>el?.textContent.replace(/\s+/g,' ').trim();
const ACTIVE={listed:true,aal:'aal2',active:true};
const TENANTS=[
 {id:'a',name:'Köfteman',slug:'koefteman',domain:'bestellen.koefteman.de',isActive:true,createdAt:'2026-09-12T10:00:00Z'},
 {id:'b',name:'Mint',slug:'mint',domain:null,isActive:true,createdAt:'2026-11-01T10:00:00Z',shopTheme:'mint'},
];
const NEW={tenantId:'b',name:'Mint',isActive:true,done:1,total:9,items:[
 {id:'owner',done:false,required:true,state:'pending'},
 {id:'logo',done:true,required:true,state:'set'},
 {id:'icon',done:false,required:true,state:'missing'},
 {id:'domain',done:false,required:true,state:'missing',domain:null},
 {id:'legal',done:false,required:true,state:'none'},
 {id:'hours',done:false,required:true,state:'closed',openDays:0},
 {id:'payment',done:false,required:true,state:'missing',providers:{stripe:'not_connected',paypal:'pending',sumup:'error'}},
 {id:'pos',done:false,required:true,state:'not_connected'},
 {id:'email',done:false,required:true,state:'pending'},
 {id:'usta',done:false,required:false,state:'off',workersOn:0,workersTotal:10,superagentAreas:1,kitchenAgent:'off'},
 {id:'future',done:false,required:true,state:'x'},
]};
const fakeDb=(answers={})=>{const calls=[];return {calls,rpc(name,args){calls.push([name,args]);const a=answers[name]??{data:null,error:{code:'42501'}};
 return Promise.resolve(typeof a==='function'?a(args):a)}}};

test('model: German lines per item, Usta as information, unknown items left out, states only', () => {
 const lines=m.readinessLines(NEW);
 assert.deepEqual(lines.map(l=>l.id),['owner','logo','icon','domain','legal','hours','payment','pos','email','usta']);
 const by=Object.fromEntries(lines.map(l=>[l.id,l]));
 assert.equal(by.owner.label,'Inhaber hat die Einladung angenommen');
 assert.match(by.owner.detail,/verschickt und noch offen/);
 assert.equal(by.logo.done,true);
 assert.match(by.domain.detail,/nicht live.*eingetragene Wert/);
 assert.match(by.legal.detail,/keine Bestellungen/);
 assert.equal(by.hours.detail,'An allen Tagen geschlossen.');
 assert.equal(by.payment.detail,'Stripe: nicht verbunden · PayPal: wird verbunden · SumUp: Fehler');
 assert.equal(by.pos.detail,'HelloCash: nicht verbunden');
 assert.match(by.email.detail,/wartet auf die Bestätigung/);
 assert.equal(by.usta.required,false);
 assert.equal(by.usta.detail,'Aus, solange die KI aus ist. Worker an: 0 von 10. Küchen-Agent: aus. Für den Superagenten freigegeben: 1 Bereich (IT).');
 const ready=m.readinessLines({...NEW,items:[
  {id:'owner',done:true,required:true,state:'accepted'},{id:'domain',done:true,required:true,state:'set',domain:'bestellen.mint.example'},
  {id:'legal',done:true,required:true,state:'itrk'},{id:'hours',done:true,required:true,state:'open',openDays:5},
  {id:'owner2',done:true,required:true,state:'accepted'},{id:'usta',done:true,required:false,state:'on',workersOn:2,workersTotal:10,superagentAreas:3,kitchenAgent:'on'}]});
 assert.deepEqual(ready.map(l=>l.detail),['Der Betrieb hat einen Inhaber.','bestellen.mint.example','Über IT-Recht Kanzlei verbunden.',
  'An 5 von 7 Tagen geöffnet.','An. Worker an: 2 von 10. Küchen-Agent: an. Für den Superagenten freigegeben: 3 Bereiche (IT immer).']);
 assert.equal(m.readinessLines({...NEW,items:[{id:'owner',done:false,required:true,state:'expired'}]})[0].detail,'Die Einladung ist abgelaufen. Bitte eine neue senden.');
});

test('model: shop design label of a business, the default for a business without the column', () => {
 assert.equal(m.shopDesignLabel(TENANTS[1]),'Mint');
 assert.equal(m.shopDesignLabel(TENANTS[0]),'Papier');
});

test('model: one audited RPC with the business id; 42501 locks the console', async () => {
 const db=fakeDb({platform_tenant_readiness_v1:{data:NEW,error:null}});
 assert.deepEqual(await m.loadTenantReadiness(db,'b'),{data:NEW,error:null,locked:false});
 assert.deepEqual(db.calls,[['platform_tenant_readiness_v1',{p_tenant_id:'b'}]]);
 const locked=await m.loadTenantReadiness(fakeDb(),'b');
 assert.equal(locked.locked,true);
 assert.match(locked.error,/zweiten Faktor/);
});

test('Betriebe: "Was fehlt" per business opens the checklist with done/total, the Usta line and no fixing', async () => {
 const USTA={tenantId:'b',ustaOn:false,areas:[{area:'sortiment',label:'Sortiment',enabled:false,roles:[]},
  {area:'orders',label:'Bestellungen',enabled:true,roles:[{role:'kitchen',access:'propose'},{role:'cashier',access:'read'}]}]};
 const db=fakeDb({platform_tenants_v1:{data:TENANTS,error:null},platform_tenant_readiness_v1:{data:NEW,error:null},platform_tenant_usta_areas_v1:{data:USTA,error:null}});
 const page=await mountComponent('PlatformConsole.tsx',{view:'platformTenants',db,mfa:{},post:async()=>({ok:false,status:0,payload:{}}),status:ACTIVE,onStatus(){}});
 try{
  const open=page.$('button[aria-label="Was fehlt bei Mint"]');
  assert.equal(open.getAttribute('aria-label'),'Was fehlt bei Mint');
  await page.click(open);
  assert.deepEqual(db.calls,[['platform_tenants_v1',undefined],['platform_tenant_readiness_v1',{p_tenant_id:'b'}],['platform_tenant_usta_areas_v1',{p_tenant_id:'b'}]]);
  assert.equal(text(page.$('.sheet h2')),'Was fehlt: Mint');
  assert.equal(text(page.$('.sheet-subtitle')),'1 von 9 erledigt');
  const items=page.$$('.sheet .checklist-item');
  assert.equal(items.length,9,'nine go-live steps, Usta not among them');
  assert.ok(items[1].classList.contains('done'),'logo done');
  assert.match(text(items[0]),/Inhaber hat die Einladung angenommen.*\(offen\).*noch offen/);
  assert.match(text(items[6]),/Zahlungsart verbunden.*Stripe: nicht verbunden · PayPal: wird verbunden · SumUp: Fehler/);
  assert.match(text(page.$('.platform-readiness-info')),/^Usta: Aus, solange die KI aus ist\./);
  assert.deepEqual(page.$$('.platform-readiness-info').map(text).slice(1),[
   'Usta-Bereiche: Usta aus (alle Bereiche zu). Sortiment aus · Bestellungen an (Küche, Kasse lesend). Schalten nur per SQL auf Wort des Inhabers.',
   'Shop-Design: Mint. Ändern in der Spalte „Shop-Design“.'],'the Usta area switches read-only, no switch in the console');
  assert.equal(page.$$('.sheet input[type="checkbox"], .sheet [role="switch"]').length,0,'nothing to switch');
  assert.equal(page.$$('.sheet .checklist-action').length,0,'no fix actions');
  assert.match(text(page.$('.sheet-foot')),/keine Zugangsdaten/);
  await page.click(page.$$('.sheet-foot button').find(b=>text(b)==='Aktualisieren'));
  assert.equal(db.calls.filter(c=>c[0]==='platform_tenant_readiness_v1').length,2,'refresh reads again');
  await page.click(page.$$('.sheet-foot button').find(b=>text(b)==='Schließen'));
  assert.equal(page.$('.sheet'),null);
 }finally{await page.done()}
});

test('Betriebe: a 42501 from the checklist locks the console again', async () => {
 const statuses=[];
 const db=fakeDb({platform_tenants_v1:{data:TENANTS,error:null}});
 const page=await mountComponent('PlatformConsole.tsx',{view:'platformTenants',db,mfa:{},post:async()=>({ok:false,status:0,payload:{}}),status:ACTIVE,onStatus:s=>statuses.push(s)});
 try{
  await page.click(page.$('button[aria-label="Was fehlt bei Köfteman"]'));
  assert.deepEqual(statuses,[{...ACTIVE,active:false}]);
 }finally{await page.done()}
});
