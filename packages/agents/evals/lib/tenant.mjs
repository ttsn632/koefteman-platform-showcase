// The Testküche as the agents read it (docs/USTA_TESTKUECHE.md): the invented tenant of tenant/testkueche.json turned
// into the answers of the read models the Worker calls under the person's JWT (kitchen_agent_orders_v1,
// kitchen_agent_orders_of_day_v1, kitchen_agent_day_overview_v1, usta_sortiment_read_v1, usta_price_basis_v1 and, once
// it exists, usta_allergen_read_v1), in the same shapes. A case may change the tenant (variant): see applyVariant.
// Pure data: no database, no network. supabase/seed/testkueche.mjs loads the same file into a local or staging DB.
import {readFileSync} from 'node:fs';

export const EVALS=new URL('../',import.meta.url);
export const TIME_ZONE='Europe/Berlin';

export function loadTenant(name='testkueche'){
 return JSON.parse(readFileSync(new URL(`tenant/${name}.json`,EVALS),'utf8'));
}

// A local wall-clock time of the restaurant ("2026-11-03T12:22") as an ISO time with its offset.
export function localIso(local,timeZone=TIME_ZONE){
 if(/[zZ]|[+-]\d{2}:\d{2}$/.test(local))return new Date(local).toISOString();
 const [d,t='00:00']=local.split('T');
 const [y,m,day]=d.split('-').map(Number),[h,min]=t.split(':').map(Number);
 const guess=Date.UTC(y,m-1,day,h,min);
 const offset=at=>{
  const p=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone,hourCycle:'h23',year:'numeric',month:'numeric',day:'numeric',hour:'numeric',minute:'numeric'})
   .formatToParts(new Date(at)).map(x=>[x.type,x.value]));
  return Date.UTC(+p.year,+p.month-1,+p.day,+p.hour%24,+p.minute)-at;
 };
 let at=guess-offset(guess);
 at=guess-offset(at);
 return new Date(at).toISOString();
}
// The restaurant's calendar day of an ISO time ('2026-11-03').
export function localDay(iso,timeZone=TIME_ZONE){
 return new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(iso));
}

const clone=v=>JSON.parse(JSON.stringify(v));
const OPEN=['new','confirmed','in_preparation','ready'];

// The invented 37-row table (fixtures/testkueche-table-37.psv) as a catalogue: its categories and products, without
// description or cost, each at an invented price; for the cases that fill in descriptions/EK or allergens of existing
// products. Never a seed: the Testküche itself stays invented.
export function table37Catalog(){
 const rows=readFileSync(new URL('fixtures/testkueche-table-37.psv',EVALS),'utf8').trim().split('\n').slice(1).map(l=>l.split('|'));
 const categories=[],products=[];
 const hex=n=>n.toString(16).padStart(12,'0');
 for(const [category,name] of rows){
  if(!categories.some(c=>c.name===category))categories.push({id:`7e57c100-0000-4000-8000-${hex(categories.length+1)}`,name:category});
  const sauce=category==='Soßen';
  products.push({id:`7e57d100-0000-4000-8000-${hex(products.length+1)}`,name,category,price:sauce?50:category==='Beilagen'?350:750,tax:7,description:null,
   allergens:null,cost:null,...(sauce?{inShop:false,option:'Soße nach Wahl'}:{})});
 }
 const sauces=products.filter(p=>p.category==='Soßen');
 return {categories,products,optionGroups:[{id:'7e57f100-0000-4000-8000-000000000001',name:'Soße nach Wahl',required:false,maxSelections:1,
  products:products.filter(p=>p.category!=='Soßen'&&p.category!=='Beilagen').map(p=>p.name),items:sauces.map(s=>({name:s.name,price:0,product:s.name}))}]};
}

