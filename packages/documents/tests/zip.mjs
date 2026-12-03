// Test helper: a minimal ZIP in memory (stored or deflated entries; CRC 0, the readers under test do not check it) and
// a Word file (.docx) around a word/document.xml. Used by tests/docx.test.mjs and the admin Worker's menu import test.
import {deflateRawSync} from 'node:zlib';

const enc=new TextEncoder();
const u16=n=>[n&255,(n>>8)&255];
const u32=n=>[n&255,(n>>8)&255,(n>>16)&255,(n>>>24)&255];
// A minimal ZIP: entries {name, data, method (0 stored, 8 deflate), flags}; CRC is not checked by the reader (0).
export function zip(entries){
 const local=[],central=[];let offset=0;
 for(const e of entries){
  const raw=typeof e.data==='string'?enc.encode(e.data):e.data;
  const method=e.method??8;
  const body=method===8?new Uint8Array(deflateRawSync(raw)):raw;
  const name=enc.encode(e.name);
  const head=[...u32(0x04034b50),...u16(20),...u16(e.flags??0),...u16(method),...u16(0),...u16(0),...u32(0),...u32(body.length),...u32(e.size??raw.length),...u16(name.length),...u16(0)];
  local.push(new Uint8Array(head),name,body);
  central.push(new Uint8Array([...u32(0x02014b50),...u16(20),...u16(20),...u16(e.flags??0),...u16(method),...u16(0),...u16(0),...u32(0),...u32(body.length),
   ...u32(e.size??raw.length),...u16(name.length),...u16(0),...u16(0),...u16(0),...u16(0),...u32(0),...u32(offset)]),name);
  offset+=head.length+name.length+body.length;
 }
 const cdSize=central.reduce((n,c)=>n+c.length,0);
 const end=new Uint8Array([...u32(0x06054b50),...u16(0),...u16(0),...u16(entries.length),...u16(entries.length),...u32(cdSize),...u32(offset),...u16(0)]);
 const parts=[...local,...central,end];
 const out=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let o=0;for(const p of parts){out.set(p,o);o+=p.length}
 return out;
}
// A .docx: content types, the main part (extra: method, flags, size of that entry) and a styles part.
export const wordFile=(xml,extra={})=>zip([{name:'[Content_Types].xml',data:'<Types/>'},{name:'word/document.xml',data:xml,...extra},{name:'word/styles.xml',data:'<w:styles/>'}]);
// word/document.xml with one paragraph per line.
export const documentXml=lines=>`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${
 lines.map(l=>`<w:p><w:r><w:t xml:space="preserve">${l.replace(/&/g,'&amp;').replace(/</g,'&lt;')}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`;
