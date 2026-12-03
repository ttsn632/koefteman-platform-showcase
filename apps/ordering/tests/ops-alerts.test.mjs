// DEV-017: alert cron of the ordering Worker: thresholds, dedupe/backoff and the German summary mail
// (mocked Supabase and Resend, no network). The database hands over snapshot, settings and dedupe state
// (begin_ops_alert_run_v1) and stores the new state (finish_ops_alert_run_v1).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {loadWorker} from './load-worker.mjs';

const worker=await loadWorker();

const env={PAYMENT_MODE:'test',SUPABASE_URL:'https://supabase.mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',RESEND_API_KEY:'re_mock',
 OPS_ALERTS_ENABLED:'true',ASSETS:{fetch:()=>new Response('asset')}};
const T1='11111111-1111-4111-8111-111111111111',T2='22222222-2222-4222-8222-222222222222';
const THRESHOLDS={checkoutStuckMinutes:30,checkoutStuckCount:1,checkoutNeedsReviewCount:1,paymentAlertsOpenCount:1,outboxFailedCount:1,
 outboxStuckMinutes:90,outboxStuckCount:1,ordersUnacknowledgedMinutes:20,ordersUnacknowledgedCount:1,reconciliationOverdueMinutes:15,
 reconciliationOverdueCount:1,jobStaleMinutes:20,repeatMinutes:60,maxRepeatMinutes:1440};
const zero={checkoutStuck:0,checkoutNeedsReview:0,paymentAlertsOpen:0,outboxFailed:0,outboxStuck:0,ordersUnacknowledged:0,reconciliationOverdue:0};
const tenant=(id,name,health,alertEmail=null,failed={})=>({tenantId:id,name,timezone:'Europe/Berlin',alertEmail,alertFailedCount:0,alertFailedAt:null,
 ...failed,health:{...zero,...health}});
const ago=minutes=>new Date(Date.now()-minutes*60000).toISOString();
const sent=(key,lastValue,minutesAgo,sentCount=1)=>({key,lastValue,firstSeenAt:ago(minutesAgo+5),lastSentAt:ago(minutesAgo),sentCount});
const run=(over={})=>({runId:'99999999-9999-4999-8999-999999999999',testRequested:false,
 settings:{recipients:['operator@example.test'],sender:'Plattform-Alarm <alarm@example.test>',timezone:'Europe/Berlin',thresholds:THRESHOLDS},
 jobs:{notificationSweeperLastRunAt:ago(2)},tenants:[],state:[],...over});
const ok=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});

// locale: what message_locale_for_v1 answers for a tenant's alert address (a value or a function returning a Response).
async function alerts(begin,{over={},resend=()=>ok({id:'re_1'}),finish=()=>ok(true),locale='de'}={}){
 const previous={fetch:globalThis.fetch,log:console.log,warn:console.warn,error:console.error};
 const mails=[],finished=[],logs=[],calls=[],locales=[];
 globalThis.fetch=async(url,init={})=>{
  url=String(url);if(!/\/rpc\/(purge_phone_verification_codes_v1|purge_newsletter_v1|purge_tracking_consent_v1|purge_student_data_v1)$/.test(url))calls.push(url);
  if(url.endsWith('/rpc/begin_ops_alert_run_v1'))return typeof begin==='function'?begin():ok(begin);
  if(url.endsWith('/rpc/finish_ops_alert_run_v1')){finished.push(JSON.parse(init.body));return finish()}
  if(url.endsWith('/rpc/message_locale_for_v1')){locales.push(JSON.parse(init.body));return typeof locale==='function'?locale():ok(locale)}
  if(url.endsWith('/rpc/claim_due_order_notifications_v1')||url.endsWith('/rpc/claim_checkout_reconciliation_v1'))return ok([]);
  // Every cron run also purges expired SMS codes (phone-verification.test.mjs) and unconfirmed newsletter addresses.
  if(url.endsWith('/rpc/purge_phone_verification_codes_v1'))return ok({deleted:0});
  if(url.endsWith('/rpc/purge_newsletter_v1'))return ok({subscribers:0,accessEvents:0});
  if(url.endsWith('/rpc/purge_tracking_consent_v1'))return ok({events:0});
  if(url.endsWith('/rpc/purge_student_data_v1'))return ok({statuses:0,raffleEntries:0});
  if(url==='https://api.resend.com/emails'){mails.push({headers:init.headers,...JSON.parse(init.body)});return resend(mails.at(-1))}
  throw new Error('unexpected '+url);
 };
 for(const level of ['log','warn','error'])console[level]=line=>logs.push({level,...JSON.parse(line)});
 try{
  const pending=[];
  await worker.scheduled({},{...env,...over},{waitUntil:p=>pending.push(p)});
  await Promise.all(pending);
  const summary=logs.findLast(l=>l.job==='ops_alerts');
  return {mails,finished,logs,summary,calls,locales,state:finished[0]?.p_state};
 }finally{Object.assign(globalThis,{fetch:previous.fetch});Object.assign(console,{log:previous.log,warn:previous.warn,error:previous.error})}
}

