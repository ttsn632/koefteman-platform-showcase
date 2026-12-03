// Online articles between our catalog and HelloCash (src/hellocashCatalog.ts): our fields as HelloCash holds them,
// the PUT body, new articles, deviations and the matching proposals. Pure functions, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const c=await load('hellocashCatalog.ts');
const detail=(over={})=>({id:101,name:'Köfte im Brot',code:'K1',ean:'4001',grossSellingPrice:9.9,taxRate:19,status:'active',categoryId:7,
 takeAwayPriceDiffers:true,takeAwayGrossSellingPrice:8.5,takeAwayTaxRate:7,updatedAt:'2026-10-20T08:00:00Z',...over});
const product=(over={})=>({id:'p1',name:'Köfte im Brot',grossCents:850,taxRate:'7.00',categoryId:'c1',sku:'K1',ean:null,...over});

test('article state: take-away price and rate; without a separate take-away price the counter price and rate apply',()=>{
 assert.deepEqual(c.articleState(detail()),{name:'Köfte im Brot',takeAwayGrossCents:850,takeAwayTaxRate:7,categoryId:'7',status:'active'});
 assert.deepEqual(c.articleState(detail({takeAwayPriceDiffers:false,takeAwayTaxRate:null,categoryId:null})),
  {name:'Köfte im Brot',takeAwayGrossCents:990,takeAwayTaxRate:19,categoryId:null,status:'active'});
 assert.equal(c.articleState(detail({takeAwayGrossSellingPrice:0.1+0.2})).takeAwayGrossCents,30,'float prices become whole cents');
});

test('desired state: our online price and rate, name cut to 150, active; no category of ours leaves the HelloCash category alone',()=>{
 assert.deepEqual(c.desiredState(product(),'7'),{name:'Köfte im Brot',takeAwayGrossCents:850,takeAwayTaxRate:7,categoryId:'7',status:'active'});
 assert.equal(c.desiredState(product({name:'  '+'x'.repeat(200)+' '}),'7').name.length,150);
 assert.ok(!('categoryId' in c.desiredState(product({categoryId:null}),undefined)));
});

test('desired state of a coming-soon product ("Bald verfügbar"): inactive at the till until its day; archived wins (status left as it is)',()=>{
 assert.equal(c.desiredState(product({comingSoon:true}),'7').status,'inactive');
 assert.equal(c.desiredState(product({comingSoon:false}),'7').status,'active');
 assert.ok(!('status' in c.desiredState(product({comingSoon:true,isArchived:true}),'7')));
 assert.deepEqual(c.driftFields(product({comingSoon:false}),'7',{name:'Köfte im Brot',takeAwayGrossCents:850,takeAwayTaxRate:7,categoryId:'7',status:'inactive'}),['status'],
  'its day has come: the reconcile sees the drift and queues the push');
 assert.equal(c.articleCreate(product({comingSoon:true}),'7').status,'inactive','created inactive');
});

test('PUT body: only what differs; price, rate and their net price always together in the take-away fields',()=>{
 const remote=c.articleState(detail());
 assert.equal(c.articleUpdate(c.desiredState(product(),'7'),remote),null);
 assert.deepEqual(c.articleUpdate(c.desiredState(product({name:'Köfte XL'}),'7'),remote),{name:'Köfte XL'});
 assert.deepEqual(c.articleUpdate(c.desiredState(product({grossCents:900}),'7'),remote),
  {take_away_price_differs:true,take_away_gross_selling_price:9,take_away_tax_rate:7,take_away_net_selling_price:8.4112});
 assert.deepEqual(c.articleUpdate(c.desiredState(product({taxRate:19}),'7'),remote),
  {take_away_price_differs:true,take_away_gross_selling_price:8.5,take_away_tax_rate:19,take_away_net_selling_price:7.1429});
 assert.deepEqual(c.articleUpdate(c.desiredState(product(),'8'),{...remote,status:'inactive'}),{category_id:8,status:'active'});
 assert.deepEqual(c.articleUpdate({categoryId:null},remote),{category_id:null});
});

