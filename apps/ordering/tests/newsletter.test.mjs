// Newsletter with double opt-in (docs/KUNDEN_NEWSLETTER.md): the ordering Worker mails the confirmation link through
// Resend after request_newsletter_subscription_v1 allowed it (POST /api/newsletter/subscribe), answers the same whether
// an address is new or already on the list, and confirms or unsubscribes with the token of the e-mail, without login
// (/api/newsletter/confirm, /api/newsletter/unsubscribe, also as one-click List-Unsubscribe). Address and tokens never
// reach a log. The shop's client module and views. Mocked Supabase and Resend; no network, no real mail. The RPCs
// themselves are tested in supabase/tests/customers_newsletter.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {loadWorker} from './load-worker.mjs';
import {loadModule} from '../../admin/tests/load-module.mjs';

const worker=await loadWorker();
const mail=await loadModule('../../ordering/src/newsletterMail.ts');
const client=await loadModule('../../ordering/src/newsletter.ts');
const views=await loadModule('../../ordering/src/NewsletterViews.tsx');
const legal=await loadModule('../../ordering/src/LegalViews.tsx');
const require=createRequire(new URL('../package.json',import.meta.url));
const {createElement:h}=require('react');
const {renderToStaticMarkup}=require('react-dom/server');

const RESEND_KEY='re_mock_0123456789abcdef';
const env={PAYMENT_MODE:'test',SUPABASE_URL:'https://supabase.mock',SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 RESEND_API_KEY:RESEND_KEY,NEWSLETTER_FROM:'Plattform <news@platform.example>',ASSETS:{fetch:()=>new Response('asset')}};
const TENANT='22222222-2222-4222-8222-222222222222';
const SUBSCRIBER='44444444-4444-4444-8444-444444444444';
const TOKEN='a'.repeat(64);
const UNSUB='b'.repeat(32)+'c'.repeat(64);
const IP='198.51.100.77';
const SHOP='https://koefteman.example';
const EMAIL='kundin@example.invalid';
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const requested=(over={})=>ok({status:'send',subscriberId:SUBSCRIBER,email:EMAIL,token:TOKEN,unsubscribeToken:UNSUB,
 expiresAt:'2026-10-30T10:00:00Z',requestCount:2,tenantName:'Köfteman',timezone:'Europe/Berlin',
 sender:{name:'Köfteman',email:'news@koefteman.example',replyTo:'hallo@koefteman.example'},...over});

// One request against the Worker. replies maps an rpc name or 'resend' to a Response factory.
async function call(path,{method='POST',body={tenantId:TENANT,email:` ${EMAIL} `,source:'checkout',consentVersion:'nl-2026-10-28'},headers={},
 environment=env,replies={}}={}){
 const calls=[],logs=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(String(input)),hdrs=Object.fromEntries(new Headers(init.headers).entries());
  let key;
  if(url.host==='supabase.mock'&&url.pathname.startsWith('/rest/v1/rpc/'))key=url.pathname.slice('/rest/v1/rpc/'.length);
  else if(url.href==='https://supabase.mock/auth/v1/user')key='auth_user';
  else if(url.href==='https://api.resend.com/emails')key='resend';
  else throw new Error('unexpected request '+url.href);
  const entry={key,url,headers:hdrs,body:init.body?JSON.parse(init.body):null};calls.push(entry);
  const reply=replies[key]??(key==='request_newsletter_subscription_v1'?requested:key==='resend'?()=>ok({id:'re_1'}):null);
  if(!reply)throw new Error('unexpected request '+key);
  return reply(entry);
 };
 console.log=console.warn=console.error=line=>logs.push(String(line));
 try{
  const init={method,headers:{'cf-ray':'8b1c2d3e4f5a6b7c-FRA','cf-connecting-ip':IP,origin:SHOP,'content-type':'application/json',...headers}};
  if(body!==undefined&&method!=='GET')init.body=typeof body==='string'?body:JSON.stringify(body);
  const res=await worker.fetch(new Request(`${SHOP}${path}`,init),environment);
  return {status:res.status,headers:res.headers,body:await res.json(),calls,logs,mails:calls.filter(c=>c.key==='resend')};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}
