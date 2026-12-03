import { useEffect, useRef, useState } from 'react';
import { parseVatBreakdown } from '@koefteman/orders/vat';
import { VatSummary } from './VatSummary';
import { loadedPixels, trackAd, type AdContent, type AdProvider } from './adPixels';
import { shopConsent } from './consent';
import { ReferralAfterOrder } from './ReferralOffer';
import { clearAdUser, readAdUser } from './shopStorage';
import { LineOptions, storedLine } from './LineOptions';
import { type Confirmation, type ReturnKind, type ReturnReason, type ReturnState, RECEIPT_POLL, RETURN_POLL, canPayAgain, clearsCart, deriveState, loadConfirmation, readCheckoutReturn, receiptView, restartPayPal, waitsForReceipt } from './checkoutReturn';

type Tenant = { id: string; name: string; currency: string };
type Supabase = any;

function money(cents:number,currency:string){return new Intl.NumberFormat('de-DE',{style:'currency',currency}).format(cents/100)}
const COPY:Record<ReturnState,{eyebrow:string;title:string;text:string}>={
 loading:{eyebrow:'ZAHLUNG',title:'Einen Moment …',text:'Wir laden den Stand deiner Bestellung.'},
 paid:{eyebrow:'BESTELLUNG EINGEGANGEN',title:'Danke. Zahlung erhalten.',text:'Deine Zahlung ist bestätigt und deine Bestellung liegt uns vor. Eine Bestätigung kommt per E-Mail.'},
 pending:{eyebrow:'ZAHLUNG WIRD GEPRÜFT',title:'Einen Moment …',text:'Wir warten auf die Bestätigung des Zahlungsanbieters. Diese Seite aktualisiert sich automatisch.'},
 pending_timeout:{eyebrow:'ZAHLUNG WIRD GEPRÜFT',title:'Fast geschafft.',text:'Die Bestätigung des Zahlungsanbieters steht noch aus. Sobald sie da ist, bekommst du eine E-Mail. Bitte bestelle nicht noch einmal.'},
 declined:{eyebrow:'ZAHLUNG ABGELEHNT',title:'PayPal hat die Zahlung abgelehnt.',text:'Es wurde nichts abgebucht und deine Bestellung ist noch offen. Du kannst es noch einmal versuchen, zum Beispiel mit einer anderen Zahlungsquelle in PayPal.'},
 interrupted:{eyebrow:'ZAHLUNG NICHT ABGESCHLOSSEN',title:'Das hat nicht geklappt.',text:'Die Zahlung konnte gerade nicht abgeschlossen werden. Es wurde nichts abgebucht und deine Bestellung ist noch offen. Bitte versuche es noch einmal.'},
 failed:{eyebrow:'ZAHLUNG NICHT ABGESCHLOSSEN',title:'Das hat nicht geklappt.',text:'Die Zahlung wurde nicht bestätigt, deine Bestellung ist nicht eingegangen. Dein Warenkorb ist noch da.'},
 cancelled:{eyebrow:'ZAHLUNG ABGEBROCHEN',title:'Zahlung abgebrochen.',text:'Es wurde nichts bezahlt. Dein Warenkorb ist noch da.'},
 unknown:{eyebrow:'ZAHLUNG ABGESCHLOSSEN',title:'Danke.',text:'Wenn deine Zahlung abgeschlossen wurde, bekommst du in Kürze eine Bestätigung per E-Mail. Den Bestellstatus können wir in diesem Fenster nicht anzeigen.'},
};

