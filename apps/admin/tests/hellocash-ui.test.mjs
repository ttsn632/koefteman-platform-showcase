// HelloCash page of the admin (src/helloCashModel.ts): what connection, links, deviations, jobs and the alarm on the
// overview and the integration card mean on screen. Pure model, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const m=await loadModule('../src/helloCashModel.ts');
const state=(over={})=>({status:'connected',connected:true,companyId:'4711',companyName:'Köfteman GmbH',testMode:true,verifiedAt:null,missingScopes:[],lastError:null,...over});
const REMOTE={name:'Köfte Brot (Kasse)',takeAwayGrossCents:950,takeAwayTaxRate:7,categoryId:'8',status:'active'};
const product=(mapping=null,over={})=>({id:'p1',name:'Köfte im Brot',sku:'K1',ean:null,grossCents:850,taxRate:'7.00',categoryId:'c1',isAvailable:true,mapping,...over});
const link=(over={})=>({productId:'p1',externalId:'101',externalCode:'K1',syncStatus:'synced',lastSyncedAt:null,lastError:null,baseline:null,deviation:null,checkedAt:null,...over});
const view={categories:[{id:'c1',name:'Köfte',isActive:true,mapping:{externalId:'7',externalName:'Köfte'}}],remoteCategories:[{id:7,name:'Köfte',status:'active'},{id:8,name:'Imbiss',status:'active'}]};

const CALM={tokenRejected:false,failedJobs:0,heldJobs:0,deviations:0};

test('card and connection badge: connected, needs a human, token rejected, not connected',()=>{
 assert.equal(m.cardStatus(state()),'Verbunden');
 assert.equal(m.cardStatus(state({attention:CALM})),'Verbunden');
 assert.equal(m.cardStatus(state({attention:{...CALM,failedJobs:1}})),'Handlungsbedarf');
 assert.equal(m.cardStatus(state({attention:{...CALM,deviations:2}})),'Handlungsbedarf');
 assert.equal(m.cardStatus(state({connected:false,status:'error',lastError:'token_invalid',attention:{...CALM,tokenRejected:true,heldJobs:1}})),'Token abgelehnt');
 assert.equal(m.cardStatus(state({connected:false,status:'not_connected',attention:{...CALM,failedJobs:1}})),'Nicht verbunden');
 assert.equal(m.cardStatus(state({connected:false,status:'error',lastError:'token_invalid'})),'Token abgelehnt');
 assert.equal(m.cardStatus(null),'Nicht verbunden');
 assert.deepEqual(m.connectionBadge(state({connected:false,status:'error',lastError:'token_invalid'})),{label:'Token abgelehnt',tone:'danger'});
 assert.deepEqual(m.connectionBadge(state({connected:false,status:'not_connected'})),{label:'Nicht verbunden',tone:'neutral'});
});

test('product rows: link state first, otherwise the proposal and its reason',()=>{
 assert.deepEqual(m.productBadge(product(link({syncStatus:'deviation'}))),{label:'Abweichung',tone:'danger'});
 assert.deepEqual(m.productBadge(product(link({syncStatus:'pending'}))),{label:'Wird übertragen',tone:'warn'});
 assert.deepEqual(m.productBadge(product(null,{match:{status:'proposal',externalId:'101',reason:'ean',candidates:[]}})),{label:'Vorschlag (EAN)',tone:'warn'});
 assert.equal(m.productBadge(product(null,{match:{status:'ambiguous',reason:'name',candidates:[]}})).label,'Mehrere Treffer');
 assert.equal(m.productBadge(product(null,{match:{status:'none',candidates:[]}})).label,'Nicht verknüpft');
});

