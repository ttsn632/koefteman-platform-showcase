// Product photos and the media library in the admin (src/productImage.ts, docs/PRODUKTFOTOS.md): a product's photo
// read back from its columns, library rows, the crop math of both presets (square 1:1 and 4:3, always inside the photo),
// scaling, file checks, object names, the photo guide, and the saves against a mocked Storage and RPC client: a new
// photo into the library (stale files deleted first, the exact RPC payload, uploads deleted again on a refusal), a
// product's photo set from a new or a library photo (crops uploaded, replaced and stale files deleted, crops deleted
// again on a refusal while the library photo stays), removing a photo and deleting a library photo. No network. The
// RPCs and policies are tested in supabase/tests/product_images.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const p=await loadModule('../src/productImage.ts');
const T='b0a20000-0000-4000-8000-00000000000a';
const near=(a,e,msg)=>assert.ok(Math.abs(a-e)<1e-9,`${msg}: ${a} vs ${e}`);
const pixelAspect=(w,h,c)=>(c.w*w)/(c.h*h);
const inside=c=>c.x>=0&&c.y>=0&&c.x+c.w<=1+1e-9&&c.y+c.h<=1+1e-9;
const CROPS={square:{x:0.125,y:0,w:0.75,h:1},wide:{x:0,y:0,w:1,h:1}};
const ROW={image_media_id:'m1',image_crops:CROPS,image_square_path:`${T}/r-square.webp`,image_wide_path:`${T}/r-wide.webp`,image_small_path:`${T}/r-small.webp`};

test('stored photo: read back from the product columns with both crops; anything missing or malformed is no photo',()=>{
 assert.deepEqual(p.productImageOf(ROW),{mediaId:'m1',square:`${T}/r-square.webp`,wide:`${T}/r-wide.webp`,small:`${T}/r-small.webp`,crops:CROPS});
 assert.equal(p.productImageOf({...ROW,image_small_path:null}),null,'without the small copy');
 assert.equal(p.productImageOf(null),null);
 assert.equal(p.productImageOf({...ROW,image_media_id:null}),null,'no photo');
 assert.equal(p.productImageOf({...ROW,image_wide_path:null}),null);
 assert.equal(p.productImageOf({...ROW,image_crops:{square:CROPS.square}}),null,'missing crop');
 assert.equal(p.productImageOf({...ROW,image_crops:{...CROPS,wide:{x:-0.1,y:0,w:1,h:1}}}),null,'outside the photo');
 assert.equal(p.productImageOf({...ROW,image_crops:{...CROPS,wide:{x:'0',y:0,w:1,h:1}}}),null,'text');
 assert.deepEqual(p.normalizeProductImage({mediaId:'m1',square:ROW.image_square_path,wide:ROW.image_wide_path,small:ROW.image_small_path,crops:CROPS}),p.productImageOf(ROW),'the RPC answer');
 assert.equal(p.normalizeProductImage(null),null);
 assert.deepEqual(p.normalizeMedia({id:'m1',path:`${T}/m1.webp`,thumb_path:`${T}/m1-thumb.webp`,width:2400,height:1800,created_at:'2026-10-31T10:00:00Z'}),
  {id:'m1',kind:'image',path:`${T}/m1.webp`,thumbPath:`${T}/m1-thumb.webp`,posterPath:null,durationMs:null,width:2400,height:1800,createdAt:'2026-10-31T10:00:00Z'});
 assert.equal(p.normalizeMedia({id:'m1',path:`${T}/m1.webp`,thumbPath:null,width:10,height:10}).thumbPath,null,'without library copy');
 assert.equal(p.normalizeMedia({id:'m1',path:`${T}/m1.webp`,width:0,height:10}),null);
 assert.equal(p.PRODUCT_IMAGE_COLUMNS,'image_media_id,image_crops,image_square_path,image_wide_path,image_small_path');
});

