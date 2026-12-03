// Usta als App: the service worker (public/usta-sw.js) shows a push with a generic title and opens the app on the
// event, caches nothing; the app model (src/ustaAppModel.ts): feed order, admin links, the question to Usta, push support
// on iPhone, the phone's label, the manifest; the admin's reading of its deep link (readAdminLink); the app page's manifest. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import {loadModule} from './load-module.mjs';

const model=await loadModule('../src/ustaAppModel.ts');
const ID='e0000000-0000-4000-8000-000000000001';
const SW=readFileSync(new URL('../public/usta-sw.js',import.meta.url),'utf8');

function serviceWorker({windows=[]}={}){
 const listeners={};const shown=[];const opened=[];
 const self={addEventListener:(type,fn)=>{listeners[type]=fn},skipWaiting(){},
  registration:{showNotification:(title,options)=>{shown.push({title,options});return Promise.resolve()}},
  clients:{claim:()=>Promise.resolve(),matchAll:async()=>windows,openWindow:async url=>{opened.push(url)}}};
 vm.runInNewContext(SW,{self,URL});
 const fire=async(type,event)=>{let wait;listeners[type]({...event,waitUntil:p=>{wait=p}});await wait;};
 return {listeners,shown,opened,fire};
}

test('service worker: a push shows a generic title, the id only as data; foreign text or ids are dropped; no fetch handler',async()=>{
 const sw=serviceWorker();
 assert.ok(!sw.listeners.fetch,'it must not answer or cache requests');
 await sw.fire('push',{data:{json:()=>({t:'Usta: Bitte ansehen',id:ID})}});
 assert.equal(sw.shown[0].title,'Usta: Bitte ansehen');
 assert.equal(sw.shown[0].options.body,'Tippe, um es in der App anzusehen.');
 assert.deepEqual({...sw.shown[0].options.data},{id:ID});
 await sw.fire('push',{data:{json:()=>({t:'x'.repeat(200),id:'../evil'})}});
 assert.equal(sw.shown[1].title,'Usta: Neues Ereignis');
 assert.equal(sw.shown[1].options.data.id,null);
 await sw.fire('push',{data:{json:()=>{throw new Error('not json')}}});
 assert.equal(sw.shown[2].title,'Usta: Neues Ereignis');
});

test('service worker: a tap opens the app on the event, or tells the open app which event',async()=>{
 const sw=serviceWorker();
 let closed=false;
 await sw.fire('notificationclick',{notification:{data:{id:ID},close(){closed=true}}});
 assert.ok(closed);
 assert.deepEqual(sw.opened,[`/usta?ereignis=${ID}`]);
 const messages=[];let focused=false;
 const open=serviceWorker({windows:[{url:'https://admin.koefteman.example/usta',postMessage:m=>messages.push(m),focus:async()=>{focused=true}}]});
 await open.fire('notificationclick',{notification:{data:{id:ID},close(){}}});
 assert.equal(JSON.stringify(messages),JSON.stringify([{type:'usta-event',id:ID}]),'message from the worker context');
 assert.ok(focused);
 assert.deepEqual(open.opened,[]);
});

test('feed: open events urgent first then newest; closed ones below, newest first; malformed rows dropped',()=>{
 const e=(id,severity,status,min)=>({id:`e0000000-0000-4000-8000-00000000000${id}`,severity,status,title:'T',occurred_at:new Date(Date.UTC(2026,11,2,12,min)).toISOString(),done_at:null,resolved_at:null});
 const events=model.parseEvents([e(1,'info','open',50),e(2,'critical','open',10),e(3,'warning','open',40),e(4,'info','done',55),{id:'x'},null]);
 assert.equal(events.length,4);
 const {open,closed}=model.splitFeed(events);
 assert.deepEqual(open.map(x=>x.id.slice(-1)),['2','3','1']);
 assert.deepEqual(closed.map(x=>x.id.slice(-1)),['4']);
});

test('links, the question to Usta and the time',()=>{
 const T='aaaaaaaa-0000-4000-8000-00000000000a';
 assert.equal(model.adminLink({admin_view:'haccp',order_id:null},T),`/?ansicht=haccp&betrieb=${T}`);
 assert.equal(model.adminLink({admin_view:'orders',order_id:'not-an-id'},T),`/?ansicht=orders&betrieb=${T}`);
 assert.equal(model.ustaQuestion({title:'Kasse: Belege unklar',reason:'2 Kassenbelege sind unklar.'}),'Ereignis „Kasse: Belege unklar“: 2 Kassenbelege sind unklar. Was ist da los, und was schlägst du vor?');
 const now=Date.UTC(2026,11,2,12,0);
 assert.equal(model.relativeTime(new Date(now-30_000).toISOString(),now),'gerade eben');
 assert.equal(model.relativeTime(new Date(now-12*60_000).toISOString(),now),'vor 12 Min.');
 assert.equal(model.relativeTime(new Date(now-3*3600_000).toISOString(),now),'vor 3 Std.');
 assert.match(model.relativeTime(new Date(now-30*3600_000).toISOString(),now),/^01\.12\., 07:00$/);
 assert.equal(model.eventFromUrl(`?ereignis=${ID}`),ID);
 assert.equal(model.eventFromUrl('?ereignis=1;drop'),null);
});

