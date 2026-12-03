// Usta in Belege, Stufe 2 "Briefe und Dokumente" in the admin Worker (src/ustaLettersApi.ts, docs/USTA_BELEGE.md):
// POST /api/agent/belege/letter and /letter/pdf. Owners and admins with the area Belege open; the document read under
// the person's login; its text to Usta's model pseudonymised (budget first, tokens as agent.belege); never a sensitive
// letter, one with access data, a Beleg for the bookkeeping, or in the Vorführ-Modus. The reading stored under the
// person's login (record_usta_letter_v1); a reply with a known mail address a draft of Usta's mail (nothing is sent);
// otherwise a letter text and its PDF. Mocked PostgREST and Anthropic API; synthetic letters; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;
const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',USER='11111111-0000-4000-8000-000000000001';
const DOC='0b000000-0000-4000-8000-0000000000b1',DRAFT='d0000000-0000-4000-8000-0000000000d1';
const base={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 ASSETS:{fetch:()=>new Response('asset')}};
const agentOn={...base,AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'test-key-placeholder'};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const refused=(hint,status=400)=>new Response(JSON.stringify({code:'P0001',message:'refused',hint}),{status,headers:{'content-type':'application/json'}});
const open={enabled:true,released:true,role:'owner',access:'propose'};
const LETTER_TEXT=['Gewerbeamt Beispielstadt · Musterweg 1 · 12345 Beispielstadt','Beispielstadt, 28.11.2026','Aktenzeichen 32-1/2026',
 'Sehr geehrte Damen und Herren,','bitte senden Sie uns bis zum 15.12.2026 den Lageplan der Außenbewirtschaftung an lageplan@gewerbeamt.example.',
 'Mit freundlichen Grüßen','Frau Erika Mustermann'].join('\n');
const document=(over={})=>({id:DOC,fileName:'brief-synthetisch.pdf',status:'review',documentType:'receipt_unspecified',extractionStatus:'done',
 supplierName:null,documentDate:null,category:null,sensitive:false,mimeType:'application/pdf',hints:[],text:LETTER_TEXT,extraction:{documentType:'letter'},letter:null,
 path:'x/brief.pdf',...over});
const brief=(over={})=>({needs_reply:true,category:'Behörde',sender:'Gewerbeamt Beispielstadt',letter_date:'2026-11-28',deadline:'2026-12-15',
 summary:'Das Gewerbeamt will bis 15.12. den Lageplan der Außenbewirtschaftung.',proposal:'Lageplan bis 15.12. per Mail schicken.',
 reply_email:'',reply_subject:'Aktenzeichen 32-1/2026',reply:'Sehr geehrte Damen und Herren,\n\nanbei der Lageplan [Anlage].\n\nMit freundlichen Grüßen\nKöfteman',...over});
const message=input=>ok({id:'msg_1',type:'message',role:'assistant',model:'claude-haiku-5-5',content:[{type:'tool_use',id:'t1',name:'letter_brief',input}],
 stop_reason:'tool_use',usage:{input_tokens:900,output_tokens:120,cache_read_input_tokens:0,cache_creation_input_tokens:0}});

