// Belege in the admin Worker (docs/BELEGE.md): uploads checked by their bytes and stored through the service role,
// status with the platform's setup, the outbox handlers that mail an approved document to the Lexware receipt address
// (once per send, idempotency key) and read receipts with the AI (Claude through the Anthropic API, off by default,
// receipts only: sensitive letters, letters and other documents never), and inbound mail through Cloudflare Email
// Routing. Mocked Supabase (REST, RPC, Storage), Resend and the Anthropic API; no network, nothing calls AWS. No log line
// carries document content, file names or addresses.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;
const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',DOC='bbbbbbbb-0000-4000-8000-00000000000b';
const env={PAYMENT_MODE:'live',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon',SUPABASE_SERVICE_ROLE_KEY:'service',
 RESEND_API_KEY:'re_key',DOCUMENTS_FROM:'Köfteman Belege <belege@platform.example>',DOCUMENT_INBOUND_DOMAIN:'belege.example',ASSETS:{fetch:()=>new Response('asset')}};
const ok=(v,status=200,headers={})=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json',...headers}});
const PDF=new TextEncoder().encode('%PDF-1.7\nGeheimer Rechnungsinhalt Metro\n');
const UBL='<?xml version="1.0"?><Invoice><cbc:ID>RE-9</cbc:ID><cbc:IssueDate>2026-10-02</cbc:IssueDate><cac:AccountingSupplierParty><cbc:Name>Strom AG</cbc:Name></cac:AccountingSupplierParty>'
 +'<cac:LegalMonetaryTotal><cbc:TaxInclusiveAmount>119.00</cbc:TaxInclusiveAmount></cac:LegalMonetaryTotal></Invoice>';
const document=(over={})=>({id:DOC,status:'approved',sendState:'queued',sendNo:1,sentNo:0,path:`${TENANT}/${DOC}.pdf`,fileName:'Rechnung Metro.pdf',
 mimeType:'application/pdf',sizeBytes:PDF.length,extractionStatus:'none',documentType:'invoice',supplierName:'Metro AG',invoiceNumber:'R-1',documentDate:'2026-10-01',totalCents:11900,currency:'EUR',...over});
const CONTEXT=(over={})=>({document:document(),receiptEmail:'abc@lexware.example',tenantName:'Köfteman',sender:{name:'Köfteman',email:null,replyTo:null},...over});
const job=(kind,over={})=>({id:'job-1',tenantId:TENANT,provider:kind==='document.mail'?'lexware_office':'document_ai',kind,subjectType:'accounting_document',subjectId:DOC,
 payload:kind==='document.mail'?{sendNo:1}:{},attempts:1,maxAttempts:8,leaseToken:'lease-1',...over});

const ANTHROPIC='api.anthropic.com';
// The platform's AI for receipts: Claude through the Anthropic API, switched on with DOCUMENT_AI_PROVIDER=anthropic and the
// owner's secret ANTHROPIC_API_KEY.
const aiEnv=(over={})=>({...env,DOCUMENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'sk-ant-test',...over});
const answer=fields=>ok({id:'m',type:'message',role:'assistant',model:'claude-sonnet-5-5',stop_reason:'end_turn',usage:{input_tokens:1500,output_tokens:400},
 content:[{type:'text',text:JSON.stringify(fields)}]});

function harness({role='owner',rpc={},storage={},resend,anthropic,claims={},hellocash}={}){
 const calls=[],objects=new Map([[`${TENANT}/${DOC}.pdf`,PDF]]);
 const defaults={
  register_accounting_document_v1:c=>ok({id:c.args.p_document_id,status:'review',extractionStatus:c.args.p_extraction?'done':'none',hints:[]}),
  get_accounting_document_settings_v1:()=>ok({receiptEmail:'abc@lexware.example',sendingEnabled:true,aiExtraction:false,
   inbound:{localPart:'koefteman-0123456789ab',enabled:true,senders:['inhaber@example.de']},canEdit:true}),
  claim_integration_jobs_v1:c=>ok((claims[c.args.p_provider]??[]).splice(0,c.args.p_limit)),
  finish_integration_job_v1:()=>ok('succeeded'),
  accounting_document_job_context_v1:()=>ok(CONTEXT()),
  record_accounting_document_sent_v1:()=>ok({}),record_accounting_document_send_failed_v1:()=>ok({}),record_accounting_document_extraction_v1:()=>ok({}),
  queue_waiting_accounting_documents_v1:()=>ok(0),
  ai_budget_allows_v1:()=>ok({allowed:true,reason:null,usedEur:1.2,budgetEur:30,resetsAt:'2026-12-01T00:00:00+01:00'}),
  record_ai_usage_v1:()=>ok({recorded:true,costEur:0.007,usedEur:1.21,budgetEur:30,paused:false}),
  accounting_inbound_route_v1:()=>ok({tenantId:TENANT,tenantActive:true,enabled:true,senders:['inhaber@example.de']}),
  receive_accounting_document_v1:c=>ok({id:c.args.p_document_id,duplicateDelivery:false,extractionStatus:'none'}),
  record_accounting_document_mail_v1:c=>ok({id:'mail-1',source:c.args.p_source,attachments:c.args.p_document_ids.map(id=>({id})),duplicateDelivery:false}),
 };
 const fetch=async(input,init={})=>{
  const url=new URL(String(input)),call={url,host:url.host,path:decodeURIComponent(url.pathname),method:init.method??'GET',headers:new Headers(init.headers??{}),body:init.body};
  calls.push(call);
  if(url.host==='supabase.mock'){
   if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1')return ok({tenantId:TENANT,userId:'user-1',role,tenantActive:true});
   if(url.pathname==='/storage/v1/bucket/accounting-documents'){
    assert.equal(call.headers.get('authorization'),'Bearer service');
    call.bucket=true;return storage.BUCKET?storage.BUCKET(call):ok({id:'accounting-documents',public:false});
   }
   if(url.pathname.startsWith('/storage/v1/object/')){
    assert.equal(call.headers.get('authorization'),'Bearer service','Storage is written and read with the service role');
    call.storage=`${call.method} ${call.path.replace('/storage/v1/object/','')}`;
    const custom=storage[call.storage.split(' ')[0]];if(custom)return custom(call);
    if(call.method==='POST'){const path=call.path.replace('/storage/v1/object/accounting-documents/','');objects.set(path,new Uint8Array(init.body));call.stored=path;return ok({Key:path})}
    if(call.method==='GET'){const bytes=objects.get(call.path.replace('/storage/v1/object/authenticated/accounting-documents/',''));return bytes?new Response(bytes):ok({error:'not_found'},400)}
    if(call.method==='DELETE'){call.removed=JSON.parse(init.body).prefixes;return ok([])}
   }
   call.rpc=url.pathname.split('/').pop();call.args=JSON.parse(init.body);
   const member=call.rpc==='get_accounting_document_settings_v1';
   assert.equal(call.headers.get('authorization'),member?'Bearer jwt':'Bearer service',`${call.rpc} runs as ${member?'the caller':'the service role'}`);
   const handler=rpc[call.rpc]??defaults[call.rpc];
   if(!handler)throw Error('unexpected rpc '+call.rpc);
   return handler(call);
  }
  if(url.host==='api.resend.com'){call.mail=JSON.parse(init.body);return resend?resend(call):ok({id:'re_1'})}
  if(url.host===ANTHROPIC){call.ai=JSON.parse(init.body);return anthropic(call)}
  if(url.host==='myhellocash.com'&&hellocash){call.hellocash=call.path.replace('/api/v2','');return hellocash(call)}
  throw Error('unexpected host '+url.host);
 };
 return {calls,fetch,objects,rpcs:name=>calls.filter(c=>c.rpc===name).map(c=>c.args),mails:()=>calls.filter(c=>c.mail)};
}
const SECRETS=/Geheimer|Rechnung Metro|Metro AG|abc@lexware|inhaber@example|example\.de|Strom AG|Anbei|Mustermann|Lieferschein|weiss-kuehn|grossmarkt/i;
async function capture(h,fn){
 const prev=globalThis.fetch,logs=[],keep={log:console.log,warn:console.warn,error:console.error};
 globalThis.fetch=h.fetch;for(const level of ['log','warn','error'])console[level]=(...a)=>logs.push(a.map(String).join(' '));
 try{return {result:await fn(),logs}}finally{globalThis.fetch=prev;Object.assign(console,keep);assert.doesNotMatch(logs.join('\n'),SECRETS,'no document content, name or address in the logs')}
}
function waiting(){const promises=[];return {ctx:{waitUntil:p=>promises.push(p)},done:()=>Promise.all(promises)}}
async function upload(h,{bytes=PDF,name='Rechnung März.pdf',type='application/pdf',fields={},headers={},testEnv=env}={}){
 const form=new FormData();
 for(const [k,v] of Object.entries({tenantId:TENANT,source:'admin_ui',...fields}))form.set(k,v);
 if(bytes)form.set('file',new File([bytes],name,{type}));
 const w=waiting();
 const {result}=await capture(h,async()=>{
  const response=await worker.fetch(new Request('https://admin.example/api/documents/upload',{method:'POST',headers:{authorization:'Bearer jwt',...headers},body:form}),testEnv,w.ctx);
  await w.done();
  return {status:response.status,body:await response.json()};
 });
 return result;
}
async function post(h,path,body={},testEnv=env){
 const {result}=await capture(h,async()=>{
  const response=await worker.fetch(new Request(`https://admin.example${path}`,{method:'POST',headers:{authorization:'Bearer jwt','content-type':'application/json'},
   body:JSON.stringify({tenantId:TENANT,source:'admin_ui',...body})}),testEnv);
  return {status:response.status,body:await response.json()};
 });
 return result;
}

test('only owners and admins reach the Belege routes; nothing is stored or sent otherwise',async()=>{
 for(const role of ['staff','cashier','kitchen','driver',null]){
  const h=harness({role});
  assert.equal((await upload(h)).status,403,`${role} upload`);
  assert.equal((await post(h,'/api/documents/status')).status,403,`${role} status`);
  assert.equal((await post(h,'/api/documents/run')).status,403,`${role} run`);
  assert.equal(h.calls.filter(c=>c.rpc||c.storage||c.mail).length,0,role);
 }
 const anonymous=await capture(harness(),()=>worker.fetch(new Request('https://admin.example/api/documents/upload',{method:'POST',body:new FormData()}),env));
 assert.equal(anonymous.result.status,401);
});

