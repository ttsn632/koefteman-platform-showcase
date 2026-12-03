// Inbound receipt mail (src/inbound.ts): MIME parsing with postal-mime, which attachments become documents, and the
// sender gates (allowlist plus Cloudflare's SPF/DKIM/DMARC verdict, only the topmost one of mx.cloudflare.net).
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const m=await load('inbound.ts');
const PDF=Buffer.from('%PDF-1.7 Rechnung').toString('base64');
const BIG_JPEG=Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0]),Buffer.alloc(9000,1)]).toString('base64');
const SMALL_PNG=Buffer.from([0x89,0x50,0x4e,0x47,0,0,0,0]).toString('base64');
export function mail({auth=['ARC-Authentication-Results: i=1; mx.cloudflare.net; dkim=pass header.d=example.de header.s=s1; dmarc=pass header.from=example.de; spf=pass smtp.mailfrom=bounce@example.de'],
 from='Inhaber <inhaber@example.de>',parts}={}){
 const b='BOUNDARY42';
 const body=(parts??[
  ['text/plain; charset=utf-8',null,'Siehe Anhang','7bit'],
  ['application/pdf; name="Rechnung =?utf-8?q?M=C3=A4rz?=.pdf"','attachment; filename="Rechnung März.pdf"',PDF,'base64'],
  ['image/png','inline; filename="logo.png"',SMALL_PNG,'base64',' <logo@x>'],
  ['image/jpeg','attachment; filename="beleg.jpg"',BIG_JPEG,'base64'],
 ]).map(([type,disp,content,enc,cid])=>`--${b}\r\nContent-Type: ${type}\r\n${disp?`Content-Disposition: ${disp}\r\n`:''}${cid?`Content-ID:${cid}\r\n`:''}Content-Transfer-Encoding: ${enc}\r\n\r\n${content}\r\n`).join('');
 return new TextEncoder().encode([...auth,`From: ${from}`,'To: koefteman-0123456789ab@belege.example','Subject: Fwd: Rechnung\r\n Oktober',
  'Message-ID: <abc@example.de>',`Content-Type: multipart/mixed; boundary="${b}"`,'MIME-Version: 1.0','',body+`--${b}--\r\n`].join('\r\n'));
}

test('parse: message id, subject, From, Cloudflare verdict; PDFs and real photos, not inline logos or tiny images',async()=>{
 const parsed=await m.parseInboundMail(mail());
 assert.equal(parsed.messageId,'<abc@example.de>');
 assert.equal(parsed.subject,'Fwd: Rechnung Oktober');
 assert.equal(parsed.headerFrom,'inhaber@example.de');
 assert.deepEqual(parsed.authentication,{dmarc:'pass',spf:'pass',spfDomain:'example.de',dkimDomains:['example.de'],headerFromDomain:'example.de'});
 assert.deepEqual(parsed.attachments.map(a=>[a.filename,a.mimeType,a.content.length]),[['Rechnung März.pdf','application/pdf',17],['beleg.jpg','image/jpeg',9004]]);
 assert.ok(parsed.attachments[0].content instanceof Uint8Array);
});

test('an image without a declared type (an Outlook attachment without MIME tag) is judged by its bytes: inline or tiny ones are dropped',async()=>{
 const PNG=n=>Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),Buffer.alloc(n,1)]).toString('base64');
 const parsed=await m.parseInboundMail(mail({parts:[
  ['application/octet-stream','inline; filename="image001.png"',PNG(9000),'base64'],
  ['application/octet-stream','attachment; filename="pixel"',PNG(10),'base64'],
  ['application/octet-stream','attachment; filename="scan"',PNG(9000),'base64'],
  ['application/octet-stream','attachment; filename="Rechnung.pdf"',PDF,'base64'],
 ]}));
 assert.deepEqual(parsed.attachments.map(a=>a.filename),['scan','Rechnung.pdf']);
});

test('at most 10 attachments per mail',async()=>{
 const parts=Array.from({length:14},(_,i)=>['application/pdf',`attachment; filename="r${i}.pdf"`,PDF,'base64']);
 assert.equal((await m.parseInboundMail(mail({parts}))).attachments.length,m.MAX_ATTACHMENTS_PER_MAIL);
});

test('only the topmost verdict of mx.cloudflare.net counts; a forged one below it or from another server is ignored',()=>{
 const h=(key,value)=>({key,value});
 const real=h('arc-authentication-results','i=1; mx.cloudflare.net; dkim=none; dmarc=fail header.from=example.de; spf=softfail smtp.mailfrom=evil.example');
 const forged=h('authentication-results','mx.cloudflare.net; dkim=pass header.d=example.de; dmarc=pass header.from=example.de; spf=pass smtp.mailfrom=example.de');
 assert.equal(m.cloudflareAuthResults([real,forged]).dmarc,'fail');
 assert.equal(m.cloudflareAuthResults([h('authentication-results','mail.evil.example; dmarc=pass header.from=example.de')]),null);
 assert.equal(m.cloudflareAuthResults([]),null);
});

