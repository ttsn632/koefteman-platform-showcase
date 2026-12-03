// App-wide alerting (DEV-013, decision D2). The app shell mounts it once for the logged-in member, so the alarm
// rings in every view: it watches the tenant's new orders (roles that accept orders) and ready deliveries nobody has
// marked "Gesehen" yet (roles that may mark them) itself, via realtime plus a 3 s poll, repeats the sound until every
// actionable new order is accepted and every ready delivery seen on any device, keeps the screen on and badges the
// tab title (on the kitchen host it also blinks while the browser tab is in the background). One "Ton aktivieren" and
// one wake lock serve both. Its list of actionable new orders (newOrders, whatever this device's alarm settings ring
// for) also feeds Usta's chat (useKitchenAgent.ts), so there is no second poll.
import { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_ALERT_SETTINGS, INITIAL_ALERT_STEP, alarmChipText, alertChrome, alertTitle, alertableOrderIds, connectionHealth, flashTitle, isActionableNewOrder, isUnseenDelivery, nextAlertStep, overlayOrderIds, pruneDismissed, ringingIds, type AlertSettings, type BoardOrder } from './newOrderAlerts';
import { acceptOrder } from './orderActions';
import { loadAlertSettings } from './alertSettingsApi';
import { onSoundChange, playAlert, soundReady, soundSupported, unlockSound, watchSoundLifecycle } from './alertSound';
import TopbarPopover from './TopbarPopover';
import Icon from './ui/Icon';
import { readOrders } from './orderReads';
type WakeState='active'|'inactive'|'unsupported';
type WatchedOrder=BoardOrder&{order_number:number;created_at:string;customer_name:string|null;total_cents:number;delivery_address?:{address_line1?:string}|null};
export type NewOrderAlerts=ReturnType<typeof useNewOrderAlerts>;
const WATCHED_COLUMNS='id,order_number,status,order_type,payment_method,payment_status,created_at,customer_name,total_cents,delivery_address,delivery_seen_at';
const NEW_ORDER_FILTER='status.eq.new';const UNSEEN_DELIVERY_FILTER='and(order_type.eq.delivery,status.eq.ready,delivery_seen_at.is.null)';
// Through list_orders_v1 (orderReads.ts, names masked in the Vorführ-Modus): the open orders (new ones and unseen
// deliveries) oldest first, chosen in the database before its limit; of those this device watches, the oldest 100.
const OPEN_SCAN_LIMIT=500;const ALERT_LIMIT=100;
const BANNER_ORDERS=3;const OVERLAY_ORDERS=3;const TITLE_BLINK_MS=1000;
const money=(v:number)=>`${(v/100).toFixed(2).replace('.',',')} €`;
const clock=(v:string)=>new Intl.DateTimeFormat('de-DE',{hour:'2-digit',minute:'2-digit'}).format(new Date(v));

