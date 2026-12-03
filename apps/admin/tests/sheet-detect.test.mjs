// The scanner's sheet detection with OpenCV.js (src/sheetDetect.ts), the live preview's steadiness check that takes a
// page by itself (SteadySheet), and the levelling of text lines (src/scanModel.ts estimateSkew, rotateBy) with the
// recognition image's size. Synthetic pixels and the real OpenCV.js build the admin serves; no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {loadModule} from './load-module.mjs';

const d=await loadModule('../src/sheetDetect.ts');
const m=await loadModule('../src/scanModel.ts');
const cvModule=createRequire(new URL('../package.json',import.meta.url))('@techstark/opencv-js');
// Wrapped: the module is a thenable that resolves to itself.
const {cv}=await new Promise(resolve=>{if(cvModule.Mat)resolve({cv:cvModule});else cvModule.onRuntimeInitialized=()=>resolve({cv:cvModule})});

// A frame: a table (colour, optional wood grain), a sheet with the given corners and lines of "text", light falling off.
function frame(width,height,corners,{table=[90,60,40],paper=[236,233,226],light=0,grain=false}={}){
 const data=new Uint8ClampedArray(width*height*4);
 const inside=(x,y,q=corners)=>q.every((p,i)=>{const n=q[(i+1)%4];return (n.x-p.x)*(y-p.y)-(n.y-p.y)*(x-p.x)>=0});
 // Text keeps a margin from the sheet's edges, as on a printed page.
 const cx=corners.reduce((s,p)=>s+p.x,0)/4,cy=corners.reduce((s,p)=>s+p.y,0)/4,body=corners.map(p=>({x:cx+(p.x-cx)*0.82,y:cy+(p.y-cy)*0.86}));
 const inMargin=(x,y)=>inside(x,y,body);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const on=inside(x+0.5,y+0.5),text=on&&inMargin(x+0.5,y+0.5)&&y%18<3&&x%28<20;
  const shade=Math.round(light*(x+y)/(width+height)),wood=grain&&!on?((x>>2)%5)*6:0;
  const c=on?(text?[35,35,40]:paper):table,o=(y*width+x)*4;
  for(let k=0;k<3;k++)data[o+k]=c[k]-shade+wood+((x*7+y*13)%9)-4;
  data[o+3]=255;
 }
 return {data,width,height};
}
const near=(a,b,tolerance)=>Math.hypot(a.x-b.x,a.y-b.y)<=tolerance;
const CORNERS=[{x:60,y:30},{x:330,y:52},{x:308,y:420},{x:38,y:398}];

test('corners in reading order whatever order the outline gives them',()=>{
 const q=[{x:10,y:10},{x:100,y:12},{x:98,y:140},{x:8,y:138}];
 for(const start of [0,1,2,3]){
  const rotated=[...q.slice(start),...q.slice(0,start)];
  assert.deepEqual(d.orderCorners(rotated),q,`start ${start}`);
  assert.deepEqual(d.orderCorners([...rotated].reverse()),q,`reversed from ${start}`);
 }
 assert.equal(d.plausibleSheet(q),true);
 assert.equal(d.plausibleSheet([{x:0,y:0},{x:100,y:0},{x:52,y:4},{x:0,y:100}]),false,'a corner much flatter than a sheet');
});

test('the sheet is found on a dark table, on a light wooden table and under uneven light; corners within a few pixels',()=>{
 for(const [name,options,tolerance] of [['dark table',{},4],['light wood with shadow',{table:[196,170,130],light:45,grain:true},5],['shadow',{light:70},5]]){
  const found=d.detectSheet(cv,frame(380,460,CORNERS,options));
  assert.ok(found,name);
  found.quad.forEach((p,i)=>assert.ok(near(p,CORNERS[i],tolerance),`${name} corner ${i}: ${JSON.stringify(p)}`));
  assert.ok(found.score>0.6&&found.area>0.5,`${name}: ${found.score} ${found.area}`);
 }
});

