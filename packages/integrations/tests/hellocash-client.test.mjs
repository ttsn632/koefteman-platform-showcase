// HelloCash API v2 client (src/hellocash.ts): requests, paging, response checks and error mapping against a mocked
// HelloCash. The token is sent as Bearer and never ends up in an error. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const {createHelloCashClient,HelloCashError,helloCashErrorMessage,HELLOCASH_BASE_URL}=await load('hellocash.ts');
const TOKEN='eyJhbGciOiJIUzI1NiJ9.secret-token-value.sig';
const ok=(value,status=200,headers={})=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json',...headers}});
const DETAIL={id:101,name:'Köfte im Brot',short_name:'Köfte',code:'K1',ean_code:'4001',unit:'Stk',tax_rate:19,net_selling_price:7.14,gross_selling_price:8.5,
 purchase_price:0,status:'active',sort:1,category_id:7,take_away_price_differs:true,take_away_net_selling_price:7.94,take_away_gross_selling_price:8.5,
 take_away_tax_rate:7,category:{id:7,name:'Köfte'},updated_at:'2026-10-20T08:00:00Z',created_at:'2026-01-01T00:00:00Z'};

function client(handler){
 const calls=[];
 const fetch=async(url,init={})=>{const call={url:new URL(String(url)),method:init.method??'GET',headers:init.headers??{},body:init.body};calls.push(call);return handler(call,calls.length)};
 return {calls,api:createHelloCashClient({token:TOKEN,fetch})};
}
async function failure(promise){try{await promise}catch(error){return error}assert.fail('expected an error')}

test('company: GET /company on the v2 host with the Bearer token, mapped and checked',async()=>{
 const {calls,api}=client(()=>ok({data:{id:4711,name:'Köfteman GmbH',email:'x@example.invalid',country_code:'DE',currency:'EUR'}}));
 assert.deepEqual(await api.getCompany(),{id:4711,name:'Köfteman GmbH',countryCode:'DE',currency:'EUR'});
 assert.equal(String(calls[0].url),`${HELLOCASH_BASE_URL}/company`);
 assert.equal(calls[0].headers.authorization,`Bearer ${TOKEN}`);
 assert.equal(calls[0].headers.accept,'application/json');
});

test('articles: pages of 250 until has_more is false, all statuses by default',async()=>{
 const article=i=>({id:i,name:`A${i}`,short_name:'',code:'',ean_code:'',unit:'',tax_rate:19,net_selling_price:1,gross_selling_price:1.19,purchase_price:null,status:'active',sort:i});
 const {calls,api}=client((call,n)=>ok({data:n===1?[article(1),article(2)]:[article(3)],pagination:{total:3,limit:250,offset:n===1?0:2,has_more:n===1}}));
 const list=await api.listArticles();
 assert.deepEqual(list.map(a=>a.id),[1,2,3]);
 assert.deepEqual(calls.map(c=>[c.url.pathname,c.url.searchParams.get('status'),c.url.searchParams.get('limit'),c.url.searchParams.get('offset')]),
  [['/api/v2/articles','all','250','0'],['/api/v2/articles','all','250','2']]);
});

test('article detail: take-away fields, category and updated_at; ids are checked before any request',async()=>{
 const {calls,api}=client(()=>ok({data:DETAIL}));
 const a=await api.getArticle('101');
 assert.deepEqual({id:a.id,categoryId:a.categoryId,differs:a.takeAwayPriceDiffers,gross:a.takeAwayGrossSellingPrice,rate:a.takeAwayTaxRate,updatedAt:a.updatedAt},
  {id:101,categoryId:7,differs:true,gross:8.5,rate:7,updatedAt:'2026-10-20T08:00:00Z'});
 const bad=await failure(api.getArticle('../company'));
 assert.equal(bad.code,'invalid_id');
 assert.equal(calls.length,1);
});

test('update: PUT with a JSON body that keeps umlauts unescaped (the HelloCash firewall blocks escaped Unicode)',async()=>{
 const {calls,api}=client(()=>ok({data:{...DETAIL,name:'Köfte Teller'}}));
 await api.updateArticle(101,{name:'Köfte Teller',take_away_price_differs:true,take_away_gross_selling_price:9.5,take_away_tax_rate:7});
 assert.equal(calls[0].method,'PUT');
 assert.equal(calls[0].url.pathname,'/api/v2/articles/101');
 assert.equal(calls[0].headers['content-type'],'application/json');
 assert.ok(calls[0].body.includes('Köfte Teller')&&!calls[0].body.includes('\\u00f6'),calls[0].body);
});

