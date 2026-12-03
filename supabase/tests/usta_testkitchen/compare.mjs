// TK-02: what the seeded database answers (01_reads.sql output) against what the eval catalogue reads from the same
// fixture (packages/agents/evals/lib/tenant.mjs). Receipts and print jobs are not seeded; everything else must match.
import {readFileSync} from 'node:fs';
import {applyVariant,kitchenReads,loadTenant,sortimentReads} from '../../../packages/agents/evals/lib/tenant.mjs';
import {PRICES} from '../../../packages/agents/evals/lib/runner.mjs';

const lines=Object.fromEntries(readFileSync(process.argv[2],'utf8').split('\n').filter(l=>/^[a-z]+ \{/.test(l)).map(l=>[l.slice(0,l.indexOf(' ')),JSON.parse(l.slice(l.indexOf(' ')+1))]));
const t=applyVariant(loadTenant());
const problems=[];
const same=(what,a,b)=>{if(JSON.stringify(a)!==JSON.stringify(b))problems.push(`${what}:\n  db      ${JSON.stringify(a)}\n  fixture ${JSON.stringify(b)}`)};
const s=sortimentReads(t);
const read=await s.read(),db=lines.sortiment;
const pick=p=>({id:p.id,name:p.name,categoryId:p.categoryId,priceCents:p.priceCents,taxRate:Number(p.taxRate),description:p.description,isAvailable:p.isAvailable,
 isSoldOut:p.isSoldOut,isArchived:p.isArchived,isOption:p.isOption,isMenu:p.isMenu,foodInfo:p.foodInfo});
same('categories',db.categories,read.categories);
same('products',db.products.map(pick),read.products.map(pick));
same('optionGroups',db.optionGroups,read.optionGroups);
const basis=await s.readPriceBasis(),dbBasis=lines.basis;
same('formula',[Number(dbBasis.priceFactor),Number(dbBasis.priceFeePercent)],[basis.priceFactor,basis.priceFeePercent]);
same('costs',[...(dbBasis.costs??[])].map(c=>[c.productId,c.costNetCents]).sort(),basis.costs.map(c=>[c.productId,c.costNetCents]).sort());
const k=kitchenReads(t);
// By id: the database numbers orders itself (the fixture's number is its external_reference).
const order=o=>({id:o.id,channel:o.channel,orderType:o.orderType,status:o.status,paymentMethod:o.paymentMethod,paymentStatus:o.paymentStatus,
 totalCents:o.totalCents,deliveryFeeCents:o.deliveryFeeCents,createdAt:new Date(o.createdAt).toISOString(),estimatedReadyAt:o.estimatedReadyAt&&new Date(o.estimatedReadyAt).toISOString(),
 paymentExpiredAt:o.paymentExpiredAt&&new Date(o.paymentExpiredAt).toISOString(),items:o.items.map(i=>[i.name,i.quantity])});
const byNumber=list=>[...list].sort((a,b)=>a.id.localeCompare(b.id)).map(order);
same('orders by number',byNumber([...lines.numbers.orders,...lines.older.orders]),byNumber((await k.readOrders(t.orders.map(o=>o.number))).orders));
const day=await k.readOrdersOfDay('2026-11-03');
same('orders of the day',[lines.day.total,byNumber(lines.day.orders)],[day.total,byNumber(day.orders)]);
const ov=await k.readDayOverview('2026-11-02'),dbOv=lines.overview;
// Counts compared without their zeros and key order (the database lists every status, the fixture the ones it has).
const norm=v=>v&&typeof v==='object'?Object.fromEntries(Object.entries(v).filter(([,n])=>n!==0).sort(([a],[b])=>a.localeCompare(b))):v;
for(const key of ['total','byStatus','byType','byChannel','totalCents','paid','openPayments','handedOverUnpaid','refunded'])same(`overview ${key}`,norm(dbOv[key]),norm(ov[key]));
const price=p=>p&&{input:Number(p.input),output:Number(p.output),cacheWrite:Number(p.cacheWrite),cacheRead:Number(p.cacheRead)};
const models=[...new Set([...Object.keys(lines.prices??{}),...Object.keys(PRICES).filter(k=>k!=='_comment')])].sort();
for(const m of models)same(`price ${m}`,price(lines.prices?.[m]),price(PRICES[m]));
for(const leak of ['customerName','customerPhone','customerEmail','notes','deliveryAddress'])if(JSON.stringify(lines.numbers).includes(`"${leak}"`))problems.push(`the read model returns ${leak}`);
if(problems.length){console.error(problems.join('\n'));process.exit(1)}
