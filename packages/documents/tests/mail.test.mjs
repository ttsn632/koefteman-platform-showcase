// The mail to the receipt address (src/mail.ts): subject and text, Resend request with the original attached and the
// idempotency key, and how Resend's answers map to outcomes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const m=await load('mail.ts');
const DOC={id:'d1',fileName:'Rechnung.pdf',supplierName:'Metro AG',invoiceNumber:'R-1',documentDate:'2026-10-01',totalCents:11900,currency:'EUR'};

test('subject and text name supplier, number, date and amount; without fields the file name',()=>{
 const t=m.documentMailText(DOC,'Köfteman\r\nBcc: x@evil.example');
 assert.equal(t.subject,'Beleg: Metro AG, Nr. R-1, 01.10.2026, 119,00 €');
 assert.match(t.text,/^Beleg von Köfteman Bcc: x@evil\.example, im Admin geprüft und freigegeben\./);
 assert.equal(m.documentMailText({...DOC,supplierName:null,invoiceNumber:null,documentDate:null,totalCents:null},'K').subject,'Beleg: Rechnung.pdf');
});

test('Resend request: one recipient, the original as attachment, idempotency key; outcomes by status',async()=>{
 const calls=[];
 const send=(status,headers={},body={id:'re_1'})=>m.sendDocumentMail({fetch:async(url,init)=>{calls.push({url,init});return new Response(JSON.stringify(body),{status,headers})},
  apiKey:'re_key',from:'"Köfteman" <belege@koefteman.example>',to:'abc@lexware.example',replyTo:'chef@example.de',subject:'S',text:'T',fileName:'R.pdf',
  mimeType:'application/pdf',bytes:new TextEncoder().encode('%PDF-1'),idempotencyKey:'accounting-document/d1/1'});
 assert.deepEqual(await send(200),{ok:true,id:'re_1'});
 const {url,init}=calls[0];
 assert.equal(url,'https://api.resend.com/emails');
 assert.equal(init.headers['idempotency-key'],'accounting-document/d1/1');
 const body=JSON.parse(init.body);
 assert.deepEqual(body.to,['abc@lexware.example']);
 assert.equal(body.reply_to,'chef@example.de');
 assert.deepEqual(body.attachments,[{filename:'R.pdf',content:Buffer.from('%PDF-1').toString('base64'),content_type:'application/pdf'}]);
 assert.deepEqual(await send(429,{'retry-after':'5'},{name:'rate_limit_exceeded'}),{ok:false,failure:{kind:'rate_limited',retryAfterSeconds:5,code:'resend_429_rate_limit_exceeded'}});
 assert.deepEqual(await send(422,{},{name:'validation_error',message:'Invalid `to` field: abc@lexware.example'}),{ok:false,failure:{kind:'rejected',code:'resend_422_validation_error'}});
 assert.equal((await send(401)).failure.kind,'unavailable');
 assert.equal((await send(503)).failure.kind,'temporary');
 assert.equal((await send(409)).failure.kind,'temporary');
 const unreachable=await m.sendDocumentMail({fetch:async()=>{throw new TypeError('down')},apiKey:'k',from:'f',to:'t',subject:'s',text:'t',fileName:'f',mimeType:'application/pdf',bytes:new Uint8Array(1),idempotencyKey:'k'});
 assert.deepEqual(unreachable,{ok:false,failure:{kind:'temporary',code:'resend_unreachable'}});
 for(const kind of ['rejected','temporary','rate_limited','unavailable'])assert.ok(m.MAIL_FAILURE_MESSAGES[kind]);
});