test('errors: kind, code and field names only; the provider message and the token never reach the error',async()=>{
 const cases=[
  [ok({error:{code:'unauthorized',message:'Token invalid for x@example.invalid'}},401),'unauthorized','unauthorized',[]],
  [ok({error:{code:'forbidden',message:'Token scope insufficient'}},403),'forbidden','forbidden',[]],
  [ok({error:{code:'not_found',message:'Article not found'}},404),'not_found','not_found',[]],
  [ok({error:{code:'invalid_category_id',message:'Kategorie Köfte fehlt',details:{category_id:['bad'],'<script>':['x']}}},422),'validation','invalid_category_id',['category_id']],
  [ok({error:{code:'Some Message With Spaces'}},422),'validation','http_422',[]],
  [ok({error:{code:'internal_error',message:'Internal server error'}},500),'unavailable','internal_error',[]],
  [ok({error:{code:'tse_required',message:'No TSE'}},451),'tse_required','tse_required',[]],
  [new Response('<html>bad gateway</html>',{status:502}),'unavailable','http_502',[]],
 ];
 for(const [response,kind,code,fields] of cases){
  const {api}=client(()=>response.clone());
  const error=await failure(api.getArticle(101));
  assert.ok(error instanceof HelloCashError);
  assert.deepEqual([error.kind,error.code,error.fields],[kind,code,fields],JSON.stringify([kind,code]));
  assert.doesNotMatch(error.message,/example\.invalid|Köfte|scope|secret-token/);
 }
});

test('rate limit: Retry-After in seconds or as a date; 60 s when missing',async()=>{
 let error=await failure(client(()=>ok({error:{code:'rate_limited',message:'slow down'}},429,{'retry-after':'17'})).api.getArticle(1));
 assert.deepEqual([error.kind,error.retryAfterSeconds,error.temporary],['rate_limited',17,true]);
 error=await failure(client(()=>ok({error:{code:'rate_limited'}},429,{'retry-after':new Date(Date.now()+30000).toUTCString()})).api.getArticle(1));
 assert.ok(error.retryAfterSeconds>=28&&error.retryAfterSeconds<=31,String(error.retryAfterSeconds));
 error=await failure(client(()=>ok({error:{code:'rate_limited'}},429)).api.getArticle(1));
 assert.equal(error.retryAfterSeconds,60);
});

test('network failures, timeouts and unexpected answers are temporary errors',async()=>{
 let error=await failure(client(()=>{throw new TypeError('fetch failed')}).api.getCompany());
 assert.deepEqual([error.kind,error.code,error.temporary],['network','network_error',true]);
 error=await failure(client(()=>{throw new DOMException('timed out','TimeoutError')}).api.getCompany());
 assert.deepEqual([error.kind,error.code],['network','timeout']);
 error=await failure(client(()=>new Response('not json',{status:200})).api.getCompany());
 assert.deepEqual([error.kind,error.code],['invalid_response','invalid_json']);
 error=await failure(client(()=>ok({data:{id:'x',name:1}})).api.getCompany());
 assert.deepEqual([error.kind,error.code],['invalid_response','invalid_company']);
 error=await failure(client(()=>ok({data:{...DETAIL,status:'archived'}})).api.getArticle(1));
 assert.equal(error.code,'invalid_article');
 error=await failure(client(()=>ok({items:[]})).api.listCategories());
 assert.equal(error.code,'invalid_envelope');
 for(const kind of ['unauthorized','forbidden','not_found','validation','tse_required'])assert.equal(new HelloCashError(kind,400,'x').temporary,false,kind);
});

test('paging stops at a sane limit instead of looping forever',async()=>{
 const {calls,api}=client(()=>ok({data:[{id:1,name:'K',status:'active',sort:1}],pagination:{total:1e6,limit:250,offset:0,has_more:true}}));
 const error=await failure(api.listCategories());
 assert.equal(error.code,'too_many_pages');
 assert.equal(calls.length,40);
});