test('crops: the largest centred square and 4:3 crop, inside the photo, for landscape, portrait and square phone photos',()=>{
 assert.deepEqual(p.PHOTO_PRESET_KEYS,['wide','square'],'the shop crop first');
 assert.deepEqual([p.PHOTO_PRESETS.square.width,p.PHOTO_PRESETS.square.height,p.PHOTO_PRESETS.wide.width,p.PHOTO_PRESETS.wide.height],[800,800,1200,900]);
 assert.deepEqual(p.SMALL_SIZE,{width:480,height:360},'the 4:3 crop at row size');
 assert.deepEqual(p.PHOTO_FILE_KINDS,['wide','square','small']);
 for(const [w,h] of [[4032,3024],[3024,4032],[3000,3000],[1920,1080]]){
  const crops=p.defaultPhotoCrops(w,h);
  for(const key of p.PHOTO_PRESET_KEYS){
   const c=crops[key],aspect=p.PHOTO_PRESETS[key].aspect;
   near(pixelAspect(w,h,c),aspect,`${key} ${w}x${h}`);assert.ok(inside(c),`${key} ${w}x${h} inside`);
   assert.ok(c.w===1||c.h===1,'as large as the photo allows');
   near(c.x+c.w/2,0.5,'centred x');near(c.y+c.h/2,0.5,'centred y');
   near(p.photoCropZoom(w,h,aspect,c),1,'zoom 1');
  }
 }
 assert.deepEqual(p.defaultPhotoCrops(4000,3000).wide,{x:0,y:0,w:1,h:1},'a 4:3 phone photo is the wide crop as it is');
 near(p.defaultPhotoCrops(4000,3000).square.w,0.75,'square of 4:3');
});

test('crops: zoom keeps the centre and never goes below the largest crop; a saved crop fits again',()=>{
 const w=4000,h=3000,start=p.defaultPhotoCrop(w,h,1);
 const zoomed=p.zoomPhotoCrop(w,h,1,start,2);
 near(zoomed.w,start.w/2,'half');near(pixelAspect(w,h,zoomed),1,'square');near(zoomed.x+zoomed.w/2,0.5,'centre kept');
 assert.deepEqual(p.zoomPhotoCrop(w,h,1,start,0.3),start,'never zoomed out past the photo');
 assert.equal(p.photoCropZoom(w,h,1,p.zoomPhotoCrop(w,h,1,start,99)),p.MAX_ZOOM,'zoom capped');
 const corner={x:0.5,y:0.5,w:0.375,h:0.5};
 const fitted=p.fitPhotoCrops(w,h,{square:corner});
 near(fitted.square.w,corner.w,'saved zoom');near(fitted.square.x,corner.x,'saved place');
 assert.deepEqual(fitted.wide,p.defaultPhotoCrop(w,h,4/3),'a missing crop starts at the largest');
 assert.ok(inside(p.fitPhotoCrops(w,h,{square:{x:0.9,y:0,w:0.75,h:1}}).square),'a crop that no longer fits is moved inside');
});

test('files: any image (phone photos) up to 40 MB; scaled down to the long edge, never up',()=>{
 for(const type of ['image/jpeg','image/png','image/webp','image/heic',''])assert.equal(p.photoFileProblem({type,size:12*1024*1024}),null,type||'no type');
 assert.match(p.photoFileProblem({type:'application/pdf',size:1000}),/Foto wählen/);
 assert.match(p.photoFileProblem({type:'image/jpeg',size:41*1024*1024}),/zu groß/);
 assert.deepEqual(p.scaledSize(4032,3024,p.PHOTO_MAX_EDGE),{width:2400,height:1800});
 assert.deepEqual(p.scaledSize(3024,4032,p.PHOTO_MAX_EDGE),{width:1800,height:2400});
 assert.deepEqual(p.scaledSize(1200,900,p.PHOTO_MAX_EDGE),{width:1200,height:900});
 assert.deepEqual(p.scaledSize(4032,3024,p.THUMB_MAX_EDGE),{width:480,height:360});
 assert.equal(p.PHOTO_ACCEPT,'image/*');
});

test('object names and the photo guide (light, background, angle) shown with every upload',()=>{
 assert.equal(p.photoObjectName(T,'u1','image/webp'),`${T}/u1.webp`);
 assert.equal(p.photoObjectName(T,'u1','image/jpeg','thumb'),`${T}/u1-thumb.jpg`);
 assert.equal(p.photoObjectName(T,'u2','image/png','square'),`${T}/u2-square.png`);
 assert.equal(p.photoObjectName(T,'u2','image/webp','wide'),`${T}/u2-wide.webp`);
 assert.equal(p.photoObjectName(T,'u2','image/webp','small'),`${T}/u2-small.webp`);
 assert.deepEqual(p.PHOTO_GUIDE.map(t=>t.title),['Licht','Hintergrund','Winkel','Ausschnitt','Schärfe']);
 assert.match(p.PHOTO_GUIDE[0].text,/Tageslicht/);assert.match(p.PHOTO_GUIDE[2].text,/45°/);
 assert.equal(p.usageText([]),'Von keinem Produkt verwendet');
 assert.equal(p.usageText(['Köfte','Ayran']),'Verwendet bei Köfte, Ayran');
 assert.equal(p.usageText(['A','B','C','D']),'Verwendet bei A, B und 2 weiteren');
 assert.deepEqual(p.mediaUsers([{id:'1',name:'A',image_media_id:'m1'},{id:'2',name:'B',image_media_id:null},{id:'3',name:'C',image_media_id:'m1'}],'m1').map(x=>x.name),['A','C']);
});

