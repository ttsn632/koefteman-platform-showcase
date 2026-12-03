// Team invitations through the koefteman-admin Worker: authorization, no account-existence leak, mailing
// the link, and acceptance by a new account. Mocked PostgREST, Supabase Auth and Resend; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;

const TENANT_A='aaaaaaaa-0000-4000-8000-00000000000a';
const TENANT_B='bbbbbbbb-0000-4000-8000-00000000000b';
const INVITATION='11111111-0000-4000-8000-000000000001';
const NEW_USER='22222222-0000-4000-8000-000000000002';
const env={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 RESEND_API_KEY:'re_mock',INVITATION_FROM:'Köfteman Plattform <team@platform.example.invalid>',ASSETS:{fetch:()=>new Response('asset')}};
const USERS={'jwt-owner-a':{tenant:TENANT_A,role:'owner'},'jwt-admin-a':{tenant:TENANT_A,role:'admin'},'jwt-kitchen-a':{tenant:TENANT_A,role:'kitchen'},
 'jwt-owner-b':{tenant:TENANT_B,role:'owner'},'jwt-seller-a':{tenant:TENANT_A,role:'seller'}};
const token=n=>String(n).repeat(64).slice(0,64);

// PostgREST on the migrated schema (202610151747_member_invitations.sql), reduced to what the Worker calls.
// accounts: addresses that already have an auth user. The create RPC never looks at them, like the real one.
function harness({accounts=['existing@example.invalid'],resendStatus=200,acceptError=null,preview=null,rpcError=null,sender={name:'Restaurant A',email:'team@restaurant-a.example.invalid',replyTo:null},issuedOver={},
 locale=null,localeStatus=200,localeHangs=false}={}){
 const calls=[],mails=[],users=new Set(accounts),deleted=[];let seq=0;
 const ok=(v,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{'content-type':'application/json'}});
 const issued=(email,role)=>({id:INVITATION,email,role,createdAt:'2026-10-15T10:00:00Z',sentAt:'2026-10-15T10:00:00Z',sendCount:1,
  expiresAt:'2026-10-22T10:00:00Z',expired:false,invitedBy:'owner-a@example.invalid',token:token(++seq),tenantId:TENANT_A,tenantName:'Restaurant A',
  timezone:'Europe/Berlin',sender,...issuedOver});
 const fetch=async(input,init={})=>{
  const url=new URL(String(input)),method=init.method??'GET',body=init.body?JSON.parse(init.body):null;
  calls.push({host:url.host,path:url.pathname,method,body,headers:init.headers});
  if(url.host==='api.resend.com'){mails.push({body,headers:init.headers});return ok(resendStatus===200?{id:'mail_1'}:{name:'validation_error'},resendStatus);}
  if(url.host!=='supabase.mock')throw new Error('unexpected host '+url.host);
  const bearer=String(init.headers?.authorization??'').replace(/^Bearer /,'');
  const service=init.headers?.apikey==='service-mock'&&bearer==='service-mock';
  if(url.pathname==='/auth/v1/admin/users'&&method==='POST'){
   assert.ok(service,'auth admin without the service role');
   if(users.has(body.email))return ok({code:422,error_code:'email_exists',msg:'A user with this email address has already been registered'},422);
   users.add(body.email);return ok({id:NEW_USER,email:body.email});
  }
  if(url.pathname.startsWith('/auth/v1/admin/users/')&&method==='DELETE'){deleted.push(url.pathname.split('/').pop());return ok({});}
  if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1'){
   const u=USERS[bearer];if(!u)return ok({code:'PGRST301'},401);
   return ok({tenantId:body.p_tenant_id,userId:`user-${bearer}`,role:u.tenant===body.p_tenant_id?u.role:null,tenantActive:true});
  }
  const rpc=url.pathname.replace('/rest/v1/rpc/','');
  if(!service)return ok({code:'42501',message:'permission denied'},403);
  // The language the inviter picked (tenant_invitations.locale, 202611011001_user_message_locale.sql); null: none.
  if(url.pathname==='/rest/v1/tenant_invitations'&&method==='GET'){
   assert.equal(url.search,`?select=locale&id=eq.${INVITATION}`);
   if(localeHangs)return new Promise((_,reject)=>{assert.ok(init.signal,'locale lookup without a timeout');init.signal.addEventListener('abort',()=>reject(init.signal.reason));});
   return localeStatus===200?ok([{locale}]):ok({message:'down'},localeStatus);
  }
  if(rpcError)return ok(rpcError,400);
  if(rpc==='create_tenant_invitation_v1')return ok(issued(body.p_email.toLowerCase(),body.p_role));
  if(rpc==='resend_tenant_invitation_v1')return ok({...issued('kitchen@example.invalid','kitchen'),sendCount:2});
  if(rpc==='get_tenant_invitation_v1')return ok(preview??{status:'pending',email:'new.cook@example.invalid',role:'kitchen',expiresAt:'2026-10-22T10:00:00Z',tenantName:'Restaurant A'});
  if(rpc==='accept_tenant_invitation_for_user_v1'){
   if(acceptError)return ok(acceptError,400);
   return ok({tenantId:TENANT_A,tenantName:'Restaurant A',role:'kitchen',alreadyMember:false});
  }
  throw new Error('unexpected rpc '+rpc);
 };
 return {fetch,calls,mails,deleted,users};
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
const invite=(h,bearer,email,role='kitchen',tenantId=TENANT_A)=>call(h,'/api/team/invitations',{tenantId,email,role,source:'admin_ui'},bearer);