// blinkTitle (kitchen host): while new orders wait and the browser tab is hidden or not focused, the title blinks; it
// stops on the tab's return and shows the plain badge again.
export function useNewOrderAlerts({db,tenantId,enabled,watchNewOrders,watchDeliveries,blinkTitle=false}:{db:any;tenantId:string|null;enabled:boolean;watchNewOrders:boolean;watchDeliveries:boolean;blinkTitle?:boolean}){
 const active=enabled&&!!db&&!!tenantId&&(watchNewOrders||watchDeliveries);
 const[orders,setOrders]=useState<WatchedOrder[]>([]);const[realtimeStatus,setRealtimeStatus]=useState<string|null>(null);const[lastPollOkAt,setLastPollOkAt]=useState<number|null>(null);const[lastPollFailedAt,setLastPollFailedAt]=useState<number|null>(null);const[startedAt,setStartedAt]=useState(Date.now);
 const[settings,setSettings]=useState<AlertSettings|null>(null);const[settingsError,setSettingsError]=useState('');const[audioReady,setAudioReady]=useState(soundReady);const[wake,setWake]=useState<WakeState>('inactive');const[wakeAttempt,setWakeAttempt]=useState(0);const[accepting,setAccepting]=useState<string|null>(null);const[acceptError,setAcceptError]=useState('');
 const step=useRef(INITIAL_ALERT_STEP);const baseTitle=useRef(alertTitle(document.title,0));const loadSeq=useRef(0);const reload=useRef(()=>{});
 // Only the newest load may write, so an older response never brings back an order that was just accepted.
 useEffect(()=>{if(!active)return;let alive=true;setStartedAt(Date.now());const filter=[watchNewOrders&&NEW_ORDER_FILTER,watchDeliveries&&UNSEEN_DELIVERY_FILTER].filter(Boolean).join(',');
  const load=async()=>{const seq=++loadSeq.current;try{const r=await readOrders(db,tenantId,WATCHED_COLUMNS,{openOnly:true,limit:OPEN_SCAN_LIMIT},q=>q.or(filter).order('created_at').limit(ALERT_LIMIT));if(!alive||seq!==loadSeq.current)return;if(r.error){setLastPollFailedAt(Date.now());return}setOrders((r.data??[]) as WatchedOrder[]);setLastPollOkAt(Date.now())}catch{if(alive&&seq===loadSeq.current)setLastPollFailedAt(Date.now())}};
  const refresh=()=>void load();reload.current=refresh;refresh();
  const channel=db.channel(`new-order-alerts-${tenantId}`).on('postgres_changes',{event:'*',schema:'public',table:'orders',filter:`tenant_id=eq.${tenantId}`},refresh).subscribe((status:string)=>{if(alive)setRealtimeStatus(status)});
  const poll=window.setInterval(refresh,3000);const onVisible=()=>{if(document.visibilityState==='visible')refresh()};
  const sync=typeof BroadcastChannel!=='undefined'?new BroadcastChannel(`koefteman-orders-${tenantId}`):null;if(sync)sync.onmessage=refresh;
  document.addEventListener('visibilitychange',onVisible);window.addEventListener('focus',refresh);
  return()=>{alive=false;reload.current=()=>{};window.clearInterval(poll);document.removeEventListener('visibilitychange',onVisible);window.removeEventListener('focus',refresh);sync?.close();void db.removeChannel(channel);setOrders([]);setRealtimeStatus(null);setLastPollOkAt(null);setLastPollFailedAt(null)}},[db,tenantId,active,watchNewOrders,watchDeliveries]);
 // Settings come from the tenant (and this device's override); nothing rings before they settle, and defaults keep the alert working if loading fails.
 useEffect(()=>{if(!active)return;let alive=true;const load=()=>loadAlertSettings(db,tenantId).then(s=>{if(alive){setSettings(s.effective);setSettingsError('')}}).catch((e:Error)=>{if(alive){setSettings(s=>s??DEFAULT_ALERT_SETTINGS);setSettingsError(e.message)}});void load();const t=window.setInterval(load,60000);return()=>{alive=false;window.clearInterval(t)}},[db,tenantId,active]);
 const alertable=useMemo(()=>active&&watchNewOrders?alertableOrderIds(orders,settings):[],[active,watchNewOrders,orders,settings]);
 const unseenDeliveries=useMemo(()=>active&&watchDeliveries&&settings?orders.filter(isUnseenDelivery):[],[active,watchDeliveries,orders,settings]);
 const ringing=useMemo(()=>ringingIds(alertable,unseenDeliveries.map(o=>o.id)),[alertable,unseenDeliveries]);const ringKey=ringing.join(',');
 const pendingOrders=useMemo(()=>orders.filter(o=>alertable.includes(o.id)),[orders,alertable]);
 // Every actionable new order (not only those this device rings for), for Usta's chat; loaded once the list has loaded.
 const newOrders=useMemo(()=>active&&watchNewOrders?orders.filter(isActionableNewOrder):[],[active,watchNewOrders,orders]);
 const newOrdersLoaded=active&&watchNewOrders&&lastPollOkAt!==null;
 useEffect(()=>{if(!active||!settings)return;const tick=()=>{const r=nextAlertStep(step.current,{pending:ringing,soundEnabled:settings.soundEnabled,intervalMs:settings.repeatIntervalSeconds*1000,now:Date.now()});step.current=r.step;if(r.play)playAlert(settings.volumePercent);setAudioReady(soundReady())};tick();const t=window.setInterval(tick,1000);return()=>window.clearInterval(t)},[active,ringKey,settings]);
 // Audio can lock again at any time (an iPad home-screen app after the background); the hint then reappears, and any tap re-arms it.
 useEffect(()=>onSoundChange(()=>setAudioReady(soundReady())),[]);
 const soundOn=!!settings?.soundEnabled;useEffect(()=>active&&soundOn?watchSoundLifecycle():undefined,[active,soundOn]);
 useEffect(()=>{const count=alertable.length;const plain=alertTitle(baseTitle.current,count);document.title=plain;if(!blinkTitle||count===0)return;
  let timer:number|undefined;let lit=false;
  const stop=()=>{if(timer!==undefined)window.clearInterval(timer);timer=undefined;lit=false;document.title=plain};
  const blink=()=>{lit=!lit;document.title=lit?flashTitle(baseTitle.current,count):plain};
  const sync=()=>{if(document.visibilityState==='visible'&&document.hasFocus()){stop();return}if(timer===undefined){blink();timer=window.setInterval(blink,TITLE_BLINK_MS)}};
  sync();document.addEventListener('visibilitychange',sync);window.addEventListener('focus',sync);window.addEventListener('blur',sync);
  return()=>{document.removeEventListener('visibilitychange',sync);window.removeEventListener('focus',sync);window.removeEventListener('blur',sync);stop()}},[alertable.length,blinkTitle]);
 useEffect(()=>()=>{document.title=baseTitle.current},[]);
 // Keep the screen on while the alert is mounted; browsers drop the lock when the tab is hidden, so re-acquire on return.
 useEffect(()=>{if(!active)return;if(!('wakeLock' in navigator)){setWake('unsupported');return}let alive=true;let sentinel:WakeLockSentinel|null=null;const acquire=async()=>{if(!alive||document.visibilityState!=='visible'||(sentinel&&!sentinel.released))return;try{const s=await navigator.wakeLock.request('screen');if(!alive){void s.release();return}sentinel=s;setWake('active');s.addEventListener('release',()=>{if(alive)setWake('inactive')})}catch{if(alive)setWake('inactive')}};void acquire();const onVisible=()=>void acquire();document.addEventListener('visibilitychange',onVisible);return()=>{alive=false;document.removeEventListener('visibilitychange',onVisible);void sentinel?.release()}},[active,wakeAttempt]);
 async function enableSound(){setAudioReady(await unlockSound((settings??DEFAULT_ALERT_SETTINGS).volumePercent));setWakeAttempt(n=>n+1)}
 function keepScreenOn(){setWakeAttempt(n=>n+1)}
 // Same accept as "Bestellung annehmen" on the orders board.
 async function accept(id:string){if(!active||!watchNewOrders||!tenantId)return;setAccepting(id);setAcceptError('');
  try{const r=await acceptOrder(db,tenantId,id);
   if(r.error){setAcceptError(`Die Bestellung konnte nicht angenommen werden: ${r.error.message}`);return}
   loadSeq.current++;setOrders(os=>os.filter(o=>o.id!==id));reload.current()}catch(e){setAcceptError(`Die Bestellung konnte nicht angenommen werden: ${e instanceof Error?e.message:'Netzwerkfehler'}`)}finally{setAccepting(null)}}
 const health=useConnectionHealth(realtimeStatus,lastPollOkAt,lastPollFailedAt,startedAt);
 return{active,settings,settingsError,alertable,pendingOrders,newOrders,newOrdersLoaded,unseenDeliveries,audioReady,soundAvailable:soundSupported(),wake,health,accepting,acceptError,enableSound,keepScreenOn,accept};
}

