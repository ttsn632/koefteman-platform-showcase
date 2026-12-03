// Menu banner generator (src/menuBannerCompose.ts, docs/MENU_BANNER.md "Banner aus Produktfotos"): the scenes of both
// layouts against a stored snapshot (fixtures/menu-banner-scenes.json; UPDATE_SNAPSHOTS=1 rewrites it): Coupon Rot in its
// two formats, Coupon Foto in 3 formats x 3 colours. The same design always gives the same scene and only the colours
// change with the palette; the title of Coupon Foto has no negative tracking and line spacing that keeps umlaut dots and
// accents clear of the line above (checked against glyph bounds of Inter measured in Chrome), the text block clears the
// price circle; the composition rules (the same as menu_banner_composition_valid), the colour rotation, what the banner
// says from the menu, "only own product photos", the painter on a recording canvas and the save of a composed banner.
// No browser, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {loadModule} from './load-module.mjs';

const c=await loadModule('../src/menuBannerCompose.ts');
const b=await loadModule('../src/menuBanner.ts');
const T='b0a20000-0000-4000-8000-00000000000a',OTHER='c0a20000-0000-4000-8000-00000000000c';
const P=n=>`a0000000-0000-4000-8000-00000000000${n}`;
const square=(tenant,n)=>`${tenant}/d000000${n}-0000-4000-8000-000000000001-square.webp`;

const design=(over={})=>({template:'red',color:'#d92423',title:'Familien-Box',badge:'Für vier',showSaving:true,validUntil:'2026-12-31',
 lines:['4 × Köfte im Brot','2 × Pommes','Getränk nach Wahl'],priceCents:3990,singleCents:4780,photoCount:4,...over});
// Coupon Foto with the Köfteman logo (900 x 155).
const photo=(over={})=>({template:'photo',color:'#d92423',title:'Köfte Classic Menü',badge:'',showSaving:true,validUntil:null,
 lines:['Köfte im Brot','Pommes','Getränk nach Wahl'],priceCents:1290,singleCents:1480,photoCount:3,logoAspect:900/155,...over});
const FORMATS=['carousel','card','square'],SIZES={carousel:[1600,900],card:[1200,900],square:[1080,1080]};
const COLORS={rot:'#d92423',lila:'#443284',papier:'#fbf1dc'};

const SNAPSHOT=new URL('./fixtures/menu-banner-scenes.json',import.meta.url);
test('renderer snapshot: Coupon Rot in both formats and Coupon Foto in 3 formats x 3 colours draw exactly the stored scene',()=>{
 const scenes={};
 for(const preset of ['carousel','card']){
  scenes[`red ${preset}`]=c.composeBanner(design(),preset);
  scenes[`red ${preset} short`]=c.composeBanner(design({title:'Köfte-Duo',badge:'',showSaving:false,validUntil:null,lines:['2 × Köfte'],priceCents:1490,photoCount:1}),preset);
 }
 for(const format of FORMATS){
  for(const [name,color] of Object.entries(COLORS))scenes[`photo ${format} ${name}`]=c.composeBanner(photo({color}),format);
  scenes[`photo ${format} umlauts`]=c.composeBanner(photo({title:'Köfte Menü Ärger',color:COLORS.papier,validUntil:'2026-12-31',showSaving:false,priceCents:1190,photoCount:4}),format);
  scenes[`photo ${format} cutout`]=c.composeBanner(photo({cutout:true,color:COLORS.lila}),format);
 }
 if(process.env.UPDATE_SNAPSHOTS||!existsSync(SNAPSHOT)){mkdirSync(new URL('./fixtures/',import.meta.url),{recursive:true});writeFileSync(SNAPSHOT,JSON.stringify(scenes,null,1)+'\n')}
 assert.deepEqual(scenes,JSON.parse(readFileSync(SNAPSHOT,'utf8')));
 for(const [name,scene] of Object.entries(scenes)){
  assert.deepEqual([scene.width,scene.height],SIZES[name.split(' ')[1]],name);
  for(const op of scene.ops)for(const [k,v] of Object.entries(op))if(typeof v==='number')assert.ok(Number.isFinite(v)&&Math.round(v*100)/100===v,`${name} ${op.op}.${k} rounded`);
 }
});

test('deterministic: banner no. 100 is banner no. 1; another palette colour changes only the background colour',()=>{
 const [first,...others]=Object.keys(c.BANNER_PALETTES.red);
 for(const preset of ['carousel','card']){
  const one=c.composeBanner(design({color:first}),preset);
  for(let i=0;i<100;i++)assert.deepEqual(c.composeBanner(design({color:first}),preset),one);
  const geometry=s=>JSON.stringify(s.ops,(k,v)=>k==='fill'||k==='stops'?undefined:v);
  for(const color of others){
   const other=c.composeBanner(design({color}),preset);
   assert.equal(geometry(other),geometry(one),`${color} ${preset}: positions, sizes and texts unchanged`);
   assert.notDeepEqual(other,one,`${color} ${preset}: the colour changes`);
  }
 }
});

