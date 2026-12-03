// Chunker of the Wissenskern (src/chunker.ts): deterministic, page-linked, exact substrings of the page, structure
// first (paragraphs, sentences, lines, words), German abbreviations and ordinals do not end a sentence, overlap within
// a page. Synthetic texts only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const {chunkPages,CHUNKER_VERSION,DEFAULT_MAX_CHARS}=await load('chunker.ts');

const receipt=['Metro Deutschland GmbH','Musterstraße 1, 12345 Musterstadt','Rechnung Nr. 4711 vom 31.10.2026','','Tomaten 12,00 EUR','Gurken 3,50 EUR','Zwiebeln 2,10 EUR','','Summe 17,60 EUR','MwSt. 7 % 1,15 EUR'].join('\n');
const sentence=n=>`Satz ${n} beschreibt die Lieferung vom 1. Oktober, z. B. Tomaten und Gurken, ca. 12 kg inkl. Verpackung gem. Nr. 3 der AGB.`;
const letter=Array.from({length:30},(_,i)=>sentence(i+1)).join(' ');

function checkExact(pages,chunks){
 for(const c of chunks){
  const page=pages.find(p=>p.page===c.page);
  assert.equal(page.text.slice(c.start,c.end),c.content,'content is the page slice');
  assert.equal(c.content,c.content.trim(),'trimmed');
  assert.ok(c.content.length>0);
 }
 assert.deepEqual(chunks.map(c=>c.index),chunks.map((_,i)=>i),'indexes run across pages');
}

test('a short receipt is one chunk per page, exact, with page numbers and an index across pages',()=>{
 const pages=[{page:1,text:receipt},{page:2,text:'\n  Vielen Dank für Ihren Einkauf!  \n'}];
 const chunks=chunkPages(pages);
 assert.equal(chunks.length,2);
 assert.deepEqual(chunks.map(c=>[c.page,c.index]),[[1,0],[2,1]]);
 assert.equal(chunks[0].content,receipt);
 assert.equal(chunks[1].content,'Vielen Dank für Ihren Einkauf!');
 assert.equal(chunks[0].tokenEstimate,Math.ceil(receipt.length/4));
 checkExact(pages,chunks);
 assert.equal(CHUNKER_VERSION,2);
 assert.equal(DEFAULT_MAX_CHARS,1500);
});

test('deterministic: the same input gives the same chunks',()=>{
 const pages=[{page:1,text:letter},{page:2,text:receipt}];
 assert.deepEqual(chunkPages(pages,{maxChars:300,overlapChars:80}),chunkPages(pages,{maxChars:300,overlapChars:80}));
});

test('no chunk crosses a page, none is longer than maxChars, all are exact',()=>{
 const pages=[{page:1,text:letter},{page:2,text:receipt+'\n\n'+letter},{page:3,text:''},{page:4,text:'   \n\n  '}];
 const chunks=chunkPages(pages,{maxChars:400,overlapChars:100});
 assert.ok(chunks.length>6);
 for(const c of chunks)assert.ok(c.content.length<=400,`chunk ${c.index} has ${c.content.length}`);
 assert.deepEqual([...new Set(chunks.map(c=>c.page))],[1,2],'empty pages yield nothing');
 checkExact(pages,chunks);
});

test('German sentences: abbreviations, initials and ordinals do not split; chunks end at sentence ends',()=>{
 const pages=[{page:1,text:letter}];
 const chunks=chunkPages(pages,{maxChars:300,overlapChars:0});
 for(const c of chunks){
  assert.match(c.content,/^Satz \d+ /,'starts at a sentence start: '+c.content.slice(0,30));
  assert.match(c.content,/AGB\.$/,'ends at a sentence end: '+c.content.slice(-30));
 }
 // Without overlap, the chunks cover every sentence exactly once.
 assert.equal(chunks.map(c=>c.content).join(' '),letter);
 const tricky='Sehr geehrte Frau M. Müller, am 3. November liefern wir z.B. Brot. Das ist d.h. pünktlich. Neue Zeile folgt!';
 const one=chunkPages([{page:1,text:Array(8).fill(tricky).join(' ')}],{maxChars:120,overlapChars:0});
 for(const c of one)assert.match(c.content,/^Sehr geehrte|^Das ist|^Neue Zeile/,'split only at real sentence ends: '+c.content.slice(0,40));
});

test('receipt lines stay whole when a block must be split by lines',()=>{
 const lines=Array.from({length:60},(_,i)=>`Artikel ${i+1} Tomaten lose 1 kg 2,${String(i%100).padStart(2,'0')} EUR`);
 const pages=[{page:1,text:lines.join('\n')}];
 const chunks=chunkPages(pages,{maxChars:200,overlapChars:0});
 for(const c of chunks)for(const line of c.content.split('\n'))assert.ok(lines.includes(line),'whole line: '+line);
 assert.equal(chunks.map(c=>c.content).join('\n'),lines.join('\n'));
 checkExact(pages,chunks);
});

