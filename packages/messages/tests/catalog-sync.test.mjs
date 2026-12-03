// Keeps every catalog language in step with German (docs/NACHRICHTEN_SPRACHE.md "Neue Texte"): every German key in
// every language, the same placeholders, the plural forms of the language, RTL texts starting with an RTL letter; a
// translation of an older German text only warns. A new German key without its translations fails here. Today the
// catalog is German only, so the checker itself is proven on broken fixtures. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const {SOURCE,TRANSLATIONS}=await load('catalog/index.ts');
const {sourceProblems,catalogProblems,sourceHash,placeholders}=await load('check.ts');
const {LOCALE_FORMATS,DEFAULT_LOCALE}=await load('format.ts');
const {renderMessage}=await load('render.ts');

test('German source: every placeholder declared and used, plural forms complete, typed variables only',()=>{
 assert.deepEqual(sourceProblems(SOURCE),[]);
 const kinds=new Set(['text','number','money','dateTime.long','dateTime.medium','message','lines','list']);
 for(const [key,entry] of Object.entries(SOURCE))for(const [name,kind] of Object.entries(entry.vars??{}))assert.ok(kinds.has(kind),`${key}.${name}: ${kind}`);
 // The three mails sent to owners and staff today, with the labels they use.
 for(const key of ['invitation','alert','payment.late','payment.late_discounts','payment.cancelled'])assert.ok(SOURCE[key].subject&&SOURCE[key].text,key);
 for(const role of ['owner','admin','staff','cashier','kitchen','driver'])assert.ok(SOURCE[`role.${role}`],role);
 for(const s of ['checkout_stuck','checkout_needs_review','payment_alerts_open','outbox_failed','outbox_stuck','orders_unacknowledged','reconciliation_overdue'])
  assert.ok(SOURCE[`alert.signal.${s}`],s);
});

test('every catalog language: all German keys, same placeholders, its plural forms, RTL rules',()=>{
 assert.equal(DEFAULT_LOCALE,'de');
 assert.equal(TRANSLATIONS.de,undefined,'German is the source, not a translation');
 for(const [locale,catalog] of Object.entries(TRANSLATIONS)){
  assert.ok(LOCALE_FORMATS[locale],`${locale} has a format`);
  const {errors,warnings}=catalogProblems(SOURCE,catalog,locale);
  assert.deepEqual(errors,[],locale);
  if(warnings.length)console.log(`stale ${locale} translations (German changed since):\n${warnings.join('\n')}`);
 }
});

test('German fallback: every key renders in German for a language without a catalog',()=>{
 const sample={text:'x',number:2,money:{cents:100,currency:'EUR'},'dateTime.long':{at:0,timeZone:'UTC'},'dateTime.medium':{at:0,timeZone:'UTC'},
  message:'role.owner',lines:['a'],list:['a','b']};
 for(const [key,entry] of Object.entries(SOURCE)){
  const vars=Object.fromEntries(Object.entries(entry.vars??{}).map(([name,kind])=>[name,sample[kind]]));
  const events=[],german=renderMessage(key,'de',vars),other=renderMessage(key,'vi',vars,{onFallback:e=>events.push(e)});
  assert.deepEqual([other.locale,other.subject,other.text,other.html],['de',german.subject,german.text,german.html],key);
  assert.deepEqual(events,[{key,locale:'vi',reason:'unsupported_locale'}],key);
 }
});

const source={
 'a.plain':{text:'Hallo {name}',vars:{name:'text'}},
 'a.mail':{subject:'Betreff {order}',text:'Text {order}',vars:{order:'text'}},
 'a.count':{text:{one:'{count} Punkt',other:'{count} Punkte'},vars:{count:'number'},plural:'count'},
};
const entry=(key,texts,over={})=>({...texts,status:'machine',sourceHash:sourceHash(source[key]),...over});
const complete={'a.plain':entry('a.plain',{text:'Merhaba {name}'}),'a.mail':entry('a.mail',{subject:'Konu {order}',text:'Metin {order}'}),
 'a.count':entry('a.count',{text:{one:'{count} puan',other:'{count} puan'}})};

test('the checker: a complete, current translation passes',()=>{
 assert.deepEqual(sourceProblems(source),[]);
 assert.deepEqual(catalogProblems(source,complete,'tr'),{errors:[],warnings:[]});
});