test('layout: price circle, old price as "statt", photo tiles per format, texts inside the banner',()=>{
 const red=c.composeBanner(design(),'carousel');
 const texts=red.ops.filter(o=>o.op==='text').map(o=>o.text);
 assert.deepEqual(texts,['MENÜ · FÜR VIER','Familien-Box','4 × Köfte im Brot','2 × Pommes','Getränk nach Wahl','Gültig bis 31.12.2026','39,90 €','statt 47,80 €']);
 assert.equal(red.ops.filter(o=>o.op==='photo').length,4,'four tiles on the carousel');
 assert.equal(c.composeBanner(design(),'card').ops.filter(o=>o.op==='photo').length,2,'two on the card');
 const circle=red.ops.find(o=>o.op==='circle');assert.equal(circle.fill,c.PAPER);assert.equal(circle.turn.deg,-8);
 const noSaving=c.composeBanner(design({showSaving:false}),'carousel').ops.filter(o=>o.op==='text').map(o=>o.text);
 assert.ok(!noSaving.some(t=>t.startsWith('statt')),'no old price when switched off');
 assert.ok(!c.composeBanner(design({singleCents:3990}),'carousel').ops.some(o=>o.text?.startsWith('statt')),'no old price when not cheaper');
 for(const preset of ['carousel','card']){
  const s=c.composeBanner(design(),preset);
  for(const o of s.ops.filter(o=>o.op==='text')){
   assert.ok(o.x>=0&&o.x<=s.width&&o.y>0&&o.y<=s.height,`${preset} "${o.text}" inside`);
   assert.ok(o.maxWidth>0&&(o.align==='center'?o.x+o.maxWidth/2:o.x+o.maxWidth)<=s.width+0.01,`${preset} "${o.text}" fits the width`);
  }
  for(const o of s.ops.filter(o=>o.op==='photo'))assert.ok(o.w>0&&o.h>0&&o.x>=0&&o.y>=0&&o.x+o.w<=s.width+0.01&&o.y+o.h<=s.height+0.01,`${preset} photo inside`);
 }
 assert.equal(c.bannerPrice(2400),'24 €');assert.equal(c.bannerPrice(1150),'11,50 €');
 const long=c.composeBanner(design({priceCents:1150}),'carousel').ops.find(o=>o.text==='11,50 €');
 const round=c.composeBanner(design({priceCents:1100}),'carousel').ops.find(o=>o.text==='11 €');
 assert.ok(long.size<round.size,'a price with cents is set smaller');
});

test('title: scales with its longest word, breaks only at spaces (never at a hyphen), at most two lines',()=>{
 const short=c.fitTitle('Duo',42,9.4,2),longWord=c.fitTitle('Köfte-Spezialmenü',42,9.4,2);
 assert.equal(short.size,9.4);assert.ok(longWord.size<9.4);assert.deepEqual(longWord.lines,['Köfte-Spezialmenü']);
 assert.deepEqual(c.fitTitle('Köfte-Duo',42,9.4,2).lines,['Köfte-Duo']);
 const many=c.fitTitle('Das große Köfte Menü für alle',42,9.4,2);assert.ok(many.lines.length<=2);
});

// Glyph bounds of Inter Variable at weight 900 in em (ascent above, descent below the baseline), measured in Chrome
// with the canvas the painter uses (measureText().actualBoundingBox*). Independent of the renderer's own estimate.
const INTER_900={K:[.728,0],Ö:[.956,.010],F:[.728,0],T:[.728,0],E:[.728,0],M:[.728,0],N:[.728,0],Ü:[.956,.009],Ä:[.956,0],R:[.728,0],G:[.737,.010],
 C:[.737,.010],L:[.728,0],A:[.728,0],S:[.737,.009],I:[.728,0],Ç:[.737,.201],Ş:[.737,.204],Ğ:[.950,.010],İ:[.963,0],Å:[.990,0],O:[.737,.010],U:[.728,.009],
 É:[.954,0],Ñ:[.951,0],D:[.728,0],B:[.728,0],H:[.728,0],P:[.728,0],X:[.728,0],Y:[.728,0],Z:[.728,0],V:[.728,0],W:[.728,0],J:[.728,.010],Q:[.737,.054],',':[.117,.208]};
const glyphBox=o=>{const m=[...o.text].filter(ch=>ch!==' ').map(ch=>{assert.ok(INTER_900[ch],`measured ${ch}`);return INTER_900[ch]});
 return {top:o.y-Math.max(...m.map(x=>x[0]))*o.size,bottom:o.y+Math.max(...m.map(x=>x[1]))*o.size}};
const titleOps=scene=>scene.ops.filter(o=>o.op==='text'&&o.weight===900&&o.align==='left');
const r2=v=>Math.round(v*100)/100;
// The paper plate behind the logo (red and purple): a paper rect at the safe zone (6u, 6u).
const plateOf=scene=>scene.ops.find(o=>o.op==='rect'&&o.fill===c.PAPER&&o.x===r2(6*scene.height/100)&&o.y===r2(6*scene.height/100));

