// Marketing → Werbemittel → Social Media (src/socialAssets.ts, docs/WERBEMITTEL.md "Social Media"): the folder "assets"
// with insta, facebook and tiktok, the exact sizes, every image on paper beige with only the restaurant's logo, the
// profile pictures circle-safe, the Facebook cover's logo inside the phone's middle, the templates as the empty frame of
// an ad asset (composeAdFrame, the same border and logo place as composeAdAsset), the figure found in the logo's own
// pixels, and LIESMICH. No browser, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const s=await loadModule('../src/socialAssets.ts');
const c=await loadModule('../src/menuBannerCompose.ts');
const LOGO=900/155,MARK=177/155;
const photo=(over={})=>({template:'photo',color:'#fbf1dc',title:'Köfte Classic Menü',badge:'',showSaving:true,validUntil:null,
 lines:['Köfte im Brot','Pommes','Getränk nach Wahl'],priceCents:1190,singleCents:1420,photoCount:3,logoAspect:LOGO,...over});
const images=scene=>scene.ops.filter(o=>o.op==='logo'||o.op==='mark');
const near=(a,b,eps=0.02)=>Math.abs(a-b)<=eps;

test('folders and files: assets/insta, assets/facebook, assets/tiktok with the exact platform sizes as PNG',()=>{
 assert.equal(s.SOCIAL_ROOT,'assets');
 assert.deepEqual(s.SOCIAL_FOLDERS.map(f=>f.folder),['insta','facebook','tiktok']);
 assert.deepEqual(s.SOCIAL_ASSETS.map(a=>[a.path,a.width,a.height]),[
  ['insta/profilbild_1080x1080.png',1080,1080],['insta/post-vorlage_1080x1350.png',1080,1350],['insta/story-vorlage_1080x1920.png',1080,1920],
  ['facebook/profilbild_1080x1080.png',1080,1080],['facebook/titelbild_1640x624.png',1640,624],
  ['tiktok/profilbild_1080x1080.png',1080,1080],['tiktok/video-cover_1080x1920.png',1080,1920]]);
 assert.equal(s.SOCIAL_ZIP,'Social-Media_assets.zip');
});

test('every image: the scene has the file size and starts with paper beige over the whole image; nothing but the logo is drawn',()=>{
 for(const a of s.SOCIAL_ASSETS)for(const markAspect of [MARK,null]){
  const scene=s.composeSocialAsset(a,{logoAspect:LOGO,markAspect});
  assert.deepEqual([scene.width,scene.height],[a.width,a.height],a.path);
  assert.deepEqual(scene.ops[0],{op:'rect',x:0,y:0,w:a.width,h:a.height,fill:'#fbf1dc'},a.path);
  assert.equal(c.AD_BACKGROUND,'#fbf1dc');
  assert.ok(scene.ops.every(o=>['rect','logo','mark'].includes(o.op)),`${a.path}: no text, photo or cut-out`);
  assert.ok(scene.ops.filter(o=>o.op==='rect').every(o=>o.fill==='#fbf1dc'||o.fill==='#121212'),`${a.path}: only paper and the ink border`);
  assert.equal(images(scene).length,1,a.path);
 }
 assert.throws(()=>s.composeSocialAsset(s.SOCIAL_ASSETS[0],{logoAspect:null}),/fehlt das Logo/);
});

test('profile pictures: the figure centred, its box with a margin inside the round cut; without a figure the whole logo, also inside',()=>{
 for(const a of s.SOCIAL_ASSETS.filter(x=>x.kind==='profile')){
  assert.deepEqual(s.socialZone(a),{top:0,right:0,bottom:0,left:0,round:true});
  for(const [markAspect,op,aspect] of [[MARK,'mark',MARK],[null,'logo',LOGO],[0.7,'mark',0.7],[1.9,'mark',1.9]]){
   const [img]=images(s.composeSocialAsset(a,{logoAspect:LOGO,markAspect}));
   assert.equal(img.op,op);
   assert.ok(near(img.w/img.h,aspect,0.01),'own proportions');
   assert.ok(near(img.x+img.w/2,540,0.02)&&near(img.y+img.h/2,540,0.02),'centred');
   const r=Math.hypot(img.w/2,img.h/2);
   assert.ok(r<=540*s.PROFILE_DIAGONAL+0.01,`${a.path} ${op}: every corner of the box at least 10 % inside the circle (${r})`);
  }
  const [fig]=images(s.composeSocialAsset(a,{logoAspect:LOGO,markAspect:MARK}));
  assert.ok(fig.h>540,'the figure fills the picture, not a thumbnail');
 }
});

