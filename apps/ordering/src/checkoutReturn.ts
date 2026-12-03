// Payment return (Stripe success/cancel URL, PayPal return redirect). The guest checkout token
// from create_public_order_secure_v2 is kept in this tab's sessionStorage across the provider
// redirect and never put into a URL; it is the only proof needed to read the order status.
// The PayPal return also lands on payment=pending (capture not yet confirmed) or payment=failed;
// reason=declined|error means nothing was captured and the customer may pay again (F-06).
// paymentRetryPossible reports the same after the fact, e.g. a decline that ended while this tab
// showed "Zahlung wird geprüft" for an overlapping return, or a reservation released by reconciliation.

export type ReturnKind='success'|'pending'|'failed'|'cancelled';
export type ReturnReason='declined'|'error'|null;
export type Confirmation={orderNumber:string|null;status:string;paymentStatus:string;paymentMethod:string;orderType:string;
 totalCents:number;currency:string;estimatedReadyAt:string|null;items:Array<{name:string;quantity:number;lineTotalCents:number;options?:unknown}>;
 // VAT per rate (docs/MWST_AUSWEIS.md); null when the order's rates are unknown.
 deliveryFeeCents?:number;depositCents?:number;vatBreakdown?:unknown;
 paymentRetryPossible?:boolean;paymentOpen?:boolean;
 // The cash-register receipt (docs/BELEGE_KASSE.md): booked with its digital receipt, or still on its way; null when
 // the restaurant books none.
 receipt?:ReceiptInfo|null};
export type ReceiptInfo={status:'issued';number:string|null;url:string|null;qr:string|null;testMode:boolean}|{status:'pending'};
export type ReturnState='loading'|'paid'|'pending'|'pending_timeout'|'declined'|'interrupted'|'failed'|'cancelled'|'unknown';
type StoredReturn={orderId:string;tenantId:string;token:string;savedAt:number};
type StorageLike={getItem(key:string):string|null;setItem(key:string,value:string):void;removeItem(key:string):void};

export const RETURN_STORAGE_KEY='ordering.checkout-return.v1';
export const RETURN_POLL={intervalMs:3000,maxPolls:40};
// After the payment the receipt is booked in the background (the admin Worker's run every 5 minutes); the page looks
// for it for 6 minutes.
export const RECEIPT_POLL={intervalMs:10000,maxPolls:36};
const MAX_AGE_MS=24*60*60*1000;

const KINDS:ReturnKind[]=['success','pending','failed','cancelled'];
export function parseReturn(search:string):{kind:ReturnKind;orderId:string;reason:ReturnReason}|null{
 const params=new URLSearchParams(search),payment=params.get('payment') as ReturnKind|null,orderId=params.get('order'),reason=params.get('reason');
 if(!payment||!KINDS.includes(payment)||!orderId||!/^[0-9a-f-]{36}$/i.test(orderId))return null;
 return {kind:payment,orderId,reason:payment==='failed'&&(reason==='declined'||reason==='error')?reason:null};
}
export function saveCheckoutReturn(storage:StorageLike,orderId:string,tenantId:string,token:string|null,now=Date.now()){
 if(!token)return;
 try{storage.setItem(RETURN_STORAGE_KEY,JSON.stringify({orderId,tenantId,token,savedAt:now}))}catch{}
}
export function readCheckoutReturn(storage:StorageLike,orderId:string,tenantId:string,now=Date.now()):StoredReturn|null{
 try{
  const v=JSON.parse(storage.getItem(RETURN_STORAGE_KEY)??'null') as StoredReturn|null;
  if(!v||v.orderId!==orderId||v.tenantId!==tenantId||typeof v.token!=='string'||!(now-v.savedAt<MAX_AGE_MS))return null;
  return v;
 }catch{return null}
}
export function clearCheckoutReturn(storage:StorageLike){try{storage.removeItem(RETURN_STORAGE_KEY)}catch{}}

export function deriveState(kind:ReturnKind,data:Confirmation|null,timedOut:boolean,reason:ReturnReason=null):ReturnState{
 const failed:ReturnState=kind!=='failed'?'failed':reason==='declined'?'declined':reason==='error'?'interrupted':'failed';
 if(!data)return kind==='cancelled'?'cancelled':kind==='failed'?failed:'unknown';
 if(data.paymentStatus==='paid'&&data.status!=='cancelled')return 'paid';
 if(data.status==='cancelled'||data.paymentStatus==='failed'||data.paymentStatus==='refunded')return 'failed';
 if(kind==='cancelled')return 'cancelled';
 if(kind==='failed')return failed;
 if(data.paymentRetryPossible===true)return 'declined';
 return timedOut?'pending_timeout':'pending';
}
// Pay again after a decline: the same PayPal order is approved again, e.g. with another funding
// source. The guest token of this tab authorizes it; the Worker returns the stored approval URL.
export function canPayAgain(state:ReturnState,stored:StoredReturn|null){return (state==='declined'||state==='interrupted')&&!!stored}
export async function restartPayPal(fetchFn:(input:string,init:RequestInit)=>Promise<Response>,stored:StoredReturn|null):Promise<{url:string}|{error:string;final:boolean}>{
 const unavailable='PayPal konnte gerade nicht geöffnet werden. Bitte versuche es gleich noch einmal.';
 if(!stored)return {error:unavailable,final:false};
 try{
  const response=await fetchFn('/api/paypal/checkout',{method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({orderId:stored.orderId,tenantId:stored.tenantId,checkoutToken:stored.token})});
  const payload=await response.json().catch(()=>null) as {url?:unknown}|null;
  if(response.ok&&typeof payload?.url==='string'&&payload.url.startsWith('https://'))return {url:payload.url};
  if(response.status===403)return {error:'Diese Zahlung kann nicht mehr neu gestartet werden. Bitte bestelle über den Warenkorb neu.',final:true};
  return {error:unavailable,final:false};
 }catch{return {error:unavailable,final:false}}
}
// The receipt as the page may show it: only an https link and an SVG QR code (data URI) from the register.
export function receiptView(receipt:Confirmation['receipt']):{state:'issued';number:string|null;url:string|null;qr:string|null;testMode:boolean}|{state:'pending'}|null{
 if(!receipt)return null;
 if(receipt.status==='pending')return {state:'pending'};
 if(receipt.status!=='issued')return null;
 const url=typeof receipt.url==='string'&&/^https:\/\/\S+$/.test(receipt.url)?receipt.url:null;
 const qr=typeof receipt.qr==='string'&&/^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/.test(receipt.qr)?receipt.qr:null;
 return {state:'issued',number:typeof receipt.number==='string'?receipt.number:null,url,qr,testMode:receipt.testMode===true};
}
// Whether to look for the receipt again: paid, the receipt still on its way, and not yet given up.
export function waitsForReceipt(state:ReturnState,data:Confirmation|null,polls:number){return state==='paid'&&data?.receipt?.status==='pending'&&polls<RECEIPT_POLL.maxPolls}

// The cart is cleared only once the payment is confirmed; until then the customer may need it again.
export function clearsCart(state:ReturnState){return state==='paid'}

export async function loadConfirmation(supabase:{rpc(name:string,args:unknown):PromiseLike<{data:unknown;error:unknown}>},stored:StoredReturn|null):Promise<Confirmation|null>{
 if(!stored)return null;
 const {data,error}=await supabase.rpc('get_public_order_confirmation_v1',{p_order_id:stored.orderId,p_tenant_id:stored.tenantId,p_token:stored.token});
 return error||!data?null:data as Confirmation;
}