test('alerts are off unless OPS_ALERTS_ENABLED is true',async()=>{
 for(const value of [undefined,'false','1','TRUE']){
  const {calls}=await alerts(run(),{over:{OPS_ALERTS_ENABLED:value}});
  assert.deepEqual(calls,[]);
 }
});

test('new signals: one German summary to the platform recipients, state records the send',async()=>{
 const {mails,state,summary,finished}=await alerts(run({tenants:[tenant(T1,'Köfteman',{checkoutStuck:2,outboxFailed:1})]}));
 assert.equal(mails.length,1);
 const [mail]=mails;
 assert.deepEqual(mail.to,['operator@example.test']);
 assert.equal(mail.from,'Plattform-Alarm <alarm@example.test>');
 assert.equal(mail.subject,'Plattform-Alarm: 2 offene Punkte');
 assert.match(mail.text,/• Köfteman: Online-Zahlungen ohne Abschluss seit über 30 Min\.: 2 \(neu\)/);
 assert.match(mail.text,/• Köfteman: Bestell-E-Mails endgültig fehlgeschlagen \(letzte 24 Std\.\): 1 \(neu\)/);
 assert.match(mail.text,/ops_platform_health_v1/);
 assert.equal(mail.headers['idempotency-key'],'ops-alert/99999999-9999-4999-8999-999999999999/platform');
 assert.equal(mail.headers.authorization,'Bearer re_mock');
 assert.deepEqual(state.map(s=>[s.key,s.lastValue,s.sentCount,typeof s.lastSentAt]),
  [[`p:${T1}:checkoutstuck`,2,1,'string'],[`p:${T1}:outboxfailed`,1,1,'string']]);
 assert.equal(finished[0].p_run_id,'99999999-9999-4999-8999-999999999999');
 assert.equal(finished[0].p_test_sent,false);
 assert.deepEqual(summary.counts,{active:2,due:2,mailsSent:1,mailFailed:0,tenantMailFailed:0,tenantMailDeferred:0,unaddressed:0,resolved:0});
 assert.equal(summary.level,'info');
});

test('thresholds: below the count, a disabled signal (0) and a zero snapshot send nothing',async()=>{
 const health={checkoutStuck:2,checkoutNeedsReview:1,outboxStuck:0};
 const thresholds={...THRESHOLDS,checkoutStuckCount:3,checkoutNeedsReviewCount:0};
 const {mails,state}=await alerts(run({tenants:[tenant(T1,'Köfteman',health)],settings:{...run().settings,thresholds}}));
 assert.equal(mails.length,0);
 assert.deepEqual(state,[]);
 const raised=await alerts(run({tenants:[tenant(T1,'Köfteman',{checkoutStuck:3})],settings:{...run().settings,thresholds}}));
 assert.equal(raised.mails.length,1);
});

