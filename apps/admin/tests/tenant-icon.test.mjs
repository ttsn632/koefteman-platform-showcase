// Tenant icon in the admin (docs/MANDANTEN_ICON.md): the client flow against a mocked Supabase (upload the set, set it,
// clean up, remove), the file and size checks, the addresses the page links, the head links and the audit labels.
// No browser, no network. Storage rules and RPCs against the real Storage API: supabase/tests/tenant_icon/run.sh;
// the Worker routes: packages/branding/tests/icons.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {loadModule} from './load-module.mjs';

const icon=await loadModule('../src/tenantIcon.ts');
const {iconSizeProblem}=await loadModule('../src/iconImage.ts');
const {applyIconLinks}=await loadModule('../src/useTenantIcon.ts');
const roles=await loadModule('../src/roleModel.ts');
const {PLATFORM_ICON_VERSION}=await loadModule('../../../packages/branding/src/platformIcons.ts');

const T='cafe0000-0000-4000-8000-00000000f00d';
const ID='0b6f1f3c-1d1e-4b8e-9a43-3c1f2a7d9e01';
const OLD='11111111-1111-4111-8111-111111111111';
const snapshot=(extra={})=>({path:`${T}/${ID}`,sizes:[32,180,192,512],bytes:28000,updatedAt:'2026-10-22T10:00:00Z',canEdit:true,replacedPath:null,...extra});
const images=(bytes=100)=>Object.fromEntries([32,180,192,512].map(size=>[size,new Blob([new Uint8Array(bytes)])]));

function mockDb({rpcResult=snapshot(),rpcError=null,uploadError=null,failAt=null,files=[]}={}){
 const calls=[];
 const bucket={
  upload:async(path,body,options)=>{calls.push(['upload',path,options]);return{error:path===failAt?uploadError:null}},
  remove:async paths=>{calls.push(['remove',[...paths].sort()]);return{data:[],error:null}},
  list:async(prefix,options)=>{calls.push(['list',prefix,options]);return{data:files.map(name=>({name})),error:null}},
 };
 return{calls,rpc:async(name,args)=>{calls.push(['rpc',name,args]);return rpcError?{data:null,error:rpcError}:{data:rpcResult,error:null}},
  storage:{from:name=>{assert.equal(name,'tenant-icons');return bucket}}};
}

test('upload: four PNGs as a new set, the 512 file last, then set_tenant_icon_v1; other sets of the restaurant are deleted',async()=>{
 const db=mockDb({files:[`${ID}-32.png`,`${ID}-512.png`,`${OLD}-32.png`,`${OLD}-512.png`]});
 const result=await icon.uploadTenantIcon(db,T,images(),ID);
 assert.deepEqual(db.calls.filter(c=>c[0]==='upload').map(c=>c[1]),[32,180,192,512].map(s=>`${T}/${ID}-${s}.png`));
 for(const c of db.calls.filter(c=>c[0]==='upload'))assert.deepEqual(c[2],{contentType:'image/png',upsert:false,cacheControl:'31536000'});
 assert.deepEqual(db.calls.find(c=>c[0]==='rpc'),['rpc','set_tenant_icon_v1',{p_tenant_id:T,p_path:`${T}/${ID}`,p_source:'admin_ui'}]);
 assert.deepEqual(db.calls.at(-1),['remove',[`${T}/${OLD}-32.png`,`${T}/${OLD}-512.png`]]);
 assert.deepEqual(result,{path:`${T}/${ID}`,sizes:[32,180,192,512],bytes:28000,updatedAt:'2026-10-22T10:00:00Z',canEdit:true});
});

test('a failed upload or a refused set deletes the files of the new set again and explains why',async()=>{
 const db=mockDb({failAt:`${T}/${ID}-192.png`,uploadError:{statusCode:'403',message:'new row violates row-level security policy'}});
 await assert.rejects(icon.uploadTenantIcon(db,T,images(),ID),/Nur Inhaber und Admins/);
 assert.deepEqual(db.calls.at(-1),['remove',[`${T}/${ID}-180.png`,`${T}/${ID}-32.png`]]);
 assert.ok(!db.calls.some(c=>c[0]==='rpc'));
 const refused=mockDb({rpcError:{code:'42501',message:'x'}});
 await assert.rejects(icon.uploadTenantIcon(refused,T,images(),ID),/Nur Inhaber und Admins eines aktiven Betriebs können das Icon ändern/);
 assert.deepEqual(refused.calls.at(-1),['remove',[32,180,192,512].map(s=>`${T}/${ID}-${s}.png`).sort()]);
 await assert.rejects(icon.uploadTenantIcon(mockDb(),T,images(1048577),ID),/größer als 1 MB/);
});