test('deviation rows: our values next to HelloCash, categories by their HelloCash name; take-over only for an active article',()=>{
 const deviating=product(link({syncStatus:'deviation',deviation:{detectedAt:'x',remoteUpdatedAt:'y',remote:REMOTE,fields:['name','takeAwayGrossCents','categoryId']}}));
 assert.deepEqual(m.deviationRows(deviating,view),[
  {field:'name',label:'Name',ours:'Köfte im Brot',hellocash:'Köfte Brot (Kasse)'},
  {field:'takeAwayGrossCents',label:'Außer-Haus-Preis',ours:'8,50 €',hellocash:'9,50 €'},
  {field:'categoryId',label:'Kategorie',ours:'Köfte',hellocash:'Imbiss'}]);
 assert.deepEqual(m.deviationRows(product(link()),view),[]);
 assert.equal(m.canTakeOver(deviating.mapping),true);
 assert.equal(m.canTakeOver({...deviating.mapping,deviation:{...deviating.mapping.deviation,remote:{...REMOTE,status:'inactive'}}}),false);
 assert.equal(m.canTakeOver(null),false);
});

test('article choices: only articles that are free or linked to this product, proposal and candidates first',()=>{
 const catalog={products:[product(null,{match:{status:'ambiguous',reason:'name',candidates:[{externalId:'3',reason:'name'}]}})],
  articles:[{id:1,name:'Ayran',linkedProductId:null},{id:2,name:'Bier',linkedProductId:'p9'},{id:3,name:'Zaziki',linkedProductId:null},{id:4,name:'Cola',linkedProductId:'p1'}]};
 assert.deepEqual(m.articleChoices(catalog,'p1').map(a=>a.id),[3,1,4]);
});

test('jobs: counts and order (stopped first, then open, then done)',()=>{
 const jobs=[{id:'a',status:'succeeded',updated_at:'2026-10-20T10:00:00Z'},{id:'b',status:'pending',updated_at:'2026-10-20T09:00:00Z'},
  {id:'c',status:'failed',updated_at:'2026-10-20T08:00:00Z'},{id:'d',status:'held',updated_at:'2026-10-20T11:00:00Z'},{id:'e',status:'running',updated_at:'2026-10-20T07:00:00Z'}];
 assert.deepEqual(m.jobCounts(jobs),{waiting:2,held:1,failed:1});
 assert.deepEqual(m.sortJobs(jobs).map(j=>j.id),['d','c','b','e','a']);
 assert.equal(m.formatEuro(850),'8,50 €');
 assert.equal(m.formatRate('7.00'),'7 %');
 assert.equal(m.formatTime(null),'–');
});

test('token scopes: the list for all planned steps (report 6.8)',()=>{
 for(const scope of ['company:read','articles:read','articles:write','article_categories:read','article_categories:write','tax_rates:read','invoices:write','parked_invoices:write','reports:read'])
  assert.ok(m.HELLOCASH_SCOPES.includes(scope),scope);
 assert.equal(new Set(m.HELLOCASH_SCOPES).size,14);
});

test('overview alarm: one "Jetzt zu tun" entry naming a rejected token, deviations, failed and held jobs; none when all is well',()=>{
 assert.equal(m.attentionTodo(null),null);
 assert.equal(m.attentionTodo(CALM),null);
 assert.deepEqual(m.attentionTodo({tokenRejected:true,failedJobs:2,heldJobs:1,deviations:1}),{title:'HelloCash prüfen',
  detail:'Token abgelehnt · 1 Abweichung · 2 fehlgeschlagene Übertragungen · 1 Übertragung wartet auf Entscheidung'});
 assert.deepEqual(m.attentionReasons({...CALM,deviations:3,heldJobs:2}),['3 Abweichungen','2 Übertragungen warten auf Entscheidung']);
 assert.deepEqual(m.attentionReasons({...CALM,failedJobs:1}),['1 fehlgeschlagene Übertragung']);
});