test('upload: type from the bytes, original stored by the service role under <tenant>/<id>.<ext>, registered with hash and safe name',async()=>{
 const h=harness();
 const r=await upload(h,{type:'image/png'});
 assert.equal(r.status,201,JSON.stringify(r.body));
 const [args]=h.rpcs('register_accounting_document_v1');
 assert.match(args.p_path,new RegExp(`^${TENANT}/[0-9a-f-]{36}\\.pdf$`));
 assert.equal(args.p_path,`${TENANT}/${args.p_document_id}.pdf`);
 assert.deepEqual([args.p_actor_user_id,args.p_tenant_id,args.p_mime_type,args.p_size_bytes,args.p_file_name,args.p_extraction,args.p_source],
  ['user-1',TENANT,'application/pdf',PDF.length,'Rechnung März.pdf',null,'admin_ui']);
 assert.deepEqual([args.p_sensitive,args.p_ai_ready],[false,false],'not sensitive; the platform AI is not set up here');
 assert.equal(args.p_sha256,(await import('node:crypto')).createHash('sha256').update(PDF).digest('hex'));
 const stored=h.calls.find(c=>c.stored);
 assert.equal(stored.headers.get('content-type'),'application/pdf','stored with the sniffed type, not the declared one');
 assert.equal(stored.headers.get('x-upsert'),'false','an original is never overwritten');
 assert.deepEqual(h.objects.get(args.p_path),PDF);
});

test('upload: the uploader says Beleg (default) or Brief; anything else is refused before the file is stored',async()=>{
 const plain=harness();
 assert.equal((await upload(plain,{testEnv:aiEnv()})).status,201);
 assert.equal(plain.rpcs('register_accounting_document_v1')[0].p_document_type,'receipt_unspecified','Beleg (kind open) by default');
 const letter=harness();
 assert.equal((await upload(letter,{fields:{documentType:'letter'},testEnv:aiEnv()})).status,201);
 assert.equal(letter.rpcs('register_accounting_document_v1')[0].p_document_type,'letter');
 for(const documentType of ['invoice','receipt','','bill']){
  const bad=harness();
  assert.equal((await upload(bad,{fields:{documentType},testEnv:aiEnv()})).status,400,documentType);
  assert.equal(bad.calls.filter(c=>c.storage||c.rpc==='register_accounting_document_v1').length,0,documentType);
 }
});

test('upload: a sensitive letter (marked by the uploader or named like one) is registered as sensitive; the platform AI state comes along',async()=>{
 const marked=harness();
 assert.equal((await upload(marked,{fields:{sensitive:'true'},testEnv:aiEnv()})).status,201);
 assert.deepEqual([marked.rpcs('register_accounting_document_v1')[0].p_sensitive,marked.rpcs('register_accounting_document_v1')[0].p_ai_ready],[true,true]);
 const named=harness();
 await upload(named,{name:'Scan AU-Bescheinigung.pdf'});
 assert.equal(named.rpcs('register_accounting_document_v1')[0].p_sensitive,true);
 const plain=harness();
 await upload(plain,{fields:{sensitive:'false'},testEnv:aiEnv()});
 assert.deepEqual([plain.rpcs('register_accounting_document_v1')[0].p_sensitive,plain.rpcs('register_accounting_document_v1')[0].p_ai_ready],[false,true]);
});

test('upload: e-invoice XML brings its fields; refused files never reach Storage',async()=>{
 const h=harness();
 assert.equal((await upload(h,{bytes:new TextEncoder().encode(UBL),name:'rechnung.xml',type:'text/xml'})).status,201);
 const [args]=h.rpcs('register_accounting_document_v1');
 assert.equal(args.p_mime_type,'application/xml');
 assert.deepEqual([args.p_extraction.supplierName,args.p_extraction.invoiceNumber,args.p_extraction.totalCents],['Strom AG','RE-9',11900]);
 const cases=[
  [new TextEncoder().encode('<html><script>alert(1)</script></html>'),'x.pdf',415,'xml_not_invoice'],
  [new TextEncoder().encode('%PDF-1.7 /OpenAction << /S /JavaScript /JS (x) >>'),'x.pdf',415,'pdf_active_content'],
  [new Uint8Array([0,0,0,0x18,...new TextEncoder().encode('ftypheic'),0,0]),'IMG_1.HEIC',415,'heic'],
  [new Uint8Array([0x4d,0x5a,0x90]),'virus.pdf',415,'unsupported_type'],
  [new Uint8Array(0),'leer.pdf',415,'empty'],
 ];
 for(const [bytes,name,status,code] of cases){
  const c=harness();
  const r=await upload(c,{bytes,name});
  assert.deepEqual([r.status,r.body.code],[status,code],name);
  assert.ok(r.body.error,name);
  assert.equal(c.calls.filter(x=>x.storage||x.rpc==='register_accounting_document_v1').length,0,name);
 }
 const noFile=harness();
 assert.equal((await upload(noFile,{bytes:null})).status,400);
 // The request may carry an Outlook mail of up to 25 MB; any other original stays at 10 MB.
 const big=harness();
 assert.equal((await upload(big,{headers:{'content-length':String(26*1024*1024)}})).status,413);
 const bigPdf=harness();
 const r11=await upload(bigPdf,{bytes:new Uint8Array([...new TextEncoder().encode('%PDF-1.7\n'),...new Uint8Array(10*1024*1024)])});
 assert.deepEqual([r11.status,r11.body.code],[413,'too_large']);
 assert.equal(bigPdf.calls.filter(x=>x.storage).length,0);
});

test('upload: a refused registration removes the stored original and answers in German',async()=>{
 const h=harness({rpc:{register_accounting_document_v1:()=>ok({code:'22023',hint:'invalid_file',message:'details'},400)}});
 const r=await upload(h);
 assert.deepEqual([r.status,r.body.code],[400,'invalid_file']);
 const stored=h.calls.find(c=>c.stored).stored;
 assert.deepEqual(h.calls.find(c=>c.removed).removed,[stored]);
 const failing=harness({storage:{POST:()=>ok({error:'boom'},500)}});
 const failed=await upload(failing);
 assert.deepEqual([failed.status,failed.body.code],[502,'storage_failed']);
 assert.match(failed.body.error,/Fehler 500/);
 assert.equal(failing.rpcs('register_accounting_document_v1').length,0);
});

test('upload: Storage refusals name the concrete reason (production 2026-10-22: the bucket was missing) and the log carries the code',async()=>{
 // The answer production gave: 400 with Storage's NoSuchBucket.
 const NO_BUCKET=()=>ok({statusCode:'404',code:'NoSuchBucket',error:'Bucket not found',message:'Bucket not found'},400);
 const cases=[
  [NO_BUCKET,503,'storage_missing',/Speicher für Belege ist auf dem Server noch nicht angelegt/,'storage_missing:NoSuchBucket'],
  [()=>ok({statusCode:'404',error:'Bucket not found',message:'Bucket not found'},400),503,'storage_missing',/noch nicht angelegt/,'storage_missing:Bucket_not_found'],
  [()=>ok({statusCode:'403',error:'Unauthorized',message:'invalid signature'},403),503,'storage_forbidden',/nicht beschreiben/,'storage_forbidden:Unauthorized'],
  [()=>ok({statusCode:'413',error:'Payload too large',message:'The object exceeded the maximum allowed size'},413),413,'too_large',/größer als 10 MB/,'too_large:Payload_too_large'],
  [()=>ok({statusCode:'415',error:'invalid_mime_type',message:'mime type image/jpeg is not supported'},415),415,'storage_type',/nimmt diesen Dateityp nicht an/,'storage_type:invalid_mime_type'],
  [()=>{throw new TypeError('fetch failed')},503,'storage_unreachable',/nicht erreichbar/,'storage_unreachable'],
 ];
 for(const [respond,status,code,message,reason] of cases){
  const h=harness({storage:{POST:respond}});
  const form=new FormData();form.set('tenantId',TENANT);form.set('source','admin_ui');form.set('file',new File([PDF],'Rechnung März.pdf',{type:'application/pdf'}));
  const {result,logs}=await capture(h,async()=>{const r=await worker.fetch(new Request('https://admin.example/api/documents/upload',{method:'POST',headers:{authorization:'Bearer jwt'},body:form}),env,waiting().ctx);
   return {status:r.status,body:await r.json()}});
  assert.deepEqual([result.status,result.body.code],[status,code],code);
  assert.match(result.body.error,message,code);
  assert.doesNotMatch(result.body.error,/^Die Datei konnte nicht gespeichert werden/,'no generic message');
  assert.ok(logs.some(l=>l.includes('"route":"/api/documents/upload"')&&l.includes(`"reason":"${reason}"`)),logs.join('\n'));
  assert.equal(h.rpcs('register_accounting_document_v1').length,0,code);
 }
});

