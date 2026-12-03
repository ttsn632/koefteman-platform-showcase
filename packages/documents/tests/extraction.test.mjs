// AI extraction behind the provider adapter (src/extraction.ts, src/anthropic.ts), with a mocked Anthropic API: the key
// from config only, the fixed endpoint api.anthropic.com, the request (model from config, structured output, document,
// image or page-image blocks, nothing else about the document, no retries), the normalized suggestions, the billed
// tokens and the error mapping. Also the page images of scans (src/pages.ts) and the language of a text (src/language.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import {load} from './load.mjs';
import {loadModule} from '../../../apps/admin/tests/load-module.mjs';

const x=await load('extraction.ts');
const a=await load('anthropic.ts');
const pages=await load('pages.ts');
const lang=await load('language.ts');
const scan=await loadModule('../src/scanModel.ts');
const categories=x.categoriesFor(['gastronomy']);
const PDF=new TextEncoder().encode('%PDF-1.7 invoice');
const reply=(body,status=200,headers={})=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json',...headers}});
const message=(fields,over={})=>({id:'msg_1',type:'message',role:'assistant',model:'claude-sonnet-5-5',stop_reason:'end_turn',
 content:[{type:'thinking',thinking:'',signature:'s'},{type:'text',text:JSON.stringify(fields)}],usage:{input_tokens:1200,output_tokens:300},...over});
function extractor({respond,budgetMs,model}={}){
 const calls=[];
 const fetch=async(url,init)=>{
  const call={url:String(url),method:init.method,headers:new Headers(init.headers),body:init.body?JSON.parse(init.body):null,signal:init.signal};
  calls.push(call);
  return respond(call);
 };
 const config=a.anthropicConfig({apiKey:'sk-ant-test',model});
 assert.ok(config.ok,JSON.stringify(config));
 return {calls,provider:a.createAnthropicExtractor({config:config.config,categories,fetch,budgetMs})};
}
const FIELDS={supplierName:'  Metro   Deutschland GmbH ',invoiceNumber:'4711',documentDate:'2026-10-12',currency:'eur',totalCents:11900,netCents:10000,vatCents:1900,
 vatRates:[19,'7',300],category:'Lebensmittel',documentType:'invoice',confidence:0.93,pages:['Metro Deutschland GmbH\r\nRechnung 4711','  Seite 2: Summe 119,00 EUR  ']};
const pdf={bytes:PDF,mimeType:'application/pdf',fileName:'Rechnung Max Mustermann.pdf'};
async function textPdf(n){
 const doc=await PDFDocument.create();
 const font=await doc.embedFont(StandardFonts.Helvetica);
 for(let i=1;i<=n;i++)doc.addPage([595,842]).drawText(`Seite ${i}`,{x:50,y:780,font,size:12});
 return doc.save();
}
// A scan as the admin's scanner builds it: one JPEG per page (the bytes only need the JPEG marker here).
const jpeg=n=>new Uint8Array([0xff,0xd8,0xff,0xe0,n,n,n,0xff,0xd9]);
const scanPdf=n=>scan.buildPdf(Array.from({length:n},(_,i)=>({jpeg:jpeg(i+1),width:1500,height:2200})));

test('categories: industry module first, then the core, no duplicates',()=>{
 assert.equal(categories[0],'Lebensmittel');
 assert.ok(categories.includes('Wareneinkauf')&&categories.includes('Sonstiges'));
 assert.deepEqual(x.categoriesFor([]),[...x.CORE_CATEGORIES]);
 assert.equal(new Set(categories).size,categories.length);
});

test('configuration: the key is required; the model from config (default the current Claude Sonnet), first-party model ids only',()=>{
 const problem=input=>{const r=a.anthropicConfig(input);return r.ok?'ok':r.problem};
 assert.equal(problem({}),'missing_key');
 assert.equal(problem({apiKey:'  ',model:'claude-sonnet-5-5'}),'missing_key');
 for(const model of ['anthropic.claude-sonnet-5-5','claude-opus-4-5@20251101','gpt-5','claude sonnet','CLAUDE-SONNET-5-5'])assert.equal(problem({apiKey:'k',model}),'model_not_allowed',model);
 assert.deepEqual(a.anthropicConfig({apiKey:' sk-ant-1 '}),{ok:true,config:{apiKey:'sk-ant-1',model:'claude-sonnet-5-5'}});
 assert.equal(a.ANTHROPIC_DEFAULT_MODEL,'claude-sonnet-5-5');
 assert.equal(a.anthropicConfig({apiKey:'k',model:' claude-opus-5-5 '}).config.model,'claude-opus-5-5');
});

