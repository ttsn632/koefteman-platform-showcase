// Tenant logo in the admin: the client flow against a mocked Supabase (upload, set, clean up, remove), the
// form checks, the SVG size reader, the audit labels and the brand mark in the shell, rendered with react-dom/server
// (no browser, no network). Logo tokens: design-system.test.mjs. Storage rules and RPCs against the real Storage API:
// supabase/tests/tenant_logo/run.sh.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const src=file=>readFileSync(new URL(`../src/${file}`,import.meta.url),'utf8');
const load=async(file,replace=s=>s)=>{const js=ts.transpileModule(replace(src(file)),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 return import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'))};
const logo=await load('tenantLogo.ts');
// logoImage.ts imports tenantLogo.ts; the pure helpers do not need it.
const image=await load('logoImage.ts',s=>s.replace(/^import .*tenantLogo';$/m,"const isSvg=()=>false,LOGO_MAX_BYTES=524288,LOGO_STORED_TYPES=[];"));
const roles=await load('roleModel.ts');
const dataUrl=js=>'data:text/javascript;base64,'+Buffer.from(js).toString('base64');
const tsx=(file,imports)=>{let js=ts.transpileModule(src(file),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 for(const[from,to]of Object.entries({react:import.meta.resolve('react'),'react/jsx-runtime':import.meta.resolve('react/jsx-runtime'),'lucide-react':import.meta.resolve('lucide-react'),...imports}))js=js.replaceAll(`from '${from}'`,`from '${to}'`).replaceAll(`from "${from}"`,`from "${to}"`);
 return dataUrl(js)};
const iconUrl=tsx('ui/Icon.tsx');
const {BrandMark}=await import(tsx('ui/BrandMark.tsx',{}));
const {createElement}=await import('react');
const {renderToStaticMarkup}=await import('react-dom/server');

const T='7e100000-0000-4000-8000-000000000001';
const ID='0b6f1f3c-1d1e-4b8e-9a43-3c1f2a7d9e01';
const snapshot=(extra={})=>({source:'upload',path:`${T}/${ID}.png`,url:null,mimeType:'image/png',bytes:1200,updatedAt:'2026-10-20T10:00:00Z',canEdit:true,replacedPath:null,...extra});

// A mocked supabase-js client: records storage and RPC calls; files lists the tenant folder.
function mockDb({rpcResult=snapshot(),rpcError=null,uploadError=null,files=[],download=new Blob(['png'])}={}){
 const calls=[];
 const bucket={
  upload:async(path,body,options)=>{calls.push(['upload',path,options]);return{error:uploadError}},
  download:async path=>{calls.push(['download',path]);return{data:download,error:download?null:{message:'not found'}}},
  remove:async paths=>{calls.push(['remove',[...paths].sort()]);return{data:[],error:null}},
  list:async(prefix,options)=>{calls.push(['list',prefix,options]);return{data:files.map(name=>({name})),error:null}},
 };
 return{calls,rpc:async(name,args)=>{calls.push(['rpc',name,args]);return rpcError?{data:null,error:rpcError}:{data:rpcResult,error:null}},
  storage:{from:name=>{assert.equal(name,'tenant-logos');return bucket}}};
}

test('upload: a new file <tenant>/<uuid>.<ext>, never overwriting, then set through the audited RPC with source admin_ui',async()=>{
 const db=mockDb({rpcResult:snapshot({replacedPath:`${T}/old.png`}),files:[`${ID}.png`,'old.png','left-behind.webp']});
 const result=await logo.uploadTenantLogo(db,T,new Blob(['x']),'image/png',ID);
 assert.deepEqual(db.calls[0],['upload',`${T}/${ID}.png`,{contentType:'image/png',upsert:false,cacheControl:'31536000'}]);
 assert.deepEqual(db.calls[1],['rpc','set_tenant_logo_v1',{p_tenant_id:T,p_path:`${T}/${ID}.png`,p_source:'admin_ui'}]);
 // Replaced and left-behind files are deleted, the new logo is kept.
 assert.deepEqual(db.calls.at(-1),['remove',[`${T}/left-behind.webp`,`${T}/old.png`]]);
 assert.equal(result.source,'upload');assert.equal(result.path,`${T}/${ID}.png`);assert.equal(result.canEdit,true);
 assert.equal(logo.logoObjectName(T,'image/jpeg',ID),`${T}/${ID}.jpg`);
 assert.equal(logo.logoObjectName(T,'image/webp',ID),`${T}/${ID}.webp`);
});

test('upload: when setting the logo is refused the uploaded file is deleted again and the reason is shown',async()=>{
 const db=mockDb({rpcError:{code:'42501',message:'Only owners and admins of an active restaurant may do this'}});
 await assert.rejects(logo.uploadTenantLogo(db,T,new Blob(['x']),'image/png',ID),/Nur Inhaber und Admins/);
 assert.deepEqual(db.calls.at(-1),['remove',[`${T}/${ID}.png`]]);
});

test('upload: Storage refusals are explained in German; files over 512 KB are not even sent',async()=>{
 for(const [error,text] of [[{statusCode:'413',message:'The object exceeded the maximum allowed size'},/größer als 512 KB/],
  [{statusCode:'415',message:'mime type image/svg+xml is not supported'},/Dateiformat/],
  [{statusCode:'403',message:'new row violates row-level security policy'},/Inhaber und Admins/]]){
  const db=mockDb({uploadError:error});
  await assert.rejects(logo.uploadTenantLogo(db,T,new Blob(['x']),'image/png',ID),text);
  assert.equal(db.calls.filter(c=>c[0]==='rpc').length,0,'no RPC after a failed upload');
 }
 const db=mockDb();
 await assert.rejects(logo.uploadTenantLogo(db,T,new Blob([new Uint8Array(524289)]),'image/png',ID),/512 KB/);
 assert.equal(db.calls.length,0);
});

test('removal: same RPC path; the upload it replaces is deleted from Storage',async()=>{
 let db=mockDb({rpcResult:snapshot({source:null,path:null,replacedPath:`${T}/${ID}.png`})});
 let removed=await logo.removeTenantLogo(db,T);
 assert.deepEqual(db.calls[0],['rpc','set_tenant_logo_v1',{p_tenant_id:T,p_path:null,p_source:'admin_ui'}]);
 assert.deepEqual(db.calls.at(-1),['remove',[`${T}/${ID}.png`]]);
 assert.equal(removed.source,null);
 db=mockDb({rpcResult:snapshot({source:null,path:null,replacedPath:null})});
 removed=await logo.removeTenantLogo(db,T);
 assert.equal(removed.source,null);
 assert.ok(!db.calls.some(c=>c[0]==='remove'),'nothing to delete');
});

test('display: an address is shown as it is, an upload is downloaded with the session (private bucket), no logo shows the name',async()=>{
 const db=mockDb();
 assert.equal(await logo.logoImageSource(db,logo.normalizeTenantLogo({source:'url',url:'https://shop.example/images/logo.svg'})),'https://shop.example/images/logo.svg');
 assert.equal(await logo.logoImageSource(db,logo.normalizeTenantLogo(snapshot()),()=>'blob:logo'),'blob:logo');
 assert.deepEqual(db.calls,[['download',`${T}/${ID}.png`]]);
 assert.equal(await logo.logoImageSource(db,logo.NO_LOGO),null);
 assert.equal(await logo.logoImageSource(mockDb({download:null}),logo.normalizeTenantLogo(snapshot()),()=>'blob:x'),null,'missing file falls back to the name');
 assert.deepEqual(logo.normalizeTenantLogo(null),logo.NO_LOGO);
 assert.equal(logo.normalizeTenantLogo({source:'evil',url:'javascript:x'}).url,null);
 const db2=mockDb();
 await logo.loadTenantLogo(db2,T);
 assert.deepEqual(db2.calls,[['rpc','get_tenant_logo_v1',{p_tenant_id:T}]]);
});

test('form checks: PNG, JPG, WebP and SVG files',()=>{
 for(const file of [{type:'image/png',name:'a.png',size:1},{type:'image/jpeg',name:'a.jpg',size:1},{type:'image/webp',name:'a.webp',size:1},
  {type:'image/svg+xml',name:'a.svg',size:1},{type:'',name:'logo.SVG',size:1},{type:'image/png',name:'big.png',size:3e6}])assert.equal(logo.logoFileProblem(file),null,file.name);
 assert.match(logo.logoFileProblem({type:'image/gif',name:'a.gif',size:1}),/PNG, JPG, WebP oder SVG/);
 assert.match(logo.logoFileProblem({type:'application/pdf',name:'a.pdf',size:1}),/PNG, JPG, WebP oder SVG/);
 assert.match(logo.logoFileProblem({type:'image/png',name:'a.png',size:11*1024*1024}),/zu groß/);
});

test('SVG conversion: the declared size is read from width/height or viewBox and fitted into the logo box',()=>{
 assert.deepEqual(image.svgSize('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 155" role="img">'),{width:900,height:155});
 assert.deepEqual(image.svgSize('<svg width="120px" height="40" viewBox="0 0 1 1">'),{width:120,height:40});
 assert.deepEqual(image.svgSize('<svg width="100%" viewBox="0,0,300,100">'),{width:300,height:100});
 assert.equal(image.svgSize('<svg>'),null);assert.equal(image.svgSize('<html>'),null);
 assert.deepEqual(image.fitLogo(900,155,true),{width:1600,height:276});
 assert.deepEqual(image.fitLogo(120,40,true),{width:1536,height:512});
 assert.deepEqual(image.fitLogo(120,40,false),{width:120,height:40},'raster images are never scaled up');
 assert.deepEqual(image.fitLogo(4000,4000,false),{width:512,height:512});
});

test('audit: logo changes read as sentences in the team log',()=>{
 const base={id:'1',created_at:'2026-10-20T10:00:00Z',actor_role:'owner',source:'admin_ui',target:'logo',previous:null,next:null};
 assert.equal(roles.describeAuditEvent({...base,action:'branding.logo_set',next:{path:`${T}/${ID}.png`}}),'Neues Logo hochgeladen (Inhaber via Admin)');
 assert.equal(roles.describeAuditEvent({...base,action:'branding.logo_set',source:'ai',next:{url:'https://shop.example/logo.svg'}}),'Logo-Adresse gesetzt: https://shop.example/logo.svg (Inhaber via KI)');
 assert.equal(roles.describeAuditEvent({...base,action:'branding.logo_removed'}),'Logo entfernt, oben links steht wieder der Name (Inhaber via Admin)');
});

test('shell (UX v2): without a logo a monogram tile in front of the name; with a logo only the logo, free, named by its alt text',()=>{
 const html=props=>renderToStaticMarkup(createElement(BrandMark,props));
 for(const logoUrl of [null,''])
  assert.equal(html({name:'Köfteman',logoUrl}),'<span class="brand-mark"><span class="brand-tile brand-monogram" aria-hidden="true">K</span><span class="brand-name">Köfteman</span></span>');
 assert.match(html({name:' 1. Döner Haus'}),/brand-monogram" aria-hidden="true">1</);
 assert.match(html({name:'özdemir grill'}),/brand-monogram" aria-hidden="true">Ö</);
 const withLogo=html({name:'Köfteman',logoUrl:'https://koefteman.de/images/logo.svg'});
 // react-dom/server adds a preload link for the image in front.
 assert.ok(withLogo.endsWith('<span class="brand-mark brand-mark-logo"><img class="brand-logo" src="https://koefteman.de/images/logo.svg" alt="Köfteman"/></span>'),withLogo);
 assert.doesNotMatch(withLogo,/brand-tile|brand-monogram|brand-name/,'no tile around the logo and the name not again next to it');
});
