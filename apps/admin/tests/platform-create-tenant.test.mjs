// Betrieb anlegen (superadmin ship B, migration 202611020111): the admin Worker's POST /api/platform/tenants and
// /api/platform/tenants/invitation (second-factor gate under the caller's JWT, logo upload into the new business's folder,
// one service-role RPC, owner invitation mailed after the commit, token never returned), the model (slug, validation,
// payload) and the form in the console. Mocked Supabase Auth, PostgREST, Storage and Resend; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {loadModule} from './load-module.mjs';
import {mountComponent} from './mount-shell.mjs';

const worker=(await loadModule('../src/worker.ts')).default;
const m=await loadModule('../src/platformModel.ts');

const SUPER='aaaaaaaa-0000-4000-8000-000000000601';
const PLAIN='aaaaaaaa-0000-4000-8000-000000000611';
const SOURCE='bbbbbbbb-0000-4000-8000-000000000001';
const env={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 RESEND_API_KEY:'re_mock',INVITATION_FROM:'Köfteman Plattform <team@platform.example.invalid>',ASSETS:{fetch:()=>new Response('asset')}};
// jwt -> [user id, platform_admin_status_v1 answer]
const USERS={'jwt-super-aal2':[SUPER,{listed:true,aal:'aal2',active:true}],'jwt-super-aal1':[SUPER,{listed:true,aal:'aal1',active:false}],
 'jwt-plain':[PLAIN,{listed:false,aal:'aal2',active:false}]};
const TOKEN='ab'.repeat(32);
const PNG=Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),Buffer.alloc(40,1)]).toString('base64');

function harness({rpcError=null,resendStatus=200,storageStatus=200,rpcUnreachable=false}={}){
 const calls=[],mails=[],stored=[],removed=[];
 const ok=(v,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{'content-type':'application/json'}});
 const created=body=>({tenant:{id:body.p_tenant_id,name:body.p_name,slug:body.p_slug,domain:body.p_domain},
  copied:body.p_copy_from?{categories:3,products:4,optionGroups:3,menus:1}:null,locale:body.p_locale,
  invitation:{id:'inv-1',email:body.p_owner_email,role:'owner',createdAt:'2026-11-01T10:00:00Z',sentAt:'2026-11-01T10:00:00Z',sendCount:1,
   expiresAt:'2026-11-08T10:00:00Z',expired:false,invitedBy:'super@example.invalid',token:TOKEN,tenantId:body.p_tenant_id,tenantName:body.p_name,
   timezone:'Europe/Berlin',sender:{name:body.p_name,email:null,replyTo:null}}});
 const fetch=async(input,init={})=>{
  const url=new URL(String(input)),method=init.method??'GET';
  const body=typeof init.body==='string'?JSON.parse(init.body):init.body??null;
  calls.push({host:url.host,path:url.pathname,method,body,headers:init.headers});
  if(url.host==='api.resend.com'){mails.push(body);return ok(resendStatus===200?{id:'mail_1'}:{name:'validation_error'},resendStatus);}
  if(url.host!=='supabase.mock')throw new Error('unexpected host '+url.host);
  const bearer=String(init.headers?.authorization??'').replace(/^Bearer /,'');
  const service=init.headers?.apikey==='service-mock'&&bearer==='service-mock';
  if(url.pathname==='/auth/v1/user'){const u=USERS[bearer];return u?ok({id:u[0],email:'x@example.invalid'}):ok({msg:'invalid JWT'},401);}
  if(url.pathname==='/rest/v1/rpc/platform_admin_status_v1'){const u=USERS[bearer];return u?ok(u[1]):ok({code:'PGRST301'},401);}
  if(url.pathname.startsWith('/storage/v1/object/tenant-logos/')&&method==='POST'){
   assert.ok(service,'logo upload without the service role');
   stored.push({path:decodeURIComponent(url.pathname.replace('/storage/v1/object/tenant-logos/','')),type:init.headers['content-type'],bytes:init.body.length,upsert:init.headers['x-upsert']});
   return ok(storageStatus===200?{Key:'x'}:{error:'Payload too large'},storageStatus);
  }
  if(url.pathname==='/storage/v1/object/tenant-logos'&&method==='DELETE'){assert.ok(service);removed.push(...body.prefixes);return ok([]);}
  if(!service)return ok({code:'42501',message:'permission denied'},403);
  if(rpcUnreachable&&url.pathname==='/rest/v1/rpc/platform_create_tenant_v1')throw new TypeError('network connection lost');
  if(rpcError)return ok(rpcError,400);
  if(url.pathname==='/rest/v1/rpc/platform_create_tenant_v1')return ok(created(body));
  if(url.pathname==='/rest/v1/rpc/platform_resend_owner_invitation_v1'){
   const c=created({p_tenant_id:body.p_tenant_id,p_name:'Mint',p_slug:'mint',p_domain:null,p_locale:'tr',p_owner_email:'neu@example.invalid'});
   return ok({tenant:c.tenant,locale:'tr',invitation:{...c.invitation,sendCount:2}});
  }
  throw new Error('unexpected request '+method+' '+url.pathname);
 };
 return {fetch,calls,mails,stored,removed};
}