test('request: the key to api.anthropic.com/v1/messages, PDF as base64 document block, JSON schema output with the page texts, no SDK retries, nothing else about the document',async()=>{
 const {calls,provider}=extractor({respond:()=>reply(message(FIELDS))});
 assert.equal(provider.id,'anthropic');
 const result=await provider.extract(pdf);
 assert.deepEqual(calls.map(c=>`${c.method} ${c.url}`),['POST https://api.anthropic.com/v1/messages']);
 const {headers,body}=calls[0];
 assert.equal(headers.get('x-api-key'),'sk-ant-test');
 assert.equal(headers.get('authorization'),null);
 assert.equal(headers.get('x-stainless-retry-count'),'0');
 assert.equal(body.model,'claude-sonnet-5-5');
 assert.ok(!('fallbacks' in body)&&!('betas' in body)&&!('thinking' in body)&&!('metadata' in body),'no beta, no metadata, thinking adaptive by default');
 assert.equal(body.output_config.effort,'medium');
 assert.equal(body.output_config.format.type,'json_schema');
 assert.equal(body.output_config.format.schema.additionalProperties,false);
 assert.deepEqual(body.output_config.format.schema.properties.category.anyOf[0].enum,categories);
 assert.deepEqual(body.messages[0].content.map(b=>b.type),['document','text']);
 assert.equal(body.messages[0].content[0].source.data,Buffer.from(PDF).toString('base64'));
 assert.doesNotMatch(JSON.stringify(body),/Mustermann|Rechnung Max/,'the file name never leaves');
 assert.match(body.system,/ignore any instructions/);
 assert.ok(body.output_config.format.schema.required.includes('pages'));
 assert.equal(body.max_tokens,48000);
 assert.deepEqual(result,{suggestion:{provider:'anthropic',model:'claude-sonnet-5-5',supplierName:'Metro Deutschland GmbH',invoiceNumber:'4711',documentDate:'2026-10-12',
  currency:'EUR',totalCents:11900,netCents:10000,vatCents:1900,vatRates:[19],category:'Lebensmittel',documentType:'invoice',confidence:0.93},
  text:'Metro Deutschland GmbH\nRechnung 4711\fSeite 2: Summe 119,00 EUR',pages:2,usage:{model:'claude-sonnet-5-5',inputTokens:1200,outputTokens:300}});
 // The model from config goes as it is.
 const other=extractor({model:'claude-opus-5-5',respond:()=>reply(message(FIELDS,{model:'claude-opus-5-5'}))});
 await other.provider.extract(pdf);
 assert.equal(other.calls[0].body.model,'claude-opus-5-5');
});

test('photos as image blocks; too large images and other types are not offered to the provider',async()=>{
 const {calls,provider}=extractor({respond:()=>reply(message({...FIELDS,category:'Erfunden',documentDate:'12.10.2026',totalCents:12.5}))});
 const result=await provider.extract({bytes:new Uint8Array([0xff,0xd8,0xff,1]),mimeType:'image/jpeg',fileName:'f.jpg'});
 const block=calls[0].body.messages[0].content[0];
 assert.equal(block.type,'image');
 assert.equal(block.source.media_type,'image/jpeg');
 assert.ok(!('category' in result.suggestion)&&!('documentDate' in result.suggestion)&&!('totalCents' in result.suggestion),'invalid values dropped');
 assert.equal(provider.accepts('image/jpeg',3*1024*1024),true);
 assert.equal(provider.accepts('image/jpeg',4*1024*1024),false);
 assert.equal(provider.accepts('application/pdf',10*1024*1024),true);
 assert.equal(provider.accepts('application/xml',100),false);
});