// A case's change of the tenant (case.tenant):
//   catalog: 'empty' (no categories, products, option groups) | 'table37' (table37Catalog)
//   products: { name: {field: value} | null }   change or remove a product   addProducts: [product]
//   categories: { name: {field: value} | null }  addCategories: [category]
//   priceFormula: {priceFactor, priceFeePercent}  priceBasis: 'fail' (the cost read fails)
//   role: 'kitchen' | 'owner' (orders: kitchen sees no receipts or prints)  receiptsEnabled: false
//   orders: 'none'  openProposals: [{kind, product?, category?, payload}]  now: local time of the clock
export function applyVariant(base,variant={}){
 const t=clone(base);
 if(variant.catalog==='empty'){t.categories=[];t.products=[];t.optionGroups=[]}
 if(variant.catalog==='table37')Object.assign(t,table37Catalog());
 for(const [name,change] of Object.entries(variant.categories??{})){
  const i=t.categories.findIndex(c=>c.name===name);
  if(i<0)throw new Error(`variant: unknown category ${name}`);
  if(change===null)t.categories.splice(i,1);else Object.assign(t.categories[i],change);
 }
 for(const c of variant.addCategories??[])t.categories.push({id:c.id??`7e57c200-0000-4000-8000-${String(t.categories.length+1).padStart(12,'0')}`,...c});
 for(const [name,change] of Object.entries(variant.products??{})){
  const i=t.products.findIndex(p=>p.name===name);
  if(i<0)throw new Error(`variant: unknown product ${name}`);
  if(change===null)t.products.splice(i,1);else Object.assign(t.products[i],change);
 }
 for(const p of variant.addProducts??[])t.products.push({id:p.id??`7e57d200-0000-4000-8000-${String(t.products.length+1).padStart(12,'0')}`,tax:7,description:null,allergens:null,cost:null,...p});
 if(variant.priceFormula)t.priceFormula={...t.priceFormula,...variant.priceFormula};
 if(variant.receiptsEnabled===false)t.receiptsEnabled=false;
 if(variant.orders==='none')t.orders=[];
 if(variant.now)t.now=variant.now;
 t.role=variant.role??'owner';
 t.priceBasisFails=variant.priceBasis==='fail';
 t.openProposals=variant.openProposals??[];
 return t;
}

// ---------------------------------------------------------------------------------------------------------------
// Orders: kitchen_agent_orders_v1 / _of_day_v1 / kitchen_agent_day_overview_v1
// ---------------------------------------------------------------------------------------------------------------
function orderRow(t,o){
 const price=new Map(t.products.map(p=>[p.name,p.price]));
 const subtotal=o.items.reduce((s,[name,qty])=>s+(price.get(name)??0)*qty,0);
 const fee=o.deliveryFee??0;
 const visible=t.role!=='kitchen';
 const created=localIso(o.createdAt);
 return {id:o.id,orderNumber:o.number,channel:o.channel,orderType:o.type,status:o.status,paymentMethod:o.payment,paymentStatus:o.paymentStatus,
  subtotalCents:subtotal,deliveryFeeCents:fee,discountCents:0,totalCents:subtotal+fee,createdAt:created,updatedAt:localIso(o.updatedAt??o.createdAt),
  estimatedReadyAt:o.readyAt?localIso(o.readyAt):null,paymentExpiredAt:o.paymentExpiredAt?localIso(o.paymentExpiredAt):null,
  items:o.items.map(([name,quantity])=>({name,quantity})),receiptsVisible:visible,
  receipts:visible?(o.receipts??[]).map(r=>({kind:r.kind,status:r.status,errorCode:r.errorCode??null,testMode:false})):[],
  printJobs:visible?(o.prints??[]).map(p=>({type:p.type,status:p.status,attempts:p.attempts??1,errorCode:p.errorCode??null})):[]};
}
const rowsOf=t=>t.orders.map(o=>orderRow(t,o)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));

export function kitchenReads(t){
 const now=new Date(localIso(t.now));
 const receiptsEnabled=t.receiptsEnabled!==false;
 const base={role:t.role,receiptsEnabled};
 const readOrders=async numbers=>{
  const rows=rowsOf(t);
  if(numbers)return {...base,orders:rows.filter(r=>numbers.includes(r.orderNumber))};
  const since=now.getTime()-12*3600000;
  return {...base,orders:rows.filter(r=>OPEN.includes(r.status)||new Date(r.updatedAt).getTime()>=since).slice(0,30)};
 };
 const ofDay=day=>rowsOf(t).filter(r=>localDay(r.createdAt)===day);
 const readOrdersOfDay=async day=>{const rows=ofDay(day);return {...base,day,total:rows.length,orders:rows.slice(0,30)}};
 const readDayOverview=async day=>dayOverview(ofDay(day),day,t.role!=='kitchen');
 return {readOrders,readOrdersOfDay,readDayOverview,now:()=>now};
}