test('new article: in-house equals online at first, both net prices as HelloCash derives them, article number and EAN taken over',()=>{
 const body=c.articleCreate(product({sku:' K1-LONG-ARTICLE-NUMBER-XYZ ',ean:'04001'}),'7');
 assert.deepEqual(body,{name:'Köfte im Brot',tax_rate:7,gross_selling_price:8.5,net_selling_price:7.9439,take_away_price_differs:true,
  take_away_gross_selling_price:8.5,take_away_tax_rate:7,take_away_net_selling_price:7.9439,category_id:7,status:'active',code:'K1-LONG-ARTICLE-NUMB',ean_code:'04001'});
 assert.ok(Math.abs(body.gross_selling_price/(1+body.tax_rate/100)-body.net_selling_price)<=0.01);
 assert.ok(Math.abs(body.take_away_gross_selling_price/(1+body.take_away_tax_rate/100)-body.take_away_net_selling_price)<=0.01);
 const plain=c.articleCreate(product({sku:'',ean:null}),null);
 assert.equal(plain.category_id,null);
 assert.ok(!('code' in plain)&&!('ean_code' in plain));
});

test('new article for a menu (decision M1): its own article with the menu price and rate, without stock tracking',()=>{
 const menu=c.articleCreate(product({name:'Köfte Menü',grossCents:1150,taxRate:'7.00',sku:null,isMenu:true}),'9');
 assert.deepEqual(menu,{name:'Köfte Menü',tax_rate:7,gross_selling_price:11.5,net_selling_price:10.7477,take_away_price_differs:true,
  take_away_gross_selling_price:11.5,take_away_tax_rate:7,take_away_net_selling_price:10.7477,category_id:9,status:'active',stock_status:2});
 assert.ok(!('stock_status' in c.articleCreate(product({isMenu:false}),'7')),'a product keeps HelloCash\'s default stock tracking');
 assert.deepEqual(c.desiredState(product({isMenu:true}),'7'),c.desiredState(product(),'7'),'a linked menu is kept in step like any product');
});

test('deviation: only when HelloCash changed one of our fields after the baseline',()=>{
 const baseline=c.articleState(detail());
 const changed={...baseline,takeAwayGrossCents:990,name:'Köfte Brot'};
 assert.deepEqual(c.deviationFields(null,null,changed,'2026-10-21T00:00:00Z'),[],'no baseline: nothing to compare');
 assert.deepEqual(c.deviationFields(baseline,'2026-10-20T08:00:00Z',changed,'2026-10-20T08:00:00.000Z'),[],'same updated_at');
 assert.deepEqual(c.deviationFields(baseline,'2026-10-20T08:00:00Z',changed,'2026-10-21T00:00:00Z'),['name','takeAwayGrossCents']);
 assert.deepEqual(c.deviationFields(baseline,'2026-10-20T08:00:00Z',baseline,'2026-10-21T00:00:00Z'),[],'stock or counter price changed only');
 assert.deepEqual(c.deviationFields(baseline,null,{...baseline,status:'inactive'},null),['status']);
});