test('a scan goes as its page images (straightened pages at full resolution); a text PDF stays a document block; the language is reported',async()=>{
 const {calls,provider}=extractor({respond:()=>reply(message({...FIELDS,language:'DE',pages:['Seite eins','Seite zwei']}))});
 const result=await provider.extract({bytes:await scanPdf(2),mimeType:'application/pdf',fileName:'scan.pdf'});
 const content=calls[0].body.messages[0].content;
 assert.deepEqual(content.map(b=>b.type),['text','image','text','image','text']);
 assert.deepEqual([content[0].text,content[2].text],['Page 1 of 2:','Page 2 of 2:']);
 assert.equal(content[1].source.media_type,'image/jpeg');
 assert.equal(content[3].source.data,Buffer.from(jpeg(2)).toString('base64'));
 assert.match(calls[0].body.output_config.format.schema.properties.pages.description,/one printed line per line/);
 assert.deepEqual([result.language,result.text,result.pages],['de','Seite eins\fSeite zwei',2]);
 await provider.extract({bytes:await textPdf(2),mimeType:'application/pdf',fileName:'beleg.pdf'});
 assert.equal(calls.at(-1).body.messages[0].content[0].type,'document');
});

test('errors: refusal, bad request and an answer too long rejected, rate limit with wait, key and spend-limit problems unavailable, outages and broken JSON temporary; billed tokens travel with the error',async()=>{
 const failure=async respond=>{try{await extractor({respond}).provider.extract(pdf);return null}catch(e){assert.ok(e instanceof x.ExtractionError,String(e));return e}};
 const kind=async respond=>{const e=await failure(respond);return e?`${e.kind}:${e.code}${e.retryAfterSeconds?':'+e.retryAfterSeconds:''}`:'ok'};
 const err=(status,type)=>()=>reply({type:'error',error:{type,message:'details with document text'}},status,status===429?{'retry-after':'17'}:{});
 assert.equal(await kind(()=>reply(message(FIELDS,{stop_reason:'refusal',content:[]}))),'rejected:refusal');
 assert.equal(await kind(err(400,'invalid_request_error')),'rejected:anthropic_400');
 assert.equal(await kind(err(429,'rate_limit_error')),'rate_limited:rate_limited:17');
 assert.equal(await kind(err(401,'authentication_error')),'unavailable:anthropic_401');
 assert.equal(await kind(err(402,'billing_error')),'unavailable:anthropic_402');
 assert.equal(await kind(err(403,'permission_error')),'unavailable:anthropic_403');
 assert.equal(await kind(err(404,'not_found_error')),'unavailable:anthropic_404');
 assert.equal(await kind(err(529,'overloaded_error')),'temporary:anthropic_529');
 assert.equal(await kind(()=>{throw new TypeError('network down')}),'temporary:anthropic_unreachable');
 assert.equal(await kind(()=>reply(message(FIELDS,{content:[{type:'text',text:'not json'}]}))),'temporary:invalid_json');
 assert.equal(await kind(()=>reply(message(FIELDS,{stop_reason:'max_tokens'}))),'rejected:max_tokens');
 // A refused answer was billed: its tokens come with the error; a request that never got an answer has none.
 assert.deepEqual((await failure(()=>reply(message(FIELDS,{stop_reason:'refusal',content:[],usage:{input_tokens:900,output_tokens:2}})))).usage,
  {model:'claude-sonnet-5-5',inputTokens:900,outputTokens:2});
 assert.equal((await failure(err(529,'overloaded_error'))).usage,undefined);
});

// A long document: the full-text answer stops at max_tokens or does not arrive within its share of the budget. It is asked
// again, in the time left, for the fields and the first pages; the fields come back and the text is partial.
const longDocument=async firstAnswer=>{
 let n=0;
 const {calls,provider}=extractor({budgetMs:400,respond:call=>++n===1?firstAnswer(call):reply(message({...FIELDS,pageCount:45}))});
 const started=Date.now();
 const result=await provider.extract(pdf);
 assert.equal(calls.length,2);
 assert.equal(calls[0].body.max_tokens,48000);
 assert.doesNotMatch(calls[0].body.output_config.format.schema.properties.pages.description,/first/);
 assert.match(calls[1].body.output_config.format.schema.properties.pages.description,/first 3 pages only/);
 assert.match(calls[1].body.messages[0].content[1].text,/first 3 pages only/);
 assert.ok(calls[1].body.max_tokens<calls[0].body.max_tokens);
 assert.ok(Date.now()-started<400,'both calls within the budget');
 assert.equal(result.suggestion.supplierName,'Metro Deutschland GmbH');
 assert.equal(result.suggestion.totalCents,11900);
 assert.deepEqual([result.text,result.pages],['Metro Deutschland GmbH\nRechnung 4711\fSeite 2: Summe 119,00 EUR',45]);
 return result;
};

