// The Belege scanner's pure part (src/scanModel.ts): the sheet found in a photo, straightened, made readable, the page
// order, and one PDF of the pages that the upload's file check accepts. Synthetic pixels, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const m=await loadModule('../src/scanModel.ts');
const files=await loadModule('../../../packages/documents/src/files.ts');

// A photo: dark table, a bright sheet with the given corners (a convex quad), dark "text" lines on it.
function photo(width,height,corners,{table=50,paper=225,light=0}={}){
 const rgba=new Uint8ClampedArray(width*height*4);
 const inside=(x,y)=>corners.every((p,i)=>{const n=corners[(i+1)%4];return (n.x-p.x)*(y-p.y)-(n.y-p.y)*(x-p.x)>=0});
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const on=inside(x+0.5,y+0.5),text=on&&y%20<3&&x%30<22;
  const shade=Math.round(light*(x+y)/(width+height));
  const v=(on?(text?30:paper):table)-shade,o=(y*width+x)*4;
  rgba[o]=v+(on?10:20);rgba[o+1]=v;rgba[o+2]=v-(on?15:10);rgba[o+3]=255;
 }
 return rgba;
}
const near=(a,b,tolerance)=>Math.hypot(a.x-b.x,a.y-b.y)<=tolerance;

test('the sheet is found in a photo of a slightly rotated letter on a table, corners in order',()=>{
 const corners=[{x:60,y:30},{x:330,y:52},{x:308,y:420},{x:38,y:398}];
 const rgba=photo(380,460,corners);
 const quad=m.findSheet(m.toGray(rgba,380,460),380,460);
 assert.ok(quad,'found');
 quad.forEach((p,i)=>assert.ok(near(p,corners[i],4),`corner ${i}: ${JSON.stringify(p)} vs ${JSON.stringify(corners[i])}`));
 // Uneven light (a shadow across the sheet) does not change the result.
 const shaded=m.findSheet(m.toGray(photo(380,460,corners,{light:60}),380,460),380,460);
 shaded.forEach((p,i)=>assert.ok(near(p,corners[i],6),`shaded corner ${i}`));
});

test('no sheet: a page photographed edge to edge stays the whole picture; a white table gives the whole picture too, an empty one nothing',()=>{
 const full=m.findSheet(m.toGray(photo(200,260,m.defaultQuad(200,260)),200,260),200,260);
 if(full)full.forEach((p,i)=>assert.ok(near(p,m.defaultQuad(200,260)[i],4),`edge to edge corner ${i}`));
 const white=photo(200,260,[{x:40,y:40},{x:160,y:40},{x:160,y:220},{x:40,y:220}],{table:240,paper:235});
 const onWhite=m.findSheet(m.toGray(white,200,260),200,260);
 if(onWhite)onWhite.forEach((p,i)=>assert.ok(near(p,m.defaultQuad(200,260)[i],4),`white table corner ${i}`));
 assert.equal(m.findSheet(new Uint8Array(4),2,2),null);
 assert.deepEqual(m.defaultQuad(100,50,0.1),[{x:10,y:5},{x:90,y:5},{x:90,y:45},{x:10,y:45}]);
});

test('straightening: the homography maps the page corners onto the quad; the identity quad keeps the pixels',()=>{
 const quad=[{x:12,y:8},{x:190,y:20},{x:180,y:240},{x:5,y:230}];
 const h=m.homography(100,140,quad);
 [[0,0],[100,0],[100,140],[0,140]].forEach(([x,y],i)=>assert.ok(near(m.mapPoint(h,x,y),quad[i],1e-6),`corner ${i}`));
 assert.throws(()=>m.homography(10,10,[{x:0,y:0},{x:0,y:0},{x:0,y:0},{x:0,y:0}]));
 const rgba=photo(40,30,[{x:5,y:5},{x:35,y:5},{x:35,y:25},{x:5,y:25}]);
 assert.deepEqual(m.warp(rgba,40,30,m.defaultQuad(40,30),40,30),rgba);
 const size=m.pageSize([{x:0,y:0},{x:3000,y:0},{x:3000,y:4400},{x:0,y:4400}]);
 assert.deepEqual([size.width,size.height],[1500,2200],'long edge at most 2200 px');
 assert.deepEqual([m.pageSize(quad,10000).width,m.pageSize(quad,10000).height],[Math.round(Math.hypot(178,12)),Math.round(Math.hypot(7,222))]);
 assert.equal(m.isConvex(quad),true);
 assert.deepEqual(m.insetQuad([{x:0,y:0},{x:100,y:0},{x:100,y:200},{x:0,y:200}],0.01),[{x:1,y:2},{x:99,y:2},{x:99,y:198},{x:1,y:198}]);
 assert.equal(m.isConvex([{x:0,y:0},{x:10,y:10},{x:10,y:0},{x:0,y:10}]),false);
});

