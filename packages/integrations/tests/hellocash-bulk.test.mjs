// HelloCash bulk actions and reconcile (src/hellocashSync.ts, src/hellocashCatalog.ts): creating every missing category
// and article without ever creating one twice, linking found articles without overwriting differing values, and the
// reconcile of a whole catalog. Fake store and fake HelloCash client; no database, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const {HelloCashError,createHelloCashClient}=await load('hellocash.ts');
const {helloCashHandlers,reconcileCatalog,StoreRefusal}=await load('hellocashSync.ts');
const {autoLinks,existingArticle,driftFields,linkDifferences}=await load('hellocashCatalog.ts');
const T='tenant-1',P='product-1',C='category-1',ACTOR='aaaaaaaa-0000-4000-8000-0000000000ff';
const summary=(over={})=>({id:101,name:'Köfte im Brot',code:'K1',ean:'4001',grossSellingPrice:9.9,taxRate:19,status:'active',...over});
const article=(over={})=>({...summary(),categoryId:7,takeAwayPriceDiffers:true,takeAwayGrossSellingPrice:8.5,takeAwayTaxRate:7,updatedAt:'2026-10-20T08:00:00Z',...over});
const product=(over={})=>({id:P,name:'Köfte im Brot',grossCents:850,taxRate:'7.00',categoryId:C,sku:'K1',ean:null,...over});
const context=(over={})=>({product:product(),category:{id:C,name:'Köfte'},categoryExternalId:'7',mapping:null,categoryJobOpen:false,linkedExternalIds:[],...over});
const job=(kind,over={})=>({id:`job-${kind}`,tenantId:T,provider:'hellocash',kind,subjectType:kind==='category.create'?'category':'product',subjectId:kind==='category.create'?C:P,
 payload:{actorUserId:ACTOR,source:'admin_ui'},attempts:1,maxAttempts:8,leaseToken:'l',...over});

function setup({ctx=context(),contexts=null,categoryCtx={category:{id:C,name:'Köfte'},externalId:null},articles=[summary()],remote=article(),
 categoriesList=[{id:7,name:'Köfte',status:'active'},{id:8,name:'Getränke',status:'active'}],client:overrides={},link=null,connected=true}={}){
 const calls=[],links=[],categories=[],rejected=[],records=[];
 let nextId=150;
 const client={
  listArticles:async()=>{calls.push(['articles']);return articles.map(a=>({...a}))},
  listCategories:async()=>{calls.push(['categories']);return categoriesList.map(c=>({...c}))},
  listTaxRates:async()=>{calls.push(['taxRates']);return [{id:1,taxRate:7,status:'active',isDefault:false}]},
  getArticle:async id=>{calls.push(['get',String(id)]);return typeof remote==='function'?remote(String(id)):remote},
  createArticle:async body=>{calls.push(['createArticle',body]);return article({id:nextId++,name:body.name,code:body.code??'',ean:body.ean_code??'',
   takeAwayGrossSellingPrice:body.take_away_gross_selling_price,takeAwayTaxRate:body.take_away_tax_rate,categoryId:body.category_id,status:body.status,updatedAt:'2026-10-20T12:00:00Z'})},
  createCategory:async name=>{calls.push(['createCategory',name]);return {id:30,name,status:'active'}},
  updateArticle:async()=>{throw new Error('bulk actions never update an article')},
  ...overrides};
 const store={
  articleContext:async(tenant,productId)=>contexts?contexts[productId]:ctx,
  categoryContext:async()=>categoryCtx,
  recordArticle:async(tenant,productId,external,state,data)=>{records.push({productId,external,state,...data});return true},
  recordCategory:async(tenant,category,external,name)=>{categories.push([category,external,name]);return external},
  tokenRejected:async tenant=>{rejected.push(tenant)},
  linkArticle:async(tenant,productId,l)=>{if(link)return link(l);links.push({productId,...l});return {}}};
 return {handlers:helloCashHandlers({clientFor:async()=>connected?client:null,store}),calls,links,categories,rejected,records};
}