export function PaymentReturnView({state,data,tenantName,onRetry,onBackToCart,onDone,canPay=false,paying=false,notice=null,onPayAgain=()=>{}}:{state:ReturnState;data:Confirmation|null;tenantName:string;onRetry:()=>void;onBackToCart:()=>void;onDone:()=>void;canPay?:boolean;paying?:boolean;notice?:string|null;onPayAgain?:()=>void}){
 const copy=state==='failed'&&data?.status==='cancelled'?{...COPY.failed,eyebrow:'BESTELLUNG STORNIERT',text:`Diese Bestellung wurde storniert. Bei Fragen wende dich bitte an ${tenantName}.`}:COPY[state];
 const busy=state==='loading'||state==='pending';
 return <main className="checkout-shell success-shell payment-return" data-state={state}>
  <section className="success-hero" role="status" aria-live="polite" aria-busy={busy}><p className="eyebrow">{copy.eyebrow}</p><h1>{copy.title}</h1><p>{copy.text}</p>
   {data?.orderNumber?<div className="order-number">BESTELLUNG <strong>Nr. {data.orderNumber}</strong></div>
    :data?.paymentOpen&&!['failed','cancelled','interrupted'].includes(state)&&<div className="order-number">BESTELLNUMMER FOLGT NACH ZAHLUNG</div>}</section>
  {data&&<div className="success-grid"><section className="checkout-card success-order-card"><div className="section-heading"><span>DEINE BESTELLUNG</span><strong>{money(data.totalCents,data.currency)}</strong></div>
   {data.items.map((item,index)=><article className="success-line" key={index}><div><strong>{item.quantity} × {item.name}</strong><LineOptions line={storedLine(item.options)} currency={data.currency}/></div><strong>{money(item.lineTotalCents,data.currency)}</strong></article>)}
   {(data.deliveryFeeCents??0)>0&&<article className="success-line"><div><strong>Liefergebühr</strong></div><strong>{money(data.deliveryFeeCents??0,data.currency)}</strong></article>}
   {(data.depositCents??0)>0&&<article className="success-line"><div><strong>Pfand</strong></div><strong>{money(data.depositCents??0,data.currency)}</strong></article>}
   <VatSummary breakdown={parseVatBreakdown(data.vatBreakdown)} currency={data.currency}/></section>
   <aside className="checkout-card success-details"><div className="section-heading"><span>BESTELLDETAILS</span></div><dl><div><dt>Bestellart</dt><dd>{data.orderType==='delivery'?'Lieferung':'Abholung'}</dd></div><div><dt>Zahlung</dt><dd>{data.paymentMethod==='paypal'?'PayPal':'Stripe'}</dd></div></dl>
    {state==='paid'&&<ReceiptBlock receipt={data.receipt}/>}</aside></div>}
  {notice&&<div className="checkout-error" role="alert">{notice}</div>}
  <div className="payment-return-actions">
   {state==='pending_timeout'&&<button className="checkout-button" type="button" onClick={onRetry}>ERNEUT PRÜFEN</button>}
   {canPay&&<button className="checkout-button" type="button" disabled={paying} onClick={onPayAgain}>{paying?'PAYPAL WIRD GEÖFFNET …':'ERNEUT MIT PAYPAL BEZAHLEN'}</button>}
   {(state==='failed'||state==='cancelled'||state==='declined'||state==='interrupted')?<button className="checkout-button" type="button" onClick={onBackToCart}>ZURÜCK ZUM WARENKORB</button>
    :!busy&&<button className="checkout-button" type="button" onClick={onDone}>ZUR SPEISEKARTE</button>}
  </div>
 </main>;
}

// The cash-register receipt (docs/BELEGE_KASSE.md): the digital receipt as QR code and link, or a note while it is
// being booked. Nothing when the restaurant books no receipts.
export function ReceiptBlock({receipt}:{receipt:Confirmation['receipt']}){
 const view=receiptView(receipt);
 if(!view)return null;
 if(view.state==='pending')return <div className="success-receipt" role="status"><strong>DEIN BELEG</strong><p>Dein Kassenbeleg wird erstellt und erscheint hier in ein paar Minuten. Du kannst ihn auch im Restaurant bekommen.</p></div>;
 return <div className="success-receipt"><strong>DEIN BELEG{view.number?` · NR. ${view.number}`:''}</strong>
  {view.testMode&&<p className="success-receipt-test">Testbeleg (Probebetrieb, ohne steuerliche Wirkung)</p>}
  {view.qr&&<img src={view.qr} alt="QR-Code deines digitalen Belegs" width={140} height={140}/>}
  {view.url?<a href={view.url} target="_blank" rel="noreferrer noopener">Beleg öffnen</a>:<p>Den Beleg bekommst du auf Wunsch im Restaurant.</p>}
 </div>;
}

