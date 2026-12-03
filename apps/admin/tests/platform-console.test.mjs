// Platform console (superadmin ship A, src/PlatformConsole.tsx + src/platformModel.ts, migration 202611012341): its own
// area under /plattform with its own sidebar (src/PlatformShell.tsx), the business sidebar without it, only for platform admins, the second-factor gate (TOTP enrol / verify) before the console opens, and the two
// read-only pages (Betriebe, Systemzustand) on the audited platform RPCs. Model as pure functions, the page mounted in
// jsdom with a fake database and a fake supabase.auth.mfa. No browser, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {loadModule} from './load-module.mjs';
import {mountComponent} from './mount-shell.mjs';

const m=await loadModule('../src/platformModel.ts');
const roles=await loadModule('../src/roleModel.ts');
const sidebar=await loadModule('../src/sidebarModel.ts');
const text=el=>el?.textContent.replace(/\s+/g,' ').trim();
const LISTED={listed:true,aal:'aal1',active:false};
const ACTIVE={listed:true,aal:'aal2',active:true};
const TENANTS=[
 {id:'a',name:'Köfteman',slug:'koefteman',domain:'bestellen.koefteman.de',isActive:true,createdAt:'2026-09-12T10:00:00Z',shopTheme:'papier'},
 {id:'b',name:'Mint',slug:'mint',domain:null,isActive:true,createdAt:'2026-11-01T10:00:00Z',shopTheme:'mint'},
 {id:'s',name:'Gesperrt GmbH',slug:'gesperrt',domain:null,isActive:false,createdAt:'2026-10-01T10:00:00Z'},
];
const fresh=new Date(Date.now()-5*60_000).toISOString();
const HEALTH={generatedAt:new Date().toISOString(),thresholds:{jobStaleMinutes:20},
 jobs:{notificationSweeperLastRunAt:fresh,opsAlertsLastRunAt:fresh,opsAlertsLastFinishedAt:fresh,opsAlertsMailFailed:0,lastReconciledAt:null},
 tenants:[{tenantId:'b',name:'Mint',isActive:true,checkoutStuck:0,checkoutNeedsReview:0,paymentAlertsOpen:0,outboxFailed:2,outboxStuck:0,ordersUnacknowledged:1,reconciliationOverdue:0}]};

// Typing into a controlled input: the native value setter (so React's value tracker sees a change) and an input event.
const {act}=createRequire(new URL('../package.json',import.meta.url))('react');
async function type(page,el,value){assert.ok(el,'input to type into');
 await act(async()=>{Object.getOwnPropertyDescriptor(page.win.HTMLInputElement.prototype,'value').set.call(el,value);
  el.dispatchEvent(new page.win.Event('input',{bubbles:true}))});
 await act(()=>new Promise(resolve=>setTimeout(resolve,0)))}
const fakeDb=(answers={})=>{const calls=[];return {calls,rpc(name,args){calls.push([name,args]);const a=answers[name]??{data:null,error:{code:'42501'}};
 return Promise.resolve(typeof a==='function'?a(args):a)}}};
const fakeMfa=({factors=[],enroll,verify}={})=>{const calls=[];return {calls,
 listFactors(){calls.push(['listFactors']);return Promise.resolve({data:{all:factors,totp:factors.filter(f=>f.status==='verified')},error:null})},
 enroll(p){calls.push(['enroll',p]);return Promise.resolve(enroll??{data:{id:'f-new',totp:{qr_code:'data:image/svg+xml;utf-8,<svg/>',secret:'JBSWY3DPEHPK3PXP',uri:'otpauth://totp/x'}},error:null})},
 unenroll(p){calls.push(['unenroll',p]);return Promise.resolve({data:{},error:null})},
 challengeAndVerify(p){calls.push(['challengeAndVerify',p]);return Promise.resolve(verify??{data:{},error:null})}}};

const NAV_LABELS=page=>page.$$('.app-nav .nav-label').map(text);
const GROUP_LABELS=page=>page.$$('.app-nav-group').map(g=>g.getAttribute('aria-label'));