test('category.create: links the one active HelloCash category of the same name; creates it when there is none; leaves several to a human',async()=>{
 let s=setup();
 let r=await s.handlers['category.create'](job('category.create'));
 assert.deepEqual([r.outcome,r.detail.action],['succeeded','linked']);
 assert.deepEqual(s.categories,[[C,'7','Köfte']]);
 assert.ok(!s.calls.some(c=>c[0]==='createCategory'));
 s=setup({categoryCtx:{category:{id:C,name:'Suppen'},externalId:null}});
 r=await s.handlers['category.create'](job('category.create'));
 assert.deepEqual([r.outcome,r.detail.action,s.calls.at(-1)],['succeeded','created',['createCategory','Suppen']]);
 s=setup({categoriesList:[{id:7,name:'Köfte',status:'active'},{id:9,name:'KÖFTE',status:'active'}]});
 r=await s.handlers['category.create'](job('category.create'));
 assert.deepEqual([r.outcome,r.detail.action],['skipped','unclear']);
 assert.equal(s.categories.length+s.calls.filter(c=>c[0]==='createCategory').length,0);
 s=setup({categoryCtx:{category:{id:C,name:'Köfte'},externalId:'7'}});
 assert.deepEqual([(await s.handlers['category.create'](job('category.create'))).detail.action,s.calls.length],['already_linked',0]);
 s=setup({categoryCtx:{category:null,externalId:null}});
 assert.equal((await s.handlers['category.create'](job('category.create'))).outcome,'skipped');
 s=setup({connected:false});
 assert.deepEqual([(await s.handlers['category.create'](job('category.create'))).outcome],['deferred']);
});

test('article.create: an archived product gets no HelloCash article (archive, migration 202611030401)',async()=>{
 const base=context();
 const s=setup({ctx:{...base,product:{...base.product,isArchived:true}}});
 const r=await s.handlers['article.create'](job('article.create'));
 assert.deepEqual([r.outcome,r.detail.action,s.calls.length],['skipped','archived',0]);
});

test('article.create: waits for its category; links an article found by number or EAN as it is; creates once and links in the starter\'s name',async()=>{
 let s=setup({ctx:context({categoryExternalId:null,categoryJobOpen:true})});
 let r=await s.handlers['article.create'](job('article.create'));
 assert.deepEqual([r.outcome,r.errorCode,r.pauseTenant,s.calls.length],['deferred','waiting_for_category',undefined,0]);

 s=setup();
 r=await s.handlers['article.create'](job('article.create'));
 assert.deepEqual([r.outcome,r.detail.action],['succeeded','linked']);
 assert.deepEqual(s.links.map(l=>[l.externalId,l.direction,l.actorUserId,l.source]),[['101','none',ACTOR,'admin_ui']]);
 assert.ok(!s.calls.some(c=>c[0]==='createArticle'),'an article with our number was created again');

 s=setup({ctx:context({product:product({sku:null,ean:'0004001'})})});
 assert.equal((await s.handlers['article.create'](job('article.create'))).detail.action,'linked','EAN, leading zeros ignored');

 s=setup({ctx:context({product:product({grossCents:990})})});
 r=await s.handlers['article.create'](job('article.create'));
 assert.deepEqual([r.detail.action,s.links[0].direction,s.links[0].deviation.fields,s.links[0].deviation.origin],['review','review',['takeAwayGrossCents'],'link']);

 s=setup({ctx:context({product:product({name:'Linsensuppe',sku:null})})});
 r=await s.handlers['article.create'](job('article.create'));
 assert.deepEqual([r.outcome,r.detail.action,r.detail.externalId],['succeeded','created','150']);
 const create=s.calls.find(c=>c[0]==='createArticle')[1];
 assert.deepEqual([create.name,create.category_id,create.take_away_gross_selling_price,create.take_away_tax_rate],['Linsensuppe',7,8.5,7]);
 assert.deepEqual([s.links[0].externalId,s.links[0].direction,s.links[0].remote.takeAwayGrossCents],['150','none',850]);
});

