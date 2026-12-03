// Usta als App, Web Push (src/webPush.ts, docs/USTA_APP.md "Push"): the payload is encrypted for exactly the browser's
// subscription (RFC 8291 aes128gcm; this test decrypts it as the browser would), the VAPID token is a valid ES256 JWT
// for the push service's origin, only the known push services are ever called, and a gone subscription (404/410) is
// reported so it is deleted. Generated keys only; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const push=await loadModule('../src/webPush.ts');
const {base64UrlDecode:dec,base64UrlEncode:b64}=push;
const subtle=crypto.subtle;
const enc=new TextEncoder();

async function browserSubscription(endpoint='https://web.push.apple.com/QGn0-fiktiv'){
 const keys=await subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
 const auth=crypto.getRandomValues(new Uint8Array(16));
 const raw=new Uint8Array(await subtle.exportKey('raw',keys.publicKey));
 return {sub:{endpoint,p256dh:b64(raw),auth:b64(auth)},keys,auth,raw};
}
async function hkdf(salt,ikm,info,len){const k=await subtle.importKey('raw',ikm,'HKDF',false,['deriveBits']);return new Uint8Array(await subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt,info},k,len*8))}
// The receiving side of RFC 8291, written out here independently of the sender.
async function browserDecrypt(body,{keys,auth,raw}){
 const salt=body.slice(0,16);const rs=new DataView(body.buffer,body.byteOffset).getUint32(16);const idlen=body[20];const asPublic=body.slice(21,21+idlen);
 assert.equal(rs,4096);assert.equal(idlen,65);
 const asKey=await subtle.importKey('raw',asPublic,{name:'ECDH',namedCurve:'P-256'},false,[]);
 const shared=new Uint8Array(await subtle.deriveBits({name:'ECDH',public:asKey},keys.privateKey,256));
 const info=new Uint8Array([...enc.encode('WebPush: info\0'),...raw,...asPublic]);
 const ikm=await hkdf(auth,shared,info,32);
 const cek=await hkdf(salt,ikm,enc.encode('Content-Encoding: aes128gcm\0'),16);
 const nonce=await hkdf(salt,ikm,enc.encode('Content-Encoding: nonce\0'),12);
 const key=await subtle.importKey('raw',cek,'AES-GCM',false,['decrypt']);
 const plain=new Uint8Array(await subtle.decrypt({name:'AES-GCM',iv:nonce},key,body.slice(21+idlen)));
 assert.equal(plain[plain.length-1],2,'last-record delimiter');
 return new TextDecoder().decode(plain.slice(0,-1));
}
async function vapidKeys(){
 const pair=await subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
 const jwk=await subtle.exportKey('jwk',pair.privateKey);
 const raw=new Uint8Array(await subtle.exportKey('raw',pair.publicKey));
 return {config:{publicKey:b64(raw),privateKey:jwk.d,subject:'mailto:betrieb@example.com'},verify:pair.publicKey};
}

test('the payload is encrypted for the subscription and decrypts to exactly what was sent',async()=>{
 const browser=await browserSubscription();
 const body=await push.encryptPayload(browser.sub,enc.encode('{"t":"Usta","id":"e1"}'));
 assert.equal(await browserDecrypt(body,browser),'{"t":"Usta","id":"e1"}');
 const other=await browserSubscription();
 await assert.rejects(browserDecrypt(body,other),'another browser cannot read it');
});

test('the VAPID token is an ES256 JWT for the push service origin, 12 hours, with our contact',async()=>{
 const {config,verify}=await vapidKeys();
 const header=await push.vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc',config,Date.UTC(2026,11,2,12));
 const m=/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
 assert.ok(m,header);
 assert.equal(m[4],config.publicKey);
 const claims=JSON.parse(new TextDecoder().decode(dec(m[2])));
 assert.deepEqual(claims,{aud:'https://fcm.googleapis.com',exp:Date.UTC(2026,11,2,12)/1000+12*3600,sub:'mailto:betrieb@example.com'});
 assert.deepEqual(JSON.parse(new TextDecoder().decode(dec(m[1]))),{typ:'JWT',alg:'ES256'});
 assert.ok(await subtle.verify({name:'ECDSA',hash:'SHA-256'},verify,dec(m[3]),enc.encode(`${m[1]}.${m[2]}`)),'signature');
});

