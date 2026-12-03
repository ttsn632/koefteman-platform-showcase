import { drinkProductIds, isDrinksOnlyLines } from './orderModel';

// Order writes shared by the boards and the app-wide alert banner, so both take the same path.
export function broadcastOrderChange(tenantId:string,orderId:string,payload:Record<string,unknown>){
 if(typeof BroadcastChannel==='undefined')return;const c=new BroadcastChannel(`koefteman-orders-${tenantId}`);c.postMessage({orderId,...payload});c.close();
}

// "Bestellung annehmen": only an order that is still new is changed, so a double accept on two devices is harmless.
// A drinks-only order (isDrinksOnly) needs no kitchen: once accepted it goes on to "Fertig" (ready), so the counter can
// hand it over right away (and a delivery shows up on the delivery board). The customer still gets the confirmation and
// the "ready" message, as both states are passed. A Stripe/PayPal order whose payment is not paid is refused by the
// database (hint online_payment_open, migration 202611111001): it goes to the kitchen only once paid.
export const ONLINE_PAYMENT_OPEN='Die Online-Zahlung dieser Bestellung ist nicht abgeschlossen. Sie kann erst nach der Zahlung angenommen werden.';
export async function acceptOrder(db:any,tenantId:string,orderId:string):Promise<{error:{message:string}|null}>{
 const r=await db.from('orders').update({status:'confirmed',updated_at:new Date().toISOString()}).eq('tenant_id',tenantId).eq('id',orderId).eq('status','new');
 if(!r.error)await afterOrderAccepted(db,tenantId,orderId);
 return{error:r.error?.hint==='online_payment_open'?{message:ONLINE_PAYMENT_OPEN}:r.error??null};
}

// What follows every accept that changed the order (acceptOrder and Usta's accept_order_v1): the other screens hear of
// it, the receipt is kicked, and a drinks-only order goes on to ready.
export async function afterOrderAccepted(db:any,tenantId:string,orderId:string){
 broadcastOrderChange(tenantId,orderId,{status:'confirmed'});kickReceipts(db,tenantId);
 if((await drinksOnlyOrderIds(db,tenantId,[orderId])).has(orderId))await markDrinksOnlyReady(db,tenantId,orderId);
}

// Accepted drinks-only order -> ready. Only an order that is still accepted changes, so the kitchen or a second device
// is never overruled; a failure leaves it accepted, and Bestellungen then offers "Als fertig markieren" for it.
export async function markDrinksOnlyReady(db:any,tenantId:string,orderId:string):Promise<boolean>{
 try{
  const r=await db.from('orders').update({status:'ready',updated_at:new Date().toISOString()}).eq('tenant_id',tenantId).eq('id',orderId).eq('status','confirmed');
  if(r?.error)return false;
  broadcastOrderChange(tenantId,orderId,{status:'ready'});return true;
 }catch{return false}
}

// The products among productIds that are drinks (isDrinkCategory), or null when a read fails. Plain queries, no embeds.
export async function fetchDrinkProductIds(db:any,tenantId:string,productIds:readonly string[]):Promise<Set<string>|null>{
 const ids=[...new Set(productIds.filter(Boolean))];
 if(!ids.length)return new Set();
 try{
  const[p,c]=await Promise.all([
   db.from('products').select('id,category_id').eq('tenant_id',tenantId).in('id',ids),
   db.from('categories').select('id,slug').eq('tenant_id',tenantId),
  ]);
  if(!p||!c||p.error||c.error)return null;
  return drinkProductIds(p.data??[],c.data??[]);
 }catch{return null}
}
// The same, with nothing counted as a drink when a read fails, so every order stays a kitchen order as before.
export async function loadDrinkProductIds(db:any,tenantId:string,productIds:readonly string[]):Promise<Set<string>>{
 return(await fetchDrinkProductIds(db,tenantId,productIds))??new Set();
}

// The orders among orderIds that hold drinks only (isDrinksOnlyLines), read from their items.
export async function drinksOnlyOrderIds(db:any,tenantId:string,orderIds:readonly string[]):Promise<Set<string>>{
 if(!orderIds.length)return new Set();
 try{
  const r=await db.from('order_items').select('order_id,product_id').eq('tenant_id',tenantId).in('order_id',[...orderIds]);
  if(r?.error)return new Set();
  const rows:{order_id:string;product_id:string|null}[]=r?.data??[];
  const drinks=await loadDrinkProductIds(db,tenantId,rows.map(i=>i.product_id).filter((id):id is string=>!!id));
  return new Set(orderIds.filter(id=>isDrinksOnlyLines(rows.filter(i=>i.order_id===id).map(i=>i.product_id),drinks)));
 }catch{return new Set()}
}

// Receipts (docs/BELEGE_KASSE.md): accepting, cancelling or confirming a cash payment can make a cash-register receipt
// due. The admin Worker books what is due right away instead of with the next scheduled run, so the receipt is there
// at the handover. Fire and forget: the order change is done either way, and roles the Worker refuses change nothing.
export function kickReceipts(db:any,tenantId:string){
 void (async()=>{
  const {data}=await db.auth.getSession();const token=data?.session?.access_token;if(!token)return;
  await fetch('/api/hellocash/receipts/run',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:JSON.stringify({tenantId,source:'admin_ui'})});
 })().catch(()=>{});
}