const subscribe=opts=>call('/api/newsletter/subscribe',opts);
// Neither the answer nor the log carries a token or the Resend key; the log never the address.
const noSecrets=r=>{
 const body=JSON.stringify(r.body),logs=r.logs.join('\n');
 for(const secret of [TOKEN,UNSUB,RESEND_KEY])assert.ok(!body.includes(secret),`answer leaks ${secret}`);
 for(const secret of [TOKEN,UNSUB,RESEND_KEY,EMAIL,'kundin',IP])assert.ok(!logs.includes(secret),`log leaks ${secret}`);
};

// ---------- sign-up ----------
test('a sign-up: the database decides, one confirmation e-mail through Resend with link, expiry and unsubscribe link',async()=>{
 const r=await subscribe();
 assert.equal(r.status,200);assert.deepEqual(r.body,{status:'check_mail'});assert.equal(r.headers.get('cache-control'),'no-store');
 assert.deepEqual(r.calls.map(c=>c.key),['request_newsletter_subscription_v1','resend']);
 const [rpc,sent]=r.calls;
 assert.deepEqual(rpc.body,{p_tenant_id:TENANT,p_email:EMAIL,p_source:'checkout',p_consent_version:'nl-2026-10-28',p_client_ip:IP});
 assert.equal(rpc.headers.authorization,'Bearer service-mock');
 assert.equal(sent.headers.authorization,`Bearer ${RESEND_KEY}`);
 assert.equal(sent.headers['idempotency-key'],`newsletter-confirmation/${SUBSCRIBER}/2`);
 assert.equal(sent.body.from,'"Köfteman" <news@koefteman.example>');assert.deepEqual(sent.body.to,[EMAIL]);assert.equal(sent.body.reply_to,'hallo@koefteman.example');
 assert.equal(sent.body.subject,'Bitte bestätige deine Newsletter-Anmeldung bei Köfteman');
 assert.ok(sent.body.text.includes(`${SHOP}/newsletter/bestaetigen#token=${TOKEN}`),'confirm link');
 assert.ok(sent.body.text.includes(`Abmelden: ${SHOP}/newsletter/abmelden#token=${UNSUB}`),'unsubscribe link in every mail');
 assert.match(sent.body.text,/Der Link gilt bis 30\. Oktober 2026 um 11:00 Uhr\./);
 assert.ok(sent.body.html.includes(`href="${SHOP}/newsletter/bestaetigen#token=${TOKEN}"`)&&sent.body.html.includes(`href="${SHOP}/newsletter/abmelden#token=${UNSUB}"`),'html links');
 assert.deepEqual(sent.body.headers,{'List-Unsubscribe':`<${SHOP}/api/newsletter/unsubscribe?token=${UNSUB}>`,'List-Unsubscribe-Post':'List-Unsubscribe=One-Click'});
 noSecrets(r);
 const line=JSON.parse(r.logs.find(l=>l.includes('"api_request"')));
 assert.equal(line.route,'/api/newsletter/subscribe');assert.equal(line.status,200);assert.equal(line.tenantId,TENANT);
});

test('already confirmed: the same answer, no e-mail',async()=>{
 const r=await subscribe({replies:{request_newsletter_subscription_v1:()=>ok({status:'skip'})}});
 assert.equal(r.status,200);assert.deepEqual(r.body,{status:'check_mail'});assert.equal(r.mails.length,0);
});

