import { StrictMode, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createClient, type Session, type AuthChangeEvent, type SupabaseClient } from '@supabase/supabase-js';
import OrderingApp from './OrderingApp';
import AccountShop from './AccountShop';
import type { AccountTab } from './CustomerAccount';
import LegalPage from './LegalPage';
import LoyaltyTermsPage from './LoyaltyTermsPage';
import ReferralTermsPage from './ReferralTermsPage';
import SchuelerPage from './SchuelerPage';
import GewinnspielPage from './GewinnspielPage';
import TeilnahmePage from './TeilnahmePage';
import NewsletterPage from './NewsletterViews';
import GuardianConfirmPage from './GuardianViews';
import { isGuardianConfirmRoute } from './guardian';
import { newsletterRoute } from './newsletter';
import { SiteFooter } from './LegalViews';
import { STORAGE_INFO_PATH, legalPageForPath } from './legal';
import { LOYALTY_TERMS_PATH } from './loyalty';
import { STUDENT_OFFER_PATH, isRaffleRoute, isRaffleTermsRoute, studentOfferRoute } from './schueler';
import { PasswordRecoveryPage } from './PasswordRecovery';
import { readStoredCart, saveView } from './shopStorage';
import { readAuthReturn } from './authReturn';
import { SocialLoginProvider } from './SocialLogin';
import { loadOfferedSocialProviders, parseSocialProviders, urlAfterSocialReturn, type SocialProvider, type SocialStart } from './socialSignIn';
import { loadShopConfig } from './shopConfig';
import { captureReferral, REFERRAL_TERMS_PATH } from './referral';
import { shopConsent } from './consent';
import { ShopConsent } from './ConsentViews';
import { ShopIcon } from './icons';
import { applyShopTheme, loadShopBrand, setShopBrand, shopBrand, shopTitle } from './shopBrand';
import { STOREFRONT_AGE_HEADER, STOREFRONT_WAIT_MS, isCurrent, readStoredStorefront, saveStorefront, storefrontAnswer, storefrontUrl, type EarlyStorefront, type StorefrontAnswer, type StorefrontStart } from './storefront';
import { tenantAwareFetch, tenantSlug } from './tenantFetch';
// Inter, served from the shop itself: a font from Google's servers would send every visitor's IP address to Google
// without consent (docs/LEGAL_TEXTS.md).
import '@fontsource-variable/inter';
// Headings of the Mint design (themes/mint.css); the files load only on a page that uses them.
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-700.css';
// Headings of the student flyer page (/schueler); loaded only there.
import '@fontsource/anton/latin-400.css';
import './legal.css';
import './styles.css';
import './preparation-note.css';
import './customer-account.css';
import './food-info.css';
import './loyalty.css';
import './raffle.css';
import './address-autocomplete.css';
import './vat.css';
import './receipt.css';
// The dialog's tiles, progress and parts, shared with the kiosk (packages/shop-ui), in their old place in the cascade.
import '@koefteman/shop-ui/options.css';
import '@koefteman/shop-ui/menu-dialog.css';
import './menu.css';
import './coupon.css';
import './offers.css';
import './newsletter.css';
import './consent.css';
import './product-video.css';
import './shop-v2.css';
import '@koefteman/shop-ui/menu-card.css';
import './referral-offer.css';
// Design presets (docs/SHOP_DESIGN.md): each applies only under <html data-shop-theme="…">, so it comes after shop-v2.
import './themes/mint.css';
import './schueler.css';

