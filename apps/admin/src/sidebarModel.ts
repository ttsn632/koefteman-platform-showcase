// Collapsed/expanded sidebar choice, remembered per browser. Storage can be missing or throw (private mode,
// blocked site data), so every access is guarded and the layout still works without it.
import type { Role, View } from './roleModel';
import { KITCHEN_TABS } from './kitchenHostModel';
export const sidebarCollapsedKey='koefteman-admin-sidebar-collapsed';
type ReadStorage=Pick<Storage,'getItem'>;type WriteStorage=Pick<Storage,'setItem'>;

// Without a saved choice the sidebar starts expanded.
export function initialSidebarCollapsed(storage:ReadStorage|null|undefined):boolean{
 try{return storage?.getItem(sidebarCollapsedKey)==='1'}catch{return false}
}

export function saveSidebarCollapsed(storage:WriteStorage|null|undefined,collapsed:boolean){
 try{storage?.setItem(sidebarCollapsedKey,collapsed?'1':'0')}catch{}
}

// Kitchen and Theke need the full width (an iPad in landscape): there the sidebar is collapsed unless it was
// opened on this visit of the board. Everywhere else (also the pages of the platform area) the saved choice applies.
export function sidebarCollapsedFor(view:string,saved:boolean,openedHere:boolean){
 return view==='kitchen'||view==='theke'?!openedHere:saved;
}

// Sidebar groups (admin redesign, stage 1): the day's work first, without a visible heading ("Betrieb": Übersicht,
// Chef-Chat, Bestellungen, Theke, Kiosk, TV-Speisekarte, Küche, Arbeitszeiten, Lieferung, Sortiment, Zutaten), then "Büro" (Belege, Personal, Temperaturen,
// Rechtstexte), "Wachstum" (Aktionen & Coupons, Statistiken, Kunden, Newsletter, Treueprogramm, Empfehlungen,
// Upselling, Banner, Werbemittel, the Kundendisplay's flyers, Prüfliste), the system (System: Agenten,
// integrations, notifications, team, settings) and the person's own things (Persönlich: Mein Personalbogen, only with a
// linked record). A role sees only the views it may open, and an empty group is left out. On phones the same groups
// open as a drawer from the menu button. The platform console is not part of a business: it has its own area with its
// own sidebar under /plattform (PlatformShell.tsx).
export const NAV_GROUPS:readonly {label:string;views:readonly View[]}[]=[
  {label:'Betrieb',views:['overview','chef','orders','theke','kiosks','menuBoards','kitchen','timeClock','delivery','products','ingredients']},
  {label:'Büro',views:['mail','documents','staff','haccp','legal']},
 {label:'Wachstum',views:['promotions','statistics','customers','newsletter','loyalty','referrals','upselling','banners','adAssets','flyers','fraud']},
 {label:'System',views:['agents','integrations','notifications','team','settings']},
 {label:'Persönlich',views:['myStaffForm']},
];
// The first group carries no visible heading in the sidebar (its name stays the group's accessible name).
export const UNTITLED_NAV_GROUP='Betrieb';
export function navGroups(allowed:readonly View[]){
 return NAV_GROUPS.map(g=>({label:g.label,views:g.views.filter(v=>allowed.includes(v))})).filter(g=>g.views.length>0);
}
// The kitchen role (the kitchen tablet) has no sidebar: its pages stand as big tabs in a bar at the top (AppShell with
// tabs), so the boards get the full width and every page is one tap (also with gloves). Every other role keeps the sidebar.
export type NavLayout='sidebar'|'tabs';
export function navLayoutFor(role:Role|null|undefined):NavLayout{return role==='kitchen'?'tabs':'sidebar'}
// The tabs of that bar: the kitchen host's tabs in its order and with its labels (Übersicht, Bestellungen, Theke, Küche,
// Temperaturen, Stempeluhr; kitchenHostModel.ts), as far as the role may open them, then any other view it may open
// (Mein Personalbogen with a linked record) in the sidebar's order without a label of its own.
export function navTabs(allowed:readonly View[]):{view:View;label?:string}[]{
 const host=KITCHEN_TABS.filter(t=>allowed.includes(t.view)).map(t=>({view:t.view as View,label:t.label}));
 const rest=navGroups(allowed).flatMap(g=>g.views).filter(v=>!host.some(t=>t.view===v)).map(view=>({view}));
 return [...host,...rest];
}
// The group of a view ("Büro" for Belege), e.g. for the platform area's breadcrumb and the palette's page list.
export function navGroupOf(view:View){
 return NAV_GROUPS.find(g=>g.views.includes(view))?.label??'';
}

// Page width (UX v2): standard pages are at most --page-max (1120 px) wide and centred; the work surfaces with tables
// or boards (Bestellungen, Theke, Küche, Sortiment, Belege) use the full width.
export const FULL_WIDTH_VIEWS:readonly View[]=['orders','theke','kitchen','products','documents'];
export function isFullWidth(view:View){return FULL_WIDTH_VIEWS.includes(view)}

// Nav badges (UX v2) come in three kinds: alarm (red, something rings: new orders, ready deliveries), agent (indigo,
// suggestions or approvals of the agent) and neutral (outlined, something waits without an alarm). A count of 0 is
// not shown.
export type NavBadgeKind='alarm'|'agent'|'neutral';
export type NavBadge={count:number;kind:NavBadgeKind};
// The kind follows the view: Bestellungen and Lieferung ring, Prüfliste and Belege wait, Sortiment (suggestions) and
// Agenten (approvals) belong to the agent, which is not active yet, so those counts stay 0 and hidden.
export const NAV_BADGE_KINDS:Partial<Record<View,NavBadgeKind>>={orders:'alarm',delivery:'alarm',fraud:'neutral',documents:'neutral',products:'agent',agents:'agent'};
export function navBadge(view:View,count:number|undefined):NavBadge|undefined{
 return count&&count>0?{count,kind:NAV_BADGE_KINDS[view]??'neutral'}:undefined;
}

// How the sidebar shows. On a wide screen the saved choice applies (kitchen and Theke start as an icon rail, see
// sidebarCollapsedFor). Narrower screens (an iPad) always keep the icon rail so the boards get the width; opening it
// lays the full sidebar over the page until a view is chosen.
export type SidebarMode='expanded'|'rail'|'overlay';
export function sidebarMode(view:string,saved:boolean,openedHere:boolean,wide:boolean):SidebarMode{
 if(!wide)return openedHere?'overlay':'rail';
 return sidebarCollapsedFor(view,saved,openedHere)?'rail':'expanded';
}

// Initials on the user button in the sidebar foot, from the sign-in e-mail ("deniz.kaya@…" → "DK", "info@…" → "IN").
export function userInitials(email:string|null|undefined){
 const parts=(email??'').split('@')[0].split(/[^\p{L}\p{N}]+/u).filter(Boolean);
 if(!parts.length)return'·';
 const letters=parts.length>1?parts[0][0]+parts[1][0]:parts[0].slice(0,2);
 return letters.toLocaleUpperCase('de-DE');
}