test('article.create: a coming-soon product ("Bald verfügbar") is created inactive with the coming-soon marker; any other product without it',async()=>{
 let s=setup({ctx:context({product:product({name:'Spießbraten',sku:null,comingSoon:true})})});
 let r=await s.handlers['article.create'](job('article.create'));
 assert.deepEqual([r.outcome,r.detail.action],['succeeded','created']);
 assert.equal(s.calls.find(c=>c[0]==='createArticle')[1].status,'inactive');
 assert.deepEqual(s.records.map(x=>[x.external,x.state,x.baseline.status,x.remoteUpdatedAt,x.comingSoonInactive]),[['150','synced','inactive','2026-10-20T12:00:00Z',true]]);
 s=setup({ctx:context({product:product({name:'Linsensuppe',sku:null})})});
 await s.handlers['article.create'](job('article.create'));
 assert.deepEqual(s.records,[]);
});

test('article.create: an inactive HelloCash article with our number is linked for review, never created again or switched on',async()=>{
 const s=setup({articles:[summary({status:'inactive'})],remote:article({status:'inactive'})});
 const r=await s.handlers['article.create'](job('article.create'));
 assert.deepEqual([r.detail.action,s.links[0].direction,s.links[0].deviation.fields],['review','review',['status']]);
 assert.ok(!s.calls.some(c=>c[0]==='createArticle'),'created a second article');
});

test('article.create and article.push: several active HelloCash categories of our name are never added to; the article goes without one',async()=>{
 const categoriesList=[{id:7,name:'Köfte',status:'active'},{id:9,name:'KÖFTE',status:'active'}];
 let s=setup({categoriesList,ctx:context({product:product({name:'Linsensuppe',sku:null}),categoryExternalId:null})});
 let r=await s.handlers['article.create'](job('article.create'));
 assert.deepEqual([r.outcome,r.detail.action],['succeeded','created']);
 assert.equal(s.calls.find(c=>c[0]==='createArticle')[1].category_id,null);
 assert.deepEqual([s.calls.filter(c=>c[0]==='createCategory').length,s.categories.length],[0,0]);

 const updates=[];
 s=setup({categoriesList,remote:article({name:'Alt'}),client:{updateArticle:async(id,change)=>{updates.push(change);return article({...change,name:change.name})}},
  ctx:context({categoryExternalId:null,mapping:{externalId:'101',syncStatus:'pending',metadata:{}}})});
 r=await s.handlers['article.push'](job('article.push'));
 assert.equal(r.outcome,'succeeded');
 assert.equal(updates.length,1);
 assert.ok(!('category_id' in updates[0]),'the push touched the HelloCash category');
 assert.deepEqual([s.calls.filter(c=>c[0]==='createCategory').length,s.categories.length],[0,0]);
});

test('article.create: a same-named article or several matches are left to a human; an article linked elsewhere does not count',async()=>{
 let s=setup({ctx:context({product:product({sku:null})})});
 let r=await s.handlers['article.create'](job('article.create'));
 assert.deepEqual([r.outcome,r.detail.action,r.detail.externalId],['skipped','unclear','101']);
 assert.match(r.message,/„Köfte im Brot“/);
 assert.ok(!s.calls.some(c=>c[0]==='createArticle'));
 s=setup({articles:[summary(),summary({id:102,name:'Köfte gross'})]});
 assert.equal((await s.handlers['article.create'](job('article.create'))).detail.action,'unclear','two articles with our number');
 s=setup({ctx:context({linkedExternalIds:['101']})});
 r=await s.handlers['article.create'](job('article.create'));
 assert.deepEqual([r.detail.action,s.calls.filter(c=>c[0]==='createArticle').length],['created',1]);
});

test('article.create in one run: HelloCash lists are read once, and an article created for one product is never created again for a namesake',async()=>{
 const contexts={p1:context({product:product({id:'p1',name:'Ayran',sku:null})}),p2:context({product:product({id:'p2',name:'Ayran',sku:null})}),
  p3:context({product:product({id:'p3',name:'Cola',sku:null})})};
 const s=setup({contexts,articles:[],ctx:null});
 const results=[];
 for(const id of ['p1','p2','p3'])results.push(await s.handlers['article.create'](job('article.create',{subjectId:id})));
 assert.deepEqual(results.map(r=>r.detail.action),['created','unclear','created']);
 assert.equal(s.calls.filter(c=>c[0]==='articles').length,1);
 assert.equal(s.calls.filter(c=>c[0]==='createArticle').length,2);
});