test('owners and admins invite; other roles, other restaurants and anonymous callers are refused before any RPC or mail',async()=>{
 for(const bearer of ['jwt-owner-a','jwt-admin-a']){
  const h=harness(),r=await invite(h,bearer,'new.cook@example.invalid');
  assert.equal(r.status,200,bearer);assert.equal(r.body.sent,true);assert.equal(h.mails.length,1);
 }
 for(const [bearer,status] of [['jwt-kitchen-a',403],['jwt-owner-b',403],[null,401],['jwt-unknown',401]]){
  const h=harness(),r=await invite(h,bearer,'new.cook@example.invalid');
  assert.equal(r.status,status,String(bearer));
  assert.ok(!h.calls.some(c=>c.path.includes('invitation')),`${bearer} reached an invitation RPC`);
  assert.equal(h.mails.length,0);
 }
});

test('the answer is the same whether or not the address has an account; nothing asks Supabase Auth',async()=>{
 const h=harness({accounts:['existing@example.invalid']});
 const known=await invite(h,'jwt-owner-a','existing@example.invalid');
 const unknown=await invite(h,'jwt-owner-a','nobody@example.invalid');
 assert.equal(known.status,unknown.status);
 const shape=r=>({...r.body,invitation:{...r.body.invitation,email:'<email>'}});
 assert.deepEqual(shape(known),shape(unknown));
 assert.ok(!h.calls.some(c=>c.path.startsWith('/auth/')),'create looked up the account');
});

test('the link is mailed to the invited address only and never returned or logged',async()=>{
 const h=harness(),r=await invite(h,'jwt-owner-a','New.Cook@Example.invalid');
 const rpc=h.calls.find(c=>c.path==='/rest/v1/rpc/create_tenant_invitation_v1');
 assert.deepEqual(rpc.body,{p_actor_user_id:'user-jwt-owner-a',p_tenant_id:TENANT_A,p_email:'New.Cook@Example.invalid',p_role:'kitchen',p_source:'admin_ui'});
 const [mail]=h.mails;
 assert.deepEqual(mail.body.to,['new.cook@example.invalid']);
 assert.equal(mail.body.from,'"Restaurant A" <team@restaurant-a.example.invalid>');
 assert.equal(mail.headers['idempotency-key'],`tenant-invitation/${INVITATION}/1`);
 assert.match(mail.body.text,new RegExp(`https://admin\\.koefteman\\.example/#invite=${token(1)}`));
 assert.match(mail.body.subject,/Restaurant A/);assert.match(mail.body.text,/als Küche/);
 assert.ok(!JSON.stringify(r.body).includes(token(1)),'token in the response');
 assert.ok(!('sender' in r.body.invitation)&&!('token' in r.body.invitation));
 assert.ok(r.logs.length>0&&!r.logs.some(l=>l.includes(token(1))||l.includes('@')),'token or address logged: '+r.logs.join('\n'));
});

test('the counter tablet is invited with the role Kasse',async()=>{
 const h=harness(),r=await invite(h,'jwt-owner-a','kasse@example.invalid','cashier');
 assert.equal(r.status,200);
 assert.equal(h.calls.find(c=>c.path==='/rest/v1/rpc/create_tenant_invitation_v1').body.p_role,'cashier');
 assert.match(h.mails[0].body.text,/als Kasse/);
});