test('dedupe: an unchanged signal is not mailed again before the repeat interval',async()=>{
 const key=`p:${T1}:checkoutstuck`,previous=sent(key,2,10);
 const {mails,state,summary}=await alerts(run({tenants:[tenant(T1,'Köfteman',{checkoutStuck:2})],state:[previous]}));
 assert.equal(mails.length,0);
 assert.deepEqual(state,[previous],'state is kept as it was');
 assert.equal(summary.counts.due,0);
 // A lower count is not news either.
 assert.equal((await alerts(run({tenants:[tenant(T1,'Köfteman',{checkoutStuck:1})],state:[previous]}))).mails.length,0);
});

test('a rising count is mailed at once and marked as gestiegen',async()=>{
 const key=`p:${T1}:checkoutstuck`;
 const {mails,state}=await alerts(run({tenants:[tenant(T1,'Köfteman',{checkoutStuck:3})],state:[sent(key,2,10)]}));
 assert.equal(mails.length,1);
 assert.match(mails[0].text,/: 3 \(gestiegen\)/);
 assert.deepEqual([state[0].lastValue,state[0].sentCount],[3,2]);
});

test('backoff: reminders after 60, 120, 240 … minutes, capped at maxRepeatMinutes',async()=>{
 const key=`p:${T1}:checkoutstuck`,tenants=[tenant(T1,'Köfteman',{checkoutStuck:2})];
 const due=async(minutesAgo,sentCount,thresholds=THRESHOLDS)=>
  (await alerts(run({tenants,state:[sent(key,2,minutesAgo,sentCount)],settings:{...run().settings,thresholds}}))).mails.length===1;
 assert.equal(await due(59,1),false);
 assert.equal(await due(61,1),true);
 assert.equal(await due(119,2),false);
 assert.equal(await due(121,2),true);
 assert.equal(await due(200,3),false);
 assert.equal(await due(241,3),true);
 assert.equal(await due(1439,9),false);
 assert.equal(await due(1441,9),true,'never later than maxRepeatMinutes');
 const reminder=await alerts(run({tenants,state:[sent(key,2,61,1)]}));
 assert.match(reminder.mails[0].text,/: 2 \(weiterhin\)/);
 assert.equal(reminder.state[0].sentCount,2);
});

test('a cleared signal is forgotten, so its next occurrence alerts at once',async()=>{
 const key=`p:${T1}:checkoutstuck`;
 const {mails,state,summary}=await alerts(run({tenants:[],state:[sent(key,2,10)]}));
 assert.equal(mails.length,0);
 assert.deepEqual(state,[]);
 assert.equal(summary.counts.resolved,1);
});

test('a tenant alert e-mail gets its own signals only; the platform still gets everything',async()=>{
 const {mails,state}=await alerts(run({tenants:[tenant(T1,'Köfteman',{ordersUnacknowledged:1},'kueche@example.test'),tenant(T2,'Zweite Küche',{outboxStuck:4})]}));
 assert.equal(mails.length,2);
 const platform=mails.find(m=>m.to[0]==='operator@example.test'),own=mails.find(m=>m.to[0]==='kueche@example.test');
 assert.equal(platform.subject,'Plattform-Alarm: 2 offene Punkte');
 assert.match(platform.text,/Köfteman: Bestellungen seit über 20 Min\. nicht angenommen: 1/);
 assert.match(platform.text,/Zweite Küche: Bestell-E-Mails seit über 90 Min\. nicht zugestellt: 4/);
 assert.equal(own.subject,'Hinweis für Köfteman: 1 offener Punkt');
 assert.match(own.text,/• Bestellungen seit über 20 Min\. nicht angenommen: 1 \(neu\)/);
 assert.doesNotMatch(own.text,/Zweite Küche|ops_platform_health_v1/);
 assert.equal(own.headers['idempotency-key'],`ops-alert/99999999-9999-4999-8999-999999999999/tenant:${T1}`);
 assert.deepEqual(state.map(s=>s.key).sort(),[`p:${T1}:ordersunacknowledged`,`p:${T2}:outboxstuck`,`t:${T1}:ordersunacknowledged`]);
});

