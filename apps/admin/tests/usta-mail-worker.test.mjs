// Usta liest und schreibt E-Mails in the admin Worker (src/ustaMailApi.ts, docs/USTA_MAIL.md):
// * inbound: the mail is forwarded unchanged FIRST, whatever happens to Usta's copy afterwards; no forward target →
//   bounce (never lost); a failed forward is thrown back (Cloudflare keeps the mail); off area → only forwarded;
//   newsletters and unauthenticated senders silent (no model, no event); a supplier invoice → Belege; any other mail →
//   read by the model pseudonymised (no address, no link) with event and reply draft; access data → no model;
// * Usta's draft from the chat (owners and admins, area on) and the compose route; nothing is sent by it;
// * sending only on the person's click (claim under the person's JWT, never source ai), with the business's sender,
//   In-Reply-To/References and the sent-log BCC; a refused send is recorded as failed.
// Mocked PostgREST, Anthropic API and Resend; synthetic mails; no network; no real mail is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',USER='11111111-0000-4000-8000-000000000001',JWT='user-jwt-mock';
const MAIL='3a000000-0000-4000-8000-000000000001',DRAFT='3d000000-0000-4000-8000-000000000001',DOC='3b000000-0000-4000-8000-000000000001';
const base={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 ASSETS:{fetch:()=>new Response('asset')},USTA_MAIL_FORWARD:'koefteman.example=inhaber@gmail.example',DOCUMENT_INBOUND_DOMAIN:'belege.koefteman.example'};
const withModel={...base,AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'test-key-placeholder'};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const message=content=>ok({id:'msg_1',type:'message',role:'assistant',model:'claude-haiku-5-5',content,stop_reason:content.some(b=>b.type==='tool_use')?'tool_use':'end_turn',
 usage:{input_tokens:900,output_tokens:60,cache_read_input_tokens:0,cache_creation_input_tokens:0}});
const PDF=new TextEncoder().encode('%PDF-1.7\nRechnung Le Patron Nr. 4711\n'+'x'.repeat(100));
const AUTH='ARC-Authentication-Results: i=1; mx.cloudflare.net; dkim=pass header.d=lepatron.example; dmarc=pass header.from=lepatron.example; spf=pass smtp.mailfrom=lepatron.example';
const ROUTE={tenantId:TENANT,enabled:true,businessName:'Köfteman',fromAddress:'info@koefteman.example',ownAddresses:['info@koefteman.example','@koefteman.example'],
 documents:true,documentSenders:['@metro.example']};

function rawMail({from='bestellung@lepatron.example',name='Le Patron',subject='Lieferung KW 49',text='Guten Tag, wann dürfen wir am Freitag liefern? Bitte kurz bestätigen.',
 headers=[],attachments=[],auth=AUTH,messageId='<m1@lepatron.example>'}={}){
 const b='B0UNDARY';
 const parts=attachments.map(([file,type,bytes])=>`--${b}\r\nContent-Type: ${type}\r\nContent-Disposition: attachment; filename="${file}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(bytes).toString('base64')}\r\n`).join('');
 return [auth,`From: ${name} <${from}>`,'To: info@koefteman.example',`Subject: ${subject}`,`Message-ID: ${messageId}`,'References: <earlier@lepatron.example>',...headers,
  `Content-Type: multipart/mixed; boundary="${b}"`,'',`--${b}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${text}\r\n${parts}--${b}--\r\n`].join('\r\n');
}

