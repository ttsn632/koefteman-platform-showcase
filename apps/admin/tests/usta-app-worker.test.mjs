// Usta als App in the admin Worker (src/ustaAppApi.ts, docs/USTA_APP.md): POST /api/usta/events for owners and admins
// only, the business from the checked login (never from a forged body), the rules run with the service role and the
// feed read under the person's own JWT; a failing refresh still answers (stale); the public VAPID key only when push is
// set up; the manifest. The cron: purge once an hour; with push set up, the claimed events are pushed once to the
// phones (the payload decrypted here: a generic title and the id, nothing else), a gone phone is reported. Mocked
// PostgREST and push service; generated keys; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;
const {base64UrlEncode:b64,base64UrlDecode:dec}=await loadModule('../src/webPush.ts');

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',OTHER='bbbbbbbb-0000-4000-8000-00000000000b',USER='11111111-0000-4000-8000-000000000001';
const EVENT='e0000000-0000-4000-8000-000000000001',PHONE='90000000-0000-4000-8000-000000000001',GONE='90000000-0000-4000-8000-000000000002';
const base={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',ASSETS:{fetch:()=>new Response('asset')}};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const SIGNALS={generatedAt:'2026-12-02T12:00:00Z',timezone:'Europe/Berlin',today:'2026-12-02',thresholds:{ordersUnacknowledgedMinutes:20,checkoutStuckMinutes:30,checkoutStuckCount:1},
 ordersUnaccepted:[{id:'o0000000-0000-4000-8000-000000000001',number:512,createdAt:'2026-12-02T11:00:00Z'}],ordersUnpaid:[],paymentAlerts:[],checkoutStuck:0,checkoutNeedsReview:0,
 sumup:{status:null,failedLastHour:0},kioskIssues:[],documents:[],hellocash:{status:null,failedJobs:0,failedReceipts:0,unclearReceipts:0,zReportErrorCode:null,zReportCheckedAt:null},
 haccp:{devices:[],settings:null,readings:[],outOfLimit:[]},openingHours:[],revenue:[]};
const ROW={id:EVENT,kind:'order_unaccepted',severity:'critical',title:'Bestellung Nr. 512 wartet auf Annahme',reason:'Seit 60 Min. nicht angenommen.',admin_view:'orders',
 order_id:null,item_count:1,occurred_at:'2026-12-02T11:00:00Z',status:'open',done_at:null,resolved_at:null};

async function vapid(){
 const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
 const jwk=await crypto.subtle.exportKey('jwk',pair.privateKey);
 return {USTA_PUSH_VAPID_PUBLIC_KEY:b64(new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey))),USTA_PUSH_VAPID_PRIVATE_KEY:jwk.d,USTA_PUSH_VAPID_SUBJECT:'mailto:betrieb@example.com'};
}