test('a failed send keeps the signal due for the next run and is logged as an error',async()=>{
 const {mails,state,summary}=await alerts(run({tenants:[tenant(T1,'Köfteman',{checkoutStuck:1})]}),{resend:()=>ok({name:'validation_error'},403)});
 assert.equal(mails.length,1);
 assert.deepEqual(state.map(s=>[s.lastSentAt,s.sentCount]),[[null,0]]);
 assert.deepEqual([summary.level,summary.errorClass,summary.reason,summary.counts.mailFailed],['error','mail_failed','resend_403',1]);
 const unconfigured=await alerts(run({tenants:[tenant(T1,'Köfteman',{checkoutStuck:1})]}),{over:{RESEND_API_KEY:undefined}});
 assert.equal(unconfigured.mails.length,0);
 assert.equal(unconfigured.summary.reason,'not_configured');
});

const toFieldError={statusCode:422,name:'validation_error',message:'Invalid `to` field. The email address needs to follow the `email@example.com` or `Name <email@example.com>` format.'};
const rejectTenant=mail=>mail.to[0]==='kueche@example.test'?ok(toFieldError,422):ok({id:'re_1'});
test('a failed tenant mail is logged and counted apart, reported for backoff, and does not fail the platform run',async()=>{
 const tenants=[tenant(T1,'Köfteman',{checkoutStuck:1},'kueche@example.test')];
 const {mails,state,summary,finished,logs}=await alerts(run({tenants}),{resend:rejectTenant});
 assert.equal(mails.length,2);
 assert.deepEqual([summary.level,summary.errorClass,summary.counts.mailFailed,summary.counts.tenantMailFailed,summary.counts.mailsSent],['warn',undefined,0,1,1]);
 const line=logs.find(l=>l.outcome==='tenant_mail_failed');
 assert.deepEqual([line.level,line.tenantId,line.reason],['warn',T1,'recipient_rejected']);
 assert.ok(!JSON.stringify(logs).includes('kueche@example.test'),'address in a log line');
 assert.deepEqual(finished[0].p_tenant_delivery,[{tenantId:T1,alertEmail:'kueche@example.test',delivered:false}]);
 assert.equal(finished[0].p_summary.mailFailed,0,'platform health reads mailFailed');
 assert.deepEqual(state.map(s=>[s.key,s.sentCount]),[[`p:${T1}:checkoutstuck`,1],[`t:${T1}:checkoutstuck`,0]]);
});

test('without platform recipients nothing is mailed and the run says so',async()=>{
 const {mails,state,summary}=await alerts(run({tenants:[tenant(T1,'Köfteman',{checkoutStuck:1})],settings:{...run().settings,recipients:[]}}));
 assert.equal(mails.length,0);
 assert.equal(state[0].lastSentAt,null);
 assert.deepEqual([summary.level,summary.errorClass,summary.counts.unaddressed],['error','no_recipients',1]);
});

test('job signals follow their flags: reconciliation lag and a silent sweeper',async()=>{
 const tenants=[tenant(T1,'Köfteman',{reconciliationOverdue:2})];
 assert.equal((await alerts(run({tenants}))).mails.length,0,'reconciliation off: lag is not a signal');
 const on=await alerts(run({tenants}),{over:{RECONCILIATION_ENABLED:'true'}});
 assert.match(on.mails[0].text,/Zahlungsabgleich seit über 15 Min\. überfällig: 2/);
 const silent=run({jobs:{notificationSweeperLastRunAt:ago(25)}});
 assert.equal((await alerts(silent)).mails.length,0,'sweeper off: its heartbeat is not checked');
 const stale=await alerts(silent,{over:{NOTIFICATION_RETRY_ENABLED:'true'}});
 assert.equal(stale.mails.length,1);
 assert.match(stale.mails[0].text,/• Plattform: Automatischer E-Mail-Versand ohne Lauf seit über 20 Min\. \(neu\)/);
 assert.equal((await alerts(run({jobs:{notificationSweeperLastRunAt:null}}),{over:{NOTIFICATION_RETRY_ENABLED:'true'}})).mails.length,1,'never ran');
});

