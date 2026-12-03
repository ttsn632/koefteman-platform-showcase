// Product videos in the admin (src/productVideo.ts, docs/PRODUKTVIDEOS.md): file checks (type by MIME or extension,
// 50 MB, at most 60 s), object names, a product's video read back from its columns, video rows of the library, and the
// saves against a mocked Storage and RPC client: a new video into the library (stale files deleted first, the exact RPC
// payload, uploads deleted again on a refusal), a product's video set from a new or a library video or removed, a
// failed set after add reporting the library entry, and deleting a library video from its bucket. No network. The RPCs
// and policies are tested in supabase/tests/product_videos.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const v=await loadModule('../src/productVideo.ts');
const img=await loadModule('../src/productImage.ts');
const T='b0a20000-0000-4000-8000-00000000000a';

test('files: MP4, WebM and MOV (also by extension) up to 50 MB and 60 s; anything else is explained',()=>{
 assert.equal(v.videoTypeOf({type:'video/mp4'}),'video/mp4');
 assert.equal(v.videoTypeOf({type:'video/quicktime',name:'IMG_0001.MOV'}),'video/quicktime','iPhone');
 assert.equal(v.videoTypeOf({type:'',name:'clip.MOV'}),'video/quicktime','no type: extension');
 assert.equal(v.videoTypeOf({type:'video/x-m4v',name:'a.m4v'}),'video/mp4');
 assert.equal(v.videoTypeOf({type:'video/x-msvideo',name:'a.avi'}),null,'avi');
 assert.equal(v.videoTypeOf({type:'image/jpeg',name:'a.mp4'}),null,'an image');
 assert.equal(v.videoFileProblem({type:'video/mp4',size:v.VIDEO_MAX_BYTES}),null);
 assert.match(v.videoFileProblem({type:'video/mp4',size:v.VIDEO_MAX_BYTES+1}),/größer als 50 MB/);
 assert.match(v.videoFileProblem({type:'image/jpeg',size:10}),/Bitte ein Video wählen/);
 assert.match(v.videoFileProblem({type:'video/x-msvideo',size:10,name:'a.avi'}),/MP4, WebM oder MOV/);
 assert.equal(v.videoDurationProblem(60.4),null,'a few frames over 60 s');
 assert.match(v.videoDurationProblem(61),/61 Sekunden lang, erlaubt sind höchstens 60/);
 assert.match(v.videoDurationProblem(NaN),/Länge des Videos konnte nicht gelesen/);
 assert.match(v.videoDurationProblem(Infinity),/Länge/);
 assert.equal(v.durationMs(60.4),60000,'stored at most 60 s');assert.equal(v.durationMs(14.9876),14988);assert.equal(v.durationMs(0.0001),1);
 assert.equal(v.durationText(15000),'0:15');assert.equal(v.durationText(60000),'1:00');assert.equal(v.durationText(null),'');
 assert.equal(v.videoObjectName(T,'u1','video/quicktime'),`${T}/u1.mov`);
 assert.equal(v.posterObjectName(T,'u1','image/webp'),`${T}/u1-poster.webp`);assert.equal(v.posterObjectName(T,'u1','image/jpeg'),`${T}/u1-poster.jpg`);
 assert.equal(v.VIDEO_ACCEPT,'video/*');assert.equal(v.VIDEO_MAX_SECONDS,60);
});

