// Menu banner in the admin (src/menuBanner.ts, docs/MENU_BANNER.md): the stored banner read back, file checks, the
// crop math of both presets (always the preset's aspect ratio in pixels, inside the image or zoomed out down to the whole
// image), the object names and the
// save: stale files deleted before the upload (all unused ones at the cap), uploads, the exact RPC payload, cleanup of replaced and stale files,
// and the uploaded files deleted again when the RPC refuses. Mocked Storage and RPC client; no network. The RPC and policies are tested in supabase/tests/menu_banner.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const b=await loadModule('../src/menuBanner.ts');
const T='b0a20000-0000-4000-8000-00000000000a';
const near=(a,e,msg)=>assert.ok(Math.abs(a-e)<1e-9,`${msg}: ${a} vs ${e}`);
const pixelAspect=(w,h,c)=>(c.w*w)/(c.h*h);
const inside=c=>c.x>=0&&c.y>=0&&c.x+c.w<=1+1e-9&&c.y+c.h<=1+1e-9;

test('stored banner: read back with both crops; anything malformed is no banner',()=>{
 const raw={source:`${T}/s.jpg`,carousel:`${T}/r-carousel.webp`,card:`${T}/r-card.webp`,crops:{carousel:{x:0,y:0.125,w:1,h:0.75},card:{x:0.2,y:0,w:0.6,h:1}}};
 assert.deepEqual(b.normalizeBanner(raw),raw);
 assert.equal(b.normalizeBanner(null),null);
 assert.equal(b.normalizeBanner({...raw,card:null}),null);
 assert.equal(b.normalizeBanner({...raw,crops:{carousel:raw.crops.carousel}}),null);
 assert.equal(b.normalizeBanner({...raw,crops:{...raw.crops,card:{x:0,y:0,w:0,h:1}}}),null);
 assert.equal(b.normalizeBanner({...raw,crops:{...raw.crops,card:{x:'0',y:0,w:1,h:1}}}),null);
 const contained={...raw,background:'#1a2b3c',crops:{...raw.crops,card:{x:0,y:-1/6,w:1,h:4/3}}};
 assert.deepEqual(b.normalizeBanner(contained),contained,'zoomed out to the whole image, with a colour background');
 assert.equal(b.normalizeBanner({...raw,background:'blur'}).background,'blur');
 assert.equal(b.normalizeBanner({...raw,background:'red'}),null,'background blur or #rrggbb only');
 assert.equal(b.normalizeBanner({...raw,crops:{...raw.crops,card:{x:-0.1,y:0,w:1.1,h:1.2}}}),null,'never zoomed out beyond the whole image');
 assert.equal(b.normalizeBanner({...raw,crops:{...raw.crops,card:{x:0.1,y:-0.1,w:1,h:1.2}}}),null,'the image is cut where the crop is larger');
});

test('files: JPEG, PNG and WebP (Canva exports) up to 30 MB are taken, larger ones are scaled down before the upload',()=>{
 for(const type of ['image/jpeg','image/png','image/webp'])assert.equal(b.bannerFileProblem({type,size:8*1024*1024}),null,type);
 assert.match(b.bannerFileProblem({type:'image/svg+xml',size:1000}),/JPG, PNG oder WebP/);
 assert.match(b.bannerFileProblem({type:'application/pdf',size:1000}),/Canva/);
 assert.match(b.bannerFileProblem({type:'image/png',size:31*1024*1024}),/zu groß/);
});

test('crops: the largest centred crop of each preset, in its aspect ratio in pixels, for wide, tall and square images',()=>{
 for(const [w,h] of [[3000,1000],[1080,1920],[2000,2000],[1600,900]])for(const key of b.PRESET_KEYS){
  const aspect=b.BANNER_PRESETS[key].aspect,c=b.defaultCrop(w,h,aspect);
  near(pixelAspect(w,h,c),aspect,`${key} ${w}x${h}`);assert.ok(inside(c),`${key} ${w}x${h} inside`);
  assert.ok(c.w===1||c.h===1,'as large as the image allows');
  near(c.x+c.w/2,0.5,'centred x');near(c.y+c.h/2,0.5,'centred y');
  near(b.cropZoom(w,h,aspect,c),1,'zoom 1');
 }
 assert.deepEqual(b.defaultCrop(1600,900,16/9),{x:0,y:0,w:1,h:1},'a 16:9 image is the carousel crop as it is');
 const card=b.defaultCrop(1600,900,4/3);near(card.w,0.75,'4:3 of 16:9 width');assert.equal(card.h,1);near(card.x,0.125,'centred');
});