test('scope probe: 403 means the token lacks the read scope, other errors are raised',async()=>{
 assert.equal(await client(()=>ok({data:[],pagination:{has_more:false}})).api.canRead('/tax-rates'),true);
 assert.equal(await client(()=>ok({error:{code:'forbidden'}},403)).api.canRead('/tax-rates'),false);
 const {calls,api}=client(()=>ok({error:{code:'internal_error'}},500));
 assert.equal((await failure(api.canRead('/articles'))).kind,'unavailable');
 assert.equal(calls[0].url.search,'?limit=1');
});

test('German messages: name the scope to check, never the token',()=>{
 assert.match(helloCashErrorMessage(new HelloCashError('forbidden',403,'forbidden'),'articles:write'),/Berechtigung \(articles:write\).*Premium und Gastro/);
 assert.match(helloCashErrorMessage(new HelloCashError('unauthorized',401,'unauthorized')),/ersetzt/);
 assert.match(helloCashErrorMessage(new HelloCashError('validation',422,'invalid_category_id',null,['category_id'])),/invalid_category_id: category_id/);
 assert.equal(helloCashErrorMessage(new HelloCashError('validation',422,'invalid_category_id',null,['category_id'])),
  'HelloCash hat die Änderung abgelehnt: Ungültiger Wert bei Kategorie. (invalid_category_id: category_id)');
 assert.match(helloCashErrorMessage(new HelloCashError('rate_limited',429,'rate_limited',17)),/17 Sekunden/);
 assert.match(helloCashErrorMessage(new Error(TOKEN)),/Unerwarteter Fehler/);
 assert.doesNotMatch(helloCashErrorMessage(new Error(TOKEN)),/secret-token/);
});

test('German messages: a refused change says what HelloCash wants in plain words and keeps the code for support',()=>{
 const message=(code,fields=[])=>helloCashErrorMessage(new HelloCashError('validation',422,code,null,fields));
 assert.equal(message('take_away_required'),
  'HelloCash hat die Änderung abgelehnt: Für einen eigenen Außer-Haus-Preis braucht HelloCash Preis, Netto-Preis und Steuersatz außer Haus. (take_away_required)');
 assert.match(message('tax_rate_not_found'),/Steuersatz gibt es in HelloCash nicht als aktiven Satz.*Steuersätze aktivieren\. \(tax_rate_not_found\)$/);
 assert.match(message('take_away_net_selling_price_mismatch'),/Netto-Preis außer Haus passt nicht/);
 assert.match(message('net_selling_price_mismatch'),/Netto-Preis passt nicht zu Preis und Steuersatz im Haus/);
 assert.equal(message('request_validation_failed',['ean_code']),
  'HelloCash hat die Änderung abgelehnt: Ungültiger Wert bei EAN (falsch oder in HelloCash schon vergeben). (request_validation_failed: ean_code)');
 assert.match(message('request_validation_failed',['take_away_tax_rate','unknown_field']),/Ungültiger Wert bei Außer-Haus-Steuersatz, unknown_field\. \(request_validation_failed: take_away_tax_rate, unknown_field\)$/);
 assert.equal(message('something_new'),'HelloCash hat die Änderung abgelehnt: Die übertragenen Daten sind ungültig. (something_new)');
});

// Receipts ----------------------------------------------------------------------------------------
const INVOICE={id:9001,type:'invoice',invoice_number:'RE-17',status:'completed',mode:'test',gross_total:19.5,currency:'EUR',tax_total:1.43,net_total:18.07,tip:0,
 discount_amount:null,note:'Online-Bestellung Nr. 47',has_reference:false,small_business:false,differential_taxation:false,tax_benefit:{type:'none',text:null},
 taxes:[{rate:7,gross:17,net:15.89,tax:1.11},{rate:19,gross:2.5,net:2.1,tax:0.4}],paid_amount:19.5,outstanding_amount:0,payment_status:'paid',written_off:null,
 cancellation:null,cashier:{id:3,name:'Online-Shop'},customer:null,company:{name:'Köfteman'},items:[],payment_methods:[{name:'Stripe (online)',total:19.5}],
 signature:{qr_code_data:'V0;TSE;1',text:'TSE-Signatur',additional_text:null,receipt_lines:[{label:'TSE-Seriennummer',value:'abc'}],cancellation:null},
 created_at:'2026-10-23T10:00:05Z'};