test('status: the tenant\'s settings read under the caller, plus the platform setup and the full inbound address',async()=>{
 const r=await post(harness(),'/api/documents/status');
 assert.equal(r.status,200);
 assert.equal(r.body.platform.ai,null,'AI is off by default');
 assert.equal(r.body.inboundAddress,'koefteman-0123456789ab@belege.example');
 assert.equal(r.body.senderAddress,'belege@platform.example','the address to release in Lexware');
 assert.deepEqual([r.body.platform.mailConfigured,r.body.platform.aiConfigured,r.body.platform.inboundDomain,r.body.platform.storageReady],[true,false,'belege.example',true]);
 // The bucket is missing (Belege migration not applied) or Storage does not answer.
 const missing=await post(harness({storage:{BUCKET:()=>ok({statusCode:'404',code:'NoSuchBucket',error:'Bucket not found'},400)}}),'/api/documents/status');
 assert.deepEqual([missing.status,missing.body.platform.storageReady],[200,false]);
 const unknown=await post(harness({storage:{BUCKET:()=>ok({message:'boom'},500)}}),'/api/documents/status');
 assert.equal(unknown.body.platform.storageReady,null);
 // The Belege RPCs are not there at all: said plainly instead of a generic error.
 const notInstalled=await post(harness({rpc:{get_accounting_document_settings_v1:()=>ok({code:'PGRST202',message:'Could not find the function'},404)}}),'/api/documents/status');
 assert.deepEqual([notInstalled.status,notInstalled.body.code],[503,'not_installed']);
 assert.match(notInstalled.body.error,/Datenbank-Update der Plattform fehlt/);
 assert.ok(r.body.platform.categories.includes('Lebensmittel')&&r.body.platform.categories.includes('Wareneinkauf'));
 const bare=await post(harness(),'/api/documents/status',{},{...env,DOCUMENT_INBOUND_DOMAIN:undefined,RESEND_API_KEY:undefined});
 assert.deepEqual([bare.body.inboundAddress,bare.body.platform.mailConfigured,bare.body.platform.inboundDomain],[null,false,null]);
 const own=await post(harness({rpc:{get_accounting_document_settings_v1:()=>ok({receiptEmail:null,inbound:null,tenantSenderEmail:'belege@koefteman.example'})}}),'/api/documents/status');
 assert.equal(own.body.senderAddress,'belege@koefteman.example','the tenant\'s verified sender wins');
 const ai=await post(harness(),'/api/documents/status',{},aiEnv());
 assert.deepEqual([ai.body.platform.aiConfigured,ai.body.platform.ai],[true,{provider:'anthropic',service:'Claude (Anthropic API)',model:'claude-sonnet-5-5',location:'außerhalb der EU (Anthropic, global)'}]);
 assert.doesNotMatch(JSON.stringify(ai.body),/sk-ant/,'the key never reaches the admin');
 assert.equal((await post(harness(),'/api/documents/status',{},aiEnv({DOCUMENT_AI_MODEL:'claude-opus-5-5'}))).body.platform.ai.model,'claude-opus-5-5');
 // Off by default; on only with anthropic and the key. Vertex is not available yet; the former Bedrock/Textract settings switch nothing on.
 for(const over of [{DOCUMENT_AI_PROVIDER:undefined},{DOCUMENT_AI_PROVIDER:'off'},{ANTHROPIC_API_KEY:undefined},{DOCUMENT_AI_PROVIDER:'vertex'},{DOCUMENT_AI_PROVIDER:'bedrock'},
  {DOCUMENT_AI_PROVIDER:'textract'},{DOCUMENT_AI_MODEL:'anthropic.claude-sonnet-5-5'}]){
  const off=await post(harness(),'/api/documents/status',{},aiEnv(over));
  assert.deepEqual([off.body.platform.aiConfigured,off.body.platform.ai],[false,null],JSON.stringify(over));
 }
});

async function runJobs(h,testEnv=env){
 return post(h,'/api/documents/run',{},testEnv);
}

test('mail job: one mail to the receipt address with the original attached and the idempotency key of the send, then recorded as sent',async()=>{
 const h=harness({claims:{lexware_office:[job('document.mail')]}});
 const r=await runJobs(h);
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(r.body.mail.claimed,1);
 const [mail]=h.mails();
 assert.equal(mail.headers.get('idempotency-key'),`accounting-document/${DOC}/1`);
 assert.deepEqual(mail.mail.to,['abc@lexware.example']);
 assert.equal(mail.mail.from,'Köfteman Belege <belege@platform.example>','platform sender without a verified tenant sender');
 assert.equal(mail.mail.subject,'Beleg: Metro AG, Nr. R-1, 01.10.2026, 119,00 €');
 assert.deepEqual(mail.mail.attachments,[{filename:'Rechnung Metro.pdf',content:Buffer.from(PDF).toString('base64'),content_type:'application/pdf'}]);
 assert.deepEqual(h.rpcs('record_accounting_document_sent_v1'),[{p_tenant_id:TENANT,p_document_id:DOC,p_send_no:1,p_to:'abc@lexware.example'}]);
 assert.equal(h.rpcs('finish_integration_job_v1')[0].p_outcome,'succeeded');
 const claims=h.rpcs('claim_integration_jobs_v1');
 assert.deepEqual(claims.map(c=>[c.p_provider,c.p_tenant_id]),[['lexware_office',TENANT],['document_ai',TENANT]],'this tenant only; open extractions are closed');
 assert.equal(h.calls.filter(c=>c.host===ANTHROPIC).length,0,'no AI without the platform configuration');
 // The tenant's own verified sender wins.
 const own=harness({claims:{lexware_office:[job('document.mail')]},rpc:{accounting_document_job_context_v1:()=>ok(CONTEXT({sender:{name:'Köfteman',email:'belege@koefteman.example',replyTo:'chef@koefteman.example'}}))}});
 await runJobs(own);
 assert.equal(own.mails()[0].mail.from,'"Köfteman" <belege@koefteman.example>');
 assert.equal(own.mails()[0].mail.reply_to,'chef@koefteman.example');
});

test('mail job: never a second mail for a delivered send, nothing for a reopened document or a letter',async()=>{
 for(const [doc,outcome] of [[document({sentNo:1,status:'sent',sendState:null}),'skipped'],[document({status:'review',sendState:null}),'cancelled'],[document({documentType:'letter'}),'cancelled'],[null,'cancelled']]){
  const h=harness({claims:{lexware_office:[job('document.mail')]},rpc:{accounting_document_job_context_v1:()=>ok(CONTEXT({document:doc}))}});
  await runJobs(h);
  assert.equal(h.mails().length,0,outcome);
  assert.equal(h.rpcs('finish_integration_job_v1')[0].p_outcome,outcome);
 }
});

test('mail job failures: rejected stops the send for a human, outages retry, the last attempt stops, rate limits wait',async()=>{
 const run=async(resend,over={})=>{const h=harness({resend,claims:{lexware_office:[job('document.mail',over)]}});await runJobs(h);
  return {finish:h.rpcs('finish_integration_job_v1')[0],failed:h.rpcs('record_accounting_document_send_failed_v1'),sent:h.rpcs('record_accounting_document_sent_v1')}};
 let r=await run(()=>ok({name:'validation_error',message:'Invalid `to` field abc@lexware.example'},422));
 assert.deepEqual([r.finish.p_outcome,r.finish.p_error_code,r.failed[0].p_final,r.sent.length],['failed','resend_422_validation_error',true,0]);
 assert.doesNotMatch(JSON.stringify(r),/abc@lexware/,'provider body not stored');
 r=await run(()=>ok({},503));
 assert.deepEqual([r.finish.p_outcome,r.failed[0].p_final],['retry',false]);
 r=await run(()=>ok({},503),{attempts:8});
 assert.deepEqual([r.finish.p_outcome,r.failed[0].p_final],['retry',true]);
 r=await run(()=>ok({name:'rate_limit_exceeded'},429,{'retry-after':'7'}));
 assert.deepEqual([r.finish.p_outcome,r.finish.p_retry_after_seconds,r.failed.length],['deferred',7,0]);
 const missing=harness({claims:{lexware_office:[job('document.mail')]}});missing.objects.clear();
 await runJobs(missing);
 assert.deepEqual([missing.rpcs('finish_integration_job_v1')[0].p_error_code,missing.mails().length],['original_missing',0]);
});