function mock(handlers){
 const calls=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;const logs=[];
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  const body=init.body;
  calls.push({url,path:url.pathname,body:typeof body==='string'?JSON.parse(body):body,auth:new Headers(init.headers).get('authorization'),headers:new Headers(init.headers)});
  for(const [match,handler] of handlers)if(match(url))return handler(calls.at(-1));
  throw new Error('unexpected request '+url);
 };
 console.log=console.warn=console.error=line=>logs.push(String(line));
 return {calls,logs,restore(){globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error}};
}
const rpc=name=>url=>url.pathname===`/rest/v1/rpc/${name}`;
const access=role=>[rpc('get_tenant_access_v1'),c=>ok({tenantId:c.body.p_tenant_id,userId:USER,role,tenantActive:true})];
const post=(path,body)=>new Request(`https://admin.koefteman.example${path}`,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer user-jwt'},body:JSON.stringify(body)});

test('feed: staff, kitchen and cashier are refused before anything is read',async()=>{
 for(const role of ['staff','kitchen','cashier','driver']){
  const m=mock([access(role)]);
  try{
   const res=await worker.fetch(post('/api/usta/events',{tenantId:TENANT}),base);
   assert.equal(res.status,403,role);
   assert.deepEqual(m.calls.map(c=>c.path),['/rest/v1/rpc/get_tenant_access_v1'],role);
  }finally{m.restore()}
 }
});

test('feed: the rules run with the service role for the checked business; the feed is read under the person\'s JWT; no push key without push',async()=>{
 const m=mock([access('owner'),[rpc('usta_owner_signals_v1'),()=>ok(SIGNALS)],[rpc('sync_usta_owner_events_v1'),()=>ok({resolved:0,claimed:[]})],
  [u=>u.pathname==='/rest/v1/usta_owner_events',()=>ok([ROW])]]);
 try{
  const res=await worker.fetch(post('/api/usta/events',{tenantId:TENANT,source:'admin_ui'}),base);
  assert.equal(res.status,200);
  const body=await res.json();
  assert.deepEqual(body,{events:[ROW],stale:false,push:null});
  const signals=m.calls.find(c=>c.path.endsWith('usta_owner_signals_v1'));
  assert.equal(signals.auth,'Bearer service-mock');
  assert.deepEqual(signals.body,{p_tenant_id:TENANT});
  const sync=m.calls.find(c=>c.path.endsWith('sync_usta_owner_events_v1'));
  assert.equal(sync.body.p_tenant_id,TENANT);
  assert.equal(sync.body.p_claim,false,'a refresh never claims for the push');
  assert.deepEqual(sync.body.p_events.map(e=>e.key),['order_unaccepted:o0000000-0000-4000-8000-000000000001']);
  assert.ok(sync.body.p_resolve_kinds.includes('order_unaccepted'));
  const read=m.calls.find(c=>c.path==='/rest/v1/usta_owner_events');
  assert.equal(read.auth,'Bearer user-jwt','feed read with the service role');
  assert.equal(read.url.searchParams.get('tenant_id'),`eq.${TENANT}`);
  assert.match(read.url.searchParams.get('or'),/^\(status\.eq\.open,updated_at\.gt\.\d{4}-/);
 }finally{m.restore()}
});

test('feed: in the Vorführ-Modus a mail event shows a neutral line instead of Usta\'s summary; other events and the mode off unchanged',async()=>{
 const MAIL_ROW={...ROW,id:'e0000000-0000-4000-8000-000000000002',kind:'mail_new',event_key:'mail_new:3a000000-0000-4000-8000-000000000001',severity:'info',
  title:'Neue E-Mail: Anfrage',reason:'Frau Beispiel fragt nach einem Tisch für 8 Personen.',admin_view:'mail'};
 for(const [masked,reason] of [[true,'Neue E-Mail an den Betrieb.'],[false,MAIL_ROW.reason]]){
  const m=mock([access('owner'),[rpc('usta_owner_signals_v1'),()=>ok(SIGNALS)],[rpc('sync_usta_owner_events_v1'),()=>ok({resolved:0,claimed:[]})],
   [u=>u.pathname==='/rest/v1/usta_owner_events',()=>ok([MAIL_ROW,ROW])],[rpc('get_tenant_demo_mode_v1'),()=>ok({enabled:masked,masked,canChange:true})]]);
  try{
   const res=await worker.fetch(post('/api/usta/events',{tenantId:TENANT}),base);
   assert.equal(res.status,200);
   const body=await res.json();
   assert.deepEqual(body.events,[{...MAIL_ROW,reason},ROW],String(masked));
   const demo=m.calls.find(c=>c.path.endsWith('get_tenant_demo_mode_v1'));
   assert.equal(demo.auth,'Bearer user-jwt');
   assert.deepEqual(demo.body,{p_tenant_id:TENANT});
  }finally{m.restore()}
 }
 const broken=mock([access('owner'),[rpc('usta_owner_signals_v1'),()=>ok(SIGNALS)],[rpc('sync_usta_owner_events_v1'),()=>ok({resolved:0,claimed:[]})],
  [u=>u.pathname==='/rest/v1/usta_owner_events',()=>ok([MAIL_ROW])],[rpc('get_tenant_demo_mode_v1'),()=>ok({message:'boom'},500)]]);
 try{
  const body=await (await worker.fetch(post('/api/usta/events',{tenantId:TENANT}),base)).json();
  assert.equal(body.events[0].reason,'Neue E-Mail an den Betrieb.','masked when the switch cannot be read');
 }finally{broken.restore()}
});

test('feed: a failing refresh still answers with the stored feed (stale) and logs no content; the public key when push is set up',async()=>{
 const keys=await vapid();
 const m=mock([access('admin'),[rpc('usta_owner_signals_v1'),()=>ok({message:'boom'},500)],[u=>u.pathname==='/rest/v1/usta_owner_events',()=>ok([ROW])]]);
 try{
  const res=await worker.fetch(post('/api/usta/events',{tenantId:TENANT}),{...base,...keys});
  const body=await res.json();
  assert.equal(res.status,200);
  assert.equal(body.stale,true);
  assert.deepEqual(body.push,{publicKey:keys.USTA_PUSH_VAPID_PUBLIC_KEY});
  assert.ok(!JSON.stringify(body).includes(keys.USTA_PUSH_VAPID_PRIVATE_KEY),'private key leaked');
  assert.ok(m.logs.some(l=>l.includes('"refresh_failed"')));
  assert.ok(!m.logs.join('\n').includes('boom'));
 }finally{m.restore()}
});

test('manifest: the app\'s own manifest on the admin host, standalone, start and scope /usta; not on the kitchen host',async()=>{
 const res=await worker.fetch(new Request('https://admin.koefteman.example/usta.webmanifest'),base);
 assert.equal(res.status,200);
 assert.match(res.headers.get('content-type'),/application\/manifest\+json/);
 const m=await res.json();
 assert.deepEqual({start_url:m.start_url,scope:m.scope,display:m.display,short_name:m.short_name},{start_url:'/usta',scope:'/usta',display:'standalone',short_name:'Usta'});
 const kitchen=await worker.fetch(new Request('https://kueche.koefteman.example/usta.webmanifest'),{...base,KITCHEN_HOSTS:'kueche.koefteman.example'});
 assert.equal(kitchen.status,404);
});

// The browser side: a subscription and the decryption of what the push service gets (RFC 8291).
async function phone(){
 const keys=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
 const auth=crypto.getRandomValues(new Uint8Array(16));const raw=new Uint8Array(await crypto.subtle.exportKey('raw',keys.publicKey));
 return {keys,auth,raw,p256dh:b64(raw),authB64:b64(auth)};
}
async function decrypt(body,{keys,auth,raw}){
 const enc=new TextEncoder();const hk=async(salt,ikm,info,len)=>new Uint8Array(await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt,info},await crypto.subtle.importKey('raw',ikm,'HKDF',false,['deriveBits']),len*8));
 const salt=body.slice(0,16),asPublic=body.slice(21,86);
 const shared=new Uint8Array(await crypto.subtle.deriveBits({name:'ECDH',public:await crypto.subtle.importKey('raw',asPublic,{name:'ECDH',namedCurve:'P-256'},false,[])},keys.privateKey,256));
 const ikm=await hk(auth,shared,new Uint8Array([...enc.encode('WebPush: info\0'),...raw,...asPublic]),32);
 const key=await crypto.subtle.importKey('raw',await hk(salt,ikm,enc.encode('Content-Encoding: aes128gcm\0'),16),'AES-GCM',false,['decrypt']);
 const plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:await hk(salt,ikm,enc.encode('Content-Encoding: nonce\0'),12)},key,body.slice(86)));
 return JSON.parse(new TextDecoder().decode(plain.slice(0,-1)));
}