test('proposals: article number first, then EAN without leading zeros, then the name; linked ones stay linked',()=>{
 const products=[product({id:'p1',sku:'k1 '}),product({id:'p2',name:'Ayran',sku:null,ean:'0004001'}),product({id:'p3',name:'Pommes Frites',sku:null}),
  product({id:'p4',name:'Döner',sku:null}),product({id:'p5',name:'Linked',sku:'L1'})];
 const articles=[{id:1,name:'Anything',code:'K1',ean:''},{id:2,name:'Ayran 0,25',code:'',ean:'4001'},{id:3,name:'pommes-frites',code:'',ean:''},
  {id:4,name:'Wasser',code:'',ean:''},{id:5,name:'Linked',code:'L1',ean:''}];
 const m=c.proposeArticleMatches(products,articles,[{productId:'p5',externalId:'5'}]);
 assert.deepEqual(m.get('p1'),{status:'proposal',externalId:'1',reason:'sku',candidates:[{externalId:'1',reason:'sku'}]});
 assert.equal(m.get('p2').reason,'ean');
 assert.equal(m.get('p2').externalId,'2');
 assert.deepEqual([m.get('p3').status,m.get('p3').externalId,m.get('p3').reason],['proposal','3','name']);
 assert.deepEqual(m.get('p4'),{status:'none',candidates:[]});
 assert.deepEqual(m.get('p5'),{status:'linked',externalId:'5',candidates:[]});
});

test('proposals: ambiguity is left to a human, and a stronger match takes the article away from weaker ones',()=>{
 const products=[product({id:'a',name:'Cola',sku:null}),product({id:'b',name:'Cola',sku:null}),product({id:'c',name:'Ayran',sku:null}),
  product({id:'d',name:'Wasser',sku:'W1'}),product({id:'e',name:'Wasser',sku:null})];
 const articles=[{id:10,name:'Cola',code:'',ean:''},{id:11,name:'Ayran',code:'',ean:''},{id:12,name:'AYRAN',code:'',ean:''},{id:13,name:'Wasser',code:'W1',ean:''}];
 const m=c.proposeArticleMatches(products,articles,[]);
 assert.equal(m.get('a').status,'ambiguous');
 assert.equal(m.get('b').status,'ambiguous');
 assert.deepEqual(m.get('c').candidates.map(x=>x.externalId),['11','12']);
 assert.equal(m.get('c').status,'ambiguous');
 assert.deepEqual([m.get('d').status,m.get('d').externalId],['proposal','13']);
 assert.equal(m.get('e').status,'none','article 13 went to the article-number match');
});

test('names compare without case, accents, ß or punctuation; EAN without leading zeros',()=>{
 assert.equal(c.normalizeName('  Köfte-im BROT! '),'kofte im brot');
 assert.equal(c.normalizeName('Großer Spieß'),'grosser spiess');
 assert.equal(c.normalizeEan(' 0004 001 '),'4001');
 assert.equal(c.normalizeSku(' K-1 '),'k-1');
});

test('categories: proposals by name, the runner pick by exact name among active ones, ambiguity none',()=>{
 const remote=[{id:7,name:'Köfte',status:'active'},{id:8,name:'Getränke',status:'active'},{id:9,name:'getränke',status:'inactive'},{id:10,name:'Desserts',status:'active'},{id:11,name:'desserts',status:'active'}];
 const m=c.proposeCategoryMatches([{id:'c1',name:'KÖFTE'},{id:'c2',name:'Getränke'},{id:'c3',name:'Suppen'},{id:'c4',name:'Linked'}],remote,[{categoryId:'c4',externalId:'99'}]);
 assert.deepEqual([m.get('c1').status,m.get('c1').externalId],['proposal','7']);
 assert.equal(m.get('c2').status,'ambiguous','active and inactive Getränke');
 assert.equal(m.get('c3').status,'none');
 assert.equal(m.get('c4').status,'linked');
 assert.deepEqual(c.categoriesNamed(remote,'getränke').map(x=>x.id),[8],'inactive one ignored');
 assert.equal(c.categoriesNamed(remote,'Desserts').length,2,'two active ones');
 assert.deepEqual(c.categoriesNamed(remote,'Neu'),[]);
});

test('tax rates our products use that HelloCash does not offer actively',()=>{
 const rates=[{taxRate:19,status:'active'},{taxRate:7,status:'inactive'},{taxRate:0,status:'active'}];
 assert.deepEqual(c.missingTaxRates([product({taxRate:'7.00'}),product({taxRate:19}),product({taxRate:'10.7'})],rates),[7,10.7]);
});