test('extraction job: Claude reads the receipt through the Anthropic API (key from the secret, model from config), suggestions and text are recorded; refusals and oversize files leave the fields to a human',async()=>{
 const pending=document({status:'review',sendState:null,sendNo:0,extractionStatus:'pending'});
 const ctx=over=>({accounting_document_job_context_v1:()=>ok(CONTEXT({document:{...pending,...over}}))});
 const h=harness({rpc:ctx({}),claims:{document_ai:[job('document.extract')]},anthropic:()=>answer({supplierName:'Metro AG',invoiceNumber:'R-1',documentDate:'2026-10-01',
  currency:'EUR',totalCents:11900,netCents:10000,vatCents:1900,vatRates:[19],category:'Lebensmittel',documentType:'invoice',confidence:0.9,language:'de',pages:['Metro AG\nRechnung R-1','Summe 119,00']})});
 const r=await runJobs(h,aiEnv());
 assert.equal(r.body.extract.claimed,1);
 const sent=h.calls.filter(c=>c.host===ANTHROPIC);
 assert.deepEqual(sent.map(c=>`${c.method} ${c.path}`),['POST /v1/messages']);
 assert.equal(sent[0].headers.get('x-api-key'),'sk-ant-test');
 assert.equal(sent[0].ai.model,'claude-sonnet-5-5');
 assert.equal(sent[0].ai.messages[0].content[0].source.data,Buffer.from(PDF).toString('base64'));
 assert.doesNotMatch(JSON.stringify(sent[0].ai),/Rechnung Metro|Köfteman|abc@lexware|TENANT|aaaaaaaa-/,'no file name, tenant or address leaves with the receipt');
 const [recorded]=h.rpcs('record_accounting_document_extraction_v1');
 assert.equal(recorded.p_status,'done');
 assert.deepEqual([recorded.p_result.supplierName,recorded.p_result.totalCents,recorded.p_result.category,recorded.p_result.provider],['Metro AG',11900,'Lebensmittel','anthropic']);
 assert.deepEqual([recorded.p_text,recorded.p_text_pages,recorded.p_text_language,recorded.p_text_engine],['Metro AG\nRechnung R-1\fSumme 119,00',2,'de','anthropic:claude-sonnet-5-5'],'the text of each page comes along');
 assert.equal(h.rpcs('claim_integration_jobs_v1').find(c=>c.p_provider==='document_ai').p_lease_seconds,300);
 const opus=harness({rpc:ctx({}),claims:{document_ai:[job('document.extract')]},anthropic:()=>answer({supplierName:'Metro AG'})});
 await runJobs(opus,aiEnv({DOCUMENT_AI_MODEL:'claude-opus-5-5'}));
 assert.equal(opus.calls.find(c=>c.host===ANTHROPIC).ai.model,'claude-opus-5-5','the model from config');
 // Extractions are claimed one at a time: the lease of a later one starts when it starts, not with the first.
 const two=harness({rpc:ctx({}),claims:{document_ai:[job('document.extract'),job('document.extract',{id:'job-2',leaseToken:'lease-2'})]},
  anthropic:()=>answer({supplierName:'Metro AG',pages:['Metro AG']})});
 const both=await runJobs(two,aiEnv());
 assert.equal(both.body.extract.claimed,2);
 assert.deepEqual(two.rpcs('claim_integration_jobs_v1').filter(c=>c.p_provider==='document_ai').map(c=>[c.p_limit,c.p_lease_seconds]),[[1,300],[1,300],[1,300]]);
 const order=two.calls.filter(c=>['claim_integration_jobs_v1','finish_integration_job_v1'].includes(c.rpc)&&(c.rpc!=='claim_integration_jobs_v1'||c.args.p_provider==='document_ai'))
  .map(c=>c.rpc==='finish_integration_job_v1'?`finish ${c.args.p_lease_token}`:'claim');
 assert.deepEqual(order,['claim','finish lease-1','claim','finish lease-2','claim']);

 const refused=harness({rpc:ctx({}),claims:{document_ai:[job('document.extract')]},anthropic:()=>ok({type:'error',error:{type:'invalid_request_error',message:'Geheimer'}},400)});
 await runJobs(refused,aiEnv());
 assert.deepEqual([refused.rpcs('record_accounting_document_extraction_v1')[0].p_status,refused.rpcs('finish_integration_job_v1')[0].p_outcome],['failed','failed']);
 const big=harness({rpc:ctx({mimeType:'image/jpeg',sizeBytes:6*1024*1024}),claims:{document_ai:[job('document.extract')]},anthropic:()=>assert.fail('not sent')});
 await runJobs(big,aiEnv());
 assert.equal(big.rpcs('record_accounting_document_extraction_v1')[0].p_status,'unsupported','not readable by the AI: the text is not queued again');
 const edited=harness({rpc:ctx({status:'approved'}),claims:{document_ai:[job('document.extract')]},anthropic:()=>assert.fail('not sent')});
 await runJobs(edited,aiEnv());
 assert.equal(edited.rpcs('finish_integration_job_v1')[0].p_outcome,'skipped');
 // An approved invoice whose text waits for the AI is still read (for its text only; the database keeps its fields).
 const filed=harness({rpc:ctx({status:'approved',extractionStatus:'none',textStatus:'pending'}),claims:{document_ai:[job('document.extract')]},
  anthropic:()=>answer({supplierName:'Metro AG',pages:['Rechnung']})});
 await runJobs(filed,aiEnv());
 assert.deepEqual(filed.rpcs('record_accounting_document_extraction_v1').map(c=>[c.p_status,c.p_text,c.p_text_pages]),[['done','Rechnung',1]]);
 const busy=harness({rpc:ctx({}),claims:{document_ai:[job('document.extract')]},anthropic:()=>ok({type:'error',error:{type:'rate_limit_error'}},429,{'retry-after':'30'})});
 await runJobs(busy,aiEnv());
 assert.deepEqual([busy.rpcs('finish_integration_job_v1')[0].p_outcome,busy.rpcs('finish_integration_job_v1')[0].p_retry_after_seconds],['deferred',30]);
 // A wrong key or a used-up spend limit: retried, and the operator sees why.
 const unpaid=harness({rpc:ctx({}),claims:{document_ai:[job('document.extract')]},anthropic:()=>ok({type:'error',error:{type:'billing_error',message:'x'}},402)});
 const {logs}=await capture(unpaid,()=>worker.fetch(new Request('https://admin.example/api/documents/run',{method:'POST',headers:{authorization:'Bearer jwt',
  'content-type':'application/json'},body:JSON.stringify({tenantId:TENANT,source:'admin_ui'})}),aiEnv()));
 assert.deepEqual([unpaid.rpcs('finish_integration_job_v1')[0].p_outcome,unpaid.rpcs('finish_integration_job_v1')[0].p_error_code],['retry','anthropic_402']);
 assert.match(logs.join('\n'),/"event":"document_ai".*"outcome":"unavailable".*"reason":"anthropic_402"/);
 assert.doesNotMatch(logs.join('\n'),/sk-ant/,'the key is never logged');
});

test('extraction job: the AI budget is asked before a receipt leaves and the billed tokens are recorded after; a used-up budget waits and sends nothing',async()=>{
 const pending=document({status:'review',sendState:null,sendNo:0,extractionStatus:'pending'});
 const ctx={accounting_document_job_context_v1:()=>ok(CONTEXT({document:pending}))};
 const h=harness({rpc:ctx,claims:{document_ai:[job('document.extract',{attempts:2})]},anthropic:()=>answer({supplierName:'Metro AG',pages:['Metro AG']})});
 await runJobs(h,aiEnv());
 assert.deepEqual(h.rpcs('ai_budget_allows_v1'),[{p_tenant_id:TENANT}]);
 assert.deepEqual(h.rpcs('record_ai_usage_v1'),[{p_tenant_id:TENANT,p_feature:'receipt',p_model:'anthropic:claude-sonnet-5-5',p_input_tokens:1500,p_output_tokens:400,p_request_id:'job-1:2'}]);
 const order=h.calls.filter(c=>['ai_budget_allows_v1','record_ai_usage_v1','record_accounting_document_extraction_v1'].includes(c.rpc)||c.host===ANTHROPIC).map(c=>c.rpc??'anthropic');
 assert.deepEqual(order,['ai_budget_allows_v1','anthropic','record_ai_usage_v1','record_accounting_document_extraction_v1'],'guard first, usage right after the paid call');
 assert.equal(h.rpcs('finish_integration_job_v1')[0].p_outcome,'succeeded');

 // Budget used up: nothing is read or sent; the job waits until the budget month ends (at most an hour) and pauses the tenant's readings.
 const resetsAt=new Date(Date.now()+30*60*1000).toISOString();
 const paused=harness({rpc:{...ctx,ai_budget_allows_v1:()=>ok({allowed:false,reason:'budget_exhausted',message:'Das KI-Budget für diesen Monat ist aufgebraucht (30.00 von 30.00 €).',resetsAt})},
  claims:{document_ai:[job('document.extract')]},anthropic:()=>assert.fail('sent past the budget')});
 await runJobs(paused,aiEnv());
 const [finished]=paused.rpcs('finish_integration_job_v1');
 assert.deepEqual([finished.p_outcome,finished.p_error_code],['deferred','budget_exhausted']);
 assert.ok(finished.p_retry_after_seconds>1700&&finished.p_retry_after_seconds<=1800,String(finished.p_retry_after_seconds));
 assert.equal(paused.calls.filter(c=>c.storage).length,0,'the original is not even read');
 assert.deepEqual([paused.rpcs('record_accounting_document_extraction_v1').length,paused.rpcs('record_ai_usage_v1').length],[0,0]);
 // The guard cannot be asked (database down, migration missing): nothing is sent, the attempt is retried.
 const blind=harness({rpc:{...ctx,ai_budget_allows_v1:()=>ok({message:'boom'},500)},claims:{document_ai:[job('document.extract')]},anthropic:()=>assert.fail('sent without the guard')});
 await runJobs(blind,aiEnv());
 assert.equal(blind.rpcs('finish_integration_job_v1')[0].p_outcome,'retry');

 // A refused answer was billed: its tokens are recorded although the fields go to a human.
 const refused=harness({rpc:ctx,claims:{document_ai:[job('document.extract')]},anthropic:()=>ok({id:'m',type:'message',role:'assistant',model:'claude-sonnet-5-5',
  stop_reason:'refusal',content:[],usage:{input_tokens:900,output_tokens:3}})});
 await runJobs(refused,aiEnv());
 assert.deepEqual(refused.rpcs('record_ai_usage_v1').map(c=>[c.p_feature,c.p_input_tokens,c.p_output_tokens]),[['receipt',900,3]]);
 assert.deepEqual(refused.rpcs('record_accounting_document_extraction_v1').map(c=>c.p_status),['failed']);
 // Recording fails: the paid reading is kept, the operator sees it in the log (no content, no key).
 const unrecorded=harness({rpc:{...ctx,record_ai_usage_v1:()=>ok({message:'boom'},500)},claims:{document_ai:[job('document.extract')]},anthropic:()=>answer({supplierName:'Metro AG'})});
 const {logs}=await capture(unrecorded,()=>worker.fetch(new Request('https://admin.example/api/documents/run',{method:'POST',headers:{authorization:'Bearer jwt',
  'content-type':'application/json'},body:JSON.stringify({tenantId:TENANT,source:'admin_ui'})}),aiEnv()));
 assert.deepEqual([unrecorded.rpcs('finish_integration_job_v1')[0].p_outcome,unrecorded.rpcs('record_accounting_document_extraction_v1')[0].p_status],['succeeded','done']);
 assert.match(logs.join('\n'),/"event":"document_ai".*"outcome":"usage_not_recorded"/);
 // Letters and sensitive letters never ask the budget either: nothing is about to be sent.
 const letter=harness({rpc:{accounting_document_job_context_v1:()=>ok(CONTEXT({document:{...pending,documentType:'letter'}}))},claims:{document_ai:[job('document.extract')]}});
 await runJobs(letter,aiEnv());
 assert.equal(letter.rpcs('ai_budget_allows_v1').length,0);
});

