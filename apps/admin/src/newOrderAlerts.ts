// New-order alert logic for the admin app (DEV-013, decision D2). Pure functions only, so the alert
// state machine and the connection indicator are unit-testable without a browser.
// The new-order alarm is app-wide: it starts when an actionable new order arrives and rings until every
// such order has been accepted (status leaves 'new', on any device); there is no "seen" stop path for it.
// A ready delivery rings the same way, app-wide, until someone taps "Gesehen" on the Lieferung board.
// Each board also pulses the cards still waiting for it: Bestellungen until accepted, Küche (no sound)
// until accepted and then until preparation starts, Lieferung until "Gesehen".
export type AlertOrderType='pickup'|'delivery';
export type AlertSettings={soundEnabled:boolean;orderTypes:AlertOrderType[];repeatIntervalSeconds:number;volumePercent:number};
export type AlertOrder={id:string;status:string;order_type:string;payment_method:string;payment_status:string};
export type BoardOrder=AlertOrder&{delivery_seen_at?:string|null};
export type BoardMode='orders'|'kitchen'|'delivery';
export type AlertStep={lastPlayedAt:number|null;rung:ReadonlySet<string>};
export type ConnectionHealth='connecting'|'live'|'polling'|'stale';

// Mirrors the column defaults and checks of tenant_kitchen_alert_settings.
export const DEFAULT_ALERT_SETTINGS:AlertSettings={soundEnabled:true,orderTypes:['pickup','delivery'],repeatIntervalSeconds:15,volumePercent:80};
export const STALE_AFTER_MS=10_000;
export const INITIAL_ALERT_STEP:AlertStep={lastPlayedAt:null,rung:new Set()};

const clampInt=(v:unknown,min:number,max:number,fallback:number)=>typeof v==='number'&&Number.isFinite(v)?Math.min(max,Math.max(min,Math.round(v))):fallback;

// Accepts the `effective` object of get_kitchen_alert_settings_v1; anything malformed falls back to the default.
export function normalizeAlertSettings(raw:unknown):AlertSettings{
 const v=(raw&&typeof raw==='object'?raw:{}) as Record<string,unknown>;const d=DEFAULT_ALERT_SETTINGS;
 const types=Array.isArray(v.orderTypes)?d.orderTypes.filter(t=>(v.orderTypes as unknown[]).includes(t)):[];
 return{soundEnabled:typeof v.soundEnabled==='boolean'?v.soundEnabled:d.soundEnabled,orderTypes:types.length?types:[...d.orderTypes],
  repeatIntervalSeconds:clampInt(v.repeatIntervalSeconds,5,300,d.repeatIntervalSeconds),volumePercent:clampInt(v.volumePercent,10,100,d.volumePercent)};
}

// A new order is actionable when staff can accept it now: cash orders right away, online orders only once paid.
export function isActionableNewOrder(o:Pick<AlertOrder,'status'|'payment_method'|'payment_status'>){
 if(o.status!=='new')return false;
 if(o.payment_method==='cash')return o.payment_status!=='failed'&&o.payment_status!=='refunded';
 return o.payment_status==='paid';
}

export function alertableOrderIds(orders:readonly AlertOrder[],settings:AlertSettings|null){
 if(!settings)return[];
 return orders.filter(o=>isActionableNewOrder(o)&&settings.orderTypes.includes(o.order_type as AlertOrderType)).map(o=>o.id);
}

// A delivery that is ready for delivery and nobody has marked "Gesehen" on the delivery board yet (mark_delivery_seen_v1).
export function isUnseenDelivery(o:BoardOrder){
 return o.order_type==='delivery'&&o.status==='ready'&&!o.delivery_seen_at;
}

// Cards that still wait for someone on this board pulse with a red border.
export function needsAttention(mode:BoardMode,o:BoardOrder){
 if(mode==='orders')return isActionableNewOrder(o);
 if(mode==='kitchen')return o.status==='confirmed'||isActionableNewOrder(o);
 return isUnseenDelivery(o);
}

// What the sound loop rings for, in every view: actionable new orders and unseen ready deliveries.
// The kitchen board never adds a sound.
export function ringingIds(newOrderIds:readonly string[],unseenDeliveryIds:readonly string[]){
 return[...newOrderIds,...unseenDeliveryIds.filter(id=>!newOrderIds.includes(id))];
}

