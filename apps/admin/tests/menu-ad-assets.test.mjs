// Ad assets ("Werbemittel", src/menuBannerCompose.ts, docs/WERBEMITTEL.md): the menu's Coupon Foto banner in the Meta,
// Stories/Reels/TikTok and Google Ads formats plus the two logo images, against a stored snapshot
// (fixtures/menu-ad-scenes.json; UPDATE_SNAPSHOTS=1 rewrites it). Every ad asset is on paper whatever the banner's colour
// (no rotation); logo, texts and price circle stay inside each platform's safe zone (taken here from the platforms'
// specs in px, independent of the renderer's insets); umlaut titles keep their marks clear; the files are PNG.
// No browser, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {loadModule} from './load-module.mjs';

const c=await loadModule('../src/menuBannerCompose.ts');
// Coupon Foto with the Köfteman logo (900 x 155), as the banner editor builds it.
const photo=(over={})=>({template:'photo',color:'#d92423',title:'Köfte Classic Menü',badge:'',showSaving:true,validUntil:null,
 lines:['Köfte im Brot','Pommes','Getränk nach Wahl'],priceCents:1190,singleCents:1420,photoCount:3,logoAspect:900/155,...over});
const SIZES={square:[1080,1080],metaPortrait:[1440,1800],story:[1080,1920],googleLandscape:[1200,628],googleSquare:[1200,1200],googlePortrait:[960,1200],
 logoSquare:[1200,1200],logoWide:[1200,300]};
const AD=['square','metaPortrait','story','googleLandscape','googleSquare','googlePortrait'];
const COLORS=['#d92423','#443284','#fbf1dc'];
// What the platforms keep free (px of the export size): Meta's feed nothing; 9:16 the Reels top 14 % and bottom 35 %, 6 %
// at the left and TikTok's 140 px action column at the right; Google the outer 10 % per side (content in the centre 80 %).
const zone=format=>{const [w,h]=SIZES[format];
 if(format==='story')return {x0:0.06*w,y0:0.14*h,x1:w-140,y1:h-0.35*h};
 if(format.startsWith('google')||format.startsWith('logo'))return {x0:0.1*w,y0:0.1*h,x1:0.9*w,y1:0.9*h};
 return {x0:0,y0:0,x1:w,y1:h}};
// Designs that push the frame: long title, umlauts and cedillas, four lines of contents, validity, a price with cents.
const HARD=[{},{validUntil:'2026-12-31'},{title:'Das große Köfte Menü XL',validUntil:'2026-12-31',lines:['2 × Köfte im Brot','Große Pommes','Getränk nach Wahl','Soße nach Wahl']},
 {title:'Köfte Menü Ärger',validUntil:'2026-12-31',photoCount:4},{title:'Çiğ Şiş Köfte',priceCents:2390,singleCents:2990},{title:'Duo',showSaving:false,priceCents:1200},
 {title:'Familien-Spezialbox',lines:['4 × Köfte im Brot','2 × Pommes'],priceCents:3990,singleCents:4780},{cutout:true},{logoAspect:1}];