test('no sheet: a page edge to edge, an empty table, a small card',()=>{
 assert.equal(d.detectSheet(cv,frame(300,400,[{x:0,y:0},{x:300,y:0},{x:300,y:400},{x:0,y:400}])),null,'edge to edge');
 assert.equal(d.detectSheet(cv,frame(300,400,[{x:-5,y:-5},{x:-4,y:-5},{x:-4,y:-4},{x:-5,y:-4}])),null,'empty table');
 assert.equal(d.detectSheet(cv,frame(300,400,[{x:120,y:150},{x:170,y:150},{x:170,y:190},{x:120,y:190}])),null,'card');
});

test('sharpness: a blurred frame is less sharp than the same frame in focus',()=>{
 const sharp=frame(200,240,[{x:20,y:20},{x:180,y:25},{x:175,y:220},{x:22,y:215}]);
 const blurred={...sharp,data:new Uint8ClampedArray(sharp.data)};
 for(let pass=0;pass<4;pass++)for(let i=4*201;i<blurred.data.length-4*201;i++)blurred.data[i]=(blurred.data[i-4]+blurred.data[i+4]+blurred.data[i-800]+blurred.data[i+800])/4;
 assert.ok(d.sharpness(cv,sharp)>2*d.sharpness(cv,blurred));
});

test('auto-capture: held still and sharp for the hold time; once per page; the next after the sheet moved away or left',()=>{
 const t=new d.SteadySheet({holdMs:800});
 const at=dx=>({quad:CORNERS.map(p=>({x:p.x+dx,y:p.y})),score:0.9,area:0.5});
 assert.equal(t.update(null,0).state,'searching');
 assert.equal(t.update(at(0),50,100).state,'moving','first sight');
 assert.equal(t.update(at(0),100,100).state,'hold');
 assert.equal(t.update(at(30),200,100).state,'moving','moved');
 assert.equal(t.update(at(30.5),300,100).state,'hold');
 const holding=t.update(at(30.8),700,100);
 assert.ok(holding.state==='hold'&&holding.progress>0.55&&holding.progress<0.7,JSON.stringify(holding));
 assert.equal(t.update(at(30.8),900,20).state,'moving','blurred frame (camera refocusing) waits');
 assert.equal(t.update(at(30.8),1000,100).state,'hold');
 assert.equal(t.update(at(31),1850,100).state,'capture');
 t.taken(at(31).quad);
 assert.equal(t.update(at(31),1950,100).state,'turn_page','the same page is not taken twice');
 assert.equal(t.update(at(32),2900,100).state,'turn_page');
 // The page is turned: the sheet leaves the picture for a moment, then the next page is held still.
 assert.equal(t.update(null,3000).state,'turn_page');
 assert.equal(t.update(null,3800).state,'searching');
 assert.equal(t.update(at(0),3850,100).state,'moving');
 assert.equal(t.update(at(0),3900,100).state,'hold');
 assert.equal(t.update(at(0),4800,100).state,'capture');
 t.taken(null);
 // Or the next sheet is put down elsewhere in the picture.
 assert.equal(t.update(at(120),4900,100).state,'moving');
 assert.equal(t.update(at(120),5000,100).state,'hold');
});

// A page with lines of text running at the given slant (degrees clockwise).
function page(width,height,degrees){
 const gray=new Uint8Array(width*height).fill(240),tan=Math.tan(degrees*Math.PI/180);
 for(let y=0;y<height;y++)for(let x=40;x<width-40;x++){const y0=y-(x-width/2)*tan;if(((y0%40)+40)%40<6&&x%60<48)gray[y*width+x]=30}
 return gray;
}
const rgbaOf=gray=>{const rgba=new Uint8ClampedArray(gray.length*4);gray.forEach((v,i)=>{rgba.set([v,v,v,255],i*4)});return rgba};