test('a requested test alert is mailed and acknowledged',async()=>{
 const {mails,finished}=await alerts(run({testRequested:true}));
 assert.equal(mails.length,1);
 assert.equal(mails[0].subject,'Plattform-Alarm: Testalarm');
 assert.match(mails[0].text,/Wenn du diese E-Mail liest, kommen Alarme an\./);
 assert.equal(finished[0].p_test_sent,true);
});

test('a held lease or an unusable begin answer sends nothing and stores nothing',async()=>{
 const held=await alerts(null);
 assert.deepEqual([held.mails.length,held.finished.length,held.summary.reason],[0,0,'lease_held']);
 for(const begin of [()=>ok({message:'down'},500),()=>{throw new TypeError('fetch failed')},()=>ok({runId:'x'})]){
  const broken=await alerts(begin);
  assert.deepEqual([broken.mails.length,broken.finished.length,broken.summary.errorClass],[0,0,'db_unavailable']);
 }
});

test('tenant backoff: after a failed tenant mail the next attempt waits 60, 120 … minutes; platform mails are not held back',async()=>{
 const health={checkoutStuck:1};
 const attempt=async(minutesAgo,count)=>alerts(run({tenants:[tenant(T1,'Köfteman',health,'kueche@example.test',
  {alertFailedCount:count,alertFailedAt:ago(minutesAgo)})]}));
 const held=await attempt(10,1);
 assert.deepEqual(held.mails.map(m=>m.to[0]),['operator@example.test']);
 assert.deepEqual([held.summary.counts.tenantMailDeferred,held.summary.counts.due,held.summary.level],[1,1,'info']);
 assert.deepEqual(held.finished[0].p_tenant_delivery,[]);
 assert.equal(held.state.find(s=>s.key.startsWith('t:')).lastSentAt,null,'tenant signal stays due');
 assert.equal((await attempt(61,1)).mails.length,2);
 assert.equal((await attempt(100,2)).mails.length,1);
 const retried=await attempt(121,2);
 assert.equal(retried.mails.length,2);
 assert.deepEqual(retried.finished[0].p_tenant_delivery,[{tenantId:T1,alertEmail:'kueche@example.test',delivered:true}]);
 assert.equal((await attempt(1439,9)).mails.length,1);
 assert.equal((await attempt(1441,9)).mails.length,2,'never later than maxRepeatMinutes');
});

test('a missing Resend configuration is a platform failure, never a tenant address failure',async()=>{
 const {summary,finished}=await alerts(run({tenants:[tenant(T1,'Köfteman',{checkoutStuck:1},'kueche@example.test')]}),{over:{RESEND_API_KEY:undefined}});
 assert.deepEqual(finished[0].p_tenant_delivery,[]);
 assert.deepEqual([summary.counts.mailFailed,summary.counts.tenantMailFailed],[2,0]);
});

test('a recipient error about the to field (400 or 422, validation_error or invalid_parameter) is the tenant address failure',async()=>{
 const tenants=[tenant(T1,'Köfteman',{checkoutStuck:1},'kueche@example.test')];
 for(const [status,name,message] of [[422,'validation_error','Invalid `to` field. The email address needs to follow the `email@example.com` format.'],
  [400,'validation_error','Invalid `to` field.'],[422,'invalid_parameter','The `to` field must contain a valid email address.']]){
  const {summary,finished}=await alerts(run({tenants}),{resend:mail=>mail.to[0]==='kueche@example.test'?ok({statusCode:status,name,message},status):ok({id:'re_1'})});
  assert.deepEqual([summary.counts.mailFailed,summary.counts.tenantMailFailed],[0,1],`${status} ${name}`);
  assert.deepEqual(finished[0].p_tenant_delivery,[{tenantId:T1,alertEmail:'kueche@example.test',delivered:false}],`${status} ${name}`);
 }
});