const SNAPSHOT=new URL('./fixtures/menu-ad-scenes.json',import.meta.url);
test('snapshot: every ad format and both logo images draw exactly the stored scene at the platform size',()=>{
 const scenes={};
 for(const format of AD){
  scenes[`ad ${format}`]=c.composeAdAsset(photo(),format);
  scenes[`ad ${format} umlauts`]=c.composeAdAsset(photo({title:'Köfte Menü Ärger',validUntil:'2026-12-31',showSaving:false,photoCount:4}),format);
  scenes[`ad ${format} cutout`]=c.composeAdAsset(photo({cutout:true}),format);
 }
 scenes['logo logoSquare']=c.composeLogoAsset('logoSquare',{logoAspect:900/155});
 scenes['logo logoSquare mark']=c.composeLogoAsset('logoSquare',{logoAspect:900/155,markAspect:0.9});
 scenes['logo logoWide']=c.composeLogoAsset('logoWide',{logoAspect:900/155,markAspect:0.9});
 if(process.env.UPDATE_SNAPSHOTS||!existsSync(SNAPSHOT)){mkdirSync(new URL('./fixtures/',import.meta.url),{recursive:true});writeFileSync(SNAPSHOT,JSON.stringify(scenes,null,1)+'\n')}
 assert.deepEqual(scenes,JSON.parse(readFileSync(SNAPSHOT,'utf8')));
 for(const [name,scene] of Object.entries(scenes)){
  assert.deepEqual([scene.width,scene.height],SIZES[name.split(' ')[1]],name);
  for(const op of scene.ops)for(const [k,v] of Object.entries(op))if(typeof v==='number')assert.ok(Number.isFinite(v)&&Math.round(v*100)/100===v,`${name} ${op.op}.${k} rounded`);
 }
 assert.deepEqual(c.AD_FORMATS,AD);
 for(const f of AD)assert.deepEqual([c.BANNER_SIZES[f].width,c.BANNER_SIZES[f].height],SIZES[f],f);
 for(const f of c.LOGO_FORMATS)assert.deepEqual([c.LOGO_SIZES[f].width,c.LOGO_SIZES[f].height],SIZES[f],f);
 assert.deepEqual(c.BANNER_FORMATS,['carousel','card','square'],'the banner editor still offers its three formats');
});

test('always paper: logo directly on #fbf1dc, title and price circle red, whatever the banner\'s colour or layout (no rotation)',()=>{
 for(const format of AD){
  const [width,height]=SIZES[format],one=c.composeAdAsset(photo(),format);
  for(const color of COLORS)for(const over of [{color},{color,template:'red',badge:'Für zwei'}])
   assert.deepEqual(c.composeAdAsset(photo(over),format),one,`${format} ${JSON.stringify(over)}: the same paper asset`);
  for(let i=0;i<100;i++)assert.deepEqual(c.composeAdAsset(photo(),format),one,'asset no. 100 is asset no. 1');
  assert.deepEqual(one.ops[0],{op:'rect',x:0,y:0,w:width,h:height,fill:'#fbf1dc'},`${format}: a flat paper background`);
  const logo=one.ops.find(o=>o.op==='logo');
  assert.ok(logo&&Math.abs(logo.w/logo.h-900/155)<0.01,`${format}: the logo in its own proportions`);
  assert.ok(!one.ops.some(o=>o.op==='rect'&&o.fill==='#fbf1dc'&&o!==one.ops[0]),`${format}: no paper plate behind the logo`);
  const circle=one.ops.find(o=>o.op==='circle');
  assert.equal(circle.fill,'#d92423',`${format}: the price circle red`);
  const texts=one.ops.filter(o=>o.op==='text');
  assert.ok(texts.filter(o=>o.weight===900&&!o.turn).every(o=>o.color==='#d92423'),`${format}: the title red`);
  assert.ok(texts.filter(o=>o.turn).every(o=>o.color==='#fbf1dc'),`${format}: paper on the red circle`);
  assert.deepEqual(texts.filter(o=>o.turn).map(o=>o.text),['NUR','11,90 €','statt 14,20 €']);
  assert.ok(texts.filter(o=>!o.turn&&o.weight!==900).every(o=>o.color==='#121212'),`${format}: contents in ink`);
 }
 assert.equal(c.AD_BACKGROUND,'#fbf1dc');
 // The shop banners keep their colours and their formats; the ad-only formats are drawn only on paper.
 assert.equal(c.composeBanner(photo({color:'#443284'}),'carousel').ops[0].fill,'#443284');
 assert.equal(c.composeBanner(photo({color:'#443284'}),'square').ops[0].fill,'#443284','the editor\'s square download keeps its colour');
 for(const format of AD.filter(f=>f!=='square'))assert.throws(()=>c.composeBanner(photo(),format),/composeAdAsset/,format);
 assert.throws(()=>c.composeAdAsset(photo(),'carousel'),/Werbeformat/,'the shop formats are no ad formats');
});