// One mocked world: PostgREST (rpc handlers by name), Storage, Anthropic, Resend.
function world({rpc={},anthropic,resend,role='owner'}={}){
 const calls=[],logs=[];
 const defaults={
  get_tenant_access_v1:()=>ok({tenantId:TENANT,userId:USER,role,tenantActive:true}),
  usta_mail_route_v1:()=>ok(ROUTE),
  record_usta_mail_v1:()=>ok({id:MAIL,duplicate:false}),
  kitchen_agent_budget_allows_v1:()=>ok({allowed:true,reason:null}),
  record_ai_usage_v1:()=>ok({recorded:true}),
  receive_accounting_document_v1:c=>ok({id:c.body.p_document_id,duplicateDelivery:false}),
  record_accounting_document_mail_v1:()=>ok({id:'m'}),
  kitchen_agent_access_v1:()=>ok({enabled:true,released:true,role}),
  usta_access_v1:()=>ok({role,areas:[{area:'orders',enabled:true,access:'propose'},{area:'mail',enabled:true,access:'propose'}]}),
  usta_mail_overview_v1:()=>ok({enabled:true,mails:[{id:MAIL,from:'bestellung@lepatron.example',fromName:'Le Patron',subject:'Lieferung KW 49',summary:'Le Patron fragt nach dem Liefertag.',receivedAt:'2026-12-02T09:00:00Z',silent:false}],drafts:[],log:[]}),
  usta_mail_text_v1:()=>ok({id:MAIL,from:'bestellung@lepatron.example',fromName:'Le Patron',subject:'Lieferung KW 49',analysis:'model',text:'Wann dürfen wir liefern?'}),
  save_usta_mail_draft_v1:c=>ok({id:DRAFT,mailId:c.body.p_mail_id,status:'draft',from:'info@koefteman.example',fromName:'Köfteman',to:c.body.p_to,cc:c.body.p_cc,
   subject:c.body.p_subject,body:c.body.p_body,attachments:[],inReplyTo:!!c.body.p_mail_id,source:c.body.p_source,sentCopyTo:'inhaber@gmail.example'}),
  claim_usta_mail_send_v1:()=>ok({id:DRAFT,status:'sending',from:'info@koefteman.example',fromName:'Köfteman',to:['bestellung@lepatron.example'],cc:[],
   bcc:'inhaber@gmail.example',subject:'Re: Lieferung KW 49',body:'Freitag passt.',attempt:1,inReplyTo:'<m1@lepatron.example>',
   references:'<earlier@lepatron.example> <m1@lepatron.example>',files:[{documentId:DOC,path:`${TENANT}/${DOC}.pdf`,fileName:'Rechnung.pdf',mimeType:'application/pdf'}],attachments:[]}),
  finish_usta_mail_send_v1:c=>ok({id:DRAFT,status:c.body.p_ok?'sent':'failed',from:'info@koefteman.example',to:['bestellung@lepatron.example'],cc:[],subject:'Re: Lieferung KW 49',
   attachments:[],errorCode:c.body.p_error_code}),
 };
 const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  const text=input instanceof Request?await input.text():init.body;
  let body=text;try{body=typeof text==='string'?JSON.parse(text):text}catch{}
  const call={url,host:url.host,path:url.pathname,body,headers:new Headers(init.headers??{}),auth:new Headers(init.headers??{}).get('authorization')};
  calls.push(call);
  const name=url.pathname.startsWith('/rest/v1/rpc/')?url.pathname.slice('/rest/v1/rpc/'.length):null;
  if(name){const h=rpc[name]??defaults[name];if(h)return h(call);}
  if(url.host==='supabase.mock'&&url.pathname.startsWith('/storage/v1/object/'))return init.method==='POST'?ok({Key:'x'}):new Response(PDF);
  if(url.host==='api.anthropic.com'&&anthropic)return anthropic(body);
  if(url.host==='api.resend.com'&&resend)return resend(call);
  throw new Error('unexpected request '+url);
 };
 console.log=console.warn=console.error=line=>logs.push(String(line));
 return {calls,logs,rpcs:n=>calls.filter(c=>c.path===`/rest/v1/rpc/${n}`).map(c=>c.body),restore(){globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error}};
}

// A Cloudflare ForwardableEmailMessage stand-in: records the forward and the order of events.
function inbound(raw,{to='info@koefteman.example',from='bestellung@lepatron.example',forward}={}){
 const bytes=new TextEncoder().encode(raw);
 const events=[];
 return {from,to,rawSize:bytes.length,raw:new Response(bytes).body,rejected:null,forwarded:[],events,
  setReject(reason){this.rejected=reason;events.push('reject')},
  async forward(rcpt){events.push('forward');if(forward)await forward(rcpt);this.forwarded.push(rcpt)}};
}

test('inbound: forwarded first, unchanged, to the configured address; with the area off nothing else happens',async()=>{
 const w=world({rpc:{usta_mail_route_v1:()=>ok({...ROUTE,enabled:false})}});
 try{
  const m=inbound(rawMail());
  await worker.email(m,base);
  assert.deepEqual(m.forwarded,['inhaber@gmail.example']);
  assert.equal(m.rejected,null);
  assert.deepEqual(w.calls.map(c=>c.path),['/rest/v1/rpc/usta_mail_route_v1']);
  assert.equal(w.calls[0].body.p_address,'info@koefteman.example');
 }finally{w.restore()}
});

