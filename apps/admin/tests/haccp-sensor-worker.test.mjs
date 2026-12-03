// Funk-Thermometer in the admin Worker (src/haccpSensorApi.ts, docs/HACCP_TEMPERATUREN.md): the SwitchBot routes
// (owners and admins only; connect checks the credentials with SwitchBot before Vault and never for Usta; token and
// secret never in a response or a log line) and the cron job (polls due restaurants, stores the values, evaluates the
// alarms, mails new alarms once). Mocked PostgREST, SwitchBot (api.switch-bot.com is never reached) and Resend;
// synthetic ids and credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;
const {alarmMail}=await loadModule('../src/haccpSensorApi.ts');

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',USER='11111111-0000-4000-8000-000000000001';
const D1='33333333-0000-4000-8000-000000000301',D2='33333333-0000-4000-8000-000000000302',ALARM='44444444-0000-4000-8000-000000000001';
const TOKEN='TESTTOKEN0123456789abcdefABCDEF',SECRET='TESTSECRET0123';
const base={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 ASSETS:{fetch:()=>new Response('asset')}};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const bot=body=>ok({statusCode:100,message:'success',body});
const DEVICES={deviceList:[{deviceId:'C1A2B3C4D5E6',deviceName:'Kühlung Küche',deviceType:'MeterPlus',enableCloudService:true,hubDeviceId:'H1'},
 {deviceId:'D1A2B3C4D5E6',deviceName:'Truhe',deviceType:'WoIOSensor',enableCloudService:true,hubDeviceId:'H1'},
 {deviceId:'P1A2B3C4D5E6',deviceName:'Steckdose',deviceType:'Plug Mini (EU)',enableCloudService:true}],infraredRemoteList:[]};

function harness({role='owner',rpc={},switchbot=()=>bot(DEVICES),resend=()=>ok({id:'mail'})}={}){
 const calls=[],logs=[];
 const fetch=async(input,init={})=>{
  const url=new URL(String(input));
  const body=init.body?JSON.parse(init.body):null;
  calls.push({host:url.host,path:url.pathname,body,headers:init.headers??{}});
  if(url.host==='api.switch-bot.com')return switchbot(url.pathname,init.headers??{});
  if(url.host==='api.resend.com')return resend(body,init.headers??{});
  if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1')return ok({tenantId:TENANT,userId:USER,role,tenantActive:true});
  const name=url.pathname.replace('/rest/v1/rpc/','');
  if(name in rpc)return ok(typeof rpc[name]==='function'?rpc[name](body):rpc[name]);
  throw new Error('unexpected request '+url);
 };
 return {calls,logs,fetch,rpcCalls:name=>calls.filter(c=>c.path===`/rest/v1/rpc/${name}`)};
}

async function withFetch(h,run){
 const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=h.fetch;
 console.log=console.warn=console.error=line=>h.logs.push(String(line));
 try{return await run()}finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error}
}

async function post(h,path,body={},env=base){
 return withFetch(h,async()=>{
  const res=await worker.fetch(new Request(`https://admin.koefteman.example${path}`,{method:'POST',
   headers:{'content-type':'application/json',authorization:'Bearer user-jwt'},body:JSON.stringify({tenantId:TENANT,source:'admin_ui',...body})}),env);
  return {status:res.status,body:await res.json()};
 });
}

const noSecret=(h,text)=>{for(const s of [TOKEN,SECRET]){assert.ok(!text.includes(s),'secret in response');assert.ok(!h.logs.join('\n').includes(s),'secret in log')}};

test('connect: checked with SwitchBot, then stored; thermometers listed; no secret back or in the log',async()=>{
 const h=harness({rpc:{save_switchbot_account_v1:{connected:true}}});
 const res=await post(h,'/api/haccp/switchbot/connect',{token:TOKEN,secret:SECRET});
 assert.equal(res.status,200);
 assert.deepEqual(res.body.devices.map(d=>d.id),['C1A2B3C4D5E6','D1A2B3C4D5E6']);
 const sb=h.calls.find(c=>c.host==='api.switch-bot.com');
 assert.equal(sb.path,'/v1.1/devices');
 assert.equal(sb.headers.authorization,TOKEN);
 assert.match(sb.headers.sign,/^[A-Z0-9+/=]+$/);
 const save=h.rpcCalls('save_switchbot_account_v1')[0].body;
 assert.deepEqual([save.p_actor_user_id,save.p_tenant_id,save.p_token,save.p_secret,save.p_calls,save.p_source],[USER,TENANT,TOKEN,SECRET,1,'admin_ui']);
 noSecret(h,JSON.stringify(res.body));
});

