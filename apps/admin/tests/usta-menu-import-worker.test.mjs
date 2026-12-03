// Usta in Sortiment S3 in the admin Worker: POST /api/agent/sortiment/import (multipart: tenantId, source, file, note).
// Owners and admins only, the gates of the chat; the model is AGENT_IMPORT_MODEL (default Claude Sonnet 5.5) while the
// chat keeps AGENT_AI_MODEL; the file type is decided by the bytes (photo JPEG/PNG/WebP or PDF; HEIC, XML, other files,
// too large files and too many pages refused before any model call); a photo goes as an image block, a text PDF as a
// document block, a scanned PDF as its page images; the budget (the same daily budget as the chat) is asked before and
// the tokens recorded as feature agent; the draft is stored like S2's (record_agent_proposals_v1, service role, as the
// person); nothing is stored as a Beleg or in Storage, nothing in the catalog is written. Synthetic menus, mocked
// PostgREST and Anthropic API; no network, no real key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';
import {packageUrl} from '../../../packages/documents/tests/load.mjs';
import {documentXml,wordFile} from '../../../packages/documents/tests/zip.mjs';

// pdf-lib is a dependency of @koefteman/documents (the PDF reader of the Worker), resolved from there.
const {PDFDocument,StandardFonts}=await import(packageUrl('pdf-lib',new URL('../../../packages/documents/src/pages.ts',import.meta.url)));

const worker=(await loadModule('../src/worker.ts')).default;
const scan=await loadModule('../src/scanModel.ts');

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',USER='11111111-0000-4000-8000-000000000001',JWT='user-jwt-mock';
const CAT='1c000000-0000-4000-8000-000000000001',KOEFTE='1d000000-0000-4000-8000-000000000001',BATCH='b0000000-0000-4000-8000-000000000001';
const base={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 ASSETS:{fetch:()=>new Response('asset')}};
const on={...base,AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'test-key-placeholder',AGENT_AI_MODEL:'claude-haiku-5-5'};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const catalog={role:'owner',productCount:1,categories:[{id:CAT,name:'Grill',isActive:true}],
 products:[{id:KOEFTE,name:'Köfte Teller',categoryId:CAT,priceCents:1200,taxRate:7,description:null,isAvailable:true,isSoldOut:false,isMenu:false,foodInfo:true,
  purchasePriceNetCents:300,stockQuantity:9}],openProposals:[]};

// Synthetic menu files: the bytes only need what the type check and the PDF reader look at.
const bytes=(...b)=>new Uint8Array(b);
const JPEG=bytes(0xff,0xd8,0xff,0xe0,1,2,3,4,0xff,0xd9);
const PNG=bytes(0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,0);
const HEIC=new Uint8Array([0,0,0,24,...new TextEncoder().encode('ftypheic'),0,0,0,0]);
const XML=new TextEncoder().encode('<?xml version="1.0"?><Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"></Invoice>');
async function textPdf(pages){
 const doc=await PDFDocument.create();
 const font=await doc.embedFont(StandardFonts.Helvetica);
 for(let i=1;i<=pages;i++)doc.addPage([595,842]).drawText(i===1?'GRILL  Adana Teller 14,50  Köfte Teller 13,90':`Seite ${i}`,{x:50,y:780,font,size:12});
 return doc.save();
}
const scanPdf=n=>scan.buildPdf(Array.from({length:n},(_,i)=>({jpeg:bytes(0xff,0xd8,0xff,0xe0,i+1,0xff,0xd9),width:1500,height:2200})));

const DRAFT={menuText:'GRILL\nAdana Teller 14,50\nKöfte Teller 13,90\nLahmacun ?,50',unreadable:['Lahmacun: Preis verdeckt'],categories:[{name:'Grill',products:[
 {name:'Adana Teller',priceEuro:14.5,taxRate:7},{name:'Köfte Teller',priceEuro:13.9}]}]};
const message=(content,model='claude-sonnet-5-5')=>ok({id:'msg_1',type:'message',role:'assistant',model,content,
 stop_reason:content.some(b=>b.type==='tool_use')?'tool_use':'end_turn',usage:{input_tokens:3000,output_tokens:900,cache_read_input_tokens:0,cache_creation_input_tokens:0}});