function harness({role='owner',gate=open,doc=document(),demo=false,mailArea=true,answer,draft,record,link}={}){
 const calls=[],logs=[];
 const fetch=async(input,init={})=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  const headers=new Headers(input instanceof Request?input.headers:init.headers);
  const body=input instanceof Request?await input.text():init.body;
  const call={host:url.host,path:url.pathname,method:init.method??'GET',auth:headers.get('authorization'),body};
  calls.push(call);
  if(url.host==='api.anthropic.com'){call.ai=JSON.parse(body);return message(typeof answer==='function'?answer(call.ai):answer??brief())}
  if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1')return ok({tenantId:TENANT,userId:USER,role,tenantActive:true});
  if(url.pathname==='/rest/v1/tenants')return ok([{name:'Köfteman Test',timezone:'Europe/Berlin'}]);
  call.rpc=url.pathname.split('/').pop();call.args=body?JSON.parse(body):null;
  if(call.rpc==='usta_belege_access_v1')return ok(gate);
  if(call.rpc==='get_accounting_document_v1')return doc?ok(doc):refused('document_not_found',404);
  if(call.rpc==='get_tenant_demo_mode_v1')return ok({masked:demo});
  if(call.rpc==='usta_access_v1')return ok({areas:[{area:'mail',enabled:mailArea,access:mailArea?'propose':null}]});
  if(call.rpc==='kitchen_agent_budget_allows_v1')return ok({allowed:true});
  if(call.rpc==='record_ai_usage_v1')return ok({recorded:true});
  if(call.rpc==='save_usta_mail_draft_v1')return draft?draft(call.args):ok({id:DRAFT,status:'draft',from:'info@koefteman.example',to:call.args.p_to,cc:[],
   subject:call.args.p_subject,body:call.args.p_body,attachments:[],source:'ai'});
  if(call.rpc==='record_usta_letter_v1')return record?record(call.args):ok({kind:call.args.p_letter.kind,status:'open',deadline:call.args.p_letter.deadline,
   summary:call.args.p_letter.summary,replyChannel:call.args.p_letter.replyChannel??null,replyBody:call.args.p_letter.replyBody??null,masked:false});
  if(call.rpc==='discard_usta_mail_draft_v1')return ok({id:call.args.p_draft_id,status:'discarded'});
  if(call.rpc==='set_usta_letter_v1')return link?link(call.args):ok({kind:'reply',status:'open',replyChannel:'mail',mailDraftId:call.args.p_fields.mailDraftId,masked:false});
  throw new Error('unexpected request '+url);
 };
 return {calls,logs,fetch,rpcs:name=>calls.filter(c=>c.rpc===name),ai:()=>calls.filter(c=>c.ai)};
}
async function run(h,fn){
 const prev=globalThis.fetch,keep={log:console.log,warn:console.warn,error:console.error};
 globalThis.fetch=h.fetch;for(const level of ['log','warn','error'])console[level]=(...a)=>h.logs.push(a.map(String).join(' '));
 try{return await fn()}finally{globalThis.fetch=prev;Object.assign(console,keep)}
}
async function post(h,path,body={},env=agentOn){
 return run(h,async()=>{
  const res=await worker.fetch(new Request(`https://admin.example${path}`,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer user-jwt'},
   body:JSON.stringify({tenantId:TENANT,source:'ai',documentId:DOC,...body})}),env);
  const type=res.headers.get('content-type')??'';
  return {status:res.status,headers:res.headers,body:type.includes('json')?await res.json():new Uint8Array(await res.arrayBuffer())};
 });
}
const LETTER='/api/agent/belege/letter',PDF='/api/agent/belege/letter/pdf';
const noClear=(h,values)=>{for(const c of h.ai())for(const v of values)assert.ok(!JSON.stringify(c.ai).includes(v),v)};
const logsClean=(h,values)=>{for(const line of h.logs)for(const v of values)assert.ok(!line.includes(v),`log has ${v}`)};

test('letter: owner and admin only; the area closed or the document gone refuses before any model call',async()=>{
 for(const role of ['kitchen','cashier','staff']){const h=harness({role});assert.equal((await post(h,LETTER)).status,403,role);assert.equal(h.ai().length,0)}
 assert.equal((await post(harness({gate:{enabled:false,released:false}}),LETTER)).body.code,'agent_off');
 assert.equal((await post(harness({gate:{enabled:true,released:false}}),LETTER)).body.code,'role_not_released');
 const gone=harness({doc:null});
 assert.equal((await post(gone,LETTER)).status,404);
 assert.equal((await post(harness(),LETTER,{documentId:'nope'})).body.code,'invalid_input');
});

test('letter: a reply with the sender\'s mail address becomes a draft of Usta\'s mail; nothing is sent; text pseudonymised',async()=>{
 const h=harness({answer:ai=>{
  const email=ai.messages[0].content.match(/EMAIL_\d+/)[0];
  return brief({reply_email:email});
 }});
 const r=await post(h,LETTER);
 assert.equal(r.status,200);
 assert.equal(r.body.mailDraft.id,DRAFT);
 assert.equal(r.body.letter.replyChannel,'mail');
 const [save]=h.rpcs('save_usta_mail_draft_v1');
 assert.deepEqual(save.args.p_to,['lageplan@gewerbeamt.example']);
 assert.equal(save.args.p_source,'ai');
 assert.equal(save.args.p_subject,'Aktenzeichen 32-1/2026');
 assert.equal(save.auth,'Bearer user-jwt','the draft is saved under the person\'s login');
 const [rec]=h.rpcs('record_usta_letter_v1');
 assert.equal(rec.auth,'Bearer user-jwt');
 assert.equal(rec.args.p_letter.kind,'reply');
 assert.equal(rec.args.p_letter.deadline,'2026-12-15');
 assert.equal(rec.args.p_letter.replyChannel,'letter','stored as a letter first; the linked draft makes it a mail');
 assert.equal(rec.args.p_letter.category,'Behörde');
 const order=h.calls.filter(c=>['record_usta_letter_v1','save_usta_mail_draft_v1','set_usta_letter_v1'].includes(c.rpc)).map(c=>c.rpc);
 assert.deepEqual(order,['record_usta_letter_v1','save_usta_mail_draft_v1','set_usta_letter_v1'],'the draft only after the reading is stored');
 assert.deepEqual(h.rpcs('set_usta_letter_v1')[0].args.p_fields,{mailDraftId:DRAFT});
 assert.ok(!h.calls.some(c=>/send|claim_usta_mail/.test(c.path)),'nothing is sent');
 noClear(h,['Erika','Mustermann','lageplan@gewerbeamt.example','path','brief-synthetisch.pdf']);
 const [usage]=h.rpcs('record_ai_usage_v1');
 assert.equal(usage.args.p_feature,'agent.belege');
 assert.ok(h.rpcs('kitchen_agent_budget_allows_v1').length>=1,'budget asked');
 logsClean(h,['Gewerbeamt','Lageplan','lageplan@gewerbeamt.example','Erika']);
 assert.ok(!('text' in r.body.document)&&!('path' in r.body.document),'the card gets no text and no path');
});