test('connect: refused credentials are not stored; kitchen, Usta and malformed input refused',async()=>{
 let h=harness({switchbot:()=>new Response('{}',{status:401})});
 let res=await post(h,'/api/haccp/switchbot/connect',{token:TOKEN,secret:SECRET});
 assert.equal(res.status,400);assert.equal(res.body.code,'unauthorized');
 assert.equal(h.rpcCalls('save_switchbot_account_v1').length,0);
 noSecret(h,JSON.stringify(res.body));
 h=harness({role:'kitchen'});
 res=await post(h,'/api/haccp/switchbot/connect',{token:TOKEN,secret:SECRET});
 assert.equal(res.status,403);assert.equal(h.calls.filter(c=>c.host==='api.switch-bot.com').length,0);
 h=harness();
 res=await post(h,'/api/haccp/switchbot/connect',{token:TOKEN,secret:SECRET,source:'ai'});
 assert.equal(res.status,403);assert.equal(h.calls.filter(c=>c.host==='api.switch-bot.com').length,0);
 res=await post(h,'/api/haccp/switchbot/connect',{token:'short',secret:SECRET});
 assert.equal(res.status,400);
});

test('devices: needs a connection; the call is counted; disconnect clears',async()=>{
 let h=harness({rpc:{switchbot_credentials_v1:null}});
 let res=await post(h,'/api/haccp/switchbot/devices');
 assert.equal(res.status,409);
 h=harness({rpc:{switchbot_credentials_v1:{token:TOKEN,secret:SECRET},record_haccp_sensor_poll_v1:{stored:0}}});
 res=await post(h,'/api/haccp/switchbot/devices');
 assert.equal(res.status,200);assert.equal(res.body.devices.length,2);
 const record=h.rpcCalls('record_haccp_sensor_poll_v1')[0].body;
 assert.deepEqual([record.p_samples,record.p_calls,record.p_error_code],[[],1,null]);
 noSecret(h,JSON.stringify(res.body));
 h=harness({role:'admin',rpc:{clear_switchbot_account_v1:{connected:false}}});
 res=await post(h,'/api/haccp/switchbot/disconnect');
 assert.equal(res.status,200);assert.equal(h.rpcCalls('clear_switchbot_account_v1')[0].body.p_actor_user_id,USER);
});

const claim=[{tenantId:TENANT,devices:[{id:D1,externalId:'C1A2B3C4D5E6'},{id:D2,externalId:'D1A2B3C4D5E6'}]}];
const status=path=>path.includes('C1A2B3C4D5E6')?bot({deviceType:'MeterPlus',temperature:4.3,humidity:50,battery:100})
 :ok({statusCode:171,message:'hub offline',body:{}});

test('poll now: values stored, an offline sensor left out, alarms evaluated; not due → 429',async()=>{
 let h=harness({switchbot:status,rpc:{claim_haccp_sensor_polls_v1:claim,switchbot_credentials_v1:{token:TOKEN,secret:SECRET},
  record_haccp_sensor_poll_v1:{stored:1},evaluate_haccp_sensor_alarms_v1:{opened:0}}});
 let res=await post(h,'/api/haccp/switchbot/poll');
 assert.equal(res.status,200);assert.deepEqual(res.body,{stored:1,failed:1,devices:2});
 assert.deepEqual(h.rpcCalls('claim_haccp_sensor_polls_v1')[0].body,{p_limit:1,p_tenant_id:TENANT});
 const record=h.rpcCalls('record_haccp_sensor_poll_v1')[0].body;
 assert.deepEqual(record.p_samples,[{deviceId:D1,externalId:'C1A2B3C4D5E6',celsius:4.3,humidity:50,battery:100}]);
 assert.equal(record.p_calls,2);assert.equal(record.p_error_code,null);
 assert.deepEqual(h.rpcCalls('evaluate_haccp_sensor_alarms_v1')[0].body,{p_tenant_id:TENANT});
 h=harness({rpc:{claim_haccp_sensor_polls_v1:[]}});
 res=await post(h,'/api/haccp/switchbot/poll');
 assert.equal(res.status,429);
});

const pendingAlarm={id:ALARM,tenantId:TENANT,kind:'out_of_range',deviceName:'Tiefkühltruhe',limitCelsius:-18,startedAt:'2026-12-02T13:05:00Z',
 lastCelsius:-9.4,peakCelsius:-8.8,lastReadingAt:'2026-12-02T14:00:00Z',tenantName:'Testbetrieb',timezone:'Europe/Berlin',recipients:['owner@example.invalid']};

async function cron(h,env){
 const waits=[];
 await withFetch(h,async()=>{await worker.scheduled({scheduledTime:Date.parse('2026-12-02T03:02:00Z')},env,{waitUntil:p=>waits.push(p)});await Promise.all(waits)});
}