test('extraction job: only classified receipts leave; a sensitive letter, a letter, another document or an unclassified document is never sent and keeps its text for the device; without the platform AI open extractions end for manual entry',async()=>{
 const pending=document({status:'review',sendState:null,sendNo:0,extractionStatus:'pending',textStatus:'pending'});
 const ctx=over=>({accounting_document_job_context_v1:()=>ok(CONTEXT({document:{...pending,...over}}))});
 const sensitive=harness({rpc:ctx({sensitive:true}),claims:{document_ai:[job('document.extract')]},anthropic:()=>assert.fail('not sent')});
 await runJobs(sensitive,aiEnv());
 assert.deepEqual([sensitive.rpcs('finish_integration_job_v1')[0].p_outcome,sensitive.rpcs('finish_integration_job_v1')[0].p_error_code],['cancelled','sensitive']);
 assert.equal(sensitive.calls.filter(c=>c.storage).length,0,'the original is not even read');
 for(const [over,code] of [[{documentType:'letter'},'not_receipt'],[{documentType:'document'},'not_receipt'],[{documentType:null,fileName:'Krankmeldung Oktober.pdf'},'sensitive']]){
  const kept=harness({rpc:ctx(over),claims:{document_ai:[job('document.extract')]},anthropic:()=>assert.fail('not sent')});
  await runJobs(kept,aiEnv());
  assert.deepEqual([kept.rpcs('finish_integration_job_v1')[0].p_outcome,kept.rpcs('finish_integration_job_v1')[0].p_error_code],['skipped',code],JSON.stringify(over));
  assert.deepEqual(kept.rpcs('record_accounting_document_extraction_v1').map(c=>c.p_status),['unsupported'],'fields by hand, text by the device; not queued again');
  assert.equal(kept.calls.filter(c=>c.storage||c.host===ANTHROPIC).length,0,'the original is not even read');
 }
 // Not classified yet (an inbound mail attachment): never sent; it waits until someone classifies it.
 const unclassified=harness({rpc:ctx({documentType:null}),claims:{document_ai:[job('document.extract')]},anthropic:()=>assert.fail('not sent')});
 await runJobs(unclassified,aiEnv());
 assert.deepEqual([unclassified.rpcs('finish_integration_job_v1')[0].p_outcome,unclassified.rpcs('finish_integration_job_v1')[0].p_error_code],['skipped','unclassified']);
 assert.deepEqual(unclassified.rpcs('record_accounting_document_extraction_v1').map(c=>c.p_status),['unavailable'],'waits for its classification');
 assert.equal(unclassified.calls.filter(c=>c.storage||c.host===ANTHROPIC).length,0,'the original is not even read');
 assert.equal(unclassified.rpcs('ai_budget_allows_v1').length,0);
 // A receipt is sent only when the provider switch is on.
 const receipt=harness({rpc:ctx({documentType:'receipt'}),claims:{document_ai:[job('document.extract')]},anthropic:()=>answer({documentType:'receipt',pages:['Bon']})});
 await runJobs(receipt,aiEnv());
 assert.deepEqual(receipt.rpcs('record_accounting_document_extraction_v1').map(c=>c.p_status),['done']);
 assert.equal(receipt.calls.filter(c=>c.host===ANTHROPIC).length,1);
 const switchedOff=harness({rpc:ctx({documentType:'receipt'}),claims:{document_ai:[job('document.extract')]},anthropic:()=>assert.fail('not sent')});
 await runJobs(switchedOff,{...aiEnv(),DOCUMENT_AI_PROVIDER:'off'});
 assert.equal(switchedOff.calls.filter(c=>c.host===ANTHROPIC).length,0,'switch off: nothing sent');

 const off=harness({rpc:ctx({}),claims:{document_ai:[job('document.extract')]}});
 await runJobs(off);
 assert.deepEqual(off.rpcs('record_accounting_document_extraction_v1').map(c=>c.p_status),['unavailable']);
 assert.deepEqual([off.rpcs('finish_integration_job_v1')[0].p_outcome,off.rpcs('finish_integration_job_v1')[0].p_error_code],['cancelled','not_configured']);
});

test('a job that breaks on its last attempt still closes the document: the send stops, the extraction fails',async()=>{
 const broken=()=>ok({message:'boom'},500);
 const pending=document({status:'review',sendState:null,sendNo:0,extractionStatus:'pending'});
 for(const attempts of [3,8]){
  const mail=harness({rpc:{record_accounting_document_sent_v1:broken},claims:{lexware_office:[job('document.mail',{attempts})]}});
  await runJobs(mail);
  assert.equal(mail.rpcs('finish_integration_job_v1')[0].p_outcome,'retry');
  const closed=mail.rpcs('record_accounting_document_send_failed_v1');
  assert.deepEqual(closed.map(c=>[c.p_document_id,c.p_send_no,c.p_final]),attempts===8?[[DOC,1,true]]:[],`mail attempt ${attempts}`);
  const extract=harness({rpc:{accounting_document_job_context_v1:()=>ok(CONTEXT({document:pending})),record_accounting_document_extraction_v1:c=>c.args.p_status==='done'?broken():ok({})},
   claims:{document_ai:[job('document.extract',{attempts})]},anthropic:()=>answer({supplierName:'Metro AG'})});
  await runJobs(extract,aiEnv());
  assert.equal(extract.rpcs('finish_integration_job_v1')[0].p_outcome,'retry');
  assert.deepEqual(extract.rpcs('record_accounting_document_extraction_v1').map(c=>c.p_status),attempts===8?['done','failed']:['done'],`extract attempt ${attempts}`);
 }
});

test('cron: document jobs run when mail or AI is configured, independent of the HelloCash switch; a refused AI configuration is logged',async()=>{
 const h=harness({claims:{lexware_office:[job('document.mail')]}});
 const w=waiting();
 await capture(h,async()=>{await worker.scheduled({},env,w.ctx);await w.done()});
 assert.equal(h.mails().length,1);
 const none=harness();
 await capture(none,async()=>{await worker.scheduled({},{...env,RESEND_API_KEY:undefined},w.ctx);await w.done()});
 assert.equal(none.calls.length,0);
 const aiOnly=harness({claims:{lexware_office:[job('document.mail')]}});
 await capture(aiOnly,async()=>{await worker.scheduled({},aiEnv({RESEND_API_KEY:undefined}),w.ctx);await w.done()});
 assert.deepEqual(aiOnly.rpcs('claim_integration_jobs_v1').map(c=>c.p_provider),['document_ai'],'mails wait for the mail provider');
 assert.deepEqual(aiOnly.rpcs('queue_waiting_accounting_documents_v1'),[{p_limit:20}],'texts that waited for the AI are queued');
 assert.equal(h.rpcs('queue_waiting_accounting_documents_v1').length,0,'nothing queued without the platform AI');
 const wrong=harness();
 for(const [over,reason] of [[{ANTHROPIC_API_KEY:undefined},'missing_key'],[{DOCUMENT_AI_PROVIDER:'vertex'},'vertex_not_available'],[{DOCUMENT_AI_PROVIDER:'bedrock'},'unknown_provider']]){
  const {logs}=await capture(wrong,async()=>{await worker.scheduled({},aiEnv(over),w.ctx);await w.done()});
  assert.match(logs.join('\n'),new RegExp(`"event":"document_ai".*"outcome":"not_configured".*"reason":"${reason}"`),reason);
 }
});

// ---------------------------------------------------------------------------------------------
// Inbound mail
// ---------------------------------------------------------------------------------------------
const AUTH='ARC-Authentication-Results: i=1; mx.cloudflare.net; dkim=pass header.d=example.de; dmarc=pass header.from=example.de; spf=pass smtp.mailfrom=example.de';
function rawMail({auth=AUTH,from='inhaber@example.de',attachments=[['Rechnung Metro.pdf','application/pdf',PDF]],messageId='<m1@example.de>',subject='Fwd: Rechnung'}={}){
 const b='B0UNDARY';
 const parts=attachments.map(([name,type,bytes])=>`--${b}\r\nContent-Type: ${type}\r\nContent-Disposition: attachment; filename="${name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(bytes).toString('base64')}\r\n`).join('');
 return [auth,`From: <${from}>`,'To: koefteman-0123456789ab@belege.example',`Subject: ${subject}`,...(messageId?[`Message-ID: ${messageId}`]:[]),
  `Content-Type: multipart/mixed; boundary="${b}"`,'',`--${b}\r\nContent-Type: text/plain\r\n\r\nAnbei\r\n${parts}--${b}--\r\n`].join('\r\n');
}
async function deliver(h,{raw=rawMail(),to='koefteman-0123456789ab@belege.example',from='inhaber@example.de',testEnv=env}={}){
 const bytes=new TextEncoder().encode(raw);
 const message={from,to,rawSize:bytes.length,raw:new Response(bytes).body,rejected:null,setReject(reason){this.rejected=reason}};
 const w=waiting();
 const {logs}=await capture(h,async()=>{await worker.email(message,testEnv,w.ctx);await w.done()});
 return {rejected:message.rejected,logs};
}

test('inbound mail: an allowed, authenticated sender\'s attachment becomes a document "zu prüfen"',async()=>{
 const h=harness();
 const r=await deliver(h);
 assert.equal(r.rejected,null);
 assert.deepEqual(h.rpcs('accounting_inbound_route_v1'),[{p_local_part:'koefteman-0123456789ab'}]);
 const [args]=h.rpcs('receive_accounting_document_v1');
 assert.deepEqual([args.p_tenant_id,args.p_mime_type,args.p_file_name,args.p_email],[TENANT,'application/pdf','Rechnung Metro.pdf',
  {from:'inhaber@example.de',subject:'Fwd: Rechnung',messageId:'<m1@example.de>'}]);
 assert.deepEqual([args.p_sensitive,args.p_ai_ready],[false,false]);
 assert.ok(h.objects.has(args.p_path));
 assert.match(r.logs.join('\n'),/"event":"document_mail".*"outcome":"stored".*"count":1/);
});

test('inbound mail: a subject or file name that points at a sensitive letter keeps it from the AI',async()=>{
 const bySubject=harness();
 await deliver(bySubject,{raw:rawMail({subject:'Fwd: Ihr Bußgeldbescheid'}),testEnv:aiEnv()});
 assert.deepEqual([bySubject.rpcs('receive_accounting_document_v1')[0].p_sensitive,bySubject.rpcs('receive_accounting_document_v1')[0].p_ai_ready],[true,true]);
 const byName=harness();
 await deliver(byName,{raw:rawMail({attachments:[['Krankmeldung.pdf','application/pdf',PDF],['Rechnung.pdf','application/pdf',PDF]]})});
 assert.deepEqual(byName.rpcs('receive_accounting_document_v1').map(c=>c.p_sensitive),[true,false]);
});