// The corners of a text op's box (painted at most maxWidth wide; 1 em above the baseline covers umlaut dots and
// accents, 0.3 em below descenders and cedillas), turned with it.
function textCorners(o){
 const x0=o.align==='center'?o.x-o.maxWidth/2:o.x,x1=x0+o.maxWidth,y0=o.y-o.size,y1=o.y+0.3*o.size;
 const pts=[[x0,y0],[x1,y0],[x0,y1],[x1,y1]];
 if(!o.turn)return pts;
 const a=o.turn.deg*Math.PI/180,{cx,cy}=o.turn;
 return pts.map(([x,y])=>[cx+(x-cx)*Math.cos(a)-(y-cy)*Math.sin(a),cy+(x-cx)*Math.sin(a)+(y-cy)*Math.cos(a)]);
}
const inside=(z,[x,y])=>x>=z.x0-0.01&&x<=z.x1+0.01&&y>=z.y0-0.01&&y<=z.y1+0.01;

test('safe zone: every text, logo and the price circle inside the platform\'s zone (9:16 bottom 35 % free, Google centre 80 %)',()=>{
 for(const format of AD){
  const z=zone(format);
  for(const over of HARD){
   const scene=c.composeAdAsset(photo(over),format),name=`${format} ${JSON.stringify(over)}`;
   assert.ok(scene.ops.some(o=>o.op==='text')&&scene.ops.some(o=>o.op==='circle'),name);
   for(const o of scene.ops){
    if(o.op==='text')for(const p of textCorners(o))assert.ok(inside(z,p),`${name}: "${o.text}" at ${p.map(Math.round)} inside ${JSON.stringify(z)}`);
    if(o.op==='logo')for(const p of [[o.x,o.y],[o.x+o.w,o.y+o.h]])assert.ok(inside(z,p),`${name}: logo inside`);
    if(o.op==='circle')for(const p of [[o.cx-o.r,o.cy-o.r],[o.cx+o.r,o.cy+o.r]])assert.ok(inside(z,p),`${name}: price circle inside`);
   }
   // The text block still ends above the price circle (the title shrinks instead).
   const circle=scene.ops.find(o=>o.op==='circle'),u=Math.min(...SIZES[format])/100;
   const bottom=Math.max(...scene.ops.filter(o=>o.op==='text'&&!o.turn).map(o=>o.y+0.22*o.size));
   assert.ok(bottom<=circle.cy-circle.r-1.5*u+0.01,`${name}: text ends above the circle`);
  }
  // formatSafeArea (for the later admin overlay) is at least as strict as the platform's zone.
  const a=c.formatSafeArea(format);
  assert.ok(a.x>=z.x0-0.01&&a.y>=z.y0-0.01&&a.x+a.w<=z.x1+0.01&&a.y+a.h<=z.y1+0.01,`${format}: formatSafeArea ${JSON.stringify(a)} within the platform zone`);
 }
 // 9:16: the bottom 35 % (672 px) carries only the image.
 const story=c.composeAdAsset(photo(),'story');
 assert.ok(story.ops.filter(o=>o.op==='text'||o.op==='logo'||o.op==='circle').every(o=>(o.op==='circle'?o.cy+o.r:o.op==='logo'?o.y+o.h:o.y+0.3*o.size)<=1920-672),'nothing but the image below 1248 px');
 assert.ok(story.ops.some(o=>o.op==='photo'&&o.y+o.h>1248),'the hero photo may run under the caption area');
 // The shop banners keep the frame's margins (no platform zone).
 for(const f of ['carousel','card','square'])assert.deepEqual(c.formatSafeArea(f),{x:0,y:0,w:c.BANNER_SIZES[f].width,h:c.BANNER_SIZES[f].height},f);
});