test('remove: set_tenant_icon_v1 with null, then every file of the restaurant is deleted',async()=>{
 const db=mockDb({rpcResult:snapshot({path:null,sizes:[],bytes:null,replacedPath:`${T}/${ID}`}),files:[`${ID}-32.png`,`${ID}-512.png`]});
 const result=await icon.removeTenantIcon(db,T);
 assert.deepEqual(db.calls[0],['rpc','set_tenant_icon_v1',{p_tenant_id:T,p_path:null,p_source:'admin_ui'}]);
 assert.deepEqual(db.calls.at(-1),['remove',[`${T}/${ID}-32.png`,`${T}/${ID}-512.png`]]);
 assert.equal(result.path,null);
 assert.deepEqual(await icon.loadTenantIcon(mockDb({rpcResult:{path:7,sizes:'x'}}),T),icon.NO_ICON);
});

test('file checks: PNG, WebP, JPG and SVG up to 10 MB; square within 2 %; raster at least 180 px',()=>{
 assert.equal(icon.iconFileProblem({type:'image/png',name:'i.png',size:1000}),null);
 assert.equal(icon.iconFileProblem({type:'',name:'i.svg',size:1000}),null);
 assert.match(icon.iconFileProblem({type:'image/gif',name:'i.gif',size:1000}),/PNG, WebP, JPG oder SVG/);
 assert.match(icon.iconFileProblem({type:'image/png',name:'i.png',size:11*1024*1024}),/zu groß/);
 assert.equal(iconSizeProblem(500,500,false),null);
 assert.equal(iconSizeProblem(500,495,false),null);
 assert.match(iconSizeProblem(600,300,false),/quadratisch sein \(dieses Bild ist 600 × 300 px\)/);
 assert.match(iconSizeProblem(64,64,false),/zu klein/);
 assert.equal(iconSizeProblem(24,24,true),null,'an SVG has no minimum');
 assert.match(iconSizeProblem(0,0,true),/keine Größe/);
});

test('links: the Worker addresses with the restaurant and the current set (or the platform icon) as version',()=>{
 const links=icon.iconLinks(T,icon.normalizeTenantIcon(snapshot()));
 assert.equal(links.icon,`/icons/icon-32.png?tenant=${T}&v=${ID}`);
 assert.equal(links.appleTouchIcon,`/icons/icon-180.png?tenant=${T}&v=${ID}`);
 assert.equal(links.manifest,undefined,'the admin has no manifest');
 assert.equal(links.preview(180),`/icons/icon-180.png?tenant=${T}&v=${ID}`);
 assert.equal(icon.iconLinks(T,icon.NO_ICON).icon,`/icons/icon-32.png?tenant=${T}&v=${PLATFORM_ICON_VERSION}`);
 assert.equal(icon.iconLinks(T,null).icon,`/icons/icon-32.png?tenant=${T}`,'still loading: no version');
});

test('the page head follows the restaurant: index.html links are rewritten, missing ones added',()=>{
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 const doc=new JSDOM(html).window.document;
 assert.equal(doc.querySelector('link[rel="icon"]').getAttribute('href'),'/icons/icon-32.png');
 assert.equal(doc.querySelector('link[rel="apple-touch-icon"]').getAttribute('href'),'/icons/icon-180.png');
 assert.equal(doc.querySelector('link[rel="manifest"]'),null,'no manifest: the home-screen app opens standalone');
 applyIconLinks(icon.iconLinks(T,icon.normalizeTenantIcon(snapshot())),doc);
 assert.equal(doc.querySelectorAll('link[rel="icon"]').length,1);
 assert.equal(doc.querySelector('link[rel="icon"]').getAttribute('href'),`/icons/icon-32.png?tenant=${T}&v=${ID}`);
 const empty=new JSDOM('<!doctype html><head></head>').window.document;
 applyIconLinks(icon.iconLinks(T,null),empty);
 assert.deepEqual([...empty.head.querySelectorAll('link')].map(l=>l.rel),['icon','apple-touch-icon']);
});

test('audit: icon changes are named in the team history',()=>{
 const event=action=>({action,target:'icon',source:'admin_ui',actor_role:'owner',previous:null,next:null});
 assert.equal(roles.describeAuditEvent(event('branding.icon_set')),'Neues Icon hochgeladen (Inhaber via Admin)');
 assert.equal(roles.describeAuditEvent(event('branding.icon_removed')),'Icon entfernt, Shop und Admin zeigen wieder das Plattform-Icon (Inhaber via Admin)');
});