test('crops: zoom keeps the centre and the aspect ratio, panning stays inside the image, a saved crop fits again',()=>{
 const w=4000,h=3000,aspect=16/9,start=b.defaultCrop(w,h,aspect);
 const zoomed=b.zoomCrop(w,h,aspect,start,2);
 near(zoomed.w,start.w/2,'half width');near(pixelAspect(w,h,zoomed),aspect,'aspect');near(zoomed.x+zoomed.w/2,0.5,'centre kept');
 assert.equal(b.cropZoom(w,h,aspect,zoomed),2);
 assert.equal(b.cropZoom(w,h,aspect,b.zoomCrop(w,h,aspect,start,99)),b.MAX_ZOOM,'zoom capped');
 assert.equal(b.cropZoom(w,h,aspect,b.zoomCrop(w,h,aspect,start,0.2)),b.minZoom(w,h,aspect),'never smaller than the whole image');
 const left=b.panCrop(zoomed,-5,-5);assert.deepEqual([left.x,left.y],[0,0],'pinned at the top left');
 const right=b.panCrop(zoomed,5,5);near(right.x+right.w,1,'right edge');near(right.y+right.h,1,'bottom edge');
 const corner=b.zoomCrop(w,h,aspect,right,1.5);assert.ok(inside(corner),'zooming out at the edge stays inside');
 const refit=b.fitCrop(w,h,aspect,{...zoomed,w:zoomed.w*1.0001});near(pixelAspect(w,h,refit),aspect,'refit aspect');assert.ok(inside(refit));
 assert.deepEqual(b.fitCrop(w,h,aspect,null),start,'no saved crop: the largest');
});

test('crops: zoomed out below 1 down to the whole image (a 16:9 banner on the 4:3 card), the image kept inside the crop',()=>{
 const card=4/3,whole=b.containCrop(1600,900,card);
 near(b.minZoom(1600,900,card),0.75,'4:3 of 16:9');near(b.minZoom(1080,1920,16/9),1080/1920/(16/9),'tall image');
 assert.equal(b.minZoom(1600,900,16/9),1,'same aspect: whole image is the crop');
 assert.equal(whole.x,0);assert.equal(whole.w,1);near(whole.h,4/3,'taller than the image');near(whole.y,-1/6,'centred');
 near(pixelAspect(1600,900,whole),card,'aspect');assert.ok(b.cropUncovered(whole),'background shows above and below');
 assert.ok(!b.cropUncovered(b.defaultCrop(1600,900,card)),'zoom 1 is covered');
 near(b.cropZoom(1600,900,card,whole),0.75,'its zoom');
 const half=b.zoomCrop(1600,900,card,b.defaultCrop(1600,900,card),0.85);
 assert.ok(half.w>0.75&&half.w<1&&half.h>1,'between: wider than at zoom 1, taller than the image');
 assert.equal(half.x,b.panCrop(half,0,0).x);
 const down=b.panCrop(half,0,5);near(down.y,0,'the image may move down until its top edge');
 const up=b.panCrop(half,0,-5);near(up.y+up.h,1,'and up until its bottom edge');
 const right=b.panCrop(half,5,0);near(right.x+right.w,1,'horizontally still inside');
 assert.deepEqual(b.fitCrop(1600,900,card,whole),whole,'a saved contained crop opens again');
});

test('crops: pixels to draw and where they land, and the CSS that shows the crop in its frame',()=>{
 assert.deepEqual(b.cropPixels(1600,900,{x:0.125,y:0,w:0.75,h:1},1200,900),{sx:200,sy:0,sw:1200,sh:900,dx:0,dy:0,dw:1200,dh:900});
 assert.deepEqual(b.cropPixels(1600,900,{x:0,y:-1/6,w:1,h:4/3},1200,900),{sx:0,sy:0,sw:1600,sh:900,dx:0,dy:113,dw:1200,dh:675},'whole image, centred');
 assert.deepEqual(b.cropStyle({x:0.125,y:0,w:0.75,h:1}),{width:'133.3333%',height:'100%',left:'-16.6667%',top:'0%'});
 assert.deepEqual(b.cropStyle({x:0,y:-1/6,w:1,h:4/3}),{width:'100%',height:'75%',left:'0%',top:'12.5%'});
});

test('object names: a new source <tenant>/<uuid>.<ext>, its crops <tenant>/<uuid>-carousel|card.<ext>',()=>{
 assert.equal(b.bannerObjectName(T,'id1','image/png'),`${T}/id1.png`);
 assert.equal(b.bannerObjectName(T,'id2','image/webp','carousel'),`${T}/id2-carousel.webp`);
 assert.equal(b.bannerObjectName(T,'id2','image/jpeg','card'),`${T}/id2-card.jpg`);
 assert.deepEqual(b.staleFiles(T,[{name:'old.jpg',created_at:'2026-10-23T10:00:00Z'},{name:'new.jpg',created_at:'2026-10-23T11:30:00Z'},{name:'folder',created_at:null}],Date.parse('2026-10-23T12:00:00Z')),[`${T}/old.jpg`]);
});