test('the business sidebar has no group "Plattform" for any role; platform pages are not business views', () => {
 assert.ok(!sidebar.NAV_GROUPS.some(g=>g.label==='Plattform'),'no Plattform group among the business groups');
 for(const role of [...roles.ROLES,null]){
  assert.ok(!sidebar.navGroups(roles.viewsForRole(role)).some(g=>g.label==='Plattform'),`${role}: no Plattform group`);
  assert.ok(!roles.viewsForRole(role).some(m.isPlatformView),`${role} gets no platform view by its role`);
 }
 for(const view of m.PLATFORM_VIEWS){
  assert.equal(roles.isView(view),false,`${view} is not a business view (a saved one restores to the start view)`);
  assert.equal(sidebar.navGroupOf(view),'');
 }
});

test('the platform area has its own address: /plattform (Betriebe), /plattform/systemzustand, reload-safe', () => {
 assert.equal(m.PLATFORM_PATH,'/plattform');
 for(const path of ['/plattform','/plattform/','/Plattform','/plattform/systemzustand','/plattform/unbekannt'])assert.ok(m.isPlatformPath(path),path);
 for(const path of ['/','/plattformx','/passwort-neu','/x/plattform'])assert.ok(!m.isPlatformPath(path),path);
 assert.equal(m.platformViewOf('/plattform'),'platformTenants');
 assert.equal(m.platformViewOf('/plattform/'),'platformTenants');
 assert.equal(m.platformViewOf('/plattform/systemzustand/'),'platformHealth');
 assert.equal(m.platformViewOf('/plattform/unbekannt'),'platformTenants');
 for(const view of m.PLATFORM_VIEWS)assert.equal(m.platformViewOf(m.platformPathOf(view)),view);
});

test('access to /plattform: checking until the own state is known, the console for platform admins, refused for everybody else', () => {
 assert.equal(m.platformAccess(m.NOT_LISTED,false),'checking');
 assert.equal(m.platformAccess(LISTED,false),'checking');
 assert.equal(m.platformAccess(m.NOT_LISTED,true),'refused');
 assert.equal(m.platformAccess(LISTED,true),'console','aal1: the console, which asks for the second factor');
 assert.equal(m.platformAccess(ACTIVE,true),'console');
});

test('platform shell: only the console in the sidebar, no business picker, no business nav, no search, no agent; "Zum Betrieb"', async () => {
 const selected=[];let left=0,signedOut=0;
 const page=await mountComponent('PlatformShell.tsx',{mode:'expanded',onToggleSidebar(){},current:'platformTenants',onSelect:v=>selected.push(v),
  userEmail:'inhaber@koefteman.example',onLeave:()=>{left+=1},onSignOut:()=>{signedOut+=1},children:null});
 try{
  assert.deepEqual(GROUP_LABELS(page),['Plattform']);
  assert.deepEqual(NAV_LABELS(page),['Betriebe','Systemzustand','Usta-Testküche']);
  assert.equal(text(page.$('.app-ws .brand-name')),'Plattform-Konsole');
  assert.equal(page.$('button.app-ws'),null,'no business picker');
  assert.equal(page.$('.app-search'),null,'no search over a business');
  assert.equal(page.$('.app-search-icon'),null);
  assert.equal(page.$('.agent-btn'),null,'no agent');
  assert.equal(text(page.$('.app-crumb-group')),'Plattform');
  assert.equal(text(page.$('.app-crumb-page')),'Betriebe');
  for(const label of ['Übersicht','Bestellungen','Sortiment','Einstellungen','Team'])assert.ok(!NAV_LABELS(page).includes(label),`no ${label}`);
  await page.click(page.$$('.nav-item').find(b=>text(b)==='Systemzustand'));
  assert.deepEqual(selected,['platformHealth']);
  await page.click(page.$('.app-user'));
  assert.deepEqual(page.$$('.user-menu .menu-item-label').map(text),['Zum Betrieb','Abmelden']);
  assert.equal(page.$('.user-menu [role="radiogroup"]'),null,'no Darstellung switch: the console is always light');
  assert.match(text(page.$('.app-user')),/Plattform-Admin/);
  await page.click(page.$$('.user-menu .menu-item').find(b=>text(b)==='Zum Betrieb'));
  assert.equal(left,1);
  await page.click(page.$('.app-user'));
  await page.click(page.$$('.user-menu .menu-item').find(b=>text(b)==='Abmelden'));
  await page.click(page.$$('.sheet button').find(b=>text(b)==='Abmelden'));
  assert.equal(signedOut,1);
 }finally{await page.done()}
});