test('inbound mail: refused when switched off, unknown, foreign or unauthenticated sender, no document, too many today',async()=>{
 const cases=[
  [{testEnv:{...env,DOCUMENT_INBOUND_DOMAIN:undefined}},{},'not_configured'],
  [{to:'koefteman-0123456789ab@other.example'},{},'unknown_address'],
  [{},{accounting_inbound_route_v1:()=>ok(null)},'unknown_address'],
  [{},{accounting_inbound_route_v1:()=>ok({tenantId:TENANT,tenantActive:true,enabled:false,senders:['inhaber@example.de']})},'disabled'],
  [{},{accounting_inbound_route_v1:()=>ok({tenantId:TENANT,tenantActive:false,enabled:true,senders:['inhaber@example.de']})},'disabled'],
  [{raw:rawMail({from:'spam@evil.example'}),from:'spam@evil.example'},{},'sender_not_allowed'],
  [{raw:rawMail({auth:'X-Note: none'})},{},'not_authenticated'],
  [{raw:rawMail({auth:'Authentication-Results: mx.cloudflare.net; dmarc=fail header.from=example.de; spf=fail smtp.mailfrom=example.de; dkim=fail header.d=example.de'})},{},'not_authenticated'],
  [{raw:rawMail({attachments:[['x.html','text/html',new TextEncoder().encode('<html></html>')]]})},{},'no_documents'],
  [{},{receive_accounting_document_v1:()=>ok({code:'54000',hint:'daily_limit'},400)},'daily_limit'],
 ];
 const {INBOUND_REJECTIONS}=await loadModule('../../../packages/documents/src/inbound.ts');
 for(const [options,rpc,reason] of cases){
  const h=harness({rpc});
  const r=await deliver(h,options);
  assert.equal(r.rejected,INBOUND_REJECTIONS[reason],reason);
  if(reason==='not_authenticated')assert.match(r.logs.join('\n'),/"reason":"(no_auth_results|auth_not_aligned)"/,'the log names why the sender was not confirmed');
  assert.equal(h.rpcs('receive_accounting_document_v1').length,reason==='daily_limit'?1:0,reason);
  if(reason!=='daily_limit')assert.equal(h.calls.filter(c=>c.stored).length,0,reason);
  else assert.equal(h.calls.filter(c=>c.removed).length,1,'refused original removed');
 }
});

test('inbound mail: a redelivered mail adds nothing and leaves no orphan file',async()=>{
 const h=harness({rpc:{receive_accounting_document_v1:c=>ok({id:DOC,duplicateDelivery:true})}});
 const r=await deliver(h);
 assert.equal(r.rejected,null);
 const stored=h.calls.find(c=>c.stored).stored;
 assert.deepEqual(h.calls.find(c=>c.removed).removed,[stored]);
});

// ---------------------------------------------------------------------------------------------
// E-mails as their own record (docs/BELEGE.md "E-Mails"): the inbound mail's text, sender and date are recorded and
// linked to its documents; an attached or uploaded Outlook file (.msg) is taken apart the same way. Synthetic fixtures.
// ---------------------------------------------------------------------------------------------
import {readFileSync} from 'node:fs';
const mailFixture=name=>new Uint8Array(readFileSync(new URL(`../../../packages/documents/tests/fixtures/${name}`,import.meta.url)));

test('inbound mail: the mail is recorded with its text and linked to its documents (redelivered ones too); the log carries no content',async()=>{
 const h=harness({rpc:{receive_accounting_document_v1:c=>ok({id:c.args.p_file_name==='Alt.pdf'?DOC:c.args.p_document_id,duplicateDelivery:c.args.p_file_name==='Alt.pdf'})}});
 const r=await deliver(h,{raw:rawMail({attachments:[['Rechnung Metro.pdf','application/pdf',PDF],['Alt.pdf','application/pdf',PDF]]}).replace('From: <inhaber@example.de>','From: Inhaber Mustermann <inhaber@example.de>')});
 assert.equal(r.rejected,null);
 const received=h.rpcs('receive_accounting_document_v1');
 const [args]=h.rpcs('record_accounting_document_mail_v1');
 assert.deepEqual(args,{p_tenant_id:TENANT,p_source:'email',p_document_ids:[received[0].p_document_id,DOC],
  p_mail:{messageId:'<m1@example.de>',subject:'Fwd: Rechnung',from:'inhaber@example.de',fromName:'Inhaber Mustermann',date:null,text:'Anbei',sensitive:false}});
 assert.match(r.logs.join('\n'),/"event":"document_mail".*"outcome":"stored".*"count":1/);
});

test('inbound mail: a sensitive subject or file name makes the mail sensitive; a mail that cannot be recorded is logged, not bounced',async()=>{
 const h=harness();
 await deliver(h,{raw:rawMail({attachments:[['Krankmeldung.pdf','application/pdf',PDF],['Rechnung.pdf','application/pdf',PDF]]})});
 assert.equal(h.rpcs('record_accounting_document_mail_v1')[0].p_mail.sensitive,true);
 // The subject of a mail forwarded as attachment counts like the mail's own.
 const inner=['From: <arzt@praxis.example>','Subject: AU-Bescheinigung Mitarbeiter','Message-ID: <inner@praxis.example>','Content-Type: multipart/mixed; boundary="I"','',
  '--I','Content-Type: text/plain','','Anbei','--I','Content-Type: application/pdf','Content-Disposition: attachment; filename="scan.pdf"','Content-Transfer-Encoding: base64','',
  Buffer.from(PDF).toString('base64'),'--I--',''].join('\r\n');
 const forwarded=harness();
 await deliver(forwarded,{raw:rawMail({attachments:[['weiter.eml','message/rfc822',new TextEncoder().encode(inner)]]})});
 assert.deepEqual(forwarded.rpcs('receive_accounting_document_v1').map(a=>[a.p_file_name,a.p_sensitive]),[['scan.pdf',true]]);
 assert.equal(forwarded.rpcs('record_accounting_document_mail_v1')[0].p_mail.sensitive,true);
 const failing=harness({rpc:{record_accounting_document_mail_v1:()=>ok({code:'PGRST202',message:'not found'},404)}});
 const r=await deliver(failing);
 assert.equal(r.rejected,null,'the documents are stored; the mail is not bounced');
 assert.equal(failing.calls.filter(c=>c.stored).length,1);
 assert.match(r.logs.join('\n'),/"event":"document_mail".*"outcome":"mail_not_recorded"/);
 // No document, no mail.
 const none=harness();
 await deliver(none,{raw:rawMail({attachments:[['x.html','text/html',new TextEncoder().encode('<html></html>')]]})});
 assert.equal(none.rpcs('record_accounting_document_mail_v1').length,0);
});

test('inbound mail: an Outlook mail forwarded as attachment brings its PDF as a document and its text to the mail',async()=>{
 const h=harness();
 const r=await deliver(h,{raw:rawMail({attachments:[['Steuer.msg','application/vnd.ms-outlook',mailFixture('mail-steuerbuero.msg')]]})});
 assert.equal(r.rejected,null);
 assert.deepEqual(h.rpcs('receive_accounting_document_v1').map(a=>[a.p_file_name,a.p_mime_type]),[['07_anlage_checkliste.pdf','application/pdf']]);
 const {p_mail}=h.rpcs('record_accounting_document_mail_v1')[0];
 assert.match(p_mail.text,/^Anbei\n\n---------- Angehängte E-Mail ----------\nVon: Katrin Weiß <k\.weiss@weiss-kuehn\.example>/);
 assert.equal(p_mail.messageId,'<m1@example.de>','the forwarding mail is the record');
});

async function uploadMsg(h,{bytes=mailFixture('mail-steuerbuero.msg'),name='Steuerbüro.msg',fields={}}={}){
 return upload(h,{bytes,name,type:'application/vnd.ms-outlook',fields});
}

test('upload: an Outlook mail (.msg) becomes a mail record and its attachments Belege without a kind (the AI reads none before someone classifies them)',async()=>{
 const h=harness();
 const r=await uploadMsg(h,{bytes:mailFixture('mail-weitergeleitet.msg'),name:'WG Lieferschein.msg'});
 assert.equal(r.status,201,JSON.stringify(r.body));
 const registered=h.rpcs('register_accounting_document_v1');
 assert.deepEqual(registered.map(a=>[a.p_file_name,a.p_mime_type,a.p_document_type,a.p_sensitive,a.p_actor_user_id,a.p_source]),
  [['lieferschein.jpg','image/jpeg',null,false,'user-1','admin_ui'],['Rechnung 4711.pdf','application/pdf',null,false,'user-1','admin_ui']]);
 assert.ok(registered.every(a=>h.objects.has(a.p_path)),'originals stored by the service role');
 const [mailArgs]=h.rpcs('record_accounting_document_mail_v1');
 assert.deepEqual({...mailArgs,p_mail:{...mailArgs.p_mail,text:undefined}},{p_tenant_id:TENANT,p_source:'upload',p_document_ids:registered.map(a=>a.p_document_id),
  p_actor_user_id:'user-1',p_actor_source:'admin_ui',p_mail:{messageId:'<nested-1@grossmarkt.example>',subject:'WG: Lieferschein Großmarkt',
   from:'lager@grossmarkt.example',fromName:'Lager Ost',date:'2026-10-28T07:30:00.000Z',text:undefined,sensitive:false}});
 assert.match(mailArgs.p_mail.text,/^Guten Tag,\n\nanbei der Lieferschein & die Rechnung für März\./);
 assert.deepEqual([r.body.mail.id,r.body.documents.length,r.body.skipped,r.body.warning],['mail-1',2,0,undefined]);
});

