import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { supabase } from './main';
import { canAcceptOrders, canConfirmPayments, canMarkDeliverySeen, canReadOrderReceipt, isManager, isReadOnlyRole, type Role } from './roleModel';
import { orderAgentHint } from './agentModel';
import AuditTimeline from './AuditTimeline';
import { AgentInline } from './ui/AgentMessages';
import { useAgent } from './ui/AgentPanel';
import { isUnseenDelivery, needsAttention } from './newOrderAlerts';
import { ConnectionIndicator, StaleConnectionWarning } from './useNewOrderAlerts';
import { acceptOrder, broadcastOrderChange as broadcast, kickReceipts } from './orderActions';
import {
  clearPassPrntCallbackFromLocation,
  passPrntPaperEmptyHint,
  readPassPrntCallback,
} from './passprnt';
import {
  claimOnlineAutoPrint,
  onlineAutoPrintKind,
  printKitchenTicket,
  printSuccessText,
  printThekeReceipt,
  readThekeLastPrint,
  releaseOnlineAutoPrintClaim,
  storedPrintStatus,
  writeThekeLastPrint,
  type ThekePrintResult,
  type ThekePrintStatus,
} from './thekePrint';
import { asksCashOnComplete, awaitsKioskPayment, awaitsOnlinePayment, paysCardOnSolo, cashToCollect, DELIVERY_LANES, isUnpaidPhoneOrder, KITCHEN_LANES, kitchenChannelLabel, kitchenPaymentBadge, orderAge, paymentMethodLabel, paymentMethodShortLabel, paymentStatusLabel, requestedPickupTime, showsOnOpsBoard, showsPrices, type DeliveryLane } from './orderDisplay';
import {
  ORDER_STATUS_FILTERS, ORDER_TYPE_FILTERS, addressText, baseProductTotal, isMaskedAddress, isMaskedPhone, clock, discountRows, displayPickupNumber, isComplete, isThekeOrder, isDrinksOnly, itemComponents, itemSummary,
  matchesOrderSearch, matchesOrderStatus, matchesOrderType, money, namedOptions, paymentAlert, paymentTone, removedOptions, rewardCard, selectedOrder, statusLabel, typeLabel,
  type Order, type OrderOption, type OrderStatus as Status, type OrderStatusFilter, type OrderTypeFilter,
} from './orderModel';
import OrderReceipt from './OrderReceipt';
import OrderVat from './OrderVat';
import { ordersToday } from './overviewModel';
import { useLiveOrders } from './useLiveOrders';
import { useMediaQuery } from './ui/useMediaQuery';
import Button, { ButtonLink } from './ui/Button';
import { TableSearch } from './ui/DataTable';
import EmptyState from './ui/EmptyState';
import { Select } from './ui/Field';
import Icon from './ui/Icon';
import Notice from './ui/Notice';
import PageHeader from './ui/PageHeader';
import Segmented from './ui/Segmented';
import Sheet from './ui/Sheet';
import KioskCardSheet from './KioskCardSheet';
import { readKioskCardHeld } from './kioskCounterCard';
import StatusBadge, { orderStatusTone } from './ui/StatusBadge';

// The order boards. "Bestellungen" is the list for the counter and the owner: compact rows (number, time and age,
// type, customer, total, payment) with the chosen order's details beside them on a desktop or iPad and in a sheet on
// a phone. "Küche" and "Lieferung" run in the operating mode: kitchen tickets show every item, extra and note without
// opening and never a price, driver cards put the address first, the cash to collect next to it and navigation, call
// and the one next step as large buttons, one list at a time (Abholbereit, Unterwegs, Geliefert) chosen with
// large buttons. Every board reads the same orders (useLiveOrders) and writes the same way.
type Mode='orders'|'kitchen'|'delivery'; type Action={label:string;status:Status}; type CashAsk={id:string;status:Status};
// The list's filters are remembered on the device: the status under koefteman-orders-filter, the type under
// koefteman-orders-type. A pre-v2 pickup/delivery value under the status key is no status and falls back to "Offen".
const stored=(key:string)=>{try{return localStorage.getItem(key)}catch{return null}};
const readFilter=():OrderStatusFilter=>{const v=stored('koefteman-orders-filter');return ORDER_STATUS_FILTERS.some(f=>f.value===v)?v as OrderStatusFilter:'open'};
const readType=():OrderTypeFilter=>{const v=stored('koefteman-orders-type');return ORDER_TYPE_FILTERS.some(f=>f.value===v)?v as OrderTypeFilter:'all'};
const readOpen=():Set<string>=>{try{return new Set(JSON.parse(localStorage.getItem('koefteman-orders-expanded')||'[]'))}catch{return new Set()}};
const ETA_PRESETS=[10,15,20,30];
// List and detail side by side from this width on (desktop, iPad in landscape); below it the detail is a sheet.
const SPLIT_QUERY='(min-width: 900px)';

// Ages on the boards move on by themselves, also between two loads.
function useNow(intervalMs:number){const[now,setNow]=useState(Date.now);useEffect(()=>{const t=window.setInterval(()=>setNow(Date.now()),intervalMs);return()=>window.clearInterval(t)},[intervalMs]);return now}

function Age({order,now}:{order:Order;now:number}){
 const age=orderAge(order.created_at,now,!isComplete(order));
 return <span className={`order-age${age.late?' late':''}`} title={`Eingang ${clock(order.created_at)} Uhr${age.late?', wartet seit über 20 Minuten':''}`}><Icon name="clock" size={16}/>{age.label}</span>;
}