test('sender: the restaurant\'s verified address, else NEWSLETTER_FROM, else nothing is sent and the sign-up says so',async()=>{
 const fallback=await subscribe({replies:{request_newsletter_subscription_v1:()=>requested({sender:{name:'Köfteman',email:null,replyTo:null}})}});
 assert.equal(fallback.status,200);assert.equal(fallback.mails[0].body.from,'Plattform <news@platform.example>');assert.equal(fallback.mails[0].body.reply_to,undefined);
 const none=await subscribe({environment:{...env,NEWSLETTER_FROM:undefined},replies:{request_newsletter_subscription_v1:()=>requested({sender:null})}});
 assert.equal(none.status,503);assert.equal(none.mails.length,0);assert.match(none.body.error,/nicht verschickt/);
 assert.ok(none.logs.some(l=>l.includes('"newsletter_mail"')&&l.includes('sender_missing')));noSecrets(none);
 for(const resend of [()=>ok({name:'validation_error'},422),()=>Promise.reject(new TypeError('network down'))]){
  const r=await subscribe({replies:{resend}});
  assert.equal(r.status,502);assert.match(r.body.error,/Bestätigungs-E-Mail konnte nicht verschickt werden/);noSecrets(r);
 }
 assert.equal((await subscribe({environment:{...env,RESEND_API_KEY:undefined}})).status,503);
});

test('refusals: input, origin, method, switched off, old consent text, rate limit, database down; nothing is mailed',async()=>{
 const cases=[
  [{body:{tenantId:'x',email:EMAIL,source:'checkout',consentVersion:'v'}},400],
  [{body:{tenantId:TENANT,email:EMAIL,source:'admin_ui',consentVersion:'v'}},400],
  [{body:{tenantId:TENANT,email:EMAIL,source:'checkout'}},400],
  [{body:{tenantId:TENANT,email:'kein-at',source:'checkout',consentVersion:'v'}},400],
  [{body:'not json'},400],
  [{headers:{origin:'https://evil.example'}},403],
  [{headers:{origin:'','sec-fetch-site':'cross-site'}},403],
  [{method:'GET'},405],
 ];
 for(const [opts,status] of cases){const r=await subscribe(opts);assert.equal(r.status,status,JSON.stringify(opts));assert.equal(r.calls.length,0)}
 for(const [answer,status,code] of [[{status:'disabled'},404,'disabled'],[{status:'outdated_consent'},409,'outdated_consent'],[{status:'invalid_email'},400,'invalid_email']]){
  const r=await subscribe({replies:{request_newsletter_subscription_v1:()=>ok(answer)}});
  assert.equal(r.status,status);assert.equal(r.body.code,code);assert.equal(r.mails.length,0);
 }
 const limited=await subscribe({replies:{request_newsletter_subscription_v1:()=>ok({status:'rate_limited',retryAfterSeconds:120})}});
 assert.equal(limited.status,429);assert.equal(limited.headers.get('retry-after'),'120');assert.equal(limited.mails.length,0);
 for(const reply of [()=>ok({message:'down'},503),()=>new Response('not json'),()=>Promise.reject(new TypeError('down')),()=>ok({status:'send',token:'short'})]){
  const r=await subscribe({replies:{request_newsletter_subscription_v1:reply}});
  assert.equal(r.status,503);assert.equal(r.mails.length,0);noSecrets(r);
 }
});

// ---------- sign-up from the customer account (tab Newsletter) ----------
const USER='55555555-5555-4555-8555-555555555555';
const ACCESS='eyJhbGciOiJIUzI1NiJ9.customer-session.signature';
const ACCOUNT_EMAIL='konto@example.invalid';
const fromAccount=(over={})=>subscribe({body:{tenantId:TENANT,email:'jemand-anders@example.invalid',source:'account',consentVersion:'nl-2026-10-28'},
 headers:{authorization:`Bearer ${ACCESS}`},...over});