// The seller (docs/VORFUEHRMODUS.md): the team invitation names it; create_tenant_invitation_v1 lets only owners do so.
test('the owner invites a seller; an admin attempt comes back as seller_role; a seller calls no endpoint',async()=>{
 const h=harness(),r=await invite(h,'jwt-owner-a','verkauf@example.invalid','seller');
 assert.equal(r.status,200);
 assert.equal(h.calls.find(c=>c.path==='/rest/v1/rpc/create_tenant_invitation_v1').body.p_role,'seller');
 assert.match(h.mails[0].body.text,/als Verkäufer \(nur lesen\)/);
 const admin=await invite(harness({rpcError:{code:'42501',message:'Only owners may grant or change the seller role',hint:'seller_role'}}),'jwt-admin-a','verkauf@example.invalid','seller');
 assert.equal(admin.status,403);assert.equal(admin.body.code,'seller_role');assert.match(admin.body.error,/Verkäufer/);
 for(const [path,body] of [['/api/team/invitations',{tenantId:TENANT_A,email:'x@example.invalid',role:'seller'}],['/api/team/invitations/resend',{tenantId:TENANT_A,invitationId:INVITATION}],
   ['/api/agent/kitchen/chat',{tenantId:TENANT_A,question:'Was ist offen?'}],['/api/agent/kitchen/status',{tenantId:TENANT_A}]]){
  const s=harness(),res=await call(s,path,{...body,source:'admin_ui'},'jwt-seller-a');
  assert.equal(res.status,403,path);
  assert.ok(!s.calls.some(c=>c.path.startsWith('/rest/v1/rpc/')&&!c.path.endsWith('get_tenant_access_v1')),path+': no RPC after the role check');
 }
});

test('quotes, angle brackets and backslashes in the restaurant name cannot break the sender header',async()=>{
 const h=harness({sender:{name:'Gasthaus "Zum <Hirsch>" \\ Grill',email:'team@restaurant-a.example.invalid',replyTo:null}});
 const r=await invite(h,'jwt-owner-a','new.cook@example.invalid');
 assert.equal(r.status,200);
 assert.equal(h.mails[0].body.from,'"Gasthaus Zum Hirsch  Grill" <team@restaurant-a.example.invalid>');
});

test('without a tenant sender the platform sender is used; without a Resend key nothing is created',async()=>{
 const h=harness({sender:{name:null,email:null,replyTo:null}});
 await invite(h,'jwt-owner-a','new.cook@example.invalid');
 assert.equal(h.mails[0].body.from,env.INVITATION_FROM);
 const h2=harness(),original=env.RESEND_API_KEY;delete env.RESEND_API_KEY;
 try{
  const r=await invite(h2,'jwt-owner-a','new.cook@example.invalid');
  assert.equal(r.status,503);assert.ok(!h2.calls.some(c=>c.path.includes('create_tenant_invitation')));
 }finally{env.RESEND_API_KEY=original;}
});

test('a failed mail keeps the invitation and says so, still without the token',async()=>{
 const h=harness({resendStatus:500}),r=await invite(h,'jwt-owner-a','new.cook@example.invalid');
 assert.equal(r.status,502);assert.equal(r.body.sent,false);assert.equal(r.body.invitation.id,INVITATION);
 assert.ok(!JSON.stringify(r.body).includes(token(1)));
 assert.ok(r.logs.some(l=>JSON.parse(l).reason==='resend_500'));
});

test('bad input is refused before the RPC; RPC refusals become German messages with a stable code',async()=>{
 for(const [email,role,code] of [['not-an-address','kitchen','invalid_email'],['a@example.invalid','chef','invalid_role']]){
  const h=harness(),r=await invite(h,'jwt-owner-a',email,role);
  assert.equal(r.status,400);assert.equal(r.body.code,code);assert.ok(!h.calls.some(c=>c.path.includes('invitation')));
 }
 for(const [hint,status] of [['owner_role',403],['already_member',409],['invitation_cooldown',429],['invitation_limit',409]]){
  const r=await invite(harness({rpcError:{code:'42501',message:'x',hint}}),'jwt-admin-a','a@example.invalid','owner');
  assert.equal(r.status,status,hint);assert.equal(r.body.code,hint);assert.equal(typeof r.body.error,'string');
 }
});

test('resend issues a new link with its own idempotency key',async()=>{
 const bad=await call(harness(),'/api/team/invitations/resend',{tenantId:TENANT_A,invitationId:'x'},'jwt-owner-a');
 assert.equal(bad.status,404);
 const h=harness(),r=await call(h,'/api/team/invitations/resend',{tenantId:TENANT_A,invitationId:INVITATION,source:'ai'},'jwt-admin-a');
 assert.equal(r.status,200);assert.equal(r.body.invitation.sendCount,2);
 assert.equal(h.calls.find(c=>c.path==='/rest/v1/rpc/resend_tenant_invitation_v1').body.p_source,'ai');
 assert.equal(h.mails[0].headers['idempotency-key'],`tenant-invitation/${INVITATION}/2`);
 const k=await call(harness(),'/api/team/invitations/resend',{tenantId:TENANT_A,invitationId:INVITATION},'jwt-kitchen-a');
 assert.equal(k.status,403);
});