export default function Operations({tenantId,mode,role,focusOrder=null,focusFilter=null}:{tenantId:string;mode:Mode;role:Role|null;focusOrder?:{id:string}|null;focusFilter?:{filter:OrderStatusFilter}|null}){// A seller (docs/VORFUEHRMODUS.md) only looks: no step, cancel, print or auto-print is offered (the database refuses them).
const readOnly=isReadOnlyRole(role);const paymentsAllowed=canConfirmPayments(role);const agent=useAgent();const acceptAllowed=canAcceptOrders(role);const pricesVisible=showsPrices(role,mode);const seenAllowed=canMarkDeliverySeen(role);const db=supabase as any;const{orders,loading,error,setError,reload,health}=useLiveOrders(tenantId,mode);const[open,setOpen]=useState<Set<string>>(readOpen);const[filter,setFilter]=useState<OrderStatusFilter>(readFilter);const[typeFilter,setTypeFilter]=useState<OrderTypeFilter>(readType);const[search,setSearch]=useState('');const[selected,setSelected]=useState<string|null>(focusOrder?.id??null);const[pinned,setPinned]=useState<string|null>(null);const focusPending=useRef(focusOrder?.id??null);const split=useMediaQuery(SPLIT_QUERY);const[busy,setBusy]=useState<string|null>(null);const[cancelConfirm,setCancelConfirm]=useState<string|null>(null);const[cashAsk,setCashAsk]=useState<CashAsk|null>(null);const[cashAskError,setCashAskError]=useState('');const[etaOrder,setEtaOrder]=useState<Order|null>(null);const[etaMinutes,setEtaMinutes]=useState<number|null>(null);const[etaCustom,setEtaCustom]=useState('');const[etaArmed,setEtaArmed]=useState(false);const etaArmTimer=useRef<ReturnType<typeof window.setTimeout> | 0>(0);const now=useNow(15000);useEffect(()=>()=>window.clearTimeout(etaArmTimer.current),[]);
const[deliveryLane,setDeliveryLane]=useState<DeliveryLane>('ready');
// "Karte kassiert" of an open kiosk order or an online order paid by card: the total goes to the Theke's Solo (KioskCardSheet.tsx).
const[kioskCard,setKioskCard]=useState<Order|null>(null);
type OrderPrintFeedback={status:ThekePrintStatus;message:string|null};
const[printByOrder,setPrintByOrder]=useState<Record<string,OrderPrintFeedback>>(()=>{
 if(mode!=='orders')return{};
 const stored=readThekeLastPrint(tenantId);
 if(!stored?.orderId)return{};
 const status:ThekePrintStatus=storedPrintStatus(stored.status);
 return{[stored.orderId]:{status,message:status==='failed'||status==='skipped'?(stored.message??null):null}};
});
const waitingResumeRef=useRef<string|null>(null);
const autoPrintBusy=useRef(false);
const autoPrintOwner=useRef<string|null>(null);
const[autoPrintTick,setAutoPrintTick]=useState(0);
const autoPrintUnprotectedShown=useRef(false);
const[autoPrintUnprotectedNotice,setAutoPrintUnprotectedNotice]=useState(false);
/** Soft-failed fiscal auto-prints defer re-claim so other arrivals can print serially in between. */
const autoPrintRetryAfter=useRef<Map<string,number>>(new Map());
const autoPrintRetryTimers=useRef<ReturnType<typeof setTimeout>[]>([]);
const ONLINE_AUTO_PRINT_RETRY_MS=8_000;
const applyPrintResult=(result:ThekePrintResult)=>{
 if(result.status==='sent'||result.status==='printed'){
  claimOnlineAutoPrint(tenantId,result.orderId);
  autoPrintRetryAfter.current.delete(result.orderId);
 }
 setPrintByOrder(prev=>({
  ...prev,
  [result.orderId]:{status:result.status,message:result.message},
 }));
};
const releaseAutoPrintQueue=(orderId?:string)=>{
 if(orderId!=null&&autoPrintOwner.current!==orderId)return;
 autoPrintOwner.current=null;
 autoPrintBusy.current=false;
 setAutoPrintTick(t=>t+1);
};
const armAutoPrintBusy=(orderId:string)=>{
 autoPrintBusy.current=true;
 autoPrintOwner.current=orderId;
};
const settleAutoPrintResult=(result:ThekePrintResult,orderId:string)=>{
 if(result.orderId===orderId)applyPrintResult(result);
 if(result.retryable){
  releaseOnlineAutoPrintClaim(tenantId,orderId);
  autoPrintRetryAfter.current.set(orderId,Date.now()+ONLINE_AUTO_PRINT_RETRY_MS);
  // Prefer global setTimeout so node:test fake timers (and jsdom) advance the retry tick.
  autoPrintRetryTimers.current.push(setTimeout(()=>setAutoPrintTick(t=>t+1),ONLINE_AUTO_PRINT_RETRY_MS));
 }
 releaseAutoPrintQueue(orderId);
};
useEffect(()=>()=>{
 for(const timer of autoPrintRetryTimers.current)clearTimeout(timer);
 autoPrintRetryTimers.current=[];
},[]);
useEffect(()=>{
 if(mode!=='orders')return;
 // PassPRNT return: show "Rolle leer" only when the callback message names empty paper; strip params after read.
 const paperHint=typeof window!=='undefined'?passPrntPaperEmptyHint(readPassPrntCallback(window.location.href)):null;
 if(paperHint){
  const stored=readThekeLastPrint(tenantId);
  if(stored?.orderId){
   writeThekeLastPrint({tenantId,orderId:stored.orderId,status:'failed',message:paperHint});
   setPrintByOrder(prev=>({...prev,[stored.orderId]:{status:'failed',message:paperHint}}));
  }
 }
 clearPassPrntCallbackFromLocation();
 const sync=()=>{
  const stored=readThekeLastPrint(tenantId);
  if(!stored?.orderId)return;
  const status=stored.status;
  if(status!=='waiting'&&status!=='failed'&&status!=='skipped'&&status!=='sent'&&status!=='printed')return;
  const next={status,message:status==='failed'||status==='skipped'?(stored.message??null):null};
  setPrintByOrder(prev=>{
   const cur=prev[stored.orderId];
   if(cur&&cur.status===next.status&&cur.message===next.message)return prev;
   return{...prev,[stored.orderId]:next};
  });
 };
 sync();
 const onVis=()=>{if(document.visibilityState==='visible')sync()};
 window.addEventListener('focus',sync);
 document.addEventListener('visibilitychange',onVis);
 const t=window.setInterval(sync,1000);
 return()=>{window.removeEventListener('focus',sync);document.removeEventListener('visibilitychange',onVis);window.clearInterval(t)};
},[tenantId,mode]);
useEffect(()=>{
 if(mode!=='orders'||loading||readOnly)return;
 const stored=readThekeLastPrint(tenantId);
 if(stored?.status!=='waiting'||!stored.orderId)return;
 if(waitingResumeRef.current===stored.orderId)return;
 const orderId=stored.orderId;
 const order=orders.find(o=>o.id===orderId);
 if(stored.kind==='kitchen'){
  if(!order)return;
  waitingResumeRef.current=orderId;
  armAutoPrintBusy(orderId);
  void printKitchenTicket(db,tenantId,order).then(result=>{
   settleAutoPrintResult(result,orderId);
  });
  return;
 }
 if(!order){
  if(role==='kitchen'||role==='driver')return;
 }else if(!canReadOrderReceipt(role,order.order_type)){
  waitingResumeRef.current=orderId;
  return;
 }
 waitingResumeRef.current=orderId;
 armAutoPrintBusy(orderId);
 const pay=stored.pay==='cash'||stored.pay==='card'?stored.pay:undefined;
 const ctx=typeof stored.orderNumber==='number'&&typeof stored.totalCents==='number'
  ?{orderNumber:stored.orderNumber,totalCents:stored.totalCents,pay}:undefined;
 void printThekeReceipt(db,tenantId,orderId,ctx).then(result=>{
  settleAutoPrintResult(result,orderId);
 });
},[db,tenantId,mode,loading,orders,role]);
useEffect(()=>{try{localStorage.setItem('koefteman-orders-filter',filter);localStorage.setItem('koefteman-orders-type',typeFilter)}catch{}},[filter,typeFilter]);useEffect(()=>{try{localStorage.setItem('koefteman-orders-expanded',JSON.stringify([...open]))}catch{}},[open]);
// An order opened from the overview: once it has loaded, widen the filters and clear the search if they would hide it.
useEffect(()=>{if(!focusOrder)return;setSelected(focusOrder.id);focusPending.current=focusOrder.id},[focusOrder]);
// A status filter asked for from outside (Usta: "In Zubereitung zeigen"): that filter, all types, no search.
useEffect(()=>{if(!focusFilter)return;setFilter(focusFilter.filter);setTypeFilter('all');setSearch('')},[focusFilter]);
useEffect(()=>{const id=focusPending.current;const o=id&&orders.find(x=>x.id===id);if(!o)return;focusPending.current=null;if(!matchesOrderStatus(o,filter))setFilter(matchesOrderStatus(o,'open')?'open':'all');if(!matchesOrderType(o,typeFilter))setTypeFilter('all');if(!matchesOrderSearch(o,search))setSearch('')},[orders,focusOrder]);
// Online arrival auto-print on Bestellungen: one order at a time in arrival order. Prepaid → fiscal HelloCash HTML-Bon;
// unpaid cash/card → kitchen ticket (html=); each on the network printer of its receipt type when one is assigned,
// with PassPRNT otherwise or after the fallback window (networkPrint.ts). Claim in sessionStorage against double print after reload. Busy stays
// for the whole step (incl. HelloCash wait) until that order’s terminal result — never parallel claims.
// Soft fiscal failures (sale still pending / reissuable) release the claim and retry after a short defer so a
// prepaid Stripe/PayPal order still auto-prints once the HelloCash sale becomes issued while this page is open.
useEffect(()=>{
 if(mode!=='orders'||loading||readOnly||autoPrintBusy.current)return;
 const nowMs=Date.now();
 const eligible=[...orders]
  .filter(o=>onlineAutoPrintKind(o)!=null)
  .sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at)||a.id.localeCompare(b.id));
 for(const o of eligible){
  const next=onlineAutoPrintKind(o);
  if(!next)continue;
  // Skip without claiming: kitchen may not read delivery receipts (order_receipt_v1); another device prints.
  if(next==='fiscal'&&!canReadOrderReceipt(role,o.order_type))continue;
  const deferUntil=autoPrintRetryAfter.current.get(o.id)??0;
  if(nowMs<deferUntil)continue;
  const claim=claimOnlineAutoPrint(tenantId,o.id);
  if(claim==='duplicate')continue;
  if(claim==='unprotected'&&!autoPrintUnprotectedShown.current){
   autoPrintUnprotectedShown.current=true;
   setAutoPrintUnprotectedNotice(true);
  }
  waitingResumeRef.current=o.id;
  armAutoPrintBusy(o.id);
  setPrintByOrder(prev=>({...prev,[o.id]:{status:'waiting',message:null}}));
  if(next==='kitchen'){
   void printKitchenTicket(db,tenantId,o).then(result=>settleAutoPrintResult(result,o.id));
   break;
  }
  void printThekeReceipt(db,tenantId,o.id,thekePrintCtx(o)).then(result=>settleAutoPrintResult(result,o.id));
  break;
 }
},[orders,mode,loading,tenantId,autoPrintTick,role,db]);
const load=(silent=false)=>reload(silent);
// Orders list: the type and the search narrow the list; the status filter then picks from it, with a count per status.
const listed=useMemo(()=>mode==='orders'?orders.filter(o=>matchesOrderType(o,typeFilter)&&matchesOrderSearch(o,search)):[],[orders,mode,typeFilter,search]);
const visible=useMemo(()=>mode==='orders'?listed.filter(o=>matchesOrderStatus(o,filter)):orders.filter(o=>showsOnOpsBoard(mode,o)),[orders,listed,mode,filter]);
function broadcastOrderChange(orderId:string,payload:Record<string,unknown>){broadcast(tenantId,orderId,payload)}async function accept(o:Order){setBusy(o.id);setError('');const r=await acceptOrder(db,tenantId,o.id);if(r.error)setError(r.error.message);else await load(true);setBusy(null)}async function move(o:Order,status:Status,cashAnswered=false){if(status==='in_preparation'){openEta(o);return}if(!cashAnswered&&asksCashOnComplete(o,status)){setCashAskError('');setCashAsk({id:o.id,status});return}setBusy(o.id);setError('');const r=await db.from('orders').update({status,updated_at:new Date().toISOString()}).eq('tenant_id',tenantId).eq('id',o.id);if(r.error)setError(r.error.message);else{await load(true);broadcastOrderChange(o.id,{status});if(status==='cancelled')kickReceipts(db,tenantId)}setBusy(null)}function resetEta(){window.clearTimeout(etaArmTimer.current);setEtaOrder(null);setEtaMinutes(null);setEtaCustom('');setEtaArmed(false)}function etaMinutesValue(){const custom=Number(etaCustom);if(Number.isFinite(custom)&&custom>=1&&custom<=240)return Math.round(custom);return etaMinutes&&etaMinutes>=1&&etaMinutes<=240?etaMinutes:null}async function startPreparationWithEta(o:Order,minutes:number){if(minutes<1||minutes>240)return;setBusy(o.id);setError('');const estimatedReadyAt=new Date(Date.now()+minutes*60000).toISOString();const r=await db.from('orders').update({status:'in_preparation',estimated_ready_at:estimatedReadyAt,updated_at:new Date().toISOString()}).eq('tenant_id',tenantId).eq('id',o.id).eq('status','confirmed').select('id').maybeSingle();if(r.error)setError(r.error.message);else if(!r.data){resetEta();setError('Der Status dieser Bestellung hat sich bereits geändert.');await load(true)}else{resetEta();await load(true);broadcastOrderChange(o.id,{status:'in_preparation',estimatedReadyAt})}setBusy(null)}function confirmPreparation(o:Order){if(!etaArmed)return;const minutes=etaMinutesValue();if(minutes==null)return;void startPreparationWithEta(o,minutes)}function thekePrintCtx(o:Order):{orderNumber:number;totalCents:number;pay?:'cash'|'card'}{const base:{orderNumber:number;totalCents:number;pay?:'cash'|'card'}={orderNumber:o.order_number,totalCents:o.total_cents};if(o.payment_method==='cash'||o.payment_method==='card')base.pay=o.payment_method;return base}
function reprintOrder(orderId:string){setError('');const o=orders.find(x=>x.id===orderId);const stored=readThekeLastPrint(tenantId);const preferKitchen=(stored?.orderId===orderId&&stored.kind==='kitchen')||(o!=null&&onlineAutoPrintKind(o)==='kitchen');waitingResumeRef.current=orderId;setPrintByOrder(prev=>({...prev,[orderId]:{status:'waiting',message:null}}));if(preferKitchen&&o)void printKitchenTicket(db,tenantId,o,{reprint:true}).then(applyPrintResult);else if(o&&!canReadOrderReceipt(role,o.order_type))applyPrintResult({orderId,status:'failed',message:'Kein Zugriff auf den Kassenbon für diese Bestellung.'});else void printThekeReceipt(db,tenantId,orderId,o?thekePrintCtx(o):undefined,{reprint:true}).then(applyPrintResult)}// "Barzahlung bestätigen" and "Ja, bar kassiert": the receipts kick and the till print, the till print only from Bestellungen
// (the Küche and Lieferung boards never print on their device).
function cashPaid(o:Order,change:Record<string,unknown>){broadcastOrderChange(o.id,change);kickReceipts(db,tenantId);if(mode==='orders'){waitingResumeRef.current=o.id;setPrintByOrder(prev=>({...prev,[o.id]:{status:'waiting',message:null}}));void printThekeReceipt(db,tenantId,o.id,thekePrintCtx(o)).then(applyPrintResult)}}
// A kiosk order paid at the counter (docs/KIOSK.md): the database confirms it, so it goes to the kitchen and HelloCash.
// Cash here; card only through the Theke's Solo (KioskCardSheet.tsx), never on the word of this page.
async function settleKioskCash(o:Order){setBusy(o.id);setError('');const r=await db.rpc('settle_kiosk_order_v1',{p_tenant_id:tenantId,p_order_id:o.id,p_payment_method:'cash',p_source:'admin_ui'});if(r.error)setError(r.error.message);else{await load(true);cashPaid(o,{paymentStatus:'paid',status:r.data?.status})}setBusy(null)}
async function kioskCardPaid(o:Order,status?:string){setKioskCard(null);await load(true);cashPaid(o,{paymentStatus:'paid',status})}
async function confirmCashPayment(o:Order){if((o.payment_method!=='cash'&&o.payment_method!=='card')||o.payment_status!=='pending')return;setBusy(o.id);setError('');const r=await db.from('orders').update({payment_status:'paid',updated_at:new Date().toISOString()}).eq('tenant_id',tenantId).eq('id',o.id).in('payment_method',['cash','card']).eq('payment_status','pending').select('id');if(r.error)setError(r.error.message);else if(!r.data?.length){setError('Die Zahlung konnte nicht bestätigt werden, die Bestellung hat sich inzwischen geändert. Bitte prüfen.');await load(true)}else{await load(true);cashPaid(o,{paymentStatus:'paid'})}setBusy(null)}
// "Bar kassiert?" follows the live order: it stays open only while the order is still at that step on this board.
function cashAskTarget(ask:CashAsk){const o=orders.find(x=>x.id===ask.id);return o&&actionFor(o)?.status===ask.status?o:null}
// The answer: yes confirms the cash payment and finishes the order in one step (complete_with_cash_v1, every role that
// finishes orders); a failure stays in the dialog. No finishes it with the payment still open, as before.
async function answerCashAsk(collected:boolean){const ask=cashAsk;const o=ask&&cashAskTarget(ask);if(!ask||!o)return;setCashAskError('');if(!collected){setCashAsk(null);await move(o,ask.status,true);return}setBusy(o.id);setError('');const r=await db.rpc('complete_with_cash_v1',{p_order_id:o.id,p_source:'admin_ui'});if(r.error){setCashAskError(r.error.message);await load(true)}else{setCashAsk(null);await load(true);cashPaid(o,{status:ask.status,paymentStatus:'paid'})}setBusy(null)}
// Paid elsewhere meanwhile: no question any more, the order is finished as asked. Moved on or gone: nothing to do.
useEffect(()=>{if(!cashAsk||busy)return;const o=cashAskTarget(cashAsk);if(o&&asksCashOnComplete(o,cashAsk.status))return;setCashAsk(null);if(o)void move(o,cashAsk.status,true)},[cashAsk,orders,busy]);
function actionFor(o:Order):Action|null{if(readOnly)return null;if(mode==='orders'){if(o.status==='new')return awaitsOnlinePayment(o)||awaitsKioskPayment(o)?null:{label:'Bestellung annehmen',status:'confirmed'};if(o.status==='confirmed'&&(isDrinksOnly(o)||isThekeOrder(o)))return{label:'Als fertig markieren',status:'ready'};if(o.order_type==='pickup'&&o.status==='ready')return{label:'Als abgeholt markieren',status:'picked_up'};return null}if(mode==='kitchen'){if(o.status==='in_preparation')return{label:'Als fertig markieren',status:'ready'};if(o.order_type==='pickup'&&o.status==='ready'&&!isUnpaidPhoneOrder(o))return{label:'Abgeholt',status:'picked_up'};return null}if(o.status==='ready')return{label:'Lieferung übernehmen',status:'picked_up'};if(o.status==='picked_up')return{label:'Als geliefert markieren',status:'delivered'};return null}function toggle(id:string){setOpen(s=>{const n=new Set(s);n.has(id)?n.delete(id):n.add(id);return n})}async function acknowledgePaymentAlert(o:Order,decision:'prepare'|'refund'){setBusy(o.id);setError('');const r=await db.rpc('acknowledge_payment_alert_v1',{p_order_id:o.id,p_decision:decision});if(r.error)setError(r.error.message);else if(r.data!==true){setError('Die Zahlungsmeldung konnte nicht abgeschlossen werden.');await load(true)}else{await load(true);broadcastOrderChange(o.id,{paymentAlert:decision})}setBusy(null)}async function markSeen(o:Order){setBusy(o.id);setError('');const r=await db.rpc('mark_delivery_seen_v1',{p_order_id:o.id,p_source:'admin_ui'});if(r.error)setError(r.error.message);else{await load(true);broadcastOrderChange(o.id,{deliverySeen:true})}setBusy(null)}async function confirmCancel(o:Order){setCancelConfirm(null);if(o.channel==='counter'||o.channel==='phone'||o.channel==='kiosk'){setBusy(o.id);setError('');const r=await db.rpc(o.channel==='kiosk'?'cancel_kiosk_order_v1':'cancel_counter_order_v1',{p_order_id:o.id,p_source:'admin_ui'});if(r.error)setError(/42501/.test(r.error.code??'')||/only owners and admins/i.test(r.error.message??'')?`Nur Inhaber und Admins dürfen eine bezahlte ${o.channel==='kiosk'?'Kiosk':'Theken'}-Bestellung stornieren.`:r.error.message);else{await load(true);broadcastOrderChange(o.id,{status:'cancelled'});kickReceipts(db,tenantId)}setBusy(null);return}await move(o,'cancelled')}function mapsHref(o:Order){const a=addressText(o);return a?`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a)}`:'#'}
function openEta(o:Order){window.clearTimeout(etaArmTimer.current);setEtaCustom('');setEtaMinutes(null);setEtaArmed(false);setEtaOrder(o);etaArmTimer.current=window.setTimeout(()=>setEtaArmed(true),300)}
const isBusy=(o:Order)=>busy===o.id;
const detail=mode==='orders'?selectedOrder(visible,orders,selected,pinned,split):null;
useEffect(()=>{if(split&&detail&&detail.id!==selected&&!focusPending.current)setPinned(detail.id)},[split,detail?.id,selected]);