test('inbound: Usta failing (database down, model down) never stops the delivery',async()=>{
 const w=world({rpc:{usta_mail_route_v1:()=>{throw new Error('db down')}}});
 try{
  const m=inbound(rawMail());
  await worker.email(m,withModel);
  assert.deepEqual(m.forwarded,['inhaber@gmail.example']);
  assert.equal(m.rejected,null);
  assert.match(w.logs.join('\n'),/"event":"usta_mail".*"outcome":"copy_failed"/);
  assert.ok(!w.logs.join('\n').includes('lepatron'),'no address in the log');
 }finally{w.restore()}
});

test('inbound: no forward target → the Belege route answers (unknown address bounce), never Usta; a failed forward is thrown back before any copy',async()=>{
 const w=world();
 try{
  const m=inbound(rawMail(),{to:'info@other.example'});
  await worker.email(m,base);
  assert.deepEqual(m.forwarded,[]);
  assert.ok(m.rejected,'bounced, not lost');
  assert.ok(!w.calls.some(c=>c.path.includes('usta_mail')));
  const broken=inbound(rawMail(),{forward:async()=>{throw new Error('destination not verified')}});
  await assert.rejects(worker.email(broken,base),/destination not verified/);
  assert.ok(!w.calls.some(c=>c.path.includes('usta_mail')),'nothing read when the delivery failed');
 }finally{w.restore()}
});

test('inbound: the Belege domain keeps its own route even with USTA_MAIL_FORWARD for it',async()=>{
 const w=world({rpc:{accounting_inbound_route_v1:()=>ok(null)}});
 try{
  const m=inbound(rawMail(),{to:'koefteman-0123456789ab@belege.koefteman.example'});
  await worker.email(m,{...base,USTA_MAIL_FORWARD:'belege.koefteman.example=inhaber@gmail.example'});
  assert.deepEqual(m.forwarded,[]);
  assert.ok(w.calls.some(c=>c.path==='/rest/v1/rpc/accounting_inbound_route_v1'));
 }finally{w.restore()}
});

test('inbound: a newsletter and an unauthenticated sender are stored silently, without text, model or event',async()=>{
 for(const raw of [rawMail({headers:['List-Unsubscribe: <https://news.example/u?id=1>'],subject:'50 % auf Servietten'}),
  rawMail({auth:'ARC-Authentication-Results: i=1; mx.cloudflare.net; dmarc=fail header.from=lepatron.example; spf=fail smtp.mailfrom=lepatron.example'})]){
  const w=world({anthropic:()=>{throw new Error('no model call')}});
  try{
   const m=inbound(raw);
   await worker.email(m,withModel);
   assert.deepEqual(m.forwarded,['inhaber@gmail.example']);
   const [rec]=w.rpcs('record_usta_mail_v1');
   assert.ok(['newsletter','spam'].includes(rec.p_mail.category));
   assert.equal(rec.p_mail.silent,true);
   assert.equal(rec.p_mail.text,null);
   assert.equal(rec.p_event,null);
   assert.equal(rec.p_reply,null);
   assert.ok(!w.calls.some(c=>c.host==='api.anthropic.com'));
  }finally{w.restore()}
 }
});

test('inbound: a supplier invoice (authenticated, invoice word) goes to Belege "zu prüfen", silent, no model',async()=>{
 const w=world({anthropic:()=>{throw new Error('no model call')}});
 try{
  const m=inbound(rawMail({subject:'Ihre Rechnung 4711',attachments:[['Rechnung-4711.pdf','application/pdf',PDF]]}));
  await worker.email(m,withModel);
  assert.deepEqual(m.forwarded,['inhaber@gmail.example']);
  const [doc]=w.rpcs('receive_accounting_document_v1');
  assert.equal(doc.p_tenant_id,TENANT);
  assert.deepEqual(doc.p_email,{from:'bestellung@lepatron.example',subject:'Ihre Rechnung 4711',messageId:'<m1@lepatron.example>'});
  assert.equal(w.rpcs('record_accounting_document_mail_v1').length,1);
  const [rec]=w.rpcs('record_usta_mail_v1');
  assert.equal(rec.p_mail.category,'invoice');
  assert.equal(rec.p_mail.silent,true,'the Beleg brings its own event');
  assert.deepEqual(rec.p_mail.documentIds,[doc.p_document_id]);
  assert.ok(!w.calls.some(c=>c.host==='api.anthropic.com'));
 }finally{w.restore()}
});