test('Coupon Foto title: KÖFTE / MENÜ / ÄRGER in all 3 formats and colours, umlaut dots never touch the line above, no negative tracking',()=>{
 const titles=['Köfte Menü Ärger','Köfte Classic Menü','Menü Köfte','Ärger','Çiğ Şiş Köfte','Das große Köfte Menü XL','Ünal Özgür Ölçü'];
 for(const format of FORMATS)for(const color of Object.values(COLORS))for(const title of titles){
  const scene=c.composeBanner(photo({title,color,validUntil:'2026-12-31'}),format),ops=titleOps(scene),name=`${format} ${color} "${title}"`;
  assert.ok(ops.length>=1&&ops.length<=3,name);
  assert.equal(ops.map(o=>o.text).join(' '),title.toUpperCase().trim().split(/\s+/).join(' '),`${name}: all words, in capitals`);
  if(title.split(' ').length<=3)assert.equal(ops.length,title.split(' ').length,`${name}: one word per line`);
  for(const o of ops){
   assert.equal(o.tracking,0,`${name}: letters are not squeezed together`);
   assert.ok(c.interEm(o.text,900)*o.size<=o.maxWidth+0.01,`${name}: "${o.text}" fits its column at its size, so the canvas never squeezes it`);
  }
  const boxes=ops.map(glyphBox);
  for(let i=1;i<boxes.length;i++){
   const clear=boxes[i].top-boxes[i-1].bottom;
   assert.ok(clear>=0.08*ops[i].size,`${name}: line ${i+1} (incl. its marks above) stays clear of line ${i} (incl. its marks below): ${clear.toFixed(1)} px`);
  }
  const logo=scene.ops.find(o=>o.op==='logo'),plate=plateOf(scene);
  assert.equal(!!plate,color!==c.PAPER,`${name}: the plate on red and purple`);
  const logoBottom=plate?plate.y+plate.h:logo.y+logo.h;
  assert.ok(boxes[0].top>logoBottom,`${name}: the first line's marks stay below the logo`);
 }
 // The line spacing: at least 1 em (the samples' 0.92 let the dots of MENÜ reach into CLASSIC), more where marks need it.
 assert.equal(c.titleLeading(['KÖFTE','CLASSIC']),1);
 assert.ok(c.titleLeading(['CLASSIC','MENÜ'])>=0.956+c.TITLE_GAP,'umlaut dots below a plain line');
 assert.ok(c.titleLeading(['ŞİŞ','KÖFTE'])>=0.204+0.956+c.TITLE_GAP,'umlaut dots below a cedilla');
 for(const [ch,[asc,desc]] of Object.entries(INTER_900)){
  const m=c.capLineMetrics(ch);assert.ok(m.ascent>=asc&&m.descent>=desc,`the estimate covers the measured glyph ${ch}`);
 }
});

