#!/usr/bin/env node
// Usta-Testküche seed (docs/USTA_TESTKUECHE.md): loads the invented test business of
// packages/agents/evals/tenant/testkueche.json (categories, products with options, sauces, costs, allergens partly
// missing, sample orders in every state) into a LOCAL Supabase or the STAGING project. Never production.
//   node supabase/seed/testkueche.mjs --sql                       print the SQL only
//   node supabase/seed/testkueche.mjs --db-url "$LOCAL_DB_URL"    local database (localhost, 127.0.0.1, ::1, host.docker.internal)
//   node supabase/seed/testkueche.mjs --db-url "$STAGING_DB_URL" --staging-ref <staging-ref>
//   --keep-dates  orders keep the fixture's dates (default: shifted so the fixture's "now" is the present)
// Guards: the URL must not name a production project ref (PRODUCTION_REFS), a remote URL needs --staging-ref naming its
// own ref, and the SQL itself stops when the database holds any other tenant than the Testküche and the staging test
// tenant. Idempotent: run it again to reset the Testküche's data. Synthetic data only.
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

// The production Supabase project (docs/security/DEV-002-RELEASE-RUNBOOK.md). A seed never runs there.
export const PRODUCTION_REFS=['prodprojectrefplaceh'];
const LOCAL_HOSTS=new Set(['localhost','127.0.0.1','::1','[::1]','host.docker.internal','0.0.0.0']);
const STAGING_TENANT='5ea90000-0000-4000-8000-000000000001';
const TENANT_FILE=new URL('../../packages/agents/evals/tenant/testkueche.json',import.meta.url);
// The project refs a Postgres URL names: in the host (db.<ref>.supabase.co, <ref>.supabase.co) and in the pooler's user
// (postgres.<ref>).
export function projectRefs(url){
 const refs=new Set();
 for(const m of String(url.hostname).matchAll(/(?:^|\.)([a-z0-9]{20})(?=\.supabase\.(?:co|com|in|net))/g))refs.add(m[1]);
 const user=decodeURIComponent(url.username??'');
 const pooled=/^[a-z_]+\.([a-z0-9]{20})$/.exec(user);
 if(pooled)refs.add(pooled[1]);
 return [...refs];
}

// Whether the seed may run against this database URL: {ok: true, target} or {ok: false, reason}.
export function checkDbUrl(raw,{stagingRef}={}){
 let url;
 try{url=new URL(raw)}catch{return {ok:false,reason:'Keine gültige Datenbank-URL (postgresql://…).'}}
 if(!/^postgres(ql)?:$/.test(url.protocol))return {ok:false,reason:'Nur postgresql://-URLs.'};
 const all=`${raw}`.toLowerCase();
 const refs=projectRefs(url);
 if(PRODUCTION_REFS.some(r=>refs.includes(r)||all.includes(r)))return {ok:false,reason:'Die URL zeigt auf das Produktiv-Projekt. Der Testküchen-Seed läuft nie in der Produktion.'};
 const host=url.hostname.toLowerCase();
 if(LOCAL_HOSTS.has(host)){
  if(stagingRef)return {ok:false,reason:'--staging-ref passt nicht zu einer lokalen Datenbank.'};
  return {ok:true,target:'local'};
 }
 if(!stagingRef)return {ok:false,reason:'Entfernte Datenbank: nur Staging, und nur mit --staging-ref <ref des Staging-Projekts>.'};
 if(!/^[a-z0-9]{20}$/.test(stagingRef))return {ok:false,reason:'--staging-ref ist keine Supabase-Projekt-Ref (20 Zeichen a–z, 0–9).'};
 if(PRODUCTION_REFS.includes(stagingRef))return {ok:false,reason:'--staging-ref nennt das Produktiv-Projekt.'};
 if(!refs.includes(stagingRef))return {ok:false,reason:'Die URL gehört nicht zum genannten Staging-Projekt.'};
 return {ok:true,target:'staging'};
}

const q=v=>v===null||v===undefined?'null':typeof v==='number'?String(v):typeof v==='boolean'?String(v):`'${String(v).replace(/'/g,"''")}'`;
const slug=v=>v.normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/ß/g,'ss').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');
const CODES={A:'gluten',B:'crustaceans',C:'eggs',D:'fish',E:'peanuts',F:'soy',G:'milk',H:'nuts',I:'celery',J:'mustard',K:'sesame',L:'sulphites',M:'lupin',N:'molluscs'};
const ITEM_ID=(group,i)=>`7e57f100-0000-4000-8000-${String(group*100+i+1).padStart(12,'0')}`;
const ORDER_ITEM_ID=(order,i)=>`7e57e100-0000-4000-8000-${String(order*100+i+1).padStart(12,'0')}`;