test('inbound: an ordinary mail is read pseudonymised (no address, no name, no link) and gets event and reply draft',async()=>{
 const w=world({anthropic:body=>{
  const sent=JSON.stringify(body);
  for(const clear of ['bestellung@lepatron.example','Le Patron','https://','token=abc'])assert.ok(!sent.includes(clear),clear);
  const person=body.messages[0].content.map?.(c=>c.text).join('')??String(body.messages[0].content);
  const p=/Von: ([A-Z]+_[A-Z]+)/.exec(person)[1];
  return message([{type:'tool_use',id:'t1',name:'mail_triage',input:{category:'supplier',summary:`${p} fragt, wann am Freitag geliefert werden darf.`,needs_reply:true,
   reply:`Guten Tag ${p},\n\nFreitag ab 10 Uhr passt.\n\nViele Grüße\nKöfteman`}}]);
 }});
 try{
  const m=inbound(rawMail({text:'Guten Tag, wann dürfen wir am Freitag liefern? Lieferschein: https://lp.example/ls?token=abc'}));
  await worker.email(m,withModel);
  assert.deepEqual(m.events,['forward'],'forwarded before anything else');
  const [rec]=w.rpcs('record_usta_mail_v1');
  assert.equal(rec.p_tenant_id,TENANT);
  assert.deepEqual([rec.p_mail.category,rec.p_mail.analysis,rec.p_mail.silent],['supplier','model',false]);
  assert.equal(rec.p_mail.summary,'Le Patron fragt, wann am Freitag geliefert werden darf.');
  assert.match(rec.p_mail.text,/Lieferschein/,'the text kept for drafting (30 days)');
  assert.deepEqual(rec.p_event,{title:'Neue E-Mail: Lieferant',reason:'Le Patron fragt, wann am Freitag geliefert werden darf.',severity:'info'});
  assert.deepEqual(rec.p_reply,{subject:'Re: Lieferung KW 49',body:'Guten Tag Le Patron,\n\nFreitag ab 10 Uhr passt.\n\nViele Grüße\nKöfteman'});
  assert.equal(rec.p_mail.references,'<earlier@lepatron.example>');
  assert.equal(w.rpcs('record_ai_usage_v1')[0].p_feature,'agent.mail');
  assert.ok(!w.calls.some(c=>c.host==='api.resend.com'),'nothing is sent');
  const log=w.logs.join('\n');
  assert.ok(!/lepatron|Freitag|Lieferung/.test(log),'no address, subject or text in the log');
 }finally{w.restore()}
});

test('inbound: a mail with access data or a one-time code never reaches the model; the business\'s own mail is not read back',async()=>{
 for(const text of ['Ihr Bestätigungscode lautet 483920.','Ihr neues Passwort: Sommer2026!x']){
  const w=world({anthropic:()=>{throw new Error('no model call')}});
  try{
   await worker.email(inbound(rawMail({text})),withModel);
   const [rec]=w.rpcs('record_usta_mail_v1');
   assert.equal(rec.p_mail.analysis,'credentials',text);
   assert.equal(rec.p_mail.text,null,'no text kept with access data');
   assert.equal(rec.p_reply,null);
  }finally{w.restore()}
 }
 const own=world();
 try{
  const m=inbound(rawMail({from:'info@koefteman.example'}),{from:'info@koefteman.example'});
  await worker.email(m,withModel);
  assert.deepEqual(m.forwarded,['inhaber@gmail.example']);
  assert.equal(own.rpcs('record_usta_mail_v1').length,0);
 }finally{own.restore()}
});