// Parts shared by the boards.
function optionRows(options:OrderOption[]){return options.filter(x=>x?.name).map((x,index)=>{const price=Number(x.price_delta_cents??0);return <span className="order-option" key={x.id??`${x.name}-${index}`}><span>{x.name}</span>{pricesVisible&&<small>{price>0?`+${money(price)}`:'inklusive'}</small>}</span>})}
// A menu's components, indented under the menu, each with its own options indented once more.
function removedRows(removed:string[]){return removed.length>0&&<div className="order-options order-removed">{removed.map(text=><span className="order-option order-option-removed" key={text}><span>{text}</span></span>)}</div>}
function componentRows(i:Order['order_items'][number]){const rows=itemComponents(i);return rows.length>0&&<div className="order-options order-components">{rows.map((c,index)=><div className="order-component" key={`${c.component.id??c.component.name}-${index}`}>{optionRows([c.component])}{c.options.length>0&&<div className="order-options order-component-options">{optionRows(c.options)}</div>}{removedRows(c.removed)}</div>)}</div>}
function itemList(o:Order){return <div className="order-items">{o.order_items.map(i=><div className="order-item" key={i.id}><div><strong>{i.quantity}× {i.product_name}</strong>{rewardCard(i)&&<StatusBadge tone="warn">Treueprämie · {rewardCard(i)}</StatusBadge>}{componentRows(i)}{namedOptions(i).length>0&&<div className="order-options">{optionRows(namedOptions(i))}</div>}{removedRows(removedOptions(i))}{i.preparation_note&&<div className="item-preparation-note"><small>Hinweis zur Zubereitung</small><strong>{i.preparation_note}</strong></div>}</div>{pricesVisible&&<strong>{money(baseProductTotal(i))}</strong>}</div>)}</div>}
function paymentAlertNotice(o:Order){const kind=paymentAlert(o);if(!kind)return null;return <Notice tone="danger" className="order-payment-alert" title={kind==='cancelled'?'Zahlung für stornierte Bestellung eingegangen.':'Zahlung verspätet bestätigt.'}
 action={mode==='orders'&&paymentsAllowed&&<div className="order-actions">{kind==='late'&&o.status!=='cancelled'&&<Button size="sm" disabled={isBusy(o)} onClick={()=>void acknowledgePaymentAlert(o,'prepare')}>Wird zubereitet</Button>}<Button size="sm" variant="secondary" disabled={isBusy(o)} onClick={()=>void acknowledgePaymentAlert(o,'refund')}>Wird erstattet</Button></div>}>
 {kind==='cancelled'?'Der Zahlungsanbieter hat eine Zahlung bestätigt, obwohl die Bestellung storniert ist. Bitte erstatten.':'Der Zahlungsanbieter hat die Zahlung erst nach dem Fehlschlag bestätigt. Bitte entscheiden: zubereiten oder erstatten.'}</Notice>}