// A photo rendered from an upright page (text rows), lying as the quad on a dark table: each photo pixel inside the
// quad samples the page through the inverse projection.
function photoOfPage(width,height,quad,pageWidth,pageHeight){
 const [a,b,c,d,e,f,g,h]=m.homography(pageWidth,pageHeight,quad);
 // Inverse of [[a,b,c],[d,e,f],[g,h,1]] (adjugate; the scale cancels in the projection).
 const inv=[e-f*h,c*h-b,b*f-c*e,f*g-d,a-c*g,c*d-a*f,d*h-e*g,b*g-a*h,a*e-b*d];
 const rgba=new Uint8ClampedArray(width*height*4);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const px=x+0.5,py=y+0.5,w=inv[6]*px+inv[7]*py+inv[8];
  const u=(inv[0]*px+inv[1]*py+inv[2])/w,v=(inv[3]*px+inv[4]*py+inv[5])/w;
  const on=u>=0&&u<pageWidth&&v>=0&&v<pageHeight,text=on&&v>20&&v%24<4&&u>15&&u<pageWidth-15;
  const value=on?(text?30:225):50,o=(y*width+x)*4;
  rgba[o]=value;rgba[o+1]=value;rgba[o+2]=value;rgba[o+3]=255;
 }
 return rgba;
}

test('a warped sheet comes out upright: text rows stay horizontal',()=>{
 const corners=[{x:60,y:30},{x:330,y:52},{x:308,y:420},{x:38,y:398}];
 const rgba=photoOfPage(380,460,corners,270,370);
 const quad=m.findSheet(m.toGray(rgba,380,460),380,460);
 const {width,height}=m.pageSize(quad);
 const page=m.toGray(m.warp(rgba,380,460,quad,width,height),width,height);
 // Each row is either clean paper or crossed by a text line; a skewed page would mix them in every row.
 const dark=y=>{let n=0;for(let x=20;x<width-20;x++)if(page[y*width+x]<100)n++;return n/(width-40)};
 const rows=Array.from({length:height-40},(_,i)=>dark(i+20));
 assert.ok(rows.filter(r=>r<0.02).length>rows.length*0.7,'clean paper rows');
 assert.ok(rows.filter(r=>r>0.9).length>rows.length*0.1,'whole text rows');
});

test('readability: colour levels whiten the paper, scanner look is black ink on white despite a shadow, original untouched',()=>{
 const width=120,height=90;
 const base=photo(width,height,m.defaultQuad(width,height),{paper:180,light:70});
 const color=m.enhance(new Uint8ClampedArray(base),width,height,'color');
 const paperBefore=base[(5*width+100)*4+1],paperAfter=color[(5*width+100)*4+1];
 assert.ok(paperAfter>paperBefore+60&&paperAfter>=220,`paper ${paperBefore} -> ${paperAfter}`);
 const bw=m.enhance(new Uint8ClampedArray(base),width,height,'bw');
 const values=new Set();for(let i=0;i<bw.length;i+=4){values.add(bw[i]);assert.equal(bw[i],bw[i+1])}
 assert.deepEqual([...values].sort((a,b)=>a-b),[0,255]);
 assert.equal(bw[(1*width+5)*4],0,'text pixel is ink');
 assert.equal(bw[(10*width+5)*4],255,'paper in the dark corner is white');
 assert.equal(bw[((height-5)*width+(width-5))*4],255,'paper in the shadow is white');
 const gray=m.enhance(new Uint8ClampedArray(base),width,height,'gray');
 assert.ok(gray[0]===gray[1]&&gray[1]===gray[2]);
 const original=new Uint8ClampedArray(base);
 assert.equal(m.enhance(original,width,height,'original'),original);
 assert.deepEqual(original,base);
});

test('a quarter turn clockwise',()=>{
 // 2x1: red, blue -> 1x2: red on top? Clockwise: the left pixel goes to the top right, i.e. top of a 1-wide column.
 const r=m.rotateQuarter(new Uint8ClampedArray([255,0,0,255,0,0,255,255]),2,1);
 assert.deepEqual([r.width,r.height],[1,2]);
 assert.deepEqual([...r.rgba],[255,0,0,255,0,0,255,255]);
 const square=m.rotateQuarter(new Uint8ClampedArray([1,0,0,0,2,0,0,0,3,0,0,0,4,0,0,0]),2,2);
 assert.deepEqual([...square.rgba].filter((_,i)=>i%4===0),[3,1,4,2]);
});