const draftAnswer=()=>message([{type:'text',text:'Ich habe deine Karte gelesen.'},{type:'tool_use',id:'t1',name:'propose_menu_import',input:DRAFT}]);

async function call(env,{file,name='karte.jpg',type='image/jpeg',note,role='owner',gate={enabled:true,released:true},budget={allowed:true},anthropic=draftAnswer,
 record=args=>ok({batchId:BATCH,proposals:args.p_proposals.map((p,i)=>({id:`c0000000-0000-4000-8000-00000000000${i+1}`,kind:p.kind,
  targetId:p.payload.productId??null,payload:p.payload,before:null,status:'proposed'})),dropped:[]}),form,headers={},
 basis=()=>ok({priceFactor:3,priceFeePercent:7,costs:[]})}={}){
 const calls=[],logs=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  const h=Object.fromEntries(new Headers(input instanceof Request?input.headers:init.headers));
  const bodyText=input instanceof Request?await input.text():init.body;
  calls.push({path:url.pathname,host:url.host,auth:h.authorization,body:bodyText});
  if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1')return ok({tenantId:TENANT,userId:USER,role,tenantActive:true});
  if(url.pathname==='/rest/v1/rpc/usta_sortiment_access_v1')return ok(gate);
  if(url.pathname==='/rest/v1/rpc/usta_sortiment_read_v1')return ok(catalog);
  if(url.pathname==='/rest/v1/rpc/usta_price_basis_v1')return basis();
  if(url.pathname==='/rest/v1/rpc/kitchen_agent_budget_allows_v1')return ok(budget);
  if(url.pathname==='/rest/v1/rpc/record_ai_usage_v1')return ok({recorded:true});
  if(url.pathname==='/rest/v1/rpc/record_agent_proposals_v1')return record(JSON.parse(bodyText));
  if(url.host==='api.anthropic.com')return anthropic(JSON.parse(bodyText));
  throw new Error('unexpected request '+url);
 };
 console.log=console.warn=console.error=line=>logs.push(String(line));
 try{
  const body=form??new FormData();
  if(!form){
   body.set('tenantId',TENANT);body.set('source','ai');
   if(file)body.set('file',new File([file],name,{type}));
   if(note!==undefined)body.set('note',note);
  }
  const res=await worker.fetch(new Request('https://admin.koefteman.example/api/agent/sortiment/import',{method:'POST',
   headers:{authorization:`Bearer ${JWT}`,...headers},body}),env);
  return {status:res.status,body:await res.json(),calls,logs};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}
const model=r=>JSON.parse(r.calls.find(c=>c.host==='api.anthropic.com').body);