// `since` restarts the "connecting" grace period, e.g. when the alert starts watching after login.
export function useConnectionHealth(realtimeStatus:string|null,lastPollOkAt:number|null,lastPollFailedAt:number|null,since?:number){
 const[mounted]=useState(Date.now);const mountedAt=since??mounted;const[now,setNow]=useState(Date.now);useEffect(()=>{const t=window.setInterval(()=>setNow(Date.now()),1000);return()=>window.clearInterval(t)},[]);
 return{health:connectionHealth({realtimeStatus,lastPollOkAt,lastPollFailedAt,mountedAt,now}),ageSeconds:lastPollOkAt===null?null:Math.max(0,Math.round((now-lastPollOkAt)/1000))};
}

export function ConnectionIndicator({health}:{health:ReturnType<typeof useConnectionHealth>}){
 const label=health.health==='connecting'?'Verbinde …':health.health==='live'?'Live':health.health==='polling'?'Live (Abfrage)':'Keine Verbindung';
 const title=health.health==='connecting'?'Die Liste wird geladen.':health.health==='live'?'Echtzeit verbunden, Daten aktuell.':health.health==='polling'?'Echtzeit nicht verbunden; die Liste wird alle 3 Sekunden abgefragt.':'Die letzte Aktualisierung ist fehlgeschlagen oder liegt über 10 Sekunden zurück.';
 return <span className={`live-indicator ${health.health}`} role="status" title={title}><i/>{label}</span>;
}