let supabase:SupabaseClient|null=null;
// The shop's start data (storefront.ts, docs/SHOP_LADEZEIT.md): this visit's answer of /api/storefront, which index.html
// asked for before this code loaded, or the browser's copy of the last one. null: the shop loads as it always did.
let storefrontStart:StorefrontStart|null=null;
const storefrontScope=tenantSlug||window.location.hostname;
const browserStorage=()=>{try{return localStorage}catch{return null}};
function requestStorefront():Promise<StorefrontAnswer|null>{
 const early=(window as {__storefront?:Promise<EarlyStorefront>}).__storefront;
 const raw:Promise<EarlyStorefront>=early??fetch(storefrontUrl(tenantSlug)).then(r=>r.ok?r.json().then(data=>({data,age:r.headers.get(STOREFRONT_AGE_HEADER)})):null);
 return raw.then(r=>r?storefrontAnswer(r.data,r.age):null).catch(()=>null);
}
// Google/Apple sign-in: the providers the operator switched on, checked against the Supabase project at runtime.
let socialSetup:{url:string;anonKey:string;configured:Promise<SocialProvider[]>}|null=null;
// Legal pages are their own routes (the Worker serves index.html for every non-asset path).
const legalRoute=window.location.pathname.replace(/\/+$/,'').toLowerCase()===STORAGE_INFO_PATH?{page:null}:(page=>page?{page}:null)(legalPageForPath(window.location.pathname));
// The loyalty programme's terms (docs/TREUEPROGRAMM.md).
// Köfteman's student offer, the address of the flyer's QR code (docs/SCHUELERANGEBOT.md); /schüler leads there too.
const studentRoute=studentOfferRoute(window.location.pathname,window.location.hostname);
if(studentRoute==='redirect')history.replaceState(history.state,'',STUDENT_OFFER_PATH+location.search+location.hash);
// The raffle's terms of participation and its page for everyone from 18 (Köfteman's hosts only, docs/GEWINNSPIEL.md).
const raffleTermsRoute=isRaffleTermsRoute(window.location.pathname,window.location.hostname);
const raffleRoute=isRaffleRoute(window.location.pathname,window.location.hostname);
const loyaltyTermsRoute=window.location.pathname.replace(/\/+$/,'').toLowerCase()===LOYALTY_TERMS_PATH;
// The terms of Freunde werben, their own page (docs/EMPFEHLUNGEN.md).
const referralTermsRoute=window.location.pathname.replace(/\/+$/,'').toLowerCase()===REFERRAL_TERMS_PATH;
// The newsletter's sign-up form and the pages its e-mail links open (docs/KUNDEN_NEWSLETTER.md).
const newsletterPage=newsletterRoute(window.location.pathname);
// The parent's/guardian's confirmation link of a minor's account or raffle lot (docs/KUNDENKONTO_ALTER.md).
const guardianConfirmRoute=isGuardianConfirmRoute(window.location.pathname);
// Auth e-mail links are read before the Supabase client consumes the URL.
const {recovery:recoveryReturn,social:socialReturn,resumesCheckout}=readAuthReturn(window.location);
// An invitation link of "Freunde werben" (?ref=CODE, docs/EMPFEHLUNGEN.md): the code is kept until the visitor has an
// account and the account page opens for the registration; the claim follows once signed in (account or checkout).
const referralUrl=captureReferral(location.href,localStorage);
if(referralUrl!==null)history.replaceState(history.state,'',(u=>{u.searchParams.set('account','1');return u.pathname+u.search+u.hash})(new URL(referralUrl,location.origin)));
const opensAccount=new URLSearchParams(location.search).get('account')==='1';
// Back from an auth e-mail with something in the cart: open the cart and continue to the checkout.
function resumeCheckout(){window.setTimeout(()=>{const cartButton=document.querySelector<HTMLButtonElement>('.cart-trigger');cartButton?.click();window.setTimeout(()=>document.querySelector<HTMLButtonElement>('.checkout-button:not(:disabled)')?.click(),100)},150)}
const cartHasItems=()=>{try{return readStoredCart(localStorage).length>0}catch{return false}};
// Back from Google or Apple: the view the sign-in started from opens again (the checkout only with items in the cart).
const socialReopens:SocialStart|null=!socialReturn?null:socialReturn.reopen==='checkout'&&cartHasItems()?(opensAccount?'account-checkout':'checkout'):opensAccount?'account':null;
// The shop checkout opens again through the view kept per tab.
if(socialReopens==='checkout'){try{saveView(sessionStorage,'checkout')}catch{}}