test('link with HelloCash\'s state: only an imported article that is active there',()=>{
 const catalog={articles:[{id:101,status:'active'},{id:102,status:'inactive'}]};
 assert.equal(m.canPullArticle(catalog,'101'),true);
 assert.equal(m.canPullArticle(catalog,'102'),false);
 assert.equal(m.canPullArticle(catalog,''),false);
 assert.equal(m.canPullArticle(catalog,'999'),false);
});

test('a link whose push stopped for good shows the error, not "Wird übertragen"',()=>{
 assert.deepEqual(m.productBadge(product(link({syncStatus:'error',lastError:'HelloCash verweigert den Zugriff'}))),{label:'Fehler',tone:'danger'});
});

const SYNC={linked:3,inSync:2,pending:0,failed:0,deviations:1,products:50,categories:7,unlinkedProducts:47,unlinkedCategories:7,openJobs:0,failedJobs:0,heldJobs:0,
 lastPushAt:null,reconcile:{at:'2026-10-20T15:20:00Z',articles:3}};

test('integration card: how far HelloCash is in sync and when it was last compared; nothing before a connection',()=>{
 assert.match(m.cardDetail(state({sync:SYNC})),/^2 von 50 Produkten abgeglichen · verglichen /);
 assert.equal(m.cardDetail(state({sync:{...SYNC,linked:0,inSync:0,reconcile:null}})),'50 Produkte, noch keins verknüpft');
 assert.equal(m.cardDetail(state({companyId:null,sync:SYNC})),null);
 assert.equal(m.cardDetail(state()),null);
});

test('sync figures: in sync of linked, pending, deviations and errors marked, unlinked with categories',()=>{
 const figures=m.syncFigures(SYNC);
 assert.deepEqual(figures.map(f=>[f.key,f.value,f.tone]),[['inSync',2,'neutral'],['pending',0,'neutral'],['deviations',1,'danger'],['failed',0,'neutral'],['unlinked',47,'neutral']]);
 assert.equal(figures[0].hint,'von 3 verknüpften Produkten');
 assert.equal(figures[4].hint,'Produkte, dazu 7 Kategorien');
 assert.equal(m.syncFigures({...SYNC,unlinkedCategories:0,failed:2})[3].tone,'danger');
});

const item=(over={})=>({jobId:'j',kind:'article.create',subjectType:'product',subjectId:'p1',status:'succeeded',attempts:1,nextAttemptAt:'2026-10-20T15:00:00Z',
 errorCode:null,error:null,outcome:'succeeded',message:'In HelloCash angelegt und verknüpft.',action:'created',updatedAt:'2026-10-20T15:00:00Z',...over});

test('bulk result per item: created, linked, to decide, to assign, skipped, failed, open',()=>{
 assert.equal(m.batchResult(item()),'created');
 assert.equal(m.batchResult(item({action:'linked'})),'linked');
 assert.equal(m.batchResult(item({action:'review'})),'review');
 assert.equal(m.batchResult(item({outcome:'skipped',action:'unclear'})),'unclear');
 assert.equal(m.batchResult(item({outcome:'skipped',action:'already_linked'})),'skipped');
 assert.equal(m.batchResult(item({status:'failed',action:null})),'failed');
 assert.equal(m.batchResult(item({status:'cancelled'})),'cancelled');
 for(const status of ['pending','running','held'])assert.equal(m.batchResult(item({status})),'open');
});