test('key, sender, domain, testing-mode, request, unknown and provider errors on a tenant mail are platform failures and leave the tenant address alone',async()=>{
 const tenants=[tenant(T1,'Köfteman',{checkoutStuck:1},'kueche@example.test')];
 const resendError=(statusCode,name,message)=>[()=>ok({statusCode,name,message},statusCode),`resend_${statusCode}`];
 for(const [reply,reason] of [
  resendError(403,'invalid_api_key','API key is invalid'),
  resendError(401,'restricted_api_key','This API key is restricted to only send emails'),
  resendError(401,'missing_api_key','Missing API key in the authorization header'),
  resendError(422,'invalid_from_address','Invalid `from` field. The email address needs to follow the `email@example.com` format.'),
  resendError(403,'validation_error','The example.test domain is not verified. Please, add and verify your domain on https://resend.com/domains'),
  resendError(403,'validation_error','You can only send testing emails to your own email address (owner@example.test).'),
  resendError(422,'invalid_parameter','The `subject` field must be a string.'),
  resendError(422,'missing_required_field','Missing `to` field.'),
  resendError(422,'some_new_error','Invalid `to` field.'),
  [()=>new Response('not json',{status:422}),'resend_422'],
  resendError(429,'rate_limit_exceeded','Too many requests'),resendError(500,'internal_server_error','Unexpected error'),
  [()=>{throw new TypeError('fetch failed')},'resend_unreachable']]){
  const {mails,summary,finished,logs}=await alerts(run({tenants}),{resend:mail=>mail.to[0]==='kueche@example.test'?reply():ok({id:'re_1'})});
  assert.equal(mails.length,2,reason);
  assert.deepEqual([summary.level,summary.errorClass,summary.reason,summary.counts.mailFailed,summary.counts.tenantMailFailed],
   ['error','mail_failed',reason,1,0],reason);
  assert.equal(finished[0].p_summary.mailFailed,1,reason);
  assert.deepEqual(finished[0].p_tenant_delivery,[],reason);
  assert.equal(logs.some(l=>l.outcome==='tenant_mail_failed'),false,reason);
 }
});

test('the German tenant alarm is byte-identical to today: subject, every line and the closing text',async()=>{
 const tenants=[tenant(T1,'Köfteman',{checkoutStuck:2,outboxFailed:1,ordersUnacknowledged:3},'kueche@example.test')];
 const {mails}=await alerts(run({tenants,state:[sent(`t:${T1}:outboxfailed`,1,5),sent(`t:${T1}:ordersunacknowledged`,1,5)]}));
 const own=mails.find(m=>m.to[0]==='kueche@example.test');
 assert.equal(own.subject,'Hinweis für Köfteman: 3 offene Punkte');
 assert.match(own.text,/^Hallo,\n\ndie Überwachung meldet am \d{2}\.\d{2}\.\d{4}, \d{2}:\d{2} Uhr:\n\n/);
 assert.equal(own.text.replace(/am .* Uhr:/,'am <time> Uhr:'),'Hallo,\n\ndie Überwachung meldet am <time> Uhr:\n\n'
  +'• Online-Zahlungen ohne Abschluss seit über 30 Min.: 2 (neu)\n'
  +'• Bestell-E-Mails endgültig fehlgeschlagen (letzte 24 Std.): 1 (weiterhin)\n'
  +'• Bestellungen seit über 20 Min. nicht angenommen: 3 (gestiegen)\n\n'
  +'Details findest du im Admin-Bereich unter Benachrichtigungen.\n\n'
  +'Neue oder gestiegene Punkte werden sofort gemeldet, unveränderte frühestens nach 60 Min. erneut.\n');
 const single=(await alerts(run({tenants:[{...tenant(T1,'Köfteman',{checkoutNeedsReview:1},'kueche@example.test'),timezone:null}]}))).mails.find(m=>m.to[0]==='kueche@example.test');
 assert.equal(single.subject,'Hinweis für Köfteman: 1 offener Punkt');
 assert.match(single.text,/^Hallo,\n\ndie Überwachung meldet am \d{2}\.\d{2}\.\d{4}, \d{2}:\d{2} Uhr:\n\n• Zahlungen, die der Abgleich nicht klären konnte \(bitte prüfen\): 1 \(neu\)\n\n/);
 const bad=(await alerts(run({tenants:[{...tenant(T1,'Köfteman',{checkoutNeedsReview:1},'kueche@example.test'),timezone:'Mars/Olympus'}]}))).mails.find(m=>m.to[0]==='kueche@example.test');
 assert.match(bad.text,/^Hallo,\n\ndie Überwachung meldet am \d{2}\.\d{2}\.\d{4}, \d{2}:\d{2} Uhr \(UTC\):\n\n/);
});

