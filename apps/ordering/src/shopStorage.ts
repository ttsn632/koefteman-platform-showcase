// The cart (localStorage) and the current shop view (sessionStorage). Every key the shop writes is
// listed in STORAGE_INVENTORY (legal.ts); tests/legal-pages.test.mjs drives these writers.
type StorageLike={getItem(key:string):string|null;setItem(key:string,value:string):void;removeItem(key:string):void};
export type ShopView='catalog'|'checkout';

export const CART_STORAGE_KEY='koefteman.ordering.cart.v1';
export const VIEW_STORAGE_KEY='koefteman.ordering.view.v1';

export function readStoredCart(storage:StorageLike):unknown[]{try{const parsed=JSON.parse(storage.getItem(CART_STORAGE_KEY)??'[]');return Array.isArray(parsed)?parsed:[]}catch{return[]}}
export function saveCart(storage:StorageLike,cart:unknown[]){storage.setItem(CART_STORAGE_KEY,JSON.stringify(cart))}
export function clearStoredCart(storage:StorageLike){storage.removeItem(CART_STORAGE_KEY)}
export function readView(storage:StorageLike):ShopView{return storage.getItem(VIEW_STORAGE_KEY)==='checkout'?'checkout':'catalog'}
export function saveView(storage:StorageLike,view:ShopView){storage.setItem(VIEW_STORAGE_KEY,view)}
// The coupon code the customer entered, kept in this tab next to the cart so it outlasts a sign-in with Google or Apple;
// removed once the code is removed, the order is placed or the cart is empty.
export const COUPON_STORAGE_KEY='koefteman.ordering.coupon.v1';
export function readStoredCoupon(storage:StorageLike):string{try{const code=storage.getItem(COUPON_STORAGE_KEY)??'';return code.length<=40?code.trim():''}catch{return''}}
export function syncStoredCoupon(storage:StorageLike,code:string,hasCart:boolean){try{if(code&&hasCart)storage.setItem(COUPON_STORAGE_KEY,code);else storage.removeItem(COUPON_STORAGE_KEY)}catch{}}
// Freunde werben (docs/EMPFEHLUNGEN.md): the code of an invitation link until the visitor has registered or signed
// in (at most 30 days), and a random device id the referral RPCs keep only as HMAC (fraud rules). The device id is
// written only when the customer uses the program: claiming an invitation link or opening "Freunde werben" while the
// program is on; loading the account sends none.
export const REFERRAL_STORAGE_KEY='koefteman.ordering.referral.v1';
export const DEVICE_STORAGE_KEY='koefteman.ordering.device.v1';
const REFERRAL_DAYS=30;
export const REFERRAL_CODE_PATTERN=/^[A-Z0-9]{4,20}$/;
export function readPendingReferral(storage:StorageLike,now=Date.now()):string|null{try{const v=JSON.parse(storage.getItem(REFERRAL_STORAGE_KEY)??'null');return v&&typeof v.code==='string'&&REFERRAL_CODE_PATTERN.test(v.code)&&Number.isFinite(v.savedAt)&&now-v.savedAt<REFERRAL_DAYS*86400000?v.code:null}catch{return null}}
export function savePendingReferral(storage:StorageLike,code:string,now=Date.now()){storage.setItem(REFERRAL_STORAGE_KEY,JSON.stringify({code,savedAt:now}))}
export function clearPendingReferral(storage:StorageLike){storage.removeItem(REFERRAL_STORAGE_KEY)}
export function referralDeviceId(storage:StorageLike,random:()=>string=()=>crypto.randomUUID()):string{const saved=storage.getItem(DEVICE_STORAGE_KEY);if(saved&&/^[A-Za-z0-9-]{16,200}$/.test(saved))return saved;const id=random();storage.setItem(DEVICE_STORAGE_KEY,id);return id}
// "Freunde werben" after an order (docs/EMPFEHLUNGEN.md): the day the prompt was last shown and to which account (its
// referral code), so it comes at most once a day per customer. Nothing else is kept.
export const REFERRAL_PROMPT_STORAGE_KEY='koefteman.ordering.referral-prompt.v1';
export function readReferralPrompt(storage:StorageLike):{code:string;day:string}|null{try{const v=JSON.parse(storage.getItem(REFERRAL_PROMPT_STORAGE_KEY)??'null');return v&&typeof v.code==='string'&&REFERRAL_CODE_PATTERN.test(v.code)&&typeof v.day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v.day)?{code:v.code,day:v.day}:null}catch{return null}}
export function saveReferralPrompt(storage:StorageLike,code:string,day:string){storage.setItem(REFERRAL_PROMPT_STORAGE_KEY,JSON.stringify({code,day}))}
// Werbe-Tracking (docs/WERBE_TRACKING.md): the visitor's decision in the consent banner, with the random consent ID the
// consent log knows it by. Itself strictly necessary (§ 25 Abs. 2 Nr. 2 TDDDG): without it the banner would ask on every page.
export const CONSENT_STORAGE_KEY='koefteman.ordering.consent.v1';
export type StoredConsent={consentId:string;version:string;channels:Record<string,boolean>;decidedAt:number};
export function readConsent(storage:StorageLike):StoredConsent|null{try{const v=JSON.parse(storage.getItem(CONSENT_STORAGE_KEY)??'null');if(!v||typeof v.consentId!=='string'||!/^[0-9a-f-]{36}$/i.test(v.consentId)||typeof v.version!=='string'||!Number.isFinite(v.decidedAt)||!v.channels||typeof v.channels!=='object')return null;const channels:Record<string,boolean>={};for(const [k,c] of Object.entries(v.channels))if(typeof c==='boolean')channels[k]=c;return {consentId:v.consentId,version:v.version,channels,decidedAt:v.decidedAt}}catch{return null}}
export function saveConsent(storage:StorageLike,consent:StoredConsent){storage.setItem(CONSENT_STORAGE_KEY,JSON.stringify(consent))}
// Werbe-Tracking, Google Ads (docs/WERBE_TRACKING.md, step 4): the hashes of enhanced conversions for one online order,
// kept in this tab across the payment at Stripe or PayPal until the confirmation page reports the conversion. Written
// only with consent to Google Ads and with enhanced conversions on; deleted once sent, on a withdrawal and after 24 hours.
export const AD_USER_STORAGE_KEY='koefteman.ordering.ad-user.v1';
export type StoredAdUser={emailHash?:string;phoneHash?:string};
const AD_USER_HOURS=24;
const SHA256_HEX=/^[0-9a-f]{64}$/;
export function saveAdUser(storage:StorageLike,orderId:string,user:StoredAdUser,now=Date.now()){if(user.emailHash||user.phoneHash)storage.setItem(AD_USER_STORAGE_KEY,JSON.stringify({orderId,...user,savedAt:now}))}
export function readAdUser(storage:StorageLike,orderId:string,now=Date.now()):StoredAdUser|null{try{const v=JSON.parse(storage.getItem(AD_USER_STORAGE_KEY)??'null');if(!v||v.orderId!==orderId||!Number.isFinite(v.savedAt)||now-v.savedAt>=AD_USER_HOURS*3600000||now<v.savedAt-60000)return null;const user:StoredAdUser={};if(typeof v.emailHash==='string'&&SHA256_HEX.test(v.emailHash))user.emailHash=v.emailHash;if(typeof v.phoneHash==='string'&&SHA256_HEX.test(v.phoneHash))user.phoneHash=v.phoneHash;return user.emailHash||user.phoneHash?user:null}catch{return null}}
export function clearAdUser(storage:StorageLike){try{storage.removeItem(AD_USER_STORAGE_KEY)}catch{}}