function client({rpcError=null,uploadError=null,files=[]}={}){
 const calls=[];
 const db={rpc:async(name,args)=>{calls.push(['rpc',name,args]);return rpcError?{data:null,error:rpcError}
   :{data:{productId:args.p_product_id,banner:args.p_banner,updatedAt:'2026-10-23T12:00:00Z',replaced:[`${T}/old-carousel.jpg`]},error:null}},
  storage:{from:bucket=>({
   upload:async(path,body,options)=>{calls.push(['upload',bucket,path,options.contentType,options.upsert]);return {error:uploadError}},
   remove:async paths=>{calls.push(['remove',bucket,[...paths].sort()]);return {data:null,error:null}},
   list:async prefix=>{calls.push(['list',bucket,prefix]);return {data:files,error:null}},
   getPublicUrl:path=>({data:{publicUrl:`https://db.example/storage/v1/object/public/${bucket}/${path}`}})})}};
 return {db,calls};
}
const image=(type,size=1000)=>({blob:{size,type},type});
const CROPS={carousel:{x:0,y:0,w:1,h:1},card:{x:0.125,y:0,w:0.75,h:1}};
const BG='blur';
const ids=()=>{let n=0;return ()=>`id${++n}`};

test('save: a new source and both crops are uploaded without overwriting, then set with set_menu_banner_v1 from admin_ui',async()=>{
 const {db,calls}=client({files:[{name:'stale.jpg',created_at:'2020-01-01T00:00:00Z'}]});
 const saved=await b.saveMenuBanner(db,T,'menu1',{kind:'set',source:image('image/png'),crops:CROPS,background:BG,images:{carousel:image('image/webp'),card:image('image/webp')}},ids());
 assert.deepEqual(calls.filter(c=>c[0]==='upload'),[['upload','menu-banners',`${T}/id1.png`,'image/png',false],
  ['upload','menu-banners',`${T}/id2-carousel.webp`,'image/webp',false],['upload','menu-banners',`${T}/id2-card.webp`,'image/webp',false]]);
 const rpc=calls.find(c=>c[0]==='rpc');
 assert.deepEqual(rpc,['rpc','set_menu_banner_v1',{p_tenant_id:T,p_product_id:'menu1',p_source:'admin_ui',
  p_banner:{source:`${T}/id1.png`,crops:CROPS,background:BG,carousel:`${T}/id2-carousel.webp`,card:`${T}/id2-card.webp`}}]);
 assert.deepEqual(calls.at(-1),['remove','menu-banners',[`${T}/old-carousel.jpg`,`${T}/stale.jpg`]],'replaced and stale files deleted');
 assert.equal(saved.source,`${T}/id1.png`);
 assert.equal(b.bannerUrl(db,saved.card),`https://db.example/storage/v1/object/public/menu-banners/${T}/id2-card.webp`);
});

test('save: a recrop keeps the saved source (only the crops are uploaded); removing sends null; keep does nothing',async()=>{
 let {db,calls}=client();
 await b.saveMenuBanner(db,T,'menu1',{kind:'set',source:{path:`${T}/s.jpg`},crops:CROPS,background:BG,images:{carousel:image('image/jpeg'),card:image('image/jpeg')}},ids());
 assert.deepEqual(calls.filter(c=>c[0]==='upload').map(c=>c[2]),[`${T}/id1-carousel.jpg`,`${T}/id1-card.jpg`]);
 assert.equal(calls.find(c=>c[0]==='rpc')[2].p_banner.source,`${T}/s.jpg`);
 ({db,calls}=client());
 assert.equal(await b.saveMenuBanner(db,T,'menu1',{kind:'remove'}),null);
 assert.deepEqual(calls.filter(c=>c[0]!=='list'&&c[0]!=='remove'),[['rpc','set_menu_banner_v1',{p_tenant_id:T,p_product_id:'menu1',p_banner:null,p_source:'admin_ui'}]]);
 ({db,calls}=client());
 assert.equal(await b.saveMenuBanner(db,T,'menu1',{kind:'keep'}),undefined);
 assert.deepEqual(calls,[]);
});