// "Zubereitung starten" asks for the preparation time first; the choice is armed after 300 ms so the tap that opened it cannot pick a time.
function etaChooser(o:Order){return <div className="eta-chooser" style={{pointerEvents:etaArmed?'auto':'none'}} role="group" aria-label="Zubereitungszeit wählen"><strong>Wie lange dauert die Zubereitung?</strong>
 <div className="eta-presets">{ETA_PRESETS.map(minutes=><button type="button" key={minutes} className={`btn btn-secondary btn-md${etaMinutes===minutes&&!etaCustom?' active':''}`} aria-pressed={etaMinutes===minutes&&!etaCustom} disabled={isBusy(o)||!etaArmed} onClick={()=>{setEtaMinutes(minutes);setEtaCustom('')}}>{minutes} Min.</button>)}
  <input type="number" min="1" max="240" inputMode="numeric" placeholder="Minuten" aria-label="Eigene Minuten" value={etaCustom} disabled={!etaArmed||isBusy(o)} onChange={e=>{setEtaCustom(e.target.value);setEtaMinutes(null)}}/></div>
 <div className="eta-confirm"><Button size="lg" block busy={isBusy(o)} disabled={!etaArmed||etaMinutesValue()==null} onClick={()=>confirmPreparation(o)}>Zubereitung starten</Button><Button size="lg" variant="secondary" disabled={isBusy(o)} onClick={resetEta}>Abbrechen</Button></div></div>}