test('upload: a .msg marked Brief files its attachments as letters; marked sensitive or named like one, mail and attachments are sensitive',async()=>{
 const letter=harness();
 await uploadMsg(letter,{fields:{documentType:'letter'}});
 assert.deepEqual(letter.rpcs('register_accounting_document_v1').map(a=>a.p_document_type),['letter']);
 const marked=harness();
 await uploadMsg(marked,{fields:{sensitive:'true'}});
 assert.equal(marked.rpcs('register_accounting_document_v1')[0].p_sensitive,true);
 assert.equal(marked.rpcs('record_accounting_document_mail_v1')[0].p_mail.sensitive,true);
 const named=harness();
 await uploadMsg(named,{name:'Krankmeldung Mitarbeiter.msg'});
 assert.equal(named.rpcs('register_accounting_document_v1')[0].p_sensitive,true);
 assert.equal(named.rpcs('record_accounting_document_mail_v1')[0].p_mail.sensitive,true);
 // Without a Message-ID the file's hash is the key, so the same file uploaded twice is one mail.
 assert.match(named.rpcs('record_accounting_document_mail_v1')[0].p_mail.messageId,/^<no-id-[0-9a-f]{64}>$/);
});

test('upload: an old Word file (a Compound File, no mail) and a damaged .msg are refused before anything is stored',async()=>{
 const word=harness();
 const w=await uploadMsg(word,{bytes:mailFixture('kein-mail.doc'),name:'alt.doc'});
 assert.deepEqual([w.status,w.body.code],[415,'unsupported_type']);
 const damaged=harness();
 const bytes=mailFixture('mail-steuerbuero.msg').slice();
 bytes.set([13,0],0x1e);
 const d=await uploadMsg(damaged,{bytes});
 assert.deepEqual([d.status,d.body.code],[415,'mail_unreadable']);
 assert.match(d.body.error,/Outlook-Datei/);
 for(const h of [word,damaged])assert.equal(h.calls.filter(c=>c.storage||c.rpc==='register_accounting_document_v1'||c.rpc==='record_accounting_document_mail_v1').length,0);
});

test('upload: a mail that cannot be recorded keeps its stored documents and answers with a warning; staff cannot upload one',async()=>{
 const h=harness({rpc:{record_accounting_document_mail_v1:()=>ok({code:'XX000'},500)}});
 const r=await uploadMsg(h);
 assert.equal(r.status,201);
 assert.deepEqual([r.body.mail,r.body.documents.length],[null,1]);
 assert.match(r.body.warning,/Text der E-Mail/);
 const staff=harness({role:'staff'});
 assert.equal((await uploadMsg(staff)).status,403);
 assert.equal(staff.calls.filter(c=>c.storage||c.rpc).length,0,'nothing stored or registered');
});

test('upload: an attachment that fails after others were stored answers its error, and the mail is recorded for the stored ones',async()=>{
 let posts=0;
 const storage=harness({storage:{POST:()=>++posts===2?ok({error:'boom'},500):ok({Key:'k'})}});
 const s=await uploadMsg(storage,{bytes:mailFixture('mail-weitergeleitet.msg'),name:'WG Lieferschein.msg'});
 assert.deepEqual([s.status,s.body.code],[502,'storage_failed']);
 const stored=storage.rpcs('register_accounting_document_v1');
 assert.equal(stored.length,1);
 assert.deepEqual(storage.rpcs('record_accounting_document_mail_v1').map(a=>a.p_document_ids),[[stored[0].p_document_id]],'nothing stays unlinked');
 const register=harness({rpc:{register_accounting_document_v1:c=>c.args.p_file_name==='lieferschein.jpg'
  ?ok({id:c.args.p_document_id,status:'review',extractionStatus:'none',hints:[]}):ok({code:'XX000'},500)}});
 const r=await uploadMsg(register,{bytes:mailFixture('mail-weitergeleitet.msg'),name:'WG Lieferschein.msg'});
 assert.equal(r.status,502);
 assert.match(r.body.error,/nicht gespeichert/);
 assert.deepEqual(register.rpcs('record_accounting_document_mail_v1').map(a=>a.p_document_ids),[[register.rpcs('register_accounting_document_v1')[0].p_document_id]]);
 // The first attachment failing leaves nothing behind, so no mail is recorded.
 const first=harness({storage:{POST:()=>ok({error:'boom'},500)}});
 assert.equal((await uploadMsg(first)).status,502);
 assert.equal(first.rpcs('record_accounting_document_mail_v1').length,0);
});

test('inbound mail: the daily limit reached after a stored document bounces the mail and still links the stored one to it',async()=>{
 const h=harness({rpc:{receive_accounting_document_v1:c=>c.args.p_file_name==='Erste.pdf'?ok({id:c.args.p_document_id,duplicateDelivery:false}):ok({code:'54000',hint:'daily_limit'},400)}});
 const r=await deliver(h,{raw:rawMail({attachments:[['Erste.pdf','application/pdf',PDF],['Zweite.pdf','application/pdf',PDF]]})});
 const {INBOUND_REJECTIONS}=await loadModule('../../../packages/documents/src/inbound.ts');
 assert.equal(r.rejected,INBOUND_REJECTIONS.daily_limit);
 const [first]=h.rpcs('receive_accounting_document_v1');
 assert.deepEqual(h.rpcs('record_accounting_document_mail_v1').map(a=>a.p_document_ids),[[first.p_document_id]]);
});

// ---------------------------------------------------------------------------------------------
// Z-Berichte aus HelloCash (docs/BELEGE.md "Z-Berichte aus HelloCash")
// ---------------------------------------------------------------------------------------------
const Z_TICK=Date.parse('2026-11-13T05:05:00Z'),Z_EARLY=Date.parse('2026-11-13T04:55:00Z');
const CLOSING={id:9001,number:123,closed_at:'2026-11-12T22:41:07+00:00',from:'2026-11-11T23:02:00+00:00',to:'2026-11-12T22:41:07+00:00',currency:'EUR',
 tax_benefit_type:'none',invoice_count:87,receipt_numbers:{from:4501,to:4586},totals:{gross:2345.6,sub_total_gross:2401.1,discount:12.5,cancellations_gross:43},
 vat:[{rate:7,gross:1800.5,net:1682.71,tax:117.79},{rate:19,gross:545.1,net:458.07,tax:87.03}],
 payments:[{name:'Bar',count:52,sales:1300.6,tips:0,sub_total_gross:1343.6,cancellations_gross:43,discount:0}],cancellations:[{number:4510,gross:25,net:23.36,tax:1.64}],
 employees:[{name:'Murat Kassierer',receipt_count:87,sales:2345.6,tips:3}],employee:{id:7,name:'Murat Kassierer'},cashbook:{saldo:999.99},positions:[],categories:null,signature:null};
const helloCashApi=(over={})=>call=>{
 assert.equal(call.headers.get('authorization'),'Bearer hc-token');
 if(call.hellocash==='/reports/daily-reports')return over.list?over.list(call):ok({data:[{id:9001,number:123,closed_at:CLOSING.closed_at,gross_sales:2345.6,currency:'EUR'}],pagination:{total:1,limit:250,offset:0,has_more:false},range:{from:'2026-11-12',to:'2026-11-13'}});
 if(call.hellocash==='/reports/daily-reports/123')return over.detail?over.detail(call):ok({data:CLOSING});
 throw Error('unexpected HelloCash call '+call.hellocash);
};
const zRpc=(over={})=>({
 claim_hellocash_z_reports_v1:()=>ok([{tenantId:TENANT,tenantName:'Köfteman',lastClosedAt:null,knownReportIds:[]}]),
 hellocash_token_v1:()=>ok({token:'hc-token',companyId:'4711',testMode:false}),
 record_hellocash_z_report_v1:c=>ok({duplicate:false,documentId:c.args.p_document_id,queued:true}),
 record_hellocash_z_report_run_v1:()=>new Response(null,{status:204}),
 ...over});
async function tick(h,at=Z_TICK,testEnv=env){
 const w=waiting();
 return capture(h,async()=>{await worker.scheduled({scheduledTime:at},testEnv,w.ctx);await w.done()});
}

test('z-reports: nothing before 06:00 Berlin time; from 06:00 the day is claimed once in the database (a tick without its time runs none)',async()=>{
 const early=harness({rpc:zRpc(),hellocash:helloCashApi()});
 await tick(early,Z_EARLY);
 assert.equal(early.rpcs('claim_hellocash_z_reports_v1').length,0);
 const untimed=harness({rpc:zRpc(),hellocash:helloCashApi()});
 const w=waiting();
 await capture(untimed,async()=>{await worker.scheduled({},env,w.ctx);await w.done()});
 assert.equal(untimed.rpcs('claim_hellocash_z_reports_v1').length,0);
 const h=harness({rpc:zRpc({claim_hellocash_z_reports_v1:()=>ok([])}),hellocash:helloCashApi()});
 const {logs}=await tick(h);
 assert.deepEqual(h.rpcs('claim_hellocash_z_reports_v1'),[{p_run_date:'2026-11-13',p_limit:10}]);
 assert.equal(h.calls.filter(c=>c.hellocash).length,0,'nothing claimed: HelloCash is not asked');
 assert.match(logs.join('\n'),/"job":"z_reports".*"outcome":"ok".*"count":0/);
});