test('Coupon Foto frame: logo on a paper plate on red and purple, none on paper; price circle bottom left; image area; the text block clears the circle',()=>{
 for(const format of FORMATS){
  const [width,height]=SIZES[format],u=height/100;
  for(const [name,color] of Object.entries(COLORS)){
   const scene=c.composeBanner(photo({color}),format),paper=color===c.PAPER;
   assert.deepEqual(scene.ops[0],{op:'rect',x:0,y:0,w:width,h:height,fill:color},`${format} ${name}: a flat background`);
   const logo=scene.ops.find(o=>o.op==='logo');
   assert.ok(Math.abs(logo.h-7.2*u)<0.02&&Math.abs(logo.w/logo.h-900/155)<0.01,`${format} ${name}: the logo at 7.2u in its own proportions`);
   const plate=plateOf(scene);
   if(paper)assert.equal(plate,undefined,'no plate on paper');
   else assert.deepEqual([plate.h,r2(plate.w-logo.w)],[r2(10.2*u),r2(4.4*u)],`${format} ${name}: the plate`);
   const border=scene.ops.filter(o=>o.op==='rect'&&o.fill===c.INK);
   assert.equal(border.length,paper?4:0,`${format} ${name}: an ink border only on paper`);
   const circle=scene.ops.find(o=>o.op==='circle');
   assert.deepEqual([circle.cx,circle.cy,circle.r,circle.turn.deg,circle.fill],[r2(18.5*u),r2(81.5*u),r2(13*u),-8,paper?c.RED:c.GOLD],`${format} ${name}: 26u, 5.5u from the left and bottom edges`);
   const texts=scene.ops.filter(o=>o.op==='text');
   assert.deepEqual(texts.filter(o=>o.turn).map(o=>o.text),['NUR','12,90 €','statt 14,80 €']);
   assert.ok(texts.filter(o=>o.turn).every(o=>o.color===(paper?c.PAPER:c.INK)));
   assert.ok(titleOps(scene).every(o=>o.color===(paper?c.RED:c.PAPER)),'title paper, red on paper');
   assert.equal(scene.ops.filter(o=>o.op==='photo').length,format==='carousel'?3:2,'the photo tiles until the cut-out exists');
   for(const o of scene.ops.filter(o=>o.op==='photo'))assert.ok(o.x>=0&&o.y>=0&&o.x+o.w<=width&&o.y+o.h<=height,`${format} tile inside`);
  }
  // The text block always ends 1.5u above the price circle: long title, two lines of contents and the validity.
  for(const over of [{},{validUntil:'2026-12-31'},{title:'Das große Köfte Menü XL',validUntil:'2026-12-31',lines:['2 × Köfte im Brot','Große Pommes','Getränk nach Wahl','Soße nach Wahl']},
   {title:'Köfte Menü Ärger',validUntil:'2026-12-31'},{title:'Çiğ Şiş Köfte',validUntil:'2026-12-31'}]){
   const scene=c.composeBanner(photo(over),format),texts=scene.ops.filter(o=>o.op==='text'&&!o.turn);
   const bottom=Math.max(...texts.map(o=>o.y+0.22*o.size)),circle=scene.ops.find(o=>o.op==='circle');
   assert.ok(bottom<=circle.cy-circle.r-1.5*u+0.01,`${format} ${JSON.stringify(over)}: text ends ${((circle.cy-circle.r-bottom)/u).toFixed(2)}u above the circle`);
   const body=texts.filter(o=>o.weight===650);
   assert.ok(body.length>=1&&body.length<=2,'contents in at most two lines');
   for(const o of texts)assert.ok(o.x+(o.weight===900?c.interEm(o.text,900):c.interEm(o.text,650))*o.size<=o.x+o.maxWidth+0.01,`"${o.text}" fits`);
  }
 }
 const card=c.composeBanner(photo({lines:['2 × Köfte im Brot','Große Pommes','Getränk nach Wahl','Soße nach Wahl','Ayran']}),'card');
 assert.match(card.ops.filter(o=>o.op==='text'&&o.weight===650).at(-1).text,/…$/,'what does not fit in two lines ends with "…"');
 assert.equal(c.composeBanner(photo({priceCents:1290,showSaving:false}),'carousel').ops.filter(o=>o.turn&&o.op==='text').length,2,'no "statt" when switched off');
 const round=c.composeBanner(photo({priceCents:1200}),'carousel').ops.find(o=>o.text==='12 €'),cents=c.composeBanner(photo(),'carousel').ops.find(o=>o.text==='12,90 €');
 assert.ok(round.size>cents.size,'a price with cents is set smaller');
 // Without a logo nothing is drawn in its place; the frame stays where it is.
 const none=c.composeBanner(photo({logoAspect:null}),'carousel');
 assert.ok(!none.ops.some(o=>o.op==='logo')&&!plateOf(none),'no logo, no plate');
 assert.deepEqual(titleOps(none),titleOps(c.composeBanner(photo(),'carousel')),'the title at the same place');
 // The cut-out image (later, docs/MENU_BANNER.md) replaces the tiles: the image area from 43 % / 36 % / 30 % of the width
 // and 15u / 28u / 40u, 1.5u past the right and bottom edges.
 for(const [format,left,top] of [['carousel',0.43,15],['card',0.36,28],['square',0.30,40]]){
  const [width,height]=SIZES[format],u=height/100,scene=c.composeBanner(photo({cutout:true}),format);
  assert.equal(scene.ops.filter(o=>o.op==='photo').length,0);
  const cut=scene.ops.find(o=>o.op==='cutout');
  assert.deepEqual(cut,{op:'cutout',x:r2(width*left),y:r2(top*u),w:r2(width+1.5*u-width*left),h:r2(height+1.5*u-top*u),anchor:'right-bottom'},format);
  assert.ok(scene.ops.indexOf(cut)<scene.ops.findIndex(o=>o.op==='text'),'texts and price are drawn over the image');
 }
 assert.throws(()=>c.composeBanner(design(),'square'),/kein quadratisches Format/,'Coupon Rot has no square');
});

test('Coupon Foto colours: purple is red with another background; paper swaps the text colours, drops the plate and adds the border',()=>{
 for(const format of FORMATS){
  const geometry=s=>JSON.stringify(s.ops,(k,v)=>k==='fill'||k==='color'?undefined:v);
  const red=c.composeBanner(photo(),format),purple=c.composeBanner(photo({color:'#443284'}),format);
  assert.equal(JSON.stringify(purple),JSON.stringify(red).replace('"fill":"#d92423"','"fill":"#443284"'),`${format}: only the background`);
  for(let i=0;i<100;i++)assert.deepEqual(c.composeBanner(photo(),format),red,'banner no. 100 is banner no. 1');
  const paper=c.composeBanner(photo({color:'#fbf1dc'}),format);
  assert.deepEqual(titleOps(paper).map(o=>[o.text,o.x,o.y,o.size]),titleOps(red).map(o=>[o.text,o.x,o.y,o.size]),`${format}: the title in the same place`);
  assert.notEqual(geometry(paper),geometry(red));
 }
});