const cardClass=(base:string,o:Order)=>`${base} status-${o.status}${needsAttention(mode,o)?' alert-pending':''}`;

/** List-only print status (no Erneut — that lives in the detail panel). */
function orderPrintStatus(o:Order){
 const fb=printByOrder[o.id];
 if(!fb)return null;
 if(fb.status==='waiting')return <Notice tone="warn">Bon wird vorbereitet…</Notice>;
 if(fb.status==='failed'||fb.status==='skipped')return <Notice tone="danger">{fb.message||'Bondruck fehlgeschlagen.'}</Notice>;
 if(printSuccessText(fb.status))return <Notice tone="ok">{printSuccessText(fb.status)}</Notice>;
 return null;
}
/** Detail-panel print feedback with Erneut drucken. */
function orderPrintNotice(o:Order){
 const fb=printByOrder[o.id];
 if(!fb)return null;
 const reprint=<button type="button" className="text-link" onClick={e=>{e.stopPropagation();reprintOrder(o.id)}}>Erneut drucken</button>;
 if(fb.status==='waiting')return <Notice tone="warn">Bon wird vorbereitet… {reprint}</Notice>;
 if(fb.status==='failed'||fb.status==='skipped')return <Notice tone="danger">{fb.message||'Bondruck fehlgeschlagen.'} {reprint}</Notice>;
 if(printSuccessText(fb.status))return <Notice tone="ok">{printSuccessText(fb.status)} {reprint}</Notice>;
 return null;
}
// Counter and owner: one compact row per order; the chosen order's details beside the list or in a sheet.
function orderRow(o:Order){const chosen=detail?.id===o.id;const alert=paymentAlert(o);const printFb=printByOrder[o.id];
 return <li key={o.id}>
  <button type="button" className={`order-row${needsAttention(mode,o)?' needs-attention':''}${chosen?' selected':''}`} aria-current={chosen&&split?'true':undefined} onClick={()=>setSelected(o.id)}>
  <strong className="order-row-number">Nr. {displayPickupNumber(o)}</strong>
  <span className="order-row-customer">{o.customer_name}</span>
  <span className="order-row-meta"><StatusBadge tone={orderStatusTone(o.status)} dot>{statusLabel(o)}</StatusBadge><span>{typeLabel(o)}</span><span>{clock(o.created_at)}</span><Age order={o} now={now}/>
   {alert?<StatusBadge tone="danger">Zahlung prüfen</StatusBadge>:<span className={`order-row-payment pay-${paymentTone(o.payment_status)}`}>{paymentMethodShortLabel(o.payment_method)} · {paymentStatusLabel(o.payment_status)}</span>}</span>
  {pricesVisible&&<span className="order-row-total">{money(o.total_cents)}</span>}
  </button>
  {printFb&&<div className="order-row-print" onClick={e=>e.stopPropagation()}>{orderPrintStatus(o)}</div>}
 </li>}