test('invoice: POST /invoices with the body as given, signature and digital receipt mapped; unsafe link or QR dropped',async()=>{
 const output={link:'https://myhellocash.com/r/abc',qr:'data:image/svg+xml;base64,PHN2Zz4=',text:'Dein Beleg',pdf:null,html:null};
 const {calls,api}=client(()=>ok({data:INVOICE,output},201));
 const body={items:[{name:'Köfte',quantity:1,price:7.5,tax_rate:7,article_id:201}],payment_method:'Stripe (online)',text:'Online-Bestellung Nr. 47',test_mode:true,output_format:'digital',locale:'de_DE'};
 const {invoice,output:out}=await api.createInvoice(body);
 assert.equal(calls[0].method,'POST');
 assert.equal(calls[0].url.pathname,'/api/v2/invoices');
 assert.deepEqual(JSON.parse(calls[0].body),body);
 assert.ok(calls[0].body.includes('Köfte'),'unicode is sent unescaped');
 assert.deepEqual(invoice,{id:9001,number:'RE-17',status:'completed',mode:'test',grossTotal:19.5,netTotal:18.07,taxTotal:1.43,currency:'EUR',
  note:'Online-Bestellung Nr. 47',
  taxes:[{rate:7,gross:17,net:15.89,tax:1.11},{rate:19,gross:2.5,net:2.1,tax:0.4}],
  company:{name:'Köfteman',street:null,houseNumber:null,postalCode:null,city:null,country:null,uidNumber:null},
  items:[],paymentMethods:[{name:'Stripe (online)',total:19.5}],
  signature:{qrCodeData:'V0;TSE;1',text:'TSE-Signatur',lines:[{label:'TSE-Seriennummer',value:'abc'}]},cancellationSignature:null,cancellationNumber:null,createdAt:'2026-10-23T10:00:05Z'});
 assert.deepEqual(out,{link:output.link,qr:output.qr});
 const unsafe=client(()=>ok({data:INVOICE,output:{link:'javascript:alert(1)',qr:'data:text/html;base64,PHN2Zz4=',text:null,pdf:null,html:null}},201));
 assert.deepEqual((await unsafe.api.createInvoice(body)).output,{link:null,qr:null});
 // json output: output is null.
 const plain=client(()=>ok({data:INVOICE,output:null},201));
 assert.deepEqual((await plain.api.createInvoice(body)).output,{link:null,qr:null});
});

test('invoice pdf: GET /invoices/{id}/pdf returns bytes; non-PDF body is invalid_response',async()=>{
 const pdf=new Uint8Array([0x25,0x50,0x44,0x46,0x2d,0x31,0x2e,0x34]); // %PDF-1.4
 const {calls,api}=client(()=>new Response(pdf,{status:200,headers:{'content-type':'application/pdf'}}));
 const bytes=await api.getInvoicePdf(9001);
 assert.deepEqual([...bytes],[...pdf]);
 assert.equal(calls[0].url.pathname,'/api/v2/invoices/9001/pdf');
 assert.equal(calls[0].url.searchParams.get('locale'),'de_DE');
 assert.equal(calls[0].headers.accept,'application/pdf');
 const bad=client(()=>new Response('{"data":null}',{status:200,headers:{'content-type':'application/json'}}));
 const err=await failure(bad.api.getInvoicePdf(9001));
 assert.equal(err.kind,'invalid_response');
 assert.equal(err.code,'invalid_pdf');
});

test('invoice list: whole days, all statuses, paged; detail and cancellation',async()=>{
 const {calls,api}=client((call,n)=>n===1?ok({data:[{id:1,type:'invoice',invoice_number:'A',status:'completed',gross_total:19.5,currency:'EUR',paid_amount:19.5,
  outstanding_amount:0,payment_status:'paid',customer:null,items_count:'2',created_at:'2026-10-23T10:00:05Z'}],pagination:{total:1,limit:250,offset:0,has_more:false}})
  :ok({data:{...INVOICE,status:'cancelled',type:'cancellation',cancellation:{number:3,datetime:'2026-10-23T11:00:00Z',remark:null,employee:null},
   signature:{...INVOICE.signature,cancellation:{qr_code_data:'C',text:'C',additional_text:null,receipt_lines:null}}}}));
 assert.deepEqual(await api.listInvoices({from:'2026-10-22',to:'2026-10-24'}),[{id:1,number:'A',status:'completed',grossTotal:19.5,createdAt:'2026-10-23T10:00:05Z'}]);
 assert.deepEqual([...calls[0].url.searchParams].sort(),[['from','2026-10-22'],['limit','250'],['offset','0'],['status','all'],['to','2026-10-24']]);
 const cancelled=await api.cancelInvoice(9001,{reason:'Bestellung storniert',cashier_id:3});
 assert.equal(calls[1].url.pathname,'/api/v2/invoices/9001/cancellation');
 assert.deepEqual(JSON.parse(calls[1].body),{reason:'Bestellung storniert',cashier_id:3});
 assert.equal(cancelled.cancellationNumber,3);
 assert.deepEqual(cancelled.cancellationSignature,{qrCodeData:'C',text:'C',lines:[]});
 await assert.rejects(api.listInvoices({from:'heute',to:'2026-10-24'}),{kind:'validation',code:'invalid_date'});
});