test('stored video: read back from the product columns and the RPC answer; library rows keep kind, poster and length',()=>{
 const row={video_media_id:'m1',video_path:`${T}/m1.mp4`,video_poster_path:`${T}/m1-poster.webp`};
 assert.deepEqual(v.productVideoOf(row),{mediaId:'m1',path:`${T}/m1.mp4`,posterPath:`${T}/m1-poster.webp`});
 assert.equal(v.productVideoOf({...row,video_poster_path:null}),null);assert.equal(v.productVideoOf(null),null);
 assert.deepEqual(v.normalizeProductVideo({mediaId:'m1',path:row.video_path,posterPath:row.video_poster_path}),v.productVideoOf(row));
 assert.equal(v.PRODUCT_VIDEO_COLUMNS,'video_media_id,video_path,video_poster_path');
 assert.deepEqual(img.normalizeMedia({id:'m1',kind:'video',path:`${T}/m1.mp4`,thumb_path:null,poster_path:`${T}/m1-poster.webp`,duration_ms:15000,width:1080,height:1920,created_at:null}),
  {id:'m1',kind:'video',path:`${T}/m1.mp4`,thumbPath:null,posterPath:`${T}/m1-poster.webp`,durationMs:15000,width:1080,height:1920,createdAt:null});
 assert.equal(img.normalizeMedia({id:'m1',kind:'video',path:`${T}/m1.mp4`,width:1,height:1}),null,'a video without poster');
 assert.equal(img.MEDIA_COLUMNS,'id,kind,path,thumb_path,poster_path,duration_ms,width,height,created_at');
 const list=[{id:'a',kind:'image'},{id:'b',kind:'video'}];
 assert.deepEqual(img.photosOnly(list).map(m=>m.id),['a'],'photo pickers never offer a video');
 assert.deepEqual(img.mediaUsers([{id:'1',name:'A',video_media_id:'m1'},{id:'2',name:'B',image_media_id:'m1'},{id:'3',name:'C'}],'m1').map(x=>x.name),['A','B']);
});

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
const NEW={video:{blob:{size:5e6},type:'video/quicktime'},poster:{blob:{size:1000},type:'image/webp'},width:1080,height:1920,durationMs:14988};
const ids=(...list)=>()=>list.shift();
const OLD=new Date(Date.now()-2*3600e3).toISOString(),YOUNG=new Date().toISOString();
const added=a=>({data:{id:'u1',kind:'video',path:a.p_path,thumbPath:null,posterPath:a.p_poster_path,durationMs:a.p_duration_ms,width:a.p_width,height:a.p_height,createdAt:null},error:null});
const VIDEO={id:'u1',kind:'video',path:`${T}/u1.mov`,thumbPath:null,posterPath:`${T}/u1-poster.webp`,durationMs:14988,width:1080,height:1920,createdAt:null};

test('library: a new video is uploaded with its poster and added with the exact payload; stale files go first; a refusal deletes the uploads',async()=>{
 const db=mockDb({files:[{name:'old.mp4',created_at:OLD},{name:'young.mp4',created_at:YOUNG}],rpc:{add_product_video_v1:added}});
 assert.deepEqual(await v.addVideoToLibrary(db,T,NEW,ids('u1')),VIDEO);
 assert.deepEqual(db.calls,[
  ['list','product-videos',T,200],['remove','product-videos',[`${T}/old.mp4`]],
  ['upload','product-videos',`${T}/u1.mov`,'video/quicktime',false],['upload','product-videos',`${T}/u1-poster.webp`,'image/webp',false],
  ['rpc','add_product_video_v1',{p_tenant_id:T,p_path:`${T}/u1.mov`,p_poster_path:`${T}/u1-poster.webp`,p_width:1080,p_height:1920,p_duration_ms:14988,p_source:'admin_ui'}]]);
 const refused=mockDb({rpc:{add_product_video_v1:()=>({data:null,error:{code:'42501',message:'no'}})}});
 await assert.rejects(v.addVideoToLibrary(refused,T,NEW,ids('u1')),/Nur Inhaber und Admins/);
 assert.deepEqual(refused.calls.at(-1),['remove','product-videos',[`${T}/u1-poster.webp`,`${T}/u1.mov`]]);
 const big=mockDb();
 await assert.rejects(v.addVideoToLibrary(big,T,{...NEW,video:{blob:{size:v.VIDEO_MAX_BYTES+1},type:'video/mp4'}},ids('u1')),/größer als 50 MB/);
 assert.equal(big.calls.filter(c=>c[0]==='upload').length,0,'nothing uploaded');
 const tooLarge=mockDb({upload:path=>path.endsWith('.mov')?{statusCode:'413',message:'Payload too large'}:null});
 await assert.rejects(v.addVideoToLibrary(tooLarge,T,NEW,ids('u1')),/größer als 50 MB/);
});