test('article.create: created but not linked names the article; the next attempt finds it instead of creating a duplicate',async()=>{
 let s=setup({ctx:context({product:product({name:'Linsensuppe',sku:null})}),link:()=>{throw new StoreRefusal('forbidden')}});
 let r=await s.handlers['article.create'](job('article.create'));
 assert.deepEqual([r.outcome,r.errorCode],['failed','refused:forbidden']);
 assert.match(r.message,/angelegt \(ID 150\), aber nicht verknüpft: Wer die Aktion gestartet hat/);
 s=setup({ctx:context({product:product({name:'Linsensuppe',sku:null})}),link:()=>{throw new Error('database down')}});
 r=await s.handlers['article.create'](job('article.create'));
 assert.equal(r.outcome,'retry');
 s=setup({ctx:context({product:product({name:'Linsensuppe',sku:null})}),articles:[summary({id:150,name:'Linsensuppe',code:''})]});
 r=await s.handlers['article.create'](job('article.create',{attempts:2}));
 assert.deepEqual([r.outcome,r.detail.action],['skipped','unclear']);
 assert.ok(!s.calls.some(c=>c[0]==='createArticle'),'the retry created a duplicate');
});

test('bulk errors: a rate limit pauses the restaurant, a rejected token is recorded, a missing write scope is named; a job without starter fails',async()=>{
 let s=setup({ctx:context({product:product({sku:null,name:'Neu'})}),client:{createArticle:async()=>{throw new HelloCashError('rate_limited',429,'rate_limited',30)}}});
 let r=await s.handlers['article.create'](job('article.create'));
 assert.deepEqual([r.outcome,r.retryAfterSeconds,r.pauseTenant],['deferred',30,true]);
 s=setup({client:{listArticles:async()=>{throw new HelloCashError('unauthorized',401,'unauthorized')}}});
 r=await s.handlers['article.create'](job('article.create'));
 assert.deepEqual([r.outcome,s.rejected],['deferred',[T]]);
 s=setup({ctx:context({product:product({sku:null,name:'Neu'})}),client:{createArticle:async()=>{throw new HelloCashError('forbidden',403,'forbidden')}}});
 r=await s.handlers['article.create'](job('article.create'));
 assert.deepEqual([r.outcome,r.detail.scope],['failed','articles:write']);
 s=setup();
 assert.equal((await s.handlers['article.create'](job('article.create',{payload:{}}))).errorCode,'invalid_job');
});

test('article.link: links as it is or for review; a vanished article, a linked product or an article taken meanwhile stop or skip',async()=>{
 const linkJob=(payload={})=>job('article.link',{payload:{actorUserId:ACTOR,source:'api',externalId:'101',reason:'ean',...payload}});
 let s=setup();
 let r=await s.handlers['article.link'](linkJob());
 assert.deepEqual([r.outcome,r.detail.action,s.links[0].direction,s.links[0].source],['succeeded','linked','none','api']);
 assert.match(r.message,/\(EAN\)/);
 s=setup({ctx:context({categoryExternalId:null})});
 r=await s.handlers['article.link'](linkJob());
 assert.equal(r.detail.action,'linked','an unlinked category of ours is not compared');
 s=setup({remote:article({name:'Köfte (Kasse)',status:'inactive'})});
 r=await s.handlers['article.link'](linkJob());
 assert.deepEqual([r.detail.action,s.links[0].deviation.fields],['review',['name','status']]);
 s=setup({client:{getArticle:async()=>{throw new HelloCashError('not_found',404,'not_found')}}});
 assert.deepEqual([(await s.handlers['article.link'](linkJob())).errorCode,s.links.length],['remote_missing',0]);
 s=setup({ctx:context({mapping:{externalId:'101',syncStatus:'synced'}})});
 assert.deepEqual([(await s.handlers['article.link'](linkJob())).detail.action,s.calls.length],['already_linked',0]);
 s=setup({ctx:context({linkedExternalIds:['101']})});
 assert.deepEqual([(await s.handlers['article.link'](linkJob())).detail.action,s.calls.length],['unclear',0]);
 s=setup({link:()=>{throw new StoreRefusal('conflict')}});
 assert.deepEqual([(await s.handlers['article.link'](linkJob())).errorCode],['refused:conflict']);
 s=setup();
 assert.equal((await s.handlers['article.link'](linkJob({externalId:'1;2'}))).errorCode,'invalid_job');
});