test('composition: the stored record and its rules (the shop\'s validity: shop-menus.test.mjs, SQL B-14)',()=>{
 const ok={template:'red',color:'#d92423',title:'Familien-Box',badge:'',showSaving:true,validUntil:'2026-12-31',photos:[P(1),P(2)],priceCents:3990,singleCents:4780};
 assert.deepEqual(c.normalizeComposition(ok),ok);
 assert.deepEqual(c.normalizeComposition({...ok,singleCents:null}),{...ok,singleCents:null},'no "statt" sum drawn');
 assert.deepEqual(c.normalizeComposition({...ok,validUntil:'2020-01-01'}),{...ok,validUntil:'2020-01-01'},'a stored banner past its day is still read');
 assert.deepEqual(c.normalizeComposition({...ok,validUntil:null}),{...ok,validUntil:null});
 for(const [bad,why] of [[{...ok,template:'gold'},'template'],[{...ok,template:'paper',color:'#fbf1dc'},'no other layout'],[{...ok,color:'#fbf1dc'},'paper is not a colour of Coupon Rot'],[{...ok,color:'#123456'},'not in the palette'],
  [{...ok,title:''},'title'],[{...ok,title:'x'.repeat(23)},'title over 22'],[{...ok,badge:'x'.repeat(19)},'badge over 18'],[{...ok,validUntil:'2026-02-30'},'no such day'],
  [{...ok,validUntil:'31.12.2026'},'date format'],[{...ok,photos:[]},'no photo'],[{...ok,photos:[P(1),P(2),P(3),P(4),P(5)]},'five photos'],[{...ok,photos:[P(1),P(1)]},'twice'],
  [{...ok,photos:['https://stock.example/x.jpg']},'an address'],[{...ok,showSaving:'yes'},'boolean'],[{...ok,priceCents:undefined},'no price'],
  [{...ok,priceCents:-1},'negative price'],[{...ok,priceCents:11.5},'fractional price'],[{...ok,priceCents:'3990'},'price as text'],[{...ok,singleCents:-1},'negative "statt" sum']])assert.equal(c.normalizeComposition(bad),null,why);
 assert.match(c.compositionProblem({...ok,photos:[]}),/fehlen Produktfotos/);
 assert.match(c.compositionProblem({...ok,validUntil:'2026-10-31'},'2026-11-01'),/Vergangenheit/,'a last day already passed is not published');
 assert.equal(c.compositionProblem({...ok,validUntil:'2026-11-01'},'2026-11-01'),null,'today is its last day');
 assert.equal(c.compositionProblem({...ok,validUntil:null},'2026-11-01'),null,'no end date');
 assert.equal(c.localToday(new Date(2026,10,1,23,30)),'2026-11-01','the browser\'s local day');
 assert.deepEqual(Object.values(c.BANNER_PALETTES.red),['Rot','Indigo','Tinte','Grün'],'Coupon Rot keeps its palette for stored banners');
 // Coupon Foto (migration 202611032501): red, purple, paper; the old colours are not part of it, paper not part of Coupon Rot.
 const foto={...ok,template:'photo'};
 assert.deepEqual(c.BANNER_COLORS,{'#d92423':'Rot','#443284':'Lila','#fbf1dc':'Papier'},'the palette the editor offers');
 for(const color of Object.keys(c.BANNER_COLORS))assert.deepEqual(c.normalizeComposition({...foto,color}),{...foto,color},color);
 for(const color of ['#121212','#1e6b46','#123456'])assert.equal(c.normalizeComposition({...foto,color}),null,`${color} is no colour of Coupon Foto`);
 assert.equal(c.normalizeComposition({...foto,template:'toString'}),null,'no inherited key is a layout');
 assert.equal(c.layoutName('photo'),'Coupon Foto');assert.equal(c.layoutName('red'),'Coupon Rot');
 // A new draft is Coupon Foto in the rotation colour of the menu's place in the shop: red, purple, paper, red, ...
 assert.deepEqual([0,1,2,3,4,5].map(c.rotationColor),['#d92423','#443284','#fbf1dc','#d92423','#443284','#fbf1dc']);
 assert.equal(c.rotationColor(-1),'#d92423','no place (not found): the first colour');
 assert.equal(c.rotationColor(NaN),'#d92423');
 const draft=c.defaultComposition(T,'Duo',{slots:[]},[]);
 assert.deepEqual([draft.template,draft.color,draft.badge],['photo','#d92423','']);
 assert.equal(c.defaultComposition(T,'Duo',{slots:[]},[],2).color,'#fbf1dc','the third menu');
});

test('colour rotation follows the shop order: a menu not in the shop does not shift it and comes after the shop menus',()=>{
 const m=(id,name,sort_order,over={})=>({id,name,sort_order,is_available:true,is_sold_out:false,...over});
 // Admin order (sort order, then name); "Beta" is hidden between two shop menus, "Delta" sold out, two "Gleich" tie on name.
 const menus=[m(P(1),'Alpha',0),m(P(2),'Beta',1,{is_available:false}),m(P(3),'Gamma',2),m(P(4),'Delta',3,{is_sold_out:true}),
  m(P(6),'Gleich',4),m(P(5),'Gleich',4)];
 const color=id=>c.rotationColor(c.shopColorIndex(menus,id));
 assert.deepEqual([P(1),P(3),P(5),P(6)].map(id=>c.shopColorIndex(menus,id)),[0,1,2,3],'the shop: sort order, name, then id');
 assert.deepEqual([color(P(1)),color(P(3))],['#d92423','#443284'],'shop neighbours get consecutive colours');
 assert.deepEqual([c.shopColorIndex(menus,P(2)),c.shopColorIndex(menus,P(4))],[4,5],'not in the shop: after the shop menus, in admin order');
 assert.equal(color(P(2)),'#443284');
 assert.equal(c.shopColorIndex(menus,P(9)),-1,'unknown menu');
});