test('levelling: the slant of text lines is measured and turned back; a level page, a blank page and a photo stay as they are',()=>{
 for(const slant of [2,-3.5,6,0.5]){
  const angle=m.estimateSkew(page(800,1100,slant),800,1100);
  assert.ok(Math.abs(angle+slant)<=0.15,`slant ${slant}: ${angle}`);
  const levelled=m.rotateBy(rgbaOf(page(800,1100,slant)),800,1100,angle);
  assert.equal(m.estimateSkew(m.toGray(levelled,800,1100),800,1100),0,`slant ${slant} levelled`);
 }
 assert.equal(m.estimateSkew(page(800,1100,0),800,1100),0,'level');
 assert.equal(m.estimateSkew(new Uint8Array(800*1100).fill(235),800,1100),0,'blank');
 const noise=new Uint8Array(400*500).map((_,i)=>(i*2654435761>>>24)&255);
 assert.equal(m.estimateSkew(noise,400,500),0,'no lines');
 // Corners that come in from outside take the colour of the page's border.
 const turned=m.rotateBy(rgbaOf(new Uint8Array(100*100).fill(200)),100,100,10);
 assert.deepEqual([...turned.slice(0,4)],[200,200,200,255]);
});

test('recognition image: at least 2400 pixels on the long side (small print), at most 3400; sharpening keeps flat paper',()=>{
 const small=m.ocrSize([{x:0,y:0},{x:300,y:0},{x:300,y:900},{x:0,y:900}]);
 assert.deepEqual([small.width,small.height],[800,2400],'a receipt photographed small is enlarged');
 const big=m.ocrSize([{x:0,y:0},{x:2400,y:0},{x:2400,y:4000},{x:0,y:4000}]);
 assert.deepEqual([big.width,big.height],[2040,3400]);
 const flat=new Uint8ClampedArray(10*10*4).fill(230);
 assert.ok(m.sharpen(flat,10,10).every((v,i)=>i%4===3||v===230));
 const edge=rgbaOf(new Uint8Array(10*10).map((_,i)=>i%10<5?40:220));
 m.sharpen(edge,10,10);
 assert.ok(edge[4*4]<40&&edge[5*4]>220,'the edge gets crisper');
});

test('the same page is not taken twice: its look is remembered across moments out of sight; a different page is taken',()=>{
 // Two pages: a block of print at the top, or at the bottom; a little blurred, as a camera frame is.
 const look=(from,to)=>{
  const f=frame(380,460,CORNERS,{});
  for(let y=from;y<to;y++)if(y%8<3)for(let x=90;x<280;x++){const o=(y*380+x)*4;f.data[o]=f.data[o+1]=f.data[o+2]=30}
  const copy=new Uint8ClampedArray(f.data);
  for(let y=1;y<459;y++)for(let x=1;x<379;x++)for(let k=0;k<3;k++){let sum=0;for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++)sum+=copy[((y+dy)*380+x+dx)*4+k];f.data[(y*380+x)*4+k]=sum/9}
  return f;
 };
 const pageA=look(90,200),pageB=look(260,380);
 const sigA=d.sheetSignature(pageA,CORNERS),sigB=d.sheetSignature(pageB,CORNERS);
 const shifted=d.sheetSignature(pageA,CORNERS.map(p=>({x:p.x+1.5,y:p.y-1})));
 assert.ok(d.pageDifference(sigA,shifted)<d.SAME_PAGE,`same page, slightly shifted: ${d.pageDifference(sigA,shifted)}`);
 assert.ok(d.pageDifference(sigA,sigB)>d.SAME_PAGE*1.5,`another page: ${d.pageDifference(sigA,sigB)}`);
 const t=new d.SteadySheet({holdMs:500});
 const det=signature=>({quad:CORNERS,score:0.9,area:0.5,signature});
 t.update(det(sigA),0,100);t.update(det(sigA),100,100);
 assert.equal(t.update(det(sigA),700,100).state,'capture');
 t.taken(CORNERS,sigA);
 // Out of sight for a while (a hand over it), then the same page again: not taken again.
 assert.equal(t.update(null,800).state,'turn_page');
 assert.equal(t.update(null,2000).state,'turn_page','remembered while out of sight');
 assert.equal(t.update(det(shifted),2100,100).state,'turn_page');
 assert.equal(t.update(det(shifted),3000,100).state,'turn_page','held still: still the same page');
 // The next page lies in the same place: taken, even with much less print (less sharpness) than the page before.
 assert.equal(t.update(det(sigB),3100,20).state,'hold');
 assert.equal(t.update(det(sigB),3700,20).state,'capture');
});