test('preview: malformed tokens reveal nothing and cause no lookup; valid ones show the invitation',async()=>{
 const h=harness(),bad=await call(h,'/api/invitations/preview',{token:'abc'});
 assert.deepEqual(bad.body,{status:'invalid'});assert.equal(h.calls.length,0);
 const good=await call(h,'/api/invitations/preview',{token:token(7)});
 assert.equal(good.body.status,'pending');assert.equal(good.body.tenantName,'Restaurant A');
 assert.equal(h.calls[0].body.p_token,token(7));
});

test('a new person sets a password: the account gets the invited address, then the membership is created',async()=>{
 const h=harness(),r=await call(h,'/api/invitations/accept',{token:token(3),password:'lange-geheim',email:'attacker@example.invalid'});
 assert.equal(r.status,200);
 assert.deepEqual(r.body,{tenantId:TENANT_A,tenantName:'Restaurant A',role:'kitchen',alreadyMember:false,email:'new.cook@example.invalid'});
 const created=h.calls.find(c=>c.path==='/auth/v1/admin/users');
 assert.deepEqual(created.body,{email:'new.cook@example.invalid',password:'lange-geheim',email_confirm:true});
 assert.deepEqual(h.calls.find(c=>c.path==='/rest/v1/rpc/accept_tenant_invitation_for_user_v1').body,{p_token:token(3),p_user_id:NEW_USER,p_source:'admin_ui'});
 assert.ok(!r.logs.some(l=>l.includes('@')||l.includes(token(3))||l.includes('lange-geheim')));
});

test('an address with an account is sent to sign in; nothing is accepted for it',async()=>{
 const h=harness({accounts:['new.cook@example.invalid']}),r=await call(h,'/api/invitations/accept',{token:token(3),password:'lange-geheim'});
 assert.equal(r.status,409);assert.equal(r.body.code,'account_exists');
 assert.ok(!h.calls.some(c=>c.path.includes('accept_tenant_invitation')));
});

test('expired, invalid and short-password requests create no account; a failed acceptance removes the new one',async()=>{
 const short=harness(),s=await call(short,'/api/invitations/accept',{token:token(3),password:'kurz'});
 assert.equal(s.status,400);assert.equal(short.calls.length,0);
 for(const [status,code] of [['expired','invitation_expired'],['invalid','invitation_invalid']]){
  const h=harness({preview:{status}}),r=await call(h,'/api/invitations/accept',{token:token(3),password:'lange-geheim'});
  assert.equal(r.body.code,code);assert.ok(!h.calls.some(c=>c.path.startsWith('/auth/')),status);
 }
 const h=harness({acceptError:{code:'22023',message:'Invitation expired',hint:'invitation_expired'}});
 const r=await call(h,'/api/invitations/accept',{token:token(3),password:'lange-geheim'});
 assert.equal(r.status,410);assert.deepEqual(h.deleted,[NEW_USER]);
});

// Today's German invitation, byte for byte (before it moved onto packages/messages).
const TODAY_TEXT=(name,role,link,until)=>`Hallo,\n\n${name} lädt dich ein, im Admin-Bereich als ${role} mitzuarbeiten.\n\n`
 +`Einladung ansehen und annehmen:\n${link}\n\n`
 +`Der Link gilt bis ${until} Uhr. Hast du mit dieser E-Mail-Adresse schon ein Konto, meldest du dich an; sonst legst du ein Passwort fest.\n`
 +`Du gehörst erst zum Team, wenn du die Einladung annimmst. Wenn du sie nicht erwartest, ignoriere diese E-Mail einfach.\n`;