test('content from the menu: lines per slot, the shop\'s price and the sum of single prices, alt text',()=>{
 const products=[{id:P(1),name:'Köfte im Brot',category_id:'k',price_cents:850,selling_price_gross_cents:850,image_url:null,is_available:true,is_sold_out:false},
  {id:P(2),name:'Pommes',category_id:'b',price_cents:400,selling_price_gross_cents:400,image_url:null,is_available:true,is_sold_out:false},
  {id:P(3),name:'Ayran',category_id:'g',price_cents:250,selling_price_gross_cents:250,image_url:null,is_available:true,is_sold_out:false},
  {id:P(4),name:'Cola',category_id:'g',price_cents:300,selling_price_gross_cents:300,image_url:null,is_available:true,is_sold_out:false}];
 const item=(productId,o={})=>({productId,surcharge:'',maxQuantity:1,defaultSelected:false,isActive:true,...o});
 const slot=(name,items,o={})=>({key:name,id:null,name,description:'',multiple:false,isRequired:true,minSelections:1,maxSelections:1,isActive:true,source:'products',categoryId:'',items,...o});
 const form={id:null,name:'Köfte Menü',description:'',imageUrl:'',price:'11,50',categoryId:'',isAvailable:true,pricingMode:'fixed_plus_surcharges',pricingValue:'',pricingSaved:'',
  slots:[slot('Hauptgericht',[item(P(1),{maxQuantity:2})],{multiple:true,minSelections:2,maxSelections:2}),slot('Beilage',[item(P(2))]),slot('Getränk',[item(P(3)),item(P(4))]),slot('Extras',[item(P(2))],{isActive:false})]};
 assert.deepEqual(c.menuBannerLines(form,products),['2 × Köfte im Brot','Pommes','Getränk nach Wahl']);
 const composition={template:'red',color:'#d92423',title:'Köfte Menü',badge:'',showSaving:true,validUntil:'2026-12-31',photos:[P(1)]};
 const offer={priceCents:1250,singleCents:2450,savingsCents:1200};
 const d=c.bannerDesign(composition,form,products,offer);
 assert.deepEqual([d.priceCents,d.singleCents,d.photoCount],[1250,2450,1],'the shop\'s offer (with required options), not a price computed in the admin');
 assert.equal(c.bannerAltText(d),'Köfte Menü: 2 × Köfte im Brot, Pommes, Getränk nach Wahl. 12,50 € statt 24,50 €, gültig bis 31.12.2026.');
 const stored=c.publishedComposition(composition,d);
 assert.deepEqual([stored.priceCents,stored.singleCents],[1250,2450],'the drawn price and "statt" sum are stored');
 assert.equal(c.publishedComposition({...composition,showSaving:false},c.bannerDesign({...composition,showSaving:false},form,products,offer)).singleCents,null,'no "statt" drawn, none stored');
 assert.equal(c.bannerStale(stored,offer),false,'the same offer');
 assert.equal(c.bannerStale(stored,{...offer,priceCents:1350}),true,'the menu price changed');
 assert.equal(c.bannerStale(stored,{...offer,singleCents:2500}),true,'the "statt" sum changed');
 assert.equal(c.bannerStale({...stored,singleCents:null},{...offer,singleCents:2500}),false,'no "statt" drawn: only the price counts');
 assert.equal(c.bannerStale(stored,null),true,'no offer at all');
});