test('business user menu: "Plattform-Konsole" only for platform admins', async () => {
 const {mountShell}=await import('./mount-shell.mjs');
 let opened=0;
 const admin=await mountShell({onOpenPlatform:()=>{opened+=1}});
 try{
  assert.ok(!GROUP_LABELS(admin).includes('Plattform'),'no Plattform group in the business sidebar');
  await admin.click(admin.$('.app-user'));
  await admin.click(admin.$$('.user-menu .menu-item').find(b=>text(b)==='Plattform-Konsole'));
  assert.equal(opened,1);
 }finally{await admin.done()}
 const member=await mountShell();
 try{
  await member.click(member.$('.app-user'));
  assert.ok(!member.$$('.user-menu .menu-item').some(b=>text(b)==='Plattform-Konsole'),'other users never see the way to the console');
 }finally{await member.done()}
});

test('status: only the own state, a failed call means not listed', async () => {
 const db=fakeDb({platform_admin_status_v1:{data:{listed:true,aal:'aal2',active:true},error:null}});
 assert.deepEqual(await m.loadPlatformStatus(db),ACTIVE);
 assert.deepEqual(db.calls,[['platform_admin_status_v1',undefined]]);
 assert.deepEqual(await m.loadPlatformStatus(fakeDb({platform_admin_status_v1:{data:null,error:{code:'PGRST202'}}})),m.NOT_LISTED);
 assert.deepEqual(await m.loadPlatformStatus({rpc(){throw new Error('offline')}}),m.NOT_LISTED);
 assert.deepEqual(await m.loadPlatformStatus(fakeDb({platform_admin_status_v1:{data:{listed:'yes',active:1},error:null}})),m.NOT_LISTED);
});

test('second factor: ready at aal2, verify with a verified TOTP factor, otherwise enrol; codes and errors', () => {
 const verified={id:'f1',factor_type:'totp',status:'verified'};
 const unfinished={id:'f0',factor_type:'totp',status:'unverified'};
 assert.equal(m.mfaStep(ACTIVE,[]),'ready');
 assert.equal(m.mfaStep(LISTED,[verified]),'verify');
 assert.equal(m.mfaStep(LISTED,[unfinished]),'enrol');
 assert.equal(m.mfaStep(LISTED,[{id:'p',factor_type:'phone',status:'verified'}]),'enrol');
 assert.deepEqual(m.unfinishedTotp([verified,unfinished]),[unfinished]);
 assert.equal(m.verifiedTotp([unfinished,verified]),verified);
 assert.ok(m.isTotpCode('123456')&&m.isTotpCode('123 456'));
 assert.ok(!m.isTotpCode('12345')&&!m.isTotpCode('abcdef')&&!m.isTotpCode('1234567'));
 assert.match(m.mfaErrorMessage({code:'mfa_totp_enroll_not_enabled'}),/nicht eingeschaltet.*Betriebsschritt/);
 assert.match(m.mfaErrorMessage({code:'mfa_verification_failed'}),/Code stimmt nicht/);
 assert.match(m.mfaErrorMessage({status:429}),/Zu viele Versuche/);
 assert.match(m.mfaErrorMessage(null),/erneut versuchen/);
});