test('page order: move up and down within bounds, remove; texts joined with form feeds',()=>{
 assert.deepEqual(m.movePage(['a','b','c'],2,-1),['a','c','b']);
 assert.deepEqual(m.movePage(['a','b','c'],0,-1),['a','b','c']);
 assert.deepEqual(m.movePage(['a','b','c'],0,5),['b','c','a']);
 assert.deepEqual(m.removePage(['a','b','c'],1),['a','c']);
 assert.equal(m.joinPageTexts([' Seite 1\n','Seite\f2','']),'Seite 1\fSeite\n2\f');
 assert.deepEqual(m.splitPageTexts('a\fb'),['a','b']);
});

test('file name: typed name (cleaned) or "Scan <date> <time>"',()=>{
 const now=new Date(2026,9,22,9,5);
 assert.equal(m.scanFileName(now),'Scan 2026-10-22 09-05.pdf');
 assert.equal(m.scanFileName(now,'  Brief / Finanzamt: Bescheid.pdf '),'Brief Finanzamt Bescheid.pdf');
 assert.equal(m.scanFileName(now,'   '),'Scan 2026-10-22 09-05.pdf');
});

test('PDF: one image page each, A4 long side, correct cross references, accepted by the upload check even with "/JS" in the image bytes',()=>{
 const jpeg=n=>new Uint8Array([0xff,0xd8,0xff,0xe0,...new TextEncoder().encode(` page ${n} /JS (x) /Launch `),0xff,0xd9]);
 const pdf=m.buildPdf([{jpeg:jpeg(1),width:1500,height:2100},{jpeg:jpeg(2),width:2100,height:1500}]);
 const text=Buffer.from(pdf).toString('latin1');
 assert.ok(text.startsWith('%PDF-1.4\n%'));
 assert.ok(text.endsWith('%%EOF\n'));
 assert.match(text,/\/Type \/Pages \/Count 2 \/Kids \[4 0 R 7 0 R\]/);
 assert.match(text,/\/MediaBox \[0 0 601\.35 841\.89\]/,'portrait page');
 assert.match(text,/\/MediaBox \[0 0 841\.89 601\.35\]/,'landscape page');
 const xref=Number(text.match(/startxref\n(\d+)\n/)[1]);
 assert.ok(text.slice(xref).startsWith('xref\n0 10\n'));
 const entries=text.slice(xref).split('\n').slice(3,12);
 entries.forEach((line,i)=>{const offset=Number(line.slice(0,10));assert.ok(text.slice(offset).startsWith(`${i+1} 0 obj\n`),`object ${i+1} at ${offset}`)});
 assert.deepEqual(files.sniffDocument(pdf),{ok:true,mimeType:'application/pdf',extension:'pdf'});
 assert.doesNotMatch(files.withoutImageData(text),/\/JS|\/Launch|JavaScript/);
 assert.throws(()=>m.buildPdf([]));
});

test('an uploaded picture: a sheet on a darker table is the paper; a ruled table or frame on white paper, or a small patch, is not',()=>{
 const corners=[{x:60,y:30},{x:330,y:52},{x:308,y:420},{x:38,y:398}];
 const gray=(rgba,w,h)=>m.toGray(rgba,w,h);
 assert.equal(m.isPaperOutline(gray(photo(380,460,corners),380,460),380,460,m.findSheet(gray(photo(380,460,corners),380,460),380,460)),true,'a letter on a table');
 // A bordered items table on a flat page (a rendered PDF page or a screenshot): the same paper inside and around it.
 const page=new Uint8ClampedArray(400*560*4).fill(245);
 const table=[{x:40,y:200},{x:360,y:200},{x:360,y:420},{x:40,y:420}];
 for(let y=0;y<560;y++)for(let x=0;x<400;x++){
  const border=(x>=40&&x<=360&&(y===200||y===420))||(y>=200&&y<=420&&(x===40||x===360)),text=y%20<3&&x%30<22&&y>40;
  if(border||text){const o=(y*400+x)*4;page[o]=page[o+1]=page[o+2]=30;}
 }
 assert.equal(m.isPaperOutline(gray(page,400,560),400,560,table),false,'a table on the page is not the paper');
 assert.equal(m.isPaperOutline(gray(photo(380,460,corners),380,460),380,460,[{x:150,y:150},{x:200,y:150},{x:200,y:200},{x:150,y:200}]),false,'too small');
 assert.equal(m.isPaperOutline(gray(page,400,560),400,560,m.defaultQuad(400,560,0.005)),true,'the whole picture');
});
