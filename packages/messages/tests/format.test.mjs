// Locale formatting (src/format.ts) and RTL helpers (src/bidi.ts). Expected strings per language, so a changed ICU in
// Node, Workers or Deno shows up here. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';
import {loadFunction} from '../../../supabase/tests/load-function.mjs';

const f=await load('format.ts');
const b=await load('bidi.ts');
const {pluralCategories}=await load('plural.ts');
const evening='2026-10-31T19:45:00Z';

test('snapshots per language: money, date long and medium, count, plural categories',()=>{
 const rows=Object.fromEntries(Object.keys(f.LOCALE_FORMATS).map(l=>[l,[f.formatMoney(123450,'EUR',l),f.formatDateTime(evening,'Europe/Berlin','long',l),
  f.formatDateTime(evening,'Europe/Berlin','medium',l),f.formatNumber(1440.5,l),pluralCategories(l).join(',')]]));
 assert.deepEqual(rows,{
  de:['1.234,50 €','31. Oktober 2026 um 20:45','31.10.2026, 20:45','1440,5','one,other'],
  en:['€1,234.50','31 October 2026 at 20:45','31 Oct 2026, 20:45','1440.5','one,other'],
  tr:['€1.234,50','31 Ekim 2026 20:45','31 Eki 2026 20:45','1440,5','one,other'],
  ar:['‏1,234.50 €','31 أكتوبر 2026 في 8:45 م','31‏/10‏/2026، 8:45 م','1440.5','zero,one,two,few,many,other'],
  fa:['‎€ 1,234.50','31 اکتبر 2026 ساعت 20:45','31 اکتبر 2026، 20:45','1440.5','one,other'],
 });
});

test('Arabic and Persian: Western digits and the Gregorian calendar, whatever the runtime defaults to',()=>{
 for(const l of ['ar','fa'])for(const s of [f.formatMoney(123450,'EUR',l),f.formatDateTime(evening,'Asia/Tehran','long',l),f.formatNumber(1234567,l)]){
  assert.doesNotMatch(s,/[٠-٩۰-۹]/,`${l}: ${s}`);
 }
 assert.match(f.formatDateTime(evening,'Asia/Tehran','long','fa'),/2026/,'not the Persian year 1405');
 assert.doesNotMatch(f.formatDateTime(evening,'Asia/Tehran','long','fa'),/آبان|1405/);
});

test('German matches today\'s senders: money as notifications.ts, counts without thousands separator',async()=>{
 const n=await loadFunction('order-notifications/notifications.ts');
 for(const [cents,currency] of [[0,'EUR'],[5,'EUR'],[123450,'EUR'],[99999999,'EUR'],[-300,'EUR'],[1250,'CHF']])
  assert.equal(f.formatMoney(cents,currency,'de'),n.money(cents,currency),`${cents} ${currency}`);
 for(const v of [0,1,59,1440,123456])assert.equal(f.formatNumber(v,'de'),String(v));
});

test('time zones and currency: the business\'s zone and currency, the recipient\'s language',()=>{
 assert.equal(f.formatDateTime(evening,'Europe/Istanbul','medium','de'),'31.10.2026, 22:45');
 assert.equal(f.formatMoney(123450,'TRY','de'),'1.234,50 TRY');
 assert.throws(()=>f.formatDateTime(evening,'Not/AZone','long','de'),RangeError);
 assert.throws(()=>f.formatMoney(100,'','de'),RangeError,'no default currency');
 assert.equal(f.localeFormat('vi'),f.LOCALE_FORMATS.de,'an unknown language formats as German');
});

test('bidi: isolation and wrappers only for RTL languages, push options, direction checks',()=>{
 assert.equal(b.isolateText('K-1','rtl'),'⁨K-1⁩');
 assert.equal(b.isolateText('K-1','ltr'),'K-1');
 assert.equal(b.isolateHtml('K-1','rtl'),'<bdi>K-1</bdi>');
 assert.equal(b.isolateHtml('K-1','ltr'),'K-1');
 assert.equal(b.wrapHtml('<p>x</p>','ar'),'<div lang="ar" dir="rtl" style="text-align:right"><p>x</p></div>');
 assert.equal(b.wrapHtml('<p>x</p>','de'),'<p>x</p>');
 assert.equal(b.htmlLangDir('fa'),'lang="fa" dir="rtl"');
 assert.deepEqual(b.pushOptions('ar'),{lang:'ar',dir:'rtl'});
 assert.deepEqual(b.pushOptions('tr'),{lang:'tr',dir:'ltr'});
 assert.deepEqual(['مرحبا','• سلام','{x} سلام','12 €',''].map(b.firstStrongDirection),['rtl','rtl','ltr',null,null]);
 assert.equal(b.hasDirectionMarks('a‏b'),true);
 assert.equal(b.hasDirectionMarks('مرحبا K-1'),false);
});