function Root(){
 const[account,setAccount]=useState(opensAccount);
 const[accountTab,setAccountTabState]=useState<AccountTab|null>(null);
 const[accountCheckout,setAccountCheckout]=useState(socialReopens==='account-checkout');
 // A full stamp card in the account leads back to the shop with the cart open, where its reward is redeemed.
 const[cartOnReturn,setCartOnReturn]=useState(false);
 const[socialProviders,setSocialProviders]=useState<SocialProvider[]>([]);
 const[recovery,setRecovery]=useState(recoveryReturn);
 const[session,setSession]=useState<any>(null);
 useEffect(()=>{if(!supabase)return;void supabase.auth.getSession().then(({data}:{data:{session:Session|null}})=>setSession(data.session));const{data}=supabase.auth.onAuthStateChange((_event:AuthChangeEvent,next:Session|null)=>setSession(next));return()=>data.subscription.unsubscribe()},[]);
 useEffect(()=>{if(!socialSetup)return;let live=true;const{url,anonKey,configured}=socialSetup;void configured.then(providers=>loadOfferedSocialProviders(fetch,url,anonKey,providers)).then(providers=>{if(live)setSocialProviders(providers)});return()=>{live=false}},[]);
 function openAccount(tab:AccountTab|null=null){history.pushState({},'',`${location.pathname}?account=1`);setAccountTabState(tab);setAccount(true);setCartOnReturn(false);window.scrollTo({top:0})}
 function closeAccount(){history.pushState({},'',location.pathname);setAccount(false);setAccountTabState(null);setAccountCheckout(false);window.scrollTo({top:0})}
 function redeemInCart(){setCartOnReturn(true);closeAccount()}
 function closeRecovery(){history.replaceState({},'','/');setRecovery(null);window.scrollTo({top:0})}
 // New password saved, signed in: continue to the checkout when the cart has items, otherwise to the account.
 function finishRecovery(){if(cartHasItems()){closeRecovery();resumeCheckout();return}history.replaceState({},'','/?account=1');setAccount(true);setRecovery(null);window.scrollTo({top:0})}
 let page:ReactNode;
 if(recovery&&supabase)page=<><PasswordRecoveryPage supabase={supabase} recovery={recovery} onDone={finishRecovery} onClose={closeRecovery}/><SiteFooter/></>;
 else if(legalRoute)page=<LegalPage supabase={supabase} page={legalRoute.page}/>;
 else if(loyaltyTermsRoute)page=<LoyaltyTermsPage supabase={supabase}/>;
 else if(referralTermsRoute)page=<ReferralTermsPage supabase={supabase}/>;
 else if(studentRoute)page=<SchuelerPage supabase={supabase}/>;
 else if(raffleTermsRoute)page=<TeilnahmePage supabase={supabase}/>;
 else if(raffleRoute)page=<GewinnspielPage supabase={supabase}/>;
 else if(newsletterPage)page=<NewsletterPage supabase={supabase} route={newsletterPage}/>;
 else if(guardianConfirmRoute)page=<GuardianConfirmPage/>;
 else if(account&&supabase)page=<AccountShop supabase={supabase} openCheckout={accountCheckout} initialTab={accountTab} onBack={closeAccount} onRedeemInCart={redeemInCart}/>;
 else page=<OrderingApp supabase={supabase} storefront={storefrontStart} openCart={cartOnReturn} onOpenReferral={()=>openAccount('referral')} accountAction={<button className="customer-account-trigger" type="button" aria-label={session?'Mein Konto – eingeloggt':'Einloggen oder registrieren'} title={session?'Mein Konto':'Einloggen / Registrieren'} onClick={()=>openAccount()}><ShopIcon name="account" size={22} className="account-icon"/>{session&&<span className="account-online-dot" aria-hidden="true"/>}</button>}/>;
 return <SocialLoginProvider providers={socialProviders} pageOrigin={location.origin} failedReturn={socialReturn?.failed?socialReopens:null} signedIn={Boolean(session)}>{page}<ShopConsent supabase={supabase}/></SocialLoginProvider>
}
async function boot(){
  const buildEnv={VITE_SUPABASE_URL:import.meta.env.VITE_SUPABASE_URL,VITE_SUPABASE_ANON_KEY:import.meta.env.VITE_SUPABASE_ANON_KEY,VITE_AUTH_OAUTH_PROVIDERS:import.meta.env.VITE_AUTH_OAUTH_PROVIDERS};
  const network=requestStorefront();
  // A returning visitor starts from the browser's copy at once; a first visit waits for this visit's answer, which is
  // usually in before this code is. Every answer replaces the copy.
  const stored=readStoredStorefront(browserStorage(),storefrontScope);
  const answer=stored?null:await Promise.race([network,new Promise<null>(resolve=>window.setTimeout(()=>resolve(null),STOREFRONT_WAIT_MS))]);
  void network.then(a=>{if(a)saveStorefront(browserStorage(),storefrontScope,a.data)});
  const first=answer?.data??stored;
  let url:string|undefined,anonKey:string|undefined,socialProviders:Promise<SocialProvider[]>;
  if(first){
    const built=Boolean(buildEnv.VITE_SUPABASE_URL&&buildEnv.VITE_SUPABASE_ANON_KEY);
    url=built?buildEnv.VITE_SUPABASE_URL:first.config.supabaseUrl;anonKey=built?buildEnv.VITE_SUPABASE_ANON_KEY:first.config.supabaseAnonKey;
    socialProviders=network.then(a=>parseSocialProviders((a?.data??first).config.authProviders));
    // A copy from before the project's address or key changed: once this visit's answer has the new ones, the page
    // starts again with them (the copy is replaced first, so this happens once).
    if(stored&&!built)void network.then(a=>{if(a&&(a.data.config.supabaseUrl!==url||a.data.config.supabaseAnonKey!==anonKey))window.location.reload()});
  }else ({url,anonKey,socialProviders}=await loadShopConfig(buildEnv,input=>fetch(input)));
  if(url&&anonKey){supabase=createClient(url,anonKey,{global:tenantSlug?{fetch:tenantAwareFetch}:undefined});socialSetup={url,anonKey,configured:socialProviders}}
  if(supabase&&first)storefrontStart={storefront:first,answer,next:stored?network:null};
  // A copy gives way to this visit's answer for the next view of the shop (OrderingApp mounts again after the account).
  if(supabase&&stored)void network.then(a=>{if(a&&a.data.tenant.id===stored.tenant.id)storefrontStart={storefront:a.data,answer:a,next:null}});
  // The business's name, logo and design (shopBrand.ts), known before anything renders. index.html already set the
  // design this host had last time; without an answer that one (or the default) stays.
  const brand=first?Promise.resolve(shopBrand(first.brand)):supabase?loadShopBrand(supabase as any,window.location.hostname):Promise.resolve(null);
  // Finish consent/pixel bootstrap before the shop UI can fire events (Purchase, PageView, …). Never on the raffle's
  // page: it loads no tracking (docs/GEWINNSPIEL.md). A current answer (storefront.ts) has the configuration in it.
  // Otherwise (the browser's copy, an older answer from the edge) the shop renders at once and the bootstrap follows
  // with a current configuration (this visit's answer when current, else from the database), the views' PageView
  // waiting for it: which vendors may load is never decided on an old configuration.
  if(supabase&&!raffleRoute){
    if(answer&&isCurrent(answer))await shopConsent.start(supabase,answer.data.tenant.id,{data:answer.data.tracking});
    else if(first){const client=supabase,tenantId=first.tenant.id;shopConsent.defer();void (answer?Promise.resolve(answer):network).then(a=>a&&a.data.tenant.id!==tenantId?shopConsent.start(client):a&&isCurrent(a)?shopConsent.start(client,tenantId,{data:a.data.tracking}):shopConsent.start(client,tenantId))}
    else await shopConsent.start(supabase);
  }
  const shop=await brand;
  if(shop){setShopBrand(shop);applyShopTheme(document.documentElement,shop.theme,(()=>{try{return localStorage}catch{return null}})());document.title=shopTitle(shop.name)}
  createRoot(document.getElementById('root')!).render(<StrictMode><Root/></StrictMode>);
  // Back from Google or Apple: once Supabase has read the session (or the error) from the URL, drop the sign-in leftovers.
  if(supabase&&socialReturn)void supabase.auth.getSession().finally(()=>window.history.replaceState(window.history.state,document.title,urlAfterSocialReturn(window.location.href)));
  if(supabase&&resumesCheckout){let resumed=false;const resume=()=>{if(resumed)return;resumed=true;window.history.replaceState({},document.title,window.location.pathname);resumeCheckout()};void supabase.auth.getSession().then(({data}:{data:{session:Session|null}})=>{if(data.session)resume()});const{data:authListener}=supabase.auth.onAuthStateChange((_event:AuthChangeEvent,session:Session|null)=>{if(session)resume()});window.setTimeout(()=>authListener.subscription.unsubscribe(),10000)}
}
void boot();