function orderDetail(o:Order,inSheet:boolean){const action=actionFor(o),confirmingCancel=cancelConfirm===o.id;const hint=orderAgentHint(o.id);const canConfirmCash=paymentsAllowed&&(o.payment_method==='cash'||o.payment_method==='card')&&o.payment_status==='pending'&&o.status!=='cancelled';const a=o.delivery_address;
 return <div className="order-detail-body">
  <header className="order-detail-head"><div>{!inSheet&&<h2>Nr. {displayPickupNumber(o)}</h2>}<span>{clock(o.created_at)} Uhr · {typeLabel(o)}{o.estimated_ready_at&&<> · voraussichtlich fertig {clock(o.estimated_ready_at)} Uhr</>}</span></div>
   <div className="order-detail-state"><StatusBadge tone={orderStatusTone(o.status)}>{statusLabel(o)}</StatusBadge><Age order={o} now={now}/></div></header>
  {paymentAlertNotice(o)}
  {o.status==='new'&&awaitsOnlinePayment(o)&&<Notice tone="warn" className="order-payment-open" title="Online-Zahlung nicht abgeschlossen.">Die Bestellung geht erst nach der Zahlung in die Küche und kann bis dahin nicht angenommen werden.</Notice>}
  {orderPrintNotice(o)}
  {hint&&<AgentInline action={hint.action&&agent.available&&<Button variant="secondary" size="sm" onClick={agent.open}>{hint.action}</Button>}><b>Agent:</b> {hint.text}</AgentInline>}
  {(action||canConfirmCash||(!readOnly&&!isComplete(o)))&&<div className="order-actions">
   {action&&<Button busy={isBusy(o)} disabled={confirmingCancel} onClick={()=>void(action.status==='confirmed'?accept(o):move(o,action.status))}>{action.label}</Button>}
   {canConfirmCash&&!awaitsKioskPayment(o)&&!paysCardOnSolo(o)&&<Button variant="secondary" busy={isBusy(o)} disabled={confirmingCancel} onClick={()=>void confirmCashPayment(o)}>{o.payment_method==='card'?'Kartenzahlung bestätigen':'Barzahlung bestätigen'}</Button>}
   {canConfirmCash&&paysCardOnSolo(o)&&<Button variant="secondary" disabled={confirmingCancel||isBusy(o)} onClick={()=>{setError('');setKioskCard(o)}}>Karte kassiert</Button>}
   {canConfirmCash&&awaitsKioskPayment(o)&&<><Button busy={isBusy(o)} disabled={confirmingCancel||!!readKioskCardHeld(tenantId,o.id)} onClick={()=>void settleKioskCash(o)}>Bar kassiert</Button><Button variant="secondary" disabled={confirmingCancel||isBusy(o)} onClick={()=>{setError('');setKioskCard(o)}}>Karte kassiert</Button></>}
   {!readOnly&&!isComplete(o)&&!confirmingCancel&&<Button variant="danger" disabled={isBusy(o)||!!readKioskCardHeld(tenantId,o.id)} onClick={()=>setCancelConfirm(o.id)}>Stornieren</Button>}
   {!isComplete(o)&&confirmingCancel&&<><Button variant="danger" busy={isBusy(o)} onClick={()=>void confirmCancel(o)}>Stornierung bestätigen</Button><Button variant="secondary" disabled={isBusy(o)} onClick={()=>setCancelConfirm(null)}>Abbrechen</Button></>}
  </div>}
  {confirmingCancel&&<Notice tone="danger">Bestellung Nr. {displayPickupNumber(o)} wirklich stornieren?</Notice>}
  <section className="order-detail-section" aria-label="Artikel"><h3>Artikel</h3>{itemList(o)}{pricesVisible&&<>{(o.delivery_fee_cents??0)>0&&<div className="order-fee"><span>Liefergebühr</span><span>{money(o.delivery_fee_cents??0)}</span></div>}{discountRows(o).map((d,index)=><div className="order-fee order-discount" key={`${d.label}-${index}`}><span>{d.label}</span><span>−{money(d.cents)}</span></div>)}{(o.deposit_cents??0)>0&&<div className="order-fee order-deposit"><span>Pfand</span><span>{money(o.deposit_cents??0)}</span></div>}<div className="order-total"><span>Gesamt</span><strong>{money(o.total_cents)}</strong></div><OrderVat db={db} tenantId={tenantId} orderId={o.id} totalCents={o.total_cents}/></>}</section>
  {o.notes&&<div className="order-note"><small>Bestellnotiz</small><strong>{o.notes}</strong></div>}
  <div className="order-detail-facts">
   <section className="order-detail-section"><h3>Kunde</h3><strong>{o.customer_name}</strong>{o.customer_phone&&!isMaskedPhone(o.customer_phone)?<a href={`tel:${o.customer_phone}`}>{o.customer_phone}</a>:<span>{o.customer_phone||'—'}</span>}<span>{o.customer_email||'—'}</span>
    {o.order_type==='delivery'&&a&&<span className="order-detail-address"><small>Lieferadresse</small>{a.address_line1}<br/>{[a.postal_code,a.city].filter(Boolean).join(' ')}</span>}</section>
   <section className="order-detail-section"><h3>Zahlung</h3><strong>{paymentMethodLabel(o.payment_method)}</strong><span className={`order-row-payment pay-${paymentTone(o.payment_status)}`}>{paymentStatusLabel(o.payment_status)}</span>{o.payment_alert_decision&&<span>Entscheidung: {o.payment_alert_decision==='refund'?'erstatten':'zubereiten'}</span>}{pricesVisible&&<OrderReceipt db={db} tenantId={tenantId} orderId={o.id} revision={`${o.status}:${o.payment_status}`}/>}</section>
  </div>
  {isManager(role)&&<section className="order-detail-section order-history" aria-label="Verlauf"><h3>Verlauf</h3><AuditTimeline db={db} tenantId={tenantId} target={o.id} empty="Noch keine Änderungen aus dem Admin aufgezeichnet."/></section>}
 </div>}