test('the tenant alarm has an HTML part with the same lines; the platform mail stays plain text',async()=>{
 const tenants=[tenant(T1,'Köfte & <Grill>',{checkoutStuck:2,outboxFailed:1},'kueche@example.test')];
 const {mails}=await alerts(run({tenants}));
 const own=mails.find(m=>m.to[0]==='kueche@example.test'),platform=mails.find(m=>m.to[0]==='operator@example.test');
 const time=own.text.match(/am (.*) Uhr:/)[1];
 assert.equal(own.html,'<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#111">'
  +`<p>Hallo,</p><p>die Überwachung meldet am ${time} Uhr:</p>`
  +'<p>• Online-Zahlungen ohne Abschluss seit über 30 Min.: 2 (neu)<br>• Bestell-E-Mails endgültig fehlgeschlagen (letzte 24 Std.): 1 (neu)</p>'
  +'<p>Details findest du im Admin-Bereich unter Benachrichtigungen.</p>'
  +'<p>Neue oder gestiegene Punkte werden sofort gemeldet, unveränderte frühestens nach 60 Min. erneut.</p></div>');
 assert.equal(own.subject,'Hinweis für Köfte & <Grill>: 2 offene Punkte');
 assert.equal(platform.html,undefined);
});

test('the tenant alarm asks for the language of its alert address; the platform mail never does',async()=>{
 const tenants=[tenant(T1,'Köfteman',{checkoutStuck:1},'kueche@example.test'),tenant(T2,'Zweite Küche',{checkoutStuck:1})];
 const {locales,mails,logs}=await alerts(run({tenants}));
 assert.deepEqual(locales,[{p_tenant_id:T1,p_email:'kueche@example.test'}]);
 assert.equal(mails.length,2);assert.ok(!logs.some(l=>/message_/.test(l.event)));
});

test('a language without a catalog yet, or one that cannot be resolved, sends the tenant alarm in German',async()=>{
 const tenants=[tenant(T1,'Köfteman',{checkoutStuck:1},'kueche@example.test')];
 const german=(await alerts(run({tenants}))).mails.find(m=>m.to[0]==='kueche@example.test');
 const strip=m=>[m.subject,m.text.replace(/am .* Uhr/,''),m.html.replace(/am .* Uhr/,'')];
 const tr=await alerts(run({tenants}),{locale:'tr'});
 assert.deepEqual(strip(tr.mails.find(m=>m.to[0]==='kueche@example.test')),strip(german));
 assert.deepEqual(tr.logs.filter(l=>l.event==='message_fallback'),[{level:'warn',event:'message_fallback',key:'alert',locale:'tr',reason:'unsupported_locale'}]);
 assert.equal(tr.summary.counts.mailsSent,2);
 for(const locale of [()=>ok({message:'down'},503),null]){
  const r=await alerts(run({tenants}),{locale});
  assert.deepEqual(strip(r.mails.find(m=>m.to[0]==='kueche@example.test')),strip(german));
  assert.deepEqual(r.logs.filter(l=>l.event==='message_locale_unavailable').map(l=>[l.tenantId,l.reason]),[[T1,typeof locale==='function'?'status_503':'status_200']]);
  assert.equal(r.summary.counts.mailsSent,2);assert.equal(r.summary.counts.mailFailed,0);
 }
});