test('push support: an iPhone only from the home screen; blocked when denied; the phone\'s label without a name',()=>{
 const iphone='Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
 const full={serviceWorker:true,pushManager:true,notification:true,permission:'default',standalone:false,userAgent:iphone};
 assert.equal(model.pushSupport(full),'install_first');
 assert.equal(model.pushSupport({...full,standalone:true}),'ready');
 assert.equal(model.pushSupport({...full,standalone:true,permission:'denied'}),'blocked');
 assert.equal(model.pushSupport({...full,userAgent:'Mozilla/5.0 (Linux; Android 15) Chrome/130.0 Mobile Safari/537.36',pushManager:false}),'unsupported');
 assert.equal(model.deviceLabel(iphone),'iPhone · Safari');
 assert.equal(model.deviceLabel('Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36'),'Android · Chrome');
});

test('subscription and key helpers, manifest',()=>{
 assert.deepEqual(model.subscriptionArgs({endpoint:'https://web.push.apple.com/x',keys:{p256dh:'P',auth:'A'}}),{p_endpoint:'https://web.push.apple.com/x',p_p256dh:'P',p_auth:'A'});
 assert.equal(model.subscriptionArgs({endpoint:'x'}),null);
 assert.deepEqual([...model.applicationServerKey('AQID_-8')],[1,2,3,255,239]);
 const m=model.ustaManifestBody();
 assert.deepEqual([m.start_url,m.scope,m.display,m.short_name,m.lang],['/usta','/usta','standalone','Usta','de']);
 assert.ok(m.icons.some(i=>i.sizes==='512x512'));
});

function browserWindow(href,{storage=true}={}){
 const url=new URL(href);const saved=new Map();const replaced=[];
 return {saved,replaced,location:{search:url.search,pathname:url.pathname,hash:url.hash},
  history:{replaceState:(data,unused,next)=>replaced.push(next)},
  localStorage:{setItem:(key,value)=>{if(!storage)throw new Error('SecurityError');saved.set(key,value)}}};
}

test('the admin reads the app\'s link (ansicht, bestellung, betrieb): page, order, business, and a clean address',()=>{
 const order='f3000000-0000-4000-8000-000000000401';const tenant='f3000000-0000-4000-8000-00000000000a';
 const link=model.adminViewLink('orders',tenant,order);
 const win=browserWindow(`https://admin.example${link}&tab=2#oben`);
 assert.deepEqual(model.readAdminLink(win,'koefteman-admin-tenant'),{view:'orders',order});
 assert.equal(win.saved.get('koefteman-admin-tenant'),tenant);
 assert.deepEqual(win.replaced,['/?tab=2#oben']);
 const plain=browserWindow(`https://admin.example${model.adminViewLink('documents',tenant)}`);
 assert.deepEqual(model.readAdminLink(plain,'k'),{view:'documents',order:null});
 assert.deepEqual(plain.replaced,['/']);
 // Unknown page, malformed order and business: nothing taken over, the address still cleaned.
 const bad=browserWindow('https://admin.example/?ansicht=geheim&bestellung=1&betrieb=x');
 assert.deepEqual(model.readAdminLink(bad,'k'),{view:null,order:null});
 assert.equal(bad.saved.size,0);
 assert.deepEqual(bad.replaced,['/']);
 // No link: the address stays as it is; blocked storage does not break the link.
 const none=browserWindow('https://admin.example/?tab=2');
 assert.equal(model.readAdminLink(none,'k'),null);
 assert.deepEqual(none.replaced,[]);
 const blocked=browserWindow(`https://admin.example${link}`,{storage:false});
 assert.deepEqual(model.readAdminLink(blocked,'k'),{view:'orders',order});
 assert.deepEqual(blocked.replaced,['/']);
});

test('the app page is installable: its manifest and the home-screen settings',async()=>{
 const {JSDOM}=createRequire(new URL('../package.json',import.meta.url))('jsdom');
 const doc=new JSDOM(readFileSync(new URL('../usta.html',import.meta.url),'utf8')).window.document;
 assert.equal(doc.documentElement.dataset.app,'usta');
 assert.equal(doc.querySelector('link[rel="manifest"]').getAttribute('href'),model.USTA_MANIFEST_PATH);
 assert.equal(doc.querySelector('meta[name="apple-mobile-web-app-capable"]').content,'yes');
});
