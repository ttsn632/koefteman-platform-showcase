import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { initialRecovery, supabase } from './main';
import Assortment, { assortmentTabKey } from './Assortment';
import Operations from './Operations';
import Counter from './Counter';
import Home from './Home';
import OrderAcceptance from './OrderAcceptance';
import KitchenAlertSettings from './KitchenAlertSettings';
import NotificationsPage from './NotificationsPage';
import TeamSettings from './TeamSettings';
import LegalSettings from './LegalSettings';
import { loadLegalSettings, type LegalSettings as LegalState } from './legalSettingsApi';
import InvitationAccept from './InvitationAccept';
import { ForgotPasswordForm, PasswordRecoveryPage } from './PasswordRecovery';
import { canAcceptOrders, canMarkDeliverySeen, inviteTokenFromHash, isManager, isReadOnlyRole, isRole, isView, startViewForRole, viewsForRole, type Role, type View } from './roleModel';
import { NewOrderAlertBar, useNewOrderAlerts } from './useNewOrderAlerts';
import AdminShell, { useSidebarCollapsed } from './AdminShell';
import { useKitchenAgent } from './useKitchenAgent';
import { DemoModeBanner, DemoModeChip, useDemoMode } from './useDemoMode';
import { clearKitchenChats } from './kitchenAgentModel';
import { clearThekeCatalogs } from './thekeCatalog';
import type { OrdersFilter } from './agentAnswer';
import { paletteSource } from './commandSearch';
import { sidebarMode } from './sidebarModel';
import { densityFor } from './themeModel';
import { WIDE_QUERY, useMediaQuery } from './ui/useMediaQuery';
import EmptyState from './ui/EmptyState';
import { showsPrices } from './orderDisplay';
import Integrations, { type IntegrationKey } from './Integrations';
import type { HelloCashState } from './helloCashModel';
import type { SumUpState } from './SumUpSettings';
import LoyaltySettings from './LoyaltySettings';
import AgentsPage from './AgentsPage';
import AuditTimeline from './AuditTimeline';
import UpsellSettings from './UpsellSettings';
import PromotionSettings from './PromotionSettings';
import ReferralSettings from './ReferralSettings';
import MarketingStats from './MarketingStats';
import MenuCatalog from './MenuCatalog';
import AdAssets from './AdAssets';
import CustomerDisplayFlyers from './CustomerDisplayFlyers';
import KioskSettings from './KioskSettings';
import MenuBoardSettings from './MenuBoardSettings';
import Ingredients from './Ingredients';
import HaccpPage from './Haccp';
import TimeClockPage from './TimeClock';
import StaffPage from './StaffPage';
import MyStaffForm from './MyStaffForm';
import { formOpen, loadOwnStaffStatus, type OwnStaffStatus } from './staffUiModel';
import FraudReview from './FraudReview';
import Customers from './Customers';
import NewsletterSettings from './NewsletterSettings';
import SettingsPage from './SettingsPage';
import Documents from './Documents';
import { lexwareCardStatus } from './documentsModel';
import { useTenantLogo } from './useTenantLogo';
import { useTenantIcon } from './useTenantIcon';
import { AUTH_TEXTS, isAuthRateLimited } from '@koefteman/database/auth-errors';
import PlatformConsole from './PlatformConsole';
import ChefChat from './ChefChat';
import UstaMail from './UstaMail';
import { BriefingCard, BriefingMessage } from './OwnerBriefing';
import { useOwnerBriefing } from './useOwnerBriefing';
import { CHEF_VIEW } from './ownerBriefingModel';
import PlatformShell from './PlatformShell';
import { readAdminLink } from './ustaAppModel';
import { NOT_LISTED, PLATFORM_PATH, isPlatformPath, loadPlatformStatus, platformAccess, platformPathOf, platformPoster, platformViewOf, type PlatformStatus, type PlatformView } from './platformModel';
const platformPost = platformPoster(() => (supabase as any)?.auth);
// A link from the app "Usta" (docs/USTA_APP.md, "ansehen"): /?ansicht=<view>[&bestellung=<order id>][&betrieb=<tenant id>],
// or from the Chef-Briefing e-mail (?ansicht=haccp, docs/CHEF_BRIEFING.md); it wins over the saved page and the chosen start page.
// opens that page (and order) once, in that business when the person belongs to it; the parameters leave the address
// bar. A page the role does not have falls back like a saved one.
// Read once, at the first render (not at import), and only in a browser.
let linkRead=false;let linkValue:{view:View|null;order:string|null}|null=null;
const linked=()=>{if(linkRead)return linkValue;linkRead=true;if(typeof window==='undefined')return null;linkValue=readAdminLink(window,tenantKey);return linkValue};
const initialView=():View=>{const link=linked();if(link?.view)return link.view;try{const saved=localStorage.getItem('koefteman-admin-view');return isView(saved)?saved:'overview'}catch{return'overview'}};type Membership={tenantId:string;name:string};const tenantKey='koefteman-admin-tenant';const savedTenant=()=>{try{return localStorage.getItem(tenantKey)}catch{return null}};
// Invitation link (#invite=<token>): the token moves from the address bar into this tab's session storage, so it
// is neither bookmarked nor shared by accident, and survives the sign-in on the invitation page.
const inviteKey='koefteman-admin-invite';
const takeInviteToken=()=>{const fromHash=inviteTokenFromHash(location.hash);if(fromHash){history.replaceState({},'',location.pathname+location.search);try{sessionStorage.setItem(inviteKey,fromHash)}catch{}return fromHash}try{return inviteTokenFromHash('invite='+(sessionStorage.getItem(inviteKey)??''))}catch{return null}};
const clearInviteToken=()=>{try{sessionStorage.removeItem(inviteKey)}catch{}};
function formatAuthError(error:unknown){if(!error||typeof error!=='object')return String(error??'Unbekannter Auth-Fehler');const v=error as any;if(isAuthRateLimited(v))return AUTH_TEXTS.rateLimited;return[v.message||'Auth-Fehler',v.code?`code=${v.code}`:'',v.status?`status=${v.status}`:''].filter(Boolean).join(' | ')}
export default function App(){const[email,setEmail]=useState('');const[password,setPassword]=useState('');const[authMode,setAuthMode]=useState<'login'|'forgot'>('login');const[authLoading,setAuthLoading]=useState(false);const[message,setMessage]=useState('');const[userEmail,setUserEmail]=useState<string|null>(null);const[tenantId,setTenantId]=useState<string|null>(null);const[tenantName,setTenantName]=useState('Restaurant');const[view,setView]=useState<View>(initialView);const[sidebarCollapsed,setSidebarCollapsed]=useSidebarCollapsed();const[sidebarOpenedHere,setSidebarOpenedHere]=useState(false);const wide=useMediaQuery(WIDE_QUERY);const[tenantError,setTenantError]=useState('');const db=supabase as any;const tenantLogo=useTenantLogo(db,tenantId);const tenantIcon=useTenantIcon(db,tenantId);const[integration,setIntegration]=useState<IntegrationKey|null>(null);const[paypalStatus,setPaypalStatus]=useState('Nicht verbunden');const[hellocashState,setHellocashState]=useState<HelloCashState|null>(null);const[sumupState,setSumupState]=useState<SumUpState|null>(null);const[stripeStatus,setStripeStatus]=useState('Nicht verbunden');const[lexwareStatus,setLexwareStatus]=useState('Nicht verbunden');const[role,setRole]=useState<Role|null>(null);const[tenantActive,setTenantActive]=useState(true);const[paypalReturn,setPaypalReturn]=useState(false);const[memberships,setMemberships]=useState<Membership[]>([]);const[inviteToken,setInviteToken]=useState<string|null>(takeInviteToken);const[legal,setLegal]=useState<LegalState|null>(null);const[focusOrder,setFocusOrder]=useState<{id:string}|null>(()=>{const order=linked()?.order;return order?{id:order}:null});const openOrder=(id:string)=>{setFocusOrder({id});setView('orders')};const[focusFilter,setFocusFilter]=useState<{filter:OrdersFilter}|null>(null);const openOrders=(filter:OrdersFilter)=>{setFocusFilter({filter});setView('orders')};const[recovery,setRecovery]=useState(initialRecovery);const[platform,setPlatform]=useState<PlatformStatus>(NOT_LISTED);const[platformChecked,setPlatformChecked]=useState(false);
// The platform area (/plattform, docs/PLATTFORM_KONSOLE.md) is not part of a business: while it is open nothing of a
// business loads (no membership, role, logo, alarms, agent or live orders), so businessEmail stays null there.
const[inPlatformArea,setInPlatformArea]=useState(()=>isPlatformPath(location.pathname));const[platformView,setPlatformView]=useState<PlatformView>(()=>platformViewOf(location.pathname));
// While the recovery page (/passwort-neu) is open its session only sets the new password: no tenant data, no alarms.
const signedInEmail=recovery?null:userEmail;
const businessEmail=inPlatformArea?null:signedInEmail;
// Mounted once for the logged-in member, so the alarm rings in every view until new orders are accepted and
// ready deliveries are marked "Gesehen".
const alerts=useNewOrderAlerts({db,tenantId,enabled:!!businessEmail,watchNewOrders:canAcceptOrders(role),watchDeliveries:canMarkDeliverySeen(role)});
// The Vorführ-Modus (docs/VORFUEHRMODUS.md): its strip above every page while it is on (a seller's always), its switch in
// Einstellungen. The masking itself is the database's.
const demo=useDemoMode(db,businessEmail?tenantId:null);
// The signed-in person's own Personalbogen (docs/PERSONALBOGEN.md, POST /api/staff/mine-status): only an account with a
// linked record gets "Mein Personalbogen" (never the shared counter tablet kasse@, which has none); while it is still to
// be filled in, the person lands there. The app keeps only the status: the values are loaded (and the view logged) by
// MyStaffForm when the page is opened.
const[ownStaff,setOwnStaff]=useState<OwnStaffStatus|null>(null);
const ownForm=ownStaff?{linked:true,open:formOpen(ownStaff.status)}:null;
useEffect(()=>{setOwnStaff(null);if(!businessEmail||!tenantId||!role)return;let live=true;void loadOwnStaffStatus(db,tenantId).then(own=>{if(!live)return;setOwnStaff(own);if(own&&formOpen(own.status))setView('myStaffForm')});return()=>{live=false}},[businessEmail,tenantId,role]);
// Usta in the agent panel (docs/KUECHEN_AGENT.md): live only where the Worker says so for this person and restaurant;
// new orders from the alarm above appear in its chat as cards.
const incomingOrders=useMemo(()=>({loaded:alerts.newOrdersLoaded,orders:alerts.newOrders}),[alerts.newOrdersLoaded,alerts.newOrders]);
// Each page has its own Usta chat (the page shown: the saved view, or the role's start page when it is not allowed). The
// Personalbogen pages have none (agentModel.ts NO_AGENT): nothing is sent from them.
const kitchenAgent=useKitchenAgent(db,tenantId,role,incomingOrders,viewsForRole(role,ownForm).includes(view)?view:startViewForRole(role,ownForm),demo.mode?.masked===true);
// The Chef-Briefing (docs/CHEF_BRIEFING.md): owners and admins only. "Startseite: Chef-Chat" opens the Chef-Chat once per
// load of the admin (not after a link from the e-mail, and not while the person's own Personalbogen is still open).
const ownerBriefing=useOwnerBriefing(db,businessEmail?tenantId:null,role);
const[startApplied,setStartApplied]=useState(!!linked()?.view);
useEffect(()=>{if(startApplied||!ownerBriefing.settings)return;setStartApplied(true);if(ownerBriefing.settings.startPage==='chef'&&!(ownStaff&&formOpen(ownStaff.status)))setView(CHEF_VIEW)},[ownerBriefing.settings,startApplied,ownStaff]);
// Platform admins (platform_admins) get the platform area and, in the business area, the way there in the user menu;
// its pages open only after the second factor (PlatformConsole). Independent of a membership: the console is above the
// businesses.
useEffect(()=>{setPlatformChecked(false);if(!supabase||!signedInEmail){setPlatform(NOT_LISTED);return}let live=true;void loadPlatformStatus(db).then(s=>{if(live){setPlatform(s);setPlatformChecked(true)}});return()=>{live=false}},[signedInEmail]);
// Back and forward between the pages of the platform area (and out of it).
useEffect(()=>{const onPop=()=>{setInPlatformArea(isPlatformPath(location.pathname));setPlatformView(platformViewOf(location.pathname))};addEventListener('popstate',onPop);return()=>removeEventListener('popstate',onPop)},[]);
// Not a platform admin: /plattform is refused and the business area opens instead, without any platform UI.
const platformGate=platformAccess(platform,platformChecked);
useEffect(()=>{if(inPlatformArea&&signedInEmail&&platformGate==='refused'){history.replaceState({},'','/');setInPlatformArea(false)}},[inPlatformArea,signedInEmail,platformGate]);
useEffect(()=>setSidebarOpenedHere(false),[platformView]);
useEffect(()=>{try{localStorage.setItem('koefteman-admin-view',view)}catch{}setSidebarOpenedHere(false);if(view!=='orders'){setFocusOrder(null);setFocusFilter(null)}if(view!=='integrations')setIntegration(null)},[view]);useEffect(()=>{if(!supabase)return;supabase.auth.getUser().then(({data})=>setUserEmail(data.user?.email??null));const{data:l}=supabase.auth.onAuthStateChange((_e,s)=>setUserEmail(s?.user?.email??null));return()=>l.subscription.unsubscribe()},[]);useEffect(()=>{async function load(){if(!supabase||!businessEmail)return;const user=(await supabase.auth.getUser()).data.user;if(!user)return;const{data:rows,error}=await db.from('tenant_users').select('tenant_id').eq('user_id',user.id).order('created_at').order('tenant_id');if(error){setTenantError(error.message);return}const ids:string[]=(rows??[]).map((m:{tenant_id:string})=>m.tenant_id);if(!ids.length){setTenantError('Dein Benutzer ist noch keinem Restaurant zugeordnet. Öffne den Link aus deiner Einladungs-E-Mail (in diesem Browser, angemeldet) und tippe auf „Einladung annehmen“.');return}const saved=savedTenant();const data={tenant_id:saved&&ids.includes(saved)?saved:ids[0]};if(ids.length>1){const t=await db.from('tenants').select('id,name').in('id',ids);const names=new Map<string,string>((t.data??[]).map((x:{id:string;name:string})=>[x.id,x.name]));setMemberships(ids.map(id=>({tenantId:id,name:names.get(id)||'Restaurant'})))}setTenantId(data.tenant_id);const access=await db.rpc('get_tenant_access_v1',{p_tenant_id:data.tenant_id});const accessRole=isRole(access.data?.role)?access.data.role:null;setRole(accessRole);setTenantActive(access.data?.tenantActive!==false);const r=await db.from('tenants').select('name').eq('id',data.tenant_id).maybeSingle();if(r.data)setTenantName(r.data.name||'Restaurant');
if(isManager(accessRole))void loadLegalSettings(db,data.tenant_id).then(setLegal).catch(()=>{});
const session=(await supabase.auth.getSession()).data.session;
if(session?.access_token&&isManager(accessRole)){
  try{
    const sr=await fetch('/api/stripe/status',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${session.access_token}`},body:JSON.stringify({tenantId:data.tenant_id,source:'admin_ui'})});
    const sp=await sr.json();
    if(sr.ok)setStripeStatus(sp.connected?'Verbunden':sp.status==='pending'?'Einrichtung ausstehend':'Nicht verbunden');
    const dr=await fetch('/api/documents/status',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${session.access_token}`},body:JSON.stringify({tenantId:data.tenant_id,source:'admin_ui'})});if(dr.ok)setLexwareStatus(lexwareCardStatus(await dr.json()));
    const hr=await fetch('/api/hellocash/status',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${session.access_token}`},body:JSON.stringify({tenantId:data.tenant_id,source:'admin_ui'})});if(hr.ok)setHellocashState(await hr.json());
    const sumupRes=await fetch('/api/sumup/status',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${session.access_token}`},body:JSON.stringify({tenantId:data.tenant_id,source:'admin_ui'})});if(sumupRes.ok)setSumupState(await sumupRes.json());
    const pr=await fetch('/api/paypal/status',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${session.access_token}`},body:JSON.stringify({tenantId:data.tenant_id,source:'admin_ui'})});const pp=await pr.json();if(pr.ok)setPaypalStatus(pp.connected?'Verbunden':pp.status==='pending'?'Einrichtung ausstehend':'Nicht verbunden');
    // Back from PayPal onboarding: ask before completing. The Worker binds only the merchant PayPal reports
    // for this tenant (tracking_id), never a merchant id from the URL.
    const params=new URLSearchParams(location.search);if(params.get('paypal')==='return'){setPaypalReturn(true);setIntegration('paypal');setView('integrations');history.replaceState({},'',location.pathname)}
  }catch{}
} }void load()},[businessEmail]);
async function auth(e:FormEvent){e.preventDefault();setAuthLoading(true);try{const{error}=await supabase!.auth.signInWithPassword({email:email.trim(),password});setMessage(error?formatAuthError(error):'Anmeldung erfolgreich.')}finally{setAuthLoading(false)}}
async function signOut(){clearKitchenChats();clearThekeCatalogs();await supabase?.auth.signOut();setUserEmail(null);setTenantId(null);setRole(null);setOwnStaff(null);setMemberships([]);setPlatform(NOT_LISTED)}function closeRecovery(){history.replaceState({},'','/');setRecovery(null)}function switchTenant(id:string){clearKitchenChats();try{localStorage.setItem(tenantKey,id)}catch{}location.reload()}
if(!supabase)return <main className="shell"><section className="card"><h1>Admin ist bereit.</h1></section></main>;if(recovery)return <PasswordRecoveryPage auth={supabase.auth} recovery={recovery} onDone={closeRecovery} onClose={closeRecovery}/>;if(inviteToken)return <InvitationAccept token={inviteToken} userEmail={userEmail} onAccepted={id=>{clearInviteToken();switchTenant(id)}} onClose={()=>{clearInviteToken();setInviteToken(null)}}/>;if(!userEmail)return <main className="shell"><section className="card auth-card"><span className="eyebrow">KÖFTEMAN PLATFORM</span>{authMode==='forgot'?<><h1>Passwort vergessen?</h1><ForgotPasswordForm auth={supabase.auth} initialEmail={email} backLabel="Zurück zur Anmeldung" onBack={()=>setAuthMode('login')}/></>:<><h1>Willkommen zurück.</h1><form onSubmit={auth}><label htmlFor="admin-auth-email">E-Mail</label><input id="admin-auth-email" type="email" autoComplete="email" required value={email} onChange={e=>setEmail(e.target.value)}/><label htmlFor="admin-auth-password">Passwort</label><input id="admin-auth-password" type="password" autoComplete="current-password" minLength={6} required value={password} onChange={e=>setPassword(e.target.value)}/><button disabled={authLoading}>{authLoading?'Bitte warten …':'Anmelden'}</button></form><button type="button" className="text-link" onClick={()=>{setAuthMode('forgot');setMessage('')}}>Passwort vergessen?</button><p>Zugang nur per Einladung: öffne den Link aus deiner Einladungs-E-Mail.</p>{message&&<small>{message}</small>}</>}</section></main>;
if(inPlatformArea){
 if(platformGate!=='console')return <main className="shell"><section className="card"><span className="eyebrow">Plattform</span><h1>Lädt …</h1></section></main>;
 const openPlatformView=(next:PlatformView)=>{if(next===platformView)return;history.pushState({},'',platformPathOf(next));setPlatformView(next)};
 const platformMode=sidebarMode(platformView,sidebarCollapsed,sidebarOpenedHere,wide);
 return <PlatformShell mode={platformMode} onToggleSidebar={open=>!wide?setSidebarOpenedHere(open):setSidebarCollapsed(!open)} current={platformView} onSelect={openPlatformView}
  userEmail={userEmail} onLeave={()=>location.assign('/')} onSignOut={signOut}>
  <PlatformConsole view={platformView} db={db} mfa={supabase.auth.mfa as any} post={platformPost} status={platform} onStatus={setPlatform}/>
 </PlatformShell>}
const allowed=viewsForRole(role,ownForm);const current:View=allowed.includes(view)?view:startViewForRole(role,ownForm);
const mode=sidebarMode(current,sidebarCollapsed,sidebarOpenedHere,wide);
// Opening the rail on kitchen/Theke or on an iPad lasts for this visit of the view; elsewhere the saved choice changes.
const toggleSidebar=(open:boolean)=>!wide||current==='kitchen'||current==='theke'?setSidebarOpenedHere(open):setSidebarCollapsed(!open);
const badges={orders:alerts.pendingOrders.length,delivery:alerts.unseenDeliveries.length};
return <AdminShell mode={mode} onToggleSidebar={toggleSidebar} allowed={allowed} current={current} onSelect={v=>{if(v==='integrations')setIntegration(null);setView(v)}} badges={badges} memberships={memberships} tenantId={tenantId} tenantName={tenantName} logoUrl={tenantLogo.src} onSwitchTenant={switchTenant} onSignOut={signOut} density={densityFor(current,role)} userEmail={userEmail} role={role}
 onOpenPlatform={platform.listed?()=>location.assign(PLATFORM_PATH):undefined}
 search={tenantId?paletteSource(db,tenantId,role,allowed):undefined} onOpenOrder={openOrder} onOpenOrders={openOrders}
 agentHistory={tenantId&&isManager(role)?<AuditTimeline db={db} tenantId={tenantId}/>:undefined}
 agentPinned={(current==='overview'||current===CHEF_VIEW)&&ownerBriefing.briefing?<BriefingMessage state={ownerBriefing.briefing} allowed={allowed} onOpen={setView}/>:undefined}
 agentSession={kitchenAgent} onOpenIntegration={k=>{setIntegration(k);setView('integrations')}}
 banner={tenantId&&<DemoModeBanner mode={demo.mode} seller={isReadOnlyRole(role)}/>}
 status={tenantId&&<OrderAcceptance tenantId={tenantId}/>}
 alerts={tenantId&&<><DemoModeChip mode={demo.mode} seller={isReadOnlyRole(role)}/><NewOrderAlertBar alerts={alerts} view={current} showPrices={showsPrices(role,current==='kitchen'?'kitchen':undefined)} onOpenOrders={()=>setView('orders')} onOpenDelivery={()=>setView('delivery')}/></>}>
{current===CHEF_VIEW&&tenantId&&<ChefChat briefing={ownerBriefing} allowed={allowed} onNavigate={setView} userEmail={userEmail}/>}
{current==='mail'&&tenantId&&<UstaMail db={db} tenantId={tenantId} role={role}/>}
{current==='products'&&tenantId&&<Assortment tenantId={tenantId} role={role}/>}
{current==='ingredients'&&tenantId&&<Ingredients db={db} tenantId={tenantId} role={role}/>}
{current==='staff'&&tenantId&&<StaffPage db={db} tenantId={tenantId} role={role}/>}
{current==='myStaffForm'&&tenantId&&<MyStaffForm db={db} tenantId={tenantId} onStatus={setOwnStaff}/>}
{current==='orders'&&tenantId&&<Operations tenantId={tenantId} mode="orders" role={role} focusOrder={focusOrder} focusFilter={focusFilter}/>}
{current==='theke'&&tenantId&&<Counter tenantId={tenantId} role={role}/>}
{current==='kiosks'&&tenantId&&<KioskSettings db={db} tenantId={tenantId} role={role}/>}
{current==='menuBoards'&&tenantId&&<MenuBoardSettings db={db} tenantId={tenantId} role={role}/>}
{current==='kitchen'&&tenantId&&<><Operations tenantId={tenantId} mode="kitchen" role={role}/>{!allowed.includes('settings')&&<KitchenAlertSettings tenantId={tenantId}/>}</>}
{current==='haccp'&&tenantId&&<HaccpPage db={db} tenantId={tenantId} role={role} tenantName={tenantName}/>}
{current==='timeClock'&&tenantId&&<TimeClockPage db={db} tenantId={tenantId} role={role} tenantName={tenantName}/>}
{current==='delivery'&&tenantId&&<Operations tenantId={tenantId} mode="delivery" role={role}/>}
{current==='loyalty'&&tenantId&&<LoyaltySettings tenantId={tenantId}/>}
{current==='agents'&&tenantId&&<AgentsPage db={db} tenantId={tenantId} tenantName={tenantName}/>}
{current==='promotions'&&tenantId&&<PromotionSettings tenantId={tenantId} onOpenOrder={openOrder}/>}
{current==='banners'&&tenantId&&<MenuCatalog tenantId={tenantId} role={role} mode="banners" onOpenProducts={()=>setView('products')}/>}
{current==='adAssets'&&tenantId&&<AdAssets db={db} tenantId={tenantId} role={role} onOpenBanners={()=>setView('banners')}/>}
{current==='flyers'&&tenantId&&<CustomerDisplayFlyers db={db} tenantId={tenantId} role={role}/>}
{current==='referrals'&&tenantId&&<ReferralSettings tenantId={tenantId} onOpenOrder={openOrder}/>}
{current==='upselling'&&tenantId&&<UpsellSettings tenantId={tenantId}/>}
{current==='statistics'&&tenantId&&<MarketingStats tenantId={tenantId}/>}
{current==='fraud'&&tenantId&&<FraudReview tenantId={tenantId} onOpenOrder={openOrder}/>}
{current==='customers'&&tenantId&&<Customers tenantId={tenantId}/>}
{current==='newsletter'&&tenantId&&<NewsletterSettings tenantId={tenantId}/>}
{current==='documents'&&tenantId&&<Documents tenantId={tenantId} readOnly={!tenantActive} onSettings={s=>setLexwareStatus(lexwareCardStatus(s))}/>}
{current==='notifications'&&tenantId&&<NotificationsPage tenantId={tenantId}/>}{current==='legal'&&tenantId&&<LegalSettings tenantId={tenantId} onChange={setLegal}/>}{current==='settings'&&tenantId&&<SettingsPage tenantId={tenantId} tenantName={tenantName} logo={tenantLogo} icon={tenantIcon} onTenantName={setTenantName} demo={demo}/>}
{current==='team'&&tenantId&&role&&<TeamSettings tenantId={tenantId} role={role} readOnly={!tenantActive}/>}{current==='integrations'&&<Integrations tenantId={tenantId} readOnly={!tenantActive||!isManager(role)} open={integration} onOpen={setIntegration} stripeStatus={stripeStatus} paypalStatus={paypalStatus} onPaypalStatus={setPaypalStatus} hellocash={hellocashState} onHellocash={setHellocashState} sumup={sumupState} onSumup={setSumupState} lexwareStatus={lexwareStatus} onOpenDocuments={()=>setView('documents')} paypalReturn={paypalReturn} onPaypalReturnDone={()=>setPaypalReturn(false)}/>}{current==='overview'&&(tenantError?<EmptyState title={tenantError}/>:tenantId&&<Home tenantId={tenantId} role={role} allowed={allowed} tenantActive={tenantActive} userEmail={userEmail} legal={legal}
 briefing={ownerBriefing.briefing?<BriefingCard compact state={ownerBriefing.briefing} allowed={allowed} onOpen={setView} onOpenChat={allowed.includes(CHEF_VIEW)?()=>setView(CHEF_VIEW):undefined}/>:undefined}
 onNavigate={setView} onOpenOrder={openOrder} onOpenFoodInfo={()=>{try{localStorage.setItem(assortmentTabKey(tenantId),'allergens')}catch{}setView('products')}} onOpenHelloCash={()=>{setIntegration('hellocash');setView('integrations')}} onOpenDocuments={()=>setView('documents')}/>)}
</AdminShell>}