test('account sign-up: the verified account address, the account logged, the same request and confirmation e-mail',async()=>{
 const r=await fromAccount({replies:{auth_user:()=>ok({id:USER,email:` ${ACCOUNT_EMAIL} `,email_confirmed_at:'2026-10-01T10:00:00Z'}),
  request_newsletter_subscription_v1:()=>requested({email:ACCOUNT_EMAIL})}});
 assert.equal(r.status,200);assert.deepEqual(r.body,{status:'check_mail'});
 assert.deepEqual(r.calls.map(c=>c.key),['auth_user','request_newsletter_subscription_v1','resend']);
 assert.equal(r.calls[0].headers.authorization,`Bearer ${ACCESS}`);
 assert.deepEqual(r.calls[1].body,{p_tenant_id:TENANT,p_email:ACCOUNT_EMAIL,p_source:'account',p_consent_version:'nl-2026-10-28',p_client_ip:IP,p_actor_user_id:USER},
  'never the address from the request');
 assert.deepEqual(r.mails[0].body.to,[ACCOUNT_EMAIL]);
 assert.ok(r.mails[0].body.text.includes(`${SHOP}/newsletter/bestaetigen#token=${TOKEN}`),'double opt-in link');
 assert.ok(!r.logs.join('\n').includes(ACCOUNT_EMAIL)&&!r.logs.join('\n').includes(ACCESS),'no address or token in the log');
});
test('account sign-up refusals: no or revoked session, unconfirmed address, Auth down; nothing requested or mailed',async()=>{
 const none=await fromAccount({headers:{}});
 assert.equal(none.status,401);assert.equal(none.calls.length,0);
 const revoked=await fromAccount({replies:{auth_user:()=>ok({message:'invalid'},401)}});
 assert.equal(revoked.status,401);assert.deepEqual(revoked.calls.map(c=>c.key),['auth_user']);
 const unconfirmed=await fromAccount({replies:{auth_user:()=>ok({id:USER,email:ACCOUNT_EMAIL,email_confirmed_at:null})}});
 assert.equal(unconfirmed.status,409);assert.equal(unconfirmed.body.code,'email_unconfirmed');assert.deepEqual(unconfirmed.calls.map(c=>c.key),['auth_user']);
 const down=await fromAccount({replies:{auth_user:()=>ok({},500)}});
 assert.equal(down.status,503);assert.deepEqual(down.calls.map(c=>c.key),['auth_user']);
 const limited=await fromAccount({replies:{auth_user:()=>ok({id:USER,email:ACCOUNT_EMAIL,email_confirmed_at:'2026-10-01T10:00:00Z'}),
  request_newsletter_subscription_v1:()=>ok({status:'rate_limited',retryAfterSeconds:60})}});
 assert.equal(limited.status,429);assert.equal(limited.mails.length,0);
 // A shop or checkout sign-up never asks Auth and never names an account.
 const shop=await subscribe({headers:{authorization:`Bearer ${ACCESS}`}});
 assert.deepEqual(shop.calls.map(c=>c.key),['request_newsletter_subscription_v1','resend']);assert.equal('p_actor_user_id' in shop.calls[0].body,false);
});

// ---------- confirm and unsubscribe ----------
test('confirm with the token of the e-mail: no login, the database answers, the status maps to HTTP',async()=>{
 for(const [answer,status] of [[{status:'confirmed',tenantName:'Köfteman'},200],[{status:'already_confirmed',tenantName:'Köfteman'},200],
  [{status:'expired',tenantName:'Köfteman'},410],[{status:'invalid'},404]]){
  const r=await call('/api/newsletter/confirm',{body:{token:TOKEN},headers:{origin:''},replies:{confirm_newsletter_subscription_v1:()=>ok(answer)}});
  assert.equal(r.status,status);assert.equal(r.body.status,answer.status);
  assert.deepEqual(r.calls[0].body,{p_token:TOKEN,p_client_ip:IP});noSecrets(r);
 }
 const bad=await call('/api/newsletter/confirm',{body:{token:'x'}});
 assert.equal(bad.status,404);assert.equal(bad.calls.length,0);
 assert.equal((await call('/api/newsletter/confirm',{method:'GET'})).status,405);
 assert.equal((await call('/api/newsletter/confirm',{body:{token:TOKEN},replies:{confirm_newsletter_subscription_v1:()=>ok({},500)}})).status,503);
});