// adContents: the ordered products (IDs and quantities) for the Purchase of the ad pixels (docs/WERBE_TRACKING.md).
export default function PaymentReturn({supabase,tenant,orderId,kind,reason=null,adContents=[],onClearCart,onBackToCart,onDone}:{supabase:Supabase;tenant:Tenant;orderId:string;kind:ReturnKind;reason?:ReturnReason;adContents?:AdContent[];onClearCart:()=>void;onBackToCart:()=>void;onDone:()=>void}){
 const [data,setData]=useState<Confirmation|null>(null);const [loaded,setLoaded]=useState(false);const [polls,setPolls]=useState(0);
 const [paying,setPaying]=useState(false);const [notice,setNotice]=useState<string|null>(null);const [restartFinal,setRestartFinal]=useState(false);
 const stored=useRef(readCheckoutReturn(sessionStorage,orderId,tenant.id));
 const state:ReturnState=loaded?deriveState(kind,data,polls>=RETURN_POLL.maxPolls,reason):'loading';
 // A failed poll keeps the last known state instead of dropping the page back to "unknown".
 async function refresh(){const next=await loadConfirmation(supabase,stored.current).catch(()=>undefined);if(next!==undefined&&(next||!data))setData(next);setLoaded(true)}
 useEffect(()=>{void refresh()},[orderId]);
 useEffect(()=>{if(state!=='pending')return;const timer=window.setTimeout(()=>{setPolls(n=>n+1);void refresh()},RETURN_POLL.intervalMs);return()=>window.clearTimeout(timer)},[state,polls]);
  // An online order is a purchase once its payment is confirmed: Purchase with the order ID as event ID, so the pixel
  // and the server event of step 3 count it once. Value: the final amount after all discounts, with delivery fee.
  // A cash order is a purchase only when the restaurant accepts it, which the shop does not see: the server reports it.
  // Per provider once per order ID; retry only for pixels loaded later (e.g. Cookie-Einstellungen on the confirmation).
  // Snapshot line items once: clearsCart may empty the cart before a late consent retry runs. Google Ads gets it as a
  // conversion (transaction ID = order ID), with the hashes the checkout kept for enhanced conversions, deleted once sent.
  const purchaseSent=useRef(new Set<AdProvider>());
  const purchasePayload=useRef<{contents:AdContent[];valueCents:number;currency:string}|null>(null);
  useEffect(()=>{
    if(state!=='paid'||!data)return;
    if(!purchasePayload.current)purchasePayload.current={contents:adContents,valueCents:data.totalCents,currency:data.currency};
    const payload=purchasePayload.current;
    const send=()=>{
      const pending=loadedPixels().filter(p=>!purchaseSent.current.has(p));
      if(!pending.length)return;
      const tab=(()=>{try{return sessionStorage}catch{return null}})();
      const user=pending.includes('google_ads')&&tab?readAdUser(tab,orderId):null;
      if(trackAd('Purchase',{orderId,contents:payload.contents,valueCents:payload.valueCents,currency:payload.currency,user},undefined,undefined,pending)){
        for(const p of pending)purchaseSent.current.add(p);
        if(pending.includes('google_ads')&&tab)clearAdUser(tab);
      }
    };
    send();
    return shopConsent.subscribe(send);
  },[state,data,orderId,adContents]);
 useEffect(()=>{if(clearsCart(state))onClearCart()},[loaded,state]);
 // Paid: the receipt is booked in the background; look for it for a while.
 const [receiptPolls,setReceiptPolls]=useState(0);
 useEffect(()=>{if(!waitsForReceipt(state,data,receiptPolls))return;const timer=window.setTimeout(()=>{setReceiptPolls(n=>n+1);void refresh()},RECEIPT_POLL.intervalMs);return()=>window.clearTimeout(timer)},[state,data,receiptPolls]);
 // The token stays stored: the customer comes back through the PayPal return again.
 async function payAgain(){setPaying(true);setNotice(null);const result=await restartPayPal((input,init)=>fetch(input,init),stored.current);
  if('url' in result){window.location.assign(result.url);return}setNotice(result.error);setRestartFinal(result.final);setPaying(false)}
 // Paid: Freunde werben for signed-in customers, at most once a day (docs/EMPFEHLUNGEN.md); guests see nothing.
 return <><PaymentReturnView state={state} data={data} tenantName={tenant.name} onRetry={()=>{setPolls(0);void refresh()}} onBackToCart={onBackToCart} onDone={onDone}
  canPay={canPayAgain(state,stored.current)&&!restartFinal} paying={paying} notice={notice} onPayAgain={()=>void payAgain()}/>
  {state==='paid'&&<ReferralAfterOrder supabase={supabase} tenantId={tenant.id} shopName={tenant.name} currency={tenant.currency}/>}</>;
}