// "Bar kassiert?" when a cash order with the payment still open is handed over or delivered, for every role that
// finishes orders (kitchen and driver too; no prices where the board shows none).
function cashAskDialog(){const o=cashAsk&&cashAskTarget(cashAsk);if(!cashAsk||!o||!asksCashOnComplete(o,cashAsk.status))return null;const done=cashAsk.status==='delivered'?'geliefert':'abgeholt';const working=isBusy(o);const close=()=>{if(!working)setCashAsk(null)};const amount=pricesVisible?` ${money(o.total_cents)}`:'';
 return <Sheet open onClose={close} title={`Bar kassiert?${amount}`} subtitle={`Bestellung Nr. ${displayPickupNumber(o)}`} error={cashAskError||undefined} className="cash-ask"
  footer={<><Button variant="secondary" disabled={working} onClick={()=>void answerCashAsk(false)}>Nein, noch offen</Button><Button busy={working} onClick={()=>void answerCashAsk(true)}>Ja, bar kassiert</Button></>}>
  <p>Die Barzahlung ist noch offen. „Ja, bar kassiert“ bestätigt die Zahlung wie „Barzahlung bestätigen“ (mit Beleg) und markiert die Bestellung als {done}. Bei „Nein, noch offen“ bleibt die Zahlung offen.</p>
 </Sheet>}

// Kitchen: the whole ticket at a glance, no prices, one large action. Finished tickets shrink to their head; a finished
// pickup is handed over from here ("Abgeholt"), a finished delivery goes on through the delivery board.
// The kitchen ticket's ingredients (owner's word 17.11.2026: "die zutaten bei einer bestellung als bulletpoints"): one
// bullet per chosen option, then one red bullet per "ohne X", so the grill reads them at a glance.
function ticketBullets(options:OrderOption[],removed:string[]){return (options.length>0||removed.length>0)&&<ul className="ticket-options">{options.map((x,index)=><li key={x.id??`${x.name}-${index}`}>{x.name}</li>)}{removed.map(text=><li className="ticket-removed" key={text}>{text}</li>)}</ul>}
// Paid or open, and how (kitchenPaymentBadge): green with a tick once paid, amber with a dot while the money is still due.
function kitchenPay(o:Order){const pay=kitchenPaymentBadge(o);return <span className={`ticket-pay pay-${pay.tone}`}><StatusBadge tone={pay.tone} dot={pay.tone!=='ok'}>{pay.tone==='ok'&&<Icon name="check" size={14}/>}{pay.label}</StatusBadge></span>}
function kitchenTicket(o:Order){const action=actionFor(o);const ready=o.status==='ready';const choosingEta=o.status==='confirmed'&&etaOrder?.id===o.id;const pickupAt=requestedPickupTime(o);const phoneUnpaid=isUnpaidPhoneOrder(o);
 return <article className={cardClass('ticket',o)} key={o.id} aria-label={`Bestellung Nr. ${displayPickupNumber(o)}`}>
 <header className="ticket-head"><strong className="ticket-number">Nr. {displayPickupNumber(o)}</strong>{kitchenPay(o)}<Age order={o} now={now}/></header>
 <div className="ticket-meta"><StatusBadge tone={phoneUnpaid?'warn':o.channel==='counter'||o.channel==='phone'?'confirmed':o.order_type==='delivery'?'preparing':'neutral'}>{kitchenChannelLabel(o)}</StatusBadge>{o.status==='new'&&<StatusBadge tone={orderStatusTone('new')}>Nicht angenommen</StatusBadge>}<span>{clock(o.created_at)} Uhr · {o.customer_name}{pickupAt&&<> · <b>{o.order_type==='delivery'?'Lieferung':'Abholung'} {pickupAt} Uhr</b></>}{o.estimated_ready_at&&<> · <b>fertig {clock(o.estimated_ready_at)} Uhr</b></>}</span></div>
 {ready?<div className="ticket-summary">{itemSummary(o)}</div>:<ul className="ticket-items">{o.order_items.map(i=><li key={i.id}><span className="ticket-qty">{i.quantity}×</span><div><strong>{i.product_name}</strong>{rewardCard(i)&&<StatusBadge tone="warn">Treueprämie</StatusBadge>}
  {itemComponents(i).length>0&&<ul className="ticket-components">{itemComponents(i).map((c,index)=><li key={`${c.component.id??c.component.name}-${index}`}><strong>{c.component.name}</strong>{ticketBullets(c.options,c.removed)}</li>)}</ul>}
  {ticketBullets(namedOptions(i),removedOptions(i))}
  {i.preparation_note&&<span className="ticket-mod">{i.preparation_note}</span>}</div></li>)}</ul>}
 {!ready&&o.notes&&<div className="ticket-note"><small>Bestellnotiz</small>{o.notes}</div>}
 {paymentAlertNotice(o)}
 {o.status==='new'&&acceptAllowed&&<div className="ticket-action"><Button size="lg" block busy={isBusy(o)} onClick={()=>void accept(o)}>Bestellung annehmen</Button></div>}
 {o.status==='confirmed'&&!readOnly&&(choosingEta?etaChooser(o):<div className="ticket-action"><Button size="lg" block disabled={isBusy(o)} onClick={()=>openEta(o)}>Zubereitung starten</Button></div>)}
 {action&&<div className="ticket-action"><Button size="lg" block busy={isBusy(o)} onClick={()=>void move(o,action.status)}>{action.label}</Button></div>}
 {ready&&phoneUnpaid&&o.order_type==='pickup'&&<div className="ticket-action" role="status"><strong>An der Theke kassieren</strong></div>}
 </article>}