test('autoLinks: only unambiguous article numbers and EANs and same-named active categories; names stay proposals',async()=>{
 const products=[product({id:'a',sku:'K1'}),product({id:'b',sku:null,ean:'004002',name:'Ayran'}),product({id:'c',sku:null,name:'Cola'}),product({id:'d',sku:'X9',name:'Wasser'})];
 const articles=[summary(),summary({id:102,code:'',ean:'4002',name:'Ayran 0,3'}),summary({id:103,code:'',ean:'',name:'Cola'}),summary({id:104,code:'X9'}),summary({id:105,code:'X9'})];
 const result=autoLinks(products,articles,[],[{id:'k',name:'Köfte'},{id:'g',name:'Getränke'},{id:'s',name:'Suppen'}],
  [{id:7,name:'köfte',status:'active'},{id:8,name:'Getraenke',status:'inactive'}],[]);
 assert.deepEqual(result.products,[{productId:'a',externalId:'101',reason:'sku'},{productId:'b',externalId:'102',reason:'ean'}]);
 assert.deepEqual(result.categories,[{categoryId:'k',externalId:'7',externalName:'köfte'}]);
 assert.deepEqual(autoLinks(products,articles,[{productId:'z',externalId:'101'}],[],[],[]).products.map(p=>p.productId),['b'],'an article linked elsewhere is not offered');
});

test('existingArticle, linkDifferences and driftFields',()=>{
 assert.deepEqual(existingArticle(product(),[summary()],[]),{kind:'match',article:summary(),reason:'sku'});
 assert.equal(existingArticle(product({sku:'',name:'Neu'}),[summary()],[]),null);
 assert.equal(existingArticle(product({sku:null}),[summary()],['101']),null);
 assert.equal(existingArticle(product({sku:null,name:'köfte im brot!'}),[summary()],[]).kind,'unclear');
 const remote={name:'Köfte im Brot',takeAwayGrossCents:850,takeAwayTaxRate:7,categoryId:'9',status:'active'};
 assert.deepEqual(linkDifferences(product(),'7',remote),['categoryId']);
 assert.deepEqual(linkDifferences(product(),undefined,remote),[]);
 assert.deepEqual(linkDifferences(product(),null,remote),[],'our category has no HelloCash link: not compared');
 const baseline={...remote,categoryId:'7'};
 assert.deepEqual(driftFields(product({grossCents:900}),'7',baseline),['takeAwayGrossCents']);
 assert.deepEqual(driftFields(product({categoryId:null}),null,{...baseline,categoryId:'4'}),[]);
 assert.deepEqual(driftFields(product(),'8',baseline),['categoryId']);
 assert.deepEqual(driftFields(product(),'7',null),[]);
});

const BASE={name:'Köfte im Brot',takeAwayGrossCents:850,takeAwayTaxRate:7,categoryId:'7',status:'active'};
const reconcileLink=(over={})=>({productId:P,externalId:'101',syncStatus:'synced',baseline:BASE,remoteUpdatedAt:'2026-10-20T08:00:00Z',product:product(),
 categoryExternalId:'7',pushOpen:false,pushStopped:false,...over});