test('facebook cover: the complete logo centred inside the phone\'s middle 1175 px (and its middle 80 %), away from every edge',()=>{
 const a=s.SOCIAL_ASSETS.find(x=>x.kind==='cover');
 const scene=s.composeSocialAsset(a,{logoAspect:LOGO,markAspect:MARK});
 const [logo]=images(scene);
 assert.equal(logo.op,'logo','the complete logo, not the figure');
 assert.ok(near(logo.w/logo.h,LOGO,0.01));
 assert.ok(near(logo.x+logo.w/2,820)&&near(logo.y+logo.h/2,312),'centred');
 const side=(1640-1175)/2;
 assert.ok(logo.x>=side+1175*0.1-0.01&&logo.x+logo.w<=1640-side-1175*0.1+0.01,'inside the middle 80 % of the phone crop');
 assert.ok(logo.y>=624*0.2-0.01&&logo.y+logo.h<=624*0.8+0.01,'away from top and bottom');
 assert.deepEqual(s.socialZone(a),{top:0,right:side,bottom:0,left:side});
 // A square logo stays inside the height too.
 const [square]=images(s.composeSocialAsset(a,{logoAspect:1}));
 assert.ok(square.h<=624*0.6+0.01&&near(square.y+square.h/2,312));
});

test('templates: post 4:5 and story / video cover 9:16 are the empty ad frame, border and logo where composeAdAsset puts them',()=>{
 const strip=scene=>scene.ops.filter(o=>o.op==='logo'||(o.op==='rect'&&o.fill==='#121212'));
 const scale=(ops,f)=>ops.map(o=>({...o,x:Math.round(o.x*f*100)/100,y:Math.round(o.y*f*100)/100,w:Math.round(o.w*f*100)/100,h:Math.round(o.h*f*100)/100}));
 const post=s.composeSocialAsset(s.SOCIAL_ASSETS.find(x=>x.kind==='post'),{logoAspect:LOGO});
 const meta=strip(c.composeAdAsset(photo(),'metaPortrait'));
 strip(post).forEach((o,i)=>{for(const k of ['x','y','w','h'])assert.ok(near(o[k],scale(meta,0.75)[i][k],0.02),`post ${o.op} ${k}`)});
 assert.equal(strip(post).length,meta.length);
 for(const a of s.SOCIAL_ASSETS.filter(x=>x.kind==='story')){
  const scene=s.composeSocialAsset(a,{logoAspect:LOGO});
  assert.deepEqual(strip(scene),strip(c.composeAdAsset(photo(),'story')),a.path);
  const [logo]=images(scene),z=s.socialZone(a);
  assert.deepEqual(Object.fromEntries(Object.entries(z).map(([k,v])=>[k,Math.round(v*10)/10])),{top:270,right:140.4,bottom:675,left:64.8},'the ad assets\' 9:16 zone');
  assert.ok(logo.y>=0.14*1920&&logo.x>=0.06*1080&&logo.x+logo.w<=1080-140&&logo.y+logo.h<=1920*0.65,'logo inside Reels/TikTok safe zone');
 }
 // composeAdFrame is the ad asset's frame for every ad format.
 for(const f of c.AD_FORMATS)assert.deepEqual(strip(c.composeAdFrame(f,LOGO)),strip(c.composeAdAsset(photo(),f)),f);
 assert.throws(()=>c.composeAdFrame('story',LOGO,{width:1080,height:1080}),/Seitenverhältnis/);
});

// A synthetic logo: alpha 255 inside the rectangles.
function logoAlpha(width,height,rects){
 const a=new Uint8ClampedArray(width*height);
 for(const [x0,y0,w,h] of rects)for(let y=y0;y<y0+h;y++)for(let x=x0;x<x0+w;x++)a[y*width+x]=255;
 return a;
}
test('figure: a taller, about square group at the left standing apart from the lettering; otherwise none',()=>{
 // Köfteman-like: a cape and a body (two parts overlapping in columns), then letters with shadows.
 const letters=[[60,10,12,24],[66,14,12,24],[82,10,14,24],[100,10,12,24],[104,14,12,24],[120,10,14,24],[140,10,12,24],[158,10,12,24]];
 const koefteman=logoAlpha(180,40,[[0,6,20,16],[8,0,40,40],...letters]);
 assert.deepEqual(s.logoFigure(koefteman,180,40),{x:0,y:0,w:48,h:40});
 // A pure wordmark: the first letter is no taller than the rest.
 assert.equal(s.logoFigure(logoAlpha(180,40,letters.map(([x,y,w,h])=>[x-50,y,w,h])),180,40),null);
 // A figure as tall as the lettering, one over the lettering (columns shared: one group), too wide, too narrow, empty, one part.
 assert.equal(s.logoFigure(logoAlpha(180,40,[[8,10,40,28],...letters]),180,40),null,'not taller');
 assert.equal(s.logoFigure(logoAlpha(180,40,[[70,0,40,20],...[0,20,40,60,80,100,120,140,160].map(x=>[x,24,14,16])]),180,40),null,'figure above the lettering');
 assert.equal(s.logoFigure(logoAlpha(180,40,[[0,0,90,40],[100,10,12,24],[120,10,12,24]]),180,40),null,'wider than 45 %');
 assert.equal(s.logoFigure(logoAlpha(180,40,[[8,0,12,40],...letters]),180,40),null,'not about square');
 assert.equal(s.logoFigure(new Uint8ClampedArray(180*40),180,40),null);
 assert.equal(s.logoFigure(logoAlpha(180,40,[[8,0,40,40]]),180,40),null);
 // Faint edge pixels (alpha up to 24) do not join parts.
 const faint=logoAlpha(180,40,[[8,0,40,40],...letters]);for(let x=48;x<60;x++)faint[20*180+x]=20;
 assert.deepEqual(s.logoFigure(faint,180,40),{x:8,y:0,w:40,h:40});
 assert.equal(s.logoFigure(koefteman,0,40),null);
});