test('cron: claimed events are pushed once to each phone with only a generic title and the id; a gone phone is reported',async()=>{
 const keys=await vapid();const a=await phone();const b=await phone();
 const pushes=[];
 const m=mock([
  [rpc('purge_usta_owner_app_v1'),()=>ok({events:0,subscriptions:0})],
  [rpc('usta_owner_push_tenants_v1'),()=>ok([TENANT,'not-a-uuid'])],
  [rpc('usta_owner_signals_v1'),()=>ok(SIGNALS)],
  [rpc('sync_usta_owner_events_v1'),()=>ok({resolved:0,claimed:[{id:EVENT,kind:'order_unaccepted',severity:'critical'}]})],
  [rpc('usta_push_targets_v1'),()=>ok([{id:PHONE,endpoint:'https://web.push.apple.com/fiktiv-a',p256dh:a.p256dh,auth:a.authB64},
   {id:GONE,endpoint:'https://fcm.googleapis.com/fcm/send/fiktiv-b',p256dh:b.p256dh,auth:b.authB64}])],
  [u=>u.host==='web.push.apple.com',c=>{pushes.push(c);return new Response(null,{status:201})}],
  [u=>u.host==='fcm.googleapis.com',c=>{pushes.push(c);return new Response(null,{status:410})}],
  [rpc('record_usta_push_v1'),()=>ok(null)],
 ]);
 const waits=[];
 try{
  await worker.scheduled({scheduledTime:Date.UTC(2026,11,2,12,0)},{...base,...keys},{waitUntil:p=>waits.push(p)});
  await Promise.all(waits);
  assert.ok(m.calls.some(c=>c.path.endsWith('purge_usta_owner_app_v1')),'no purge at the full hour');
  const sync=m.calls.find(c=>c.path.endsWith('sync_usta_owner_events_v1'));
  assert.equal(sync.body.p_claim,true);
  assert.equal(m.calls.filter(c=>c.path.endsWith('usta_owner_signals_v1')).length,1,'a forged tenant id was used');
  assert.equal(pushes.length,2);
  const apple=pushes.find(p=>p.url.host==='web.push.apple.com');
  assert.equal(apple.headers.get('urgency'),'high');
  assert.equal(apple.headers.get('content-encoding'),'aes128gcm');
  assert.deepEqual(await decrypt(new Uint8Array(apple.body),a),{t:'Usta: Bitte ansehen',id:EVENT});
  const record=m.calls.find(c=>c.path.endsWith('record_usta_push_v1'));
  assert.deepEqual(record.body,{p_tenant_id:TENANT,p_ok:[PHONE],p_gone:[GONE],p_failed:[]});
 }finally{m.restore()}
});