// One tick of the sound loop: ring at once for an order not rung yet, then every interval until nothing is pending.
// `pending` is the alertable ids from the latest load, so accepting an order (here or on another device) ends its alarm.
export function nextAlertStep(step:AlertStep,input:{pending:readonly string[];soundEnabled:boolean;intervalMs:number;now:number}):{play:boolean;step:AlertStep}{
 if(!input.soundEnabled||input.pending.length===0)return{play:false,step:INITIAL_ALERT_STEP};
 const fresh=input.pending.some(id=>!step.rung.has(id));
 const due=step.lastPlayedAt===null||input.now-step.lastPlayedAt>=input.intervalMs;
 if(!fresh&&!due)return{play:false,step};
 return{play:true,step:{lastPlayedAt:input.now,rung:new Set(input.pending)}};
}

// The board is current while the last successful poll is fresh; realtime only decides live vs. polling.
// A failed latest load is stale at once; before the first load finishes the board counts as connecting until the
// stale threshold has passed since mount.
export function connectionHealth(input:{realtimeStatus:string|null;lastPollOkAt:number|null;lastPollFailedAt:number|null;mountedAt:number;now:number;staleAfterMs?:number}):ConnectionHealth{
 const staleAfter=input.staleAfterMs??STALE_AFTER_MS;
 if(input.lastPollFailedAt!==null&&(input.lastPollOkAt===null||input.lastPollFailedAt>input.lastPollOkAt))return'stale';
 if(input.now-(input.lastPollOkAt??input.mountedAt)>staleAfter)return'stale';
 if(input.lastPollOkAt===null)return'connecting';
 return input.realtimeStatus==='SUBSCRIBED'?'live':'polling';
}

const BOARD_VIEWS=['orders','kitchen','delivery'];
// What the app-wide alert shows in a view. The alarm itself ignores the view: it rings in every view until
// the orders are accepted and the deliveries seen. Boards already show their own connection state.
export function alertChrome(view:string){
 return{ordersLink:view!=='orders',deliveryLink:view!=='delivery',setupHints:BOARD_VIEWS.includes(view),connectionWarning:!BOARD_VIEWS.includes(view)};
}

// Replaces any badge already in the title (also the blinking one below), so a stale badge never stacks.
const TITLE_BADGE=/^(?:🔔 )?\(\d+\) (?:Neu|Neue Bestellung(?:en)?) · /;
export function alertTitle(title:string,pendingCount:number){
 const base=title.replace(TITLE_BADGE,'');
 return pendingCount>0?`(${pendingCount}) Neu · ${base}`:base;
}

// The second state of the blinking title on the kitchen host while its browser tab is in the background: the title
// alternates between alertTitle and this one until the tab is in front again ("🔔 (1) Neue Bestellung · Küche").
export function flashTitle(title:string,pendingCount:number){
 const base=alertTitle(title,0);
 return pendingCount>0?`🔔 (${pendingCount}) ${pendingCount===1?'Neue Bestellung':'Neue Bestellungen'} · ${base}`:base;
}

// The big banner of the kitchen host (NewOrderOverlay): the new orders this device alarms for (alertableOrderIds) that
// nobody has tapped away on this device yet, newest first. Tapping an order or "Ausblenden" hides the banner's orders
// here only; the sound keeps ringing until the order is accepted, and an accepted order leaves the banner by itself.
export function overlayOrderIds(pending:readonly string[],dismissed:ReadonlySet<string>){
 return pending.filter(id=>!dismissed.has(id)).reverse();
}

// Keeps only the dismissals of orders that still alarm, so the set does not grow over a long shift.
export function pruneDismissed(dismissed:ReadonlySet<string>,pending:readonly string[]):ReadonlySet<string>{
 const next=new Set(pending.filter(id=>dismissed.has(id)));
 return next.size===dismissed.size?dismissed:next;
}

// The one alarm chip in the header (UX v2): new orders and ready deliveries in one text, on phones only the count.
export function alarmChipText(newOrders:number,readyDeliveries:number){
 const both=newOrders>0&&readyDeliveries>0;
 const orders=newOrders===0?'':newOrders===1?(both?'1 neue Bestellung':'Neue Bestellung'):`${newOrders} neue Bestellungen`;
 const deliveries=readyDeliveries===0?'':readyDeliveries===1?(both?'1 Lieferung abholbereit':'Lieferung abholbereit'):`${readyDeliveries} Lieferungen abholbereit`;
 const label=[orders,deliveries].filter(Boolean).join(' · ');
 return{label,short:String(newOrders+readyDeliveries)};
}
