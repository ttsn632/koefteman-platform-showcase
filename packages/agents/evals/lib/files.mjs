// Synthetic attachments of the eval catalogue, built from plain-text fixtures at run time (no opaque binaries in the
// repo for these): a text PDF (one or more pages, Helvetica, WinAnsi) and a Word file (.docx: a ZIP with
// word/document.xml, deflated). Photos are committed PNGs rendered from their text fixture (fixtures/render-photos.mjs).
import {readFileSync} from 'node:fs';
import {crc32,deflateRawSync} from 'node:zlib';
import {EVALS} from './tenant.mjs';

export const fixture=name=>readFileSync(new URL(`fixtures/${name}`,EVALS));
export const fixtureText=name=>fixture(name).toString('utf8');

// WinAnsi (cp1252) bytes of the characters a German menu uses; anything else becomes '?'.
const WIN={'€':0x80,'–':0x96,'—':0x97,'„':0x84,'“':0x93,'”':0x94,'‚':0x82,'‘':0x91,'’':0x92,'…':0x85,'•':0x95};
function winAnsi(s){
 return [...s].map(ch=>{const c=ch.codePointAt(0);if(WIN[ch])return WIN[ch];return c<256?c:0x3f});
}
const pdfString=s=>'('+winAnsi(s).map(b=>b===0x28||b===0x29||b===0x5c?'\\'+String.fromCharCode(b):b<32||b>126?'\\'+b.toString(8).padStart(3,'0'):String.fromCharCode(b)).join('')+')';

// A text PDF of the lines (A4, 46 lines a page). Only ASCII bytes in the file (octal escapes), so offsets are exact.
export function textPdf(text){
 const lines=text.replace(/\r/g,'').split('\n');
 const pages=[];for(let i=0;i<lines.length;i+=46)pages.push(lines.slice(i,i+46));
 const objects=[];
 const add=body=>{objects.push(body);return objects.length};
 const catalog=add(null),pagesId=add(null),font=add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
 const kids=[];
 for(const page of pages){
  const ops=['BT','/F1 12 Tf','14 TL','56 790 Td',...page.map((l,i)=>`${i?'T* ':''}${pdfString(l)} Tj`),'ET'].join('\n');
  const content=add(`<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`);
  kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`));
 }
 objects[catalog-1]=`<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
 objects[pagesId-1]=`<< /Type /Pages /Kids [${kids.map(k=>`${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
 let out='%PDF-1.4\n';const offsets=[];
 objects.forEach((o,i)=>{offsets.push(out.length);out+=`${i+1} 0 obj\n${o}\nendobj\n`});
 const xref=out.length;
 out+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n${offsets.map(o=>`${String(o).padStart(10,'0')} 00000 n \n`).join('')}`;
 out+=`trailer\n<< /Size ${objects.length+1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
 return Buffer.from(out,'latin1');
}

const xml=s=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
// A Word file of the lines: one paragraph per line; consecutive lines with tabs ("Produkt\tPreis") become a Word table,
// one row per line, as a menu with columns is usually written in Word.
export function textDocx(text){
 const para=line=>`<w:p><w:r><w:t xml:space="preserve">${xml(line)}</w:t></w:r></w:p>`;
 const row=line=>`<w:tr>${line.split('\t').map(cell=>`<w:tc><w:p><w:r><w:t xml:space="preserve">${xml(cell)}</w:t></w:r></w:p></w:tc>`).join('')}</w:tr>`;
 const blocks=[];
 for(const line of text.replace(/\r/g,'').split('\n')){
  const last=blocks.at(-1);
  if(line.includes('\t')){if(Array.isArray(last))last.push(line);else blocks.push([line])}
  else blocks.push(line);
 }
 const paragraphs=blocks.map(b=>Array.isArray(b)?`<w:tbl>${b.map(row).join('')}</w:tbl>`:para(b)).join('');
 const files={
  '[Content_Types].xml':'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  '_rels/.rels':'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  'word/document.xml':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}</w:body></w:document>`,
 };
 return zip(files);
}

// A ZIP of the files (deflate), enough for a .docx.
export function zip(files){
 const locals=[],centrals=[];let offset=0;
 for(const [name,content] of Object.entries(files)){
  const data=Buffer.from(content,'utf8'),packed=deflateRawSync(data),nameBytes=Buffer.from(name,'utf8'),crc=crc32(data);
  const local=Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(0x0800,6);local.writeUInt16LE(8,8);
  local.writeUInt32LE(crc,14);local.writeUInt32LE(packed.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(nameBytes.length,26);
  const central=Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);central.writeUInt16LE(0x0800,8);central.writeUInt16LE(8,10);
  central.writeUInt32LE(crc,16);central.writeUInt32LE(packed.length,20);central.writeUInt32LE(data.length,24);central.writeUInt16LE(nameBytes.length,28);
  central.writeUInt32LE(offset,42);
  locals.push(local,nameBytes,packed);centrals.push(central,nameBytes);
  offset+=30+nameBytes.length+packed.length;
 }
 const dir=Buffer.concat(centrals),end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(Object.keys(files).length,8);end.writeUInt16LE(Object.keys(files).length,10);
 end.writeUInt32LE(dir.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...locals,dir,end]);
}

// A case's attachment as the model gets it (model.ts AgentAttachment): {png|jpeg: file} or {pdfText: file}.
export function attachment(spec){
 if(spec.png)return {kind:'image',mediaType:'image/png',data:fixture(spec.png).toString('base64')};
 if(spec.jpeg)return {kind:'image',mediaType:'image/jpeg',data:fixture(spec.jpeg).toString('base64')};
 if(spec.pdfText)return {kind:'pdf',data:textPdf(fixtureText(spec.pdfText)).toString('base64')};
 throw new Error(`unknown attachment ${JSON.stringify(spec)}`);
}
// The text the person "wrote" for an attachment (what every price and description must come from).
export function attachmentText(spec){
 const name=spec.png??spec.jpeg;
 if(name)return fixtureText(spec.truth??name.replace(/\.(png|jpe?g)$/,'.txt'));
 return fixtureText(spec.pdfText??spec.docxText);
}