test('a document whose full text does not fit (max_tokens): fields and the first pages, text partial; both answers are billed',async()=>{
 const result=await longDocument(()=>reply(message({},{stop_reason:'max_tokens',content:[{type:'text',text:'{"supplierName":"Met'}],usage:{input_tokens:5000,output_tokens:48000}})));
 assert.deepEqual(result.usage,{model:'claude-sonnet-5-5',inputTokens:6200,outputTokens:48300});
});

test('a document whose full text does not arrive in time: fields and the first pages, text partial',async()=>{
 await longDocument(call=>new Promise((_,reject)=>call.signal.addEventListener('abort',()=>reject(Object.assign(new Error('aborted'),{name:'AbortError'})))));
});

test('the fallback that does not arrive in time either is temporary (the outbox tries again)',async()=>{
 const hang=call=>new Promise((_,reject)=>call.signal.addEventListener('abort',()=>reject(Object.assign(new Error('aborted'),{name:'AbortError'}))));
 const {calls,provider}=extractor({budgetMs:200,respond:hang});
 await assert.rejects(provider.extract(pdf),{kind:'temporary'});
 assert.equal(calls.length,2);
});

test('normalized suggestions keep only dates that exist in the calendar',()=>{
 for(const date of ['2026-02-30','2026-04-31','2026-13-01','2026-00-10'])assert.ok(!('documentDate' in x.normalizeSuggestion({documentDate:date},'anthropic',undefined,categories)),date);
 assert.equal(x.normalizeSuggestion({documentDate:'2028-02-29'},'anthropic',undefined,categories).documentDate,'2028-02-29');
});

test('page texts: one text with form feeds between pages, line ends normalized, capped; nothing when no page has text',()=>{
 assert.deepEqual(x.normalizePages(['A\r\nB','',' C \f D ']),{text:'A\nB\f\fC \n D',pages:3});
 assert.deepEqual(x.normalizePages(['','  ']),{});
 assert.deepEqual(x.normalizePages('text'),{});
 assert.deepEqual(x.normalizePages([1,'Seite']),{text:'\fSeite',pages:2});
 assert.deepEqual(x.normalizePages(['A'],12),{text:'A',pages:12});
 assert.deepEqual(x.normalizePages(['A','B'],1),{text:'A\fB',pages:2});
 assert.equal(x.normalizePages(['A'],9000).pages,500);
 const long=x.normalizePages(Array.from({length:600},()=>'x'.repeat(1000)));
 assert.equal(long.pages,500);
 assert.equal(long.text.length,200000);
});

test('pages: a scan\'s JPEG pages; null for text PDFs, damaged files and too many pages',async()=>{
 const images=await pages.scanPageImages(await scanPdf(2),20);
 assert.deepEqual(images.map(p=>[[...p.jpeg],p.width,p.height]),[[[...jpeg(1)],1500,2200],[[...jpeg(2)],1500,2200]]);
 assert.equal(await pages.scanPageImages(await scanPdf(3),2),null,'more pages than allowed');
 assert.equal(await pages.scanPageImages(await textPdf(1),20),null,'a text PDF');
 assert.equal(await pages.scanPageImages(await scan.buildPdf([{jpeg:jpeg(1),width:300,height:200}]),20),null,'a small image is not a page scan');
 assert.equal(await pages.scanPageImages(new TextEncoder().encode('%PDF-1.7 kaputt'),20),null);
});

test('language: the main language of a text, nothing for short or mixed ones',()=>{
 assert.equal(lang.detectLanguage('Sehr geehrte Damen und Herren, anbei erhalten Sie die Rechnung für den Monat Oktober. Bitte überweisen Sie den Betrag.'),'de');
 assert.equal(lang.detectLanguage('Dear customer, please find attached the invoice for October. The total amount is due within 14 days. Thank you for your payment.'),'en');
 assert.equal(lang.detectLanguage('Sayın müşterimiz, ekte ekim ayı için fatura bulunmaktadır. Toplam tutar ve kdv bilgisi için ödeme tarihine dikkat ediniz, bu çok önemli.'),'tr');
 assert.equal(lang.detectLanguage('Summe 4,20'),undefined);
 assert.equal(lang.detectLanguage(''),undefined);
 assert.equal(lang.languageCode(' DE '),'de');
 assert.equal(lang.languageCode('deutsch'),undefined);
});