test('the German invitation subject and text are byte-identical to today, also for a missing name or an unknown time zone',async()=>{
 const link=`https://admin.koefteman.example/#invite=${token(1)}`;
 const h=harness();await invite(h,'jwt-owner-a','new.cook@example.invalid');
 assert.equal(h.mails[0].body.subject,'Einladung ins Team von Restaurant A');
 assert.equal(h.mails[0].body.text,TODAY_TEXT('Restaurant A','Küche',link,'22. Oktober 2026 um 12:00'));
 const odd=harness({issuedOver:{tenantName:'',timezone:'Mars/Olympus'}});await invite(odd,'jwt-owner-a','new.cook@example.invalid','driver');
 assert.equal(odd.mails[0].body.subject,'Einladung ins Team von Restaurant');
 assert.equal(odd.mails[0].body.text,TODAY_TEXT('Restaurant','Fahrer',link,'22. Oktober 2026 um 12:00'));
 const ny=harness({issuedOver:{tenantName:'Grill\r\nNord',timezone:'America/New_York'}});await invite(ny,'jwt-owner-a','new.cook@example.invalid','owner');
 assert.equal(ny.mails[0].body.subject,'Einladung ins Team von Grill Nord');
 assert.equal(ny.mails[0].body.text,TODAY_TEXT('Grill Nord','Inhaber',link,'22. Oktober 2026 um 06:00'));
});

test('the invitation carries an HTML part with the same text and the link clickable',async()=>{
 const link=`https://admin.koefteman.example/#invite=${token(1)}`;
 const h=harness({issuedOver:{tenantName:'A & B <Grill>'}});await invite(h,'jwt-owner-a','new.cook@example.invalid');
 assert.equal(h.mails[0].body.html,'<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#111">'
  +'<p>Hallo,</p><p>A &amp; B &lt;Grill&gt; lädt dich ein, im Admin-Bereich als Küche mitzuarbeiten.</p>'
  +`<p>Einladung ansehen und annehmen:<br><a href="${link}">${link}</a></p>`
  +'<p>Der Link gilt bis 22. Oktober 2026 um 12:00 Uhr. Hast du mit dieser E-Mail-Adresse schon ein Konto, meldest du dich an; sonst legst du ein Passwort fest.<br>'
  +'Du gehörst erst zum Team, wenn du die Einladung annimmst. Wenn du sie nicht erwartest, ignoriere diese E-Mail einfach.</p></div>');
 assert.equal(h.mails[0].body.subject,'Einladung ins Team von A & B <Grill>');
});

test('the invitation is rendered in the language the inviter picked; without one, or when it cannot be read, in German',async()=>{
 const german=harness();const g=await invite(german,'jwt-owner-a','new.cook@example.invalid');
 assert.ok(german.calls.some(c=>c.path==='/rest/v1/tenant_invitations'),'locale not looked up');
 assert.ok(!g.logs.some(l=>/message_(fallback|locale_unavailable)/.test(l)));
 // Only German is in the catalog yet: a picked language falls back to German and says so, without content.
 const tr=harness({locale:'tr'}),r=await invite(tr,'jwt-owner-a','new.cook@example.invalid');
 assert.equal(r.status,200);
 assert.deepEqual([tr.mails[0].body.subject,tr.mails[0].body.text,tr.mails[0].body.html],[german.mails[0].body.subject,german.mails[0].body.text,german.mails[0].body.html]);
 const fallback=r.logs.filter(l=>l.includes('message_fallback')).map(l=>JSON.parse(l));
 assert.deepEqual(fallback,[{event:'message_fallback',level:'warn',key:'invitation',locale:'tr',reason:'unsupported_locale'}]);
 for(const status of [500,404]){
  const down=harness({localeStatus:status}),d=await invite(down,'jwt-owner-a','new.cook@example.invalid');
  assert.equal(d.status,200);assert.equal(down.mails[0].body.text,german.mails[0].body.text);
  assert.ok(d.logs.some(l=>JSON.parse(l).event==='message_locale_unavailable'&&JSON.parse(l).reason===`status_${status}`));
 }
 const resend=harness({locale:'de'});await call(resend,'/api/team/invitations/resend',{tenantId:TENANT_A,invitationId:INVITATION},'jwt-owner-a');
 assert.ok(resend.calls.some(c=>c.path==='/rest/v1/tenant_invitations'));
 assert.equal(resend.mails[0].body.text,german.mails[0].body.text);
});

test('a locale lookup that hangs delays the invitation by about two seconds at most, then it goes out in German',{timeout:5000},async()=>{
 const german=harness();await invite(german,'jwt-owner-a','new.cook@example.invalid');
 const hung=harness({localeHangs:true}),started=Date.now(),r=await invite(hung,'jwt-owner-a','new.cook@example.invalid');
 assert.ok(Date.now()-started<3500,'the lookup held the mail back too long');
 assert.equal(r.status,200);assert.equal(hung.mails.length,1);
 assert.deepEqual([hung.mails[0].body.subject,hung.mails[0].body.text],[german.mails[0].body.subject,german.mails[0].body.text]);
 assert.ok(r.logs.some(l=>JSON.parse(l).event==='message_locale_unavailable'&&JSON.parse(l).reason==='unreachable'));
});