export function StaleConnectionWarning({health}:{health:ReturnType<typeof useConnectionHealth>}){
 if(health.health!=='stale')return null;
 return <div className="error-banner" role="alert"><strong>Keine Verbindung.</strong> Die letzte Aktualisierung ist fehlgeschlagen oder liegt über 10 Sekunden zurück. {health.ageSeconds===null?'Die Bestellungen konnten noch nicht geladen werden.':`Letzte erfolgreiche Aktualisierung vor ${health.ageSeconds} s.`} Neue Bestellungen erscheinen eventuell nicht. Bitte Internetverbindung prüfen.</div>;
}

// The alarm in the header bar (UX v2): one red chip for everything that rings, with the combined text ("2 neue
// Bestellungen · 1 Lieferung abholbereit"; on phones only the count) and one panel listing the new orders (with
// "Annehmen") and the ready deliveries. A narrow header (AppShell: app-topbar-compact) shows only the count, like phones;
// the full text stays the accessible name and the tooltip. Small chips for sound and screen setup stay beside it,
// because the browser plays the alarm only after a tap; "Ton aktivieren" is an icon button (v2: no text pill), named
// and explained by its label and tooltip. It never pushes the page down; the sound loop above is unchanged.
// Without onOpenOrders/onOpenDelivery (the kitchen host has no such pages) the panel offers no way there.
export function NewOrderAlertBar({alerts,view,showPrices,onOpenOrders,onOpenDelivery}:{alerts:NewOrderAlerts;view:string;showPrices:boolean;onOpenOrders?:()=>void;onOpenDelivery?:()=>void}){
 const{active,settings,pendingOrders,unseenDeliveries,audioReady,soundAvailable,wake,health,accepting,acceptError,enableSound,keepScreenOn,accept}=alerts;
 if(!active)return null;
 const chrome=alertChrome(view);const needsTap=!!settings?.soundEnabled&&soundAvailable&&!audioReady;const more=pendingOrders.length-BANNER_ORDERS;
 const hints=chrome.setupHints?[settings?.soundEnabled&&!soundAvailable&&'Dieser Browser kann keinen Ton abspielen. Neue Bestellungen werden nur angezeigt.',
  settings?.soundEnabled===false&&'Der Ton für neue Bestellungen ist ausgeschaltet (Einstellungen → Alarm für neue Bestellungen).',
  wake==='unsupported'&&'Dieses Gerät kann den Bildschirm nicht automatisch anlassen. Bitte die automatische Bildschirmsperre in den Geräteeinstellungen ausschalten.'].filter((h):h is string=>!!h):[];
 const keepOn=chrome.setupHints&&wake==='inactive'&&!needsTap;const stale=chrome.connectionWarning&&health.health==='stale';
 if(!pendingOrders.length&&!unseenDeliveries.length&&!needsTap&&!hints.length&&!keepOn&&!stale)return null;
 const chip=alarmChipText(pendingOrders.length,unseenDeliveries.length);
 return <div className="topbar-alerts">
  {(pendingOrders.length>0||unseenDeliveries.length>0)&&<div role="alert"><TopbarPopover chipClassName="alarm-pill" caret={false} panelLabel="Alarm" title={chip.label}
   label={<><Icon name="alarm" size={14}/><span className="chip-long">{chip.label}</span><span className="chip-short" aria-hidden="true">{chip.short}</span></>}>{close=>
   <div className="alarm-panel">
    {pendingOrders.length>0&&<section className="alarm-section" aria-label="Neue Bestellungen"><strong className="alarm-section-title">{pendingOrders.length===1?'Neue Bestellung':`${pendingOrders.length} neue Bestellungen`}</strong>
     <span className="alarm-panel-hint">Der Alarm läuft, bis {pendingOrders.length===1?'die Bestellung':'alle Bestellungen'} angenommen {pendingOrders.length===1?'ist':'sind'}.</span>
     <ul className="new-order-alert-list">{pendingOrders.slice(0,BANNER_ORDERS).map(o=><li key={o.id}><div><strong>Nr. {o.order_number} · {o.order_type==='delivery'?'Lieferung':'Abholung'}{showPrices?` · ${money(o.total_cents)}`:''}</strong><span>{clock(o.created_at)} Uhr{o.customer_name?` · ${o.customer_name}`:''} · {o.payment_method==='cash'?'Barzahlung':'online bezahlt'}</span></div><button type="button" disabled={accepting!==null} onClick={()=>void accept(o.id)}>{accepting===o.id?'Bitte warten …':'Annehmen'}</button></li>)}</ul>
     {more>0&&<span className="alarm-panel-hint">und {more} weitere{onOpenOrders?' unter „Bestellungen“':''}.</span>}{acceptError&&<p className="new-order-alert-error">{acceptError}</p>}
     {chrome.ordersLink&&onOpenOrders&&<button type="button" className="secondary" onClick={()=>{close();onOpenOrders()}}>Zu den Bestellungen</button>}</section>}
    {unseenDeliveries.length>0&&<section className="alarm-section" aria-label="Lieferungen abholbereit"><strong className="alarm-section-title">{unseenDeliveries.length===1?'Lieferung abholbereit':`${unseenDeliveries.length} Lieferungen abholbereit`}</strong>
     <span className="alarm-panel-hint">Der Alarm läuft, bis unter „Lieferung“ auf {unseenDeliveries.length===1?'der Karte':'jeder Karte'} „Gesehen“ getippt ist.</span>
     <ul className="new-order-alert-list">{unseenDeliveries.slice(0,BANNER_ORDERS).map(o=><li key={o.id}><div><strong>Nr. {o.order_number}{showPrices?` · ${money(o.total_cents)}`:''}</strong><span>{o.customer_name??''}{o.delivery_address?.address_line1?` · ${o.delivery_address.address_line1}`:''}</span></div></li>)}</ul>
     {chrome.deliveryLink&&onOpenDelivery&&<button type="button" className="secondary" onClick={()=>{close();onOpenDelivery()}}>Zur Lieferung</button>}</section>}
   </div>}</TopbarPopover></div>}
  {needsTap&&<button type="button" className="topbar-chip sound-chip" aria-label="Ton aktivieren" title="Ton aktivieren: Der Browser spielt Töne erst nach einem Tippen ab, nach jedem Neuladen und in der Home-Bildschirm-App auch nach jeder Rückkehr in die App." onClick={()=>void enableSound()}><Icon name="soundOff" size={14}/></button>}
  {keepOn&&<button type="button" className="topbar-chip" title="Der Bildschirm kann sich automatisch sperren." onClick={keepScreenOn}>Bildschirm anlassen</button>}
  {hints.length>0&&<TopbarPopover chipClassName="hint-chip" panelLabel="Hinweise" label={<span>{hints.length===1?'1 Hinweis':`${hints.length} Hinweise`}</span>}><ul className="topbar-hints">{hints.map(h=><li key={h}>{h}</li>)}</ul></TopbarPopover>}
  {stale&&<StaleConnectionWarning health={health}/>}
 </div>;
}