test('photo: read with Claude Sonnet 5.5 (the chat stays Haiku) as an image block with the note; budget before; draft stored as one batch',async()=>{
 const r=await call(on,{file:JPEG,note:'Das ist die komplette neue Karte'});
 assert.equal(r.status,200,JSON.stringify(r.body));
 const request=model(r);
 assert.equal(request.model,'claude-sonnet-5-5','AGENT_IMPORT_MODEL default');
 assert.deepEqual(request.output_config,{effort:'medium'});
 assert.deepEqual(request.tools.map(t=>t.name),['propose_menu_import']);
 const content=request.messages[0].content;
 assert.deepEqual(content[0],{type:'image',source:{type:'base64',media_type:'image/jpeg',data:Buffer.from(JPEG).toString('base64')}});
 assert.match(content.at(-1).text,/komplette neue Karte/);
 const sent=JSON.stringify(request);
 for(const leak of [KOEFTE,CAT,TENANT,USER,'purchasePrice','stockQuantity','karte.jpg'])assert.ok(!sent.includes(leak),`no ${leak} to the model`);
 const order=r.calls.map(c=>c.path);
 assert.ok(order.indexOf('/rest/v1/rpc/kitchen_agent_budget_allows_v1')<order.indexOf('/v1/messages'),'budget before the model');
 assert.equal(r.calls.find(c=>c.path==='/rest/v1/rpc/usta_sortiment_read_v1').auth,`Bearer ${JWT}`,'the catalog is read under the person');
 const usage=JSON.parse(r.calls.find(c=>c.path==='/rest/v1/rpc/record_ai_usage_v1').body);
 assert.equal(usage.p_feature,'agent.import','the import as its own area (the same daily budget as the chat)');
 assert.equal(usage.p_model,'anthropic:claude-sonnet-5-5');
 assert.deepEqual([usage.p_input_tokens,usage.p_output_tokens,usage.p_cache_write_tokens,usage.p_cache_read_tokens],[3000,900,0,0],'every billed token kind sent');
 const record=r.calls.find(c=>c.path==='/rest/v1/rpc/record_agent_proposals_v1');
 assert.equal(record.auth,'Bearer service-mock');
 assert.deepEqual(JSON.parse(record.body).p_proposals,[
  {kind:'product.create',payload:{name:'Adana Teller',priceCents:1450,taxRate:7,categoryId:CAT,isAvailable:true}},
  {kind:'product.update',payload:{productId:KOEFTE,changes:{priceCents:1390}}}]);
 assert.equal(r.body.draft,true);
 assert.equal(r.body.answer,'Ich habe deine Karte gelesen.');
 assert.equal(r.body.proposals.length,2);assert.equal(r.body.proposals[0].batchId,BATCH);
 assert.match(r.body.questions[0],/^Nicht sicher lesbar: Lahmacun: Preis verdeckt/);
 assert.ok(!r.calls.some(c=>/\/rest\/v1\/(products|categories|accounting_documents)|\/storage\/|register_accounting_document/.test(c.path)),
  'nothing written to the catalog, no Beleg, no file stored');
 assert.ok(!r.logs.join('\n').includes('Adana'),'no menu content in the logs');
});

test('PDF: a text PDF as a document block, a scanned PDF as its page images; AGENT_IMPORT_MODEL is honoured',async()=>{
 const text=await textPdf(2);
 const r=await call({...on,AGENT_IMPORT_MODEL:'claude-opus-5-5'},{file:text,name:'karte.pdf',type:'application/pdf'});
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(model(r).model,'claude-opus-5-5');
 const blocks=model(r).messages[0].content;
 assert.equal(blocks[0].type,'document');assert.equal(blocks[0].source.media_type,'application/pdf');
 assert.equal(Buffer.from(blocks[0].source.data,'base64').length,text.length);
 assert.equal(r.body.draft,true);

 const scanned=await call(on,{file:await scanPdf(2),name:'scan.pdf',type:'application/pdf'});
 assert.equal(scanned.status,200,JSON.stringify(scanned.body));
 const pages=model(scanned).messages[0].content;
 assert.deepEqual(pages.slice(0,4).map(b=>b.type==='text'?b.text:b.source.media_type),['Seite 1 von 2:','image/jpeg','Seite 2 von 2:','image/jpeg']);
 assert.equal(pages.at(-1).type,'text');
});