test('console calls: audited RPCs without caller-chosen source; 42501 locks the console again', async () => {
 const db=fakeDb({platform_tenants_v1:{data:TENANTS,error:null}});
 assert.deepEqual(await m.loadPlatformTenants(db),{data:TENANTS,error:null,locked:false});
 assert.deepEqual(db.calls,[['platform_tenants_v1',undefined]]);
 const locked=await m.loadPlatformHealth(fakeDb());
 assert.equal(locked.locked,true);
 assert.match(locked.error,/zweiten Faktor/);
 const failed=await m.loadPlatformHealth(fakeDb({platform_health_v1:{data:null,error:{code:'XX000'}}}));
 assert.equal(failed.locked,false);
});

test('health: open signals per business and stale job heartbeats', () => {
 assert.deepEqual(m.openSignals(HEALTH.tenants[0]),[['Fehlgeschlagene Bestell-E-Mails (24 Std.)',2],['Nicht angenommene Bestellungen',1]]);
 assert.equal(m.openSignalTotal(HEALTH.tenants[0]),3);
 const rows=m.jobRows(HEALTH);
 assert.deepEqual(rows.map(r=>[r.key,r.stale]),[['sweeper',false],['alerts',false],['reconcile',true]]);
 assert.equal(m.jobRows({...HEALTH,thresholds:{jobStaleMinutes:1}}).find(r=>r.key==='sweeper').stale,true);
 assert.equal(m.formatDateTime(null),'noch nie');
});

test('gate, first time: set up the authenticator app (QR code, key), then the code opens the console', async () => {
 const db=fakeDb({platform_admin_status_v1:{data:ACTIVE,error:null}});
 const mfa=fakeMfa({factors:[{id:'old',factor_type:'totp',status:'unverified'}]});
 const statuses=[];
 const page=await mountComponent('PlatformConsole.tsx',{view:'platformTenants',db,mfa,status:LISTED,onStatus:s=>statuses.push(s)});
 try{
  assert.equal(text(page.$('h1')),'Plattform-Konsole');
  assert.match(text(page.$('.panel-title')),/einrichten/);
  assert.ok(!db.calls.some(([name])=>name==='platform_tenants_v1'),'no console data before the second factor');
  await page.click(page.button('Authenticator-App einrichten'));
  assert.deepEqual(mfa.calls.filter(c=>c[0]!=='listFactors'),[['unenroll',{factorId:'old'}],['enroll',{factorType:'totp',friendlyName:'Köfteman Plattform'}]]);
  assert.equal(page.$('img.platform-qr').getAttribute('alt'),'QR-Code für die Authenticator-App');
  assert.equal(text(page.$('.platform-secret')),'JBSWY3DPEHPK3PXP');
  const input=page.$('input[autocomplete="one-time-code"]');
  await type(page,input,'12');
  await page.click(page.button('Bestätigen'));
  assert.match(text(page.$('.notice')),/sechsstelligen Code/);
  assert.ok(!mfa.calls.some(c=>c[0]==='challengeAndVerify'));
  await type(page,input,'123 456');
  await page.click(page.button('Bestätigen'));
  assert.deepEqual(mfa.calls.at(-1),['challengeAndVerify',{factorId:'f-new',code:'123456'}]);
  assert.deepEqual(statuses,[ACTIVE]);
 }finally{await page.done()}
});

test('gate, later: a verified factor asks only for the code; a wrong code stays locked', async () => {
 const db=fakeDb({platform_admin_status_v1:{data:ACTIVE,error:null}});
 const mfa=fakeMfa({factors:[{id:'f1',factor_type:'totp',status:'verified'}],verify:{data:null,error:{code:'mfa_verification_failed'}}});
 const statuses=[];
 const page=await mountComponent('PlatformConsole.tsx',{view:'platformHealth',db,mfa,status:LISTED,onStatus:s=>statuses.push(s)});
 try{
  assert.match(text(page.$('.panel-title')),/Mit zweitem Faktor bestätigen/);
  assert.equal(page.button('Authenticator-App einrichten'),undefined);
  await type(page,page.$('input[autocomplete="one-time-code"]'),'000000');
  await page.click(page.button('Bestätigen'));
  assert.deepEqual(mfa.calls.at(-1),['challengeAndVerify',{factorId:'f1',code:'000000'}]);
  assert.match(text(page.$('.notice')),/Code stimmt nicht/);
  assert.deepEqual(statuses,[]);
  assert.ok(!mfa.calls.some(c=>c[0]==='enroll'));
 }finally{await page.done()}
});

