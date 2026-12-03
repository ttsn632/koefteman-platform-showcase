// Outlook .msg reader (src/msg.ts) and the mail record built from it (src/message.ts): subject, sender, date,
// Message-ID, the body (plain, else HTML as text) and the attachments, also of an attached mail; anything that is no
// Outlook message or is damaged ends in MsgError, never in a hang or a huge allocation. Synthetic fixtures only
// (tests/fixtures/README.md). The code under test runs without Node Buffer (it runs in the Worker).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {load} from './load.mjs';

const msg=await load('msg.ts');
const message=await load('message.ts');
const fixture=name=>new Uint8Array(readFileSync(new URL(`./fixtures/${name}`,import.meta.url)));
const ascii=bytes=>new TextDecoder('latin1').decode(bytes.subarray(0,8));

test('the tax office sample: Unicode properties, plain body, send time, PDF attachment from the mini stream',()=>{
 const m=msg.parseMsg(fixture('mail-steuerbuero.msg'));
 assert.equal(m.subject,'Fehlende Unterlagen USt-VA 09/2026 – Gaststätte Zur Güldenen Pfanne');
 assert.deepEqual([m.fromName,m.fromAddress,m.date,m.messageId],['Katrin Weiß','k.weiss@weiss-kuehn.example','2026-10-30T13:05:00.000Z',null]);
 assert.match(m.text,/^Hallo Herr Mustermann,\r\n\r\nfür die Umsatzsteuer-Voranmeldung September/);
 assert.match(m.text,/2\.318,40 €/);
 assert.deepEqual(m.attachments.map(a=>[a.filename,a.mimeType,a.content.length,a.inline,ascii(a.content)]),[['07_anlage_checkliste.pdf','application/pdf',2062,false,'%PDF-1.4']]);
 assert.deepEqual(m.messages,[]);
});

test('8-bit properties in code page 1252, HTML-only body, large and hidden attachments, an attached Outlook message',()=>{
 const m=msg.parseMsg(fixture('mail-weitergeleitet.msg'));
 assert.equal(m.subject,'WG: Lieferschein Großmarkt');
 // The Exchange address (/O=...) is skipped for the SMTP one.
 assert.deepEqual([m.fromName,m.fromAddress,m.messageId,m.date,m.text],['Lager Ost','Lager@Grossmarkt.example','<nested-1@grossmarkt.example>','2026-10-28T07:30:00.000Z',null]);
 assert.match(m.html,/Grüße aus dem Lager/);
 assert.deepEqual(m.attachments.map(a=>[a.filename,a.mimeType,a.content.length,a.inline]),[['lieferschein.jpg','image/jpeg',9004,false],['logo.png','image/png',9008,true]]);
 assert.equal(m.attachments[0].content[0],0xff);
 assert.equal(m.messages.length,1);
 const inner=m.messages[0];
 assert.deepEqual([inner.subject,inner.fromAddress,inner.date,inner.text],['Rechnung 4711','rechnung@lieferant.example','2026-10-27T10:00:00.000Z','Die Rechnung im Anhang.\r\nMit freundlichen Grüßen']);
 assert.deepEqual(inner.attachments.map(a=>[a.filename,ascii(a.content)]),[['Rechnung 4711.pdf','%PDF-1.4']]);
});

test('mail record: HTML body as clean text, the attached mail\'s attachments and text follow, address in lower case',()=>{
 const c=message.readMsgMail(fixture('mail-weitergeleitet.msg'));
 assert.deepEqual([c.messageId,c.subject,c.fromAddress,c.fromName,c.date],['<nested-1@grossmarkt.example>','WG: Lieferschein Großmarkt','lager@grossmarkt.example','Lager Ost','2026-10-28T07:30:00.000Z']);
 assert.deepEqual(c.attachments.map(a=>a.filename),['lieferschein.jpg','logo.png','Rechnung 4711.pdf']);
 const [own,attached]=c.text.split('---------- Angehängte E-Mail ----------');
 assert.equal(own.trim(),'Guten Tag,\n\nanbei der Lieferschein & die Rechnung für März.\nGrüße aus dem Lager\n\n- Tomaten\n- Zwiebeln');
 assert.doesNotMatch(own,/versteckt|alert|color|<|>/,'no markup, script, style or hidden text');
 assert.match(attached,/Von: Buchhaltung Lieferant <rechnung@lieferant\.example>\nDatum: 27\.10\.2026, 11:00\nBetreff: Rechnung 4711\n\nDie Rechnung im Anhang\.\nMit freundlichen Grüßen$/);
});