// A Storage bucket and RPC client: files in the folder (name, created_at), every call recorded; rpc answers per name.
function mockDb({files=[],rpc={},upload=()=>null}={}){
 const calls=[];
 return {calls,
  async rpc(name,args){calls.push(['rpc',name,args]);return rpc[name]?.(args)??{data:null,error:null}},
  storage:{from(bucket){return{
   async upload(path,body,options){calls.push(['upload',bucket,path,options.contentType,options.upsert]);return{error:upload(path)}},
   async remove(paths){calls.push(['remove',bucket,[...paths].sort()]);return{data:null,error:null}},
   async list(prefix,options){calls.push(['list',bucket,prefix,options.limit]);return{data:files,error:null}},
   getPublicUrl:path=>({data:{publicUrl:`https://cdn.test/${bucket}/${path}`}})}}}};
}
const file=(type,size=1000)=>({blob:{size},type});
const NEW={photo:file('image/webp'),thumb:file('image/webp'),width:2400,height:1800};
const MEDIA=id=>({id,kind:'image',path:`${T}/${id}.webp`,thumbPath:`${T}/${id}-thumb.webp`,posterPath:null,durationMs:null,width:2400,height:1800,createdAt:null});
const ids=(...list)=>()=>list.shift();
const OLD=new Date(Date.now()-2*3600e3).toISOString(),YOUNG=new Date().toISOString();

test('library: a new photo is uploaded with its copy and added with the exact payload; stale files are deleted first',async()=>{
 const db=mockDb({files:[{name:'old.webp',created_at:OLD},{name:'young.webp',created_at:YOUNG}],
  rpc:{add_product_media_v1:a=>({data:{id:'u1',path:a.p_path,thumbPath:a.p_thumb_path,width:a.p_width,height:a.p_height,createdAt:YOUNG},error:null})}});
 const media=await p.addPhotoToLibrary(db,T,NEW,ids('u1'));
 assert.deepEqual(media,{id:'u1',kind:'image',path:`${T}/u1.webp`,thumbPath:`${T}/u1-thumb.webp`,posterPath:null,durationMs:null,width:2400,height:1800,createdAt:YOUNG});
 assert.deepEqual(db.calls,[
  ['list','product-images',T,1000],['remove','product-images',[`${T}/old.webp`]],
  ['upload','product-images',`${T}/u1.webp`,'image/webp',false],['upload','product-images',`${T}/u1-thumb.webp`,'image/webp',false],
  ['rpc','add_product_media_v1',{p_tenant_id:T,p_path:`${T}/u1.webp`,p_thumb_path:`${T}/u1-thumb.webp`,p_width:2400,p_height:1800,p_source:'admin_ui'}]]);
});

test('library: a full folder deletes every unused file first; a refusal deletes the uploads again and explains it',async()=>{
 const full=Array.from({length:999},(_,i)=>({name:`f${i}.webp`,created_at:YOUNG}));
 const db=mockDb({files:full,rpc:{add_product_media_v1:()=>({data:null,error:{code:'42501',message:'no'}})}});
 await assert.rejects(p.addPhotoToLibrary(db,T,NEW,ids('u1')),/Nur Inhaber und Admins/);
 assert.equal(db.calls[1][2].length,999,'all files of the full folder offered for deletion');
 assert.deepEqual(db.calls.at(-1),['remove','product-images',[`${T}/u1-thumb.webp`,`${T}/u1.webp`]]);
 const big=mockDb();
 await assert.rejects(p.addPhotoToLibrary(big,T,{...NEW,photo:file('image/jpeg',6*1024*1024)},ids('u1')),/größer als 5 MB/);
 assert.equal(big.calls.filter(c=>c[0]==='upload').length,0,'nothing uploaded');
 const refused=mockDb({upload:path=>path.endsWith('-thumb.webp')?{statusCode:'403',message:'new row violates row-level security policy'}:null});
 await assert.rejects(p.addPhotoToLibrary(refused,T,NEW,ids('u1')),/höchstens 1000 Dateien/);
 assert.deepEqual(refused.calls.at(-1),['remove','product-images',[`${T}/u1.webp`]],'the uploaded photo is deleted again');
});