test('type and size: HEIC, XML, other files, too large photos, too many pages and a missing file are refused before any model call',async()=>{
 const refused=async(o,status,code)=>{
  const r=await call(on,o);
  assert.equal(r.status,status,`${code}: ${JSON.stringify(r.body)}`);assert.equal(r.body.code,code);
  assert.ok(!r.calls.some(c=>c.host==='api.anthropic.com'||c.path==='/rest/v1/rpc/kitchen_agent_budget_allows_v1'),`${code}: no model call, no budget`);
  return r.body.error;
 };
 assert.match(await refused({file:HEIC,name:'karte.heic',type:'image/heic'},415,'heic'),/HEIC/);
 assert.match(await refused({file:XML,name:'rechnung.xml',type:'application/xml'},415,'unsupported_type'),/Foto .*PDF oder eine Word-Datei \(\.docx\) der Speisekarte/);
 assert.match(await refused({file:new TextEncoder().encode('Adana 14,50'),name:'karte.txt',type:'text/plain'},415,'unsupported_type'),/Foto/);
 assert.match(await refused({file:new TextEncoder().encode('%PDF-1.7\n<< /OpenAction << /S /JavaScript /JS (x) >> >>'),name:'karte.pdf',type:'application/pdf'},415,'pdf_active_content'),/aktive Inhalte/);
 const big=new Uint8Array(4*1024*1024);big.set(JPEG);
 assert.match(await refused({file:big},413,'image_too_large'),/3,7 MB/);
 const huge=new Uint8Array(10*1024*1024+1);huge.set(JPEG);
 assert.match(await refused({file:huge},413,'too_large'),/10 MB/);
 assert.match(await refused({file:await textPdf(21),name:'karte.pdf',type:'application/pdf'},413,'too_many_pages'),/mehr als 20 Seiten/);
 assert.match(await refused({file:new TextEncoder().encode('%PDF-1.7 kaputt'),name:'karte.pdf',type:'application/pdf'},415,'pdf_unreadable'),/nicht gelesen/);
 assert.match(await refused({},400,'missing'),/auswählen/);
 assert.equal((await call(on,{file:JPEG,note:'x'.repeat(1001)})).status,400,'note at most 1,000 characters');
 const json=await worker.fetch(new Request('https://admin.koefteman.example/api/agent/sortiment/import',{method:'POST',
  headers:{authorization:`Bearer ${JWT}`,'content-type':'application/json'},body:JSON.stringify({tenantId:TENANT})}),on);
 assert.equal(json.status,400,'multipart only');
 const declared=await call(on,{file:JPEG,headers:{'content-length':String(11*1024*1024)}});
 assert.equal(declared.status,413);
});

test('budget: the daily budget of Usta refuses cleanly (429, German) without a model call; the month\'s budget too',async()=>{
 const day=await call(on,{file:PNG,name:'karte.png',type:'image/png',budget:{allowed:false,reason:'daily_budget_exhausted'}});
 assert.equal(day.status,429);assert.equal(day.body.code,'daily_budget_exhausted');assert.match(day.body.error,/Tagesbudget erreicht/);
 assert.ok(!day.calls.some(c=>c.host==='api.anthropic.com'));
 const month=await call(on,{file:PNG,name:'karte.png',type:'image/png',budget:{allowed:false}});
 assert.equal(month.status,429);assert.equal(month.body.code,'budget_exhausted');
});

test('gates: off without the platform switch, owners and admins only, Usta released for Sortiment; a menu too long for one answer says so',async()=>{
 const off=await call(base,{file:JPEG});
 assert.equal(off.status,503);assert.equal(off.body.code,'agent_disabled');
 assert.equal((await call(on,{file:JPEG,role:'kitchen'})).status,403);
 const role=await call(on,{file:JPEG,gate:{enabled:true,released:false}});
 assert.equal(role.status,403);assert.match(role.body.error,/nur Inhaber und Admin/);
 assert.ok(!role.calls.some(c=>c.host==='api.anthropic.com'));
 const cut=await call(on,{file:JPEG,anthropic:()=>ok({id:'msg_1',type:'message',role:'assistant',model:'claude-sonnet-5-5',content:[{type:'text',text:'…'}],
  stop_reason:'max_tokens',usage:{input_tokens:3000,output_tokens:32000}})});
 assert.equal(cut.status,502);assert.match(cut.body.error,/in Teilen/);
 assert.equal(JSON.parse(cut.calls.find(c=>c.path==='/rest/v1/rpc/record_ai_usage_v1').body).p_output_tokens,32000,'billed tokens still count');
});

const DOCX='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const EK_LINES=['Neue Karte – Einkaufspreise netto','KÖFTE IM BROT','Köfte im Brot EK 2,00','Sucuk im Brot','GRILL','Köfte Teller 13,90'];
const ekDraft=()=>({categories:[{name:'Köfte im Brot',products:[{name:'Köfte im Brot',costEuro:2,taxRate:7},{name:'Sucuk im Brot',taxRate:7}]},
 {name:'Grill',products:[{name:'Köfte Teller',priceEuro:13.9}]}]});
const chatDraft=(draft=ekDraft())=>message([{type:'text',text:'Ich habe den Entwurf vorbereitet.'},{type:'tool_use',id:'t1',name:'propose_menu_draft',input:draft}],'claude-haiku-5-5');