test('unsubscribe: the page posts the token, a mail program\'s one-click posts to the header link; both without login',async()=>{
 const page=await call('/api/newsletter/unsubscribe',{body:{token:UNSUB},replies:{unsubscribe_newsletter_v1:()=>ok({status:'unsubscribed',tenantName:'Köfteman'})}});
 assert.equal(page.status,200);assert.deepEqual(page.body,{status:'unsubscribed',tenantName:'Köfteman'});
 assert.deepEqual(page.calls[0].body,{p_token:UNSUB,p_source:'unsubscribe_link',p_client_ip:IP});noSecrets(page);
 const oneClick=await call(`/api/newsletter/unsubscribe?token=${UNSUB}`,{body:'List-Unsubscribe=One-Click',
  headers:{origin:'','content-type':'application/x-www-form-urlencoded','sec-fetch-site':'cross-site'},
  replies:{unsubscribe_newsletter_v1:()=>ok({status:'already_unsubscribed',tenantName:'Köfteman'})}});
 assert.equal(oneClick.status,200);assert.equal(oneClick.calls[0].body.p_source,'one_click');noSecrets(oneClick);
 const line=JSON.parse(oneClick.logs.find(l=>l.includes('"api_request"')));
 assert.equal(line.route,'/api/newsletter/unsubscribe');assert.ok(!JSON.stringify(line).includes(UNSUB));
 assert.equal((await call('/api/newsletter/unsubscribe',{body:{token:TOKEN}})).status,404,'a confirmation token does not unsubscribe');
 assert.equal((await call('/api/newsletter/unsubscribe',{body:{token:UNSUB},replies:{unsubscribe_newsletter_v1:()=>ok({status:'invalid'})}})).status,404);
});

test('cron: every run purges unconfirmed addresses and old read-log entries and logs the counts only',async()=>{
 const logs=[],calls=[];const original=globalThis.fetch,log=console.log,error=console.error;
 globalThis.fetch=async input=>{calls.push(String(input));
  return String(input).endsWith('/purge_newsletter_v1')?ok({subscribers:2,accessEvents:5}):ok({deleted:0,events:0})};
 console.log=console.error=line=>logs.push(JSON.parse(String(line)));
 try{const pending=[];await worker.scheduled({},env,{waitUntil:p=>pending.push(p)});await Promise.all(pending)}
 finally{globalThis.fetch=original;console.log=log;console.error=error}
 assert.ok(calls.includes('https://supabase.mock/rest/v1/rpc/purge_newsletter_v1'));
 assert.deepEqual(logs.filter(l=>l.job==='newsletter_purge').map(l=>[l.outcome,l.counts]),[['ok',{subscribers:2,accessEvents:5}]]);
});

// ---------- mail, client module and views ----------
test('mail: sender rules, links, escaping and a time zone fallback',()=>{
 assert.equal(mail.newsletterFrom({name:'A "B" <C>',email:'news@a.example'},'X').from,'"A B C" <news@a.example>');
 assert.equal(mail.newsletterFrom({name:'A',email:'kein-at'},'A','P <p@x.example>').from,'P <p@x.example>');
 assert.equal(mail.newsletterFrom(null,'A',' '),null);
 const links=mail.newsletterLinks('https://shop.example/',TOKEN,UNSUB);
 assert.equal(links.confirm,`https://shop.example/newsletter/bestaetigen#token=${TOKEN}`);
 const m=mail.confirmationMail({tenantName:'<Köfte & Co>\n',timezone:'Mars/Olympus',expiresAt:'2026-10-30T10:00:00Z'},links);
 assert.equal(m.subject,'Bitte bestätige deine Newsletter-Anmeldung bei <Köfte & Co>');
 assert.ok(m.html.includes('&lt;KÖFTE &amp; CO&gt;')&&!m.html.includes('<Köfte'),'escaped');
 assert.match(m.text,/30\. Oktober 2026 um 11:00 Uhr/);
});