test('product photo: a new photo goes into the library, its crops are uploaded and set; replaced files are deleted',async()=>{
 const db=mockDb({rpc:{
  add_product_media_v1:a=>({data:{id:'u1',path:a.p_path,thumbPath:a.p_thumb_path,width:2400,height:1800},error:null}),
  set_product_image_v1:a=>({data:{productId:a.p_product_id,image:a.p_image,replaced:[`${T}/old-square.webp`,`${T}/old-wide.webp`]},error:null})}});
 const draft={kind:'set',media:NEW,crops:CROPS,images:{square:file('image/webp'),wide:file('image/jpeg'),small:file('image/jpeg')}};
 const saved=await p.saveProductImage(db,T,'koefte',draft,ids('u1','r1'));
 assert.deepEqual(saved,{mediaId:'u1',square:`${T}/r1-square.webp`,wide:`${T}/r1-wide.jpg`,small:`${T}/r1-small.jpg`,crops:CROPS});
 const set=db.calls.find(c=>c[1]==='set_product_image_v1');
 assert.deepEqual(set[2],{p_tenant_id:T,p_product_id:'koefte',p_source:'admin_ui',p_image:{mediaId:'u1',square:`${T}/r1-square.webp`,wide:`${T}/r1-wide.jpg`,small:`${T}/r1-small.jpg`,crops:CROPS}});
 assert.deepEqual(db.calls.filter(c=>c[0]==='upload').map(c=>c[2]),[`${T}/u1.webp`,`${T}/u1-thumb.webp`,`${T}/r1-wide.jpg`,`${T}/r1-square.webp`,`${T}/r1-small.jpg`]);
 assert.ok(db.calls.indexOf(set)>db.calls.findIndex(c=>c[1]==='add_product_media_v1'),'library first');
 assert.deepEqual(db.calls.at(-1),['remove','product-images',[`${T}/old-square.webp`,`${T}/old-wide.webp`]]);
});

test('product photo: from the library only the crops are uploaded; a refusal deletes them again, the library keeps the photo',async()=>{
 const db=mockDb({rpc:{set_product_image_v1:()=>({data:null,error:{code:'22023',message:'The crops must be square and 4:3'}})}});
 const draft={kind:'set',media:MEDIA('m1'),crops:CROPS,images:{square:file('image/webp'),wide:file('image/webp'),small:file('image/webp')}};
 await assert.rejects(p.saveProductImage(db,T,'koefte',draft,ids('r1')),/square and 4:3/);
 assert.equal(db.calls.filter(c=>c[1]==='add_product_media_v1').length,0,'no new library entry');
 assert.deepEqual(db.calls.filter(c=>c[0]==='upload').map(c=>c[2]),[`${T}/r1-wide.webp`,`${T}/r1-square.webp`,`${T}/r1-small.webp`]);
 assert.deepEqual(db.calls.at(-1),['remove','product-images',[`${T}/r1-small.webp`,`${T}/r1-square.webp`,`${T}/r1-wide.webp`]]);
 const gone=mockDb({rpc:{set_product_image_v1:()=>({data:null,error:{code:'P0002'}})}});
 await assert.rejects(p.saveProductImage(gone,T,'koefte',draft,ids('r1')),/Produkt gibt es nicht mehr/);
});

test('product photo: near a full folder makeRoom accounts for all three crop files before upload',async()=>{
 // 998 + 2 would not exceed 1000; 998 + 3 (wide/square/small) must trigger a full clear so the third crop fits.
 const nearFull=Array.from({length:998},(_,i)=>({name:`f${i}.webp`,created_at:YOUNG}));
 const fromLibrary=mockDb({files:nearFull,rpc:{set_product_image_v1:a=>({data:{productId:a.p_product_id,image:a.p_image,replaced:[]},error:null})}});
 const draft={kind:'set',media:MEDIA('m1'),crops:CROPS,images:{square:file('image/webp'),wide:file('image/webp'),small:file('image/webp')}};
 await p.saveProductImage(fromLibrary,T,'koefte',draft,ids('r1'));
 assert.equal(fromLibrary.calls.find(c=>c[0]==='remove')[2].length,998,'998 + 3 crop slots clears the folder');
 assert.deepEqual(fromLibrary.calls.filter(c=>c[0]==='upload').map(c=>c[2]),[`${T}/r1-wide.webp`,`${T}/r1-square.webp`,`${T}/r1-small.webp`]);
 const afterAdd=mockDb({files:nearFull,rpc:{
  add_product_media_v1:a=>({data:{id:'u1',path:a.p_path,thumbPath:a.p_thumb_path,width:2400,height:1800},error:null}),
  set_product_image_v1:a=>({data:{productId:a.p_product_id,image:a.p_image,replaced:[]},error:null})}});
 await p.saveProductImage(afterAdd,T,'koefte',{...draft,media:NEW},ids('u1','r2'));
 const cropRoom=afterAdd.calls.filter(c=>c[0]==='remove').find(c=>c[2].length===998);
 assert.ok(cropRoom,'after addPhotoToLibrary, makeRoom(3) still clears a near-full folder');
});