test('cron: polls, evaluates, mails a new alarm once with an idempotency key; logs codes only',async()=>{
 const h=harness({switchbot:status,rpc:{claim_haccp_sensor_polls_v1:claim,switchbot_credentials_v1:{token:TOKEN,secret:SECRET},
  record_haccp_sensor_poll_v1:{stored:1},evaluate_haccp_sensor_alarms_v1:{opened:1,ended:0},claim_haccp_sensor_alarm_mails_v1:[pendingAlarm],
  record_haccp_sensor_alarm_mail_v1:{recorded:true}}});
 await cron(h,{...base,HACCP_SENSORS_ENABLED:'true',RESEND_API_KEY:'re_test_placeholder',DOCUMENTS_FROM:'Alarm <alarm@example.invalid>'});
 assert.equal(h.rpcCalls('record_haccp_sensor_poll_v1').length,1);
 assert.deepEqual(h.rpcCalls('evaluate_haccp_sensor_alarms_v1')[0].body,{});
 const mail=h.calls.find(c=>c.host==='api.resend.com');
 assert.equal(mail.headers['idempotency-key'],`haccp-sensor-alarm/${ALARM}`);
 assert.deepEqual(mail.body.to,['owner@example.invalid']);
 assert.equal(mail.body.subject,'Temperatur-Alarm: Tiefkühltruhe über dem Grenzwert');
 assert.match(mail.body.text,/-9,4 °C \(Grenzwert ≤ -18,0 °C\), über dem Grenzwert seit 02\.12\.2026, 14:05 Uhr, höchstens -8,8 °C/);
 assert.deepEqual(h.rpcCalls('record_haccp_sensor_alarm_mail_v1')[0].body,{p_alarm_id:ALARM,p_status:'sent'});
 const done=h.logs.map(l=>JSON.parse(l)).find(l=>l.job==='haccp_sensors');
 assert.deepEqual([done.outcome,done.count,done.tenants,done.opened,done.mailed],['ok',1,1,1,1]);
 noSecret(h,'');
});

test('cron: refused credentials end the poll and are recorded; without mail key the alarm is marked not_configured',async()=>{
 const h=harness({switchbot:()=>new Response('{}',{status:401}),rpc:{claim_haccp_sensor_polls_v1:claim,switchbot_credentials_v1:{token:TOKEN,secret:SECRET},
  record_haccp_sensor_poll_v1:{stored:0},evaluate_haccp_sensor_alarms_v1:{opened:0},claim_haccp_sensor_alarm_mails_v1:[pendingAlarm],
  record_haccp_sensor_alarm_mail_v1:{recorded:true}}});
 await cron(h,{...base,HACCP_SENSORS_ENABLED:'true'});
 assert.equal(h.calls.filter(c=>c.host==='api.switch-bot.com').length,1,'stopped after the refusal');
 const record=h.rpcCalls('record_haccp_sensor_poll_v1')[0].body;
 assert.deepEqual([record.p_samples,record.p_calls,record.p_error_code],[[],1,'unauthorized']);
 assert.equal(h.calls.filter(c=>c.host==='api.resend.com').length,0);
 assert.equal(h.rpcCalls('record_haccp_sensor_alarm_mail_v1')[0].body.p_status,'not_configured');
 noSecret(h,'');
});

test('alarm mail for missing or unchanged values names the time and what to check',()=>{
 const mail=alarmMail({...pendingAlarm,kind:'missing',lastCelsius:3.5});
 assert.equal(mail.subject,'Funk-Thermometer ohne Wert: Tiefkühltruhe');
 assert.match(mail.text,/Seit 02\.12\.2026, 14:05 Uhr kam kein Wert vom Funk-Thermometer \(letzter Wert 3,5 °C\)/);
 assert.match(mail.text,/Batterie, Hub und WLAN/);
 const stale=alarmMail({...pendingAlarm,kind:'missing',lastCelsius:-21,unchanged:true});
 assert.equal(stale.subject,'Funk-Thermometer ohne Wert: Tiefkühltruhe');
 assert.match(stale.text,/Seit 02\.12\.2026, 14:05 Uhr haben sich die Werte des Funk-Thermometers nicht geändert \(immer -21,0 °C\)/);
 assert.match(stale.text,/Sensor, Batterie und Hub prüfen/);
 assert.doesNotMatch(stale.text,/kam kein Wert/);
});

test('cron: off unless HACCP_SENSORS_ENABLED is "true" (set in wrangler.jsonc for production and staging)',async()=>{
 for(const flag of [undefined,'false','TRUE']){
  const h=harness();
  await cron(h,{...base,HACCP_SENSORS_ENABLED:flag});
  assert.equal(h.rpcCalls('claim_haccp_sensor_polls_v1').length,0,String(flag));
 }
 const {readFileSync}=await import('node:fs');
 const config=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8').replace(/^\s*\/\/.*$/gm,''));
 assert.equal(config.vars.HACCP_SENSORS_ENABLED,'true');
 assert.equal(config.env.staging.vars.HACCP_SENSORS_ENABLED,'true');
});