test('pushConfig is off unless all three settings are there and well-formed',async()=>{
 const {config}=await vapidKeys();
 const env={USTA_PUSH_VAPID_PUBLIC_KEY:config.publicKey,USTA_PUSH_VAPID_PRIVATE_KEY:config.privateKey,USTA_PUSH_VAPID_SUBJECT:config.subject};
 assert.deepEqual(push.pushConfig(env),config);
 assert.equal(push.pushConfig({...env,USTA_PUSH_VAPID_PRIVATE_KEY:undefined}),null);
 assert.equal(push.pushConfig({...env,USTA_PUSH_VAPID_SUBJECT:'betrieb@example.com'}),null,'subject must be mailto: or https:');
 assert.equal(push.pushConfig({...env,USTA_PUSH_VAPID_PUBLIC_KEY:'AAAA'}),null);
});

test('only the known push services are endpoints; keys must have the browser shape',async()=>{
 for(const ok of ['https://web.push.apple.com/x','https://fcm.googleapis.com/fcm/send/x','https://updates.push.services.mozilla.com/wpush/v2/x','https://wns2-db5p.notify.windows.com/w/?token=x'])assert.ok(push.isPushEndpoint(ok),ok);
 for(const bad of ['http://fcm.googleapis.com/x','https://evil.example/x','https://fcm.googleapis.com.evil.example/x','https://user:pw@fcm.googleapis.com/x','https://fcm.googleapis.com:8443/x','https://169.254.169.254/latest',42,null,'https://web.push.apple.com/'+'a'.repeat(1100)])assert.ok(!push.isPushEndpoint(bad),String(bad));
 const {sub}=await browserSubscription();
 assert.ok(push.validSubscriptionKeys(sub.p256dh,sub.auth));
 assert.ok(!push.validSubscriptionKeys(sub.p256dh,b64(new Uint8Array(8))));
 assert.ok(!push.validSubscriptionKeys('not base64 !',sub.auth));
});

test('sendPush posts the encrypted blob with VAPID and reports a gone subscription; a foreign host is never called',async()=>{
 const {config}=await vapidKeys();
 const browser=await browserSubscription();
 const calls=[];
 const fetcher=status=>async(url,init)=>{calls.push({url,init});return new Response(null,{status})};
 const sent=await push.sendPush(browser.sub,{t:'Usta',id:'e1'},config,{fetcher:fetcher(201),urgency:'high'});
 assert.deepEqual(sent,{ok:true,status:201});
 const {init}=calls[0];
 assert.equal(calls[0].url,browser.sub.endpoint);
 assert.equal(init.headers['content-encoding'],'aes128gcm');
 assert.equal(init.headers.urgency,'high');
 assert.match(init.headers.authorization,/^vapid t=/);
 assert.equal(await browserDecrypt(new Uint8Array(init.body),browser),'{"t":"Usta","id":"e1"}');
 assert.deepEqual(await push.sendPush(browser.sub,{},config,{fetcher:fetcher(410)}),{ok:false,status:410,gone:true,reason:'subscription_gone'});
 assert.deepEqual(await push.sendPush(browser.sub,{},config,{fetcher:fetcher(429)}),{ok:false,status:429,gone:false,reason:'push_429'});
 calls.length=0;
 const foreign=await push.sendPush({...browser.sub,endpoint:'https://evil.example/x'},{},config,{fetcher:fetcher(201)});
 assert.equal(foreign.ok,false);assert.equal(calls.length,0);
});