test('Word (.docx): read as text in the Worker, then the path of a menu as text (chat model); EK priced by the tenant formula, "Preis offen" kept',async()=>{
 const r=await call(on,{file:wordFile(documentXml(EK_LINES)),name:'karte.docx',type:DOCX,note:'Das ist die neue Karte',anthropic:()=>chatDraft(),
  basis:()=>ok({priceFactor:3,priceFeePercent:7,costs:[]})});
 assert.equal(r.status,200,JSON.stringify(r.body));
 const request=model(r);
 assert.equal(request.model,'claude-haiku-5-5','the chat model, not the import model');
 assert.equal(JSON.parse(r.calls.find(c=>c.path==='/rest/v1/rpc/record_ai_usage_v1').body).p_feature,'agent.import','a Word file counts as the import');
 assert.ok(request.tools.some(t=>t.name==='propose_menu_draft'));
 const sent=JSON.stringify(request);
 assert.ok(!sent.includes('"document"')&&!sent.includes('"image"'),'no file block: only its text');
 const question=request.messages.at(-1).content;
 assert.match(question,/Frage: Das ist die neue Karte\n\nMeine Speisekarte aus der Word-Datei:\nNeue Karte – Einkaufspreise netto\nKÖFTE IM BROT\nKöfte im Brot EK 2,00\nSucuk im Brot/);
 assert.equal(r.calls.find(c=>c.path==='/rest/v1/rpc/usta_price_basis_v1').auth,`Bearer ${JWT}`,'the formula is read under the person');
 const stored=JSON.parse(r.calls.find(c=>c.path==='/rest/v1/rpc/record_agent_proposals_v1').body).p_proposals;
 assert.deepEqual(stored,[
  {kind:'category.create',payload:{name:'Köfte im Brot'}},
  {kind:'product.create',payload:{name:'Köfte im Brot',priceCents:690,taxRate:7,categoryName:'Köfte im Brot',costCents:200,isAvailable:true}},
  {kind:'product.update',payload:{productId:KOEFTE,changes:{priceCents:1390}}}],'the calculation never reaches the database');
 assert.equal(r.body.draft,true);
 assert.equal(r.body.proposals.find(p=>p.payload.name==='Köfte im Brot'&&p.kind==='product.create').calculation,'EK 2,00 € + 7 % MwSt. = 2,14 € × 3 = 6,42 € + 7 % = 6,87 € → 6,90 €');
 assert.deepEqual(r.body.open,[{name:'Sucuk im Brot',category:'Köfte im Brot',reason:'price_missing'}]);
 assert.match(r.body.questions[0],/^Preis offen: „Sucuk im Brot“/);
 assert.ok(!r.logs.join('\n').includes('Sucuk'),'no menu content in the logs');
 // The text as Usta read it comes back with the draft: the admin keeps it and sends it along with later questions.
 assert.match(r.body.menuText,/^Das ist die neue Karte\n\nMeine Speisekarte aus der Word-Datei:\nNeue Karte – Einkaufspreise netto\n/);
 const line=r.logs.map(l=>{try{return JSON.parse(l)}catch{return null}}).find(l=>l?.event==='usta_sortiment_answer');
 assert.equal(line.area,'word');assert.equal(line.draft,true);assert.equal(line.open,1);
});