test('gate: MFA switched off in the Supabase project says it is an ops step', async () => {
 const mfa=fakeMfa({enroll:{data:null,error:{code:'mfa_totp_enroll_not_enabled',message:'MFA enroll is disabled for TOTP'}}});
 const page=await mountComponent('PlatformConsole.tsx',{view:'platformTenants',db:fakeDb(),mfa,status:LISTED,onStatus(){}});
 try{
  await page.click(page.button('Authenticator-App einrichten'));
  assert.match(text(page.$('.notice')),/nicht eingeschaltet/);
  assert.equal(page.$('img.platform-qr'),null);
 }finally{await page.done()}
});

test('Betriebe at aal2: every business with slug, domain and status; search; no business data', async () => {
 const db=fakeDb({platform_tenants_v1:{data:TENANTS,error:null}});
 const page=await mountComponent('PlatformConsole.tsx',{view:'platformTenants',db,mfa:fakeMfa(),status:ACTIVE,onStatus(){}});
 try{
  assert.equal(text(page.$('h1')),'Betriebe');
  assert.deepEqual(db.calls,[['platform_tenants_v1',undefined]]);
  const rows=page.$$('tbody tr').map(text);
  assert.equal(rows.length,3);
  assert.match(rows[0],/Köfteman.*koefteman.*bestellen\.koefteman\.de.*Aktiv/);
  assert.match(rows[1],/Mint.*keine \(nicht live\).*Aktiv/);
  assert.match(rows[2],/Gesperrt GmbH.*Gesperrt/);
  assert.match(text(page.$('.key-figures')),/Betriebe3.*2 aktiv, 1 gesperrt.*Mit Domain1/);
  await type(page,page.$('input[type="search"]'),'mint');
  assert.deepEqual(page.$$('tbody tr').map(r=>text(r.querySelector('.strong'))),['Mint']);
  assert.equal(text(page.$('.tbl-foot')),'1 von 3 Betrieben');
 }finally{await page.done()}
});

test('Systemzustand at aal2: jobs and businesses with open points; a 42501 locks the console again', async () => {
 const db=fakeDb({platform_health_v1:{data:HEALTH,error:null}});
 const page=await mountComponent('PlatformConsole.tsx',{view:'platformHealth',db,mfa:fakeMfa(),status:ACTIVE,onStatus(){}});
 try{
  assert.equal(text(page.$('h1')),'Systemzustand');
  assert.deepEqual(db.calls,[['platform_health_v1',undefined]]);
  assert.match(text(page.$('.panel')),/Bestell-E-Mails \(Sweeper\).*Läuft.*Zahlungsabgleich.*noch nie.*Überfällig/);
  assert.match(text(page.$('tbody tr')),/Mint.*Fehlgeschlagene Bestell-E-Mails \(24 Std\.\): 2.*Nicht angenommene Bestellungen: 1.*3/);
 }finally{await page.done()}
 const statuses=[];
 const locked=await mountComponent('PlatformConsole.tsx',{view:'platformHealth',db:fakeDb(),mfa:fakeMfa(),status:ACTIVE,onStatus:s=>statuses.push(s)});
 try{assert.deepEqual(statuses,[{...ACTIVE,active:false}])}finally{await locked.done()}
});