test('client: routes, tokens from the fragment, sign-up and link calls, messages',async()=>{
 assert.equal(client.newsletterRoute('/newsletter/'),'form');assert.equal(client.newsletterRoute('/Newsletter/Bestaetigen'),'confirm');
 assert.equal(client.newsletterRoute('/newsletter/abmelden'),'unsubscribe');assert.equal(client.newsletterRoute('/agb'),null);
 assert.equal(client.newsletterToken(`#token=${TOKEN}`,'confirm'),TOKEN);assert.equal(client.newsletterToken(`#token=${TOKEN}`,'unsubscribe'),null);
 assert.equal(client.newsletterToken(`#token=${UNSUB}`,'unsubscribe'),UNSUB);assert.equal(client.newsletterToken('#x=1','confirm'),null);
 const rpc=answer=>({rpc:async(name,args)=>{assert.equal(name,'get_newsletter_signup_v1');assert.deepEqual(args,{p_tenant_id:TENANT});return answer}});
 assert.deepEqual(await client.loadNewsletterSignup(rpc({data:{enabled:true,consentVersion:'v1',consentText:'Text'},error:null}),TENANT),{enabled:true,consentVersion:'v1',consentText:'Text'});
 assert.deepEqual(await client.loadNewsletterSignup(rpc({data:{enabled:true},error:null}),TENANT),{enabled:false});
 assert.deepEqual(await client.loadNewsletterSignup(rpc({data:null,error:{message:'x'}}),TENANT),{enabled:false});
 const sent=[];const fetchOk=async(url,init)=>{sent.push([url,init]);return ok({status:'check_mail'})};
 assert.deepEqual(await client.subscribeNewsletter(fetchOk,{tenantId:TENANT,email:' a@b.example ',source:'checkout',consentVersion:'v1'},true),{ok:true});
 assert.equal(sent[0][0],'/api/newsletter/subscribe');assert.equal(sent[0][1].keepalive,true);
 assert.deepEqual(JSON.parse(sent[0][1].body),{tenantId:TENANT,email:'a@b.example',source:'checkout',consentVersion:'v1'});
 assert.deepEqual(await client.subscribeNewsletter(async()=>ok({error:'Zu viele'},429),{tenantId:TENANT,email:'a@b.example',source:'shop_form',consentVersion:'v1'}),{ok:false,error:'Zu viele'});
 assert.deepEqual(await client.subscribeNewsletter(async()=>{throw new TypeError('offline')},{tenantId:TENANT,email:'a',source:'shop_form',consentVersion:'v1'}),{ok:false,error:client.NEWSLETTER_UNAVAILABLE});
 assert.deepEqual(await client.confirmNewsletter(async()=>ok({status:'expired',tenantName:'K'},410),TOKEN),{status:'expired',tenantName:'K'});
 assert.deepEqual(await client.unsubscribeNewsletter(async()=>ok({error:'down'},503),UNSUB),{status:'unavailable',tenantName:null});
 assert.match(client.tokenMessage({status:'confirmed',tenantName:'Köfteman'}).text,/Newsletter von Köfteman/);
 assert.equal(client.tokenMessage({status:'invalid',tenantName:null}).title,'Link ungültig.');
});

test('views: the consent checkbox is never checked in advance and links the privacy policy; the footer link only when offered',()=>{
 const signup={enabled:true,consentVersion:'v1',consentText:'Ja, ich möchte den Newsletter. Details in der Datenschutzerklärung.'};
 const html=renderToStaticMarkup(h(views.NewsletterConsent,{signup,checked:false,onChange:()=>{}}));
 assert.ok(html.includes('type="checkbox"')&&!html.includes('checked'),'unchecked: '+html);
 assert.ok(html.includes('Ja, ich möchte den Newsletter. Details in der <a href="/datenschutz" target="_blank" rel="noopener noreferrer">Datenschutzerklärung</a>.'),html);
 assert.ok(renderToStaticMarkup(h(views.NewsletterConsent,{signup:{...signup,consentText:'Anderer Text'},checked:true,onChange:()=>{}})).includes('Anderer Text'));
 assert.ok(!renderToStaticMarkup(h(legal.SiteFooter)).includes('/newsletter'));
 assert.ok(renderToStaticMarkup(h(legal.SiteFooter,{newsletter:true})).includes('<a href="/newsletter">Newsletter</a>'));
});
