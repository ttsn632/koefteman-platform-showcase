// Which files become an original (src/files.ts): decided by the bytes, never by the declared type or name.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const f=await load('files.ts');
const bytes=(...parts)=>new Uint8Array(parts.flatMap(p=>typeof p==='string'?[...Buffer.from(p,'latin1')]:p));
const UBL='<?xml version="1.0" encoding="UTF-8"?>\n<ubl:Invoice xmlns:ubl="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"><cbc:ID>1</cbc:ID></ubl:Invoice>';

test('types by magic bytes: PDF, JPEG, PNG, WebP, e-invoice XML',()=>{
 assert.deepEqual(f.sniffDocument(bytes('%PDF-1.7\n1 0 obj <<>> endobj')),{ok:true,mimeType:'application/pdf',extension:'pdf'});
 assert.equal(f.sniffDocument(bytes('\r\n  %PDF-1.4 junk first')).mimeType,'application/pdf');
 assert.equal(f.sniffDocument(bytes([0xff,0xd8,0xff,0xe0],'JFIF')).mimeType,'image/jpeg');
 assert.equal(f.sniffDocument(bytes([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a],'IHDR')).mimeType,'image/png');
 assert.equal(f.sniffDocument(bytes('RIFF',[0,0,0,0],'WEBPVP8 ')).mimeType,'image/webp');
 assert.equal(f.sniffDocument(new TextEncoder().encode('﻿'+UBL)).mimeType,'application/xml');
 assert.equal(f.sniffDocument(bytes('<rsm:CrossIndustryInvoice xmlns:rsm="x"></rsm:CrossIndustryInvoice>')).mimeType,'application/xml');
 assert.equal(f.sniffDocument(bytes('<!-- c --><CreditNote></CreditNote>')).mimeType,'application/xml');
});

test('refusals: empty, too large, unknown, HTML, SVG, HEIC, active PDF, XML that is no invoice or has a DOCTYPE',()=>{
 assert.deepEqual(f.sniffDocument(new Uint8Array()),{ok:false,refusal:'empty'});
 assert.equal(f.sniffDocument(new Uint8Array(f.MAX_DOCUMENT_BYTES+1)).refusal,'too_large');
 assert.equal(f.sniffDocument(bytes('MZ\x90\x00 executable')).refusal,'unsupported_type');
 assert.equal(f.sniffDocument(bytes('<html><script>alert(1)</script></html>')).refusal,'xml_not_invoice');
 assert.equal(f.sniffDocument(bytes('<svg xmlns="http://www.w3.org/2000/svg" onload="x()"/>')).refusal,'xml_not_invoice');
 assert.equal(f.sniffDocument(bytes([0,0,0,0x18],'ftypheic',[0,0,0,0])).refusal,'heic');
 assert.equal(f.sniffDocument(bytes('%PDF-1.7\n<< /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >>')).refusal,'pdf_active_content');
 assert.equal(f.sniffDocument(bytes('%PDF-1.7\n<< /S /Launch /F (cmd.exe) >>')).refusal,'pdf_active_content');
 assert.equal(f.sniffDocument(bytes('%PDF-1.7\n<< /BaseFont /JSans >>')).mimeType,'application/pdf');
 assert.equal(f.sniffDocument(bytes('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaa">]><Invoice>&a;</Invoice>')).refusal,'xml_doctype');
 for(const refusal of Object.keys(f.FILE_REFUSALS))assert.ok(f.FILE_REFUSALS[refusal].length>10,refusal);
});

test('file names: no control characters or paths, at most 200 characters, the real extension',()=>{
 assert.equal(f.safeFileName('Rechnung März.PDF','pdf'),'Rechnung März.pdf');
 assert.equal(f.safeFileName('../../etc/passwd','pdf'),'.._.._etc_passwd.pdf');
 assert.equal(f.safeFileName('a\u0000b\r\nc.exe','jpg'),'a_b_c.jpg');
 assert.equal(f.safeFileName('','pdf'),'Beleg.pdf');
 assert.equal(f.safeFileName(null,'xml'),'Beleg.xml');
 assert.equal(f.safeFileName('x'.repeat(500)+'.pdf','pdf').length,194);
});

test('sha256 and base64',async()=>{
 assert.equal(await f.sha256Hex(new TextEncoder().encode('abc')),'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
 const big=new Uint8Array(100000).map((_,i)=>i%251);
 assert.equal(f.toBase64(big),Buffer.from(big).toString('base64'));
});

test('a scanned PDF is not refused for "/JS" bytes inside its page images; actions outside image data still are',()=>{
 // A scan: one page whose JPEG data happens to contain "/JS " and "/Launch".
 const jpeg='\xff\xd8\xff\xe0 random /JS (x) /Launch bytes \xff\xd9';
 const scan=(dict,data=jpeg,after='')=>bytes(`%PDF-1.4\n3 0 obj\n${dict}\nstream\n${data}\nendstream\nendobj\n${after}%%EOF\n`);
 assert.equal(f.sniffDocument(scan(`<< /Type /XObject /Subtype /Image /Width 10 /Height 10 /Filter /DCTDecode /Length ${jpeg.length} >>`)).ok,true);
 // Not an image, a length that does not end at "endstream", an indirect length, or an action after the image: refused.
 assert.equal(f.sniffDocument(scan(`<< /Length ${jpeg.length} >>`)).refusal,'pdf_active_content');
 assert.equal(f.sniffDocument(scan(`<< /Subtype /Image /Length 5 >>`)).refusal,'pdf_active_content');
 assert.equal(f.sniffDocument(scan(`<< /Subtype /Image /Length 4 0 R >>`)).refusal,'pdf_active_content');
 assert.equal(f.sniffDocument(scan(`<< /Subtype /Image /Length ${jpeg.length} >>`,jpeg,'5 0 obj\n<< /S /JavaScript /JS (app.alert(1)) >>\nendobj\n')).refusal,'pdf_active_content');
 // An image stream whose length hides an action behind a fake "endstream" is not skipped past the real data.
 const hidden='abc\nendstream\nendobj\n6 0 obj << /S /JavaScript /JS (x) >>';
 assert.equal(f.sniffDocument(scan(`<< /Subtype /Image /Length 3 >>`,hidden)).refusal,'pdf_active_content');
});