test('only own product photos: the square crops of the restaurant\'s products, nothing else',()=>{
 const products=[{id:P(1),name:'Köfte',image_media_id:'m1',image_square_path:square(T,1)},{id:P(2),name:'Pommes',image_media_id:null,image_square_path:null},
  {id:P(3),name:'Fremd',image_media_id:'m3',image_square_path:square(OTHER,3)},{id:P(4),name:'Adresse',image_media_id:'m4',image_square_path:'https://stock.example/koefte.jpg'},
  {id:P(5),name:'Breit',image_media_id:'m5',image_square_path:`${T}/d0000005-0000-4000-8000-000000000001-wide.webp`},{id:P(6),name:'Ayran',image_media_id:'m6',image_square_path:square(T,6)}];
 assert.deepEqual(c.compositionPhotos(T,[P(6),P(1)],products),[{productId:P(6),path:square(T,6)},{productId:P(1),path:square(T,1)}]);
 for(const [id,why] of [[P(2),'no photo'],[P(3),'another restaurant\'s file'],[P(4),'an outside address'],[P(5),'not the square crop'],[P(9),'not a product of the restaurant']])
  assert.throws(()=>c.compositionPhotos(T,[id],products),/nur eigene Produktfotos/,why);
 assert.equal(c.isOwnPhotoPath(T,square(T,1)),true);
 assert.equal(c.isOwnPhotoPath(T,`../${square(T,1)}`),false);
 assert.equal(c.isOwnPhotoPath(T,`${T}/../${square(OTHER,1)}`),false);
 const form={slots:[{isActive:true,items:[{productId:P(2),isActive:true,defaultSelected:false},{productId:P(1),isActive:true,defaultSelected:false}]},
  {isActive:true,items:[{productId:P(6),isActive:true,defaultSelected:true},{productId:P(1),isActive:true,defaultSelected:false}]},{isActive:true,items:[{productId:P(3),isActive:true,defaultSelected:false}]},{isActive:false,items:[{productId:P(5),isActive:true,defaultSelected:false}]}]};
 assert.deepEqual(c.photoCandidates(T,form,products).map(x=>[x.name,!!x.path]),[['Pommes',false],['Köfte',true],['Ayran',true],['Fremd',false]],'products of active slots; without an own photo marked (also another restaurant\'s file)');
 assert.deepEqual(c.defaultPhotos(T,form,products),[P(1),P(6)],'one per slot first');
 assert.deepEqual(c.defaultComposition(T,'  Ein sehr langer Menüname mit Zusatz ',form,products).title,'Ein sehr langer Menüna');
 return c.renderBannerFiles(T,design(),[square(OTHER,1)],p=>p,async()=>{throw new Error('encoded')}).then(()=>assert.fail('rendered'),e=>assert.match(e.message,/nur eigene Produktfotos/));
});

test('render: a photo that cannot be loaded stops the publish instead of an empty tile',async()=>{
 const original=globalThis.Image,encoded=[];
 globalThis.Image=class{set src(url){queueMicrotask(()=>url.includes('d0000002')?this.onerror():(this.width=800,this.height=800,this.onload()))}};
 try{
  await assert.rejects(c.renderBannerFiles(T,design({photoCount:2}),[square(T,1),square(T,2)],p=>p,async()=>{encoded.push(1);return {}}),/Produktfoto konnte nicht geladen werden/);
  assert.deepEqual(encoded,[],'nothing encoded');
  await assert.rejects(c.renderBannerFiles(T,photo({photoCount:1}),[square(T,1)],p=>p,async()=>{encoded.push(1);return {}}),/Logo konnte nicht geladen werden/,'a banner that draws a logo needs the loaded logo');
  assert.deepEqual(encoded,[],'nothing encoded');
 }finally{globalThis.Image=original}
});

test('logo: an SVG without width and height takes its proportions from its viewBox; a logo that cannot be drawn is none',async()=>{
 assert.equal(c.svgAspect('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 155"><image width="10" height="10"/></svg>'),900/155);
 assert.equal(c.svgAspect('<svg viewBox="0,0,0,10"></svg>'),null);assert.equal(c.svgAspect('<svg width="9" height="3"></svg>'),null);
 const original=globalThis.Image,fetched=[];
 const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 155" role="img"></svg>';
 const fetchText=async url=>{fetched.push(url);return svg};
 try{
  // The size a browser reports for an SVG without its own size.
  globalThis.Image=class{set src(url){queueMicrotask(()=>(this.width=300,this.height=150,this.onload()))}};
  const logo=await c.loadBannerLogo('https://koefteman.de/images/logo.svg',fetchText);
  assert.equal(logo.aspect,900/155,'the viewBox, not 300 x 150');
  const drawn=c.composeBanner(photo({logoAspect:logo.aspect}),'card').ops.find(o=>o.op==='logo');
  assert.ok(Math.abs(drawn.w/drawn.h-900/155)<0.01,'drawn at 900:155');
  assert.equal((await c.loadBannerLogo('blob:https://admin/x',fetchText)).aspect,2,'a raster logo: its own size');
  assert.deepEqual(fetched,['https://koefteman.de/images/logo.svg'],'only an SVG is read');
  globalThis.Image=class{set src(url){queueMicrotask(()=>(this.width=0,this.height=0,this.onload()))}};
  assert.equal(await c.loadBannerLogo('https://koefteman.de/images/logo.svg',fetchText),null,'no size to draw at: no logo');
  globalThis.Image=class{set src(url){queueMicrotask(()=>this.onerror())}};
  assert.equal(await c.loadBannerLogo('https://koefteman.de/images/logo.svg',fetchText),null);
 }finally{globalThis.Image=original}
});