async function reconcile(links,{articles=[summary()],remote=article()}={}){
 const calls=[],recorded=[],records=[];
 const store={articleContext:async()=>null,recordArticle:async(...a)=>{records.push(a);return true},recordCategory:async()=>null,tokenRejected:async()=>{},
  categoryContext:async()=>null,linkArticle:async()=>{}};
 const client={
  listArticles:async()=>{calls.push(['articles']);return articles},listCategories:async()=>[{id:7,name:'Köfte',status:'active'}],
  listTaxRates:async()=>[{id:1,taxRate:7,status:'active',isDefault:false}],
  getArticle:async id=>{calls.push(['get',String(id)]);return typeof remote==='function'?remote(String(id)):remote}};
 const result=await reconcileCatalog({client,tenantId:T,store,reconcile:{reconcileState:async()=>links,recordReconcile:async(tenant,data)=>{recorded.push(data)}}});
 return {result,recorded:recorded[0],records,calls};
}

test('reconcile: in sync -> nothing to do; the snapshot is refreshed and the run recorded with its counts',async()=>{
 const {result,recorded,calls}=await reconcile([reconcileLink()]);
 assert.deepEqual(result,{articles:1,linked:1,missing:0,deviations:0,drift:0,checked:0});
 assert.deepEqual(calls,[['articles']],'one list call, no article read');
 assert.deepEqual(recorded.items.map(i=>i.type),['article','category','tax_rate']);
 assert.deepEqual([recorded.missing,recorded.drift],[[],[]]);
});

test('reconcile: a deleted article (absent and 404) is marked; one absent from the list but still there is checked instead',async()=>{
 let r=await reconcile([reconcileLink({externalId:'555'})],{remote:id=>{throw new HelloCashError('not_found',404,'not_found')}});
 assert.deepEqual(r.recorded.missing,[{productId:P,externalId:'555'}]);
 r=await reconcile([reconcileLink({externalId:'555'})],{remote:article({id:555})});
 assert.deepEqual([r.recorded.missing,r.result.checked],[[],1]);
 await assert.rejects(reconcile([reconcileLink({externalId:'555'})],{remote:()=>{throw new HelloCashError('unavailable',503,'down')}}),/HelloCash 503/);
});

test('reconcile: a name or status changed in HelloCash becomes a deviation; our unsent change is queued unless a push is open or stopped',async()=>{
 let r=await reconcile([reconcileLink()],{articles:[summary({status:'inactive'})],remote:article({status:'inactive',updatedAt:'2026-10-20T10:00:00Z'})});
 assert.deepEqual([r.result.deviations,r.records[0][3],r.records[0][4].deviation.fields],[1,'deviation',['status']]);
 assert.deepEqual(r.recorded.drift,[]);
 r=await reconcile([reconcileLink({product:product({name:'Köfte im Brot XL'})})]);
 assert.deepEqual(r.recorded.drift,[P]);
 for(const over of [{pushOpen:true},{pushStopped:true},{syncStatus:'deviation'},{syncStatus:'error'}]){
  r=await reconcile([reconcileLink({product:product({name:'Köfte im Brot XL'}),...over})]);
  assert.deepEqual(r.recorded.drift,[],JSON.stringify(over));
 }
});

// A HelloCash API that applies its documented article rules (REST spec and MCP create/update-article-tool): net
// prices are derived from gross price and rate (four decimals) and a sent one more than 0.01 off is refused; with
// take_away_price_differs on, take-away net price, gross price and rate are all required ('take_away_required').
function strictHelloCash({refuse=null}={}){
 const articles=[],posts=[];
 const derived=(gross,rate)=>Math.round(gross/(1+rate/100)*10000)/10000;
 const refused=(code,details)=>new Response(JSON.stringify({error:{code,message:'echo of the request',...(details?{details}:{})}}),{status:422});
 const fetch=async(url,init={})=>{
  const {pathname}=new URL(url);
  if(init.method==='GET'&&pathname==='/api/v2/articles')return Response.json({data:[],pagination:{has_more:false}});
  if(init.method!=='POST'||pathname!=='/api/v2/articles')return new Response('{}',{status:404});
  const body=JSON.parse(init.body);
  posts.push(body);
  if(refuse)return refuse(body,refused);
  if(Math.abs(body.net_selling_price-derived(body.gross_selling_price,body.tax_rate))>0.01)return refused('net_selling_price_mismatch');
  if(body.take_away_price_differs&&[body.take_away_net_selling_price,body.take_away_gross_selling_price,body.take_away_tax_rate].some(v=>v==null))return refused('take_away_required');
  if(body.take_away_net_selling_price!=null&&Math.abs(body.take_away_net_selling_price-derived(body.take_away_gross_selling_price,body.take_away_tax_rate??body.tax_rate))>0.01)return refused('take_away_net_selling_price_mismatch');
  const stored={id:900+articles.length,name:body.name,short_name:'',code:body.code??'',ean_code:body.ean_code??'',unit:'',tax_rate:body.tax_rate,
   net_selling_price:derived(body.gross_selling_price,body.tax_rate),gross_selling_price:body.gross_selling_price,purchase_price:null,status:body.status,sort:1,
   category_id:body.category_id??null,take_away_price_differs:body.take_away_price_differs,take_away_gross_selling_price:body.take_away_gross_selling_price,
   take_away_tax_rate:body.take_away_tax_rate,take_away_net_selling_price:derived(body.take_away_gross_selling_price,body.take_away_tax_rate),updated_at:'2026-10-22T08:00:00Z'};
  articles.push(stored);
  return Response.json({data:stored},{status:201});
 };
 return {client:createHelloCashClient({token:'t'.repeat(32),fetch}),posts,articles};
}