const post=(path,body)=>new Request(`https://admin.koefteman.example${path}`,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${JWT}`},body:JSON.stringify({tenantId:TENANT,...body})});

test('chat: "Antworte Le Patron …" gives a draft card (saved under the person\'s JWT as source ai), nothing sent',async()=>{
 const w=world({anthropic:body=>{
  const sent=JSON.stringify(body);
  assert.ok(!sent.includes('bestellung@lepatron.example'));
  return message([{type:'tool_use',id:'t1',name:'mail_draft',input:{reply_to:'M1',to:[],cc:[],subject:'',body:'Guten Tag,\n\nFreitag passt.\n\nViele Grüße\nKöfteman'}}]);
 }});
 try{
  const res=await worker.fetch(post('/api/agent/kitchen/chat',{source:'ai',question:'Antworte Le Patron, dass Freitag passt.'}),withModel);
  assert.equal(res.status,200);
  const body=await res.json();
  assert.match(body.answer,/Senden/);
  assert.equal(body.mailDraft.id,DRAFT);
  assert.deepEqual(body.mailDraft.to,['bestellung@lepatron.example']);
  const [save]=w.rpcs('save_usta_mail_draft_v1');
  assert.deepEqual([save.p_source,save.p_mail_id,save.p_subject],['ai',MAIL,'Re: Lieferung KW 49']);
  assert.equal(w.calls.find(c=>c.path.endsWith('save_usta_mail_draft_v1')).auth,`Bearer ${JWT}`,'saved under the person\'s login');
  assert.ok(!w.calls.some(c=>c.host==='api.resend.com'));
  assert.ok(!w.calls.some(c=>c.path.endsWith('claim_usta_mail_send_v1')));
 }finally{w.restore()}
});

test('status: the chat keeps mail requests only with the area open for the person and the model on; staff are refused',async()=>{
 const on=world();
 try{assert.deepEqual(await (await worker.fetch(post('/api/usta/mail/status',{}),withModel)).json(),{active:true});}finally{on.restore()}
 const noModel=world();
 try{assert.deepEqual(await (await worker.fetch(post('/api/usta/mail/status',{}),base)).json(),{active:false});}finally{noModel.restore()}
 const off=world({rpc:{usta_access_v1:()=>ok({role:'owner',areas:[{area:'mail',enabled:false,access:null}]})}});
 try{assert.deepEqual(await (await worker.fetch(post('/api/usta/mail/status',{}),withModel)).json(),{active:false});}finally{off.restore()}
 const staff=world({role:'staff'});
 try{assert.equal((await worker.fetch(post('/api/usta/mail/status',{}),withModel)).status,403);}finally{staff.restore()}
});

test('chat: with the area off a mail-like question goes to the orders as before; area on but not for the role: one line; staff never get mail drafts',async()=>{
 const off=world({rpc:{usta_access_v1:()=>ok({role:'owner',areas:[{area:'orders',enabled:true,access:'propose'},{area:'mail',enabled:false,access:null}]})},
  anthropic:()=>message([{type:'text',text:'Heute gab es 12 Bestellungen.'}])});
 try{
  const res=await worker.fetch(post('/api/agent/kitchen/chat',{source:'ai',question:'Antworte kurz: wie viele Bestellungen heute?'}),withModel);
  const body=await res.json();
  assert.notEqual(body.code,'agent_off');
  assert.doesNotMatch(String(body.error??''),/E-Mails mit Usta/);
  assert.equal(body.mailDraft,undefined);
  assert.ok(!off.calls.some(c=>c.path.includes('usta_mail')),'no mail read or saved');
  assert.ok(off.calls.some(c=>c.path==='/rest/v1/rpc/kitchen_agent_orders_v1'),'the orders agent answered');
 }finally{off.restore()}
 const read=world({rpc:{usta_access_v1:()=>ok({role:'owner',areas:[{area:'orders',enabled:true,access:'propose'},{area:'mail',enabled:true,access:'read'}]})},anthropic:()=>{throw new Error('no model')}});
 try{
  const res=await worker.fetch(post('/api/agent/kitchen/chat',{source:'ai',question:'Schreib eine Mail an events@firma.example wegen Freitag.'}),withModel);
  assert.equal(res.status,403);
  assert.match((await res.json()).error,/nur für Inhaber und Admins/);
  assert.ok(!read.calls.some(c=>c.host==='api.anthropic.com'));
 }finally{read.restore()}
 const staff=world({role:'staff',anthropic:()=>message([{type:'text',text:'Das kann ich hier nicht.'}])});
 try{
  const res=await worker.fetch(post('/api/agent/kitchen/chat',{source:'ai',question:'Schreib eine Mail an events@firma.example.'}),withModel);
  assert.ok(!staff.calls.some(c=>c.path.includes('usta_mail')||c.path.endsWith('save_usta_mail_draft_v1')));
  assert.equal((await res.json()).mailDraft,undefined);
 }finally{staff.restore()}
});

test('chat: the address given after Usta\'s question back makes the draft (the follow-up reaches the mail path)',async()=>{
 const request='Schreib Le Patron eine Mail, dass wir Freitag mehr Hack brauchen.';
 const first=world({anthropic:()=>message([{type:'tool_use',id:'t1',name:'mail_draft',input:{to:[],cc:[],subject:'Hack für Freitag',body:'Guten Tag,\n\nbitte Freitag mehr Hack.\n\nKöfteman'}}])});
 let question;
 try{
  const res=await worker.fetch(post('/api/agent/kitchen/chat',{source:'ai',question:request}),withModel);
  assert.equal(res.status,200);
  question=(await res.json()).answer;
  assert.match(question,/An wen soll die E-Mail gehen/);
  assert.equal(first.rpcs('save_usta_mail_draft_v1').length,0);
 }finally{first.restore()}
 const second=world({anthropic:body=>{
  const last=body.messages.at(-1);
  const content=typeof last.content==='string'?last.content:last.content.map(b=>b.text??'').join('');
  assert.match(content,/mehr Hack/,'the first request goes along');
  assert.ok(!content.includes('bestellung@lepatron.example'),'the address is pseudonymised');
  const address=content.trim().split('\n').at(-1).trim();
  return message([{type:'tool_use',id:'t2',name:'mail_draft',input:{to:[address],cc:[],subject:'Hack für Freitag',body:'Guten Tag,\n\nbitte Freitag mehr Hack.\n\nKöfteman'}}]);
 }});
 try{
  const res=await worker.fetch(post('/api/agent/kitchen/chat',{source:'ai',question:'bestellung@lepatron.example',
   history:[{role:'user',content:request},{role:'assistant',content:question}]}),withModel);
  assert.equal(res.status,200);
  const body=await res.json();
  assert.equal(body.mailDraft.id,DRAFT);
  const [save]=second.rpcs('save_usta_mail_draft_v1');
  assert.deepEqual([save.p_source,save.p_to],['ai',['bestellung@lepatron.example']]);
 }finally{second.restore()}
});

test('chat: request → recipient question → address → subject question → subject gives one draft with both',async()=>{
 const request='Schreib Le Patron eine Mail, dass wir Freitag mehr Hack brauchen.';
 const w=world({anthropic:body=>{
  const last=body.messages.at(-1);
  const content=typeof last.content==='string'?last.content:last.content.map(b=>b.text??'').join('');
  assert.match(content,/mehr Hack/,'the first request goes along');
  assert.ok(!content.includes('bestellung@lepatron.example'),'the address is pseudonymised');
  const lines=content.trim().split('\n');
  assert.equal(lines.at(-1).trim(),'Lieferung Freitag');
  return message([{type:'tool_use',id:'t3',name:'mail_draft',input:{to:[lines.at(-2).trim()],cc:[],subject:lines.at(-1).trim(),body:'Guten Tag,\n\nbitte Freitag mehr Hack.\n\nKöfteman'}}]);
 }});
 try{
  const res=await worker.fetch(post('/api/agent/kitchen/chat',{source:'ai',question:'Lieferung Freitag',history:[
   {role:'user',content:request},{role:'assistant',content:'Bitte nenne die E-Mail-Adresse: An wen soll die E-Mail gehen?'},
   {role:'user',content:'bestellung@lepatron.example'},{role:'assistant',content:'Welchen Betreff soll die E-Mail haben?'}]}),withModel);
  assert.equal(res.status,200);
  assert.equal((await res.json()).mailDraft.id,DRAFT);
  const [save]=w.rpcs('save_usta_mail_draft_v1');
  assert.deepEqual([save.p_to,save.p_subject],[['bestellung@lepatron.example'],'Lieferung Freitag']);
 }finally{w.restore()}
 const off=world({anthropic:()=>message([{type:'text',text:'Heute gab es 12 Bestellungen.'}])});
 try{
  await worker.fetch(post('/api/agent/kitchen/chat',{source:'ai',question:'Lieferung Freitag',history:[
   {role:'user',content:request},{role:'assistant',content:'Soll ich sonst noch etwas prüfen?'},
   {role:'user',content:'bestellung@lepatron.example'},{role:'assistant',content:'Welchen Betreff soll die E-Mail haben?'}]}),withModel);
  assert.ok(!off.calls.some(c=>c.path.includes('usta_mail')),'another answer in between ends the chain');
 }finally{off.restore()}
});

test('chat: an unrelated question after Usta\'s mail question goes to the orders; only Usta\'s own question makes a follow-up',async()=>{
 const request='Schreib Le Patron eine Mail wegen Freitag';
 for(const asked of ['Bitte nenne die E-Mail-Adresse: An wen soll die E-Mail gehen?','Welchen Betreff soll die E-Mail haben?','Soll ich sonst noch etwas prüfen?']){
  const w=world({anthropic:()=>message([{type:'text',text:'Heute gab es 12 Bestellungen.'}])});
  try{
   const res=await worker.fetch(post('/api/agent/kitchen/chat',{source:'ai',question:'Wie viele Bestellungen heute?',
    history:[{role:'user',content:request},{role:'assistant',content:asked}]}),withModel);
   const body=await res.json();
   assert.equal(body.mailDraft,undefined,asked);
   assert.ok(!w.calls.some(c=>c.path.includes('usta_mail')),asked);
   assert.ok(w.calls.some(c=>c.path==='/rest/v1/rpc/kitchen_agent_orders_v1'),asked);
  }finally{w.restore()}
 }
 const other=world({anthropic:()=>message([{type:'text',text:'Gern.'}])});
 try{
  await worker.fetch(post('/api/agent/kitchen/chat',{source:'ai',question:'bestellung@lepatron.example',
   history:[{role:'user',content:request},{role:'assistant',content:'Soll ich sonst noch etwas prüfen?'}]}),withModel);
  assert.ok(!other.calls.some(c=>c.path.includes('usta_mail')),'an answer that is not Usta\'s mail question is no follow-up');
 }finally{other.restore()}
});

test('Vorführ-Modus: compose and the chat draft nothing (no model), sending is refused with the German line',async()=>{
 const masked=world({rpc:{usta_mail_overview_v1:()=>ok({enabled:true,masked:true,mails:[],drafts:[],log:[]})},anthropic:()=>{throw new Error('no model call')}});
 try{
  const res=await worker.fetch(post('/api/usta/mail/compose',{mailId:MAIL}),withModel);
  assert.equal(res.status,403);
  assert.deepEqual(await res.json(),{error:'Im Vorführ-Modus entwirft und sendet Usta keine E-Mails.',code:'demo_mode'});
  const chat=await worker.fetch(post('/api/agent/kitchen/chat',{source:'ai',question:'Schreib eine Mail an events@firma.example wegen Freitag.'}),withModel);
  assert.equal(chat.status,403);
  assert.equal((await chat.json()).code,'demo_mode');
  assert.ok(!masked.calls.some(c=>c.host==='api.anthropic.com'));
  assert.equal(masked.rpcs('usta_mail_text_v1').length+masked.rpcs('save_usta_mail_draft_v1').length,0);
 }finally{masked.restore()}
 const send=world({rpc:{claim_usta_mail_send_v1:()=>ok({code:'42501',hint:'demo_mode',message:'demo'},403)},resend:()=>{throw new Error('must not send')}});
 try{
  const res=await worker.fetch(post('/api/usta/mail/send',{draftId:DRAFT,source:'admin_ui'}),{...base,RESEND_API_KEY:'re_test_placeholder'});
  assert.equal(res.status,403);
  assert.deepEqual(await res.json(),{error:'Im Vorführ-Modus entwirft und sendet Usta keine E-Mails.',code:'demo_mode'});
  assert.ok(!send.calls.some(c=>c.host==='api.resend.com'));
 }finally{send.restore()}
});

test('compose route: kitchen and staff are refused before anything is read',async()=>{
 for(const role of ['staff','kitchen','cashier','driver']){
  const w=world({role});
  try{
   const res=await worker.fetch(post('/api/usta/mail/compose',{mailId:MAIL}),withModel);
   assert.equal(res.status,403,role);
   assert.deepEqual(w.calls.map(c=>c.path),['/rest/v1/rpc/get_tenant_access_v1'],role);
  }finally{w.restore()}
 }
});

test('send: only on the person\'s click: claimed under their JWT, the business\'s sender, the thread headers, the sent-log BCC, the Beleg attached',async()=>{
 const w=world({resend:()=>ok({id:'re_123'})});
 try{
  const res=await worker.fetch(post('/api/usta/mail/send',{draftId:DRAFT,source:'admin_ui'}),{...base,RESEND_API_KEY:'re_test_placeholder'});
  assert.equal(res.status,200);
  assert.equal((await res.json()).draft.status,'sent');
  const claim=w.calls.find(c=>c.path.endsWith('claim_usta_mail_send_v1'));
  assert.equal(claim.auth,`Bearer ${JWT}`);
  assert.deepEqual(claim.body,{p_tenant_id:TENANT,p_draft_id:DRAFT,p_source:'admin_ui'});
  const mail=w.calls.find(c=>c.host==='api.resend.com');
  assert.equal(mail.headers.get('idempotency-key'),`usta-mail-${DRAFT}-1`);
  assert.deepEqual([mail.body.from,mail.body.to,mail.body.bcc,mail.body.subject,mail.body.text],
   ['"Köfteman" <info@koefteman.example>',['bestellung@lepatron.example'],['inhaber@gmail.example'],'Re: Lieferung KW 49','Freitag passt.']);
  assert.deepEqual(mail.body.headers,{'In-Reply-To':'<m1@lepatron.example>',References:'<earlier@lepatron.example> <m1@lepatron.example>'});
  assert.equal(mail.body.attachments[0].filename,'Rechnung.pdf');
  assert.equal(Buffer.from(mail.body.attachments[0].content,'base64').toString(),new TextDecoder().decode(PDF));
  assert.deepEqual(w.rpcs('finish_usta_mail_send_v1')[0],{p_tenant_id:TENANT,p_draft_id:DRAFT,p_ok:true,p_provider_id:'re_123',p_error_code:null});
 }finally{w.restore()}
});

test('send: a request marked as from Usta is refused by the database; a refusal of the mail service is recorded as failed',async()=>{
 const ai=world({rpc:{claim_usta_mail_send_v1:()=>ok({code:'42501',hint:'confirm_required',message:'Only a person sends a mail'},403)},resend:()=>{throw new Error('must not send')}});
 try{
  const res=await worker.fetch(post('/api/usta/mail/send',{draftId:DRAFT,source:'ai'}),{...base,RESEND_API_KEY:'re_test_placeholder'});
  assert.equal(res.status,403);
  assert.equal((await res.json()).code,'confirm_required');
  assert.equal(ai.calls.find(c=>c.path.endsWith('claim_usta_mail_send_v1')).body.p_source,'ai');
  assert.ok(!ai.calls.some(c=>c.host==='api.resend.com'));
 }finally{ai.restore()}
 const refused=world({resend:()=>ok({name:'validation_error',message:'domain not verified'},422)});
 try{
  const res=await worker.fetch(post('/api/usta/mail/send',{draftId:DRAFT}),{...base,RESEND_API_KEY:'re_test_placeholder'});
  assert.equal(res.status,502);
  assert.equal((await res.json()).code,'provider_rejected');
  assert.deepEqual(refused.rpcs('finish_usta_mail_send_v1')[0].p_error_code,'provider_rejected');
 }finally{refused.restore()}
 const unknown=world({resend:()=>ok({message:'upstream'},500)});
 try{
  const res=await worker.fetch(post('/api/usta/mail/send',{draftId:DRAFT}),{...base,RESEND_API_KEY:'re_test_placeholder'});
  assert.equal(res.status,502);
  assert.deepEqual(await res.json().then(b=>[b.code,b.error]),['send_unconfirmed','Die E-Mail wurde möglicherweise schon gesendet. Bitte im Gesendet-Ordner prüfen.']);
  assert.equal(unknown.rpcs('finish_usta_mail_send_v1')[0].p_error_code,'send_unconfirmed');
 }finally{unknown.restore()}
 const none=world();
 try{
  const res=await worker.fetch(post('/api/usta/mail/send',{draftId:DRAFT}),base);
  assert.equal(res.status,503);
  assert.ok(!none.calls.some(c=>c.path.endsWith('claim_usta_mail_send_v1')),'nothing claimed without the mail service');
 }finally{none.restore()}
});

test('cron: the mailbox purge runs in the first minutes of an hour only',async()=>{
 const w=world({rpc:{purge_usta_mail_v1:()=>ok({texts:1,mails:0,drafts:0}),purge_usta_owner_app_v1:()=>ok({events:0,subscriptions:0}),claim_hellocash_z_reports_v1:()=>ok([])}});
 const waits=[];
 try{
  await worker.scheduled({scheduledTime:Date.UTC(2026,11,2,12,0)},base,{waitUntil:p=>waits.push(p)});
  await worker.scheduled({scheduledTime:Date.UTC(2026,11,2,12,10)},base,{waitUntil:p=>waits.push(p)});
  await Promise.all(waits);
  assert.equal(w.rpcs('purge_usta_mail_v1').length,1);
 }finally{w.restore()}
});