test('painter: draws the scene with the preloaded Inter, maxWidth on every text, photos covered and clipped',()=>{
 const calls=[];
 const ctx=new Proxy({letterSpacing:'0px'},{get(target,key){if(key in target)return target[key];
   if(key==='createRadialGradient'||key==='createLinearGradient')return(...a)=>{calls.push([key,...a]);return {addColorStop:(...s)=>calls.push(['stop',...s])}};
   return(...a)=>calls.push([key,...a])},set(target,key,value){target[key]=value;calls.push(['set',key,value]);return true}});
 const scene=c.composeBanner(design(),'carousel');
 c.paintBanner(ctx,scene,[{width:800,height:800},null,{width:400,height:200},{width:10,height:10}]);
 const fonts=calls.filter(x=>x[0]==='set'&&x[1]==='font').map(x=>x[2]);
 assert.ok(fonts.length&&fonts.every(f=>f.includes('"Inter Variable"')),'Inter on every text');
 const texts=calls.filter(x=>x[0]==='fillText');
 assert.equal(texts.length,scene.ops.filter(o=>o.op==='text').length);
 assert.ok(texts.every(x=>typeof x[4]==='number'&&x[4]>0),'maxWidth always passed');
 const images=calls.filter(x=>x[0]==='drawImage');
 assert.equal(images.length,3,'three loaded photos drawn, the missing one a paper tile');
 assert.equal(calls.filter(x=>x[0]==='clip').length,4);
 const restoreCount=calls.filter(x=>x[0]==='restore').length,saveCount=calls.filter(x=>x[0]==='save').length;
 assert.equal(saveCount,restoreCount,'balanced save/restore');
 const logoCalls=[];
 const frame=c.composeBanner(photo({cutout:true}),'carousel');
 const recorder=new Proxy({},{get:(t,key)=>key==='measureText'?()=>({width:1e9}):(...a)=>logoCalls.push([key,...a]),set:(t,key,v)=>{logoCalls.push(['set',key,v]);return true}});
 const logoImage={width:900,height:155},cutoutImage={width:1536,height:1152};
 c.paintBanner(recorder,frame,[],1,{logo:logoImage,cutout:cutoutImage});
 const drawn=logoCalls.filter(x=>x[0]==='drawImage');
 const logoOp=frame.ops.find(o=>o.op==='logo'),cut=frame.ops.find(o=>o.op==='cutout');
 assert.deepEqual(drawn[1].slice(1),[logoImage,logoOp.x,logoOp.y,logoOp.w,logoOp.h],'the logo at its place');
 const s=Math.min(cut.w/1536,cut.h/1152);
 assert.deepEqual(drawn[0].slice(1).map(v=>typeof v==='number'?Math.round(v):v),[cutoutImage,cut.x+cut.w-1536*s,cut.y+cut.h-1152*s,1536*s,1152*s].map(v=>typeof v==='number'?Math.round(v):v),'the cut-out contained, bottom right');
 const shrunk=logoCalls.filter(x=>x[0]==='set'&&x[1]==='font').map(x=>x[2]);
 assert.ok(shrunk.some(f=>/^900 0\.\d+px/.test(f)),'a text the real font sets wider than maxWidth is set smaller, not squeezed');
 const fonts2=[];c.preloadBannerFonts({load:f=>{fonts2.push(f);return Promise.resolve([])}});
 assert.deepEqual(fonts2.map(f=>f.split(' ')[0]),c.BANNER_WEIGHTS.map(String),'every weight preloaded');
});

test('save: a composed banner uploads its drawing as source, carousel and card and sets it with its composition',async()=>{
 const calls=[];
 const db={storage:{from:()=>({async list(){return {data:[],error:null}},async remove(p){calls.push(['remove',p]);return {data:null,error:null}},
   async upload(path,blob,o){calls.push(['upload',path,o.contentType,blob.size]);return {error:null}},getPublicUrl:p=>({data:{publicUrl:p}})})},
  async rpc(name,args){calls.push(['rpc',name,args]);return {data:{banner:args.p_banner,replaced:[]},error:null}}};
 const composition={template:'red',color:'#1e6b46',title:'Duo',badge:'',showSaving:false,validUntil:null,photos:[P(1)],priceCents:1490,singleCents:null};
 const img=n=>({blob:new Blob([new Uint8Array(n)]),type:'image/webp'});
 let n=0;const id=()=>`e000000${n++}-0000-4000-8000-000000000000`;
 const saved=await b.saveMenuBanner(db,T,P(9),{kind:'compose',composition,images:{carousel:img(10),card:img(8)}},id);
 assert.deepEqual(calls.filter(x=>x[0]==='upload').map(x=>[x[1],x[3]]),[[`${T}/e0000000-0000-4000-8000-000000000000.webp`,10],
  [`${T}/e0000001-0000-4000-8000-000000000000-carousel.webp`,10],[`${T}/e0000001-0000-4000-8000-000000000000-card.webp`,8]]);
 const rpc=calls.find(x=>x[0]==='rpc')[2];
 assert.deepEqual(rpc.p_banner.composition,composition);assert.deepEqual(rpc.p_banner.crops,b.COMPOSED_CROPS);assert.equal('background' in rpc.p_banner,false);
 assert.deepEqual(saved.composition,composition,'read back with its composition');
 assert.equal(b.normalizeBanner({...rpc.p_banner,composition:{...composition,template:'gold'}}),null,'a malformed composition is no banner');
});