test('the checker: missing and unknown keys, missing parts',()=>{
 const {['a.plain']:_,...rest}=complete;
 assert.deepEqual(catalogProblems(source,{...rest,'a.extra':entry('a.plain',{text:'x {name}'})},'tr').errors,['tr a.plain: missing','tr a.extra: not a German key']);
 assert.deepEqual(catalogProblems(source,{...complete,'a.mail':entry('a.mail',{text:'Metin {order}'})},'tr').errors,['tr a.mail: subject is missing']);
});

test('the checker: placeholders must match German exactly',()=>{
 const {errors}=catalogProblems(source,{...complete,'a.plain':entry('a.plain',{text:'Merhaba {isim}'}),'a.mail':entry('a.mail',{subject:'Konu',text:'Metin {order} {order}'})},'tr');
 assert.deepEqual(errors,['tr a.plain: text has {isim}, German has {name}','tr a.mail: subject has {}, German has {order}']);
 assert.deepEqual(placeholders({one:'{a} {b}',other:'{c}'}),['a','b','c']);
});

test('the checker: plural forms are exactly the categories of the language, six for Arabic',()=>{
 const forms=['zero','one','two','few','many','other'];
 const ar=text=>({'a.count':entry('a.count',{text})});
 const arabic=Object.fromEntries(forms.map(c=>[c,`نقاط {count} ${c}`]));
 assert.deepEqual(catalogProblems({'a.count':source['a.count']},ar(arabic),'ar').errors,[]);
 assert.deepEqual(catalogProblems({'a.count':source['a.count']},ar({one:'نقطة {count}',other:'نقاط {count}'}),'ar').errors,
  ['ar a.count: text has plural forms one,other, ar needs zero,one,two,few,many,other']);
 assert.deepEqual(catalogProblems({'a.count':source['a.count']},ar('نقاط {count}'),'ar').errors,['ar a.count: text needs the plural forms zero,one,two,few,many,other']);
 assert.deepEqual(catalogProblems(source,{...complete,'a.plain':entry('a.plain',{text:{one:'{name}',other:'{name}'}})},'tr').errors,['tr a.plain: text has plural forms, German has none']);
 assert.deepEqual(sourceProblems({'x':{text:{one:'{count}',other:'{count}'},vars:{count:'text'},plural:'count'}}),['x: plural forms need a number variable in plural']);
 assert.deepEqual(sourceProblems({'x':{text:{other:'{count}'},vars:{count:'number'},plural:'count'}}),['x: text has plural forms other, de needs one,other']);
});

test('the checker: a translation of an older German text only warns',()=>{
 const changed={...source,'a.plain':{...source['a.plain'],text:'Hallo {name}!'}};
 assert.deepEqual(catalogProblems(changed,complete,'tr'),{errors:[],warnings:['tr a.plain: made from an older German text']});
});

test('the checker: RTL texts start with an RTL letter and carry no hard direction marks',()=>{
 const one={'a.plain':source['a.plain']};
 assert.deepEqual(catalogProblems(one,{'a.plain':entry('a.plain',{text:'مرحبا {name}'})},'ar').errors,[]);
 assert.deepEqual(catalogProblems(one,{'a.plain':entry('a.plain',{text:'• مرحبا {name}'})},'fa').errors,[],'leading punctuation is neutral');
 // A text that opens with a variable can be laid out left to right by a client that ignores the isolates.
 assert.deepEqual(catalogProblems(one,{'a.plain':entry('a.plain',{text:'{name} مرحبا'})},'fa').errors,['fa a.plain: text does not start with a right-to-left letter']);
 assert.deepEqual(catalogProblems(one,{'a.plain':entry('a.plain',{text:'Hello {name} مرحبا'})},'ar').errors,['ar a.plain: text does not start with a right-to-left letter']);
 assert.deepEqual(catalogProblems(one,{'a.plain':entry('a.plain',{text:'مرحبا ‎{name}'})},'ar').errors,['ar a.plain: text contains a hard direction mark']);
});

test('sourceHash: stable, and changes with any German text',()=>{
 const h=sourceHash(source['a.mail']);
 assert.match(h,/^[0-9a-f]{14}$/);
 assert.equal(sourceHash({...source['a.mail']}),h);
 assert.notEqual(sourceHash({...source['a.mail'],subject:'Betreff  {order}'}),h);
 assert.notEqual(sourceHash({...source['a.mail'],text:'Text {order}.'}),h);
 assert.equal(sourceHash({text:{other:'b',one:'a'}}),sourceHash({text:{one:'a',other:'b'}}),'plural key order does not matter');
});