test('no Outlook message: other files, other Compound Files (an old Word document), damaged files',()=>{
 assert.equal(msg.isCompoundFile(fixture('kein-mail.doc')),true);
 const code=bytes=>{try{msg.parseMsg(bytes);return 'parsed'}catch(e){assert.ok(e instanceof msg.MsgError,String(e));return e.code}};
 assert.equal(code(fixture('kein-mail.doc')),'not_msg');
 assert.equal(code(new TextEncoder().encode('%PDF-1.7')),'not_msg');
 assert.equal(code(fixture('mail-lieferant.eml')),'not_msg');
 const good=fixture('mail-steuerbuero.msg');
 // Cut short, a broken byte order mark, a sector size that does not exist, a FAT that points in a loop, garbage after the header.
 assert.equal(code(good.slice(0,1500)),'corrupt');
 const patched=(offset,bytes)=>{const b=good.slice();b.set(bytes,offset);return b};
 assert.equal(code(patched(0x1c,[0,0])),'corrupt');
 assert.equal(code(patched(0x1e,[13,0])),'corrupt');
 const fatSector=new DataView(good.buffer).getUint32(0x4c,true);
 const fatOffset=(fatSector+1)*512;
 const looped=good.slice();
 const view=new DataView(looped.buffer);
 for(let i=0;i<128;i++)view.setUint32(fatOffset+i*4,i,true);
 assert.equal(code(looped),'corrupt');
 const noise=good.slice();
 for(let i=512;i<noise.length;i++)noise[i]=(i*7919)&0xff;
 assert.ok(['corrupt','not_msg'].includes(code(noise)));
});

test('html to text: blocks, breaks, lists, tables, entities; scripts, styles, comments and hidden parts dropped',()=>{
 assert.equal(message.htmlToText('<p>A&nbsp;&amp;&#x20AC;&#8364;&euro;</p>\n<p>B<br/>C</p><!-- x --><table><tr><td>1</td><td>2</td></tr></table><script>x()</script>'),'A &€€€\n\nB\nC\n\n1\t2');
 assert.equal(message.htmlToText('<span style="display: none">pre</span>Hallo <b>Welt</b>'),'Hallo Welt');
 assert.equal(message.htmlToText('&unknown; &#0; &#xD800;'),'&unknown;');
 assert.equal(message.mailBodyText({text:'  \r\n ',html:'<p>aus HTML</p>'}),'aus HTML');
 assert.equal(message.mailBodyText({text:'Zeile 1\r\nZeile 2\u0007',html:'<p>nicht</p>'}),'Zeile 1\nZeile 2');
 assert.equal(message.mailBodyText({}),null);
 assert.equal(message.cleanText('x'.repeat(message.MAX_MAIL_TEXT_CHARS+10)).length,message.MAX_MAIL_TEXT_CHARS);
});

test('the reader works without Node Buffer (Cloudflare Worker without nodejs_compat)',async()=>{
 const inbound=await load('inbound.ts');
 const eml=fixture('mail-lieferant.eml'),steuer=fixture('mail-steuerbuero.msg'),forwarded=fixture('mail-weitergeleitet.msg');
 const expected=[msg.parseMsg(forwarded).subject,(await inbound.readUploadedMsg(steuer)).attachments.length,(await inbound.parseInboundMail(eml)).attachments.length];
 const saved=globalThis.Buffer;
 globalThis.Buffer=undefined;
 try{
  assert.deepEqual([msg.parseMsg(forwarded).subject,(await inbound.readUploadedMsg(steuer)).attachments.length,(await inbound.parseInboundMail(eml)).attachments.length],expected);
 }finally{
  globalThis.Buffer=saved;
 }
});