test('overlap repeats the end of the previous chunk on the same page, from a word or section boundary',()=>{
 const pages=[{page:1,text:letter},{page:2,text:letter}];
 const chunks=chunkPages(pages,{maxChars:300,overlapChars:120});
 checkExact(pages,chunks);
 let overlapped=0;
 for(let i=1;i<chunks.length;i++){
  const prev=chunks[i-1],cur=chunks[i];
  if(prev.page!==cur.page){assert.equal(cur.start,chunkPages([{page:2,text:letter}],{maxChars:300,overlapChars:120})[0].start,'no overlap across pages');continue}
  assert.ok(cur.start>prev.start,'moves forward');
  if(cur.start<prev.end){
   overlapped++;
   assert.ok(prev.end-cur.start<=120,'overlap at most overlapChars');
   assert.ok(/\s/.test(letter[cur.start-1]),'overlap starts at a word boundary');
  }
 }
 assert.ok(overlapped>0,'some chunks overlap');
 const flat=chunkPages([{page:1,text:letter}],{maxChars:300,overlapChars:0});
 assert.ok(chunks.length>=flat.length*2,'overlap never loses text');
});

test('paragraphs: a well-filled chunk closes at a paragraph start',()=>{
 const para=n=>`Absatz ${n}: `+'Wir bestätigen die Lieferung. '.repeat(6).trim();
 const text=[para(1),para(2),para(3),para(4)].join('\n\n');
 const chunks=chunkPages([{page:1,text}],{maxChars:400,overlapChars:0});
 for(const c of chunks)assert.match(c.content,/^Absatz \d:/,'starts with a paragraph: '+c.content.slice(0,20));
});

test('an overlong word is cut hard, never inside a surrogate pair',()=>{
 const word='🍅'.repeat(100);
 const pages=[{page:1,text:`Start ${word} Ende`}];
 const chunks=chunkPages(pages,{maxChars:51,overlapChars:0});
 checkExact(pages,chunks);
 for(const c of chunks){
  assert.ok(c.content.length<=51);
  assert.doesNotMatch(c.content,/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/,'no broken surrogate');
 }
});

test('invalid options and pages are refused',()=>{
 assert.throws(()=>chunkPages([],{maxChars:10}),RangeError);
 assert.throws(()=>chunkPages([],{maxChars:300,overlapChars:150}),RangeError);
 assert.throws(()=>chunkPages([{page:0,text:'x'}]),RangeError);
 assert.deepEqual(chunkPages([]),[]);
});

test('table-like blocks stay whole; only an oversized table is cut at line boundaries',()=>{
 // Rows with amounts at the end and a sentence-like period mid-row must not split inside the table.
 const rows=[
  'Pos. 1 Tomaten. Extra Qualität          12,00 EUR',
  'Pos. 2 Gurken. Bio aus der Region        3,50 EUR',
  'Pos. 3 Zwiebeln. Lose ab Hof             2,10 EUR',
  'Pos. 4 Salat. Frisch gepflückt           4,80 EUR',
 ];
 const prose='Vorbemerkung zur Lieferung vom 1. Oktober. Bitte prüfen.';
 const text=prose+'\n\n'+rows.join('\n')+'\n\nNachsatz folgt hier.';
 const pages=[{page:1,text}];
 const whole=chunkPages(pages,{maxChars:800,overlapChars:0});
 checkExact(pages,whole);
 const tableBody=rows.join('\n');
 const tableChunk=whole.find(c=>c.content.includes(tableBody));
 assert.ok(tableChunk,'all four rows stay contiguous in one chunk when the table fits');
 // A period inside a row must not become a chunk boundary (would without table detection).
 const midRow=chunkPages([{page:1,text:tableBody}],{maxChars:80,overlapChars:0});
 assert.ok(midRow.length>1);
 for(const c of midRow)for(const line of c.content.split('\n'))assert.ok(rows.includes(line),'no mid-row cut: '+line);
 // Force a cut before the table: a full preceding chunk must leave the fitting table intact.
 const tightProse=('Vorbemerkung zur Lieferung vom Oktober. ').repeat(8).trim();
 const tightPages=[{page:1,text:tightProse+'\n\n'+tableBody}];
 const tight=chunkPages(tightPages,{maxChars:Math.max(250,tableBody.length+10),overlapChars:0});
 checkExact(tightPages,tight);
 assert.ok(tight.some(c=>c.content===tableBody),'fitting table is not split when the previous chunk is full');

 const pipe=[
  'Artikel | Menge | Preis',
  '---------|-------|------',
  'Tomaten | 2 kg  | 12,00',
  'Gurken  | 1 kg  |  3,50',
  'Brot    | 3 St  |  6,00',
 ].join('\n');
 const pipePages=[{page:1,text:pipe}];
 const pipeChunks=chunkPages(pipePages,{maxChars:500,overlapChars:0});
 assert.equal(pipeChunks.length,1);
 assert.equal(pipeChunks[0].content,pipe);
 checkExact(pipePages,pipeChunks);

 // Oversized table: still whole lines, never a cut mid-row.
 const many=Array.from({length:40},(_,i)=>`Artikel ${i+1} Tomaten lose 1 kg 2,${String(i%100).padStart(2,'0')} EUR`);
 const bigPages=[{page:1,text:many.join('\n')}];
 const big=chunkPages(bigPages,{maxChars:120,overlapChars:0});
 assert.ok(big.length>1,'oversized table yields several chunks');
 for(const c of big)for(const line of c.content.split('\n'))assert.ok(many.includes(line),'whole table line: '+line);
 checkExact(bigPages,big);
 assert.deepEqual(chunkPages(bigPages,{maxChars:120,overlapChars:0}),big,'deterministic with tables');
});