test('sender gate: allowed address or @domain and an authenticated, aligned domain',()=>{
 const pass={dmarc:'pass',spf:'pass',spfDomain:'example.de',dkimDomains:['example.de'],headerFromDomain:'example.de'};
 const ok=(over={})=>m.authorizeSender({envelopeFrom:'bounce@example.de',headerFrom:'inhaber@example.de',authentication:pass,senders:['inhaber@example.de'],...over});
 assert.deepEqual(ok(),{ok:true,sender:'inhaber@example.de'});
 assert.deepEqual(ok({senders:['@example.de']}).ok,true);
 assert.deepEqual(ok({senders:['@other.de','chef@example.de']}),{ok:false,reason:'sender_not_allowed'});
 assert.deepEqual(ok({authentication:null}),{ok:false,reason:'not_authenticated'});
 assert.deepEqual(ok({authentication:{dmarc:'fail',spf:'fail',spfDomain:'evil.example',dkimDomains:['evil.example'],headerFromDomain:'example.de'}}),
  {ok:false,reason:'not_authenticated'});
 // SPF of a subdomain does not vouch for the parent domain; DKIM of the parent covers a subdomain address.
 assert.equal(ok({authentication:{dmarc:null,spf:'pass',spfDomain:'mail.example.de',dkimDomains:[],headerFromDomain:null}}).ok,false);
 assert.equal(ok({headerFrom:'a@shop.example.de',senders:['@shop.example.de'],authentication:{dmarc:null,spf:null,spfDomain:null,dkimDomains:['example.de'],headerFromDomain:null}}).ok,true);
 // A forwarding service keeps the supplier in From, the owner in the envelope: the owner's SPF counts.
 assert.deepEqual(m.authorizeSender({envelopeFrom:'inhaber@example.de',headerFrom:'rechnung@lieferant.example',senders:['inhaber@example.de'],
  authentication:{dmarc:'pass',spf:'pass',spfDomain:'example.de',dkimDomains:['lieferant.example'],headerFromDomain:'lieferant.example'}}),{ok:true,sender:'inhaber@example.de'});
 for(const reason of ['not_configured','unknown_address','disabled','sender_not_allowed','not_authenticated','no_documents','daily_limit'])assert.ok(m.INBOUND_REJECTIONS[reason]);
});

// The mail itself (docs/BELEGE.md "E-Mails"): text (plain, else HTML as text), sender name and date are kept; a mail
// attached to it (Outlook .msg or .eml) is opened, its attachments count as the mail's own and its text follows.
import {readFileSync} from 'node:fs';
const fixture=name=>new Uint8Array(readFileSync(new URL(`./fixtures/${name}`,import.meta.url)));
const b64=bytes=>Buffer.from(bytes).toString('base64').replace(/.{76}/g,'$&\r\n');

test('the mail\'s text, sender name and date are kept (supplier sample: text and HTML, quoted-printable, umlauts)',async()=>{
 const parsed=await m.parseInboundMail(fixture('mail-lieferant.eml'));
 assert.deepEqual([parsed.messageId,parsed.subject,parsed.headerFrom,parsed.fromName,parsed.date],
  ['<synthetic-20261029-0914@sahin-frisch.example>','Rechnung RE-2026-10457 – Lieferung vom 28.10.2026','buchhaltung@sahin-frisch.example','Dilek Ünal','2026-10-29T08:14:00.000Z']);
 assert.match(parsed.text,/^Sehr geehrter Herr Mustermann,\n\nanbei erhalten Sie unsere Rechnung RE-2026-10457 über 643,09 € für die Lieferung vom 28\.10\.2026\./);
 assert.match(parsed.text,/IBAN DE91 1000 0000 0123 4567 89/);
 assert.match(parsed.text,/Großhandel Şahin Frischfleisch GmbH\nTel\. 0231 778 23-40$/);
 assert.deepEqual(parsed.attachments.map(a=>[a.filename,a.mimeType]),[['05_rechnung_lieferant.pdf','application/pdf']]);
 assert.equal((await m.parseInboundMail(mail())).text,'Siehe Anhang');
 const htmlOnly=await m.parseInboundMail(mail({parts:[['text/html; charset=utf-8',null,'<p>Hallo&nbsp;Chef,</p><p>anbei <b>die</b> Rechnung.</p><style>p{}</style>','7bit'],
  ['application/pdf','attachment; filename="r.pdf"',PDF,'base64']]}));
 assert.equal(htmlOnly.text,'Hallo Chef,\n\nanbei die Rechnung.');
 const bad=await m.parseInboundMail(new TextEncoder().encode('From: a@example.de\r\nDate: kein Datum\r\nSubject: x\r\n\r\n'));
 assert.deepEqual([bad.date,bad.text,bad.attachments],[null,null,[]]);
});