test('letter: no address (or Usta\'s mail closed) makes the reply a letter text; only filed letters get no reply',async()=>{
 const post1=harness();
 const r=await post(post1,LETTER);
 assert.equal(r.status,200);
 assert.equal(r.body.mailDraft,undefined);
 assert.equal(post1.rpcs('save_usta_mail_draft_v1').length,0);
 assert.equal(post1.rpcs('record_usta_letter_v1')[0].args.p_letter.replyChannel,'letter');
 assert.match(post1.rpcs('record_usta_letter_v1')[0].args.p_letter.replyBody,/Lageplan/);
 const closed=harness({mailArea:false,answer:ai=>brief({reply_email:ai.messages[0].content.match(/EMAIL_\d+/)[0]})});
 await post(closed,LETTER);
 assert.equal(closed.rpcs('save_usta_mail_draft_v1').length,0);
 assert.equal(closed.rpcs('record_usta_letter_v1')[0].args.p_letter.replyChannel,'letter');
 const failing=harness({draft:()=>refused('mail_not_configured',409),answer:ai=>brief({reply_email:ai.messages[0].content.match(/EMAIL_\d+/)[0]})});
 const f=await post(failing,LETTER);
 assert.equal(f.status,200);
 assert.equal(failing.rpcs('record_usta_letter_v1')[0].args.p_letter.replyChannel,'letter','no mail sender set up: a letter for the post');
 assert.equal(f.body.letter.replyChannel,'letter');
 assert.equal(failing.rpcs('set_usta_letter_v1').length,0);
 const file=harness({answer:brief({needs_reply:false,deadline:'',reply:'',reply_subject:''})});
 await post(file,LETTER);
 const args=file.rpcs('record_usta_letter_v1')[0].args.p_letter;
 assert.equal(args.kind,'file');
 assert.equal(args.replyBody,undefined);
 assert.equal(args.deadline,null);
});

test('letter: a reading the store refuses leaves no mail draft and says so in German',async()=>{
 const h=harness({record:()=>refused('invalid_letter',400),answer:ai=>brief({reply_email:ai.messages[0].content.match(/EMAIL_\d+/)[0]})});
 const r=await post(h,LETTER);
 assert.equal(r.status,422);
 assert.equal(r.body.code,'invalid_letter');
 assert.match(r.body.error,/Brief/);
 assert.equal(h.rpcs('save_usta_mail_draft_v1').length,0,'no draft without a stored letter');
 assert.equal(h.rpcs('set_usta_letter_v1').length,0);
});

test('letter: a saved draft that cannot be linked to the letter is discarded; the reply stays a letter, nothing is sent',async()=>{
 const h=harness({link:()=>refused('temporarily_unavailable',503),answer:ai=>brief({reply_email:ai.messages[0].content.match(/EMAIL_\d+/)[0]})});
 const r=await post(h,LETTER);
 assert.equal(r.status,200);
 assert.equal(r.body.mailDraft,undefined);
 assert.equal(r.body.letter.replyChannel,'letter');
 const [discard]=h.rpcs('discard_usta_mail_draft_v1');
 assert.equal(discard.args.p_draft_id,DRAFT);
 assert.equal(discard.auth,'Bearer user-jwt');
 assert.ok(!h.calls.some(c=>/send|claim_usta_mail/.test(c.path)),'nothing is sent');
 logsClean(h,['Gewerbeamt','Lageplan','lageplan@gewerbeamt.example','Erika']);
 const ok2=harness({answer:ai=>brief({reply_email:ai.messages[0].content.match(/EMAIL_\d+/)[0]})});
 await post(ok2,LETTER);
 assert.equal(ok2.rpcs('discard_usta_mail_draft_v1').length,0,'a linked draft stays');
});