test('product video: set from a new or a library video, removed, kept; a failed set after add reports the library entry',async()=>{
 const set=a=>({data:{productId:a.p_product_id,video:a.p_media_id?{mediaId:a.p_media_id,path:`${T}/u1.mov`,posterPath:`${T}/u1-poster.webp`}:null},error:null});
 const db=mockDb({rpc:{add_product_video_v1:added,set_product_video_v1:set}});
 assert.deepEqual(await v.saveProductVideo(db,T,'p1',{kind:'set',media:NEW},ids('u1')),{mediaId:'u1',path:`${T}/u1.mov`,posterPath:`${T}/u1-poster.webp`});
 assert.deepEqual(db.calls.at(-1),['rpc','set_product_video_v1',{p_tenant_id:T,p_product_id:'p1',p_media_id:'u1',p_source:'admin_ui'}]);
 const lib=mockDb({rpc:{set_product_video_v1:set}});
 await v.saveProductVideo(lib,T,'p1',{kind:'set',media:VIDEO});
 assert.deepEqual(lib.calls,[['rpc','set_product_video_v1',{p_tenant_id:T,p_product_id:'p1',p_media_id:'u1',p_source:'admin_ui'}]],'a library video is not uploaded again');
 const rm=mockDb({rpc:{set_product_video_v1:set}});
 assert.equal(await v.saveProductVideo(rm,T,'p1',{kind:'remove'}),null);
 assert.equal(rm.calls[0][2].p_media_id,null);
 assert.equal(await v.saveProductVideo(mockDb(),T,'p1',{kind:'keep'}),undefined);
 const failing=mockDb({rpc:{add_product_video_v1:added,set_product_video_v1:()=>({data:null,error:{code:'P0002',message:'product not found'}})}});
 const err=await v.saveProductVideo(failing,T,'p1',{kind:'set',media:NEW},ids('u1')).catch(e=>e);
 assert.match(err.message,/gibt es nicht mehr/);assert.deepEqual(err.addedMedia,VIDEO);
 assert.equal(failing.calls.filter(c=>c[0]==='remove').length,0,'the library video stays');
});

test('delete: a library video leaves the library and its files the bucket the database names; a used one is explained',async()=>{
 const db=mockDb({rpc:{delete_product_media_v1:()=>({data:{id:'u1',kind:'video',bucket:'product-videos',deleted:[`${T}/u1.mov`,`${T}/u1-poster.webp`]},error:null})}});
 await v.deleteVideoFromLibrary(db,T,'u1');
 assert.deepEqual(db.calls,[['rpc','delete_product_media_v1',{p_tenant_id:T,p_media_id:'u1',p_source:'admin_ui'}],['remove','product-videos',[`${T}/u1-poster.webp`,`${T}/u1.mov`]]]);
 const used=mockDb({rpc:{delete_product_media_v1:()=>({data:null,error:{code:'23503',message:'used'}})}});
 await assert.rejects(v.deleteVideoFromLibrary(used,T,'u1'),/zuerst das Video entfernen/);
 const photo=mockDb({rpc:{delete_product_media_v1:()=>({data:{id:'m1',kind:'image',bucket:'product-images',deleted:[`${T}/m1.webp`]},error:null})}});
 await img.deletePhotoFromLibrary(photo,T,'m1');
 assert.deepEqual(photo.calls.at(-1),['remove','product-images',[`${T}/m1.webp`]]);
 assert.equal(v.videoUrl(db,`${T}/u1.mov`),`https://cdn.test/product-videos/${T}/u1.mov`);
});