// Glyph bounds of Inter Variable at weight 900 in em (ascent above, descent below the baseline), measured in Chrome
// (the same measurements as menu-banner-compose.test.mjs).
const INTER_900={K:[.728,0],Ö:[.956,.010],F:[.728,0],T:[.728,0],E:[.728,0],M:[.728,0],N:[.728,0],Ü:[.956,.009],Ä:[.956,0],R:[.728,0],G:[.737,.010],
 C:[.737,.010],L:[.728,0],A:[.728,0],S:[.737,.009],I:[.728,0],Ç:[.737,.201],Ş:[.737,.204],Ğ:[.950,.010],İ:[.963,0],O:[.737,.010],U:[.728,.009],
 D:[.728,0],B:[.728,0],H:[.728,0],P:[.728,0],X:[.728,0],Y:[.728,0],Z:[.728,0],V:[.728,0],W:[.728,0],J:[.728,.010],Q:[.737,.054],'-':[.4,0]};
const glyphBox=o=>{const m=[...o.text].filter(ch=>ch!==' ').map(ch=>{assert.ok(INTER_900[ch],`measured ${ch}`);return INTER_900[ch]});
 return {top:o.y-Math.max(...m.map(x=>x[0]))*o.size,bottom:o.y+Math.max(...m.map(x=>x[1]))*o.size}};

test('umlaut titles: KÖFTE / MENÜ / ÄRGER and ÇİĞ ŞİŞ in every ad format: all words, marks clear of the line above and of the logo, never squeezed',()=>{
 const titles=['Köfte Menü Ärger','Köfte Classic Menü','Ünal Özgür Ölçü','Çiğ Şiş Köfte','Das große Köfte Menü XL','Familien-Spezialbox'];
 for(const format of AD)for(const title of titles){
  const scene=c.composeAdAsset(photo({title,validUntil:'2026-12-31'}),format),name=`${format} "${title}"`;
  const ops=scene.ops.filter(o=>o.op==='text'&&o.weight===900&&!o.turn);
  assert.equal(ops.map(o=>o.text).join(' '),title.toUpperCase().split(/\s+/).join(' '),`${name}: all words, in capitals`);
  if(title.split(' ').length<=3)assert.equal(ops.length,title.split(' ').length,`${name}: one word per line`);
  assert.ok(ops.length<=3,name);
  for(const o of ops){
   assert.equal(o.tracking,0,`${name}: no negative tracking`);
   // (size and column are rounded to 1/100 px each: up to 0.005 px per em of the line)
   assert.ok(c.interEm(o.text,900)*o.size<=o.maxWidth+0.01+0.005*c.interEm(o.text,900),`${name}: "${o.text}" fits its column`);
  }
  const boxes=ops.map(glyphBox);
  for(let i=1;i<boxes.length;i++)assert.ok(boxes[i].top-boxes[i-1].bottom>=0.08*ops[i].size,`${name}: line ${i+1} clear of line ${i}`);
  const logo=scene.ops.find(o=>o.op==='logo');
  assert.ok(boxes[0].top>logo.y+logo.h,`${name}: the first line's marks below the logo`);
  assert.ok(boxes[0].top>=zone(format).y0,`${name}: the marks inside the safe zone`);
 }
});