test('parked invoices: park, list, checkout (409 is a conflict), discard answers 204 without a body',async()=>{
 const parked={id:501,name:'Online Nr. 47',reference:false,discount_percent:0,positions_count:2,total_gross:19.5,updated_at:'2026-10-23T10:00:00Z',items:[]};
 const {calls,api}=client((call,n)=>{
  if(n===1)return ok({data:parked},201);
  if(n===2)return ok({data:[parked],pagination:{total:1,limit:250,offset:0,has_more:false}});
  if(n===3)return ok({data:INVOICE,output:null},201);
  if(n===4)return ok({error:{code:'conflict',message:'already checked out'}},409);
  return new Response(null,{status:204});
 });
 assert.deepEqual(await api.parkInvoice({name:'Online Nr. 47',items:[]}),{id:501,name:'Online Nr. 47',totalGross:19.5});
 assert.deepEqual(await api.listParkedInvoices(),[{id:501,name:'Online Nr. 47',totalGross:19.5}]);
 assert.equal((await api.checkoutParkedInvoice(501,{payment_method:'Bar',output_format:'digital'})).invoice.id,9001);
 assert.equal(calls[2].url.pathname,'/api/v2/parked-invoices/501/checkout');
 const conflict=await failure(api.checkoutParkedInvoice(501,{payment_method:'Bar',output_format:'digital'}));
 assert.equal(conflict.kind,'conflict');
 assert.equal(conflict.temporary,false);
 assert.equal(await api.discardParkedInvoice(501,{employee_id:3,reason:'Bestellung storniert'}),undefined);
 assert.equal(calls[4].url.pathname,'/api/v2/parked-invoices/501/discard');
});

test('payment methods (active only) and employees; 451 is tse_required with a clear message',async()=>{
 const {calls,api}=client((call,n)=>n===1?ok({data:[{id:1,name:'Bar',type:'cash',status:'active',round:false,individual_text:'',card_terminal:null,tip_question:false,cash_drawer:true,predefined:true,sort:1}],pagination:{has_more:false}})
  :n===2?ok({data:{id:9,name:'Stripe (online)',type:'other',status:'active',round:false,individual_text:'',card_terminal:null,tip_question:false,cash_drawer:false,predefined:false,sort:9,datev_account:0,created_at:'x'}},201)
  :n===3?ok({data:[{id:3,name:'Online-Shop',rank:'employee',updated_at:'x'}],pagination:{has_more:false}})
  :ok({error:{code:'tse_required',message:'no TSE'}},451));
 assert.deepEqual(await api.listPaymentMethods(),[{id:1,name:'Bar',type:'cash',status:'active'}]);
 assert.equal(calls[0].url.searchParams.get('status'),'active');
 assert.equal((await api.createPaymentMethod({name:'Stripe (online)',type:'other'})).id,9);
 assert.deepEqual(JSON.parse(calls[1].body),{name:'Stripe (online)',type:'other',status:'active'});
 assert.deepEqual(await api.listEmployees(),[{id:3,name:'Online-Shop'}]);
 const tse=await failure(api.createInvoice({items:[],payment_method:'Bar',test_mode:false,output_format:'json'}));
 assert.equal(tse.kind,'tse_required');
 assert.match(helloCashErrorMessage(tse),/keine TSE aktiv/);
 assert.match(helloCashErrorMessage(new HelloCashError('validation',422,'payment_method_not_found')),/Zahlungsart/);
});

