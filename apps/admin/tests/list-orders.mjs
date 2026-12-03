// The boards read their orders through list_orders_v1 (src/orderReads.ts, docs/VORFUEHRMODUS.md). The fakes of the page
// tests keep their orders as a table; withListOrders lets such a fake answer the RPC from that table as PostgREST would:
// the rows of the tenant (of the given ids), columns, filters and order as the caller chooses on the result. Other RPCs
// go to the fake's own rpc. The masking itself is proven in the database (supabase/tests/demo_mode).
export function withListOrders(db){
 if(!db||db.__listOrders)return db;
 const own=typeof db.rpc==='function'?db.rpc.bind(db):null;
 const rpc=(name,args={})=>{
  if(name!=='list_orders_v1')return own?own(name,args):Promise.resolve({data:null,error:null});
  const ids=Array.isArray(args.p_order_ids)?args.p_order_ids:null;
  const keep=r=>!r||r.error||!Array.isArray(r.data)||!ids?r:{...r,data:r.data.filter(row=>!row||!('id' in row)||ids.includes(row.id))};
  const wrap=q=>new Proxy(q,{get(t,key){
   if(key==='then')return (ok,fail)=>Promise.resolve(t).then(keep).then(ok,fail);
   const v=t[key];
   return typeof v==='function'?(...a)=>{const next=v.apply(t,a);return next&&typeof next==='object'||typeof next==='function'?wrap(next):next}:v;
  }});
  return {select(columns){
   let q=db.from('orders').select(columns);
   if(typeof q.eq==='function')q=q.eq('tenant_id',args.p_tenant_id);
   if(ids&&typeof q.in==='function')q=q.in('id',ids);
   return wrap(q);
  }};
 };
 return new Proxy(db,{get(t,key){return key==='rpc'?rpc:key==='__listOrders'?true:t[key]}});
}