// Driver: address first, cash to collect next to it, navigation and call, then the one next step.
function deliveryCard(o:Order){const action=actionFor(o);const cash=cashToCollect(o);const active=o.status==='ready'||o.status==='picked_up';const unseen=seenAllowed&&isUnseenDelivery(o);const expanded=open.has(o.id);const a=o.delivery_address??{};
 return <article className={cardClass('dcard',o)} key={o.id} aria-label={`Lieferung Nr. ${o.order_number}`}>
 <header className="ticket-head"><strong className="ticket-number">Nr. {o.order_number}</strong><StatusBadge tone={orderStatusTone(o.status)}>{statusLabel(o)}</StatusBadge>
  {o.delivery_seen_at&&<span className="delivery-seen" role="img" aria-label="Gesehen" title={`Gesehen um ${clock(o.delivery_seen_at)} Uhr`}><Icon name="seen" size={18}/></span>}{active&&<Age order={o} now={now}/>}</header>
 {o.delivery_address&&<div className="dcard-address">{a.address_line1}<span>{[a.postal_code,a.city].filter(Boolean).join(' ')}</span></div>}
 <div className="dcard-sub">{o.customer_name} · {itemSummary(o)}</div>
 {active&&(cash!==null?<div className="dcard-cash"><span>Bar kassieren</span><strong>{money(cash)}</strong></div>:<div className={`dcard-paid${o.payment_status==='paid'?' paid':''}`}>{paymentMethodLabel(o.payment_method)} · {paymentStatusLabel(o.payment_status)}{o.payment_method==='card'&&o.payment_status==='pending'&&<><br/><small>Kartenzahlung an der Tür danach in Bestellungen bestätigen.</small></>}</div>)}
 {active&&o.notes&&<div className="ticket-note"><small>Hinweis</small>{o.notes}</div>}
 {paymentAlertNotice(o)}
 {active&&<div className="dcard-quick">{addressText(o)&&!isMaskedAddress(o)&&<ButtonLink size="lg" icon="navigate" href={mapsHref(o)} target="_blank" rel="noreferrer">Navigation</ButtonLink>}{o.customer_phone&&!isMaskedPhone(o.customer_phone)&&<ButtonLink size="lg" icon="phone" href={`tel:${o.customer_phone}`}>Anrufen</ButtonLink>}</div>}
 {(unseen||action)&&<div className="ticket-action">
  {unseen&&<Button size="lg" block busy={isBusy(o)} onClick={()=>void markSeen(o)}>Gesehen</Button>}
  {action&&<Button size="lg" block variant={unseen?'secondary':'primary'} busy={isBusy(o)} onClick={()=>void move(o,action.status)}>{action.label}</Button>}
 </div>}
 {active&&<button type="button" className="dcard-details-toggle" aria-expanded={expanded} onClick={()=>toggle(o.id)}>{expanded?'Details ausblenden':'Details'}</button>}
 {active&&expanded&&<div className="dcard-details">{itemList(o)}<div className="order-meta"><div><small>Kunde</small><strong>{o.customer_name}</strong>{o.customer_phone&&!isMaskedPhone(o.customer_phone)?<a href={`tel:${o.customer_phone}`}>{o.customer_phone}</a>:<span>{o.customer_phone||'—'}</span>}<span>{o.customer_email||'—'}</span></div>{pricesVisible&&<div><small>Gesamt</small><strong>{money(o.total_cents)}</strong><span>{paymentMethodLabel(o.payment_method)}</span></div>}</div></div>}
 </article>}

if(loading)return <EmptyState title="Bestellungen werden geladen …" compact/>;
const errorNotice=error&&<Notice tone="danger">{error}</Notice>;
const printUnprotectedNotice=mode==='orders'&&autoPrintUnprotectedNotice&&<Notice tone="warn">Doppeldruck-Schutz in diesem Browser-Modus nicht verfügbar.</Notice>;
const filtersActive=filter!=='all'||typeFilter!=='all'||search.trim()!=='';
const cashAskSheet=<>{cashAskDialog()}{kioskCard&&<KioskCardSheet db={db} tenantId={tenantId} order={kioskCard} onClose={()=>setKioskCard(null)} onPaid={r=>void kioskCardPaid(kioskCard,r.status)}/>}</>;
const today=ordersToday(orders,now);const todayLabel=`${today.count}${today.more?'+':''} ${today.count===1&&!today.more?'Bestellung':'Bestellungen'}`;
if(mode==='orders')return <div className="operations-page orders-page">
 <PageHeader title="Bestellungen" description={<>Heute · {todayLabel} · <ConnectionIndicator health={health}/></>}
  actions={<TableSearch value={search} onChange={setSearch} placeholder="Nr., Name oder Telefon"/>}/>
 <StaleConnectionWarning health={health}/>
 <div className="orders-toolbar">
  <Segmented label="Status" value={filter} onChange={setFilter}
   options={ORDER_STATUS_FILTERS.map(f=>({...f,count:listed.filter(o=>matchesOrderStatus(o,f.value)).length,alert:f.value==='new'&&listed.some(o=>o.status==='new')}))}/>
  <Select aria-label="Bestellart" value={typeFilter} onChange={e=>setTypeFilter(e.target.value as OrderTypeFilter)}>{ORDER_TYPE_FILTERS.map(f=><option key={f.value} value={f.value}>{f.label}</option>)}</Select>
 </div>
 {errorNotice}{printUnprotectedNotice}<div className={`orders-split${split?' is-split':''}`}>
  {visible.length?<ul className="order-rows" aria-label="Bestellungen">{visible.map(orderRow)}</ul>
   :<div className="order-rows order-rows-empty"><EmptyState icon="inbox" title="Keine Bestellungen" action={filtersActive&&<Button variant="secondary" size="sm" onClick={()=>{setFilter('all');setTypeFilter('all');setSearch('')}}>Alle anzeigen</Button>}>
    {filtersActive?'Für diesen Filter ist gerade nichts da.':'Noch keine Bestellungen.'} Neue Bestellungen erscheinen hier sofort.</EmptyState></div>}
  {split&&visible.length>0&&<section className="order-detail" aria-label={detail?`Bestellung Nr. ${displayPickupNumber(detail)}`:'Bestellung'}>{detail&&orderDetail(detail,false)}</section>}
 </div>
 {!split&&<Sheet open={!!detail} onClose={()=>setSelected(null)} side="right" wide title={detail?`Bestellung Nr. ${displayPickupNumber(detail)}`:''} className="order-sheet">{detail&&orderDetail(detail,true)}</Sheet>}
 {cashAskSheet}
</div>;
const deliveryOpen=mode==='delivery'?visible.filter(o=>o.status!=='delivered').length:0;
const kitchenOpen=mode==='kitchen'?visible.filter(o=>o.status!=='ready').length:0;
// Kitchen and delivery head (v2): the page head with the open count as its line and the connection on the right.
const header=<><PageHeader title={mode==='kitchen'?'Küche':'Lieferung'} description={mode==='kitchen'?`${kitchenOpen} offen`:deliveryOpen===1?'1 offene Lieferung':`${deliveryOpen} offene Lieferungen`} actions={<ConnectionIndicator health={health}/>}/><StaleConnectionWarning health={health}/>{errorNotice}</>;
if(mode==='delivery'){const lanes=DELIVERY_LANES.map(l=>({...l,list:visible.filter(o=>o.status===l.value)}));const current=lanes.find(l=>l.value===deliveryLane)??lanes[0];
 return <div className="operations-page board-page delivery-page">{header}{cashAskSheet}
  <Segmented className="delivery-lanes" label="Lieferungen anzeigen" options={lanes.map(l=>({value:l.value,label:l.label,count:l.list.length,alert:l.list.some(o=>needsAttention(mode,o))}))} value={current.value} onChange={setDeliveryLane}/>
  <section className="delivery-list" aria-label={current.label}>{current.list.length?current.list.map(deliveryCard):<EmptyState title={current.value==='delivered'?'Noch nichts geliefert':'Keine Lieferungen'} compact/>}</section></div>}
const board:ReactNode=KITCHEN_LANES.map(({title,statuses})=>{const list=visible.filter(o=>statuses.includes(o.status));return <section className={`board-lane status-${statuses[0]}`} key={title} aria-label={title}><div className="board-lane-head"><strong>{title}</strong><span>{list.length}</span></div><div className="board-stack">{list.length?list.map(kitchenTicket):<EmptyState title="Keine Bestellungen" compact/>}</div></section>});
return <div className="operations-page board-page kitchen-page">{header}{cashAskSheet}<div className="board kitchen-board">{board}</div></div>}