async function call(h,path,body,bearer){
 const original=globalThis.fetch;globalThis.fetch=h.fetch;
 const logs=[];const log=console.log,warn=console.warn,error=console.error;
 console.log=console.warn=console.error=line=>logs.push(String(line));
 try{
  const res=await worker.fetch(new Request(`https://admin.koefteman.example${path}`,{method:'POST',
   headers:{'content-type':'application/json',...(bearer?{authorization:`Bearer ${bearer}`}:{})},body:JSON.stringify(body)}),env);
  return {status:res.status,body:await res.json(),logs};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}
const FORM={name:'Mint Bistro',slug:'mint',domain:'',locale:'tr',ownerEmail:'Neu@Example.invalid',copyFrom:null,designPreset:'mint'};
const create=(h,bearer,over={})=>call(h,'/api/platform/tenants',{...FORM,...over},bearer);
const serviceCalls=h=>h.calls.filter(c=>c.path.startsWith('/rest/v1/rpc/platform_create')||c.path.startsWith('/rest/v1/rpc/platform_resend')||c.path.startsWith('/storage'));

test('gate: only a platform admin at aal2; aal1, other users and anonymous callers are refused before any upload, RPC or mail',async()=>{
 for(const [bearer,status,code] of [[null,401],['jwt-unknown',401],['jwt-plain',403,'platform_locked'],['jwt-super-aal1',403,'platform_locked']]){
  const h=harness(),r=await create(h,bearer,{logo:{type:'image/png',data:PNG}});
  assert.equal(r.status,status,String(bearer));
  if(code)assert.equal(r.body.code,code);
  assert.deepEqual(serviceCalls(h),[],`${bearer} reached Storage or a service RPC`);
  assert.equal(h.mails.length,0);
 }
 // The status RPC runs under the caller's JWT, never the service role.
 const h=harness();await create(h,'jwt-super-aal2');
 const status=h.calls.find(c=>c.path==='/rest/v1/rpc/platform_admin_status_v1');
 assert.equal(status.headers.authorization,'Bearer jwt-super-aal2');assert.equal(status.headers.apikey,'anon-mock');
});

test('create: one service-role RPC with the caller as actor, mail after the commit, the token never in the answer',async()=>{
 const h=harness(),r=await create(h,'jwt-super-aal2',{copyFrom:SOURCE,domain:' Bestellen.Mint.example '});
 assert.equal(r.status,201);
 const rpc=h.calls.filter(c=>c.path==='/rest/v1/rpc/platform_create_tenant_v1');
 assert.equal(rpc.length,1);
 const a=rpc[0].body;
 assert.equal(a.p_actor_user_id,SUPER);assert.match(a.p_tenant_id,/^[0-9a-f-]{36}$/);
 assert.deepEqual({name:a.p_name,slug:a.p_slug,domain:a.p_domain,locale:a.p_locale,email:a.p_owner_email,copy:a.p_copy_from,logo:a.p_logo_path,preset:a.p_design_preset},
  {name:'Mint Bistro',slug:'mint',domain:'bestellen.mint.example',locale:'tr',email:'neu@example.invalid',copy:SOURCE,logo:null,preset:'mint'});
 assert.equal(rpc[0].headers.authorization,'Bearer service-mock');
 // Mail after the RPC, in the chosen language, with the link on this admin.
 const order=h.calls.map(c=>c.host==='api.resend.com'?'mail':c.path);
 assert.ok(order.indexOf('mail')>order.indexOf('/rest/v1/rpc/platform_create_tenant_v1'),'mail before the commit');
 assert.equal(h.mails.length,1);assert.deepEqual(h.mails[0].to,['neu@example.invalid']);
 assert.ok(h.mails[0].text.includes(`https://admin.koefteman.example/#invite=${TOKEN}`),'link missing');
 assert.ok(!h.calls.some(c=>c.path==='/rest/v1/tenant_invitations'),'language looked up although the RPC returned it');
 assert.match(h.mails[0].subject,/Mint Bistro/);
 assert.equal(r.body.sent,true);
 assert.deepEqual(r.body.copied,{categories:3,products:4,optionGroups:3,menus:1});
 assert.equal(r.body.tenant.slug,'mint');
 assert.ok(!JSON.stringify(r.body).includes(TOKEN),'token in the answer');
 assert.ok(!JSON.stringify(r.logs).includes(TOKEN)&&!JSON.stringify(r.logs).includes('neu@example'),'token or address in the log');
});

test('logo: checked by its bytes, stored in the new business folder before the RPC, removed again when the RPC refuses',async()=>{
 const h=harness(),r=await create(h,'jwt-super-aal2',{logo:{type:'image/png',data:PNG}});
 assert.equal(r.status,201);
 assert.equal(h.stored.length,1);
 const a=h.calls.find(c=>c.path==='/rest/v1/rpc/platform_create_tenant_v1').body;
 assert.equal(h.stored[0].path,a.p_logo_path);
 assert.match(a.p_logo_path,new RegExp(`^${a.p_tenant_id}/[0-9a-f-]{36}\\.png$`));
 assert.deepEqual([h.stored[0].type,h.stored[0].upsert],['image/png','false']);
 for(const logo of [{type:'image/svg+xml',data:PNG},{type:'image/jpeg',data:PNG},{type:'image/png',data:'nicht base64!'},
   {type:'image/png',data:Buffer.alloc(524289,0x89).toString('base64')}]){
  const bad=harness(),x=await create(bad,'jwt-super-aal2',{logo});
  assert.equal(x.status,400,logo.type);assert.equal(x.body.code,'invalid_logo');assert.deepEqual(serviceCalls(bad),[]);
 }
 const refused=harness({rpcError:{code:'23505',hint:'slug_taken',message:'Slug is taken'}}),x=await create(refused,'jwt-super-aal2',{logo:{type:'image/png',data:PNG}});
 assert.equal(x.status,409);assert.equal(x.body.code,'slug_taken');assert.match(x.body.error,/Slug hat schon/);
 assert.deepEqual(refused.removed,[refused.stored[0].path]);assert.equal(refused.mails.length,0);
 const full=harness({storageStatus:413}),y=await create(full,'jwt-super-aal2',{logo:{type:'image/png',data:PNG}});
 assert.equal(y.status,502);assert.ok(!full.calls.some(c=>c.path==='/rest/v1/rpc/platform_create_tenant_v1'),'created without the logo');
 const lost=harness({rpcUnreachable:true}),z=await create(lost,'jwt-super-aal2',{logo:{type:'image/png',data:PNG}});
 assert.equal(z.status,503);assert.match(z.body.error,/unklar/);assert.match(z.body.error,/Liste/);
 assert.equal(lost.stored.length,1);assert.deepEqual(lost.removed,[],'logo of a possibly created business removed');assert.equal(lost.mails.length,0);
});

test('refusals: obvious input errors before the RPC, database hints as German text, 42501 locks the console',async()=>{
 for(const [over,code] of [[{name:' '},'invalid_name'],[{slug:'Mit Leer'},'invalid_slug'],[{domain:'https://x.example/pfad'},'invalid_domain'],
   [{ownerEmail:'keine'},'invalid_email'],[{copyFrom:'nope'},'copy_source_invalid']]){
  const h=harness(),r=await create(h,'jwt-super-aal2',over);
  assert.equal(r.status,400,code);assert.equal(r.body.code,code);assert.deepEqual(serviceCalls(h),[],code);
 }
 for(const [hint,status,text] of [['domain_taken',409,/Domain gehört schon/],['invalid_locale',400,/Sprache/],['invalid_preset',400,/Design/]]){
  const r=await create(harness({rpcError:{code:'22023',hint}}),'jwt-super-aal2');
  assert.equal(r.status,status,hint);assert.match(r.body.error,text);
 }
 const locked=await create(harness({rpcError:{code:'42501',message:'not authorized'}}),'jwt-super-aal2');
 assert.equal(locked.status,403);assert.equal(locked.body.code,'platform_locked');
 const unknown=await create(harness({rpcError:{code:'XX000',message:'secret detail'}}),'jwt-super-aal2');
 assert.equal(unknown.status,502);assert.ok(!JSON.stringify(unknown.body).includes('secret detail'));
});

test('a failed mail keeps the business: 201 with sent false and the reason; resend issues a new link',async()=>{
 const h=harness({resendStatus:500}),r=await create(h,'jwt-super-aal2');
 assert.equal(r.status,201);assert.equal(r.body.sent,false);assert.match(r.body.mailError,/angelegt.*erneut senden/);
 assert.ok(!JSON.stringify(r.body).includes(TOKEN));
 const tenantId=r.body.tenant.id;
 const again=harness(),s=await call(again,'/api/platform/tenants/invitation',{tenantId},'jwt-super-aal2');
 assert.equal(s.status,200);assert.equal(s.body.sent,true);assert.equal(s.body.invitation.sendCount,2);
 assert.deepEqual(again.calls.find(c=>c.path==='/rest/v1/rpc/platform_resend_owner_invitation_v1').body,{p_actor_user_id:SUPER,p_tenant_id:tenantId});
 assert.ok(!JSON.stringify(s.body).includes(TOKEN));
 const plain=harness(),p=await call(plain,'/api/platform/tenants/invitation',{tenantId},'jwt-super-aal1');
 assert.equal(p.status,403);assert.deepEqual(serviceCalls(plain),[]);
 const owner=await call(harness({rpcError:{code:'55000',hint:'owner_exists'}}),'/api/platform/tenants/invitation',{tenantId},'jwt-super-aal2');
 assert.equal(owner.status,409);assert.match(owner.body.error,/schon einen Inhaber/);
 const bad=await call(harness(),'/api/platform/tenants/invitation',{tenantId:'x'},'jwt-super-aal2');
 assert.equal(bad.status,404);
});

test('model: slug from the name, field problems, payload, Worker answers',async()=>{
 assert.equal(m.slugFromName('Mint Bistro'),'mint-bistro');
 assert.equal(m.slugFromName('Köfteman Süd & Çiğ Köfte'),'koefteman-sued-cig-koefte');
 assert.equal(m.slugFromName('  --Straße 1-- '),'strasse-1');
 assert.equal(m.slugFromName('x'.repeat(50)).length,40);
 assert.ok(m.SLUG_PATTERN.test(m.slugFromName('a'.repeat(39)+' b')),'cut slug ends with a dash');
 assert.equal(m.normalizeDomain(' https://Bestellen.Mint.de/shop '),'bestellen.mint.de');
 assert.deepEqual(m.newTenantProblems({...m.EMPTY_NEW_TENANT,name:'Mint',slug:'mint',ownerEmail:'a@b.de'}),{});
 assert.deepEqual(Object.keys(m.newTenantProblems({...m.EMPTY_NEW_TENANT,slug:'A B',domain:'localhost',ownerEmail:'x'})).sort(),['domain','name','ownerEmail','slug']);
 assert.deepEqual(m.newTenantPayload({...m.EMPTY_NEW_TENANT,name:' Mint ',slug:'mint',domain:'',ownerEmail:' a@b.de ',copyFrom:''},null),
  {name:'Mint',slug:'mint',domain:null,locale:'de',ownerEmail:'a@b.de',copyFrom:null,designPreset:'papier'});
 const posted=[];const post=async(path,body)=>{posted.push([path,body]);return {ok:false,status:403,payload:{error:'gesperrt',code:'platform_locked'}}};
 const locked=await m.createTenant(post,{...m.EMPTY_NEW_TENANT,name:'Mint',slug:'mint',ownerEmail:'a@b.de'},{type:'image/png',data:'AA=='});
 assert.equal(locked.locked,true);assert.equal(posted[0][0],'/api/platform/tenants');assert.deepEqual(posted[0][1].logo,{type:'image/png',data:'AA=='});
 const mailFailed=await m.createTenant(async()=>({ok:false,status:201,payload:{tenant:{id:'t'},invitation:{id:'i'},sent:false,mailError:'x'}}),m.EMPTY_NEW_TENANT,null);
 assert.equal(mailFailed.data.sent,false);
 assert.equal((await m.resendOwnerInvitation(async()=>({ok:false,status:0,payload:{}}),'t')).error,'Keine Verbindung. Bitte erneut versuchen.');
 const fetched=[];const poster=m.platformPoster(()=>({getSession:async()=>({data:{session:{access_token:'tok'}}})}),async(path,init)=>{fetched.push([path,init]);return new Response('{"ok":1}',{status:200})});
 assert.deepEqual(await poster('/api/platform/tenants',{a:1}),{ok:true,status:200,payload:{ok:1}});
 assert.equal(fetched[0][1].headers.authorization,'Bearer tok');
 assert.equal((await m.platformPoster(()=>null)('/x',{})).status,401);
 assert.deepEqual(await m.loadMessageLocales({rpc:async()=>({data:{available:[{code:'de',nativeName:'Deutsch'},{code:'tr',nativeName:'Türkçe'}]},error:null})}),
  [{code:'de',nativeName:'Deutsch'},{code:'tr',nativeName:'Türkçe'}]);
 assert.deepEqual(await m.loadMessageLocales({rpc:async()=>({data:null,error:{code:'x'}})}),[{code:'de',nativeName:'Deutsch'}]);
});

// ---------------------------------------------------------------------------------------------
// The form in the console (jsdom).
// ---------------------------------------------------------------------------------------------
const {act}=createRequire(new URL('../package.json',import.meta.url))('react');
const text=el=>el?.textContent.replace(/\s+/g,' ').trim();
async function type(page,el,value){assert.ok(el,'input to type into');
 await act(async()=>{Object.getOwnPropertyDescriptor(page.win.HTMLInputElement.prototype,'value').set.call(el,value);
  el.dispatchEvent(new page.win.Event('input',{bubbles:true}))});
 await act(()=>new Promise(resolve=>setTimeout(resolve,0)))}
async function choose(page,el,value){
 await act(async()=>{Object.getOwnPropertyDescriptor(page.win.HTMLSelectElement.prototype,'value').set.call(el,value);
  el.dispatchEvent(new page.win.Event('change',{bubbles:true}))});
 await act(()=>new Promise(resolve=>setTimeout(resolve,0)))}
const TENANTS=[{id:SOURCE,name:'Köfteman',slug:'koefteman',domain:'bestellen.koefteman.de',isActive:true,createdAt:'2026-09-12T10:00:00Z'}];
const ACTIVE={listed:true,aal:'aal2',active:true};
const db=()=>{const calls=[];return {calls,rpc(name){calls.push(name);
 if(name==='platform_tenants_v1')return Promise.resolve({data:TENANTS,error:null});
 if(name==='get_my_message_locale_v1')return Promise.resolve({data:{locale:'de',available:[{code:'de',nativeName:'Deutsch'},{code:'tr',nativeName:'Türkçe'}]},error:null});
 return Promise.resolve({data:null,error:{code:'42501'}})}}};
const field=(page,label)=>{const l=page.$$('label.field-label').find(x=>text(x).startsWith(label));assert.ok(l,`field ${label}`);return page.win.document.getElementById(l.getAttribute('for'))};

test('form: name suggests the slug, copy source from the list, one call; the result names the invitation and the copy', async () => {
 const posted=[];
 const post=async(path,body)=>{posted.push([path,body]);return {ok:true,status:201,payload:{tenant:{id:'t-new',name:body.name,slug:body.slug,domain:null},
  copied:{categories:3,products:4,optionGroups:3,menus:1},invitation:{id:'i',email:body.ownerEmail,expiresAt:'2026-11-08T10:00:00Z',sendCount:1},sent:true}}};
 const page=await mountComponent('PlatformConsole.tsx',{view:'platformTenants',db:db(),mfa:{},post,status:ACTIVE,onStatus(){}});
 try{
  await page.click(page.button('Betrieb anlegen'));
  assert.equal(text(page.$('.sheet h2')),'Betrieb anlegen');
  await type(page,field(page,'Name des Betriebs'),'Mint Bistro');
  assert.equal(field(page,'Slug').value,'mint-bistro');
  assert.deepEqual([...field(page,'Sprache').options].map(o=>o.value),['de','tr']);
  assert.deepEqual([...field(page,'Design').options].map(o=>[o.value,text(o)]),[['papier','Papier'],['mint','Mint']]);
  assert.equal(field(page,'Design').value,'papier');
  await choose(page,field(page,'Design'),'mint');
  await choose(page,field(page,'Sprache'),'tr');
  await choose(page,field(page,'Sortiment kopieren von'),SOURCE);
  await type(page,field(page,'E-Mail des Inhabers'),'neu@example.invalid');
  await type(page,field(page,'Slug'),'Mint Bistro');
  await page.click(page.$$('.sheet button[type="submit"]')[0]);
  assert.equal(posted.length,0,'sent with an invalid slug');
  assert.match(text(page.$('.sheet')),/Nur Kleinbuchstaben/);
  await type(page,field(page,'Name des Betriebs'),'Mint Bistro Mitte');
  assert.equal(field(page,'Slug').value,'Mint Bistro','an edited slug follows the name');
  await type(page,field(page,'Name des Betriebs'),'Mint Bistro');
  await type(page,field(page,'Slug'),'mint-bistro');
  await page.click(page.$$('.sheet button[type="submit"]')[0]);
  assert.deepEqual(posted,[['/api/platform/tenants',{name:'Mint Bistro',slug:'mint-bistro',domain:null,locale:'tr',ownerEmail:'neu@example.invalid',copyFrom:SOURCE,designPreset:'mint'}]]);
  assert.equal(page.$('.sheet'),null,'sheet stays open');
  const notice=text(page.$('.platform-created'));
  assert.match(notice,/„Mint Bistro“ ist angelegt\. Die Einladung an neu@example\.invalid ist verschickt/);
  assert.match(notice,/3 Kategorien, 4 Produkte, 3 Optionsgruppen, 1 Menüs \(ohne Fotos und Videos\)/);
  assert.match(notice,/Usta und die Worker sind angelegt und bleiben aus/);
 }finally{await page.done()}
});

test('form: a refused create stays open with the reason; a failed mail offers "Einladung erneut senden"', async () => {
 let answer={ok:false,status:409,payload:{error:'Diesen Slug hat schon ein anderer Betrieb.',code:'slug_taken'}};
 const posted=[];const post=async(path,body)=>{posted.push([path,body]);return path.endsWith('/invitation')
  ?{ok:true,status:200,payload:{tenant:{id:'t-new',name:'Mint',slug:'mint',domain:null},invitation:{id:'i',email:'neu@example.invalid',sendCount:2},sent:true}}:answer};
 const page=await mountComponent('PlatformConsole.tsx',{view:'platformTenants',db:db(),mfa:{},post,status:ACTIVE,onStatus(){}});
 try{
  await page.click(page.button('Betrieb anlegen'));
  await type(page,field(page,'Name des Betriebs'),'Mint');
  await type(page,field(page,'E-Mail des Inhabers'),'neu@example.invalid');
  await page.click(page.$$('.sheet button[type="submit"]')[0]);
  assert.match(text(page.$('.sheet-error')),/Slug hat schon/);
  answer={ok:true,status:201,payload:{tenant:{id:'t-new',name:'Mint',slug:'mint',domain:null},copied:null,invitation:{id:'i',email:'neu@example.invalid',sendCount:1},
   sent:false,mailError:'Der Betrieb ist angelegt, aber die Einladung an den Inhaber konnte nicht verschickt werden. Bitte später erneut senden.'}};
  await page.click(page.$$('.sheet button[type="submit"]')[0]);
  assert.match(text(page.$('.platform-created')),/angelegt.*nicht verschickt/);
  await page.click(page.button('Einladung erneut senden'));
  assert.deepEqual(posted.at(-1),['/api/platform/tenants/invitation',{tenantId:'t-new'}]);
  assert.match(text(page.$('.platform-created')),/Einladung an neu@example\.invalid ist verschickt/);
  assert.equal(page.button('Einladung erneut senden'),undefined);
 }finally{await page.done()}
});