test('save: a refusal deletes the files just uploaded and explains it in German; oversized and refused uploads stop early',async()=>{
 let {db,calls}=client({rpcError:{code:'42501',message:'Only owners'}});
 await assert.rejects(b.saveMenuBanner(db,T,'menu1',{kind:'set',source:image('image/jpeg'),crops:CROPS,background:BG,images:{carousel:image('image/webp'),card:image('image/webp')}},ids()),
  /Nur Inhaber und Admins/);
 assert.deepEqual(calls.at(-1),['remove','menu-banners',[`${T}/id1.jpg`,`${T}/id2-card.webp`,`${T}/id2-carousel.webp`]]);
 ({db,calls}=client({rpcError:{code:'P0002',message:'menu not found'}}));
 await assert.rejects(b.saveMenuBanner(db,T,'menu1',{kind:'remove'}),/gibt es nicht mehr/);
 ({db,calls}=client({uploadError:{statusCode:'403',message:'new row violates row-level security policy'}}));
 await assert.rejects(b.saveMenuBanner(db,T,'menu1',{kind:'set',source:{path:`${T}/s.jpg`},crops:CROPS,background:BG,images:{carousel:image('image/webp'),card:image('image/webp')}},ids()),/höchstens 60 Dateien/);
 assert.ok(!calls.some(c=>c[0]==='rpc'),'no RPC after a refused upload');
 ({db,calls}=client());
 await assert.rejects(b.saveMenuBanner(db,T,'menu1',{kind:'set',source:{path:`${T}/s.jpg`},crops:CROPS,background:BG,images:{carousel:image('image/webp',6e6),card:image('image/webp')}},ids()),/größer als 5 MB/);
 assert.ok(!calls.some(c=>c[0]==='upload'));
});

// Storage as the policies behave: uploads refused at 60 files in the folder, a file a menu uses is never deleted.
function folder(files,inUse){
 const objects=new Map(files.map(([name,created_at])=>[`${T}/${name}`,created_at]));
 const db={rpc:async(name,args)=>{for(const key of ['source','carousel','card'])inUse.add(args.p_banner[key]);
   return {data:{productId:args.p_product_id,banner:args.p_banner,updatedAt:'2026-10-23T12:00:00Z',replaced:[]},error:null}},
  storage:{from:()=>({
   upload:async path=>{if(objects.size>=60)return {error:{statusCode:'403',message:'new row violates row-level security policy'}};objects.set(path,new Date().toISOString());return {error:null}},
   remove:async paths=>{for(const p of paths)if(!inUse.has(p))objects.delete(p);return {data:null,error:null}},
   list:async()=>({data:[...objects].map(([path,created_at])=>({name:path.slice(T.length+1),created_at})),error:null}),
   getPublicUrl:path=>({data:{publicUrl:path}})})}};
 return {db,objects};
}

test('save: a full folder with leftovers of deleted menus frees them before the upload instead of locking at 60 files',async()=>{
 const inUse=new Set(),files=[];
 for(let i=0;i<15;i++)for(const name of [`m${i}.jpg`,`m${i}-carousel.jpg`,`m${i}-card.jpg`]){files.push([name,'2026-10-01T00:00:00Z']);inUse.add(`${T}/${name}`)}
 for(let i=0;i<5;i++)for(const name of [`gone${i}.jpg`,`gone${i}-carousel.jpg`,`gone${i}-card.jpg`])files.push([name,i?'2026-10-01T00:00:00Z':new Date().toISOString()]);
 const {db,objects}=folder(files,inUse);
 assert.equal(objects.size,60);
 const saved=await b.saveMenuBanner(db,T,'new-menu',{kind:'set',source:image('image/png'),crops:CROPS,background:BG,images:{carousel:image('image/webp'),card:image('image/webp')}},ids());
 assert.equal(saved.source,`${T}/id1.png`);
 assert.equal(objects.size,48,'15 banners in use and the new one');
 assert.ok([...inUse].every(p=>objects.has(p)),'files in use are kept');
 assert.ok(![...objects.keys()].some(p=>p.includes('/gone')),'leftovers of deleted menus, also recent ones, are gone');
 const recrop=await b.saveMenuBanner(db,T,'m0',{kind:'set',source:{path:`${T}/m0.jpg`},crops:CROPS,background:BG,images:{carousel:image('image/jpeg'),card:image('image/jpeg')}},ids());
 assert.equal(recrop.source,`${T}/m0.jpg`);
});

test('save: below the cap a fresh unused file (a save running elsewhere) survives the upload, an hour-old one is deleted',async()=>{
 const fresh=new Date().toISOString();
 const {db,objects}=folder([['m0.jpg','2026-10-01T00:00:00Z'],['m0-carousel.jpg','2026-10-01T00:00:00Z'],['m0-card.jpg','2026-10-01T00:00:00Z'],
  ['running.png',fresh],['running-carousel.webp',fresh],['running-card.webp',fresh],['left.jpg','2026-10-01T00:00:00Z']],new Set([`${T}/m0.jpg`,`${T}/m0-carousel.jpg`,`${T}/m0-card.jpg`]));
 await b.saveMenuBanner(db,T,'m1',{kind:'set',source:image('image/png'),crops:CROPS,background:BG,images:{carousel:image('image/webp'),card:image('image/webp')}},ids());
 for(const name of ['running.png','running-carousel.webp','running-card.webp'])assert.ok(objects.has(`${T}/${name}`),name);
 assert.ok(!objects.has(`${T}/left.jpg`),'stale leftover deleted');
});