test('Word: a legacy .doc, a broken or protected .docx, one without text or too long are refused with "PDF oder Text", before any model call',async()=>{
 const refused=async(o,status,code)=>{
  const r=await call(on,o);
  assert.equal(r.status,status,`${code}: ${JSON.stringify(r.body)}`);assert.equal(r.body.code,code);
  assert.ok(!r.calls.some(c=>c.host==='api.anthropic.com'||c.path==='/rest/v1/rpc/kitchen_agent_budget_allows_v1'),`${code}: no model call, no budget`);
  return r.body.error;
 };
 const ole=new Uint8Array(1024);ole.set([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]);
 assert.match(await refused({file:ole,name:'karte.doc',type:'application/msword'},415,'word_legacy'),/Bitte als PDF oder Text schicken/);
 assert.match(await refused({file:wordFile(documentXml(EK_LINES),{flags:1}),name:'karte.docx',type:DOCX},415,'docx_unreadable'),/Bitte als PDF oder Text schicken/);
 assert.match(await refused({file:wordFile(documentXml([])),name:'leer.docx',type:DOCX},400,'docx_empty'),/PDF oder Text/);
 assert.match(await refused({file:wordFile(documentXml(Array.from({length:500},(_,i)=>`Gericht Nummer ${i} mit langer Beschreibung 9,90`))),name:'lang.docx',type:DOCX},413,'docx_too_long'),/in Teilen als Text oder als PDF/);
 const xlsx=(await import('../../../packages/documents/tests/zip.mjs')).zip([{name:'xl/workbook.xml',data:'<workbook/>'}]);
 assert.match(await refused({file:xlsx,name:'karte.xlsx',type:'application/vnd.ms-excel'},415,'unsupported_type'),/Word-Datei \(\.docx\)/);
 assert.equal((await call(on,{file:wordFile(documentXml(EK_LINES)),name:'karte.docx',type:DOCX,note:'x'.repeat(1001)})).status,400,'note at most 1,000 characters');
});

test('photo with purchase prices: the import reads the tenant formula; an EK becomes the formula price with its line',async()=>{
 const draft={menuText:'GRILL\nAdana Teller EK 4,00',unreadable:[],categories:[{name:'Grill',products:[{name:'Adana Teller',costEuro:4,taxRate:7}]}]};
 const r=await call(on,{file:JPEG,note:'EK netto',anthropic:()=>message([{type:'tool_use',id:'t1',name:'propose_menu_import',input:draft}]),
  basis:()=>ok({priceFactor:'2.50',priceFeePercent:'0',costs:[]})});
 assert.equal(r.status,200,JSON.stringify(r.body));
 // 4,00 + 7 % MwSt. = 4,28; × 2,5 = 10,70 → 10,90
 assert.deepEqual(JSON.parse(r.calls.find(c=>c.path==='/rest/v1/rpc/record_agent_proposals_v1').body).p_proposals,
  [{kind:'product.create',payload:{name:'Adana Teller',priceCents:1090,taxRate:7,categoryId:CAT,costCents:400,isAvailable:true}}],'the EK is stored as the purchase price (202611031401)');
 assert.equal(r.body.proposals[0].calculation,'EK 4,00 € + 7 % MwSt. = 4,28 € × 2,5 = 10,70 € → 10,90 €');
});

test('sizes from EK of an existing product whose base price stays: the size group is the optional formula bundle with the calculation, never stored',async()=>{
 const draft={menuText:'GRILL\nKöfte Teller klein EK 4,48 / groß EK 5,00',unreadable:[],categories:[{name:'Grill',products:[{name:'Köfte Teller',taxRate:7,
  sizes:[{name:'klein',costEuro:4.48},{name:'groß',costEuro:5}]}]}]};
 const r=await call(on,{file:JPEG,note:'EK netto',anthropic:()=>message([{type:'tool_use',id:'t1',name:'propose_menu_import',input:draft}]),
  basis:()=>ok({priceFactor:'2.50',priceFeePercent:'0',costs:[]})});
 assert.equal(r.status,200,JSON.stringify(r.body));
 // klein: 4,48 + 7 % MwSt. = 4,79; × 2,5 = 11,98 → 12,00 (the price today); groß: 5,00 + 7 % = 5,35; × 2,5 = 13,38 → 13,50
 assert.deepEqual(JSON.parse(r.calls.find(c=>c.path==='/rest/v1/rpc/record_agent_proposals_v1').body).p_proposals,
  [{kind:'option_group.create',payload:{name:'Größe Köfte Teller',isRequired:true,maxSelections:1,items:[{name:'klein',priceCents:0},{name:'groß',priceCents:150}],sizes:true,productIds:[KOEFTE],basePriceCents:1200,baseFromFormula:true}}]);
 assert.equal(r.body.proposals[0].optional,true);
 assert.equal(r.body.proposals[0].calculation,'klein: EK 4,48 € + 7 % MwSt. = 4,79 € × 2,5 = 11,98 € → 12,00 € · groß: EK 5,00 € + 7 % MwSt. = 5,35 € × 2,5 = 13,38 € → 13,50 €');
});