test('z-reports: a new closing becomes a Beleg (PDF stored by the service role, figures without employees) and goes to Lexware right away',async()=>{
 const sent={...document(),source:'hellocash',supplierName:'Köfteman',invoiceNumber:'Z-123',documentDate:'2026-11-12',totalCents:234560,documentType:'receipt',fileName:'Z-Bericht 123 2026-11-12.pdf'};
 const h=harness({rpc:zRpc({accounting_document_job_context_v1:()=>ok(CONTEXT({document:sent}))}),hellocash:helloCashApi(),claims:{lexware_office:[job('document.mail')]}});
 h.objects.set(`${TENANT}/${DOC}.pdf`,new TextEncoder().encode('%PDF-1.7 z'));
 const {logs}=await tick(h);
 assert.deepEqual(h.calls.filter(c=>c.hellocash).map(c=>[c.method,c.hellocash,c.url.searchParams.get('from'),c.url.searchParams.get('to')]),
  [['GET','/reports/daily-reports','2026-11-12','2026-11-13'],['GET','/reports/daily-reports/123',null,null]],'HelloCash is only read');
 const [record]=h.rpcs('record_hellocash_z_report_v1');
 assert.deepEqual(record.p_report,{id:9001,number:123,closedAt:'2026-11-12T22:41:07+00:00',totalCents:234560,vatCents:20482});
 assert.equal(record.p_tenant_id,TENANT);
 assert.equal(record.p_file_name,'Z-Bericht 123 2026-11-12.pdf');
 assert.equal(record.p_path,`${TENANT}/${record.p_document_id}.pdf`);
 const stored=h.objects.get(record.p_path);
 assert.ok(stored&&Buffer.from(stored.slice(0,5)).toString()==='%PDF-','the PDF is in Storage before it is registered');
 assert.equal(record.p_size_bytes,stored.length);
 assert.match(record.p_sha256,/^[0-9a-f]{64}$/);
 assert.match(record.p_text,/^Z-Bericht Nr\. 123, 12\.11\.2026\nKöfteman\n/);
 assert.match(record.p_text,/Belegnummern: 4501 bis 4586/);
 for(const shown of [record.p_text,Buffer.from(stored).toString('latin1'),JSON.stringify(record)])assert.doesNotMatch(shown,/Murat|Kassierer|999,99|999\.99/,'no employee data');
 assert.deepEqual(h.rpcs('record_hellocash_z_report_run_v1'),[{p_tenant_id:TENANT,p_error_code:null,p_error:null,p_retry:false}]);
 const [mail]=h.mails();
 assert.ok(mail,'the queued mail is sent in the same run');
 assert.match(mail.mail.subject,/^Z-Bericht: Köfteman, Nr\. Z-123, 12\.11\.2026/);
 assert.match(mail.mail.text,/automatisch erstellt und gesendet/);
 assert.equal(mail.headers.get('idempotency-key'),`accounting-document/${DOC}/1`);
 assert.doesNotMatch(logs.join('\n'),/hc-token|Murat|Köfteman/,'no token, names or content in the logs');
 assert.doesNotMatch(logs.join('\n'),/run_not_recorded/,'the void run record (PostgREST 204) is not logged as a failure');
});

test('z-reports: a closing stored before (or by a parallel run) leaves no second Beleg and no orphan file; known ones are not read',async()=>{
 const h=harness({rpc:zRpc({record_hellocash_z_report_v1:c=>ok({duplicate:true,documentId:'other'})}),hellocash:helloCashApi()});
 await tick(h);
 const [record]=h.rpcs('record_hellocash_z_report_v1');
 assert.deepEqual(h.calls.filter(c=>c.removed).map(c=>c.removed),[[record.p_path]]);
 assert.equal(h.mails().length,0);
 const known=harness({rpc:zRpc({claim_hellocash_z_reports_v1:()=>ok([{tenantId:TENANT,tenantName:'Köfteman',lastClosedAt:CLOSING.closed_at,knownReportIds:[9001]}])}),hellocash:helloCashApi()});
 await tick(known);
 assert.deepEqual(known.calls.filter(c=>c.hellocash).map(c=>c.hellocash),['/reports/daily-reports']);
 assert.equal(known.rpcs('record_hellocash_z_report_v1').length,0);
 assert.equal(known.calls.filter(c=>c.stored).length,0);
});

test('z-reports: a refused registration removes the PDF and skips that closing (shown to the admin); a cut-off answer ends the run; a token without reports:read is recorded for the admin, an outage retries within the day',async()=>{
 const refused=harness({rpc:zRpc({record_hellocash_z_report_v1:()=>ok({code:'22023',message:'x',hint:'invalid_input'},400)}),hellocash:helloCashApi()});
 const refusedLogs=(await tick(refused)).logs.join('\n');
 assert.equal(refused.calls.filter(c=>c.removed).length,1);
 const [skippedRun]=refused.rpcs('record_hellocash_z_report_run_v1');
 assert.deepEqual([skippedRun.p_error_code,skippedRun.p_retry],['closings_skipped',false],'a skipped closing is shown, not retried');
 assert.match(skippedRun.p_error,/Tagesabschluss Nr\. 123\./);
 assert.match(refusedLogs,/"job":"z_reports","outcome":"closing_skipped","tenantId":"[^"]+","reportId":9001,"reason":"invalid_input"/);
 assert.equal(refused.mails().length,0,'no alert address: the admin notice is the only signal');
 assert.match(refusedLogs,/"outcome":"skip_mail_not_sent","tenantId":"[^"]+","reason":"no_recipient"/);
 const unreadable=harness({rpc:zRpc(),hellocash:helloCashApi({detail:()=>ok({data:{...CLOSING,payments:[{name:'Bar',sales:null}]}})})});
 await tick(unreadable);
 assert.equal(unreadable.rpcs('record_hellocash_z_report_v1').length,0);
 assert.deepEqual(unreadable.rpcs('record_hellocash_z_report_run_v1').map(r=>[r.p_error_code,r.p_retry]),[['closings_skipped',false]]);
 const cut=harness({rpc:zRpc(),hellocash:helloCashApi({detail:()=>new Response('{"data":{"id":90',{status:200,headers:{'content-type':'application/json'}})})});
 await tick(cut);
 assert.equal(cut.rpcs('record_hellocash_z_report_v1').length,0);
 assert.deepEqual(cut.rpcs('record_hellocash_z_report_run_v1').map(r=>[r.p_error_code,r.p_retry]),[['hellocash_invalid_response',true]],'a truncated answer retries, the closing is not skipped');
 const storage=harness({rpc:zRpc(),hellocash:helloCashApi(),storage:{POST:()=>ok({error:'x'},400)}});
 await tick(storage);
 assert.deepEqual(storage.rpcs('record_hellocash_z_report_run_v1').map(r=>[r.p_error_code,r.p_retry]),[['store_refused',false]]);
 const scope=harness({rpc:zRpc(),hellocash:helloCashApi({list:()=>ok({error:{code:'forbidden',message:'Token scope insufficient'}},403)})});
 const {logs}=await tick(scope);
 const [run]=scope.rpcs('record_hellocash_z_report_run_v1');
 assert.equal(run.p_error_code,'hellocash_forbidden');
 assert.equal(run.p_retry,false);
 assert.match(run.p_error,/reports:read/);
 assert.equal(scope.calls.filter(c=>c.stored).length,0);
 assert.match(logs.join('\n'),/"job":"z_reports".*"outcome":"tenant_failed".*"reason":"hellocash_forbidden"/);
 const down=harness({rpc:zRpc(),hellocash:helloCashApi({detail:()=>ok({error:{code:'internal_error',message:'x'}},503)})});
 await tick(down);
 assert.deepEqual(down.rpcs('record_hellocash_z_report_run_v1').map(r=>[r.p_error_code,r.p_retry]),[['hellocash_unavailable',true]]);
 const gone=harness({rpc:zRpc({hellocash_token_v1:()=>ok(null)}),hellocash:helloCashApi()});
 await tick(gone);
 assert.deepEqual(gone.rpcs('record_hellocash_z_report_run_v1').map(r=>r.p_error_code),['not_connected']);
});

test('z-reports: a skipped closing mails the alert address once per run, with the numbers only; a clean run mails nothing',async()=>{
 const claim=()=>ok([{tenantId:TENANT,tenantName:'Köfteman',alertEmail:'chef@example.de',lastClosedAt:null,knownReportIds:[]}]);
 const h=harness({rpc:zRpc({claim_hellocash_z_reports_v1:claim}),hellocash:helloCashApi({detail:()=>ok({data:{...CLOSING,payments:[{name:'Bar',sales:null}]}})})});
 const {logs}=await tick(h);
 const mails=h.mails();
 assert.equal(mails.length,1);
 const [mail]=mails;
 assert.deepEqual(mail.mail.to,['chef@example.de']);
 assert.equal(mail.mail.from,env.DOCUMENTS_FROM);
 assert.match(mail.mail.subject,/Tagesabschluss Nr\. 123/);
 assert.match(mail.mail.text,/Nr\. 123\./);
 assert.match(mail.mail.text,/erneut versucht, bis ein späterer Tagesabschluss abgelegt ist/);
 assert.doesNotMatch(JSON.stringify(mail.mail),/Murat|2\.345|2345|Bar/,'nothing of the closing but its number');
 assert.equal(mail.headers.get('idempotency-key'),`hellocash-z-report-skipped/${TENANT}/2026-11-13/9001`);
 assert.match(logs.join('\n'),/"outcome":"skip_mail_sent"/);
 assert.doesNotMatch(logs.join('\n'),/chef@example/);
 const clean=harness({rpc:zRpc({claim_hellocash_z_reports_v1:claim,record_hellocash_z_report_v1:c=>ok({duplicate:true,documentId:'other'})}),hellocash:helloCashApi()});
 await tick(clean);
 assert.equal(clean.mails().length,0);
});

test('z-reports: closings skipped before a run-ending error are still recorded and mailed next to that error',async()=>{
 const list=ok({data:[{id:9001,number:123,closed_at:CLOSING.closed_at,gross_sales:1,currency:'EUR'},{id:9002,number:124,closed_at:'2026-11-13T00:30:00+00:00',gross_sales:1,currency:'EUR'}],
  pagination:{total:2,limit:250,offset:0,has_more:false}});
 const h=harness({rpc:zRpc({claim_hellocash_z_reports_v1:()=>ok([{tenantId:TENANT,tenantName:'Köfteman',alertEmail:'chef@example.de',lastClosedAt:null,knownReportIds:[]}])}),
  hellocash:call=>{
   if(call.hellocash==='/reports/daily-reports')return list.clone();
   if(call.hellocash==='/reports/daily-reports/123')return ok({data:{...CLOSING,payments:[{name:'Bar',sales:null}]}});
   if(call.hellocash==='/reports/daily-reports/124')return ok({error:{code:'internal_error',message:'x'}},503);
   throw Error('unexpected '+call.hellocash);
  }});
 await tick(h);
 const [run]=h.rpcs('record_hellocash_z_report_run_v1');
 assert.deepEqual([run.p_error_code,run.p_retry],['hellocash_unavailable',true],'the outage still retries within the day');
 assert.match(run.p_error,/nicht erreichbar.*Tagesabschluss Nr\. 123\./s);
 assert.equal(h.mails().length,1);
 assert.match(h.mails()[0].mail.text,/Nr\. 123\./);
});