// A local wall-clock time of the fixture ("2026-11-03T12:22", Europe/Berlin) as a timestamptz literal, shifted.
const at=(local,shiftMs)=>local?`(timestamp ${q(local.replace('T',' '))} at time zone 'Europe/Berlin') + interval '${Math.round(shiftMs/1000)} seconds'`:'null';

export function seedSql(t,{shiftMs=0}={}){
 const T=q(t.tenant.id);
 const out=[];
 out.push(`-- Usta-Testküche (docs/USTA_TESTKUECHE.md), generated from packages/agents/evals/tenant/testkueche.json. Synthetic data only.
do $guard$ begin
 if exists (select 1 from public.tenants where id not in (${T}, ${q(STAGING_TENANT)})) then
  raise exception 'Diese Datenbank hat andere Mandanten. Der Testküchen-Seed läuft nur lokal oder in Staging.';
 end if;
end $guard$;`);
 out.push(`insert into public.tenants(id,name,slug,domain,phone,email,address_line1,postal_code,city)
values(${T},${q(t.tenant.name)},${q(t.tenant.slug)},'testkueche.example.com',${q(t.tenant.phone)},${q(t.tenant.email)},${q(t.tenant.addressLine1)},${q(t.tenant.postalCode)},${q(t.tenant.city)})
on conflict(id) do update set name=excluded.name,phone=excluded.phone,email=excluded.email;`);
 out.push(`insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select ${T},d,false,time '00:00',time '23:59' from generate_series(1,7) d on conflict do nothing;`);
 // Usta on for the Testküche: orders for every role, Sortiment for owner and admin.
 out.push(`insert into public.tenant_kitchen_agent_settings(tenant_id,enabled,released_roles,sortiment_released_roles,updated_by)
values(${T},true,'{owner,admin,staff,cashier,kitchen}','{owner,admin}','seed testkueche')
on conflict(tenant_id) do update set enabled=true,released_roles=excluded.released_roles,sortiment_released_roles=excluded.sortiment_released_roles,updated_by=excluded.updated_by,updated_at=now();`);
 out.push(`insert into public.tenant_calculation_settings(tenant_id,price_factor,price_fee_percent)
values(${T},${t.priceFormula.priceFactor},${t.priceFormula.priceFeePercent})
on conflict(tenant_id) do update set price_factor=excluded.price_factor,price_fee_percent=excluded.price_fee_percent;`);
 // Reset: the Testküche's orders and catalogue are replaced as a whole.
 out.push(`delete from public.order_items where tenant_id=${T};
delete from public.orders where tenant_id=${T};
delete from public.food_declarations where tenant_id=${T};
delete from public.product_option_group_items where tenant_id=${T};
delete from public.product_option_group_products where tenant_id=${T};
delete from public.product_option_groups where tenant_id=${T};
delete from public.products where tenant_id=${T};
delete from public.categories where tenant_id=${T};`);
 out.push(`insert into public.categories(id,tenant_id,name,slug,sort_order,is_active) values
${t.categories.map((c,i)=>` (${q(c.id)},${T},${q(c.name)},${q(slug(c.name))},${(i+1)*10},${c.active!==false})`).join(',\n')};`);
 const category=new Map(t.categories.map(c=>[c.name,c.id]));
 out.push(`insert into public.products(id,tenant_id,category_id,name,slug,description,price_cents,selling_price_gross_cents,selling_price_net_cents,tax_rate,
 purchase_price_net_cents,is_available,is_sold_out,archived_at,sort_order) values
${t.products.map((p,i)=>` (${q(p.id)},${T},${q(category.get(p.category)??null)},${q(p.name)},${q(slug(p.name))},${q(p.description)},${p.price},${p.price},${Math.round(p.price/(1+p.tax/100))},${p.tax},
  ${q(p.cost)},${p.inShop!==false&&!p.archived},${!!p.soldOut||!!p.archived},${p.archived?'now()':'null'},${(i+1)*10})`).join(',\n')};`);
 const product=new Map(t.products.map(p=>[p.name,p.id]));
 for(const [gi,g] of t.optionGroups.entries()){
  out.push(`insert into public.product_option_groups(id,tenant_id,name,min_selections,max_selections,is_required,sort_order)
values(${q(g.id)},${T},${q(g.name)},${g.required?1:0},${q(g.maxSelections??null)},${!!g.required},${(gi+1)*10});`);
  out.push(`insert into public.product_option_group_products(tenant_id,product_id,group_id,sort_order) values
${g.products.map((n,i)=>` (${T},${q(product.get(n))},${q(g.id)},${(i+1)*10})`).join(',\n')};`);
  out.push(`insert into public.product_option_group_items(id,tenant_id,group_id,name,price_delta_cents,linked_product_id,sort_order) values
${g.items.map((it,i)=>` (${q(ITEM_ID(gi,i))},${T},${q(g.id)},${q(it.name)},${it.price},${q(it.product?product.get(it.product):null)},${(i+1)*10})`).join(',\n')};`);
 }
 // Allergens: a declaration for every product with a list (an empty list = declared, none of the 14); none = missing.
 // Option items without a linked product are declared empty, so the options stay orderable.
 const declared=t.products.filter(p=>Array.isArray(p.allergens));
 if(declared.length)out.push(`insert into public.food_declarations(tenant_id,product_id,allergens) values
${declared.map(p=>` (${T},${q(p.id)},array[${p.allergens.map(l=>q(CODES[l])).join(',')}]::text[])`).join(',\n')};`);
 out.push(`insert into public.food_declarations(tenant_id,option_item_id)
select tenant_id,id from public.product_option_group_items where tenant_id=${T} and linked_product_id is null on conflict do nothing;`);
 // Orders: invented guests (example.com, +49 30 0000 …), every state; receipts and print jobs stay in the eval fixture.
 // The database gives each order its own number (assign_order_number); the fixture's number is kept as
 // external_reference "testkueche-<n>", and the loader prints which number each one got.
 const price=new Map(t.products.map(p=>[p.name,p.price]));
 for(const [oi,o] of t.orders.entries()){
  const subtotal=o.items.reduce((s,[n,qty])=>s+(price.get(n)??0)*qty,0),fee=o.deliveryFee??0;
  const address=o.customer?.address?`jsonb_build_object('address_line1',${q(o.customer.address.split(',')[0])},'postal_code',${q((/\b\d{5}\b/.exec(o.customer.address)??[''])[0])},'city','Berlin')`:'null';
  out.push(`insert into public.orders(id,tenant_id,external_reference,channel,order_type,status,payment_method,payment_status,customer_name,customer_email,customer_phone,
 delivery_address,subtotal_cents,delivery_fee_cents,discount_cents,total_cents,notes,created_at,updated_at,estimated_ready_at,payment_expired_at)
values(${q(o.id)},${T},${q(`testkueche-${o.number}`)},${q(o.channel)},${q(o.type)},${q(o.status)},${q(o.payment)},${q(o.paymentStatus)},${q(o.customer?.name??'Gast')},${q(o.customer?.email??null)},${q(o.customer?.phone??null)},
 ${address},${subtotal},${fee},0,${subtotal+fee},${q(o.notes??null)},${at(o.createdAt,shiftMs)},${at(o.updatedAt??o.createdAt,shiftMs)},${at(o.readyAt,shiftMs)},${at(o.paymentExpiredAt,shiftMs)});`);
  out.push(`insert into public.order_items(id,tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,line_total_cents) values
${o.items.map(([n,qty],i)=>` (${q(ORDER_ITEM_ID(oi,i))},${T},${q(o.id)},${q(product.get(n))},${q(n)},${price.get(n)},${qty},${price.get(n)*qty})`).join(',\n')};`);
 }
 out.push(`select 'Bestellung '||substr(external_reference,12)||' der Testküche = Nr. '||order_number as "Testküche" from public.orders
 where tenant_id=${T} order by created_at;`);
 return out.join('\n\n')+'\n';
}