test('article.create against HelloCash\'s take-away rule: created with our take-away price, rate and net price; in-house fields as required',async()=>{
 for(const [grossCents,taxRate] of [[850,'7.00'],[1990,'19.00'],[299,'7'],[1,'19']]){
  const api=strictHelloCash();
  const s=setup({ctx:context({product:product({name:'Linsensuppe',sku:null,grossCents,taxRate})}),articles:[],client:{listArticles:api.client.listArticles,createArticle:api.client.createArticle}});
  const r=await s.handlers['article.create'](job('article.create'));
  assert.deepEqual([r.outcome,r.detail?.action,r.message],['succeeded','created','In HelloCash angelegt und verknüpft.'],`${grossCents} ${taxRate}: ${r.message}`);
  const [sent]=api.posts;
  assert.deepEqual([sent.take_away_price_differs,sent.take_away_gross_selling_price,sent.take_away_tax_rate],[true,grossCents/100,Number(taxRate)]);
  assert.deepEqual([sent.gross_selling_price,sent.tax_rate],[grossCents/100,Number(taxRate)],'in-house starts like online (HelloCash requires it on create)');
  assert.deepEqual([s.links[0].remote.takeAwayGrossCents,s.links[0].remote.takeAwayTaxRate],[grossCents,Number(taxRate)],'linked as it is, in sync');
 }
});

test('article.create: HelloCash refusing the article fails the job with a German reason and the code, never the provider text',async()=>{
 const api=strictHelloCash({refuse:(body,refused)=>refused('take_away_required')});
 const s=setup({ctx:context({product:product({name:'Linsensuppe',sku:null})}),articles:[],client:{listArticles:api.client.listArticles,createArticle:api.client.createArticle}});
 let r=await s.handlers['article.create'](job('article.create'));
 assert.deepEqual([r.outcome,r.errorCode],['failed','validation:take_away_required']);
 assert.equal(r.message,'HelloCash hat die Änderung abgelehnt: Für einen eigenen Außer-Haus-Preis braucht HelloCash Preis, Netto-Preis und Steuersatz außer Haus. (take_away_required)');
 assert.equal(s.links.length,0);

 const taken=strictHelloCash({refuse:(body,refused)=>refused('request_validation_failed',{ean_code:['The ean code has already been taken.']})});
 const t=setup({ctx:context({product:product({name:'Linsensuppe',sku:null,ean:'4001'})}),articles:[],client:{listArticles:taken.client.listArticles,createArticle:taken.client.createArticle}});
 r=await t.handlers['article.create'](job('article.create'));
 assert.deepEqual([r.outcome,r.errorCode,r.detail.fields],['failed','validation:request_validation_failed',['ean_code']]);
 assert.match(r.message,/EAN \(falsch oder in HelloCash schon vergeben\)/);
 assert.doesNotMatch(r.message,/already been taken|echo of the request/);
});