test('shop design: presets from code only, unknown or missing values show papier; the call is audited by the RPC', async () => {
 assert.deepEqual(m.SHOP_THEMES.map(t=>t.value),['papier','mint']);
 assert.equal(m.shopThemeOf(TENANTS[1]),'mint');
 assert.equal(m.shopThemeOf(TENANTS[2]),'papier');
 assert.equal(m.shopThemeOf({...TENANTS[0],shopTheme:'neon'}),'papier');
 const db=fakeDb({platform_set_tenant_shop_theme_v1:{data:{id:'a',shopTheme:'mint'},error:null}});
 assert.deepEqual(await m.setTenantShopTheme(db,'a','mint'),{data:{id:'a',shopTheme:'mint'},error:null,locked:false});
 assert.deepEqual(db.calls,[['platform_set_tenant_shop_theme_v1',{p_tenant_id:'a',p_theme:'mint'}]]);
 const locked=await m.setTenantShopTheme(fakeDb(),'a','mint');
 assert.equal(locked.locked,true);
 const failed=await m.setTenantShopTheme(fakeDb({platform_set_tenant_shop_theme_v1:{data:null,error:{code:'22023'}}}),'a','mint');
 assert.deepEqual([failed.locked,failed.error],[false,'Das Shop-Design konnte nicht gespeichert werden. Bitte erneut versuchen.']);
});

test('Betriebe: Shop-Design per business is a draft until Speichern; one RPC then, the saved value shows; 42501 locks the console again', async () => {
 const db=fakeDb({platform_tenants_v1:{data:TENANTS,error:null},platform_set_tenant_shop_theme_v1:args=>({data:{id:args.p_tenant_id,shopTheme:args.p_theme},error:null})});
 const page=await mountComponent('PlatformConsole.tsx',{view:'platformTenants',db,mfa:fakeMfa(),status:ACTIVE,onStatus(){}});
 const writes=()=>db.calls.filter(c=>c[0]==='platform_set_tenant_shop_theme_v1');
 const row=i=>page.$$('tbody tr')[i];
 const save=i=>row(i).querySelector('button.btn');
 try{
  const checked=()=>page.$$('tbody tr').map(r=>text(r.querySelector('[role="radio"][aria-checked="true"]')));
  assert.deepEqual(checked(),['Papier','Mint','Papier']);
  assert.equal(row(0).querySelector('[role="radiogroup"]').getAttribute('aria-label'),'Shop-Design von Köfteman');
  assert.deepEqual([0,1,2].map(i=>[text(save(i)),save(i).disabled]),[['Speichern',true],['Speichern',true],['Speichern',true]]);
  await page.click(row(0).querySelector('[data-value="mint"]'));
  assert.deepEqual(checked(),['Mint','Mint','Papier']);
  assert.equal(save(0).disabled,false);
  await page.key({key:'ArrowRight'},row(0).querySelector('[data-value="mint"]'));
  assert.deepEqual(checked(),['Papier','Mint','Papier']);
  assert.equal(save(0).disabled,true,'draft back at the saved value');
  await page.key({key:'ArrowRight'},row(0).querySelector('[data-value="papier"]'));
  assert.deepEqual(checked(),['Mint','Mint','Papier']);
  assert.equal(writes().length,0,'choosing wrote the shop design');
  assert.equal(page.$('.tbl-banner'),null);
  await page.click(save(0));
  assert.deepEqual(writes(),[['platform_set_tenant_shop_theme_v1',{p_tenant_id:'a',p_theme:'mint'}]]);
  assert.deepEqual(checked(),['Mint','Mint','Papier']);
  assert.equal(save(0).disabled,true);
  assert.match(text(page.$('.tbl-banner')),/Shop-Design von Köfteman: Mint/);
 }finally{await page.done()}
 const statuses=[];
 const lockDb=fakeDb({platform_tenants_v1:{data:TENANTS,error:null}});
 const locked=await mountComponent('PlatformConsole.tsx',{view:'platformTenants',db:lockDb,mfa:fakeMfa(),status:ACTIVE,onStatus:s=>statuses.push(s)});
 try{
  await locked.click(locked.$$('tbody tr')[2].querySelector('[data-value="mint"]'));
  assert.deepEqual(statuses,[]);
  await locked.click(locked.$$('tbody tr')[2].querySelector('button.btn'));
  assert.deepEqual(statuses,[{...ACTIVE,active:false}]);
 }finally{await locked.done()}
});