test('cron: without push settings only the hourly purge runs; outside the first minutes of the hour nothing',async()=>{
 // The Z-Berichte job of the same cron (scheduledZReports) answers too, and the hourly purge of Usta's mailbox
 // (docs/USTA_MAIL.md); only the app's calls are checked here.
 const m=mock([[rpc('purge_usta_owner_app_v1'),()=>ok({events:2,subscriptions:1})],[rpc('claim_hellocash_z_reports_v1'),()=>ok([])],
  [rpc('purge_usta_mail_v1'),()=>ok({texts:0,mails:0,drafts:0})]]);
 const waits=[];
 try{
  await worker.scheduled({scheduledTime:Date.UTC(2026,11,2,12,0)},base,{waitUntil:p=>waits.push(p)});
  await worker.scheduled({scheduledTime:Date.UTC(2026,11,2,12,5)},base,{waitUntil:p=>waits.push(p)});
  await Promise.all(waits);
  assert.deepEqual(m.calls.map(c=>c.path).filter(p=>/usta_(owner|push)/.test(p)),['/rest/v1/rpc/purge_usta_owner_app_v1']);
 }finally{m.restore()}
});

test('cron: nothing claimed, nothing pushed; one business failing does not stop the next',async()=>{
 const keys=await vapid();
 const m=mock([[rpc('usta_owner_push_tenants_v1'),()=>ok([TENANT,OTHER])],
  [rpc('usta_owner_signals_v1'),c=>c.body.p_tenant_id===TENANT?ok({message:'x'},500):ok(SIGNALS)],
  [rpc('sync_usta_owner_events_v1'),()=>ok({resolved:0,claimed:[]})]]);
 const waits=[];
 try{
  await worker.scheduled({scheduledTime:Date.UTC(2026,11,2,12,7)},{...base,...keys},{waitUntil:p=>waits.push(p)});
  await Promise.all(waits);
  assert.ok(m.calls.some(c=>c.path.endsWith('sync_usta_owner_events_v1')&&c.body.p_tenant_id===OTHER));
  assert.ok(!m.calls.some(c=>c.path.endsWith('usta_push_targets_v1')),'targets read without anything to push');
  assert.ok(m.logs.some(l=>l.includes('"tenant_failed"')));
 }finally{m.restore()}
});

test('cron: with more than 50 businesses one run takes the first 50 and the next run the rest',async()=>{
 const keys=await vapid();
 const all=Array.from({length:57},(_,i)=>`cccccccc-0000-4000-8000-${String(i).padStart(12,'0')}`);
 // The database side of usta_owner_push_tenants_v1: least recently taken first, at most p_limit, stamped when taken.
 const taken=new Map();let clock=0;
 const m=mock([[rpc('usta_owner_push_tenants_v1'),c=>{
   const order=[...all].sort((a,b)=>(taken.get(a)??-1)-(taken.get(b)??-1)||a.localeCompare(b)).slice(0,c.body.p_limit);
   for(const id of order)taken.set(id,++clock);
   return ok(order);
  }],
  [rpc('usta_owner_signals_v1'),()=>ok(SIGNALS)],
  [rpc('sync_usta_owner_events_v1'),()=>ok({resolved:0,claimed:[]})]]);
 const run=async minute=>{
  const before=m.calls.length,waits=[];
  await worker.scheduled({scheduledTime:Date.UTC(2026,11,2,12,minute)},{...base,...keys},{waitUntil:p=>waits.push(p)});
  await Promise.all(waits);
  return m.calls.slice(before).filter(c=>c.path.endsWith('sync_usta_owner_events_v1')).map(c=>c.body.p_tenant_id);
 };
 try{
  const first=await run(10),second=await run(15);
  assert.deepEqual(first,all.slice(0,50));
  assert.deepEqual(second.slice(0,7),all.slice(50));
  assert.equal(second.length,50);
  assert.deepEqual(new Set([...first,...second]),new Set(all));
  assert.ok(m.calls.filter(c=>c.path.endsWith('usta_owner_push_tenants_v1')).every(c=>c.body.p_limit===50));
 }finally{m.restore()}
});