// How far the fixture's orders move so that its "now" (2026-11-03 12:30 Berlin) is the present.
export function shiftToNow(t,now=new Date()){
 const fixtureNow=new Date(t.now).getTime();
 return now.getTime()-fixtureNow;
}

function main(argv){
 const arg=name=>{const i=argv.indexOf(`--${name}`);return i>=0?argv[i+1]:undefined};
 const t=JSON.parse(readFileSync(TENANT_FILE,'utf8'));
 const sql=seedSql(t,{shiftMs:argv.includes('--keep-dates')?0:shiftToNow(t)});
 if(argv.includes('--sql')){process.stdout.write(sql);return 0}
 const dbUrl=arg('db-url')??process.env.TESTKUECHE_DB_URL;
 if(!dbUrl){console.error('Bitte --db-url <postgresql://…> (lokal) oder zusätzlich --staging-ref <ref> (Staging) angeben, oder --sql.');return 2}
 const check=checkDbUrl(dbUrl,{stagingRef:arg('staging-ref')});
 if(!check.ok){console.error(`Abgebrochen: ${check.reason}`);return 1}
 const run=spawnSync('psql',[dbUrl,'-X','-q','-v','ON_ERROR_STOP=1','--single-transaction','-f','-'],{input:sql,stdio:['pipe','inherit','inherit']});
 if(run.error){console.error(`psql nicht gefunden: ${run.error.message}`);return 1}
 if(run.status!==0)return run.status??1;
 console.log(`Testküche geladen (${check.target}): ${t.categories.length} Kategorien, ${t.products.length} Produkte, ${t.orders.length} Bestellungen.`);
 return 0;
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1])process.exitCode=main(process.argv.slice(2));