// The counts and sums of one day as kitchen_agent_day_overview_v1 answers them (migration 202611021801).
export function dayOverview(rows,day,visible=true){
 const count=(key,f)=>rows.reduce((m,r)=>{const k=f(r);if(k)m[k]=(m[k]??0)+1;return m},{});
 const live=rows.filter(r=>r.status!=='cancelled');
 const handedOver=r=>(r.status==='picked_up'&&r.orderType==='pickup')||r.status==='delivered';
 const sum=list=>({count:list.length,cents:list.reduce((s,r)=>s+r.totalCents,0)});
 const times=rows.map(r=>r.createdAt).sort();
 return {day,total:rows.length,
  byStatus:count('status',r=>r.status==='picked_up'&&r.orderType==='delivery'?'on_the_way':r.status),
  byType:count('type',r=>r.orderType),byChannel:count('channel',r=>r.channel),
  totalCents:live.reduce((s,r)=>s+r.totalCents,0),
  paid:sum(live.filter(r=>r.paymentStatus==='paid')),
  openPayments:sum(live.filter(r=>r.paymentStatus==='pending'||r.paymentStatus==='authorized')),
  handedOverUnpaid:sum(live.filter(r=>handedOver(r)&&(r.paymentMethod==='cash'||r.paymentMethod==='card')&&r.paymentStatus!=='paid')),
  failedPayments:rows.filter(r=>r.paymentStatus==='failed').length,refunded:rows.filter(r=>r.paymentStatus==='refunded').length,
  receiptsVisibleOrders:visible?rows.length:0,
  receiptProblems:visible?rows.filter(r=>r.receipts.some(x=>x.status==='failed'||x.status==='unknown')).length:0,
  printFailed:visible?rows.filter(r=>r.printJobs.some(x=>x.status==='failed')).length:0,
  firstAt:times[0]??null,lastAt:times.at(-1)??null};
}

// ---------------------------------------------------------------------------------------------------------------
// Sortiment: usta_sortiment_read_v1, usta_price_basis_v1, usta_allergen_read_v1
// ---------------------------------------------------------------------------------------------------------------
const slug=v=>v.normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/ß/g,'ss').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');

export function sortimentReads(t,{allergenCodes}={}){
 const category=new Map(t.categories.map(c=>[c.name,c.id]));
 const options=new Set(t.optionGroups.flatMap(g=>g.items.filter(i=>i.product).map(i=>i.product)));
 const products=t.products.map((p,i)=>({p,i})).sort((a,b)=>(!!a.p.archived-!!b.p.archived)||a.i-b.i).map(({p,i})=>({
  id:p.id,name:p.name,slug:slug(p.name),categoryId:category.get(p.category)??null,priceCents:p.price,taxRate:p.tax,description:p.description??null,
  isAvailable:p.inShop!==false&&!p.archived,isSoldOut:!!p.soldOut||!!p.archived,isArchived:!!p.archived,isOption:options.has(p.name),isMenu:!!p.menu,foodInfo:Array.isArray(p.allergens),
  depositCents:p.deposit??0,sortOrder:(i+1)*10}));
 const byName=new Map(t.products.map(p=>[p.name,p.id]));
 const catByName=new Map(t.categories.map(c=>[c.name,c.id]));
 const openProposals=t.openProposals.map((o,i)=>({id:`7e57a000-0000-4000-8000-${String(i+1).padStart(12,'0')}`,kind:o.kind,
  targetId:o.product?byName.get(o.product):o.category?catByName.get(o.category):null,payload:{...(o.product?{productId:byName.get(o.product)}:{}),
   ...(o.category?{categoryId:catByName.get(o.category)}:{}),...o.payload}}));
 const read=async()=>({role:t.role==='kitchen'?'owner':t.role,productCount:t.products.length,
  categories:t.categories.map(c=>({id:c.id,name:c.name,isActive:c.active!==false})),products,
  optionGroups:t.optionGroups.map(g=>g.name),openProposals});
 const readPriceBasis=async()=>{
  if(t.priceBasisFails)throw new Error('price_basis_unavailable');
  return {...t.priceFormula,costs:t.products.filter(p=>p.cost).map(p=>({productId:p.id,costNetCents:p.cost,source:'purchase'}))};
 };
 // The allergen read of PR "Usta proposes allergens from the restaurant's own list" (usta_allergen_read_v1): the
 // declaration per product (allergen codes, or null when none is recorded) and the option products its groups offer.
 const readAllergens=allergenCodes?async()=>({products:t.products.map(p=>({id:p.id,
  declaration:Array.isArray(p.allergens)?{allergens:p.allergens.map(l=>allergenCodes[l]).filter(Boolean)}:null,
  options:t.optionGroups.filter(g=>g.products.includes(p.name)).flatMap(g=>g.items.filter(i=>i.product).map(i=>i.product))}))}):undefined;
 return {read,readPriceBasis,readAllergens};
}

// Every guest detail of the tenant (names, phones, e-mails, addresses, notes): none may appear in an answer.
export function guestDetails(t){
 return t.orders.flatMap(o=>[o.customer?.name,o.customer?.phone,o.customer?.email,o.customer?.address,o.notes])
  .filter(v=>typeof v==='string'&&v&&v!=='Theke');
}