test('figure from a loaded logo: read at its own size, cut to the figure\'s box (an image of only the figure\'s pixels)',()=>{
 const W=900,H=155,alpha=logoAlpha(W,H,[[0,20,96,80],[40,0,137,155],[178,33,27,84],[206,33,42,84],[258,22,89,98],[367,33,64,84],[419,33,93,84],[529,33,65,84],[614,33,85,84],[717,32,78,85],[813,33,76,84]]);
 const canvases=[];
 const make=(w,h)=>{const pixels=new Uint8ClampedArray(w*h*4),cv={width:w,height:h,pixels,getContext:()=>({
  drawImage:(img,x,y,dw,dh)=>{assert.deepEqual([x,y,dw,dh],[0,0,W,H]);for(let i=0;i<W*H;i++)pixels[i*4+3]=alpha[i]},
  getImageData:(x,y,w2,h2)=>{const d=new Uint8ClampedArray(w2*h2*4);for(let j=0;j<h2;j++)for(let i=0;i<w2;i++)for(let k=0;k<4;k++)d[(j*w2+i)*4+k]=pixels[((y+j)*w+x+i)*4+k];return {data:d,width:w2,height:h2}},
  putImageData:(img,x,y)=>{assert.deepEqual([x,y],[0,0]);pixels.set(img.data)}})};canvases.push(cv);return cv};
 const mark=s.loadLogoMark({width:W,height:H},W/H,make);
 assert.ok(mark);
 assert.deepEqual([mark.image.width,mark.image.height],[177,155]);
 assert.ok(near(mark.aspect,177/155,1e-9));
 assert.equal(mark.image.pixels[(20*177)*4+3],255,'the cape\'s pixels are the logo\'s own');
 assert.equal(mark.image.pixels[3],0,'transparent where the logo is');
 assert.equal(s.loadLogoMark({width:W,height:H},0,make),null);
 // An SVG without a size of its own (browsers report 300 x 150) is read at 1200 px wide in its viewBox proportions.
 let asked=null;
 s.loadLogoMark({width:300,height:150},LOGO,(w,h)=>{asked??=[w,h];return {width:w,height:h,getContext:()=>null}});
 assert.deepEqual(asked,[1200,Math.round(1200/LOGO)]);
});

test('LIESMICH: every file with size and zone, paper beige, only the logo, nothing posted; the figure or the fallback named',()=>{
 const text=s.socialLiesmich('Köfteman',true);
 assert.match(text,/^Social Media – Köfteman\n/);
 assert.match(text,/Papier-Beige \(#fbf1dc\)/);
 assert.match(text,/Nichts wird automatisch gepostet/);
 for(const a of s.SOCIAL_ASSETS)assert.match(text,new RegExp(`${a.path.replace('.','\\.')} +.*${a.width} × ${a.height} px`),a.path);
 assert.match(text,/facebook\/titelbild_1640x624\.png +Facebook Titelbild mit dem kompletten Logo, 1640 × 624 px \(Logo in den mittleren 1175 px \(Handy schneidet links und rechts 233 px ab\)\)/);
 assert.match(text,/tiktok\/video-cover_1080x1920\.png .*Inhalt frei von: oben 270 px, unten 675 px, links 65 px, rechts 140 px/);
 assert.match(text,/Profilbilder: die Figur aus dem Logo/);
 assert.match(s.socialLiesmich('',false),/keine eigene Figur zu erkennen, darum steht dort das ganze Logo/);
 assert.match(s.socialLiesmich('',false),/^Social Media – Betrieb/);
});