// The big banner for new orders on the kitchen host (KitchenApp.tsx): on top of every tab, high contrast, as long as an
// order this device alarms for (pendingOrders: the same list and settings as the sound) is neither accepted nor tapped
// away here. Several orders stack (newest first, the rest as "und … weitere") under one count. Tapping an order opens it
// under Bestellungen and, like "Ausblenden", hides the banner with every order on it (Bestellungen lists them all, and the
// banner would cover the opened order's "Annehmen"); a later new order shows it again. Both only on this device and
// without touching the order. The sound is not affected: it rings until the order is accepted.
export function NewOrderOverlay({alerts,onOpenOrder}:{alerts:NewOrderAlerts;onOpenOrder:(orderId:string)=>void}){
 const{active,settings,pendingOrders}=alerts;
 const[dismissed,setDismissed]=useState<ReadonlySet<string>>(()=>new Set());
 const pendingIds=useMemo(()=>pendingOrders.map(o=>o.id),[pendingOrders]);const pendingKey=pendingIds.join(',');
 useEffect(()=>{setDismissed(d=>pruneDismissed(d,pendingIds))},[pendingKey]);
 const shown=useMemo(()=>{const byId=new Map(pendingOrders.map(o=>[o.id,o]));return overlayOrderIds(pendingIds,dismissed).map(id=>byId.get(id)!)},[pendingOrders,pendingIds,dismissed]);
 if(!active||!shown.length)return null;
 const dismiss=(ids:string[])=>setDismissed(d=>new Set([...d,...ids]));
 const title=shown.length===1?'Neue Bestellung':`${shown.length} neue Bestellungen`;const more=shown.length-OVERLAY_ORDERS;
 return <section className="new-order-overlay" role="alert" aria-label={title}>
  <div className="new-order-overlay-head"><Icon name="alarm" size={28}/><strong>{title}</strong></div>
  <ul className="new-order-overlay-list">{shown.slice(0,OVERLAY_ORDERS).map(o=><li key={o.id}>
   <button type="button" className="new-order-overlay-order" onClick={()=>{dismiss(shown.map(x=>x.id));onOpenOrder(o.id)}}>
    <span className="new-order-overlay-number">Nr. {o.order_number}</span>
    <span className="new-order-overlay-type">{o.order_type==='delivery'?'Lieferung':'Abholung'}</span>
    <span className="new-order-overlay-meta">{clock(o.created_at)} Uhr{o.customer_name?` · ${o.customer_name}`:''}</span>
    <span className="new-order-overlay-open">Öffnen<Icon name="chevron" size={20}/></span>
   </button></li>)}</ul>
  {more>0&&<p className="new-order-overlay-more">und {more} weitere unter „Bestellungen“</p>}
  <div className="new-order-overlay-foot">
   {settings?.soundEnabled&&<span>Der Ton läuft weiter, bis {shown.length===1?'die Bestellung':'jede Bestellung'} angenommen ist.</span>}
   <button type="button" className="new-order-overlay-dismiss" onClick={()=>dismiss(shown.map(o=>o.id))}>Ausblenden</button>
  </div>
 </section>;
}