test('logo images: on paper, in the centre 80 %; the 1:1 shows only the square mark (the figure) when there is one, else the wordmark',()=>{
 for(const format of c.LOGO_FORMATS){
  const [width,height]=SIZES[format],z=zone(format);
  for(const a of [{logoAspect:900/155},{logoAspect:900/155,markAspect:1},{logoAspect:900/155,markAspect:0.75},{logoAspect:1}]){
   const scene=c.composeLogoAsset(format,a),[bg,img]=scene.ops,name=`${format} ${JSON.stringify(a)}`;
   assert.equal(scene.ops.length,2,name);
   assert.deepEqual(bg,{op:'rect',x:0,y:0,w:width,h:height,fill:'#fbf1dc'},`${name}: opaque paper`);
   const mark=format==='logoSquare'&&!!a.markAspect;
   assert.equal(img.op,mark?'mark':'logo',`${name}: ${mark?'the mark':'the wordmark'}`);
   assert.ok(Math.abs(img.w/img.h-(mark?a.markAspect:a.logoAspect))<0.01,`${name}: own proportions`);
   assert.ok(inside(z,[img.x,img.y])&&inside(z,[img.x+img.w,img.y+img.h]),`${name}: inside the centre 80 %`);
   assert.ok(Math.abs(img.x+img.w/2-width/2)<0.01&&Math.abs(img.y+img.h/2-height/2)<0.01,`${name}: centred`);
   assert.ok(Math.abs(img.w-0.8*width)<0.01||Math.abs(img.h-0.8*height*(format==='logoSquare'&&!mark?0.5:1))<0.01,`${name}: as large as the box allows`);
  }
  assert.throws(()=>c.composeLogoAsset(format,{logoAspect:null,markAspect:null}),/Logo/,`${format}: no logo, no logo image`);
 }
 assert.equal(c.composeLogoAsset('logoWide',{logoAspect:900/155,markAspect:1}).ops[1].op,'logo','the 4:1 is always the wordmark');
 assert.equal(c.composeLogoAsset('logoSquare',{markAspect:1}).ops[1].op,'mark','a mark alone is enough for the 1:1');
});

test('painter: the mark op draws the square mark, the logo op the wordmark',()=>{
 const calls=[];
 const ctx=new Proxy({},{get:(t,key)=>(...a)=>calls.push([key,...a]),set:()=>true});
 const logo={width:900,height:155},mark={width:600,height:600};
 const square=c.composeLogoAsset('logoSquare',{logoAspect:900/155,markAspect:1}),op=square.ops[1];
 c.paintBanner(ctx,square,[],1,{logo,mark});
 assert.deepEqual(calls.filter(x=>x[0]==='drawImage').map(x=>x.slice(1)),[[mark,op.x,op.y,op.w,op.h]]);
 calls.length=0;
 c.paintBanner(ctx,c.composeLogoAsset('logoWide',{logoAspect:900/155}),[],1,{logo,mark});
 assert.equal(calls.filter(x=>x[0]==='drawImage')[0][1],logo);
});

test('files: ad assets and logo images are encoded as PNG (Google Ads takes only JPG/PNG), the shop banner stays WebP/JPEG',async()=>{
 const original=globalThis.document,types=[];
 const recorder=new Proxy({},{get:(t,key)=>key==='measureText'?()=>({width:1}):()=>{},set:()=>true});
 const canvases=[];
 globalThis.document={createElement:()=>{const canvas={getContext:()=>recorder};canvases.push(canvas);return canvas}};
 const encode=async(canvas,t)=>{types.push(t);return {blob:new Blob([]),type:t[0]}};
 const logo={image:{width:900,height:155},aspect:900/155};
 try{
  for(const format of AD){
   const out=await c.renderAdImage(photo(),format,[null,null,null],{logo:logo.image},encode);
   assert.equal(out.type,'image/png',format);
   assert.deepEqual([canvases.at(-1).width,canvases.at(-1).height],SIZES[format],`${format}: drawn at the platform size`);
  }
  for(const format of c.LOGO_FORMATS){
   assert.equal((await c.renderLogoAsset(format,logo,null,encode)).type,'image/png',format);
   assert.deepEqual([canvases.at(-1).width,canvases.at(-1).height],SIZES[format]);
  }
  assert.ok(types.every(t=>JSON.stringify(t)==='["image/png"]'),'only PNG, never WebP');
  types.length=0;
  await c.renderBannerImage(photo(),'square',[null],{logo:logo.image},encode);
  assert.deepEqual(types,[['image/webp','image/jpeg']],'the editor\'s square download is unchanged');
  await assert.rejects(c.renderAdImage(photo(),'story',[],{},encode),/Logo konnte nicht geladen werden/,'no ad asset without its logo');
  await assert.rejects(c.renderLogoAsset('logoSquare',null,null,encode),/Logo/);
 }finally{globalThis.document=original}
});