test('an Outlook mail attached to the mail: its attachments become the mail\'s (no inline logo), its text follows the mail\'s',async()=>{
 const parsed=await m.parseInboundMail(mail({parts:[['text/plain; charset=utf-8',null,'Weitergeleitet, siehe Anlage','7bit'],
  ['application/vnd.ms-outlook','attachment; filename="WG Lieferschein.msg"',b64(fixture('mail-weitergeleitet.msg')),'base64'],
  ['application/vnd.ms-outlook','attachment; filename="Steuer.msg"',b64(fixture('mail-steuerbuero.msg')),'base64'],
  ['application/msword','attachment; filename="alt.doc"',b64(fixture('kein-mail.doc')),'base64']]}));
 assert.deepEqual(parsed.attachments.map(a=>a.filename),['lieferschein.jpg','Rechnung 4711.pdf','07_anlage_checkliste.pdf','alt.doc']);
 const parts=parsed.text.split('---------- Angehängte E-Mail ----------');
 assert.equal(parts.length,4,parsed.text);
 assert.equal(parts[0].trim(),'Weitergeleitet, siehe Anlage');
 assert.match(parts[1],/Von: Lager Ost <lager@grossmarkt\.example>\nDatum: 28\.10\.2026, 08:30\nBetreff: WG: Lieferschein Großmarkt\n\nGuten Tag,/);
 assert.match(parts[2],/Betreff: Rechnung 4711\n\nDie Rechnung im Anhang\./);
 assert.match(parts[3],/Von: Katrin Weiß <k\.weiss@weiss-kuehn\.example>[\s\S]*Zahllast beträgt voraussichtlich 2\.318,40 €/);
 // The mail's own identity stays; the attached mails' subjects are there for the sensitive-letter rule.
 assert.deepEqual([parsed.messageId,parsed.headerFrom],['<abc@example.de>','inhaber@example.de']);
 assert.deepEqual(parsed.attachedSubjects,['WG: Lieferschein Großmarkt','Rechnung 4711','Fehlende Unterlagen USt-VA 09/2026 – Gaststätte Zur Güldenen Pfanne']);
 assert.deepEqual((await m.parseInboundMail(mail())).attachedSubjects,[]);
});

test('an .eml attached as a file is opened too; the attachment limit counts after opening',async()=>{
 const parsed=await m.parseInboundMail(mail({parts:[['text/plain',null,'Siehe Anlage','7bit'],
  ['message/rfc822','attachment; filename="Rechnung.eml"',b64(fixture('mail-lieferant.eml')),'base64']]}));
 assert.deepEqual(parsed.attachments.map(a=>a.filename),['05_rechnung_lieferant.pdf']);
 assert.match(parsed.text,/^Siehe Anlage\n\n---------- Angehängte E-Mail ----------\nVon: Dilek Ünal <buchhaltung@sahin-frisch\.example>/);
 const many=await m.parseInboundMail(mail({parts:Array.from({length:6},(_,i)=>['application/vnd.ms-outlook',`attachment; filename="m${i}.msg"`,b64(fixture('mail-weitergeleitet.msg')),'base64'])}));
 assert.equal(many.attachments.length,m.MAX_ATTACHMENTS_PER_MAIL);
});

test('upload of an Outlook file: same filter, attached mails opened; another Compound File is no mail',async()=>{
 const c=await m.readUploadedMsg(fixture('mail-weitergeleitet.msg'));
 assert.deepEqual([c.messageId,c.subject,c.fromAddress],['<nested-1@grossmarkt.example>','WG: Lieferschein Großmarkt','lager@grossmarkt.example']);
 assert.deepEqual(c.attachments.map(a=>a.filename),['lieferschein.jpg','Rechnung 4711.pdf']);
 assert.match(c.text,/^Guten Tag,[\s\S]*Angehängte E-Mail[\s\S]*Die Rechnung im Anhang\./);
 assert.deepEqual(c.attachedSubjects,['Rechnung 4711']);
 await assert.rejects(m.readUploadedMsg(fixture('kein-mail.doc')),e=>e.code==='not_msg');
});
