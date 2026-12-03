// Admin forms (UX report P0): the sign-in, invitation and forgotten-password fields are wired to their labels, and the
// Benachrichtigungen page (UX v2): the Absender tab saves on its own button, the customer-mail editor saves one template
// with labelled fields, placeholder chips and a live preview.
// v2 page patterns: Team (members table, "Einladen" dialog), Rechtstexte (source as radio cards, a manual text in the
// right panel) and Integrationen (grouped cards, detail page with a way back in the page head).
// Einstellungen -> Werbetexte: the hashtag field, its check and "Standard verwenden" (tenants.ad_hashtags).
// Admin access only by invitation: the login has no self sign-up, the no-restaurant and used-link pages point to the invitation.
// Rendered with react-dom/server or jsdom; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';

const require=createRequire(new URL('../package.json',import.meta.url));
const src=name=>readFileSync(new URL(`../src/${name}`,import.meta.url),'utf8');
const dir=mkdtempSync(join(tmpdir(),'admin-form-labels-'));
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}));
const integrationsRoot=new URL('../../../packages/integrations/',import.meta.url);
const integrations=JSON.parse(readFileSync(new URL('package.json',integrationsRoot),'utf8')).exports;
const transpile=source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
 .replace(/from ["'](?:\.\.\/)+supabase\/functions\/_shared\/customer-mail["']/g,()=>`from '${pathToFileURL(join(dir,'customerMailShared.mjs')).href}'`)
 .replace(/from ["'](\.\.?\/[A-Za-z/]+)["']/g,"from '$1.mjs'")
 .replace(/from ["']@koefteman\/database\/password-recovery["']/g,"from './passwordRecoveryShared.mjs'")
 .replace(/from ["']@koefteman\/database\/auth-errors["']/g,"from './authErrorsShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/vat["']/g,"from './ordersVatShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/([a-z-]+)["']/g,"from './orders/$1.mjs'")
 .replace(/from ["']@koefteman\/branding\/icons["']/g,"from './brandingIcons.mjs'")
 .replace(/from ["']@koefteman\/database\/product-labels["']/g,"from './productLabelsShared.mjs'")
 .replace(/from ["']@koefteman\/documents\/language["']/g,"from './documentsLanguage.mjs'")
 .replace(/from ["']@koefteman\/integrations\/([a-z-]+)["']/g,(_,name)=>`from './${integrations[`./${name}`].replace(/^\.\/src\/|\.ts$/g,'')}.mjs'`)
 .replace(/from ["']lucide-react["']/g,`from '${pathToFileURL(require.resolve('lucide-react')).href}'`)
 .replace(/from ["']react\/jsx-runtime["']/g,`from '${pathToFileURL(require.resolve('react/jsx-runtime')).href}'`)
 .replace(/from ["']react-dom["']/g,`from '${pathToFileURL(require.resolve('react-dom')).href}'`)
 .replace(/from ["']react["']/g,`from '${pathToFileURL(require.resolve('react')).href}'`);
for(const file of readdirSync(new URL('../src/',import.meta.url),{recursive:true}).filter(f=>/\.tsx?$/.test(f)&&!['main.tsx','worker.ts'].includes(f))){
 mkdirSync(dirname(join(dir,file)),{recursive:true});writeFileSync(join(dir,file.replace(/\.tsx?$/,'.mjs')),transpile(src(file)));
}
writeFileSync(join(dir,'customerMailShared.mjs'),transpile(readFileSync(new URL('../../../supabase/functions/_shared/customer-mail.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'passwordRecoveryShared.mjs'),transpile(readFileSync(new URL('../../../packages/database/src/passwordRecovery.ts',import.meta.url),'utf8')));
for(const path of Object.values(integrations))writeFileSync(join(dir,path.replace(/^\.\/src\//,'').replace(/\.ts$/,'.mjs')),transpile(readFileSync(new URL(path,integrationsRoot),'utf8')));
writeFileSync(join(dir,'documentsLanguage.mjs'),transpile(readFileSync(new URL('../../../packages/documents/src/language.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'productLabelsShared.mjs'),transpile(readFileSync(new URL('../../../packages/database/src/productLabels.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'authErrorsShared.mjs'),transpile(readFileSync(new URL('../../../packages/database/src/authErrors.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersVatShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/vat.ts',import.meta.url),'utf8')));
mkdirSync(join(dir,'orders'),{recursive:true});
for(const name of ['menus','options','receipt','vat','coming-soon'])writeFileSync(join(dir,'orders',`${name}.mjs`),transpile(readFileSync(new URL(`../../../packages/orders/src/${name}.ts`,import.meta.url),'utf8')));
writeFileSync(join(dir,'brandingIcons.mjs'),transpile(readFileSync(new URL('../../../packages/branding/src/icons.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'platformIcons.mjs'),transpile(readFileSync(new URL('../../../packages/branding/src/platformIcons.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'main.mjs'),"export const supabase=new Proxy({},{get:(_,key)=>globalThis.__formLabelsSupabase?.[key]??(key==='auth'?{}:undefined)});export let initialRecovery=null;export function setRecovery(value){initialRecovery=value}");
const load=name=>import(pathToFileURL(join(dir,name)).href);
const {ForgotPasswordForm,PasswordRecoveryPage}=await load('PasswordRecovery.mjs');
const {default:App}=await load('App.mjs');
const {default:InvitationAccept}=await load('InvitationAccept.mjs');
const {default:NotificationsPage}=await load('NotificationsPage.mjs');
const {default:TeamSettings}=await load('TeamSettings.mjs');
const {default:LegalSettings}=await load('LegalSettings.mjs');
const {default:Integrations}=await load('Integrations.mjs');
const {default:AdHashtagSettings}=await load('AdHashtagSettings.mjs');
const {createElement:h}=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const {JSDOM}=require('jsdom');
const noop=()=>{};
const auth={};

function docOf(html){return new JSDOM(`<!doctype html><body>${html}</body>`).window.document}
function assertLabelFor(root,id,labelText){
 const control=root.querySelector(`#${id}`);
 assert.ok(control,`#${id}`);
 assert.match(control.tagName,/^(INPUT|TEXTAREA|SELECT)$/);
 const byFor=root.querySelector(`label[for="${id}"]`);
 if(byFor){assert.equal(byFor.textContent.trim(),labelText);return}
 const wrap=control.closest('label');
 assert.ok(wrap,`#${id} has no label`);
 assert.match(wrap.textContent,new RegExp(labelText));
}

test('forgotten password: every label belongs to its field',()=>{
 const forgot=docOf(renderToStaticMarkup(h(ForgotPasswordForm,{auth,initialEmail:'owner@example.de',backLabel:'Zurück zur Anmeldung',onBack:noop})));
 assertLabelFor(forgot,'forgot-email','E-Mail');
 const recovery=docOf(renderToStaticMarkup(h(PasswordRecoveryPage,{auth,recovery:{kind:'session'},onDone:noop,onClose:noop})));
 assertLabelFor(recovery,'recovery-password','Neues Passwort');
 assertLabelFor(recovery,'recovery-repeat','Passwort wiederholen');
});

test('admin login: every label belongs to its field',()=>{
 const storage={getItem:()=>null,setItem:noop,removeItem:noop};
 Object.assign(globalThis,{localStorage:storage,sessionStorage:storage,history:{replaceState:noop},location:{hash:'',pathname:'/',search:''},document:{title:'Admin'},__formLabelsSupabase:{auth:{}}});
 const login=docOf(renderToStaticMarkup(h(App)));
 assert.match(login.querySelector('h1')?.textContent??'',/Willkommen zurück/);
 assertLabelFor(login,'admin-auth-email','E-Mail');
 assertLabelFor(login,'admin-auth-password','Passwort');
});

async function mount(element,supabase){
 const win=new JSDOM('<!doctype html><body></body>',{url:'https://admin.koefteman.example/',pretendToBeVisual:true}).window;
 win.matchMedia=()=>({matches:true,addEventListener(){},removeEventListener(){}});
 const keys=['window','document','localStorage','sessionStorage','navigator','HTMLElement','Node','IS_REACT_ACT_ENVIRONMENT','__formLabelsSupabase'];
 const saved=Object.fromEntries(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of keys)Object.defineProperty(globalThis,key,{value:key==='IS_REACT_ACT_ENVIRONMENT'?true:key==='__formLabelsSupabase'?supabase:win[key],configurable:true,writable:true});
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const container=win.document.createElement('div');win.document.body.appendChild(container);
 const root=createRoot(container);
 const settle=()=>act(()=>new Promise(resolve=>setTimeout(resolve,0)));
 await act(async()=>{root.render(element)});await settle();
 const button=text=>[...container.querySelectorAll('button')].find(b=>b.textContent.trim()===text);
 return {button,container,win,async click(el){assert.ok(el,'element to click');await act(async()=>{el.click()});await settle()},
  async done(){await act(async()=>root.unmount());for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()}};
}

test('invitation: every label belongs to its field',async()=>{
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async()=>new Response(JSON.stringify({
  status:'pending',email:'cook@example.de',role:'kitchen',tenantName:'Köfteman',expiresAt:'2026-12-01T00:00:00Z',
 }),{status:200,headers:{'content-type':'application/json'}});
 const page=await mount(h(InvitationAccept,{token:'a'.repeat(64),userEmail:null,onAccepted:noop,onClose:noop}),{auth:{}});
 try{
  assert.match(page.container.textContent,/Einladung von Köfteman/);
  assertLabelFor(page.container,'invite-email','E-Mail');
  assertLabelFor(page.container,'invite-password','Passwort festlegen');
  assertLabelFor(page.container,'invite-repeat','Passwort wiederholen');
 }finally{globalThis.fetch=originalFetch;await page.done()}
});

const NT_TENANT='aaaaaaaa-0000-4000-8000-0000000000n1';
const KEYS=['order_paid','order_placed','delivered','order_confirmed','preparation_started','order_ready_pickup','order_ready_delivery','delivery_started'];
const tpl=key=>({key,mandatory:key==='order_placed'||key==='order_paid',enabled:true,subject:null,body:null,defaultSubject:`Betreff ${key} {{order_number}}`,
 defaultBody:`Hallo {{customer_name}},\n\nText ${key}.\n\nViele Grüße\n{{brand_name}}`,accent:null,showSummary:null,defaultShowSummary:key==='order_placed'||key==='order_paid',updatedAt:null});
function notificationsDb(calls){
 const settings={senderName:'Köfteman',senderEmail:'mail@example.de',replyToEmail:'',brandName:'Köfteman',restaurantEmail:'',timezone:'Europe/Berlin',templates:[],domainStatus:'verified',emailDomain:'example.de'};
 return {
  async rpc(name,args){
   calls.push({name,args});
   if(name==='get_customer_mail_templates_v1')return {data:{business:{name:'Köfteman',brandName:'Köfteman',currency:'EUR',timezone:'Europe/Berlin',phone:null,email:null,address:'Musterstr. 1',logoUrl:null},templates:KEYS.map(tpl)},error:null};
   if(name==='set_customer_mail_template_v1')return {data:{...tpl(args.p_key),...(args.p_template.subject?{subject:args.p_template.subject}:{}),...('enabled' in args.p_template?{enabled:args.p_template.enabled}:{})},error:null};
   if(name==='get_tenant_notification_settings_v1')return {data:settings,error:null};
   if(name==='set_tenant_notification_settings_v1')return {data:settings,error:null};
   if(name==='list_order_notifications_v1')return {data:[],error:null};
   if(name==='get_order_notification_sweeper_status_v1')return {data:{active:true,lastRunAt:null},error:null};
   if(name==='get_tenant_alert_settings_v1')return {data:null,error:{code:'42501',message:'denied'}};
   return {data:null,error:null};
  },
  auth:{async getSession(){return {data:{session:null}}}},
 };
}
const tabNamed=(page,label)=>[...page.container.querySelectorAll('[role="tab"]')].find(t=>t.textContent.trim().startsWith(label));

test('Benachrichtigungen: tabs as in v2; Absender saves on its own button and shows the result there',async()=>{
 const calls=[];
 const page=await mount(h(NotificationsPage,{tenantId:NT_TENANT}),notificationsDb(calls));
 try{
  assert.deepEqual([...page.container.querySelectorAll('[role="tab"]')].map(t=>t.textContent.trim()),['E-Mails an Kunden','Absender','Versandprotokoll','Betriebsalarme']);
  await page.click(tabNamed(page,'Absender'));
  const absender=page.container.querySelector('section.panel');
  assert.equal(absender?.querySelector('h2')?.textContent,'Absender');
  for(const label of ['Absendername','Absenderadresse','Antwortadresse (optional)','Markenname in den E-Mails']){
   const l=[...absender.querySelectorAll('label')].find(x=>x.textContent===label);assert.ok(l,label);assert.ok(absender.contains(absender.ownerDocument.getElementById(l.htmlFor)),`${label} wired`);
  }
  await page.click(page.button('Absender speichern'));
  const saved=calls.find(c=>c.name==='set_tenant_notification_settings_v1');
  assert.ok(saved&&saved.args.p_tenant_id===NT_TENANT&&saved.args.p_channel==='admin_ui');
  assert.ok(!('templates' in saved.args.p_settings),'the sender tab never rewrites the templates');
  assert.match(absender.textContent,/Absender gespeichert\./);
 }finally{await page.done()}
});

test('Benachrichtigungen: Bewertung & Social Media under Absender saves only its four links; non-https is refused',async()=>{
 const calls=[];
 const db=notificationsDb(calls),rpc=db.rpc;
 db.rpc=async(name,args)=>name==='get_tenant_notification_settings_v1'
  ?(calls.push({name,args}),{data:{senderName:'Köfteman',timezone:'Europe/Berlin',templates:[],googleReviewUrl:'https://g.page/r/abc/review',googleProfileUrl:null,instagramUrl:null,tiktokUrl:null},error:null})
  :rpc(name,args);
 const page=await mount(h(NotificationsPage,{tenantId:NT_TENANT}),db);
 const {act}=require('react');
 try{
  await page.click(tabNamed(page,'Absender'));
  const panel=[...page.container.querySelectorAll('section.panel')].find(s=>s.querySelector('h2')?.textContent==='Bewertung & Social Media');
  assert.ok(panel,'panel under Absender');
  assert.match(panel.textContent,/„Geliefert“ und „Abholbereit“/);
  const input=label=>{const l=[...panel.querySelectorAll('label')].find(x=>x.textContent===label);assert.ok(l,label);const el=panel.ownerDocument.getElementById(l.htmlFor);assert.ok(panel.contains(el),`${label} wired`);return el};
  for(const label of ['Google-Bewertungslink','Google-Profil','Instagram','TikTok'])assert.equal(input(label).type,'url');
  assert.equal(input('Google-Bewertungslink').value,'https://g.page/r/abc/review','loaded from the settings');
  const type=async(el,value)=>{const setter=Object.getOwnPropertyDescriptor(page.win.HTMLInputElement.prototype,'value').set;
   await act(async()=>{setter.call(el,value);el.dispatchEvent(new page.win.Event('input',{bubbles:true}))})};
  await type(input('Instagram'),'instagram.com/koefteman');
  assert.match(panel.querySelector('[role="alert"]')?.textContent??'',/https:\/\//);
  assert.equal(page.button('Links speichern').disabled,true,'invalid link cannot be saved');
  await type(input('Instagram'),' https://www.instagram.com/koefteman/ ');
  await type(input('Google-Bewertungslink'),'');
  await page.click(page.button('Links speichern'));
  const saved=calls.filter(c=>c.name==='set_tenant_notification_settings_v1').at(-1);
  assert.deepEqual(saved.args,{p_tenant_id:NT_TENANT,p_channel:'admin_ui',p_settings:{googleReviewUrl:null,googleProfileUrl:null,instagramUrl:'https://www.instagram.com/koefteman/',tiktokUrl:null}});
  assert.match(panel.textContent,/Links gespeichert\./);
 }finally{await page.done()}
});

test('Benachrichtigungen: E-Mails an Kunden in v2 order, mandatory always on, editor with chips and preview',async()=>{
 const calls=[];
 const page=await mount(h(NotificationsPage,{tenantId:NT_TENANT}),notificationsDb(calls));
 try{
  const rows=[...page.container.querySelectorAll('.mail-list .list-row')];
  assert.deepEqual(rows.map(r=>r.querySelector('.list-row-title').textContent),['Bestellung eingegangen (Barzahlung)','Bestellung eingegangen (online bezahlt)','Bestellung angenommen','Zubereitung gestartet','Abholbereit','Fertig für die Lieferung','Unterwegs','Geliefert']);
  assert.deepEqual(rows.map(r=>r.querySelector('.list-row-meta').textContent.split(' · ')[1]),['Pflicht','Pflicht','optional','optional','optional','optional','optional','optional']);
  for(const r of rows.slice(0,2)){assert.equal(r.querySelector('.badge')?.textContent,'immer');assert.ok(!r.querySelector('input[role="switch"]'),'no switch on a mandatory mail')}
  for(const r of rows.slice(2))assert.ok(r.querySelector('input[role="switch"]'));
  await page.click(rows[2].querySelector('input[role="switch"]'));
  assert.deepEqual(calls.find(c=>c.name==='set_customer_mail_template_v1')?.args,{p_tenant_id:NT_TENANT,p_key:'order_confirmed',p_template:{enabled:false},p_channel:'admin_ui'});
  const editor=page.container.querySelector('.mail-editor');
  assert.equal(editor.querySelector('h2').textContent,'Bestellung angenommen');
  const label=text=>[...editor.querySelectorAll('label')].find(l=>l.textContent===text);
  const subject=editor.ownerDocument.getElementById(label('Betreff').htmlFor);
  const body=editor.ownerDocument.getElementById(label('Text').htmlFor);
  assert.equal(subject.value,'Betreff order_confirmed {{order_number}}');
  assert.deepEqual([...editor.querySelectorAll('.mail-chip')].slice(0,4).map(b=>b.textContent),['{{vorname}}','{{bestellnummer}}','{{uhrzeit}}','{{betrieb}}']);
  const frame=editor.querySelector('iframe.mail-preview-frame');
  assert.equal(frame.getAttribute('sandbox'),'','preview without scripts');
  assert.match(frame.getAttribute('srcdoc'),/Betreff order_confirmed 48236/,'preview with the sample order');
  assert.match(frame.getAttribute('srcdoc'),/KÖFTEMAN/,'wordmark');
  assert.equal(page.button('Speichern').disabled,true,'nothing to save yet');
  await page.click(editor.querySelectorAll('.mail-chip')[0]);
  assert.match(body.value,/\{\{vorname\}\}$/,'chip inserted into the text');
  await page.click(page.button('Speichern'));
  const save=calls.filter(c=>c.name==='set_customer_mail_template_v1').at(-1);
  assert.equal(save.args.p_key,'order_confirmed');
  assert.deepEqual(Object.keys(save.args.p_template).sort(),['accent','body','showSummary','subject']);
  assert.equal(save.args.p_template.subject,null,'unchanged subject stays the platform default');
  assert.match(save.args.p_template.body,/\{\{vorname\}\}$/);
  assert.ok(!page.container.querySelector('.mail-agent, .agent-prompt'),'no mail-design agent on the page (owner scope cut 01.11.2026)');
 }finally{await page.done()}
});

// A data client for the v2 page tests: rpc answers by name, from() chains answer with no rows.
function pageDb(answers){
 const calls=[];
 const chain={select:()=>chain,eq:()=>chain,order:()=>chain,limit:()=>Promise.resolve({data:[],error:null}),then:(ok,ko)=>Promise.resolve({data:[],error:null}).then(ok,ko)};
 return {calls,from:()=>chain,auth:{getSession:async()=>({data:{session:null}})},
  async rpc(name,args){calls.push({name,args});const a=answers[name];return a?a(args):{data:null,error:{code:'42501',message:'denied'}}}};
}

test('Team (v2): page head with "Einladen", members as a table, the invitation dialog with labelled e-mail and role cards',async()=>{
 const TENANT='aaaaaaaa-0000-4000-8000-0000000000t1';
 const db=pageDb({
  list_tenant_members_v1:()=>({data:[{userId:'u1',email:'deniz.kaya@example.de',role:'owner',createdAt:'2026-10-01T10:00:00Z',isSelf:true},
   {userId:'u2',email:'kueche@example.de',role:'kitchen',createdAt:'2026-10-19T10:00:00Z',isSelf:false}],error:null}),
  list_tenant_invitations_v1:()=>({data:[],error:null}),
 });
 const page=await mount(h(TeamSettings,{tenantId:TENANT,role:'owner',readOnly:false}),db);
 try{
  assert.equal(page.container.querySelector('.page-header h1')?.textContent,'Team');
  const rows=[...page.container.querySelectorAll('table.tbl tbody tr')];
  assert.equal(rows.length,2);
  assert.match(rows[0].textContent,/deniz\.kaya@example\.de.*du/);
  assert.equal(rows[1].querySelector('select')?.getAttribute('aria-label'),'Rolle von kueche@example.de');
  assert.ok(rows[1].querySelector('button[aria-label="kueche@example.de entfernen"]'),'remove sits in the row actions');
  assert.equal(page.container.querySelector('.tbl-foot')?.textContent,'2 Mitglieder');
  await page.click(page.container.querySelector('.page-header-actions button'));
  const dialog=page.win.document.querySelector('[role="dialog"]');
  assert.ok(dialog,'Einladen opens the dialog');
  assert.equal(dialog.querySelector('h2')?.textContent,'Teammitglied einladen');
  const email=dialog.querySelector('input[type="email"]');
  assertLabelFor(dialog,email.id,'E-Mail');
  const cards=[...dialog.querySelectorAll('.radio-card')];
  assert.deepEqual(cards.map(c=>c.querySelector('b').textContent),['Inhaber','Admin','Service','Kasse','Küche','Fahrer','Verkäufer (nur lesen)']);
  assert.ok(cards[3].querySelector('input').checked,'Kasse is the preset role (a new employee, docs/PERSONALBOGEN.md)');
  assert.ok(!cards[4].querySelector('input').checked,'Küche is no longer preset');
  const submit=[...dialog.querySelectorAll('button')].find(b=>b.type==='submit'&&b.textContent.includes('Einladung senden'));
  assert.ok(submit);
  const {act}=require('react');
  const setter=Object.getOwnPropertyDescriptor(page.win.HTMLInputElement.prototype,'value').set;
  await act(async()=>{setter.call(email,'neu@example.de');email.dispatchEvent(new page.win.Event('input',{bubbles:true}))});
  await page.click(submit);
  assert.equal(dialog.querySelector('.sheet-error')?.textContent,'Bitte melde dich erneut an.','a refused invitation shows in the dialog');
  assert.equal(page.container.querySelector('.team-result'),null,'and not a second time under the open invitations');
 }finally{await page.done()}
});

test('Rechtstexte (v2): go-live notice, texts of the source, the source as radio cards, a manual text edits in the right panel',async()=>{
 const TENANT='aaaaaaaa-0000-4000-8000-0000000000l1';
 const db=pageDb({get_tenant_legal_settings_v1:()=>({data:{provider:'manual',itrk:{paired:false},goLiveReady:false,missing:['datenschutz','agb','widerruf'],
  texts:[{type:'impressum',source:'manual',title:'Impressum',receivedAt:'2026-10-19T10:00:00Z',characters:2140}]},error:null})});
 const page=await mount(h(LegalSettings,{tenantId:TENANT}),db);
 try{
  assert.equal(page.container.querySelector('.page-header h1')?.textContent,'Rechtstexte');
  assert.match(page.container.querySelector('.notice-danger')?.textContent??'',/Go-live nicht erlaubt\./);
  const rows=[...page.container.querySelectorAll('.list-row')];
  assert.deepEqual(rows.map(r=>r.querySelector('.list-row-title').textContent),['Impressum','Datenschutzerklärung','AGB','Widerrufsbelehrung']);
  assert.deepEqual(rows.map(r=>r.querySelector('.badge').textContent),['Vorhanden','Fehlt','Fehlt','Fehlt']);
  const radios=[...page.container.querySelectorAll('.radio-card input[type="radio"]')];
  assert.deepEqual(radios.map(r=>r.value),['itrk','manual','none']);
  assert.equal(radios.find(r=>r.checked)?.value,'manual');
  await page.click([...rows[0].querySelectorAll('button')].find(b=>b.textContent==='Bearbeiten'));
  const panel=page.win.document.querySelector('.sheet-right');
  assert.ok(panel,'the text opens in the right panel');
  assert.equal(panel.querySelector('h2')?.textContent,'Impressum');
  assertLabelFor(panel,panel.querySelector('input').id,'Titel');
  assertLabelFor(panel,panel.querySelector('textarea').id,'Text');
  assert.ok([...panel.querySelectorAll('button')].some(b=>b.textContent==='Entfernen'),'a stored text can be removed');
 }finally{await page.done()}
});

test('Integrationen (v2): cards in two groups, a card opens its page whose head leads back to the cards',async()=>{
 const TENANT='aaaaaaaa-0000-4000-8000-0000000000i1';
 const db=pageDb({list_tenant_printers_v1:()=>({data:null,error:null})});
 const {useState}=require('react');
 function Page(){const[open,setOpen]=useState(null);return h(Integrations,{tenantId:TENANT,readOnly:false,open,onOpen:setOpen,stripeStatus:'Verbunden',paypalStatus:'Nicht verbunden',
  onPaypalStatus:noop,hellocash:null,onHellocash:noop,sumup:null,onSumup:noop,lexwareStatus:'Nicht verbunden',onOpenDocuments:noop,paypalReturn:false,onPaypalReturnDone:noop})}
 const page=await mount(h(Page),db);
 try{
  assert.equal(page.container.querySelector('.page-header h1')?.textContent,'Integrationen');
  assert.deepEqual([...page.container.querySelectorAll('.section-head h2')].map(x=>x.textContent),['Betrieb und Zahlung','Werbe-Tracking']);
  const cards=[...page.container.querySelectorAll('.integration-card')];
  assert.deepEqual(cards.map(c=>c.querySelector('.integration-name').textContent).slice(0,6),['Stripe','PayPal','HelloCash','SumUp Solo','Drucker','Lexware Office']);
  assert.equal(cards[0].querySelector('.badge')?.textContent,'Verbunden');
  assert.equal(cards[0].getAttribute('aria-label'),null,'the card is announced by its visible content');
  assert.equal(cards[0].querySelector('.sr-only')?.textContent,'Bearbeiten');
  assert.equal(cards[1].querySelector('.sr-only')?.textContent,'Einrichten');
  await page.click(cards[0]);
  assert.equal(page.container.querySelector('.page-header h1')?.textContent,'Stripe');
  const back=page.container.querySelector('.page-header-back');
  assert.equal(back?.textContent,'Integrationen');
  await page.click(back);
  assert.equal(page.container.querySelector('.page-header h1')?.textContent,'Integrationen');
 }finally{await page.done()}
});

// The tenant row as PostgREST answers it: select name,ad_hashtags; update ad_hashtags ... select.
function hashtagDb(calls,row){
 return {from(table){
  const q={table,update:undefined};
  const chain={select(){return chain},update(v){q.update=v;return chain},eq(){return chain},
   async maybeSingle(){calls.push(q);if(q.update)Object.assign(row,q.update);return {data:{...row},error:null}}};
  return chain;
 }};
}
test('Werbetexte: the labelled hashtag field shows the stored list, refuses an invalid tag, saves the parsed list and returns to the default',async()=>{
 const calls=[],row={name:'Köfteman',ad_hashtags:['#köfteman','#köfte','#menü','#badnauheim']};
 const page=await mount(h(AdHashtagSettings,{tenantId:'t-1'}),hashtagDb(calls,row));
 const {act}=require('react');
 try{
  const field=page.container.querySelector('textarea');
  assertLabelFor(page.container,field.id,'Hashtags');
  assert.equal(field.value,'#köfteman #köfte #menü #badnauheim');
  assert.match(page.container.textContent,/Standard: #köfteman\./);
  const type=async value=>{const setter=Object.getOwnPropertyDescriptor(page.win.HTMLTextAreaElement.prototype,'value').set;
   await act(async()=>{setter.call(field,value);field.dispatchEvent(new page.win.Event('input',{bubbles:true}))})};
  await type('#köfte #bad-nauheim');
  assert.match(page.container.querySelector('[role="alert"]')?.textContent??'',/„#bad-nauheim“ ist kein gültiger Hashtag/);
  assert.equal(page.button('Hashtags speichern').disabled,true);
  await type('köfte, #Grill\n#köfte');
  await page.click(page.button('Hashtags speichern'));
  assert.deepEqual(calls.at(-1).update,{ad_hashtags:['#köfte','#Grill']});
  assert.equal(field.value,'#köfte #Grill');
  assert.match(page.container.textContent,/Hashtags gespeichert\./);
  await page.click(page.button('Standard verwenden'));
  assert.deepEqual(calls.at(-1).update,{ad_hashtags:null});
  assert.equal(field.value,'#köfteman');
  assert.equal(page.button('Standard verwenden'),undefined,'"Standard verwenden" while the default is in use');
 }finally{await page.done()}
});

// Admin access only by invitation: no self sign-up on the login (an invitee registering again or creating an account
// outside their invitation), and the pages an invitee lands on point to the invitation link.
function authStub(calls,user=null){
 return {calls,
  getUser:async()=>({data:{user}}),getSession:async()=>({data:{session:user?{user}:null}}),
  onAuthStateChange:()=>({data:{subscription:{unsubscribe:noop}}}),
  signInWithPassword:async args=>{calls.push(['signInWithPassword',args]);return {error:null}},
  signUp:async args=>{calls.push(['signUp',args]);return {data:{},error:null}},
 };
}
// App reads the page globals directly (location, history, window listeners).
function appGlobals(){
 const storage={getItem:()=>null,setItem:noop,removeItem:noop};
 const values={location:{hash:'',pathname:'/',search:'',origin:'https://admin.koefteman.example'},history:{replaceState:noop,pushState:noop},addEventListener:noop,removeEventListener:noop,localStorage:storage,sessionStorage:storage};
 const saved=Object.fromEntries(Object.keys(values).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const [key,value] of Object.entries(values))Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
 return ()=>{for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}};
}
// PostgREST stand-in: every query is chainable and answers with no rows.
function emptyQuery(){const q=new Proxy(()=>{},{get:(_,key)=>key==='then'?(ok,ko)=>Promise.resolve({data:[],error:null}).then(ok,ko):key==='maybeSingle'||key==='single'?async()=>({data:null,error:null}):()=>q});return q}

test('admin login: sign-in only, no "Konto erstellen"; the hint points to the invitation e-mail',async()=>{
 const calls=[],restore=appGlobals();
 const page=await mount(h(App),{auth:authStub(calls)});
 try{
  assert.match(page.container.querySelector('h1').textContent,/Willkommen zurück/);
  assert.deepEqual([...page.container.querySelectorAll('button')].map(b=>b.textContent.trim()),['Anmelden','Passwort vergessen?']);
  assert.match(page.container.textContent,/Zugang nur per Einladung: öffne den Link aus deiner Einladungs-E-Mail\./);
  assert.doesNotMatch(page.container.textContent,/Konto erstellen|Noch kein Konto/);
  const doc=page.win.document,{act}=require('react');
  const type=(id,value)=>{const input=doc.getElementById(id);Object.getOwnPropertyDescriptor(page.win.HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new page.win.Event('input',{bubbles:true}))};
  await act(async()=>{type('admin-auth-email',' murat@example.invalid ');type('admin-auth-password','geheim123')});
  await act(async()=>{page.container.querySelector('form').dispatchEvent(new page.win.Event('submit',{bubbles:true,cancelable:true}))});
  assert.deepEqual(calls,[['signInWithPassword',{email:'murat@example.invalid',password:'geheim123'}]]);
 }finally{await page.done();restore()}
});

test('signed in without a restaurant: the admin says to open and accept the invitation link',async()=>{
 const calls=[];
 const db={auth:authStub(calls,{id:'u-1',email:'ramazan@example.invalid'}),from:()=>emptyQuery(),rpc:async()=>({data:null,error:null}),
  functions:{invoke:async()=>({data:null,error:null})},channel:()=>emptyQuery(),removeChannel:noop};
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async()=>new Response('{}',{status:404,headers:{'content-type':'application/json'}});
 const restore=appGlobals();
 const page=await mount(h(App),db);
 try{
  assert.match(page.container.textContent,/Dein Benutzer ist noch keinem Restaurant zugeordnet\. Öffne den Link aus deiner Einladungs-E-Mail \(in diesem Browser, angemeldet\) und tippe auf „Einladung annehmen“\./);
  assert.deepEqual(calls,[]);
 }finally{globalThis.fetch=originalFetch;await page.done();restore()}
});

test('a used-up invitation link says it was already accepted and leads to the login',async()=>{
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async()=>new Response(JSON.stringify({status:'invalid'}),{status:200,headers:{'content-type':'application/json'}});
 let closed=0;
 const page=await mount(h(InvitationAccept,{token:'a'.repeat(64),userEmail:null,onAccepted:noop,onClose:()=>closed++}),{auth:{}});
 try{
  assert.match(page.container.querySelector('p').textContent,/^Diese Einladung wurde bereits angenommen oder gilt nicht mehr\. Bitte melde dich an\./);
  assert.equal(page.container.querySelector('input[type="password"]'),null,'no new password through a used link');
  await page.click(page.button('Zur Anmeldung'));
  assert.equal(closed,1);
 }finally{globalThis.fetch=originalFetch;await page.done()}
});
