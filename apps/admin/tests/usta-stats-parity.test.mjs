// Usta's statistics and the admin's own numbers (docs/USTA_OEFFNUNGSZEITEN_STATISTIKEN.md), on the orders of
// supabase/tests/usta_hours_stats/01_fixtures.sql (its uh.order lines). Usta counts revenue exactly as the Statistiken page
// (get_marketing_stats_v1; SQL UH-07 checks both functions give the same totals). The Übersicht (overviewModel.ts) leaves
// online payments still open out; Usta names those apart (openOnline), so Übersicht = Usta − openOnline. Here the
// Übersicht's own code counts the fixture orders and must give the numbers 02_checks.sql (UH-07, UH-08) expects from
// usta_stats_revenue_v1 and usta_stats_peak_hours_v1 (written here as literals) minus that part. A change of either rule breaks one of the two.
// Synthetic data.
process.env.TZ='Europe/Berlin';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {srcModule} from './mount-shell.mjs';

const {countsAsRevenue,dayStats}=await srcModule('overviewModel.ts');
const fixture=readFileSync(new URL('../../../supabase/tests/usta_hours_stats/01_fixtures.sql',import.meta.url),'utf8');
// select uh.order(n, 'created', 'channel', 'type', 'status', 'method', 'payment', total[, 'tenant']);
const ORDER=/^select uh\.order\((\d+), '([^']+)', '(\w+)', '(\w+)', '(\w+)', '(\w+)', '(\w+)', (\d+)(?:, '(\w)')?\);$/;
const orders=fixture.split('\n').map(l=>ORDER.exec(l.trim())).filter(Boolean).map(m=>({n:Number(m[1]),created_at:new Date(m[2].replace(' ','T').replace(/([+-]\d\d)$/,'$1:00')).toISOString(),
 channel:m[3],order_type:m[4],status:m[5],payment_method:m[6],payment_status:m[7],total_cents:Number(m[8]),tenant:m[9]??'a'}));
const a=orders.filter(o=>o.tenant==='a');
const localDay=o=>new Date(o.created_at).toLocaleDateString('sv-SE');
const inNovember=o=>localDay(o)>='2026-11-01'&&localDay(o)<='2026-11-30';
// The Statistiken page's rule (get_marketing_stats_v1) and Usta's open online part (usta_stats_orders), in plain JS.
const statistiken=o=>o.status!=='cancelled'&&!['refunded','failed'].includes(o.payment_status);
const openOnline=o=>statistiken(o)&&!countsAsRevenue(o);

test('the fixture is read: twelve orders of A, one of B; the two rules differ only by the open online payment',()=>{
 assert.equal(a.length,12);assert.equal(orders.length,13);
 assert.deepEqual(a.filter(countsAsRevenue).map(o=>o.n),[1,2,3,4,7,9,10,11],'Übersicht');
 assert.deepEqual(a.filter(statistiken).map(o=>o.n),[1,2,3,4,5,7,9,10,11],'Statistiken and Usta');
 assert.deepEqual(a.filter(openOnline).map(o=>({n:o.n,method:o.payment_method,payment:o.payment_status})),[{n:5,method:'stripe',payment:'pending'}]);
});

test('November (UH-07): Usta 8 orders, 138,50 € with 1 order, 15,00 € online still open; the Übersicht counts 7, 123,50 €',()=>{
 const nov=a.filter(inNovember);
 assert.deepEqual([nov.filter(statistiken).length,nov.filter(statistiken).reduce((s,o)=>s+o.total_cents,0)],[8,13850]);
 const overview=dayStats(nov);
 assert.equal(overview.orders,8-1);assert.equal(overview.cents,13850-1500,'Übersicht = Usta − openOnline');
 assert.deepEqual(Object.fromEntries(overview.byType.map(t=>[t.label,t.count])),{Abholung:3-1,Kiosk:1,Lieferung:2,Telefon:1,Theke:1},'channels as Usta labels them (UH-07), minus the open one (Abholung)');
 const perDay=d=>dayStats(a.filter(o=>localDay(o)===d)).cents;
 assert.deepEqual(['2026-11-23','2026-11-24','2026-11-30'].map(perDay),[8750-1500,4100,1000]);
 assert.deepEqual([dayStats(a.filter(o=>localDay(o)==='2026-12-01')).orders,perDay('2026-12-01')],[1,600],'00:10 on 01.12. is December in both');
});

test('busy hours (UH-08): the Übersicht\'s revenue per hour of the day is Usta\'s minus the open online order at 19 h',()=>{
 const hourly=dayStats(a.filter(inNovember)).hourly;
 assert.deepEqual(Object.fromEntries(hourly.map((c,h)=>[h,c]).filter(([,c])=>c>0)),{11:2000,12:3850,18:3100,23:3400});
 assert.equal(new Date(a.find(o=>o.n===5).created_at).getHours(),19);
});