test('bulk progress: counts, percent, what needs a human, waiting for HelloCash',()=>{
 const now=Date.parse('2026-10-20T15:00:00Z');
 const batch={id:'b',kind:'catalog.create',total:5,detail:{},createdAt:'2026-10-20T14:59:00Z',items:[item(),item({jobId:'2',action:'linked'}),
  item({jobId:'3',status:'failed',action:null,outcome:'failed',error:'HelloCash hat die Änderung abgelehnt (validation: ean_code).',message:'x'}),
  item({jobId:'4',outcome:'skipped',action:'unclear',message:'In HelloCash gibt es schon „Ayran“.'}),item({jobId:'5',status:'pending',nextAttemptAt:'2026-10-20T15:01:00Z'})]};
 const s=m.batchSummary(batch,now);
 assert.deepEqual([s.total,s.done,s.open,s.finished,s.percent,s.waiting],[5,4,1,false,80,true]);
 assert.deepEqual([s.counts.created,s.counts.linked,s.counts.failed,s.counts.unclear],[1,1,1,1]);
 assert.deepEqual(s.attention.map(i=>i.jobId),['3','4']);
 assert.equal(m.batchItemText(s.attention[0]),'HelloCash hat die Änderung abgelehnt (validation: ean_code).','a failure shows its reason');
 assert.equal(m.batchItemText(s.attention[1]),'In HelloCash gibt es schon „Ayran“.');
 assert.equal(m.batchSummary({...batch,items:batch.items.slice(0,4)},now).finished,true);
 assert.equal(m.batchSummary({...batch,items:[item({status:'pending',nextAttemptAt:'2026-10-20T14:59:00Z'})]},now).waiting,false,'due now is not waiting');
 assert.deepEqual([m.batchSummary(null).finished,m.batchSummary(null).total],[true,0]);
});

test('product rows during a bulk action: being created or linked, or why it failed; a link wins',()=>{
 assert.deepEqual(m.productBadge(product(null,{bulkJob:{subjectId:'p1',kind:'article.create',status:'pending',error:null}})),{label:'Wird angelegt',tone:'warn'});
 assert.deepEqual(m.productBadge(product(null,{bulkJob:{subjectId:'p1',kind:'article.link',status:'running',error:null}})),{label:'Wird verknüpft',tone:'warn'});
 assert.deepEqual(m.productBadge(product(null,{bulkJob:{subjectId:'p1',kind:'article.create',status:'failed',error:'x'}})),{label:'Anlegen fehlgeschlagen',tone:'danger'});
 assert.equal(m.productBadge(product(link(),{bulkJob:{subjectId:'p1',kind:'article.create',status:'failed',error:'x'}})).label,'Abgeglichen');
 assert.equal(m.JOB_KINDS['category.create'],'Kategorie anlegen');
 assert.equal(m.EVENT_KINDS['catalog.reconcile'],'Abgleich');
});

test('matching list: a menu says it is its own article without stock; other products show number, price and rate',()=>{
 assert.equal(m.productFacts(product()),'Nr. K1 · 8,50 € · 7 %');
 assert.equal(m.productFacts(product(null,{name:'Köfte Menü',sku:null,grossCents:1150,isMenu:true})),'Menü: eigener Artikel ohne Bestand · 11,50 € · 7 %');
});

test('all deviations at once: the answer counts what was resolved and the articles inactive in HelloCash that stayed open',()=>{
 assert.equal(m.resolveAllMessage('push',{resolved:2,skipped:0}),'2 Artikel: unser Stand wird an HelloCash übertragen.');
 assert.equal(m.resolveAllMessage('push',{resolved:1,skipped:3}),'1 Artikel: unser Stand wird an HelloCash übertragen. 3 Artikel sind in HelloCash ausgeschaltet und wurden nicht wieder aktiviert - einzeln prüfen.');
 assert.equal(m.resolveAllMessage('push',{resolved:0,skipped:1}),'0 Artikel: unser Stand wird an HelloCash übertragen. 1 Artikel ist in HelloCash ausgeschaltet und wurde nicht wieder aktiviert - einzeln prüfen.');
 assert.equal(m.resolveAllMessage('pull',{resolved:1,skipped:2}),'1 Artikel: Stand aus HelloCash übernommen. 2 in HelloCash inaktive Artikel bleiben offen (unseren Stand übertragen oder Verknüpfung lösen).');
 assert.equal(m.resolveAllMessage('pull',null),'0 Artikel: Stand aus HelloCash übernommen.');
});
