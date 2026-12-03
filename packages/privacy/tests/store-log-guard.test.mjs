// Mapping store (src/store.ts), logging helper (src/log.ts) and the special-category guard (src/guard.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const {createPseudonymSession}=await load('session.ts');
const {createMemoryMappingStore,MAX_TTL_MS}=await load('store.ts');
const {createSafeLogger}=await load('log.ts');
const {assertModelAllowed,findSpecialCategories,SpecialCategoryError,withoutSpecialCategories}=await load('guard.ts');

const people=[{type:'customer',id:1,name:'Ayşe Yıldız',email:'ayse.yildiz@example.de',phone:'+49 176 99887766'}];

test('store: a mapping lives for its ttl only; reading does not extend it; delete and sweep forget it',()=>{
 let t=1000;
 const store=createMemoryMappingStore({ttlMs:60_000,now:()=>t});
 const session=createPseudonymSession({entities:people});
 const id=store.put(session);
 assert.equal(id,session.id);
 assert.match(id,/^[0-9a-f]{32}$/);
 t+=59_999;
 assert.equal(store.get(id),session);
 t+=1;
 assert.equal(store.get(id),null,'expired');
 assert.equal(store.size,0);
 const other=createPseudonymSession();
 store.put(other,5_000);
 assert.equal(store.delete(other.id),true);
 assert.equal(store.get(other.id),null);
 store.put(createPseudonymSession(),1_000);
 t+=1_000;
 assert.equal(store.sweep(),1);
 assert.equal(store.get('unknown'),null);
});

test('store: ttl is capped at an hour, must be positive; a full store drops the session closest to expiry',()=>{
 let t=0;
 const store=createMemoryMappingStore({now:()=>t,maxSessions:2});
 const long=createPseudonymSession();
 store.put(long,24*60*60*1000);
 t+=MAX_TTL_MS;
 assert.equal(store.get(long.id),null,'never longer than an hour');
 assert.throws(()=>store.put(createPseudonymSession(),0),RangeError);
 const [a,b,c]=[createPseudonymSession(),createPseudonymSession(),createPseudonymSession()];
 store.put(a,1_000);store.put(b,9_000);store.put(c,5_000);
 assert.equal(store.size,2);
 assert.equal(store.get(a.id),null);
 assert.equal(store.get(b.id),b);
 assert.equal(store.get(c.id),c);
});

test('logger: only the pseudonymised form is written, with the same placeholders the model saw',()=>{
 const session=createPseudonymSession({entities:people});
 const request=session.pseudonymize('Hat Ayşe Yıldız (ayse.yildiz@example.de) bestellt?');
 const lines=[];
 const log=createSafeLogger(session,(level,line)=>lines.push([level,line]));
 log.info('model.request',{prompt:'Hat Ayşe Yıldız (ayse.yildiz@example.de) bestellt?',customer:{name:'Ayşe Yıldız',phone:'+49 176 99887766'},tokens:812});
 log.warn('model.answer rejected for Ayşe Yıldız',{answer:'Herr Kowalski, 0221 1234567',session});
 log.error('model.failed',{error:new Error('timeout while asking about ayse.yildiz@example.de')});
 assert.deepEqual(lines.map(l=>l[0]),['info','warn','error']);
 const all=lines.map(l=>l[1]).join('\n');
 for(const clear of ['Ayşe','Yıldız','ayse.yildiz','example.de','99887766','Kowalski','1234567'])assert.ok(!all.includes(clear),`${clear} in ${all}`);
 const first=JSON.parse(lines[0][1]);
 assert.equal(first.prompt,request,'the log shows exactly what the model got');
 assert.equal(first.tokens,812);
 assert.equal(first.level,'info');
 assert.deepEqual(Object.keys(JSON.parse(lines[1][1]).session),['session','placeholders'],'a logged session is a count, never its mapping');
 assert.equal(JSON.parse(lines[2][1]).error.errorName,'Error');
});

test('guard: tagged special categories never go to a cloud model; a local model may see them',()=>{
 const context={question:'Warum war KUNDE_A krank?',documents:[
  {id:'a',kind:'receipt',text:'Rechnung Metro'},
  {id:'b',kind:'letter',sensitive:true,text:'Arbeitsunfähigkeitsbescheinigung'},
  {id:'c',kind:'letter',specialCategories:['religion'],text:'Kirchensteuer'},
  {id:'d',kind:'note',special_categories:'health'},
 ]};
 assert.deepEqual(findSpecialCategories(context),[{path:'documents[1]',categories:['sensitive']},{path:'documents[2]',categories:['religion']},{path:'documents[3]',categories:['health']}]);
 assert.throws(()=>assertModelAllowed(context,'cloud'),err=>{
  assert.ok(err instanceof SpecialCategoryError);
  assert.equal(err.hits.length,3);
  assert.doesNotMatch(err.message,/Arbeitsunfähigkeit|Kirchensteuer/,'the error names paths, never content');
  return true;
 });
 assert.throws(()=>assertModelAllowed(context),SpecialCategoryError,'cloud is the default');
 assert.throws(()=>assertModelAllowed(context,'somewhere'),SpecialCategoryError,'an unknown destination counts as cloud');
 assert.doesNotThrow(()=>assertModelAllowed(context,'local'));
 assert.doesNotThrow(()=>assertModelAllowed({documents:[{id:'a',sensitive:false,specialCategories:[]}]}));
});

test('guard: fails closed on unknown or bare tags; the tagged parts can be withheld instead',()=>{
 assert.deepEqual(findSpecialCategories({specialCategories:['astrology']}),[{path:'',categories:['astrology']}]);
 assert.deepEqual(findSpecialCategories({nested:{deeper:[{special_categories:true}]}}),[{path:'nested.deeper[0]',categories:['unspecified']}]);
 const context={question:'Was kam diese Woche?',documents:[{id:'a'},{id:'b',sensitive:true},{id:'c',meta:{specialCategories:['health']}}],letter:{id:'x',sensitive:true}};
 const {context:safe,withheld}=withoutSpecialCategories(context);
 assert.deepEqual(safe,{question:'Was kam diese Woche?',documents:[{id:'a'}]},'objects with a tagged descendant leave entirely');
 assert.equal(withheld.length,3);
 assert.doesNotThrow(()=>assertModelAllowed(safe));
 assert.deepEqual(withoutSpecialCategories({sensitive:true}).context,undefined);
 const nested={documents:[{id:'b',body:'Arbeitsunfähigkeitsbescheinigung',meta:{specialCategories:['health']}}]};
 const {context:stripped,withheld:nestedWithheld}=withoutSpecialCategories(nested);
 assert.deepEqual(stripped,{documents:[]});
 assert.equal(nestedWithheld.length,1);
 assert.doesNotThrow(()=>assertModelAllowed(stripped));
 assert.ok(!JSON.stringify(stripped).includes('Arbeitsunfähigkeit'));
 const cyclic={a:{}};cyclic.a.back=cyclic;
 assert.deepEqual(findSpecialCategories(cyclic),[]);
});