// A daily closing (Z-Bon) as the API documents it (GET /reports/daily-reports/{number}), with the per-employee turnover,
// the employee who closed, the cash book and the positions that the client must drop.
const CLOSING={id:9001,number:123,closed_at:'2026-11-12T22:41:07+00:00',from:'2026-11-11T23:02:00+00:00',to:'2026-11-12T22:41:07+00:00',currency:'EUR',
 tax_benefit_type:'none',tax_benefit:'none',invoice_count:87,receipt_numbers:{from:4501,to:4586},
 totals:{gross:2345.6,sub_total_gross:2401.1,discount:12.5,cancellations_gross:43},
 vat:[{rate:7,gross:1800.5,net:1682.71,tax:117.79},{rate:19,gross:545.1,net:458.07,tax:87.03}],
 payments:[{name:'Bar',count:52,sales:1300.6,tips:0,sub_total_gross:1343.6,cancellations_gross:43,discount:0}],
 employees:[{name:'Murat Kassierer',receipt_count:87,sales:2345.6,tips:3}],cancellations:[{number:4510,gross:25,net:23.36,tax:1.64}],
 positions:[{name:'Köfte',type:'article',tax_rate:7,quantity:10,discount:0,gross:85,note:'',foreign_company_name:null,foreign_company:null}],
 categories:null,cashbook:{saldo:999.99},signature:null,employee:{id:7,name:'Murat Kassierer'}};

test('daily reports: closings of whole days (reports:read), and one closing by number without any per-employee data',async()=>{
 const {calls,api}=client(call=>call.url.pathname.endsWith('/reports/daily-reports')
  ?ok({data:[{id:9001,number:123,closed_at:'2026-11-12T22:41:07+00:00',gross_sales:2345.6,currency:'EUR'}],pagination:{total:1,limit:250,offset:0,has_more:false},range:{from:'2026-11-11',to:'2026-11-12'}})
  :ok({data:CLOSING}));
 assert.deepEqual(await api.listDailyReports({from:'2026-11-11',to:'2026-11-12'}),[{id:9001,number:123,closedAt:'2026-11-12T22:41:07+00:00',grossSales:2345.6,currency:'EUR'}]);
 assert.equal(calls[0].url.pathname,'/api/v2/reports/daily-reports');
 assert.deepEqual([calls[0].url.searchParams.get('from'),calls[0].url.searchParams.get('to'),calls[0].url.searchParams.get('limit')],['2026-11-11','2026-11-12','250']);
 const report=await api.getDailyReport(123);
 assert.equal(calls[1].url.pathname,'/api/v2/reports/daily-reports/123');
 assert.equal(calls[1].method,'GET');
 assert.deepEqual(Object.keys(report).sort(),['cancellations','closedAt','currency','from','id','invoiceCount','number','payments','receiptNumbers','taxBenefitType','to','totals','vat']);
 assert.deepEqual(report.totals,{gross:2345.6,subTotalGross:2401.1,discount:12.5,cancellationsGross:43});
 assert.deepEqual(report.payments,[{name:'Bar',count:52,sales:1300.6,tips:0,cancellationsGross:43}]);
 assert.deepEqual(report.cancellations,[{number:4510,gross:25}]);
 assert.deepEqual(report.receiptNumbers,{from:4501,to:4586});
 assert.doesNotMatch(JSON.stringify(report),/Murat|Kassierer|employee|cashbook|999\.99|Köfte/,'per-employee turnover, the closing employee, cash book and positions are dropped');
 await assert.rejects(api.listDailyReports({from:'12.11.2026',to:'2026-11-12'}),e=>e.kind==='validation'&&e.code==='invalid_date');
 await assert.rejects(api.getDailyReport('1;drop'),e=>e.code==='invalid_id');
});

test('daily reports: a missing reports:read scope is forbidden and named; a malformed closing is invalid_response',async()=>{
 const {api}=client(()=>ok({error:{code:'forbidden',message:'Token scope insufficient'}},403));
 const error=await failure(api.getDailyReport(1));
 assert.equal(error.kind,'forbidden');
 assert.match(helloCashErrorMessage(error,'reports:read'),/reports:read/);
 const bad=client(()=>ok({data:{...CLOSING,totals:null}}));
 assert.equal((await failure(bad.api.getDailyReport(1))).kind,'invalid_response');
 const demo=client(()=>ok({error:{code:'demo_mode_not_supported',message:'x'}},422));
 assert.equal((await failure(demo.api.listDailyReports({from:'2026-11-11',to:'2026-11-12'}))).code,'demo_mode_not_supported');
});