test('letter: a letter date the store would refuse is dropped, the letter is still stored',async()=>{
 for(const day of ['1998-05-04','2062-01-01']){
  const h=harness({answer:brief({letter_date:day,deadline:''})});
  const r=await post(h,LETTER);
  assert.equal(r.status,200,day);
  assert.equal(h.rpcs('record_usta_letter_v1')[0].args.p_letter.letterDate,null,day);
 }
});

test('letter: read once; sensitive, access data, no text, a Beleg and the Vorführ-Modus never reach the model',async()=>{
 const stored={kind:'file',status:'open',summary:'Schon gelesen.',masked:false};
 const known=harness({doc:document({letter:stored})});
 assert.deepEqual((await post(known,LETTER)).body.letter,stored);
 assert.equal(known.ai().length,0);
 const again=harness({doc:document({letter:stored})});
 assert.deepEqual((await post(again,LETTER,{again:true})).body.letter,stored);
 assert.equal(again.ai().length,0,'a letter read already is never read again');
 const cases=[
  [document({sensitive:true}),'sensitive'],
  [document({text:'Krankenkasse: Ihre Arbeitsunfähigkeitsbescheinigung für Herrn Muster liegt vor.'}),'sensitive'],
  [document({text:'Ihr neues Passwort lautet: Sommer2026!x'}),'credentials'],
  [document({text:'Ihr Bestätigungscode: 482913'}),'credentials'],
  [document({text:''}),'no_text'],
 ];
 for(const [doc,why] of cases){
  const h=harness({doc});
  const r=await post(h,LETTER);
  assert.equal(r.status,200,why);assert.equal(r.body.skipped,why);assert.equal(r.body.letter,null);
  assert.equal(h.ai().length,0,why);assert.equal(h.rpcs('record_usta_letter_v1').length,0,why);
 }
 const invoice=harness({doc:document({documentType:'invoice'})});
 assert.equal((await post(invoice,LETTER)).body.code,'not_a_letter');
 const demo=harness({demo:true});
 const d=await post(demo,LETTER);
 assert.equal(d.status,403);assert.equal(d.body.code,'demo_mode');assert.equal(demo.ai().length,0);
 const off=harness();
 const o=await post(off,LETTER,{},base);
 assert.equal(o.body.skipped,'model_off');assert.equal(off.ai().length,0);
});

test('letter/pdf: the reply by post as a PDF; nothing without a reply text',async()=>{
 const h=harness({doc:document({supplierName:'Gewerbeamt Beispielstadt',letter:{kind:'reply',status:'open',replyChannel:'letter',replySubject:'Aktenzeichen 32-1/2026',
  replyBody:'Sehr geehrte Damen und Herren,\n\nanbei der Lageplan.\n\nMit freundlichen Grüßen',masked:false}})});
 const r=await post(h,PDF);
 assert.equal(r.status,200);
 assert.equal(r.headers.get('content-type'),'application/pdf');
 assert.match(r.headers.get('content-disposition'),/^attachment; filename="Antwort \d{4}-\d{2}-\d{2}\.pdf"$/);
 assert.equal(new TextDecoder().decode(r.body.slice(0,5)),'%PDF-');
 assert.equal(h.ai().length,0);
 logsClean(h,['Gewerbeamt','Lageplan']);
 const none=harness({doc:document({letter:{kind:'file',status:'open',masked:false}})});
 assert.equal((await post(none,PDF)).body.code,'no_reply');
 const masked=harness({doc:document({letter:{kind:'reply',status:'open',replyBody:null,masked:true}})});
 assert.equal((await post(masked,PDF)).body.code,'demo_mode');
});

test('letterHasSecret: access data as letters print them; ordinary numbers are no secret',async()=>{
 const {letterHasSecret}=await loadModule('../src/ustaLettersApi.ts');
 for(const t of ['Ihr neues Passwort lautet: Sommer2026!x','Ihr Aktivierungscode: AB12-CD34','Die PIN 4821 gilt ab sofort','Ihr Bestätigungscode: 482913'])assert.equal(letterHasSecret(t),true,t);
 for(const t of ['Bitte ändern Sie Ihr Passwort regelmäßig.','Ihre Zugangsdaten für ELSTER erhalten Sie gesondert.','Rechnung Nr. 2026-114 vom 28.11.2026, Betrag 119,00 EUR',
  'Pinnwand 2026','Aktenzeichen 32-1/2026'])assert.equal(letterHasSecret(t),false,t);
});
