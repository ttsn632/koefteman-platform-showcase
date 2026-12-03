// The text of a Word file (src/docx.ts) for Usta's menu import: a .docx (ZIP) built here in memory, the main part
// stored or deflated, read without any dependency; paragraphs, line breaks, tabs and table rows as lines, deleted
// tracked text left out; another ZIP, an encrypted or broken one and a part that inflates too far are refused, never
// a hang or a huge allocation. Synthetic data; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';
import {zip,wordFile} from './zip.mjs';

const docx=await load('docx.ts');
const enc=new TextEncoder();

const W='xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const para=(...runs)=>`<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="4000"/></w:tabs></w:pPr>${runs.join('')}</w:p>`;
const run=t=>`<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const cell=t=>`<w:tc><w:tcPr/><w:p>${run(t)}</w:p></w:tc>`;
const MENU_XML=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W}><w:body>
${para(run('Speisekarte – Einkaufspreise netto'))}
${para(run('KÖFTE IM BROT'))}
${para(run('Köfte im Brot'),'<w:r><w:tab/></w:r>',run('EK 2,00 €'))}
${para(run('Falafel'),run(' im Brot'),'<w:r><w:br/></w:r>',run('mit Salat &amp; Soße'))}
${para('<w:del><w:r><w:delText>Lahmacun 1,50</w:delText></w:r></w:del>')}
<w:tbl><w:tr>${cell('Ayran')}${cell('0,60')}</w:tr><w:tr>${cell('Cola 0,33 l')}${cell('0,55')}</w:tr></w:tbl>
${para(run('&#8364; &#x20AC; &lt;neu&gt;'))}
<w:sectPr/></w:body></w:document>`;
const word=(xml=MENU_XML,extra={})=>wordFile(xml,extra);

test('a menu as .docx: the text of every paragraph, runs joined, tabs, breaks and table rows as lines; deleted text left out',async()=>{
 const r=await docx.docxText(word());
 assert.equal(r.ok,true);
 assert.equal(r.text,['Speisekarte – Einkaufspreise netto','KÖFTE IM BROT','Köfte im Brot EK 2,00 €','Falafel im Brot','mit Salat & Soße','',
  'Ayran | 0,60','Cola 0,33 l | 0,55','€ € <neu>'].join('\n'));
 assert.ok(!r.text.includes('Lahmacun'));
});

test('stored (uncompressed) main part works the same',async()=>{
 const r=await docx.docxText(word(MENU_XML,{method:0}));
 assert.equal(r.ok,true);
 assert.match(r.text,/Köfte im Brot EK 2,00 €/);
});

test('refused: not a ZIP, a ZIP without word/document.xml, encrypted, unknown compression, broken, too large when inflated',async()=>{
 assert.deepEqual(await docx.docxText(enc.encode('%PDF-1.7')),{ok:false,refusal:'not_docx'});
 assert.deepEqual(await docx.docxText(zip([{name:'xl/workbook.xml',data:'<workbook/>'}])),{ok:false,refusal:'not_docx'});
 assert.deepEqual(await docx.docxText(word(MENU_XML,{flags:1})),{ok:false,refusal:'docx_unreadable'});
 assert.deepEqual(await docx.docxText(word(MENU_XML,{method:12})),{ok:false,refusal:'docx_unreadable'});
 const broken=word();
 assert.deepEqual(await docx.docxText(broken.subarray(0,broken.length-30)),{ok:false,refusal:'docx_unreadable'});
 // a deflated part whose header claims a small size but inflates past the limit stops there
 const bomb=`<w:document ${W}><w:body>${'<w:p/>'.repeat(Math.ceil(docx.MAX_DOCX_XML_BYTES/6)+10)}</w:body></w:document>`;
 assert.deepEqual(await docx.docxText(word(bomb,{size:100})),{ok:false,refusal:'docx_too_large'});
 assert.deepEqual(await docx.docxText(word(bomb)),{ok:false,refusal:'docx_too_large'});
 // corrupt deflate data in the main part
 const bad=zip([{name:'word/document.xml',data:MENU_XML}]);
 bad.fill(0xff,60,90);
 assert.deepEqual(await docx.docxText(bad),{ok:false,refusal:'docx_unreadable'});
});

test('isZip: only the local header signature',()=>{
 assert.equal(docx.isZip(word()),true);
 assert.equal(docx.isZip(new Uint8Array([0xd0,0xcf,0x11,0xe0])),false,'a legacy .doc (OLE) is no ZIP');
 assert.equal(docx.isZip(new Uint8Array([0x50,0x4b])),false);
});