test('product photo: a failed set after add reports the library entry so a retry reuses it',async()=>{
 const db=mockDb({rpc:{
  add_product_media_v1:a=>({data:{id:'u1',path:a.p_path,thumbPath:a.p_thumb_path,width:2400,height:1800},error:null}),
  set_product_image_v1:()=>({data:null,error:{code:'22023',message:'The crops must be square and 4:3'}})}});
 const draft={kind:'set',media:NEW,crops:CROPS,images:{square:file('image/webp'),wide:file('image/webp'),small:file('image/webp')}};
 const err=await p.saveProductImage(db,T,'koefte',draft,ids('u1','r1')).then(()=>null,e=>e);
 assert.ok(err instanceof Error);
 assert.deepEqual(err.addedMedia,{id:'u1',kind:'image',path:`${T}/u1.webp`,thumbPath:`${T}/u1-thumb.webp`,posterPath:null,durationMs:null,width:2400,height:1800,createdAt:null});
 assert.equal(db.calls.filter(c=>c[1]==='add_product_media_v1').length,1);
 const retry=mockDb({rpc:{set_product_image_v1:a=>({data:{productId:a.p_product_id,image:a.p_image,replaced:[]},error:null})}});
 const saved=await p.saveProductImage(retry,T,'koefte',{...draft,media:err.addedMedia},ids('r2'));
 assert.equal(retry.calls.filter(c=>c[1]==='add_product_media_v1').length,0,'retry uses the reported library entry');
 assert.equal(saved.mediaId,'u1');
 assert.deepEqual(retry.calls.filter(c=>c[0]==='upload').map(c=>c[2]),[`${T}/r2-wide.webp`,`${T}/r2-square.webp`,`${T}/r2-small.webp`]);
});

test('product photo: keep changes nothing, remove sets null and deletes the freed crops',async()=>{
 const keep=mockDb();
 assert.equal(await p.saveProductImage(keep,T,'koefte',{kind:'keep'}),undefined);
 assert.deepEqual(keep.calls,[]);
 const db=mockDb({rpc:{set_product_image_v1:()=>({data:{image:null,replaced:[`${T}/r1-square.webp`,`${T}/r1-wide.webp`]},error:null})}});
 assert.equal(await p.saveProductImage(db,T,'koefte',{kind:'remove'}),null);
 assert.deepEqual(db.calls[0],['rpc','set_product_image_v1',{p_tenant_id:T,p_product_id:'koefte',p_image:null,p_source:'admin_ui'}]);
 assert.deepEqual(db.calls.at(-1),['remove','product-images',[`${T}/r1-square.webp`,`${T}/r1-wide.webp`]]);
});

test('library: deleting an unused photo removes its files; a photo in use is refused with a hint',async()=>{
 const db=mockDb({rpc:{delete_product_media_v1:()=>({data:{id:'m1',deleted:[`${T}/m1-thumb.webp`,`${T}/m1.webp`]},error:null})}});
 await p.deletePhotoFromLibrary(db,T,'m1');
 assert.deepEqual(db.calls,[['rpc','delete_product_media_v1',{p_tenant_id:T,p_media_id:'m1',p_source:'admin_ui'}],['remove','product-images',[`${T}/m1-thumb.webp`,`${T}/m1.webp`]]]);
 const used=mockDb({rpc:{delete_product_media_v1:()=>({data:null,error:{code:'23503',message:'The photo is used by 2 product(s)'}})}});
 await assert.rejects(p.deletePhotoFromLibrary(used,T,'m1'),/noch von einem Produkt verwendet/);
 assert.equal(used.calls.filter(c=>c[0]==='remove').length,0);
 assert.equal(p.photoUrl(db,`${T}/m1.webp`),`https://cdn.test/product-images/${T}/m1.webp`);
});
